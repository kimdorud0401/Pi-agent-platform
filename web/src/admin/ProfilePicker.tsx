export function ProfilePicker({ known, value, onChange }: { known: string[] | null; value: string[]; onChange: (v: string[]) => void }) {
  const toggle = (n: string, on: boolean) => onChange(on ? [...new Set([...value, n])] : value.filter((x) => x !== n));
  const unknown = known ? value.filter((n) => !known.includes(n)) : []; // known null: list not loaded, so nothing is "unknown"
  const shown = known ?? value;
  if (!shown.length && !unknown.length) return <span className="muted">{known ? "프로파일이 없습니다 (프로파일 관리에서 만드세요)" : "프로파일 목록을 불러오지 못했습니다"}</span>;
  return (
    <span className="cell" role="group" aria-label="프로파일">
      {shown.map((n) => <label key={n} className="check"><input type="checkbox" checked={value.includes(n)} onChange={(e) => toggle(n, e.target.checked)} /> {n}</label>)}
      {unknown.map((n) => <label key={n} className="check"><input type="checkbox" checked onChange={(e) => toggle(n, e.target.checked)} /> {n} <span className="badge err">없는 프로파일</span></label>)}
    </span>
  );
}
