import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type Reply = { entries: object[] } | { text: string } | { raw: string } | { status: number } | "hang" | "reset";
export type FakeModel = {
  url: string;
  requests: { headers: Record<string, any>; body: any; kind: "index" | "summary" }[];
  reply: (fn: (r: { kind: "index" | "summary"; body: any; n: number; lines: [number, number] | null }) => Reply) => void;
  close(): Promise<void>;
};

export async function fakeModel(): Promise<FakeModel> {
  const requests: FakeModel["requests"] = [];
  const counts = { index: 0, summary: 0 };
  let fn: Parameters<FakeModel["reply"]>[0] = ({ kind, n, lines }) =>
    kind === "index"
      ? { entries: [{ time: null, kind: "info", text: `lines ${lines![0]}-${lines![1]}`, lines, system: "guess" }] }
      : { text: "요약 " + n };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      res.writeHead(404, { "content-type": "application/json" }).end('{"error":"x"}');
      return;
    }
    let raw = "";
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    const last: string = body.messages[body.messages.length - 1].content;
    const kind = last.includes("[새 항목]") ? "summary" : "index";
    requests.push({ headers: req.headers, body, kind });
    const n = ++counts[kind];
    const nums = [...last.matchAll(/^(\d+)\| /gm)].map((m) => Number(m[1]));
    const lines: [number, number] | null = kind === "index" && nums.length ? [nums[0], nums[nums.length - 1]] : null;
    const r = await fn({ kind, body, n, lines });
    const ok = (content: string) =>
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] }),
      );
    if (r === "hang") return;
    if (r === "reset") return void req.socket.destroy();
    if ("status" in r) return void res.writeHead(r.status, { "content-type": "application/json" }).end('{"error":"x"}');
    if ("entries" in r) return ok(JSON.stringify({ entries: r.entries }));
    if ("text" in r) return ok(r.text);
    ok(r.raw);
  };

  const server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    reply: (f) => void (fn = f),
    close: () =>
      new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      }),
  };
}
