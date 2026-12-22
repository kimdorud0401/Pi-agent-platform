import type { ItemForm } from "../profile-test-form.ts";

// The inputs of one 문항, shared by the 프로파일 시험 screen and the dialog of 답 평가.
export const TestItemFields = ({ f, set }: { f: ItemForm; set: (p: Partial<ItemForm>) => void }) => (
  <>
    <label className="field">질문 (앞 대화 없이도 뜻이 통해야 합니다. 돌릴 때마다 새 세션에 보냅니다)<textarea required rows={5} maxLength={20000} value={f.question} onChange={(e) => set({ question: e.target.value })} /></label>
    <label className="field">lot (선택, 그 lot의 세션에서 묻습니다)<input maxLength={200} value={f.lot} onChange={(e) => set({ lot: e.target.value })} /></label>
    <p className="muted">채점 규칙은 모두 맞아야 "맞음"입니다. 하나도 적지 않으면 사람이 답을 읽고 채점합니다. 대소문자와 띄어쓰기는 무시합니다.</p>
    <label className="field">들어가야 할 말 (한 줄에 하나. 같은 뜻의 표현은 | 로 나눠 적으면 그중 하나만 있어도 됩니다)<textarea rows={3} placeholder={"진공 압력 저하 | vacuum low\nAL-1023"} value={f.must} onChange={(e) => set({ must: e.target.value })} /></label>
    <label className="field">들어가면 안 되는 말 (한 줄에 하나)<textarea rows={2} value={f.mustNot} onChange={(e) => set({ mustNot: e.target.value })} /></label>
    <label className="field">읽어야 할 파일 (한 줄에 하나, 경로의 일부. 찾기만 하고 열지 않은 파일은 세지 않습니다)<textarea rows={2} placeholder="overview.md" value={f.files} onChange={(e) => set({ files: e.target.value })} /></label>
    <label className="field">메모 (선택, 채점에 쓰지 않습니다)<textarea rows={2} maxLength={2000} value={f.note} onChange={(e) => set({ note: e.target.value })} /></label>
  </>
);
