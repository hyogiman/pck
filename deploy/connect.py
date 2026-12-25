"""One-time, keyless GitHub Actions setup. Run in the owner's Google Cloud Shell."""
import json
from pathlib import Path
import runpy
import subprocess
import sys
import time

config = runpy.run_path(str(Path(__file__).with_name("firebase.py")))
PROJECT, NUMBER = config["PROJECT"], config["NUMBER"]
POOL, PROVIDER = "pck-github-main", "pck-actions"
SA = "pck-functions-ci@" + PROJECT + ".iam.gserviceaccount.com"
ROLE = "pckFunctionsSourceUpdater"
LOCATION = ["--location=global"]
PROVIDER_FLAGS = [*LOCATION, "--workload-identity-pool=" + POOL]
ISSUER = "https://token.actions.githubusercontent.com"
CONDITION = ("assertion.repository_id=='1310441528' && assertion.repository_owner_id=='77236186' && "
             "assertion.repository=='hyogiman/pck' && assertion.ref=='refs/heads/main' && "
             "assertion.workflow_ref=='hyogiman/pck/.github/workflows/firebase-functions.yml@refs/heads/main' && "
             "assertion.event_name in ['push','workflow_dispatch']")
MEMBER = ("principal://iam.googleapis.com/projects/" + NUMBER +
          "/locations/global/workloadIdentityPools/" + POOL + "/subject/1310441528")


def call(*args, optional=False, retry=False):
    cmd = ["gcloud", *args, "--quiet", "--project=" + PROJECT, "--format=json"]
    for attempt in range(5):
        p = subprocess.run(cmd, capture_output=True, text=True)
        if not p.returncode:
            return json.loads(p.stdout or "null")
        if optional and ("NOT_FOUND" in p.stderr or "not found" in p.stderr.lower()
                         or "does not exist" in p.stderr.lower() or "notFound" in p.stderr):
            return None
        if not retry or attempt == 4:
            print(p.stderr[-1500:], file=sys.stderr)
            sys.exit("설정 중단 · " + " ".join(args[:3]))
        time.sleep(5)


def ensure(group, name, flags, create):
    current = call(*group, "describe", name, *flags, optional=True)
    if current is None:
        call(*group, "create", name, *flags, *create)
        current = call(*group, "describe", name, *flags, retry=True)
    return current


def check(ok, message):
    if not ok:
        sys.exit("설정 중단 · " + message)


def connect():
    info = call("projects", "describe", PROJECT)
    check(str(info["projectNumber"]) == NUMBER, "프로젝트 번호가 일치하지 않습니다.")
    print("1/4 · 기존 함수와 실행 계정 확인", flush=True)
    functions = call("functions", "list", "--v2", "--regions=us-central1")
    names, accounts = set(), set()
    for f in functions:
        name = f["name"].split("/")[-1]
        if name not in config["TARGETS"] or f.get("environment") != "GEN_2":
            continue
        names.add(name)
        accounts.add(f["serviceConfig"]["serviceAccountEmail"])
        builder = f["buildConfig"].get("serviceAccount")
        if builder:
            accounts.add(builder.split("/")[-1])
    check(set(config["PROBE"]) <= names, "정원사와 비용 함수가 모두 있어야 합니다.")
    accounts.discard(NUMBER + "@cloudbuild.gserviceaccount.com")
    check(accounts <= {NUMBER + "-compute@developer.gserviceaccount.com",
                       PROJECT + "@appspot.gserviceaccount.com",
                       "thought-garden-cost-reader@" + PROJECT + ".iam.gserviceaccount.com"},
          "기존 목록과 다른 실행 계정이 있어 권한을 변경하지 않았습니다.")
    print("2/4 · GitHub 저장소와 main 워크플로 연결", flush=True)
    call("services", "enable", "iam.googleapis.com", "iamcredentials.googleapis.com",
         "sts.googleapis.com", "cloudresourcemanager.googleapis.com")
    pools = ["iam", "workload-identity-pools"]
    pool = ensure(pools, POOL, LOCATION, ["--display-name=PCK GitHub main"])
    check(pool["state"] == "ACTIVE" and not pool.get("disabled"), "연결 풀이 비활성 상태입니다.")
    providers = [*pools, "providers"]
    others = call(*providers, "list", *PROVIDER_FLAGS) or []
    check(all(x["name"].endswith("/providers/" + PROVIDER) for x in others), "연결 풀에 다른 제공자가 있습니다.")
    provider = call(*providers, "describe", PROVIDER, *PROVIDER_FLAGS, optional=True)
    if provider is None:
        call(*providers, "create-oidc", PROVIDER, *PROVIDER_FLAGS, "--issuer-uri=" + ISSUER,
             "--attribute-mapping=google.subject=assertion.repository_id", "--attribute-condition=" + CONDITION)
        provider = call(*providers, "describe", PROVIDER, *PROVIDER_FLAGS, retry=True)
    check(provider.get("attributeCondition") == CONDITION and provider["oidc"]["issuerUri"] == ISSUER
          and not provider["oidc"].get("allowedAudiences") and not provider.get("disabled")
          and provider["attributeMapping"] == {"google.subject": "assertion.repository_id"},
          "인증 제공자의 기존 설정이 다릅니다.")
    print("3/4 · 배포 서비스 계정과 전용 역할 설정", flush=True)
    sa_group = ["iam", "service-accounts"]
    account = call(*sa_group, "describe", SA, optional=True)
    if not account:
        call(*sa_group, "create", "pck-functions-ci", "--display-name=PCK GitHub source deployer")
    else:
        check(not account.get("disabled") and account.get("displayName") == "PCK GitHub source deployer",
              "동일한 이름의 다른 서비스 계정이 있습니다.")
    role = ensure(["iam", "roles"], ROLE, [], ["--title=PCK Functions source updater",
                  "--permissions=" + ",".join(config["PERMS"]), "--stage=GA"])
    check(set(role["includedPermissions"]) == set(config["PERMS"]) and not role.get("deleted"),
          "기존 역할의 권한이 예상과 다릅니다.")
    member = "--member=serviceAccount:" + SA
    call("projects", "add-iam-policy-binding", PROJECT, member, "--condition=None",
         "--role=projects/" + PROJECT + "/roles/" + ROLE, retry=True)
    for email in sorted(accounts):
        call(*sa_group, "add-iam-policy-binding", email, member, "--condition=None",
             "--role=roles/iam.serviceAccountUser", retry=True)
    print("4/4 · 지정한 GitHub 작업에만 단기 인증 허용", flush=True)
    call(*sa_group, "add-iam-policy-binding", SA, "--member=" + MEMBER, "--condition=None",
         "--role=roles/iam.workloadIdentityUser", retry=True)
    print("PCK 연결 설정 완료 · 서비스 계정 키 발급 없음 · 함수 배포 없음")


if __name__ == "__main__":
    connect()
