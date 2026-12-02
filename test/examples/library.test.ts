import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { ApiError, agentClient } from "../../examples/agent-api/client.ts";
// @ts-expect-error plain JS examples without type declarations
import { ApiError as WebApiError, agentWeb } from "../../examples/web-client/agent-web.js";

// 가짜 관문: 라이브러리 요청 주소를 적어 두고 정해 둔 본문으로 답한다(실제 엔드포인트에 기대지 않는다).
const urls: string[] = [];
const canned: Record<string, unknown> = {
  "/v1/library": { categories: [{ name: "lot", description: "d", kind: "lot", wiki: true }] },
  "/v1/library/my%20cat/items": { items: [{ name: "a b", pages: 2, wikiUpdatedAt: "2026-01-01T00:00:00.000Z" }] },
  "/v1/library/my%20cat/a%20b/wiki": { pages: [{ path: "issues/a b.md", title: "t", bytes: 3, updatedAt: "2026-01-01T00:00:00.000Z" }] },
  "/v1/library/my%20cat/a%20b/wiki/issues/a%20b.md": { path: "issues/a b.md", content: "hi" },
  "/v1/library/search?q=%EC%98%A8%EB%8F%84+a%26b%3F": { results: [{ category: "lot", item: "L1", path: "index.md", title: "t", line: 3, text: "온도 a&b?" }], truncated: false },
  "/v1/library/search?q=%EC%98%A8%EB%8F%84+a%26b%3F&category=my+cat&item=a+b": { results: [], truncated: true },
  "/v1/library/my%20cat/a%20b/files": { files: [{ path: "로그/a b.txt", bytes: 3, updatedAt: "2026-01-01T00:00:00.000Z" }], truncated: false },
  "/v1/library/my%20cat/a%20b/files/%EB%A1%9C%EA%B7%B8/a%20b.txt": { path: "로그/a b.txt", bytes: 3, content: "abc", truncated: false },
};
const gw = http.createServer((req, res) => {
  urls.push(req.url!);
  const body = canned[req.url!];
  res.writeHead(body ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(body ?? { error: "category not found" }));
});
await new Promise<void>((r) => gw.listen(0, "127.0.0.1", r));
after(() => { gw.closeAllConnections(); gw.close(); });
const url = `http://127.0.0.1:${(gw.address() as AddressInfo).port}`;

for (const [name, make, Err] of [
  ["agent-api", () => agentClient({ url, key: "ak" }), ApiError],
  ["web-client", () => agentWeb({ base: url }), WebApiError],
] as const) {
  test(`${name} 예제: 라이브러리 읽기는 주소를 인코딩해 부르고 배열·본문을 돌려줌`, async () => {
    urls.length = 0;
    const api = make();
    assert.deepEqual(await api.library(), (canned["/v1/library"] as any).categories);
    assert.deepEqual(await api.libraryItems("my cat"), (canned["/v1/library/my%20cat/items"] as any).items);
    assert.deepEqual(await api.wikiPages("my cat", "a b"), (canned["/v1/library/my%20cat/a%20b/wiki"] as any).pages);
    assert.deepEqual(await api.wikiPage("my cat", "a b", "issues/a b.md"), { path: "issues/a b.md", content: "hi" });
    assert.deepEqual(urls.splice(0), ["/v1/library", "/v1/library/my%20cat/items", "/v1/library/my%20cat/a%20b/wiki", "/v1/library/my%20cat/a%20b/wiki/issues/a%20b.md"]);
    assert.deepEqual(await api.searchWiki("온도 a&b?"), canned["/v1/library/search?q=%EC%98%A8%EB%8F%84+a%26b%3F"]);
    assert.deepEqual(await api.searchWiki("온도 a&b?", { category: "my cat", item: "a b" }), { results: [], truncated: true });
    assert.deepEqual(await api.searchWiki("온도 a&b?", { category: undefined }), canned["/v1/library/search?q=%EC%98%A8%EB%8F%84+a%26b%3F"]); // an unset option is left out
    assert.deepEqual(await api.sourceFiles("my cat", "a b"), canned["/v1/library/my%20cat/a%20b/files"]);
    assert.deepEqual(await api.sourceFile("my cat", "a b", "로그/a b.txt"), { path: "로그/a b.txt", bytes: 3, content: "abc", truncated: false });
    assert.deepEqual(urls.splice(0).slice(-2), ["/v1/library/my%20cat/a%20b/files", "/v1/library/my%20cat/a%20b/files/%EB%A1%9C%EA%B7%B8/a%20b.txt"]);
  });

  test(`${name} 예제: 라이브러리 404는 ApiError`, async () => {
    await assert.rejects(make().libraryItems("nope"), (e: any) => e instanceof Err && e.status === 404 && e.message === "category not found");
  });
}
