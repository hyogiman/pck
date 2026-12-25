"""Update existing Gen 2 function source only. No Firebase CLI state or API keys."""
import concurrent.futures
import io
import json
import os
from pathlib import Path
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[1]
PLAN = ROOT / "deploy/firebase-release.json"
PROJECT = "idea-pocket-56063"
NUMBER = "894399979515"
REGION = "us-central1"
PARENT = f"projects/{PROJECT}/locations/{REGION}"
API = "https://cloudfunctions.googleapis.com/v2/"
BASE = API + PARENT + "/functions"
COST = "firebaseOfficialCost"
PROBE = ("studioGardenerQuestion", COST)
TARGETS = set("""
bookSearch readingOcr embedFragment backfillEmbeddings findRelatedFragments
studioGardenerQuestion bloomingInterviewQuestion betweenThoughtsQuestion
betweenThoughtsProfile thoughtIndexFragment backfillThoughtIndexes betweenThoughtsCurate
studioThreadPaths studioGardenerUsage findThreadCandidates findThreadMatchesForFragment
studioMaterialRecommendations increaseStudioGardenerLimit firebaseOfficialCost openAiOfficialUsage
bloomingInterviewPrepareV2 bloomingInterviewClaimV2 bloomingInterviewMarkShownV2 betweenThoughtsCurateV2
""".split())
PERMS = ["cloudfunctions.functions.get", "cloudfunctions.functions.update",
         "cloudfunctions.functions.sourceCodeSet", "cloudfunctions.operations.get",
         "serviceusage.services.use"]


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def plan():
    data = json.loads(PLAN.read_text())
    require(isinstance(data, dict) and set(data) == {"release", "functions"}, "Invalid release keys")
    require(re.fullmatch(r"[a-zA-Z0-9._-]{1,80}", str(data["release"])), "Invalid release ID")
    names = data["functions"]
    require(isinstance(names, list) and all(isinstance(n, str) and n in TARGETS for n in names)
            and len(names) == len(set(names)), "Unknown or duplicate function")
    return names


def package():
    src = ROOT / "functions"
    files = [src / "package.json", src / "package-lock.json", *sorted(src.glob("*.js"))]
    require(not src.is_symlink() and all(f.is_file() and not f.is_symlink() for f in files),
            "Unexpected path in source bundle")
    config = json.loads(files[0].read_text())
    require(config["main"] == "ai-v2-production-entry.js" and config["engines"]["node"] == "22",
            "New entry point/runtime requires review")
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as z:
        for f in files:
            z.writestr(f.name, f.read_bytes())
    return stream.getvalue()


def request(method, url, data=None, *, signed=False):
    if signed:
        require(method == "PUT" and urllib.parse.urlparse(url).scheme == "https", "Bad upload URL")
        headers = {"Content-Type": "application/zip"}
    else:
        require(url.startswith((API, "https://cloudresourcemanager.googleapis.com/",
                                "https://iam.googleapis.com/")), "Unexpected API")
        headers = {"Authorization": "Bearer " + os.environ["CLOUD_ACCESS"], "Content-Type": "application/json"}
        if data is not None:
            data = json.dumps(data).encode()
    req = urllib.request.Request(url, method=method, data=data, headers=headers)
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=75) as res:
                return {} if signed else json.load(res)
        except urllib.error.HTTPError as exc:
            # Never print response bodies, environment values or signed URLs.
            if method != "GET" or exc.code not in (429, 500, 502, 503, 504) or attempt == 3:
                raise RuntimeError(f"{method} {url.split('?')[0].split('/')[-1] if not signed else 'upload'} HTTP {exc.code}") from None
        except (OSError, ValueError):
            if method != "GET" or attempt == 3:
                raise RuntimeError(f"{method} request failed") from None
        time.sleep(3 * (attempt + 1))


def read_function(name):
    obj = request("GET", BASE + "/" + name)
    build = obj.get("buildConfig", {})
    require(obj.get("environment") == "GEN_2" and obj["state"] == "ACTIVE"
            and build.get("runtime") == "nodejs22" and build.get("entryPoint") == name,
            f"{name}: check active state, entry point and runtime")
    config = obj["serviceConfig"]
    if name == COST:
        require(not config.get("secretEnvironmentVariables") and
                all(config.get("environmentVariables", {}).get(key) for key in (
                    "GCP_BILLING_EXPORT_TABLE", "GCP_BILLING_EXPORT_LOCATION", "COST_DASHBOARD_ALLOWED_EMAIL")),
                "Billing configuration needs separate repair")
    return obj


def preflight(names):
    perm_url = f"https://cloudresourcemanager.googleapis.com/v1/projects/{PROJECT}:testIamPermissions"
    granted = request("POST", perm_url, {"permissions": PERMS}).get("permissions", [])
    missing = sorted(set(PERMS) - set(granted))
    require(not missing, "Missing permissions: " + ",".join(missing))
    accounts = set()
    for name in names:
        obj = read_function(name)
        accounts.add(obj["serviceConfig"]["serviceAccountEmail"])
        build = obj["buildConfig"].get("serviceAccount")
        if build:
            accounts.add(build.split("/")[-1])
    for account in accounts:
        if account == NUMBER + "@cloudbuild.gserviceaccount.com":
            continue
        require(account in (NUMBER + "-compute@developer.gserviceaccount.com",
                            PROJECT + "@appspot.gserviceaccount.com",
                            "thought-garden-cost-reader@" + PROJECT + ".iam.gserviceaccount.com"),
                "Unexpected runtime/build identity")
        url = f"https://iam.googleapis.com/v1/projects/{PROJECT}/serviceAccounts/{account}:testIamPermissions"
        granted = request("POST", url, {"permissions": ["iam.serviceAccounts.actAs"]})
        require("iam.serviceAccounts.actAs" in granted.get("permissions", []), "Missing service account user binding")
    print("Google 인증 및 기존 함수 배포 권한 확인 완료", flush=True)


def update(name, archive):
    upload = request("POST", BASE + ":generateUploadUrl", {"environment": "GEN_2"})
    request("PUT", upload["uploadUrl"], archive, signed=True)
    target = PARENT + "/functions/" + name
    body = {"name": target, "buildConfig": {"source": {"storageSource": upload["storageSource"]}}}
    op = request("PATCH", API + target + "?updateMask=buildConfig.source", body)
    require(re.fullmatch(r"projects/(?:idea-pocket-56063|894399979515)/locations/us-central1/operations/[\w.-]+",
                         op["name"]), "Unexpected operation identifier")
    print(name, "배포 시작", op["name"].split("/")[-1], flush=True)
    deadline = time.monotonic() + 900
    while not op.get("done"):
        require(time.monotonic() < deadline, name + ": operation still pending")
        time.sleep(10)
        op = request("GET", API + op["name"])
    if "error" in op:
        raise RuntimeError(name + ": operation error code " + str(op["error"].get("code", "?")))
    read_function(name)
    print(name, "배포 완료", flush=True)


def main(mode):
    require(mode in ("validate", "check", "release"), "Unknown mode")
    names = [] if mode == "check" else plan()
    archive = package()
    if mode == "validate":
        print("Targets:", names or "permissions only")
        return
    require(os.environ.get("GITHUB_REPOSITORY_ID") == "1310441528" and
            os.environ.get("GITHUB_REF") == "refs/heads/main" and
            os.environ.get("GITHUB_EVENT_NAME") in (("push",) if mode == "release" else ("workflow_dispatch",)),
            "Only the main workflow may deploy")
    preflight(names or PROBE)
    if names:
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            tasks = {pool.submit(update, name, archive): name for name in names}
            failed = []
            for task in concurrent.futures.as_completed(tasks):
                try:
                    task.result()
                except Exception as exc:
                    failed.append(tasks[task])
                    print(tasks[task], str(exc) if isinstance(exc, RuntimeError) else type(exc).__name__, flush=True)
            require(not failed, "Failed: " + ", ".join(failed))
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as out:
        print("배포 완료 · " + ", ".join(names) if names else "인증 및 배포 권한 확인 완료 · 운영 변경 없음", file=out)


if __name__ == "__main__":
    main(sys.argv[1])
