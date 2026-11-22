# Web Console Theme Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the web UI a navy/cyan "agent console" look with a user-chosen dark/light theme (dark by default) and a moving particle orb behind the empty chat screen and the login screen.

**Architecture:** Colors stay in the existing CSS variables in `web/src/style.css`; only values change, and the light block moves from an OS media query to `:root[data-theme="light"]`. A small pure module `theme.ts` reads/saves/applies the choice. The orb is a canvas: pure math in `orb.ts` (testable), drawing and lifecycle in `Orb.tsx`.

**Tech Stack:** React 18, plain CSS, Canvas 2D, `node --test` (no DOM in tests).

**Spec:** `docs/superpowers/specs/2026-11-23-web-console-theme-design.md`

## Global Constraints

- No new dependencies, no web fonts, no external URLs (`test/web/no-external.test.ts` must pass).
- CSP is `script-src 'self'`: no inline `<script>` in `web/index.html`.
- No endpoint, API or behavior change. Brand text stays "Agent Chat". UI strings are Korean.
- Text contrast at least 4.5:1 in both themes; focus ring stays visible.
- CSS variable names do not change (admin screens rely on them).
- TSX changes are limited to class names, wrappers, the toggle button and the orb.
- Commit messages end with the two attribution lines used in this repo's recent commits by this session (Co-Authored-By / Claude-Session).
- Full check before each commit: `npm run typecheck && npm --prefix web run build && npm test`.

## Review Focus

1. Storage blocked (private mode, policy): theme choice must still work for the tab and never throw. → Task 1 test.
2. Stored value is garbage (`"blue"`, empty): must fall back to dark. → Task 1 test.
3. Slow machine / remote desktop: orb must shed points, then go still, not stutter forever. → Task 3 test (`nextScale`).
4. OS "reduce motion" on: one still frame, no animation loop. → Task 3 browser check.
5. Theme switched while the orb is on screen: orb recolors without reload. → Task 3 browser check.

---

### Task 1: Theme choice (dark default, user toggle)

**Files:**
- Create: `web/src/theme.ts`, `test/web/theme.test.ts`
- Modify: `web/src/style.css:1-3,59-91` (selectors only), `web/src/main.tsx`, `web/src/App.tsx:100-104` (header), `web/src/Login.tsx`, `web/src/icons.tsx` (add `sun`, `moon`), `web/src/md.ts:58-61`, `web/index.html:6`

**Interfaces:**
- Produces (`web/src/theme.ts`):
  - `export type Theme = "dark" | "light"`
  - `export function loadTheme(s?: Pick<Storage, "getItem">): Theme` — key `"theme"`, default storage `localStorage`; anything but `"light"` → `"dark"`; storage throwing → `"dark"`.
  - `export function saveTheme(t: Theme, s?: Pick<Storage, "setItem">): void` — swallows storage errors.
  - `export function applyTheme(t: Theme, el?: { dataset: Record<string, string | undefined> }): void` — sets `el.dataset.theme = t`; default `document.documentElement`.
  - `export function currentTheme(el?): Theme` — reads `dataset.theme`, `"light"` or else `"dark"`.
  - `export function ThemeToggle(): JSX.Element` may live in `web/src/ui.tsx` instead (it needs React); a `ghost icon` button, `aria-label`/`title` "밝은 테마로" when dark, "어두운 테마로" when light; click = apply + save + re-render, and dispatches `window` event `"themechange"`.

- [ ] **Step 1: Write the failing tests** in `test/web/theme.test.ts` (fake storage as in `test/web/draft.test.ts`):

```ts
test("theme: 저장된 값이 없으면 어두움", () => { assert.equal(loadTheme(fake()), "dark"); });
test("theme: 저장하고 다시 읽음", () => { const s = fake(); saveTheme("light", s); assert.equal(s.m.get("theme"), "light"); assert.equal(loadTheme(s), "light"); });
test("theme: 이상한 값은 어두움", () => { const s = fake(); s.m.set("theme", "blue"); assert.equal(loadTheme(s), "dark"); });
test("theme: 저장소가 예외를 던져도 어두움으로 동작", () => { const boom = () => { throw new Error("denied"); }; assert.equal(loadTheme({ getItem: boom }), "dark"); assert.doesNotThrow(() => saveTheme("light", { setItem: boom })); });
test("theme: 적용하면 data-theme가 바뀜", () => { const el = { dataset: {} as Record<string, string | undefined> }; applyTheme("light", el); assert.equal(el.dataset.theme, "light"); assert.equal(currentTheme(el), "light"); applyTheme("dark", el); assert.equal(currentTheme(el), "dark"); });
```

- [ ] **Step 2:** Run `node --test test/web/theme.test.ts` — expect FAIL (module not found).
- [ ] **Step 3:** Implement `theme.ts` per Interfaces. `theme.ts` must not touch `document`/`localStorage` at import time (tests have no DOM): defaults are resolved inside the functions.
- [ ] **Step 4:** Run the test — expect PASS.
- [ ] **Step 5:** `main.tsx`: call `applyTheme(loadTheme())` before `createRoot(...)`.
- [ ] **Step 6:** `style.css`: replace `@media (prefers-color-scheme: light) { :root { ... } }` with `:root[data-theme="light"] { ... }` (same values for now); update the line-1 comment to "dark is the default, the user picks light". `index.html`: keep `<meta name="color-scheme" content="dark light">`.
- [ ] **Step 7:** Add `sun` and `moon` paths to `icons.tsx` (16px grid, 1.5 stroke like the others). Add the toggle: in `App.tsx` header right before `.who`; in `Login.tsx` inside the card (top-right corner, `type="button"`).
- [ ] **Step 8:** `md.ts`: replace `matchMedia("(prefers-color-scheme: light)").matches` with `currentTheme() === "light"`; keep the existing `shortcut:` comment (wording: "theme is read at first use only; reload after switching").
- [ ] **Step 9:** Full check (see Global Constraints) — all pass.
- [ ] **Step 10:** Commit: `feat(web): user-chosen dark/light theme, dark by default`

### Task 2: Navy/cyan colors and glow

**Files:**
- Create: `test/web/contrast.test.ts`
- Modify: `web/src/style.css` (token blocks; glow on `.card`, inputs, `button.primary`, `.login form`)

**Interfaces:**
- Consumes: `:root` (dark) and `:root[data-theme="light"]` blocks from Task 1.
- Produces: same variable names with new values. Dark targets (implementer may tune within contrast limits): `--bg` ≈ `#06141f`, `--surface` ≈ `#0a1c2a`, `--surface-2` ≈ `#0f2636`, `--border` ≈ `#17384b`, `--text` ≈ `#e6f4fa`, accent cyan ≈ `#22c3e6`, `--accent-text` ≈ `#6fdcf5`, `--ring` cyan. `--on-accent` becomes dark navy if white fails 4.5:1 on `--accent`. Light: neutrals stay, accent family becomes a darker cyan/teal (≈ `#0b7f9c`) that passes 4.5:1 with white.
- New variable allowed: `--glow` (dark: `0 0 0 1px rgb(34 195 230 / .18), 0 0 18px rgb(34 195 230 / .12)`; light: `none`).

- [ ] **Step 1: Write the failing test** `test/web/contrast.test.ts`: read `web/src/style.css`, parse hex values of the two token blocks (regex on `--name: #hex;`), compute WCAG contrast, and assert ≥ 4.5 for each pair in both themes: `--text`/`--bg`, `--text-muted`/`--bg`, `--text-muted`/`--surface`, `--text-subtle`/`--bg`, `--accent-text`/`--bg`, `--on-accent`/`--accent`, `--danger`/`--bg`, `--success`/`--bg`, `--warn`/`--bg`. Also assert dark `--accent` is cyan (green channel > red channel + 60). Today's indigo `#5e6ad2` fails that assertion, which is what makes the test fail first.
- [ ] **Step 2:** Run it — expect FAIL on the cyan assertion.
- [ ] **Step 3:** Change the token values in both blocks; add `--glow` and apply it (`box-shadow`) to `.card`, focused inputs/textarea/select, `button.primary`, `.login form`. Do not touch layout rules.
- [ ] **Step 4:** Run the test — expect PASS. Then full check.
- [ ] **Step 5:** Commit: `feat(web): navy and cyan console colors with soft glow`

### Task 3: Moving orb background

**Files:**
- Create: `web/src/orb.ts`, `web/src/Orb.tsx`, `test/web/orb.test.ts`
- Modify: `web/src/App.tsx:119` (empty chat state), `web/src/Login.tsx`, `web/src/style.css` (`.orb`, `.main`/`.login` positioning)
- Reference (throwaway, do not import): the approved spike's `startOrb` — its point recipe, projection and draw order are the approved look. Its source is pasted at the end of this task.

**Interfaces:**
- Produces (`web/src/orb.ts`, pure, no DOM):
  - `export function orbPoints(scale = 1): Float32Array` — flat `[x, y, z, brightness, ...]`, fixed seed 7 (same shape every load). Counts at scale 1: core 1100, two bands 750 each, 26 filaments × 75, shell 1300 → 5850 points; each count is `Math.round(n * scale)`.
  - `export function nextScale(avgFrameMs: number, scale: number): number` — `avgFrameMs <= 24` → same scale; else `1 → 0.5`, `0.5 → 0` (0 = still picture).
- Produces (`web/src/Orb.tsx`): `export function Orb(): JSX.Element` — `<canvas className="orb" aria-hidden="true" />`.

- [ ] **Step 1: Write the failing tests** `test/web/orb.test.ts`:

```ts
test("orb: 점 개수와 같은 모양", () => { const a = orbPoints(), b = orbPoints(); assert.equal(a.length, 5850 * 4); assert.deepEqual(a, b); assert.equal(orbPoints(0.5).length, 2925 * 4); });
test("orb: 점이 구 근처에 있음", () => { const p = orbPoints(); for (let i = 0; i < p.length; i += 4) { assert.ok(Math.hypot(p[i], p[i + 1], p[i + 2]) < 2.5); assert.ok(p[i + 3] > 0 && p[i + 3] <= 1); } });
test("orb: 느리면 점을 줄이고, 더 느리면 정지", () => { assert.equal(nextScale(16.7, 1), 1); assert.equal(nextScale(30, 1), 0.5); assert.equal(nextScale(30, 0.5), 0); assert.equal(nextScale(16.7, 0.5), 0.5); });
```

- [ ] **Step 2:** Run `node --test test/web/orb.test.ts` — expect FAIL.
- [ ] **Step 3:** Implement `orb.ts` from the spike's generator (same PRNG, same distributions, counts above).
- [ ] **Step 4:** Run the test — expect PASS.
- [ ] **Step 5:** Implement `Orb.tsx`: one `useEffect` that sizes the canvas (DPR capped at 2, `ResizeObserver`), draws like the spike, and returns a cleanup that cancels rAF and removes every listener (StrictMode mounts twice). Requirements:
  - Colors from CSS variables on the canvas element: `--orb-dot`, `--orb-core` (space-separated RGB triples, e.g. `120 220 245`), `--orb-glow` (`1` or `0`). Re-read on the `"themechange"` window event.
  - `prefers-reduced-motion: reduce` → draw one frame, no loop. `document.hidden` → stop the loop; resume on `visibilitychange`.
  - Pace guard: average the first 60 frame intervals; `scale = nextScale(avg, scale)`; if it changed, regenerate points and measure once more; at `0` draw one frame and stop.
- [ ] **Step 6:** CSS: `.orb { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }`; dark tokens `--orb-dot: 120 220 245; --orb-core: 150 235 255; --orb-glow: 1`; light tokens: a muted teal dot, `--orb-glow: 0`. Make `.main` and `.login` `position: relative; overflow: hidden`, and keep their content above the canvas (`position: relative` on `.empty` and the login form).
- [ ] **Step 7:** Place `<Orb />`: in `App.tsx` only in the branch that renders `세션을 선택하세요.` (not while a session is open); in `Login.tsx` as the first child of `<main className="login">`. On the login screen the card background stays opaque so text contrast is unchanged.
- [ ] **Step 8:** Full check — all pass.
- [ ] **Step 9:** Commit: `feat(web): moving particle orb behind the empty chat and login screens`

**Approved spike source** (copy the math, not the file): `scratchpad/orb-spike.html` in the session scratch folder; the coordinating session pastes its `startOrb` function into the implementer's prompt.

### Task 4: Docs and browser check

**Files:**
- Modify: `docs/design-overview.html` (F26 row ~line 489, screen paragraph ~line 574, wireframe ~line 654 if it shows the header or empty screen), `docs/runbook.md:1292`, `docs/ops-manual.html` (only if it describes the theme or the header buttons — grep `밝은|어두운|테마|로그아웃`), `web/src/style.css` line-1 comment if stale.

- [ ] **Step 1:** Update the docs from the final code: default is dark regardless of the OS; the user switches with the header/login button; the choice is kept in the browser (`localStorage` key `theme`); Mermaid follows the chosen theme after a reload; the orb appears on the empty chat and login screens, stops under "reduce motion", sheds points on slow machines. Names and button labels are copied from the code.
- [ ] **Step 2:** Browser check (Aside, `mcp__aside__repl`) against a running gateway with the built web: login, empty chat, open conversation, two admin screens — each in dark and light, at 1400px and 390px wide. Confirm: toggle works and survives reload; no horizontal scroll at 390px; orb only on login and empty chat; focus ring visible on the toggle.
- [ ] **Step 3:** Record anything not verified (low-end PC, remote desktop, 4K) in the spec's "한계" line or a short note in `docs/design-overview.html`'s screen section.
- [ ] **Step 4:** Full check, then commit: `docs: console theme, theme choice and orb background`

### Task 5: Collapsible left menu (added by the user mid-plan, 2026-11-23: "좌측 네비게이션 바는 접을 수 있게 해줘")

**Files:**
- Create: `web/src/nav-mini.ts`, `test/web/nav-mini.test.ts`
- Modify: `web/src/App.tsx` (nav markup + state), `web/src/icons.tsx` (one chevron icon), `web/src/style.css` (`.nav-mini` rules), `docs/design-overview.html` (screen section: one sentence), `docs/superpowers/specs/2026-11-23-web-console-theme-design.md` (one bullet under 설계)

**Behavior:**
- The left menu (`<nav className="nav">`, the list 채팅/라이브러리/관리 묶음 — not the session list `.side`) can be collapsed to an icon-only rail and expanded again.
- Collapsed: width about 52px, only the 16px icons show, group headings (`.nav-head`) are hidden (a thin divider between groups instead), the current item keeps its `aria-current` highlight. Each item keeps an accessible name and shows its label as a tooltip (`title`).
- A button at the bottom of the menu toggles it: label "메뉴 접기" when expanded, "메뉴 펼치기" when collapsed (`aria-label` and `title`; when expanded the text "메뉴 접기" is also visible next to the icon). It is a real `<button type="button">` with `aria-expanded`.
- The choice is kept in `localStorage` key `"navMini"` (`"1"` = collapsed; anything else or a storage error = expanded) and survives a reload.
- Only where the menu is a visible column. In the phone drawer (max-width 720px) and the mid-width chat overlay (`.nav-float`, 721–1024px) the menu always shows full labels and the collapse button is hidden — those already have the header "메뉴" button. Do not change that drawer/overlay logic (`navOpen`, `open`, `navFloat`, `refocus`, `go`, `pick`).
- No endpoint or other behavior change. UI strings are Korean. No new dependencies.

**Interfaces:**
- `web/src/nav-mini.ts` (pure, no DOM at import; same injectable-storage pattern as `web/src/theme.ts`):
  - `export function loadNavMini(s?: Pick<Storage, "getItem">): boolean`
  - `export function saveNavMini(on: boolean, s?: Pick<Storage, "setItem" | "removeItem">): void` — `"1"` when on, removes the key when off; swallows storage errors.
- `App.tsx`: `const [mini, setMini] = useState(loadNavMini)`; root class adds `nav-mini` when `mini`; each nav item's label is wrapped in a `<span>` and the button gets `title={VIEWS[v]}`; when collapsed also `aria-label={VIEWS[v]}`.

- [ ] **Step 1: Write the failing tests** `test/web/nav-mini.test.ts` (fake storage as in `test/web/theme.test.ts`):

```ts
test("navMini: 저장된 값이 없으면 펼침", () => { assert.equal(loadNavMini(fake()), false); });
test("navMini: 접으면 저장하고, 펼치면 지움", () => { const s = fake(); saveNavMini(true, s); assert.equal(s.m.get("navMini"), "1"); assert.equal(loadNavMini(s), true); saveNavMini(false, s); assert.equal(s.m.size, 0); assert.equal(loadNavMini(s), false); });
test("navMini: 저장소가 예외를 던져도 펼침으로 동작", () => { const boom = () => { throw new Error("denied"); }; assert.equal(loadNavMini({ getItem: boom }), false); assert.doesNotThrow(() => { saveNavMini(true, { setItem: boom, removeItem: boom }); saveNavMini(false, { setItem: boom, removeItem: boom }); }); });
```

- [ ] **Step 2:** Run `node --test test/web/nav-mini.test.ts` — expect FAIL (module not found).
- [ ] **Step 3:** Implement `nav-mini.ts`; run the test — expect PASS.
- [ ] **Step 4:** `App.tsx` + `icons.tsx` + `style.css` per Behavior. CSS: scope the collapsed rules so they do not apply inside the phone drawer or the `.nav-float` overlay (put them in `@media (min-width: 721px)` and exclude `.nav-float`, or reset them in those blocks). Width change may animate (`transition: width .15s`); the global reduced-motion rule already neutralises transitions.
- [ ] **Step 5:** Docs: one sentence in `docs/design-overview.html`'s screen section and one bullet in the spec, with the button labels copied from the code.
- [ ] **Step 6:** Full check `npm run typecheck && npm --prefix web run build && npm test` — all pass.
- [ ] **Step 7:** Commit: `feat(web): collapsible left menu (icon rail), choice kept in the browser`
