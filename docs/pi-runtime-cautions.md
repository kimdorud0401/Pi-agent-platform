# 저장소에 둔 Pi 런타임(`tools/pi-runtime/`) 주의사항

`npm run setup:pi`는 `tools/pi-runtime/`에 `@earendil-works/pi-coding-agent@1.5.2`를 lock 파일대로 설치합니다(`--ignore-scripts`). 단일 노드 실행기(`tools/single-node.mjs`)는 `NFS_ROOT/agent/runtime/pi/<버전>`이 없을 때 이 폴더를 통째로 복사하고, `npm run test:pi`는 실제 Pi 시험 파일만 차례로 돌리며, `PI_CLI`가 없을 때 이 Pi를 씁니다(`test/pi-cli-default.ts`). `npm test`는 바뀌지 않았습니다(`PI_CLI`가 없으면 실제 Pi 시험을 건너뜀).

## 왜 패키지 폴더만 복사하지 않는가

Pi 1.5.2의 `dist/bundle/cli.js`는 패키지 폴더만 떼어 둬도 `--version`과 경로 차단 계약 시험(`pi-adapter`, `path-guard-pi`)이 통과했습니다. 그러나 묶음 파일 안에 `typebox`, `undici`, `@silvia-odwyer/photon-node`를 바깥에서 불러오는 곳이 있어, 확장이나 이미지 처리에서 깨질 수 있습니다. 그래서 의존 패키지를 포함한 `node_modules` 전체를 복사합니다.

## 왜 `npm test`에 넣지 않았나

Windows 11에서 `npm test`가 기본으로 이 Pi를 쓰게 하자(실제 Pi 시험 61개가 더 돎) 전체 실행 열한 번 중 네 번이 시험 하나씩 실패했습니다. 실패한 곳은 매번 달랐습니다: `path-guard-pi`의 Pi 프로세스 종료(502 `agent process exited`), `agent-to-agent-pi`의 MCP 시간 제한 시험, `messenger-bridge/server.test.ts`의 `ECONNRESET`. 실제 Pi 없이 돌린 다섯 번은 모두 통과했습니다. 실제 Pi 시험만 하나씩 차례로 돌린 세 번(`npm run test:pi`, 약 119초)은 모두 통과했습니다(190 통과, 16 건너뜀. 잰 커밋은 기록에 없고 이 문장은 커밋 bb3910a에서 적었습니다). 동시에 도는 실제 Pi 프로세스의 부하로 시간에 민감한 시험이 흔들리는 것으로 보지만(추정) 원인은 따로 확인하지 않았습니다. `PI_CLI`를 주고 `npm test`를 돌리면 예전처럼 같은 흔들림이 생길 수 있습니다. 이 흔들림과 별개로, 실제 Pi 없이도 20개 스레드 Windows PC에서 기본 동시성(최대 약 90개 node 프로세스)으로 `npm test`를 돌리면 둘에 한 번꼴로 시험이 매번 다른 곳에서 실패했고, 하나씩 따로 돌리면 모두 통과했습니다. 그래서 `npm test`는 `--test-concurrency=8`로 동시에 도는 시험 파일을 8개로 제한합니다(8·6·12개로 각각 여섯 번 돌려 모두 통과했고 8개가 가장 빨랐습니다). `PI_CLI`를 준 `npm test`는 이 제한으로도 위의 흔들림이 없어졌는지 확인하지 않았습니다.

2026-12-01에는 하나씩 차례로 돌려도 같은 증상이 나왔습니다. `test/contract/path-guard-pi.test.ts`만 돌렸을 때 브랜치 `refactor/path-overlap`(커밋 c643d9c)에서 여덟 번 중 세 번, 시험 하나씩이 502 `agent process exited`로 실패했고(Pi 프로세스가 약 0.4초 만에 끝남), 실패한 시험은 매번 달랐습니다. 같은 날 `main`(237b83b)에서 돌린 다섯 번은 모두 통과했습니다. 그 브랜치는 `path-guard.ts`와 `pi-adapter.ts`를 바꾸지 않았으므로 변경 때문은 아니라고 보지만(추정), 횟수가 적어 가려내지 못했고 Pi가 왜 끝나는지는 확인하지 않았습니다.

## 확인한 것

- Windows 11에서 실제 `tools/pi-runtime`을 임시 `NFS_ROOT`로 복사(약 11초)한 뒤, 복사된 `cli.js`로 `test/contract/path-guard-pi.test.ts`가 통과했습니다(22개 통과, 심볼릭 링크 3개는 Windows라 건너뜀. 이 문장은 커밋 bb3910a에서 적었습니다).
- 2026-11-27(잰 커밋은 기록에 없고 이 줄과 다음 줄은 커밋 2b24205에서 적었습니다. 지금 시험 수가 아닙니다) Linux(Docker `node:22-bookworm`, Node 22.23.5, root가 아닌 `node` 사용자, Docker Desktop의 WSL2 커널 6.6, ripgrep 13·fd 8.6): `npm run typecheck` 통과. `npm run setup:pi` 뒤 `npm run test:pi`가 네 번 모두 통과(193 통과, 12 건너뜀: 컨테이너 시험 11개는 `CONTAINER_TEST_*`가 없어서, 1개는 Windows 전용). 실행기가 `/tmp/sn/nfs/agent/runtime/pi/1.5.2`로 복사한 Pi를 `PI_CLI`로 준 `test:pi`도 통과(193 통과). 관문 → 에이전트 서버 → Pi 전체 흐름(`service-pi`)도 그 안에 있습니다.
- 같은 환경의 `npm test`: `--init` 없이 띄운 컨테이너에서는 `container-session.test.ts`의 "임대를 잃으면 rm -f로 내림"이 매번 실패했습니다(내린 가짜 런타임 프로세스가 좀비로 남아 `kill(pid, 0)`이 살아 있다고 답함. 컨테이너의 1번 프로세스가 자식을 거두지 않기 때문으로 추정). `docker run --init`으로는 세 번 중 두 번 통과(1155 통과)했고, 한 번은 시간에 민감한 시험 2개(`C1: 시간 초과는 504`, 임대 만료 일꾼 시험)가 실패했습니다. 그 파일만 따로 세 번 돌리면 한 번 1개가 실패했습니다. 이 변경과 관계없는 기존 시험이며, 원인은 따로 확인하지 않았습니다.
- 복사, 이미 있는 폴더를 건드리지 않음, `cli.js` 없는 폴더를 지우지 않음, 원본이 없을 때 안내 한 줄은 `test/tools/single-node.test.ts`에서 가짜 원본으로 시험합니다.

## 확인하지 않은 것과 남은 위험

- **실제 모델로 채팅하기, 컨테이너 격리 세션(podman/docker)이 복사한 런타임을 읽는 것**은 시험하지 않았습니다. Linux의 실제 Pi 시험은 가짜 모델로만 돌았습니다.
- **사내 npm 미러에서 `npm run setup:pi`**는 시험하지 않았습니다. lock 파일의 `resolved` 주소는 공개 레지스트리지만 npm은 설정된 레지스트리로 바꿔 받습니다(`replace-registry-host` 기본값).
- 복사가 끊기면 `<버전>.tmp-<pid>` 폴더가 남습니다. 실행기는 지우지 않으므로 직접 지웁니다.
- 저장소 쪽 Pi 버전을 올려도 이미 복사된 버전 폴더는 바뀌지 않습니다. 새 버전은 새 폴더로 복사되고, 프로파일의 `runtimeVersion`을 바꿔야 쓰입니다.
- 여러 대 운영은 이 복사를 쓰지 않습니다. `runtime/`은 `ops` 계정이 설치 장(runbook 2장)의 순서로 설치합니다.
