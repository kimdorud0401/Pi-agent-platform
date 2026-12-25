import { niceMax, type Day } from "./dashboard.ts";

// One measure per day as columns. One series, so no legend; every value is also in the table under the charts.
export function Trend({ title, days, value, format }: { title: string; days: Day[]; value: (d: Day) => number; format: (n: number) => string }) {
  const top = niceMax(Math.max(...days.map(value)));
  const best = days.reduce((a, b) => (value(b) > value(a) ? b : a));
  return (
    <figure className="trend">
      <figcaption>{title}</figcaption>
      <div className="trend-plot" role="img" aria-label={`최근 ${days.length}일 ${title}. 가장 많은 날 ${best.day}, ${format(value(best))}`}>
        <span className="trend-top">{format(top)}</span>
        {days.map((d, i) => (
          <div key={d.day} className="trend-col">
            <i style={{ height: `${(value(d) / top) * 100}%` }} />
            <span className={i < days.length / 2 ? "trend-tip" : "trend-tip end"}><b>{format(value(d))}</b> {d.day.slice(5)}{i === days.length - 1 && " (진행 중)"}</span>
          </div>))}
      </div>
      <div className="trend-x"><span>{days[0]!.day.slice(5)}</span><span>오늘</span></div>
    </figure>
  );
}
