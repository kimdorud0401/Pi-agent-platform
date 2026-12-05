import { useCallback, useEffect, useState } from "react";
import { api, errText } from "../api.ts";
import { PI15 } from "./gate.ts";
import { assignChanges, bodyOf, formOf, hiddenOf, serverPart, type McpForm, type McpProfile, type StoredMcp } from "./mcp-form.ts";
import { leaveOk, setUnsaved } from "./unsaved.ts";
import { PageHeader } from "../ui.tsx";

export type { StoredMcp };
type Tools = { ok: boolean; ms: number; tools?: { name: string; description: string }[]; error?: string };
type SaveResult = { ok: true; rewritten: string[]; failed: { profile: string; error: string }[] };
type Options = { command: boolean; profiles: McpProfile[] };

const inUse = (s: StoredMcp | null) => (s?.usedBy.length ? `프로파일 ${s.usedBy.join(", ")}에 배정되어 있습니다. 먼저 배정을 푸세요.` : "이 서버가 배정된 프로파일이 있습니다. 먼저 배정을 푸세요.");
const COMMAND_OFF = "이 관문은 명령 서버 등록이 꺼져 있습니다 (MCP_COMMAND_SERVERS). 배정을 풀거나 삭제하는 것만 됩니다.";
// errText turns every 403 into "권한이 없습니다": the password check and the switch answer 403 with their own reason.
const why = (x: unknown) => {
  const e = x as { status?: number; message?: string };
  if (e.message === "wrong password") return "비밀번호가 틀렸습니다";
  if (e.status === 429) return "비밀번호를 여러 번 틀려 잠겼습니다. 5분 뒤에 다시 하세요";
  if (e.message?.startsWith("command MCP servers are switched off")) return COMMAND_OFF;
  return errText(x);
};

function Editor({ stored, opt, onSaved, onDeleted }: { stored: StoredMcp | null; opt: Options; onSaved: (name: string, note: { msg?: string; err?: string }) => void; onDeleted: () => void }) {
  const [f, setF] = useState<McpForm>(() => formOf(stored, opt.profiles));
  const [orig] = useState(() => formOf(stored, opt.profiles));
  const [err, setErr] = useState("");
  const [tools, setTools] = useState<{ busy: boolean; r?: Tools; text?: string }>({ busy: false });
  const [delAsk, setDelAsk] = useState(false);
  const serverDirty = serverPart(f) !== serverPart(orig);
  const assignDirty = [...f.profiles].sort().join() !== [...orig.profiles].sort().join();
  const dirty = serverDirty || assignDirty;
  useEffect(() => { setUnsaved("mcp", dirty); }, [dirty]);
  useEffect(() => () => setUnsaved("mcp", false), []);
  const url = stored ? `/v1/admin/mcp-servers/${encodeURIComponent(stored.name)}` : "/v1/admin/mcp-servers";
  const hidden = hiddenOf(f.hidden);
  const cmd = f.kind === "command";
  // Switched off: a stored command server can only lose assignments or be deleted.
  const locked = cmd && !opt.command;
  // Only the boxes changed: the server itself is not saved again (and a command server does not ask for the password).
  const assignOnly = !!stored && assignDirty && !serverDirty;

  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setErr("");
    const t = f.timeoutSec.trim();
    if (t && !(Number.isInteger(Number(t)) && Number(t) >= 1 && Number(t) <= 600)) { setErr("시간 제한은 1~600초 정수입니다"); return; }
    const name = stored?.name ?? f.name.trim();
    let msg = "저장했습니다", bad = "";
    try {
      if (!stored) { await api(url, { method: "POST", body: { name, ...bodyOf(f, null) } }); msg = "등록했습니다"; }
      else if (!assignOnly) {
        const r = await api<SaveResult>(url, { method: "PUT", body: bodyOf(f, stored) });
        if (r.failed.length) bad = `저장했지만 다음 프로파일의 mcp.json을 다시 쓰지 못했습니다: ${r.failed.map((x) => `${x.profile} (${x.error})`).join(", ")}. 다시 저장하면 재시도합니다.`;
        else if (r.rewritten.length) msg = `저장했습니다. 다시 쓴 프로파일: ${r.rewritten.join(", ")}`;
      }
    } catch (x) { setErr(why(x)); return; }
    // The server is saved; each profile is its own request, so one failure does not undo the others.
    const failed: string[] = [];
    for (const c of assignChanges(opt.profiles, name, f.profiles)) {
      try { await api(`/v1/admin/profiles/${encodeURIComponent(c.profile)}/mcp`, { method: "PUT", body: { servers: c.servers } }); }
      catch (x) { failed.push(`${c.profile} (${why(x)})`); }
    }
    if (failed.length) bad = `${bad} 다음 프로파일의 배정을 바꾸지 못했습니다: ${failed.join(", ")}.`.trim();
    onSaved(name, bad ? { err: bad } : { msg: `${msg}. 실행 중인 세션에는 다음 시작 때 반영됩니다` });
  };
  const del = async () => {
    setErr("");
    try { await api(url, { method: "DELETE" }); onDeleted(); }
    catch (x) { setDelAsk(false); setErr((x as { status?: number }).status === 409 ? inUse(stored) : errText(x)); }
  };
  const loadTools = async () => {
    setTools({ busy: true });
    try {
      const r = await api<Tools>("/v1/admin/mcp-servers/tools", { method: "POST", body: { ...(stored ? { name: stored.name } : {}), url: f.url.trim(), tokenHeader: f.tokenHeader.trim() || "Authorization", ...(f.token ? { token: f.token } : {}) } });
      setTools({ busy: false, r, text: r.ok ? `연결됨 (${r.ms} ms, 도구 ${r.tools?.length ?? 0}개)` : `실패: ${r.error ?? "응답 없음"}` });
    } catch (x) { setTools({ busy: false, text: `실패: ${errText(x)}` }); }
  };
  const flip = (n: string) => setF({ ...f, hidden: (hidden.includes(n) ? hidden.filter((x) => x !== n) : [...hidden, n]).join(", ") });
  const setEnv = (i: number, p: Partial<{ k: string; v: string }>) => setF({ ...f, env: f.env.map((e, j) => (j === i ? { ...e, ...p } : e)) });
  const pick = (n: string) => setF({ ...f, profiles: f.profiles.includes(n) ? f.profiles.filter((x) => x !== n) : [...f.profiles, n] });

  return (
    <form className="card editor" aria-label="MCP 서버 편집" onSubmit={save}>
      <h3>{stored ? stored.name : "새 MCP 서버"}</h3>
      {err && <p role="alert" className="alert">{err}</p>}
      {locked && <p className="alert info">{COMMAND_OFF}</p>}
      {!stored && <label className="field">이름 (영문 소문자·숫자·-, 바꿀 수 없음)<input required pattern="[a-z0-9][a-z0-9\-]{0,31}" maxLength={32} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>}
      {!stored && opt.command && (
        <fieldset><legend>종류 (바꿀 수 없음)</legend>
          <label><input type="radio" name="kind" checked={!cmd} onChange={() => setF({ ...f, kind: "remote" })} /> 원격 — 주소로 접속하는 서버 (streamable HTTP)</label>
          <label><input type="radio" name="kind" checked={cmd} onChange={() => setF({ ...f, kind: "command" })} /> 명령 — 에이전트 서버가 세션마다 명령으로 띄우는 서버 (stdio)</label>
        </fieldset>)}
      <fieldset disabled={locked}>
        {cmd ? <>
          <label className="field">명령 (실행 파일 하나)<input required className="mono" maxLength={500} placeholder="예: node" value={f.command} onChange={(e) => setF({ ...f, command: e.target.value })} /></label>
          <label className="field">인자 (한 줄에 하나, 경로는 절대 경로)<textarea className="mono" rows={3} placeholder="예: 실행 파일의 절대 경로" value={f.args} onChange={(e) => setF({ ...f, args: e.target.value })} /></label>
          <fieldset><legend>환경 변수 (값은 저장한 뒤 다시 보이지 않음)</legend>
            {f.env.map((e, i) => (
              <div key={i} className="actions">
                <input className="mono" aria-label="환경 변수 이름" placeholder="이름" pattern="[A-Za-z_][A-Za-z0-9_]{0,63}" value={e.k} onChange={(x) => setEnv(i, { k: x.target.value })} />
                <input type="password" autoComplete="off" aria-label="환경 변수 값" placeholder={stored?.envNames?.includes(e.k) ? "저장됨 (비우면 그대로)" : "값"} value={e.v} onChange={(x) => setEnv(i, { v: x.target.value })} />
                <button type="button" className="sm" onClick={() => setF({ ...f, env: f.env.filter((_, j) => j !== i) })}>빼기</button>
              </div>))}
            <div className="actions"><button type="button" className="sm" onClick={() => setF({ ...f, env: [...f.env, { k: "", v: "" }] })}>+ 환경 변수</button></div>
          </fieldset>
        </> : <>
          <label className="field">주소 (streamable HTTP)<input required type="url" placeholder="예: MCP 서버 주소:포트/mcp (http 또는 https)" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></label>
          <label className="field">토큰 (없으면 비워 둠)<input type="password" autoComplete="off" placeholder={stored?.hasToken ? "저장됨 (비우면 그대로)" : "없으면 비워 둠"} value={f.token} onChange={(e) => setF({ ...f, token: e.target.value, dropToken: false })} /></label>
          {stored?.hasToken && !f.token && <label><input type="checkbox" checked={f.dropToken} onChange={(e) => setF({ ...f, dropToken: e.target.checked })} /> 저장된 토큰 지우기</label>}
        </>}
        <label className="field">설명 (한 문장 — 모델에게 보이는 안내)<input maxLength={300} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value.replace(/[\r\n]/g, " ") })} /></label>
        {!cmd && <div className="actions"><button type="button" disabled={tools.busy || !f.url.trim()} onClick={loadTools}>{tools.busy ? "불러오는 중…" : "연결 확인 · 도구 불러오기"}</button></div>}
        {tools.text && (tools.r?.ok ? <p role="status" className="status">{tools.text}</p> : <p role="alert" className="alert">{tools.text}</p>)}
        {!!tools.r?.tools?.length && (
          <fieldset><legend>도구 (체크하면 숨김)</legend>
            {tools.r.tools.map((t) => <label key={t.name} className="check"><input type="checkbox" checked={hidden.includes(t.name)} onChange={() => flip(t.name)} /> <span className="mono">{t.name}</span> <span className="muted">{t.description}</span></label>)}
          </fieldset>)}
      </fieldset>
      <fieldset><legend>배정할 프로파일</legend>
        {opt.profiles.map((p) => {
          const on = f.profiles.includes(p.name);
          // A box that is already on can always be cleared.
          const no = on ? "" : !p.pi15 ? PI15 : cmd && p.container ? "컨테이너 프로파일에는 명령 서버를 배정할 수 없습니다" : locked ? COMMAND_OFF : "";
          return <label key={p.name} className="check" title={no || undefined}><input type="checkbox" checked={on} disabled={!!no} onChange={() => pick(p.name)} /> <span className="mono">{p.name}</span> {no && <span className="muted">{!p.pi15 ? "Pi 1.5 미만" : p.container && cmd ? "컨테이너" : ""}</span>}</label>;
        })}
        {!opt.profiles.length && <p className="muted">프로파일이 없습니다.</p>}
      </fieldset>
      <details>
        <summary>고급 설정 (토큰 헤더, 노출 방식, 숨길 도구, 시간 제한)</summary>
        <fieldset disabled={locked}>
          {!cmd && <label className="field">토큰 헤더 (Authorization이고 토큰에 공백이 없으면 앞에 Bearer를 붙임)<input pattern="[A-Za-z0-9\-]{1,64}" value={f.tokenHeader} onChange={(e) => setF({ ...f, tokenHeader: e.target.value })} /></label>}
          <fieldset><legend>노출 방식</legend>
            <label><input type="radio" name="exposure" checked={f.exposure === "direct"} onChange={() => setF({ ...f, exposure: "direct" })} /> 직접 (direct) — 일반 도구처럼 보임, 도구 수가 적을 때</label>
            <label><input type="radio" name="exposure" checked={f.exposure === "codemode"} onChange={() => setF({ ...f, exposure: "codemode" })} /> 코드 (codemode) — 모델이 자바스크립트로 호출, 사내 모델에는 어려울 수 있음</label>
          </fieldset>
          <label className="field">숨길 도구 (쉼표로 구분, * 사용 가능)<input className="mono" value={f.hidden} onChange={(e) => setF({ ...f, hidden: e.target.value })} /></label>
          <label className="field">시간 제한 (초, 비우면 Pi 기본 60)<input type="number" min={1} max={600} value={f.timeoutSec} onChange={(e) => setF({ ...f, timeoutSec: e.target.value })} /></label>
        </fieldset>
      </details>
      {cmd && !locked && !assignOnly && <label className="field">내 비밀번호 (명령 서버를 등록하거나 고칠 때마다 확인)<input required type="password" autoComplete="current-password" maxLength={200} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></label>}
      {cmd
        ? <p className="muted">명령 서버는 에이전트 서버 계정으로 세션마다 실행되고 경로 차단을 받지 않습니다. 명령과 인자는 감사 로그에 남으니 비밀 값은 환경 변수에 넣으세요. 에이전트 서버는 오프라인 모드라 실행할 때 내려받는 방식(npx -y 등)은 실패합니다. 미리 설치해 두고 그 경로를 적으세요. 관문은 명령 서버를 띄우지 않으므로 연결 확인은 세션에서 합니다.</p>
        : <p className="muted">OAuth 서버는 등록할 수 없습니다. 컨테이너 격리 프로파일은 이 주소가 컨테이너 네트워크에서 열려 있어야 합니다. 직접 노출 서버가 응답하지 않으면 첫 질문이 최대 10초 늦어집니다.</p>}
      <p className="muted">MCP 도구는 도구 허용 목록·경로 차단 밖에서 실행됩니다. 서버가 할 수 있는 일은 등록하는 관리자가 책임집니다. 저장하면 이 서버가 배정된 프로파일의 mcp.json을 다시 씁니다.</p>
      <div className="actions">
        {dirty && <span className="badge warn" role="status">저장 안 됨</span>}
        {stored && (delAsk
          ? <span className="confirm">삭제할까요? <button type="button" className="danger sm" onClick={del}>예</button><button type="button" className="sm" onClick={() => setDelAsk(false)}>아니오</button></span>
          : <button type="button" className="danger" onClick={() => setDelAsk(true)}>서버 삭제</button>)}
        <button className="primary" disabled={locked && !assignDirty}>{stored ? "저장" : "등록"}</button>
      </div>
    </form>
  );
}

export function McpServers() {
  const [list, setList] = useState<StoredMcp[] | null>(null);
  const [opt, setOpt] = useState<Options | null>(null);
  const [sel, setSel] = useState("");
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [gen, setGen] = useState(0); // remounts the editor after a save so it starts from the stored values
  const reload = useCallback(() => Promise.all([api<StoredMcp[]>("/v1/admin/mcp-servers"), api<Options>("/v1/admin/mcp-servers/options")]).then(([l, o]) => { setList(l); setOpt(o); setErr(""); }, (e) => setErr(errText(e))), []);
  useEffect(() => { reload(); }, [reload]);
  const go = (n: string) => { if (n !== sel && !leaveOk()) return; setSel(n); setNote(""); setErr(""); };
  const stored = list?.find((s) => s.name === sel) ?? null;
  return (
    <>
      <PageHeader title="MCP" desc="에이전트가 쓸 MCP 서버를 등록하고 프로파일에 배정합니다. 배정은 프로파일 관리의 ‘MCP 서버’에서도 바꿀 수 있습니다. 토큰과 환경 변수 값은 화면에 다시 보이지 않습니다." />
      {err && <p role="alert" className="alert">{err}</p>}
      {note && <p role="status" className="status">{note}</p>}
      <div className="split">
        <ul className="list card" aria-label="MCP 서버 목록">
          <li className={sel === "" ? "sel" : ""}><button className="pick" aria-current={sel === "" ? "true" : undefined} onClick={() => go("")}><span className="name">+ 새 서버</span></button></li>
          {list?.map((s) => (
            <li key={s.name} className={sel === s.name ? "sel" : ""}>
              <button className="pick" aria-current={sel === s.name ? "true" : undefined} onClick={() => go(s.name)} title={s.usedBy.length ? `배정: ${s.usedBy.join(", ")}` : "배정된 프로파일 없음"}>
                <span className="name">{s.name}</span>
                {s.kind === "command" && <span className="badge warn">명령</span>}
                <span className="badge">{s.exposure}</span>
                {s.usedBy.length > 0 && <span className="badge">배정 {s.usedBy.length}</span>}
              </button>
            </li>))}
        </ul>
        {opt && (sel === "" || stored) && <Editor key={`${sel}:${gen}`} stored={stored} opt={opt} onSaved={(n, r) => { reload().then(() => { setSel(n); setGen((g) => g + 1); setNote(r.msg ?? ""); setErr(r.err ?? ""); }); }} onDeleted={() => { setSel(""); setNote("삭제했습니다"); reload(); }} />}
      </div>
    </>
  );
}
