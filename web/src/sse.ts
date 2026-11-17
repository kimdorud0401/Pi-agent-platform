// Multi-line `data:` is not supported: the server sends one JSON line per event.
// Incremental SSE parser: "data: <json>" lines per "\n\n" block; comments and bad JSON are skipped.
export function parseSse(onEvent: (e: unknown) => void): { push(chunk: string): void; end(): void } {
  let buf = "";
  const block = (b: string) => {
    for (const line of b.split("\n")) {
      if (!line.startsWith("data:")) continue;
      try { onEvent(JSON.parse(line.slice(5).trimStart())); } catch { /* skip malformed */ }
    }
  };
  return {
    push(chunk) {
      buf = (buf + chunk).replace(/\r\n/g, "\n");
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) { block(buf.slice(0, i)); buf = buf.slice(i + 2); }
    },
    end() { if (buf.trim()) block(buf); buf = ""; },
  };
}
