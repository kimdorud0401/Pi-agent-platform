# lot 위키 개선 후보 (improve4)

2026-11-20 작성. 웹 조사(Karpathy "LLM Wiki" 패턴, 로그 템플릿 묶기 연구)와 코드 읽기로 정리했다. 사용자가 "킵해두자"고 해서 전부 **보류**다.

| # | 항목 | 효과 | 크기 | 상태 |
|---|---|---|---|---|
| W1 | 로그 압축 전처리: 숫자·시각·ID를 가리고 같은 틀의 줄을 `[×N] 틀 (첫 파일:줄 ~ 끝 파일:줄)`로 묶어 보낸다. 새 의존성 없이 | 묶음 수·토큰 감소(미측정) | 보통 | 보류 |
| W2 | `issues/`·`systems/` 페이지 YAML 머리말(status, updated, systems, sources) + 서비스가 만드는 `index.md` | 목차 재작성 토큰 제거, 현황 탭에 미해결 수 | 작음~보통 | 보류 |
| W3 | 결정적 점검: 끊긴 링크, 고아 페이지, 파일 이름, 머리말 누락, 크기. 결과를 `log.md`·현황 탭·다음 프롬프트에 | 비용 없이 품질 유지 | 작음 | 보류 |
| W4 | 주기 모델 점검: 로그 없이 위키만 읽고 모순·낡은 이슈·중복 정리 | 묶음 단위 수정의 어긋남 보정 | 보통 | 보류 |
| W5 | 스키마 분리: 안전 규칙만 코드에, 페이지 구성·이슈 틀·현장 용어는 프로파일 `WIKI.md` | 배포 없이 조정 | 작음 | 보류 |
| W6 | 채팅 lot 세션에 "위키는 지도, 근거는 `파일:줄`로 원본 확인" 지시 | 위키만 보고 답할 때의 부정확함 감소 | 아주 작음 | 보류 |

권하지 않음: GraphRAG·벡터 DB(lot당 위키가 작음), 채팅 답의 위키 자동 저장(쓰기 권한 위험).

출처: https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f , https://developers.redhat.com/articles/2026/05/28/logan-large-scale-log-analysis-small-language-models , https://aclanthology.org/2026.tacl-1.29.pdf , https://arxiv.org/html/2502.11371v2
