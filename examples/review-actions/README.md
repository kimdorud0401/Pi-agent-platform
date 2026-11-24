# GitHub Actions로 PR 검토 요청하기

처음이라면 [예제 설명서](../../docs/examples-guide.md)부터 읽는다. 리뷰 연결 서비스를 켜는 순서 전체는 [PR 자동 코드 리뷰 안내서](../../docs/guide-code-review.md)에 있다.

- `review.yml`: PR이 열리거나 바뀔 때 리뷰 연결 서비스의 `POST /review`를 한 번 부르는 워크플로. 서비스는 202로 바로 답하고, 검토는 뒤에서 한다.

저장소의 `.github/workflows/review.yml`로 복사해 쓴다. 이벤트 종류는 `opened`, `reopened`, `ready_for_review`, `synchronize`다.

## 시크릿 두 개

저장소(또는 조직) 설정의 Actions 시크릿에 넣는다.

| 시크릿 | 뜻 |
|---|---|
| `REVIEW_BRIDGE_URL` | 리뷰 연결 서비스 주소. 끝에 `/`를 붙이지 않는다 |
| `REVIEW_TRIGGER_KEY` | 서비스의 `REVIEW_TRIGGER_KEY` 설정값과 같아야 한다 |

## 알아둘 것

- 러너가 서비스 주소에 닿아야 한다. 서비스가 사내망에만 열려 있으면 그 망 안의 러너를 쓴다. `review.yml`의 `runs-on: self-hosted`를 `[self-hosted, 라벨]`처럼 바꾸면 러너를 고를 수 있다.
- 웹훅을 쓰면 이 파일은 필요 없다.
- 본문은 `{"github":"owner/repo","number":12}` 꼴이다. 저장소는 서비스의 저장소 목록에 있어야 한다.

## 응답 코드

| 코드 | 뜻 |
|---|---|
| 202 | 받았다. 검토는 뒤에서 한다 |
| 400 | 본문이 틀렸다(`github` 문자열, `number` 1 이상 정수) |
| 401 | 키가 틀렸다 |
| 404 | 저장소 목록에 없다(`{"error":"repository not configured"}`), 또는 이 입구가 켜져 있지 않다(서비스에 `REVIEW_TRIGGER_KEY`가 없음) |

`curl --fail-with-body`라서 202가 아니면 단계가 실패하고 응답 본문이 로그에 남는다.
