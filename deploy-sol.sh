#!/usr/bin/env bash
# Run from Google Cloud Shell with access to idea-pocket-56063.
set -euo pipefail
cd "$(dirname "$0")"
project=idea-pocket-56063
stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT
cp firebase.json index.html sw.js storage-fix.js ai-v2-test-runtime.js blooming-v2-runtime.js blooming-v2-ui-preview.js "$stage/"
mkdir "$stage/functions"
cp functions/*.js functions/package.json "$stage/functions/"
cd "$stage/functions"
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
npm run verify:ai-v2
npm pkg set main=sol-functions.js
targets="$(node -e 'process.stdout.write(Object.keys(require("./")).map(k=>"functions:"+k).join(","))')"
[[ "$targets" == functions:thoughtIndexFragment,* ]]
echo "대상 프로젝트 $project"
echo "$targets"
cd "$stage"
if [[ "${1:-}" == "--check" ]]; then
  echo "로컬 검사 완료 · 배포하지 않았습니다."
  exit 0
fi
[[ $# -eq 0 ]] || exit 2
npx --yes firebase-tools@16.0.1 deploy --project "$project" --only "$targets" --non-interactive
echo "Sol 함수 배포 완료 · 과거 기록 재색인은 실행하지 않았습니다."
