#!/usr/bin/env bash
# Run with bash in the project owner's Google Cloud Shell.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
[[ $# -eq 0 || ( $# -eq 1 && "$1" == "--check" ) ]] || exit 2
project=idea-pocket-56063
stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT
cp firebase.json index.html cost-config.py "$stage/"
mkdir "$stage/functions"
cp functions/*.js functions/package.json "$stage/functions/"
cd "$stage/functions"
unset PCK_SOL_FUNCTIONS_ONLY COST_DASHBOARD_ALLOWED_EMAIL GCP_BILLING_EXPORT_TABLE GCP_BILLING_EXPORT_LOCATION
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
  if [[ -s "$HOME/.nvm/nvm.sh" ]]; then
    source "$HOME/.nvm/nvm.sh"
    nvm install 22
  else
    echo "Node.js 22 이상이 필요합니다." >&2
    exit 1
  fi
fi
npm install --ignore-scripts --no-audit --no-fund
node --test firebase-cost.test.js
printf '%s\n' 'exports.firebaseOfficialCost = require("./index.js").firebaseOfficialCost;' > cost-entry.js
npm pkg set main=cost-entry.js
node -e '
const assert=require("node:assert/strict"), functions=require("./");
assert.deepEqual(Object.keys(functions),["firebaseOfficialCost"]);
assert.deepEqual(functions.firebaseOfficialCost.__endpoint.secretEnvironmentVariables,[]);
'
cd "$stage"
python3 cost-config.py check
if [[ "${1:-}" == "--check" ]]; then
  echo "비용 함수 검사 완료 · 설정 읽기와 배포는 실행하지 않았습니다."
  exit 0
fi
echo "생각의 텃밭 비용 설정 확인 중 · 실제 값은 출력하지 않습니다."
python3 cost-config.py prepare
echo "배포 대상 $project · firebaseOfficialCost"
npx --yes firebase-tools@16.0.1 deploy --project "$project" --only functions:firebaseOfficialCost --non-interactive
python3 cost-config.py verify
