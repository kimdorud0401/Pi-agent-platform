# 스킬 보관함 주의사항

스킬 보관함은 관리자가 관리 화면 **스킬**에서 스킬을 보관함(`<NFS>/agent/skill-library/<이름>/`)에 올리고, 프로파일에 배정하는 기능입니다. 배정된 스킬은 프로파일로 복사하지 않고, 에이전트 서버가 세션을 시작할 때 보관함의 그 폴더를 `--skill`로 Pi에 넘깁니다(Pi 1.5 이상).

설계는 `docs/superpowers/specs/2026-12-14-skill-library-reference-design.md`, 결정의 이유는 `docs/adr/0010-sessions-read-skills-from-the-skill-library.md`에 있습니다.

## 잰 값

조건: 2026-12-14, 이 PC(Windows 11, 로컬 NTFS 디스크, NFS 아님), Node 24.15.0. 세션 시작은 `tools/bench/skill-start.mjs --runs 5`(실제 Pi 없이 `createSessionStart(...).specFor`만, 다섯 번의 중앙값), 올리기 메모리는 `tools/bench/skill-upload-mem.mjs --mib <n>`(관문 프로세스의 RSS 기준값과 최댓값). 세 프로파일은 옛 관문이 남긴 모양(보관함에 스킬, 프로파일의 `agent/skills/`에 사본, `profile.json`의 `skills`)으로 손으로 만들었습니다. 50 MiB 올리기의 "앞"은 그 코드의 한도(합계 2 MiB, 본문 4 MiB) 때문에 413이라 잴 수 없습니다. 파일은 잰 바로 앞에 쓴 것이라 OS 캐시에 있었습니다. 처음 읽는 NFS에서는 "앞"의 복사가 이보다 느립니다. "뒤"의 올리기 최대 RSS는 20 ms마다 잰 값이고, 괄호 안은 `process.resourceUsage().maxRSS`입니다.

| 경우 | 앞(`47e6d2f`) | 뒤 |
|---|---|---|
| 세션 시작, 스킬 0개 | 2.1 ms | 2.3 ms |
| 세션 시작, 작은 스킬 10개 | 50 ms | 5.2~5.9 ms |
| 세션 시작, 50 MiB 스킬 하나 | 20 ms | 2.9~3.1 ms |
| 올리기 2 MiB(관문 RSS 기준 → 최대) | 133 → 147 MiB (200) | 133 → 147 MiB (maxRSS 147, 200) |
| 올리기 50 MiB | 잴 수 없음 (413) | 133 → 387~452 MiB (maxRSS 404, 200), 세 번 |

- 세션 시작은 스킬을 복사하지 않으므로 스킬의 크기와 거의 관계가 없어졌습니다(50 MiB 스킬도 스킬 0개와 1 ms 안쪽 차이).
- 50 MiB 올리기는 관문의 메모리를 기준값보다 약 250~320 MiB(올린 크기의 5~6배) 더 씁니다. 요청 본문(base64 문자열, 약 70 MB)과 그것을 푼 바이트, JSON 해석이 한꺼번에 메모리에 있기 때문입니다. 관문에 메모리 한도(컨테이너의 `--memory`, systemd의 `MemoryMax=`)를 둔다면 평소 사용량에 올리기 하나당 400 MiB 이상을 더해 둡니다. 관리자 두 명이 동시에 올리면 그만큼 더 씁니다(동시 올리기는 재지 않았습니다).
