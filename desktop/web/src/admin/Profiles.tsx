import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "../api.ts";
import { MAX_EXTRA_PATHS, reposText, scriptRows, scriptsOf, softIsolationWarning, withOrchestrate, withPath, withRepos, withScripts, type ExtraPath } from "../extra-paths.ts";
import { atLeast15, PI15, REPLACE_DROPS_SKILLS } from "./gate.ts";
import { keyProblem, refsOf } from "./model-form.ts";
import { asServers, defaultDirect, legacyOpenFor, ownRefs, pickedRefs, staleSubRefs, subsUrl } from "./subscription-form.ts";
import type { SubsView } from "./subscription-form.ts";
import type { StoredServer } from "./model-form.ts";
import { ProfilePrompts } from "./ProfilePrompts.tsx";
import { ProfileExtensions } from "./ProfileExtensions.tsx";
import { ProfileLibraryExtensions } from "./ProfileLibraryExtensions.tsx";
import { ProfileSkills } from "./ProfileSkills.tsx";
import { ProfileMcp } from "./ProfileMcp.tsx";
import { ProfileSettings } from "./ProfileSettings.tsx";
import { ProfileEnv } from "./ProfileEnv.tsx";
import { leaveOk, setUnsaved } from "./unsaved.ts";
import { Browse } from "../Browse.tsx";
import { PageHeader } from "../ui.tsx";
import { Confirm } from "./Confirm.tsx";
import { bridge } from "../bridge.ts";

type P = { name: string; valid: boolean; error?: string };
type Model = { baseUrl: string; id: string; contextWindow?: number; maxTokens?: number; hasKey: boolean; keyNeedsReview?: boolean };
type Mode = "replace" | "append" | "both";
type Detail = { profileJson: unknown; systemPrompt: string; promptMode: Mode; appendPrompt?: string; messageGuide: string; model: Model | null; modelRefs: string[]; subscriptionRefs?: string[]; models: { ref: string; managed: boolean; reasoning: boolean; contextWindow: number }[]; runtimeInstalled: boolean; error?: string };
// Registry models ticked per server, and the default "provider/id".
type Pick = { sel: Record<string, string[]>; def: string };
const pickOf = (d: Detail): Pick => {
  const sel: Record<string, string[]> = {};
  for (const r of pickedRefs(d)) { const i = r.indexOf("/"); (sel[r.slice(0, i)] ??= []).push(r.slice(i + 1)); }
  const m = (d.profileJson as { model?: unknown } | null)?.model;
  return { sel, def: typeof m === "string" ? m : "" };
};
type ModelForm = { baseUrl: string; id: string; apiKey: string; contextWindow: string; maxTokens: string };

const CHAT_HINT = "채팅 탭에서 이 프로파일로 대화할 수 있습니다(관리자는 모든 프로파일 사용). 다른 사용자에게는 사용자 화면에서 프로파일과 채팅을 켜 주세요.";
const emptyModel: ModelForm = { baseUrl: "", id: "", apiKey: "", contextWindow: "64000", maxTokens: "" };
const modelBody = (m: ModelForm) => ({ baseUrl: m.baseUrl.trim(), id: m.id.trim(), ...(m.apiKey ? { apiKey: m.apiKey } : {}), ...(m.contextWindow ? { contextWindow: Number(m.contextWindow) } : {}), ...(m.maxTokens ? { maxTokens: Number(m.maxTokens) } : {}) });

function ModelFields({ m, set, keyHint }: { m: ModelForm; set: (m: ModelForm) => void; keyHint: string }) {
  return (
    <>
      <label className="field">모델 서버 주소 (OpenAI 호환, …/v1)<input required type="url" placeholder="예: 모델서버 주소:포트/v1 (http 또는 https)" value={m.baseUrl} onChange={(e) => set({ ...m, baseUrl: e.target.value })} /></label>
      <label className="field">모델 ID<input required placeholder="모델 서버의 model 이름" value={m.id} onChange={(e) => set({ ...m, id: e.target.value })} /></label>
      <label className="field">모델 키<input type="password" autoComplete="off" placeholder={keyHint} value={m.apiKey} onChange={(e) => set({ ...m, apiKey: e.target.value })} /></label>
      <label className="field">컨텍스트 크기 (토큰, 모델의 실제 값)<input type="number" min={1024} value={m.contextWindow} onChange={(e) => set({ ...m, contextWindow: e.target.value })} /></label>
      <label className="field">최대 출력 토큰 (비우면 기존 값 유지, 새 프로파일은 4096)<input type="number" min={1} value={m.maxTokens} onChange={(e) => set({ ...m, maxTokens: e.target.value })} /></label>
    </>
  );
}

// Registry models as checkboxes per server, a "기본" radio per ticked model; own = hand-made refs that can only be the default.
function ModelPicker({ servers, pick, own, stale = [], set }: { servers: StoredServer[]; pick: Pick; own: string[]; stale?: string[]; set: (p: Pick) => void }) {
  const refs = refsOf(pick.sel);
  const tick = (srv: string, id: string, on: boolean) => {
    const ids = (pick.sel[srv] ?? []).filter((x) => x !== id);
    const sel = { ...pick.sel, [srv]: on ? [...ids, id] : ids };
    const next = refsOf(sel);
    // Keep the default while it is still choosable; otherwise fall back to the first choosable model.
    set({ sel, def: next.includes(pick.def) || own.includes(pick.def) ? pick.def : next[0] ?? own[0] ?? "" });
  };
  const radio = (ref: string) => <input type="radio" name="default-model" aria-label={`${ref} 기본`} checked={pick.def === ref} onChange={() => set({ ...pick, def: ref })} />;
  return (
    <>
      {servers.map((s) => (
        <fieldset key={s.name}><legend>{s.label ?? s.name}</legend>
          {s.models.map((m) => {
            const ref = `${s.name}/${m.id}`, on = refs.includes(ref);
            return (
              <div key={m.id} className="form-row">
                <label><input type="checkbox" checked={on} onChange={(e) => tick(s.name, m.id, e.target.checked)} /> {m.name || m.id}{m.name ? <span className="muted"> ({m.id})</span> : null}</label>
                {on && <label>{radio(ref)} 기본</label>}
              </div>);
          })}
          {!s.models.length && <p className="muted">모델이 없습니다</p>}
        </fieldset>))}
      {stale.length > 0 && (
        <fieldset><legend>카탈로그에 없음</legend>
          {stale.map((ref) => {
            const i = ref.indexOf("/");
            return (
              <div key={ref} className="form-row">
                <label><input type="checkbox" checked onChange={() => tick(ref.slice(0, i), ref.slice(i + 1), false)} /> <span className="mono">{ref}</span> <span className="muted">(카탈로그에 없음)</span></label>
                <label>{radio(ref)} 기본</label>
              </div>);
          })}
        </fieldset>)}
      {own.length > 0 && (
        <fieldset><legend>프로파일 전용 설정</legend>
          {own.map((ref) => <label key={ref}>{radio(ref)} <span className="mono">{ref}</span> 기본</label>)}
        </fieldset>)}
    </>
  );
}

function RuntimeWarning({ version }: { version: string }) {
  return (
    <p className="alert">Pi 런타임 {version || "(버전 없음)"}이 설치되어 있지 않아 채팅이 시작되지 않습니다. {bridge() ? "관리 → Pi 버전에서 설치하거나 설치된 버전으로 바꾸세요." : <>서버에서 <code>&lt;NFS_ROOT&gt;/agent/runtime/pi/{version || "<버전>"}</code> 폴더에 <code>npm install --ignore-scripts @earendil-works/pi-coding-agent@{version || "<버전>"}</code>를 실행하세요.</>}</p>
  );
}


const RO = ["read", "grep", "find", "ls"], RW = ["bash", "powershell", "write", "edit"];
type ToolsForm = { iso: string; tools: string[]; shell: boolean; attach: boolean; idle: string; rv: string; ctx: boolean; mcp: boolean; ext: boolean; paths: ExtraPath[]; allowSp: boolean; ws: boolean; prs: boolean; repos: string; scripts: string[]; free: boolean; orch: boolean; cards: boolean };
const toolsOf = (pj: unknown): ToolsForm => {
  const o = (pj && typeof pj === "object" ? pj : {}) as Record<string, unknown>;
  return { iso: typeof o.isolation === "string" ? o.isolation : "account", tools: Array.isArray(o.tools) ? o.tools.filter((t): t is string => typeof t === "string") : RO, shell: o.allowShellWithoutContainer === true, attach: o.attachLotSummary !== false, idle: String(o.idleTimeoutSec ?? 600), rv: typeof o.runtimeVersion === "string" ? o.runtimeVersion : "", ctx: o.piContextFiles !== false, mcp: o.piMcp !== false, ext: o.piExtensions !== false, paths: Array.isArray(o.extraPaths) ? o.extraPaths.filter((x): x is ExtraPath => !!x && typeof x.path === "string") : [], allowSp: o.allowSessionPaths === true, ws: o.sessionWorkspace === true, prs: o.codePullRequests === true, repos: reposText(o), scripts: scriptsOf(o), free: o.free === true, orch: o.orchestrate === true && o.free === true, cards: o.confirmCards !== false }; // orchestrate counts only on a free profile, as the server reads it
};

// A flag is written when it is false or already in the file, so profiles that never had it stay byte-for-byte as they were.
const flag = (o: Record<string, unknown>, k: string, v: boolean) => (v && !(k in o) ? {} : { [k]: v });

const Unsaved = () => <span className="badge warn" role="status">저장 안 됨</span>;

function Editor({ name, runtimes, onSaved, onDirty, onDeleted }: { name: string; runtimes: string[]; onSaved: () => void; onDirty: (d: boolean) => void; onDeleted: () => void }) {
  const [json, setJson] = useState<string | null>(null);
  const [sys, setSys] = useState("");
  const [warn, setWarn] = useState("");
  const [model, setModel] = useState<ModelForm>(emptyModel);
  const [hasKey, setHasKey] = useState(false);
  const [keyReview, setKeyReview] = useState(false);
  const [runtime, setRuntime] = useState<{ ok: boolean; version: string }>({ ok: true, version: "" });
  const [tf, setTf] = useState<ToolsForm>(toolsOf(null));
  const [xp, setXp] = useState<{ roots: string[]; runPathRoots?: string[]; orchestration?: boolean } | null>(null); // orchestration: the server allows handing tasks out (absent: off)
  const [np, setNp] = useState(""), [npw, setNpw] = useState(false);
  // Script bundle folders the agent servers report; undefined while loading, null when they could not be fetched.
  const [bundles, setBundles] = useState<string[] | null | undefined>(undefined);
  useEffect(() => { api<{ bundles: string[] }>("/v1/admin/scripts").then((x) => setBundles(x.bundles), () => setBundles(null)); }, []);
  useEffect(() => {
    let live = true;
    setXp(null);
    api<{ roots: string[]; runPathRoots?: string[]; orchestration?: boolean }>(`/v1/extra-paths?profile=${encodeURIComponent(name)}`).then((x) => { if (live) setXp(x); }, () => { if (live) setXp(null); });
    return () => { live = false; };
  }, [name]);
  const [pick, setPick] = useState<Pick>({ sel: {}, def: "" });
  const [own, setOwn] = useState<string[]>([]); // "프로파일 전용 설정" models (hand-made providers)
  const [servers, setServers] = useState<StoredServer[]>([]);
  const [subs, setSubs] = useState<SubsView | null | undefined>(undefined); // undefined while loading, null when the call failed
  const [subRefs, setSubRefs] = useState<string[]>([]); // the profile's stored subscriptionRefs
  const [legacyOpen, setLegacyOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("replace");
  const [appendText, setAppendText] = useState("");
  const [guide, setGuide] = useState("");
  const [minfo, setMinfo] = useState<Detail["models"]>([]);
  const [dSet, setDSet] = useState(false), [dPrm, setDPrm] = useState(false), [dSkl, setDSkl] = useState(false), [dLx, setDLx] = useState(false), [dMcp, setDMcp] = useState(false), [dEnv, setDEnv] = useState(false);
  const [orig, setOrig] = useState({ json: "", sys: "", guide: "", mode: "replace", model: JSON.stringify(emptyModel), tools: JSON.stringify(toolsOf(null)), pick: JSON.stringify({ sel: {}, def: "" }) });
  const [test, setTest] = useState<{ busy: boolean; ok?: boolean; text?: string }>({ busy: false });
  const [delAsk, setDelAsk] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const cur = useRef({ json, sys, guide, mode, model, tf, pick, orig });
  cur.current = { json, sys, guide, mode, model, tf, pick, orig };
  // Refreshes from the server: the section just saved (or everything on first load) is replaced; the others only if they have no unsaved edits.
  const load = useCallback((which: "all" | "model" | "json" | "tools" | "pick" | "none" = "all") => {
    api<Detail>(`/v1/admin/profiles/${encodeURIComponent(name)}`).then(
      (d) => {
        const j = JSON.stringify(d.profileJson, null, 2);
        const m: ModelForm = d.model ? { baseUrl: d.model.baseUrl, id: d.model.id, apiKey: "", contextWindow: String(d.model.contextWindow ?? ""), maxTokens: String(d.model.maxTokens ?? "") } : emptyModel;
        setWarn(d.error ?? "");
        const c = cur.current, take = (s: string, dirty: boolean) => which === "all" || which === s || !dirty;
        if (take("json", c.json !== null && c.json !== c.orig.json)) { setJson(j); setOrig((o) => ({ ...o, json: j })); }
        const t = toolsOf(d.profileJson);
        if (take("tools", JSON.stringify(c.tf) !== c.orig.tools)) { setTf(t); setOrig((o) => ({ ...o, tools: JSON.stringify(t) })); }
        if (take("model", JSON.stringify(c.model) !== c.orig.model)) { setModel(m); setOrig((o) => ({ ...o, model: JSON.stringify(m) })); }
        const pk = pickOf(d);
        if (take("pick", JSON.stringify(c.pick) !== c.orig.pick)) { setPick(pk); setOrig((o) => ({ ...o, pick: JSON.stringify(pk) })); }
        setOwn(ownRefs(d));
        setSubRefs(d.subscriptionRefs ?? []);
        if (which === "all") setLegacyOpen(legacyOpenFor(d));
        setMinfo(d.models); setAppendText(d.appendPrompt ?? "");
        if (take("sys", c.sys !== c.orig.sys || c.mode !== c.orig.mode)) { setSys(d.systemPrompt); setMode(d.promptMode); setOrig((o) => ({ ...o, sys: d.systemPrompt, mode: d.promptMode })); }
        if (take("guide", c.guide !== c.orig.guide)) { setGuide(d.messageGuide); setOrig((o) => ({ ...o, guide: d.messageGuide })); }
        setHasKey(!!d.model?.hasKey); setKeyReview(!!d.model?.keyNeedsReview);
        const v = (d.profileJson as { runtimeVersion?: unknown } | null)?.runtimeVersion;
        setRuntime({ ok: d.runtimeInstalled, version: typeof v === "string" ? v : "" });
      },
      (e) => setErr(errText(e)));
  }, [name]);
  useEffect(() => load(), [load]);
  useEffect(() => { api<StoredServer[]>("/v1/admin/model-servers").then(setServers, (e) => setErr(errText(e))); }, []);
  // The catalogue models of the profile's runtime version sit next to the model servers' models, logged in or not.
  useEffect(() => {
    if (!runtime.version) return;
    let live = true;
    api<SubsView>(subsUrl({ runtime: runtime.version })).then((v) => { if (live) setSubs(v); }, () => { if (live) setSubs(null); });
    return () => { live = false; };
  }, [runtime.version]);
  const allServers = [...servers, ...asServers(subs)];
  const dJson = json !== null && json !== orig.json, dSys = sys !== orig.sys || mode !== orig.mode, dGuide = guide !== orig.guide, dModel = JSON.stringify(model) !== orig.model, dTools = JSON.stringify(tf) !== orig.tools, dPick = JSON.stringify(pick) !== orig.pick;
  const dirty = dJson || dSys || dGuide || dModel || dTools || dPick || dSet || dPrm || dSkl || dLx || dMcp || dEnv;
  // Sections stay mounted while their tab is hidden, so unsaved input survives a tab switch.
  const [tab, setTab] = useState<"model" | "tools" | "prompt" | "skills" | "mcp" | "ext" | "adv">("model");
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const save = async (url: string, body: object, after?: () => void) => {
    setMsg(""); setErr("");
    try { await api(url, { method: "PUT", body }); setMsg("저장했습니다"); after?.(); onSaved(); } catch (e) { setErr(errText(e)); }
  };
  const base = `/v1/admin/profiles/${encodeURIComponent(name)}`;
  const latestJson = () => api<Detail>(base).then((d) => (d.profileJson && typeof d.profileJson === "object" ? (d.profileJson as Record<string, unknown>) : null));
  const saveJson = async () => {
    let v: unknown;
    try { v = JSON.parse(json ?? ""); } catch (e) { setMsg(""); setErr(`JSON 오류: ${(e as Error).message}`); return; }
    if (typeof v !== "object" || v === null || Array.isArray(v)) { setMsg(""); setErr("JSON 오류: 객체여야 합니다"); return; }
    // The editor replaces the whole file; warn if another section changed it since this editor last loaded it.
    try {
      const cur = await latestJson(), was = (() => { try { return JSON.parse(orig.json); } catch { return null; } })();
      if (JSON.stringify(cur) !== JSON.stringify(was) && !window.confirm("이 편집기를 연 뒤 다른 곳에서 profile.json이 바뀌었습니다. 편집한 내용으로 덮어쓸까요?")) return;
    } catch (e) { setErr(errText(e)); return; }
    return save(base, { profileJson: v }, () => { setWarn(""); load("json"); });
  };
  const saveModel = (e: React.FormEvent) => {
    e.preventDefault();
    const bad = keyProblem(model.apiKey);
    if (bad) { setMsg(""); setErr(bad); return; }
    return save(`${base}/model`, modelBody(model), () => load("model"));
  };
  const refs = refsOf(pick.sel);
  const savePick = (e: React.FormEvent) => {
    e.preventDefault();
    if (!refs.includes(pick.def) && !own.includes(pick.def)) { setMsg(""); setErr("기본 모델을 고르세요"); return; }
    return save(`${base}/models`, { refs, default: pick.def }, () => load("pick"));
  };
  const pi15 = atLeast15(runtime.version);
  const isoWarn = softIsolationWarning(tf.iso === "container", tf.paths, tf.allowSp || tf.ws);
  const needShell = tf.tools.some((t) => !RO.includes(t));
  const [freeAsk, setFreeAsk] = useState(false);
  const saveTools = (e: React.FormEvent) => {
    e.preventDefault();
    // Turning a profile free asks once; saving one that is already free does not.
    if (tf.free && !(JSON.parse(orig.tools) as ToolsForm).free) { setFreeAsk(true); return; }
    return writeTools();
  };
  const writeTools = () => {
    setFreeAsk(false);
    const idle = Number(tf.idle);
    if (needShell && !tf.shell && tf.iso === "account" && !tf.free) { setMsg(""); setErr("bash·write·edit 등은 ‘셸 도구 허용’을 켜야 저장할 수 있습니다"); return; }
    if (!(idle > 0)) { setMsg(""); setErr("유휴 종료 시간은 0보다 큰 숫자여야 합니다"); return; }
    if (!tf.rv) { setMsg(""); setErr("런타임 버전을 고르세요"); return; }
    // Merge into the server's current profile.json (not an editor baseline), so other fields such as model are never reverted.
    return latestJson().then((o) => {
      if (!o) { setErr("profile.json을 읽을 수 없습니다"); return; }
      return save(base, { profileJson: { ...o, tools: tf.tools, allowShellWithoutContainer: needShell && tf.shell, attachLotSummary: tf.attach, idleTimeoutSec: idle, runtimeVersion: tf.rv, ...flag(o, "piContextFiles", tf.ctx), ...flag(o, "piExtensions", tf.ext), ...flag(o, "confirmCards", tf.cards), ...(tf.paths.length || "extraPaths" in o ? { extraPaths: tf.paths } : {}), ...(tf.allowSp || "allowSessionPaths" in o ? { allowSessionPaths: tf.allowSp } : {}), ...(tf.ws || "sessionWorkspace" in o ? { sessionWorkspace: tf.ws } : {}), ...(tf.prs || "codePullRequests" in o ? { codePullRequests: tf.prs } : {}), ...withRepos(o, tf.repos), ...withScripts(o, tf.scripts, Array.isArray(bundles)), ...(tf.free || "free" in o ? { free: tf.free } : {}), ...withOrchestrate(o, tf.orch, tf.free) } }, () => { setWarn(""); load("tools"); });
    }, (e) => { setErr(errText(e)); });
  };
  const flip = (t: string, on: boolean) => setTf({ ...tf, tools: on ? [...tf.tools, t] : tf.tools.filter((x) => x !== t) });
  const runTest = async () => {
    setTest({ busy: true });
    try {
      const r = await api<{ ok: boolean; status: number | null; ms: number; error?: string }>(`${base}/model-test`, { method: "POST", body: { baseUrl: model.baseUrl.trim(), id: model.id.trim(), ...(model.apiKey ? { apiKey: model.apiKey } : {}) } });
      setTest({ busy: false, ok: r.ok, text: r.ok ? `연결됨 (HTTP ${r.status}, ${r.ms} ms)` : `실패: ${r.status === null ? "응답 없음" : `HTTP ${r.status}`}${r.error ? ` — ${r.error}` : ""}` });
    } catch (e) { setTest({ busy: false, ok: false, text: `실패: ${errText(e)}` }); }
  };
  const del = async () => {
    setMsg(""); setErr("");
    try { await api(base, { method: "DELETE" }); onDeleted(); }
    catch (e) { setDelAsk(false); setErr((e as { status?: number }).status === 409 ? "이 프로파일에 세션이 있어 지울 수 없습니다. 세션 탭에서 먼저 지우세요." : errText(e)); }
  };
  const restart = async () => {
    setMsg(""); setErr("");
    try {
      const r = await api<{ restarted: number; busy: number; failed: number }>(`${base}/restart`, { method: "POST" });
      setMsg(`유휴 세션 ${r.restarted}개를 내렸습니다(다음 메시지부터 새 설정).${r.busy ? ` 응답 중 ${r.busy}개는 건너뜀 — 끝난 뒤 다시 누르세요.` : ""}`);
      if (r.failed) setErr(`에이전트 서버 ${r.failed}대가 응답하지 않아 적용하지 못했습니다.`);
    } catch (e) { setErr(errText(e)); }
  };
  if (json === null) return <div className="card">{err ? <p role="alert" className="alert">{err}</p> : <p className="muted">불러오는 중…</p>}</div>;
  return (
    <div className="card editor">
      <h3>{name}</h3>
      <div className="actions"><button type="button" onClick={restart} title="저장한 설정을 쓰도록 유휴 세션의 Pi 프로세스를 내립니다. 대화는 유지됩니다.">실행 중 세션에 바로 적용</button></div>
      {warn && <p className="alert">{warn}</p>}
      {!runtime.ok && <RuntimeWarning version={runtime.version} />}
      {err && <p role="alert" className="alert">{err}</p>}
      {msg && <p role="status" className="status">{msg}</p>}
      <nav className="ptabs" aria-label="프로파일 설정 분류">
        {([["model", "모델", dPick || dModel], ["tools", "도구·실행", dTools || dSet || dEnv], ["prompt", "프롬프트", dSys || dGuide || dPrm], ["skills", "스킬", dSkl], ["mcp", "MCP", dMcp], ["ext", "확장", dLx], ["adv", "고급", dJson]] as const).map(([k, label, d]) => (
          <button key={k} type="button" aria-current={tab === k ? "page" : undefined} onClick={() => setTab(k)}>{label}{d && <span className="dot" title="저장 안 됨" aria-label="저장 안 됨"> ●</span>}</button>
        ))}
      </nav>
      <div className="editor tabpane" hidden={tab !== "model"}>
      <form className="editor" aria-label="사용할 모델" onSubmit={savePick}>
        <h4>사용할 모델</h4>
        <fieldset disabled={!pi15} title={pi15 ? undefined : PI15} className="editor">
          {!allServers.length && <p className="muted">등록된 모델 서버가 없습니다. 모델 서버 탭에서 먼저 등록하세요.</p>}
          <ModelPicker servers={allServers} pick={pick} own={own} stale={staleSubRefs(refsOf(pick.sel), subRefs, subs)} set={setPick} />
        </fieldset>
        <p className="muted">저장하면 이 프로파일의 models.json을 다시 씁니다. 실행 중인 세션에는 다음 시작 때 반영됩니다.</p>
        <div className="actions">{dPick && <Unsaved />}<button className="primary" disabled={!pi15}>사용할 모델 저장</button></div>
      </form>
      <details open={legacyOpen} onToggle={(e) => setLegacyOpen((e.target as HTMLDetailsElement).open)}>
      <summary>프로파일 전용 설정 (직접 입력)</summary>
      <form className="editor" aria-label="모델 설정" onSubmit={saveModel}>
        {keyReview && <p className="alert">저장된 모델 키에 $ 또는 ! 가 그대로 들어 있어 Pi가 다른 값으로 읽습니다. 키를 다시 입력해 저장하세요.</p>}
        <ModelFields m={model} set={(m) => { setModel(m); setTest({ busy: false }); }} keyHint={hasKey ? "저장됨 (비우면 그대로)" : "없으면 비워 둠"} />
        <div className="actions">{dModel && <Unsaved />}<button type="button" disabled={test.busy || !model.baseUrl.trim() || !model.id.trim()} onClick={runTest}>{test.busy ? "시험 중…" : "연결 시험"}</button><button className="primary">모델 설정 저장</button></div>
        {test.text && (test.ok ? <p role="status" className="status">{test.text}</p> : <p role="alert" className="alert">{test.text}</p>)}
      </form>
      </details>
      </div>
      <div className="editor tabpane" hidden={tab !== "tools"}>
      <form className="editor" aria-label="도구·실행 설정" onSubmit={saveTools}>
        <h4>도구·실행 설정</h4>
        <label><input type="checkbox" checked={tf.free} disabled={tf.iso === "container"} title={tf.iso === "container" ? "컨테이너 프로파일은 자유 프로파일이 될 수 없음" : undefined} onChange={(e) => setTf({ ...tf, free: e.target.checked, orch: e.target.checked && tf.orch })} /> 자유 프로파일</label>
        {tf.free && <p className="alert">이 프로파일의 세션은 경로 차단과 도구 제한 없이 서버 계정 권한으로 모든 파일과 명령을 씁니다. 아래 도구 목록, 셸 도구 허용, 추가 경로, 워크스페이스 설정은 쓰이지 않습니다. 에이전트 서버에 ALLOW_FREE_PROFILES=1이 없으면 세션 시작이 422로 거절됩니다.</p>}
        <label><input type="checkbox" checked={tf.orch && tf.free} disabled={!tf.free || !xp?.orchestration} onChange={(e) => setTf({ ...tf, orch: e.target.checked })} /> 일 나눠 맡기기 허용</label>
        <p className="muted">에이전트가 일을 태스크로 나눠 같은 프로파일의 새 세션들에 맡깁니다. 맡은 세션들은 같은 작업 폴더에서 동시에 돕니다.</p>
        {xp && !xp.orchestration && <p className="muted">이 서버에서는 일 나눠 맡기기가 꺼져 있습니다(ALLOW_ORCHESTRATION, ALLOW_FREE_PROFILES).</p>}
        <fieldset disabled={tf.free}><legend>도구</legend>
          {[...RO, ...RW, ...tf.tools.filter((t) => ![...RO, ...RW].includes(t))].map((t) => <label key={t}><input type="checkbox" checked={tf.tools.includes(t)} onChange={(e) => flip(t, e.target.checked)} /> {t}{RO.includes(t) ? "" : " (쓰기·실행)"}</label>)}
        </fieldset>
        {needShell && !tf.free && <p className="alert">쓰기·실행 도구는 서버 계정 권한으로 동작합니다. 경로 차단이 셸을 막지 못하므로 신뢰하는 프로파일에만 켜세요.</p>}
        <label><input type="checkbox" checked={tf.shell} disabled={tf.free} onChange={(e) => setTf({ ...tf, shell: e.target.checked })} /> 셸 도구 허용 (컨테이너 없이 — 경로 차단이 셸을 막지 못함)</label>
        <label className="field">격리<select disabled title="profile.json에서만 바꿀 수 있음" value={tf.iso}><option>{tf.iso}</option></select></label>
        <label><input type="checkbox" checked={tf.cards} aria-describedby="cards-help" onChange={(e) => setTf({ ...tf, cards: e.target.checked })} /> 확인 카드</label>
        <p id="cards-help" className="muted">에이전트가 일하다가 선택지나 승인을 카드로 묻습니다. 웹 화면과 앱 화면의 대화에서만 생깁니다.</p>
        <label><input type="checkbox" checked={tf.attach} onChange={(e) => setTf({ ...tf, attach: e.target.checked })} /> lot 요약 첨부</label>
        <fieldset disabled={!atLeast15(tf.rv)} title={atLeast15(tf.rv) ? undefined : PI15}><legend>Pi 1.5 자동 로드</legend>
          <label><input type="checkbox" checked={tf.ctx} onChange={(e) => setTf({ ...tf, ctx: e.target.checked })} /> 폴더의 지시문 파일 읽기 (AGENTS.md·CLAUDE.md)</label>
          {tf.ctx && atLeast15(tf.rv) && <p className="alert">작업 폴더와 모든 상위 폴더의 AGENTS.md·CLAUDE.md가 프롬프트에 들어갑니다. 끄면 프로파일 agent 폴더의 AGENTS.md도 읽지 않습니다.</p>}
          <label title="MCP 서버 항목에서 정해짐"><input type="checkbox" checked={tf.mcp} disabled readOnly /> MCP 사용 (MCP 서버를 고르면 켜집니다)</label>
          {tf.mcp && atLeast15(tf.rv) && <p className="alert">agent/mcp.json에 적힌 서버에 연결합니다. 도구 허용 목록과 경로 차단은 MCP 도구를 막지 않습니다.</p>}
          <label><input type="checkbox" checked={tf.ext} onChange={(e) => setTf({ ...tf, ext: e.target.checked })} /> 확장 자동 로드 (손으로 넣은 확장에만 적용: agent/extensions, settings.json의 extensions·packages)</label>
          {tf.ext && atLeast15(tf.rv) && <p className="alert">확장은 에이전트 서버에서 코드로 실행됩니다.</p>}
          <p className="muted">보관함에서 붙인 확장은 이 설정과 무관하게 실립니다.</p>
        </fieldset>
        {!atLeast15(tf.rv) && (!tf.ctx || !tf.ext) && <p className="alert">1.5 미만으로 바꾸려면 먼저 지시문 파일 읽기와 확장 자동 로드를 켜고 저장하세요(MCP 사용은 1.5 미만에서 쓰이지 않음).</p>}
        <fieldset disabled={tf.free}><legend>추가 경로</legend>
          {xp && !xp.roots.length && <p className="alert">서버에 <code>EXTRA_PATH_ROOTS</code>가 설정되지 않아 지금은 적용되지 않습니다</p>}
          <ul className="list">{tf.paths.map((x, i) => (
            <li key={i}><span>{x.path}</span> <span className="badge">{x.write ? "쓰기" : "읽기"}</span>
              <button type="button" className="sm" aria-label={`추가 경로 ${x.path} 지우기`} onClick={() => setTf({ ...tf, paths: tf.paths.filter((_, j) => j !== i) })}>지우기</button></li>
          ))}{!tf.paths.length && <li className="none">없음</li>}</ul>
          <div className="actions">
            <span className="pick"><input aria-label="추가할 경로 (절대 경로)" placeholder="/data/work/eq1" value={np} onChange={(e) => setNp(e.target.value)} /><Browse label="추가할 경로" value={np} onPick={setNp} /></span>
            <label><input type="checkbox" checked={npw} onChange={(e) => setNpw(e.target.checked)} /> 쓰기</label>
            <button type="button" className="sm" disabled={!np.trim() || tf.paths.length >= MAX_EXTRA_PATHS} onClick={() => { setTf({ ...tf, paths: withPath(tf.paths, { path: np.trim(), ...(npw ? { write: true } : {}) }) }); setNp(""); setNpw(false); }}>경로 추가</button>
          </div>
          <label><input type="checkbox" checked={tf.allowSp} onChange={(e) => setTf({ ...tf, allowSp: e.target.checked })} /> 세션에서 경로 추가 허용</label>
          <label><input type="checkbox" checked={tf.ws} onChange={(e) => setTf({ ...tf, ws: e.target.checked })} /> 세션이 작업 폴더를 정함 (워크스페이스)</label>
          {isoWarn && <p className="alert">{isoWarn}</p>}
        </fieldset>
        <label className="field">코드 저장소<input value={tf.repos} aria-describedby="code-repos-help" onChange={(e) => setTf({ ...tf, repos: e.target.value })} /></label>
        <p id="code-repos-help" className="muted">쉼표로 구분한 저장소 이름. 관리 화면 <strong>코드 저장소</strong>에 등록한 이름(또는 서버의 CODE_REPOS_FILE에 있는 이름)만 적용된다. 비우면 이 프로파일은 코드를 읽지 않는다.</p>
        <label><input type="checkbox" checked={tf.prs} onChange={(e) => setTf({ ...tf, prs: e.target.checked })} /> PR(병합 전 코드) 읽기</label>
        <fieldset aria-describedby="scripts-help"><legend>스크립트 묶음</legend>
          {bundles === undefined ? <p className="muted">묶음 목록을 불러오는 중입니다</p>
            : bundles === null ? <p className="alert">스크립트 묶음 목록을 받지 못했습니다. 저장해도 지금 배정{tf.scripts.length ? `(${tf.scripts.join(", ")})` : ""}은 바뀌지 않습니다</p>
            : !scriptRows(bundles, tf.scripts)!.length ? <p className="muted">서버의 스크립트 뿌리(SCRIPT_ROOT)에 묶음 폴더가 없습니다</p>
            : scriptRows(bundles, tf.scripts)!.map((r) => <label key={r.name}><input type="checkbox" checked={tf.scripts.includes(r.name)} onChange={(e) => setTf({ ...tf, scripts: e.target.checked ? [...tf.scripts, r.name] : tf.scripts.filter((x) => x !== r.name) })} /> {r.name}{r.missing ? " (폴더 없음)" : ""}</label>)}
          <p id="scripts-help" className="muted">체크한 묶음의 스크립트를 이 프로파일의 세션이 run_script 도구로 실행한다. 스크립트는 서버 계정 권한으로 세션 격리 밖에서 돈다.</p>
        </fieldset>
        <label className="field">유휴 종료 시간 (초)<input type="number" min={1} value={tf.idle} onChange={(e) => setTf({ ...tf, idle: e.target.value })} /></label>
        <label className="field">런타임 버전<select value={tf.rv} onChange={(e) => setTf({ ...tf, rv: e.target.value })}>{[...new Set([...runtimes, tf.rv])].filter(Boolean).map((v) => <option key={v}>{v}</option>)}</select></label>
        <div className="actions">{dTools && <Unsaved />}{freeAsk
          ? <Confirm text="이 프로파일의 세션은 서버 계정 권한으로 모든 파일과 명령을 씁니다" yes={() => void writeTools()} no={() => setFreeAsk(false)} />
          : <button className="primary">도구·실행 설정 저장</button>}</div>
      </form>
      <ProfileSettings base={base} pi15={pi15} reasoning={minfo.some((m) => m.reasoning)} contextWindow={minfo.find((m) => m.ref === pick.def)?.contextWindow} onDirty={setDSet} />
      <ProfileEnv name={name} roots={xp ? xp.runPathRoots ?? [] : null} onDirty={setDEnv} onSaved={() => load("none")} />
      </div>
      <div className="editor tabpane" hidden={tab !== "prompt"}>
      <section className="editor" aria-label="시스템 프롬프트">
        <h4>시스템 프롬프트</h4>
        {mode === "both"
          ? <>
              <p className="alert">SYSTEM.md와 APPEND_SYSTEM.md가 둘 다 있습니다. NFS에서 두 파일 중 하나를 정리하세요.</p>
              <label className="field">SYSTEM.md (읽기 전용)<textarea rows={6} readOnly value={sys} /></label>
              <label className="field">APPEND_SYSTEM.md (읽기 전용)<textarea rows={6} readOnly value={appendText} /></label>
            </>
          : <>
              <fieldset title={pi15 ? undefined : PI15}>
                <label><input type="radio" name="prompt-mode" checked={mode === "replace"} onChange={() => setMode("replace")} /> 대체 (SYSTEM.md — Pi 기본 프롬프트를 바꿈)</label>
                <label><input type="radio" name="prompt-mode" disabled={!pi15} checked={mode === "append"} onChange={() => setMode("append")} /> 덧붙이기 (APPEND_SYSTEM.md — 기본 프롬프트 뒤에 붙임)</label>
              </fieldset>
              {mode === "replace" && sys.trim() !== "" && <p className="alert">{REPLACE_DROPS_SKILLS ? "대체 방식에서는 스킬 목록(·MCP 안내)이 프롬프트에 들어가지 않습니다. ‘덧붙이기’를 쓰세요." : "대체하면 Pi 기본 프롬프트의 도구 안내와 규칙이 사라집니다(스킬 목록·AGENTS.md는 그대로). 내용이 비어 있으면 Pi 기본 프롬프트를 씁니다. 대부분은 ‘덧붙이기’가 안전합니다."}</p>}
              <label className="field">{mode === "append" ? "APPEND_SYSTEM.md" : "SYSTEM.md"} (시스템 프롬프트)<textarea rows={10} value={sys} onChange={(e) => setSys(e.target.value)} /></label>
              <div className="actions">{dSys && <Unsaved />}<button className="primary" onClick={() => save(base, { systemPrompt: sys, ...(mode !== orig.mode ? { promptMode: mode } : {}) }, () => { setOrig((o) => ({ ...o, sys, mode })); load("none"); })}>시스템 프롬프트 저장</button></div>
            </>}
      </section>
      <section className="editor" aria-label="메시지 지침">
        <h4>메시지 지침</h4>
        <p id="guide-help" className="muted">이 프로파일의 세션으로 오는 메시지마다 앞에 붙는 글입니다. 비우면 붙지 않습니다. /이름 으로 부르는 템플릿과 스킬에는 붙지 않습니다. 메시지마다 토큰을 쓰니 짧게 적고, 채팅에는 안 보이지만 대화 기록에는 남으니 비밀 값은 적지 마세요.</p>
        <label className="field">메시지 지침 (4,000자까지)<textarea rows={5} maxLength={4000} aria-describedby="guide-help" placeholder="예: 답은 표로 정리하고 근거 파일 경로를 단다." value={guide} onChange={(e) => setGuide(e.target.value)} /></label>
        <div className="actions">{dGuide && <Unsaved />}<button className="primary" onClick={() => save(base, { messageGuide: guide }, () => { setOrig((o) => ({ ...o, guide })); load("none"); })}>메시지 지침 저장</button></div>
      </section>
      <ProfilePrompts base={base} pi15={pi15} onDirty={setDPrm} />
      </div>
      <div className="editor tabpane" hidden={tab !== "skills"}>
      <ProfileSkills base={base} pi15={pi15} replaceMode={mode === "replace" && sys.trim() !== ""} onDirty={setDSkl} onSaved={() => load("none")} />
      </div>
      <div className="editor tabpane" hidden={tab !== "mcp"}>
      <ProfileMcp base={base} pi15={pi15} onDirty={setDMcp} onSaved={() => load("none")} />
      </div>
      <div className="editor tabpane" hidden={tab !== "ext"}>
      <ProfileLibraryExtensions base={base} pi15={pi15} free={(JSON.parse(orig.tools) as ToolsForm).free} onDirty={setDLx} onSaved={() => load("none")} />
      <ProfileExtensions base={base} />
      </div>
      <div className="editor tabpane" hidden={tab !== "adv"}>
      <details open>
        <summary>고급: profile.json 직접 편집</summary>
        <label className="field">profile.json<textarea rows={14} spellCheck={false} value={json} onChange={(e) => setJson(e.target.value)} /></label>
        <div className="actions">{dJson && <Unsaved />}<button className="primary" onClick={saveJson}>profile.json 저장</button></div>
      </details>
      <div className="actions">{delAsk
        ? <span className="confirm">삭제할까요? 되돌릴 수 없습니다 <button className="danger sm" onClick={del}>예</button><button className="sm" onClick={() => setDelAsk(false)}>아니오</button></span>
        : <button className="danger" onClick={() => setDelAsk(true)}>프로파일 삭제</button>}</div>
      </div>
    </div>
  );
}

function NewProfile({ runtimes, onCreated }: { runtimes: string[]; onCreated: (name: string) => void }) {
  const [name, setName] = useState("");
  const [version, setVersion] = useState("");
  const [model, setModel] = useState<ModelForm>(emptyModel);
  const [sys, setSys] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [servers, setServers] = useState<StoredServer[]>([]);
  const [subs, setSubs] = useState<SubsView | null>(null);
  const [chosen, setDirect] = useState<boolean | null>(null); // null: the admin has not switched by hand yet
  const [pick, setPick] = useState<Pick>({ sel: {}, def: "" });
  useEffect(() => { api<StoredServer[]>("/v1/admin/model-servers").then(setServers, () => setServers([])); }, []);
  const runtimeVersion = version || runtimes.at(-1) || "1.8.0";
  useEffect(() => {
    let live = true;
    api<SubsView>(subsUrl({ runtime: runtimeVersion })).then((v) => { if (live) setSubs(v); }, () => { if (live) setSubs(null); });
    return () => { live = false; };
  }, [runtimeVersion]);
  const allServers = [...servers, ...asServers(subs)];
  // Registry models need Pi 1.5; with no usable server (or "직접 입력") the hand-typed fields are used.
  const direct = chosen ?? defaultDirect(servers.length, !!(model.baseUrl.trim() || model.id.trim()));
  const useReg = !direct && atLeast15(runtimeVersion) && allServers.some((s) => s.models.length > 0);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const refs = refsOf(pick.sel);
    if (useReg && !refs.includes(pick.def)) { setErr("모델을 하나 이상 고르고 기본을 정하세요"); return; }
    const bad = useReg ? "" : keyProblem(model.apiKey);
    if (bad) { setErr(bad); return; }
    setBusy(true); setErr("");
    try {
      await api("/v1/admin/profiles", { method: "POST", body: { name: name.trim(), runtimeVersion, ...(useReg ? { refs, default: pick.def } : { model: modelBody(model) }), systemPrompt: sys } });
      onCreated(name.trim()); setName(""); setModel(emptyModel); setSys(""); setPick({ sel: {}, def: "" });
    } catch (x) { setErr(errText(x)); } finally { setBusy(false); }
  };
  return (
    <form className="card editor" aria-label="새 프로파일 만들기" onSubmit={submit}>
      <h3>새 프로파일</h3>
      {err && <p role="alert" className="alert">{err}</p>}
      <label className="field">이름 (영문·숫자·. _ -)<input required pattern="[A-Za-z0-9._\-]+" maxLength={64} placeholder="lot-status" value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="field">Pi 버전
        {runtimes.length
          ? <select value={runtimeVersion} onChange={(e) => setVersion(e.target.value)}>{runtimes.map((v) => <option key={v}>{v}</option>)}</select>
          : <input required value={runtimeVersion} onChange={(e) => setVersion(e.target.value)} />}
      </label>
      {!runtimes.includes(runtimeVersion) && <RuntimeWarning version={runtimeVersion} />}
      {atLeast15(runtimeVersion) && allServers.some((s) => s.models.length > 0) && (
        <fieldset><legend>모델</legend>
          <label><input type="radio" name="new-model-mode" checked={!direct} onChange={() => setDirect(false)} /> 모델 서버에서 고르기</label>
          <label><input type="radio" name="new-model-mode" checked={direct} onChange={() => setDirect(true)} /> 직접 입력</label>
        </fieldset>)}
      {useReg
        ? <ModelPicker servers={allServers} pick={pick} own={[]} set={setPick} />
        : <><ModelFields m={model} set={setModel} keyHint="없으면 비워 둠" /><p className="muted">모델 서버 탭에 서버를 등록하면(Pi 1.5 이상) 여기서 바로 고를 수 있습니다. 만든 뒤에는 ‘사용할 모델’에서 바꿉니다.</p></>}
      <label className="field">SYSTEM.md (시스템 프롬프트)<textarea rows={6} value={sys} onChange={(e) => setSys(e.target.value)} /></label>
      <div className="actions"><button className="primary" disabled={busy}>만들기</button></div>
    </form>
  );
}

export function Profiles() {
  const [list, setList] = useState<P[]>([]);
  const [runtimes, setRuntimes] = useState<string[]>([]);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [sel, setSel] = useState("");
  const setDirty = useCallback((d: boolean) => setUnsaved("profiles", d), []);
  const go = (n: string) => { if (n !== sel && !leaveOk()) return; setSel(n); };
  const [nf, setNf] = useState({ name: "", from: "" });
  const reload = useCallback(() => { api<P[]>("/v1/admin/profiles").then((l) => { setList(l); setErr(""); }, (e) => setErr(errText(e))); }, []);
  useEffect(reload, [reload]);
  useEffect(() => { api<string[]>("/v1/admin/runtimes").then(setRuntimes, () => setRuntimes([])); }, []);
  const created = (name: string) => { setSel(name); setNote(`"${name}"을 만들었습니다. ${CHAT_HINT}`); reload(); };
  const copy = async (e: React.FormEvent) => {
    e.preventDefault();
    try { await api("/v1/admin/profiles", { method: "POST", body: nf }); created(nf.name); setNf({ name: "", from: "" }); } catch (x) { setErr(errText(x)); }
  };
  return (
    <>
      <PageHeader title="프로파일" />
      {err && <p role="alert" className="alert">{err}</p>}
      {note && <p role="status" className="status">{note}</p>}
      <div className="split">
        <ul className="list card" aria-label="프로파일 목록">
          <li className={sel === "" ? "sel" : ""}><button className="pick" aria-current={sel === "" ? "true" : undefined} onClick={() => go("")}><span className="name">+ 새 프로파일</span></button></li>
          {list.map((p) => (
            <li key={p.name} className={sel === p.name ? "sel" : ""}>
              <button className="pick" aria-current={sel === p.name ? "true" : undefined} onClick={() => go(p.name)}>
                <span className="name">{p.name}</span>
                {!p.valid && <span className="badge err" title={p.error}>오류</span>}
              </button>
            </li>))}
        </ul>
        {sel
          ? <Editor key={sel} name={sel} runtimes={runtimes} onSaved={reload} onDirty={setDirty} onDeleted={() => { setDirty(false); setSel(""); setNote("삭제했습니다"); reload(); }} />
          : (
            <div className="editor">
              <NewProfile runtimes={runtimes} onCreated={created} />
              {list.length > 0 && (
                <form className="card" aria-label="프로파일 복사로 만들기" onSubmit={copy}>
                  <h3>복사로 만들기</h3>
                  <div className="form-row">
                  <input required aria-label="새 이름" placeholder="새 이름" value={nf.name} onChange={(e) => setNf({ ...nf, name: e.target.value })} />
                  <select required aria-label="복사할 원본" value={nf.from} onChange={(e) => setNf({ ...nf, from: e.target.value })}>
                    <option value="">원본 선택</option>{list.map((p) => <option key={p.name}>{p.name}</option>)}
                  </select>
                  <button className="primary">복사로 만들기</button>
                  </div>
                </form>
              )}
            </div>
          )}
      </div>
    </>
  );
}
