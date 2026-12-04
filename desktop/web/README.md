# 앱 화면 (desktop/web)

데스크탑 앱(MAGENTA Cowork)이 창에 띄우는 화면입니다. 관문의 웹 화면(`web/`)과 따로 갑니다. 결정의 이유는 `docs/adr/0006-app-screen-is-a-separate-copy-of-the-web-screen.md`, 설계는 `docs/superpowers/specs/2026-12-04-app-screen-design.md`입니다.

## 출발점

`main`의 커밋 `b53b81d`에서 `web/`의 `package.json`, `package-lock.json`, `vite.config.ts`, `tsconfig.json`, `index.html`, `src/`를 그대로 복사해 시작했습니다(`package.json`의 `name`만 `magenta-cowork-web`).

## 만들기

```sh
npm run build:app-web      # 저장소 루트. npm --prefix desktop/web ci 뒤 vite build. 결과는 desktop/web/dist/
```

시험(`test/desktop-web/`)을 돌리기 전에도 `npm --prefix desktop/web ci`가 필요합니다.

## 규칙

- 이 폴더의 어떤 파일도 `web/`을 가져오지 않습니다(`../../web`, `../web` 금지). 시험(`test/desktop-web/`)도 `desktop/web/src`만 봅니다.
- 웹 화면에 생긴 변화는 저절로 오지 않습니다. 복사한 뒤 웹 화면이 바뀐 곳은 이 명령으로 찾습니다.

```sh
git log b53b81d.. -- web
```
