import { ALL_MONTHS, monthGroups, NO_MONTH, pickMonth } from "./library.ts";

// Year/month choice for a list of dated names; nothing is drawn when there is only one group.
export function MonthPick({ names, value, onChange }: { names: string[]; value: string; onChange: (key: string) => void }) {
  const groups = monthGroups(names);
  if (groups.length < 2) return null;
  const dated = groups.filter((g) => g.key !== NO_MONTH), none = groups.find((g) => g.key === NO_MONTH);
  const years = [...new Set(dated.map((g) => g.key.slice(0, 4)))];
  return (
    <label className="check">기간 <select value={pickMonth(groups, value)} onChange={(e) => onChange(e.target.value)}>
      <option value={ALL_MONTHS}>전체 ({names.length})</option>
      {years.map((y) => <optgroup key={y} label={`${y}년`}>
        {dated.filter((g) => g.key.startsWith(y)).map((g) => <option key={g.key} value={g.key}>{y}년 {Number(g.key.slice(5))}월 ({g.count})</option>)}
      </optgroup>)}
      {none && <option value={NO_MONTH}>기타 ({none.count})</option>}
    </select></label>
  );
}
