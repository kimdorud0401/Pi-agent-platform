import http from "node:http";
import https from "node:https";

export type GwResult = { status: number; body: any }; // status 0 = connection failure or timeout; never throws
export type Gw = (method: string, path: string, body?: unknown, timeoutMs?: number) => Promise<GwResult>;

// node:http, not fetch: fetch gives up waiting for response headers after 300 s, but a reply can take longer.
export function gatewayClient(o: { url: string; key: string }): Gw {
  const base = new URL(o.url);
  const lib = base.protocol === "https:" ? https : http;
  return (method, path, body, timeoutMs = 30_000) =>
    new Promise<GwResult>((resolve) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      let settled = false;
      const done = (r: GwResult) => { if (!settled) { settled = true; resolve(r); } };
      try {
        const req = lib.request({
          protocol: base.protocol, hostname: base.hostname, port: base.port || undefined, method, path,
          headers: {
            authorization: `Bearer ${o.key}`,
            ...(data !== undefined ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}),
          },
        }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            let parsed: any;
            try { parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* empty or not JSON */ }
            done({ status: res.statusCode ?? 0, body: parsed });
          });
          res.on("error", () => done({ status: 0, body: undefined }));
        });
        req.setTimeout(timeoutMs, () => req.destroy()); // socket idle timeout
        req.on("error", () => done({ status: 0, body: undefined }));
        req.on("close", () => done({ status: 0, body: undefined })); // no-op once resolved
        req.end(data);
      } catch {
        done({ status: 0, body: undefined });
      }
    });
}
