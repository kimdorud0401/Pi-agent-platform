// Inline stroke icons (16px grid, 1.5 stroke); decorative, so callers label the button instead.
const paths = {
  menu: "M2.5 4.5h11M2.5 8h11M2.5 11.5h11",
  copy: "M5.5 5.5V3.25c0-.41.34-.75.75-.75h6.5c.41 0 .75.34.75.75v6.5c0 .41-.34.75-.75.75H10.5M3.25 5.5h6.5c.41 0 .75.34.75.75v6.5c0 .41-.34.75-.75.75h-6.5a.75.75 0 0 1-.75-.75v-6.5c0-.41.34-.75.75-.75Z",
  trash: "M2.75 4.5h10.5M6.5 4.5V3h3v1.5M4.25 4.5l.6 8.4c.03.4.36.6.75.6h4.8c.39 0 .72-.2.75-.6l.6-8.4",
  plus: "M8 3v10M3 8h10",
  edit: "M10.5 3 13 5.5 6 12.5H3.5V10L10.5 3ZM9 4.5 11.5 7",
  send: "M8 13V3.5M4 7.5 8 3.5l4 4",
  stop: "M4.5 4.5h7v7h-7z",
  logo: "M8 1.75 13.5 4.9v6.2L8 14.25 2.5 11.1V4.9L8 1.75ZM8 8l5.5-3.1M8 8v6.25M8 8 2.5 4.9",
} as const;

export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg className="i" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={paths[name]} />
    </svg>
  );
}
