// Pure helpers for the 모델 서버 tab (tested in test/web/model-form.test.ts).

export type RegModel = { id: string; name?: string; contextWindow?: number; maxTokens?: number; reasoning?: boolean; input?: string[]; samplingParams?: object; cost?: { input: number; output: number; cacheRead?: number; cacheWrite?: number }; [k: string]: unknown };
export type StoredServer = { name: string; label?: string; baseUrl: string; api: string; hasKey: boolean; keyNeedsReview: boolean; headerNames: string[]; compat?: object; models: RegModel[]; updatedAt: string; usedBy: { profile: string; models: string[] }[] };
// Model fields the table edits; any other stored field rides along in `extra` and is sent back untouched.
export type ModelRow = { id: string; name: string; contextWindow: string; maxTokens: string; reasoning: boolean; image: boolean; sampling: string; costIn: string; costOut: string; extra: Record<string, unknown> };
export type ServerForm = { name: string; baseUrl: string; api: string; apiKey: string; newHeaders: { name: string; value: string }[]; delHeaders: string[]; compat: string; models: ModelRow[] };

export const APIS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"];
// Same rule as the server: Pi fails on a non-ASCII key.
export const keyProblem = (k: string) => (/^[\x21-\x7e]*$/.test(k) ? "" : "모델 키에는 영문·숫자·기호만 쓸 수 있습니다(공백·한글 불가)");

// Blank text → null; otherwise a JSON object or an Error with Korean text.
export function parseJsonObject(text: string, what = "JSON"): Record<string, unknown> | null {
  if (!text.trim()) return null;
  let v: unknown;
  try { v = JSON.parse(text); } catch (e) { throw new Error(`${what} 오류: ${(e as Error).message}`); }
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(`${what} 오류: 객체여야 합니다`);
  return v as Record<string, unknown>;
}

export const emptyRow = (id = ""): ModelRow => ({ id, name: "", contextWindow: "", maxTokens: "", reasoning: false, image: false, sampling: "", costIn: "", costOut: "", extra: {} });

export function rowOf(m: RegModel): ModelRow {
  const { id, name, contextWindow, maxTokens, reasoning, input, samplingParams, cost, ...extra } = m;
  const { input: ci, output: co, ...costRest } = cost ?? { input: undefined, output: undefined };
  return {
    id, name: name ?? "", contextWindow: contextWindow === undefined ? "" : String(contextWindow), maxTokens: maxTokens === undefined ? "" : String(maxTokens),
    reasoning: reasoning === true, image: Array.isArray(input) && input.includes("image"), sampling: samplingParams ? JSON.stringify(samplingParams) : "",
    costIn: ci === undefined ? "" : String(ci), costOut: co === undefined ? "" : String(co),
    extra: cost && Object.keys(costRest).length ? { ...extra, _cost: costRest } : extra,
  };
}

const int = (s: string, label: string) => {
  if (!s.trim()) return undefined;
  if (!/^\d+$/.test(s.trim())) throw new Error(`${label}는 정수여야 합니다`);
  return Number(s.trim());
};
const price = (s: string, label: string) => {
  if (!s.trim()) return undefined;
  const n = Number(s.trim());
  if (!Number.isFinite(n) || n < 0) throw new Error(`${label}는 0 이상의 숫자여야 합니다`);
  return n;
};

// Blank numbers are omitted (Pi defaults apply); reasoning/input are written only when switched on.
export function modelOf(r: ModelRow): RegModel {
  const id = r.id.trim();
  if (!id) throw new Error("모델 ID를 입력하세요");
  const { _cost, ...extra } = r.extra as { _cost?: Record<string, number> };
  const ctx = int(r.contextWindow, `${id}: 컨텍스트 크기`), max = int(r.maxTokens, `${id}: 최대 출력 토큰`);
  const ci = price(r.costIn, `${id}: 입력 단가`), co = price(r.costOut, `${id}: 출력 단가`);
  const sp = parseJsonObject(r.sampling, `${id}: 샘플링 값`);
  return {
    ...extra, id, ...(r.name.trim() ? { name: r.name.trim() } : {}),
    ...(ctx !== undefined ? { contextWindow: ctx } : {}), ...(max !== undefined ? { maxTokens: max } : {}),
    ...(r.reasoning ? { reasoning: true } : {}), ...(r.image ? { input: ["text", "image"] } : {}),
    ...(sp ? { samplingParams: sp } : {}),
    ...(ci !== undefined || co !== undefined ? { cost: { ..._cost, input: ci ?? 0, output: co ?? 0 } } : {}),
  };
}

export const formOf = (s: StoredServer | null): ServerForm => ({
  name: s?.name ?? "", baseUrl: s?.baseUrl ?? "", api: s?.api ?? APIS[0], apiKey: "", newHeaders: [], delHeaders: [],
  compat: s?.compat ? JSON.stringify(s.compat, null, 2) : "", models: (s?.models ?? []).map(rowOf),
});

// POST/PUT body with only what changed against `stored` (everything set on create). An empty key is omitted (the server keeps the stored one).
export function toServerBody(f: ServerForm, stored: StoredServer | null): Record<string, unknown> {
  const b: Record<string, unknown> = {};
  if (!stored || f.baseUrl.trim() !== stored.baseUrl) b.baseUrl = f.baseUrl.trim();
  if (!stored || f.api !== stored.api) b.api = f.api;
  if (f.apiKey) { const bad = keyProblem(f.apiKey); if (bad) throw new Error(bad); b.apiKey = f.apiKey; }
  const headers: Record<string, string | null> = {};
  for (const n of f.delHeaders) headers[n] = null;
  for (const h of f.newHeaders) {
    if (!h.name.trim() && !h.value) continue;
    if (!/^[A-Za-z0-9-]{1,64}$/.test(h.name.trim())) throw new Error(`헤더 이름 "${h.name}"은 영문·숫자·-만 쓸 수 있습니다`);
    if (!/^[\x20-\x7e]{1,500}$/.test(h.value)) throw new Error(`헤더 "${h.name}" 값은 영문·숫자·기호·공백 1~500자여야 합니다`);
    headers[h.name.trim()] = h.value;
  }
  if (Object.keys(headers).length) b.headers = headers;
  const compat = parseJsonObject(f.compat, "호환 설정");
  if (stored ? JSON.stringify(compat) !== JSON.stringify(stored.compat ?? null) : compat) b.compat = compat;
  const models = f.models.map(modelOf);
  if (!stored ? models.length > 0 : JSON.stringify(models) !== JSON.stringify(stored.models.map((m) => modelOf(rowOf(m))))) b.models = models;
  return b;
}

// { server: [ticked model ids] } → ["server/id", …] in server, then tick order.
export const refsOf = (sel: Record<string, string[]>): string[] => Object.entries(sel).flatMap(([s, ids]) => ids.map((id) => `${s}/${id}`));
