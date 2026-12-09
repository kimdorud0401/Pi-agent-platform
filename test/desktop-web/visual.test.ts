import assert from "node:assert/strict";
import { test } from "node:test";
import { withImages, EXPORT_IMAGES_MAX } from "../../desktop/web/src/export.ts";
import { frameHtml, mdHtml as html } from "../../desktop/web/src/md-html.ts";
import { DATA_MAX, FRAME_SANDBOX, HTML_CSP, HTML_MAX, filePath, htmlDoc, htmlFits, imageKind, isSvg, neutralize } from "../../desktop/web/src/visual.ts";

const png = (bytes: number) => "data:image/png;base64," + "A".repeat(Math.floor(bytes / 3) * 4); // whole base64 groups, rounded down
const files = (p: string) => `/img?path=${encodeURIComponent(p)}`;

test("이미지 분류: 허용된 data: 이미지, 크기 한도, 허용되지 않은 data: 형식", () => {
  assert.equal(imageKind(png(10)), "data");
  for (const t of ["jpeg", "gif", "webp", "PNG"]) assert.equal(imageKind(`data:image/${t};base64,AAAA`), "data", t);
  assert.equal(imageKind(png(DATA_MAX)), "data");
  assert.equal(imageKind(png(DATA_MAX + 6)), "none");
  for (const s of ["data:text/html;base64,PHA+", "data:image/png,rawbytes", "data:image/bmp;base64,AAAA", "data:application/octet-stream;base64,AAAA"]) assert.equal(imageKind(s), "none", s);
  assert.equal(imageKind("data:image/svg+xml;base64,PHN2Zz4="), "svg"); // drawn only through the SVG checks, never as given
});

test("이미지 분류: 바깥 주소, 다른 스킴, 세션 파일 경로", () => {
  for (const s of ["http://x.example/a.png", "HTTPS://x.example/a.png"]) assert.equal(imageKind(s), "link", s);
  for (const s of ["javascript:alert(1)", "file:///etc/passwd", "blob:http://x/y", "//x.example/a.png", "\\\\host\\share\\a.png", "", "  "]) assert.equal(imageKind(s), "none", s);
  for (const s of ["out/chart.png", "./a.png", "../a.png", "/abs/a.png", "C:/work/a.png", "C:\\work\\a.png", "그림.png"]) assert.equal(imageKind(s), "file", s);
});

test("Md: data: 이미지는 그리고, 바깥 주소는 링크 글, 다른 스킴은 글", () => {
  const d = png(30);
  assert.match(html(`![점](${d})`), new RegExp(`<img class="picture" alt="점" src="${d.replace(/[+/]/g, "\\$&")}"`));
  const ext = html("![로고](https://x.example/l.png)");
  assert.doesNotMatch(ext, /<img/);
  assert.match(ext, /<a href="https:\/\/x\.example\/l\.png">이미지: 로고 \(https:\/\/x\.example\/l\.png\)<\/a>/);
  const js = html("![x](javascript:alert(1))");
  assert.doesNotMatch(js, /<img|<a /);
  assert.match(js, /<span>이미지: x \(javascript:alert\(1\)\)<\/span>/);
  assert.doesNotMatch(html(`![t](data:text/html;base64,PHNjcmlwdD4=)`), /<img/);
  assert.doesNotMatch(html(`![big](${png(DATA_MAX + 6)})`), /<img/);
});

test("Md: data:image/svg+xml은 SVG 그림과 같은 검사를 거쳐 다시 만든 주소로만 그린다", () => {
  const svg = '<svg viewBox="0 0 4 4"><rect width="2" height="2"/></svg>';
  const out = html(`![s](data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")})`);
  assert.match(out, /<img class="diagram svg" alt="SVG 그림" src="data:image\/svg\+xml;charset=utf-8,%3Csvg%20xmlns/);
  assert.doesNotMatch(html(`![s](data:image/svg+xml;base64,${Buffer.from("<p>no</p>").toString("base64")})`), /<img/);
});

test("Md: 세션 파일 경로는 files가 있을 때만 그 주소로 읽고, 없으면 요청 없이 글", () => {
  const withF = html("![차트](out/차트.png)", files);
  assert.match(withF, /<img class="picture" alt="차트" src="\/img\?path=out%2F%EC%B0%A8%ED%8A%B8\.png"/);
  const without = html("![차트](out/차트.png)");
  assert.doesNotMatch(without, /<img/);
  assert.match(without, /<span>이미지: 차트 \(out\/차트\.png\)<\/span>/);
  assert.doesNotMatch(html("![x](//x.example/a.png)", files), /<img/); // never handed to the image endpoint
});

test("Md: 시각 요소마다 코드 보기·크게 보기·내려받기 줄이 붙는다", () => {
  for (const out of [html(`![점](${png(3)})`), html("```svg\n<svg viewBox=\"0 0 9 9\"><rect/></svg>\n```"), html("![a](a.png)", files)]) {
    const bar = /<span class="visual-bar" role="toolbar" aria-label="([^"]+)">(.*?)<\/span>/.exec(out);
    assert.ok(bar, out);
    for (const b of ["코드 보기", "크게 보기", "내려받기"]) assert.match(bar[2]!, new RegExp(`<button type="button" class="sm" aria-label="${bar[1]} ${b}">${b}</button>`));
  }
  assert.match(html("![a](a.png)", files), /^<p><span class="visual">/); // phrasing elements inside a paragraph
});

test("HTML 문서: 화면의 CSP와 base가 모델 내용보다 먼저 온다", () => {
  const doc = htmlDoc("<p>본문</p>", { fg: "#111", bg: "#fff", light: true });
  const csp = doc.indexOf(`<meta http-equiv="Content-Security-Policy" content="${HTML_CSP}">`), base = doc.indexOf('<base target="_blank">'), body = doc.indexOf("<p>본문</p>");
  assert.ok(csp > 0 && base > csp && body > base, doc);
  assert.equal(HTML_CSP, "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'");
  assert.match(doc, /color:#111;background:#fff/);
});

test("HTML 문서: 모델의 base, meta(새로 고침, CSP), link, target, srcdoc은 요소나 속성이 되지 못한다", () => {
  const evil = '<BASE href="/v1/" target=_self><meta http-equiv="refresh" content="0;url=https://x.example/?q"><meta http-equiv=Content-Security-Policy content="default-src *">' +
    '<link rel=dns-prefetch href=//x.example><a href="/v1/sessions" target="_top">t</a><a href=x TARGET=_parent>p</a><area target=_self><a href="y"target=_self>q</a><a/target=_self>r</a>' +
    '<iframe srcdoc="&lt;meta http-equiv=refresh content=0;url=/v1>"></iframe><base\ttarget=_self><meta/charset=utf-8>';
  const out = neutralize(evil);
  assert.doesNotMatch(out, /<(?:base|meta|link)[\t\n\f\r />]/i);
  assert.doesNotMatch(out, /target|srcdoc/i);
  // Visible text and attribute values keep their characters: only references replace them.
  assert.equal(neutralize("목표(target)와 <b>meta</b>"), "목표(targe&#116;)와 <b>meta</b>");
  // A usual full document: its head tags become invisible <wbr>, not text.
  assert.equal(neutralize('<html><head><meta charset="utf-8"><Meta name="viewport" content="width=device-width"><link rel="stylesheet" href="https://x.example/a.css"><style>p{color:red}</style></head><body><p>본문</p></body></html>'),
    '<html><head><wbr charset="utf-8"><wbr name="viewport" content="width=device-width"><wbr rel="stylesheet" href="https://x.example/a.css"><style>p{color:red}</style></head><body><p>본문</p></body></html>');
  assert.equal(neutralize('<a title="target">x</a>'), '<a title="targe&#116;">x</a>');
  // A declarative shadow root would hide its SVG links from the selfLinks check.
  assert.equal(neutralize('<div><template ShadowRootMode="open"><svg><a href="/v1">x</a></svg></template><template shadowroot=open></template></div>'),
    '<div><template ShadowRootMod&#101;="open"><svg><a href="/v1">x</a></svg></template><template shadowroo&#116;=open></template></div>');
  assert.doesNotMatch(neutralize("<template shadowrootmode=open shadowroot=open>"), /shadowroot(?:mode)?=/i);
  const doc = htmlDoc(evil, { fg: "#000", bg: "#fff", light: true });
  assert.equal(doc.match(/<base\b/gi)?.length, 1);
  assert.equal(doc.match(/<meta\b/gi)?.length, 2); // the CSP and DNS prefetch off, both the page's
});

test("SVG 판별: 주석이 많아도 바로 끝나고, 그림 크기 읽기도 오래 걸리지 않는다", () => {
  let t0 = performance.now();
  assert.equal(isSvg("<!---->".repeat(10_000) + "x"), false);
  assert.equal(isSvg("<!---->".repeat(10_000) + "<svg></svg>"), true);
  assert.equal(isSvg("<!-- a--b ---> <svg viewBox='0 0 1 1'></svg>"), true);
  assert.ok(performance.now() - t0 < 500, `${performance.now() - t0} ms`);
  const many = "<svg " + "<svg".repeat(60_000) + "></svg>"; // passes isSvg; every "<svg" used to start a scan to the end
  assert.ok(isSvg(many));
  t0 = performance.now();
  assert.match(html("```svg\n" + many + "\n```"), /<img class="diagram svg"/);
  assert.ok(performance.now() - t0 < 1000, `${performance.now() - t0} ms`);
});

test("HTML 블록: 256KB까지만 그리고, 서버 렌더와 흐르는 중에는 코드", () => {
  assert.equal(htmlFits("x".repeat(HTML_MAX)), true);
  assert.equal(htmlFits("x".repeat(HTML_MAX + 1)), false);
  assert.equal(htmlFits("  "), false);
  assert.match(html("```html\n<p>x</p>\n```"), /<div class="code"><pre><code class="hljs language-html">/);
});

test("HTML 틀: sandbox는 정확히 allow-popups와 allow-popups-to-escape-sandbox", () => {
  assert.equal(FRAME_SANDBOX, "allow-popups allow-popups-to-escape-sandbox");
  const out = frameHtml("<p>x</p>");
  const sandbox = /sandbox="([^"]*)"/.exec(out)?.[1];
  assert.deepEqual(sandbox?.split(" ").sort(), ["allow-popups", "allow-popups-to-escape-sandbox"]);
  assert.doesNotMatch(out, /allow-scripts|allow-same-origin|allow-forms|allow-top-navigation/);
  assert.match(out, /srcDoc="&lt;p&gt;x&lt;\/p&gt;"|srcdoc="&lt;p&gt;x&lt;\/p&gt;"/i);
});

const blob = (n: number, type = "image/png") => new Blob([new Uint8Array(n)], { type });
const line = (text: string) => ({ role: "assistant" as const, text });

test("내보내기: 세션 파일 이미지는 합계 한도까지 data:로 넣고, 넘거나 읽지 못하면 '이미지: 파일 이름'", async () => {
  const sizes: Record<string, number> = { "a.png": 6, "dir/b.png": 6, "c.png": 3 };
  const asked: string[] = [];
  const load = async (p: string) => { asked.push(p); return p in sizes ? blob(sizes[p]!) : null; };
  const [u, a] = await withImages([{ role: "user", text: "![x](a.png)" }, line("앞 ![가](a.png) 중간 ![나[1]](dir/b.png) ![다](c.png) ![라](gone.png) ![밖](https://x.example/e.png) 끝")], load, 10);
  assert.equal(u!.text, "![x](a.png)"); // user lines stay as written
  assert.equal(a!.text, `앞 ![가](data:image/png;base64,${"A".repeat(8)}) 중간 이미지: b.png ![다](data:image/png;base64,AAAA) 이미지: gone.png ![밖](https://x.example/e.png) 끝`);
  assert.deepEqual(asked, ["a.png", "dir/b.png", "c.png", "gone.png"]);
});

test("내보내기: 설명의 대괄호와 역슬래시는 이스케이프되어 이미지 문법이 깨지지 않는다", async () => {
  const [a] = await withImages([line("![a \\] b](c.png) ![x\\\\](d.png)")], async () => blob(3));
  assert.equal(a!.text, "![a \\] b](data:image/png;base64,AAAA) ![x\\\\](data:image/png;base64,AAAA)");
});

test("내보내기: 화면과 같은 경로를 한 번만 요청하고, 한도를 다 쓰면 더 받지 않는다", async () => {
  const asked: string[] = [];
  const load = async (p: string) => { asked.push(p); return blob(5); };
  const [a] = await withImages([line("![1](a%20b.png) ![2](<a b.png>) ![3](c.png) ![4](d.png)")], load, 10);
  assert.deepEqual(asked, ["a b.png"]); // the same file once; the budget (10) is spent by its two uses, so c and d are not fetched
  assert.equal(a!.text, "![1](data:image/png;base64,AAAAAAA=) ![2](data:image/png;base64,AAAAAAA=) 이미지: c.png 이미지: d.png");
});

test("이미지 경로: 풀어서 다른 기계나 NUL이 되는 경로는 요청하지 않는다", async () => {
  const asked: string[] = [];
  const bad = ["%5C%5Chost%5Cshare%5Ca.png", "%2F%2Fhost/a.png", "%2F%5Chost/a.png", "a%00.png", "%6Aavascript:x.png"];
  await withImages([line(bad.map((p) => `![x](${p})`).join(" "))], async (p) => { asked.push(p); return blob(3); });
  assert.equal(asked.length, 0);
  for (const p of bad) {
    const out = html(`![x](${p})`, (q) => { asked.push(q); return "/img"; });
    assert.doesNotMatch(out, /<img/, p);
    assert.match(out, /이미지를 불러올 수 없습니다/, p);
  }
  assert.deepEqual(asked, []);
  assert.equal(filePath("a%20b.png"), "a b.png");
  assert.equal(filePath("100%.png"), "100%.png");
});

test("내보내기: 기본 한도는 20MB, 이미지가 아닌 응답은 넣지 않는다", async () => {
  assert.equal(EXPORT_IMAGES_MAX, 20 * 1024 * 1024);
  const [under] = await withImages([line("![a](a.png)")], async () => blob(EXPORT_IMAGES_MAX));
  assert.match(under!.text, /^!\[a\]\(data:image\/png;base64,/);
  const [over] = await withImages([line("![a](a.png)")], async () => blob(EXPORT_IMAGES_MAX + 1));
  assert.equal(over!.text, "이미지: a.png");
  const [html] = await withImages([line("![a](a.png)")], async () => blob(3, "text/html"));
  assert.equal(html!.text, "이미지: a.png");
  const [failed] = await withImages([line("![a](a.png)")], async () => { throw new Error("network"); });
  assert.equal(failed!.text, "이미지: a.png");
});
