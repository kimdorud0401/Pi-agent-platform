// 예제 화면을 내고 /v1, /auth를 관문으로 넘기는 작은 서버. 브라우저가 보기에 화면과 API가 같은 주소가 된다.
//   AGENT_URL=http://localhost:8080 node examples/web-client/server.mjs            (로그인 쿠키 방식)
//   AGENT_URL=http://localhost:8080 AGENT_KEY=<키> node examples/web-client/server.mjs  (서버가 키를 붙이는 방식)
// 선택: PORT(기본 3000), HOST(기본 127.0.0.1)
import { readFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const FILES = { "/": ["index.html", "text/html; charset=utf-8"], "/agent-web.js": ["agent-web.js", "text/javascript; charset=utf-8"] };

/** @param {{ agentUrl: string, key?: string }} o */
export function createServer(o) {
  const up = new URL(o.agentUrl);
  const lib = up.protocol === "https:" ? https : http;
  return http.createServer(async (req, res) => {
    const url = req.url ?? "/";
    const end = (code, text) => res.writeHead(code, { "content-type": "text/plain; charset=utf-8" }).end(text);
    if (url.startsWith("/v1/") || url.startsWith("/auth/")) {
      const headers = { ...req.headers, host: up.host };
      if (o.key) {
        // 키를 붙이면 관문이 Origin 검사를 하지 않으므로 여기서 한다: 다른 사이트의 화면이 이 서버를 거쳐 요청하지 못하게.
        const origin = req.headers.origin;
        if (req.method !== "GET" && req.method !== "HEAD" && origin !== undefined && (URL.parse(origin)?.host ?? "") !== req.headers.host) return end(403, "cross-site request");
        headers.authorization = `Bearer ${o.key}`;
        delete headers.cookie;
      }
      const out = lib.request({ protocol: up.protocol, hostname: up.hostname, port: up.port || undefined, method: req.method, path: url, headers }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res); // 스트림(SSE)은 오는 대로 흘려보낸다
      });
      out.on("error", () => { if (!res.headersSent) end(502, "gateway unreachable"); else res.destroy(); });
      res.on("close", () => out.destroy());
      req.pipe(out);
      return;
    }
    const f = FILES[url.split("?")[0]];
    if (!f || (req.method !== "GET" && req.method !== "HEAD")) return end(404, "not found");
    res.writeHead(200, { "content-type": f[1], "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'" }).end(await readFile(path.join(here, f[0])));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { AGENT_URL, AGENT_KEY, PORT = "3000", HOST = "127.0.0.1" } = process.env;
  if (!AGENT_URL) { console.error("AGENT_URL이 필요합니다"); process.exit(1); }
  createServer({ agentUrl: AGENT_URL, key: AGENT_KEY }).listen(Number(PORT), HOST, () => {
    console.log(`http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}  →  ${AGENT_URL}  (${AGENT_KEY ? "서버가 키를 붙임: 이 화면에 닿는 사람은 모두 그 키의 권한으로 쓴다" : "로그인 쿠키: 관문의 PUBLIC_URL에 이 주소가 있어야 한다"})`);
  });
}
