// Inline stroke icons (16px grid, 1.5 stroke); decorative, so callers label the button instead.
const paths = {
  copy: "M5.5 5.5V3.25c0-.41.34-.75.75-.75h6.5c.41 0 .75.34.75.75v6.5c0 .41-.34.75-.75.75H10.5M3.25 5.5h6.5c.41 0 .75.34.75.75v6.5c0 .41-.34.75-.75.75h-6.5a.75.75 0 0 1-.75-.75v-6.5c0-.41.34-.75.75-.75Z",
  trash: "M2.75 4.5h10.5M6.5 4.5V3h3v1.5M4.25 4.5l.6 8.4c.03.4.36.6.75.6h4.8c.39 0 .72-.2.75-.6l.6-8.4",
  plus: "M8 3v10M3 8h10",
  edit: "M10.5 3 13 5.5 6 12.5H3.5V10L10.5 3ZM9 4.5 11.5 7",
  send: "M8 13V3.5M4 7.5 8 3.5l4 4",
  stop: "M4.5 4.5h7v7h-7z",
  clip: "M10.5 5 6 9.5a1.06 1.06 0 0 0 1.5 1.5L12 6.5a2.12 2.12 0 0 0-3-3L4.5 8a3.18 3.18 0 0 0 4.5 4.5L13 8.5",
  sun: "M8 10.75a2.75 2.75 0 1 0 0-5.5 2.75 2.75 0 0 0 0 5.5ZM8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.05 1.05M11.55 11.55l1.05 1.05M3.4 12.6l1.05-1.05M11.55 4.45l1.05-1.05",
  moon: "M13.25 9.4A5.5 5.5 0 0 1 6.6 2.75a5.5 5.5 0 1 0 6.65 6.65Z",
  // admin navigation
  chat: "M2.5 3.5h11v7.5H8l-3 2.5V11H2.5V3.5Z",
  library: "M2.5 3.5h4.25c.69 0 1.25.56 1.25 1.25V13c0-.55-.45-1-1-1H2.5V3.5ZM13.5 3.5H9.25C8.56 3.5 8 4.06 8 4.75V13c0-.55.45-1 1-1h4.5V3.5Z",
  users: "M6 7.5a2.25 2.25 0 1 0 0-4.5 2.25 2.25 0 0 0 0 4.5ZM2 13.25c0-2.1 1.8-3.5 4-3.5s4 1.4 4 3.5M10.75 3.2a2.25 2.25 0 0 1 0 4.1M12 9.9c1.2.45 2 1.6 2 3.35",
  key: "M5.5 13.25a2.75 2.75 0 1 0 0-5.5 2.75 2.75 0 0 0 0 5.5ZM7.45 8.55 13 3M11 5l1.75 1.75M9.25 6.75l1 1",
  profiles: "M2.5 4.5h11M2.5 11.5h11M10 3v3M6 10v3",
  models: "M4.5 4.5h7v7h-7v-7ZM6.5 2v2.5M9.5 2v2.5M6.5 11.5V14M9.5 11.5V14M2 6.5h2.5M2 9.5h2.5M11.5 6.5H14M11.5 9.5H14",
  skills: "M8 2.5l1.4 4.1 4.1 1.4-4.1 1.4L8 13.5 6.6 9.4 2.5 8l4.1-1.4L8 2.5Z",
  mcp: "M6 2.5v3M10 2.5v3M4.5 5.5h7v2a3.5 3.5 0 0 1-7 0v-2ZM8 11v2.5",
  sessions: "M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01",
  servers: "M2.5 3h11v4h-11V3ZM2.5 9h11v4h-11V9ZM5 5h.01M5 11h.01",
  status: "M1.5 8h3l2-4.5 3 9 2-4.5h3",
  clock: "M8 14a6 6 0 1 0 0-12 6 6 0 0 0 0 12ZM8 4.75V8l2.25 1.5",
  usage: "M2.5 13.5h11M4.5 11V8M8 11V4M11.5 11V6.5",
  audit: "M5.5 2.5h5v2h-5v-2ZM5.5 3.5h-2v10h9v-10h-2M5.5 8h5M5.5 10.5h3",
  folder: "M2.5 4.25c0-.41.34-.75.75-.75h3l1.5 1.75h5c.41 0 .75.34.75.75v6c0 .41-.34.75-.75.75h-9.5a.75.75 0 0 1-.75-.75v-7.5Z",
  move: "M2.5 8h9M8.5 4.5 12 8l-3.5 3.5M13.5 3v10",
  up: "M5 7.5v6M5 7.5l2.5-5c1 0 1.5.7 1.5 1.5v2.5h3.5a1 1 0 0 1 1 1.2l-.8 3.8a1 1 0 0 1-1 .8H5",
  down: "M5 8.5v-6M5 8.5l2.5 5c1 0 1.5-.7 1.5-1.5V9.5h3.5a1 1 0 0 0 1-1.2l-.8-3.8a1 1 0 0 0-1-.8H5",
} as const;
export type IconName = keyof typeof paths;
export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="i" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={paths[name]} />
    </svg>
  );
}
