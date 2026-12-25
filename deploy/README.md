# 생각의 텃밭 함수 자동 배포

대상은 `hyogiman/pck`의 `main`과 `idea-pocket-56063`의 `us-central1`입니다. 실행 결과는 [Thought Garden Firebase](https://github.com/hyogiman/pck/actions/workflows/firebase-functions.yml)에서 확인합니다.

## 변경 반영

- 화면만 수정할 때는 서버 배포 요청을 만들지 않습니다.
- 서버를 바꿀 때는 변경된 코드와 함께 `deploy/firebase-release.json`을 갱신합니다. 매번 새 `release` 값과 영향을 받는 **기존 함수 이름**만 넣습니다. 공통 모듈을 수정했다면 이 모듈을 사용하는 함수도 포함합니다. 실제 함수 목록은 `deploy/firebase.py`의 `TARGETS`에서 확인합니다.
- 저장소의 `functions/` 파일만 수정한 경우 테스트만 실행됩니다. 배포 요청 파일을 변경한 푸시에서만 대상 함수를 갱신합니다. 같은 요청 파일로 재배포하려면 `release` 값을 변경합니다.
- GitHub Actions에서 검사와 배포가 각각 성공했는지 확인합니다. 일부 함수만 실패한 경우 성공한 함수는 이미 바뀌었을 수 있습니다. 작업 상태를 확인한 뒤 실패한 함수만 새 요청으로 지정합니다. 이전 버전으로 복구할 때는 필요한 코드를 되돌리고 새 요청을 만듭니다.

예를 들어 정원사의 질문 생성만 변경한 경우 다음처럼 요청합니다.

```json
{
  "release": "gardener-example-01",
  "functions": ["studioGardenerQuestion"]
}
```

빈 목록 `[]`으로 갱신하거나 Actions에서 **Run workflow**를 실행하면 인증과 배포 권한을 확인합니다. 두 경우 모두 운영 함수는 갱신하지 않습니다. 대상이 있는 요청은 단기 인증을 거쳐 기존 함수의 `buildConfig.source`만 교체합니다. 실행 계정, 환경 변수, API 키 연결, 공개 범위는 유지합니다. 함수 신설·삭제, 런타임 변경, 트리거 변경, 권한 변경, 재색인, 데이터 이전은 자동 실행하지 않습니다.

## 연결 관리

`deploy/connect.py`는 Google Cloud Shell에서 최초 1회 실행하는 관리용 스크립트입니다. GitHub 저장소와 소유자 ID, 브랜치, 워크플로 경로 및 이벤트를 제한하는 Workload Identity Federation 공급자와 전용 서비스 계정을 구성합니다. 개인 로그인 토큰이나 서비스 계정 키를 저장하지 않습니다.

`main`에 쓸 수 있는 사람은 배포 코드도 변경할 수 있으므로 저장소 쓰기 권한을 제한하고 특히 워크플로와 배포 스크립트 변경을 검토합니다. 자동 배포를 멈추려면 위 Actions 화면에서 워크플로를 비활성화합니다. 새 인증까지 차단하려면 Google Cloud IAM의 워크로드 아이덴티티 제휴에서 `pck-github-main` 풀의 `pck-actions` 공급자를 사용 중지합니다. 이미 시작된 배포는 완료 여부를 별도로 확인합니다.
