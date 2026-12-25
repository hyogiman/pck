"""Only run from deploy-cost.sh in a disposable staging directory."""
import getpass
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

PROJECT = "idea-pocket-56063"
FUNCTION = "firebaseOfficialCost"
REGION = "us-central1"
TABLE = "GCP_BILLING_EXPORT_TABLE"
LOCATION = "GCP_BILLING_EXPORT_LOCATION"
OWNER = "COST_DASHBOARD_ALLOWED_EMAIL"
KEYS = (TABLE, LOCATION, OWNER)
ENV_FILE = "functions/.env." + PROJECT


def read(args):
    try:
        result = subprocess.run(args, capture_output=True, text=True, timeout=60)
        return result.stdout.strip() if result.returncode == 0 else ""
    except (OSError, subprocess.TimeoutExpired):
        return ""


def metadata(args):
    try:
        return json.loads(read(args) or "null")
    except ValueError:
        return None


def describe():
    info = metadata(["gcloud", "functions", "describe", FUNCTION, "--gen2",
                     "--project=" + PROJECT, "--region=" + REGION, "--format=json"])
    if not info or not info.get("serviceConfig"):
        sys.exit("비용 함수 설정을 읽을 수 없습니다. Cloud Shell의 프로젝트와 계정 권한을 확인해 주세요.")
    conf = info["serviceConfig"]
    if conf.get("serviceAccountEmail") != "thought-garden-cost-reader@" + PROJECT + ".iam.gserviceaccount.com":
        sys.exit("기존 비용 조회 서비스 계정이 예상과 달라 중단했습니다.")
    return conf


def normalize(key, value):
    value = str(value or "").strip()
    if key == OWNER:
        parts = [part.strip().lower() for part in value.split(",")]
        if all(re.fullmatch(r"[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}", p) for p in parts):
            return ",".join(parts)
    elif key == TABLE:
        value = value.strip(chr(96))
        if re.fullmatch(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", value):
            return value
    elif key == LOCATION and re.fullmatch(r"[A-Za-z0-9_-]{2,40}", value):
        return value
    return ""


def existing(conf):
    values = {k: normalize(k, conf.get("environmentVariables", {}).get(k)) for k in KEYS}
    for ref in conf.get("secretEnvironmentVariables", []):
        key = ref.get("key")
        if key not in KEYS or ref.get("secret") != key:
            sys.exit("예상하지 못한 Secret 연결이 있어 변경하지 않았습니다.")
        version = str(ref.get("version") or "latest")
        if not values[key] and re.fullmatch("latest|[0-9]+", version):
            value = read(["gcloud", "secrets", "versions", "access", version,
                          "--secret=" + key, "--project=" + PROJECT, "--quiet"])
            values[key] = normalize(key, value)
    return values


def bq(project, *args):
    return metadata(["bq", "--project_id=" + project, "--format=json", *args])


def find_tables():
    tables = []
    for item in bq(PROJECT, "ls", "--max_results=100") or []:
        dataset = item["datasetReference"]["datasetId"]
        for table in bq(PROJECT, "ls", "--max_results=1000", PROJECT + ":" + dataset) or []:
            name = table["tableReference"]["tableId"]
            candidate = normalize(TABLE, ".".join([PROJECT, dataset, name]))
            if name.startswith("gcp_billing_export_v1_") and candidate:
                tables.append(candidate)
    return sorted(set(tables))


def prompt(key, message):
    if not sys.stdin.isatty():
        sys.exit("설정 입력이 필요합니다. Cloud Shell 터미널에서 직접 실행해 주세요.")
    for _ in range(3):
        value = normalize(key, getpass.getpass(message + " (입력 내용은 표시되지 않습니다) > "))
        if value:
            return value
        print("입력 형식을 확인해 주세요.")
    sys.exit("입력한 값을 확인할 수 없어 중단했습니다.")


def prepare():
    values = existing(describe())
    if not values[TABLE]:
        print("BigQuery 표준 결제 내보내기 표를 찾고 있습니다.")
        tables = find_tables()
        if len(tables) == 1:
            values[TABLE] = tables[0]
        elif len(tables) > 1:
            for i, table in enumerate(tables, 1):
                print(i, table.split(".")[1], "…"+table[-4:])
            choice = input("기존 결제 데이터셋 번호를 선택해 주세요 > ").strip()
            if choice not in {str(i) for i in range(1, len(tables)+1)}:
                sys.exit("표를 선택하지 않아 중단했습니다.")
            values[TABLE] = tables[int(choice)-1]
        else:
            values[TABLE] = prompt(TABLE, "기존 BigQuery 표 전체 이름 project.dataset.table")
    if not values[LOCATION]:
        project, dataset, _ = values[TABLE].split(".")
        info = bq(project, "show", project + ":" + dataset) or {}
        values[LOCATION] = normalize(LOCATION, info.get("location")) or prompt(LOCATION, "결제 데이터셋 위치 (예: US)")
    if not values[OWNER]:
        print("기존 허용 계정 설정을 읽지 못했습니다. 입력하신 계정에만 비용 조회를 허용합니다.")
        values[OWNER] = prompt(OWNER, "생각의 텃밭 로그인에 쓰는 본인 Google 이메일")
        if values[OWNER] != prompt(OWNER, "오타 방지를 위해 같은 이메일을 한 번 더 입력해 주세요"):
            sys.exit("두 이메일이 달라 배포하지 않았습니다.")
    with open(ENV_FILE, "x", encoding="utf-8") as f:
        os.chmod(ENV_FILE, 0o600)
        for key in KEYS:
            print(key + "=" + values[key], file=f)


def verify():
    conf = describe()
    with open(ENV_FILE, encoding="utf-8") as f:
        expected = dict(line.strip().split("=", 1) for line in f)
    if conf.get("secretEnvironmentVariables") or any(
            conf.get("environmentVariables", {}).get(k) != expected[k] for k in KEYS):
        sys.exit("배포 후 비용 설정 또는 Secret 연결 해제를 확인할 수 없습니다.")
    # No credentials or billing query. Confirm the callable reaches its owner check.
    url = "https://" + REGION + "-" + PROJECT + ".cloudfunctions.net/" + FUNCTION
    req = urllib.request.Request(url, data=b'{"data":{}}', headers={"Content-Type": "application/json"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=20):
                sys.exit("인증 없이 요청이 성공했습니다. 비용 함수의 접근 제한을 확인해 주세요.")
        except urllib.error.HTTPError as error:
            if error.code == 401:
                try:
                    details = json.load(error).get("error", {}).get("details", {})
                    if details.get("diagnosticCode") == "AUTH_REQUIRED":
                        print("비용 함수 배포 및 기동 확인 완료 · 로그인 보호 정상 · 앱에서 비용을 새로고침해 주세요.")
                        return
                except (ValueError, AttributeError):
                    pass
        except (OSError, TimeoutError):
            pass
        if attempt < 2:
            time.sleep(4)
    sys.exit("배포 후 설정은 확인했습니다. 함수 기동 확인은 완료하지 못했습니다.")


if __name__ == "__main__":
    mode = sys.argv[1]
    if mode == "prepare":
        prepare()
    elif mode == "verify":
        verify()
    elif mode == "check":
        assert normalize(OWNER, "A@example.org") == "a@example.org"
        assert not normalize(OWNER, "a@example.org\nKEY=value")
        assert not normalize(TABLE, "a.b.c;test")
        assert not normalize(LOCATION, "US\nX=1")
    else:
        sys.exit(2)
