import assert from "node:assert/strict";
import { test } from "node:test";
import v8 from "node:v8";
import { runInNewContext } from "node:vm";
import { oneAtATime, withImages, EXPORT_IMAGES_MAX } from "../../desktop/web/src/export.ts";
import { frameHtml, mdHtml as html } from "../../desktop/web/src/md-html.ts";
import { DATA_MAX, FRAME_SANDBOX, HTML_CSP, HTML_MAX, SVG_MAX, filePath, htmlDoc, htmlFits, imageKind, isSvg, neutralize, selfLinks, svgOfData } from "../../desktop/web/src/visual.ts";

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
  assert.match(ext, /<a href="https:\/\/x\.example\/l\.png" target="_blank" rel="noopener noreferrer">이미지: 로고 \(https:\/\/x\.example\/l\.png\)<\/a>/);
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
  assert.equal(neutralize("목표(target)와 <b>meta</b>"), "목표(target)와 <b>meta</b>");
  // A usual full document: its head tags become invisible <wbr>, not text.
  assert.equal(neutralize('<html><head><meta charset="utf-8"><Meta name="viewport" content="width=device-width"><link rel="stylesheet" href="https://x.example/a.css"><style>p{color:red}</style></head><body><p>본문</p></body></html>'),
    '<html><head><wbr charset="utf-8"><wbr name="viewport" content="width=device-width"><wbr re&#108;="stylesheet" href="https://x.example/a.css"><style>p{color:red}</style></head><body><p>본문</p></body></html>');
  assert.equal(neutralize('<a title="target">x</a>'), '<a title="target">x</a>');
  // A declarative shadow root would hide its SVG links from the selfLinks check.
  assert.equal(neutralize('<div><template ShadowRootMode="open"><svg><a href="/v1">x</a></svg></template><template shadowroot=open></template></div>'),
    '<div><template ShadowRootMod&#101;="open"><svg><a href="/v1">x</a></svg></template><template shadowroo&#116;=open></template></div>');
  assert.doesNotMatch(neutralize("<template shadowrootmode=open shadowroot=open>"), /shadowroot(?:mode)?=/i);
  const doc = htmlDoc(evil, { fg: "#000", bg: "#fff", light: true });
  assert.equal(doc.match(/<base\b/gi)?.length, 1);
  assert.equal(doc.match(/<meta\b/gi)?.length, 4); // charset, CSP, DNS prefetch off and referrer, all the page's
});

test("HTML 문서: 속성으로 쓰인 target·rel·srcdoc·shadowroot만 바뀌고 CSS와 글의 같은 낱말은 그대로", () => {
  const css = '<style>.target-value{color:red} :target{outline:0} .rel{}</style><p class="target rel">x</p>';
  assert.equal(neutralize(css), css);
  for (const a of ['<a target = "_top">', '<a TARGET\n="_top">', '<a\ttarget\t=_top>', '<button formtarget="_top">', '<a rel=opener>', '<a REL = "opener">', '<template shadowrootmode="open">', '<iframe srcdoc ="x">']) {
    assert.doesNotMatch(neutralize(a), /(?:target|rel|srcdoc|shadowroot(?:mode)?)[\t\n\f\r ]*=/i, a);
  }
});

test("HTML 문서: 문자 집합이 맨 앞, 리퍼러를 보내지 않는다", () => {
  const doc = htmlDoc("<p>x</p>", { fg: "#000", bg: "#fff", light: true });
  assert.ok(doc.startsWith('<!doctype html><html><head><meta charset="utf-8">'), doc);
  assert.ok(doc.indexOf('<meta name="referrer" content="no-referrer">') < doc.indexOf("<p>x</p>"), doc);
});

test("HTML 틀: 프레임 자체를 옮기는 SVG·MathML 링크가 있으면 코드로 남긴다(selfLinks)", () => {
  const XHTML = "http://www.w3.org/1999/xhtml", SVG = "http://www.w3.org/2000/svg", MATH = "http://www.w3.org/1998/Math/MathML";
  const el = (namespaceURI: string | null, localName: string, ...attrs: string[]) => ({ namespaceURI, localName, hasAttribute: (n: string) => attrs.includes(n) });
  const doc = (...els: ReturnType<typeof el>[]) => ({ querySelectorAll: (s: string) => { assert.equal(s, "*"); return els; } });
  const base = el(XHTML, "base", "target"); // the page's own
  assert.equal(selfLinks(doc(base)), false);
  assert.equal(selfLinks(doc(base, el(XHTML, "a", "href"), el(XHTML, "p"), el(SVG, "rect"), el(MATH, "mi"))), false); // html links follow <base target>
  assert.equal(selfLinks(doc(base, el(XHTML, "p"), el(SVG, "a"))), true);
  assert.equal(selfLinks(doc(el(MATH, "mi", "href"))), true);
  assert.equal(selfLinks(doc(el(null, "a"))), true);
  // An element's own target, even valueless (left by neutralize), wins over <base target>.
  assert.equal(selfLinks(doc(base, el(XHTML, "a", "href", "target"))), true);
  assert.equal(selfLinks(doc(base, el(XHTML, "area", "target"))), true);
});

test("Md: 허용되지 않은 data: 이미지는 주소 전체가 아니라 형식과 크기만 글로 보인다, image/jpg는 JPEG", () => {
  for (const [src, head] of [["data:image/avif;base64," + "A".repeat(4000), "data:image/avif;base64"], [png(DATA_MAX + 6), "data:image/png;base64"], ["data:image/png," + "x".repeat(4000), "data:image/png"]] as const) {
    const out = html(`![a](${src})`);
    assert.doesNotMatch(out, /<img|AAAA|xxxx/, head);
    assert.match(out, new RegExp(`<span>이미지: a \\(${head.replace(/[+/]/g, "\\$&")},… \\(\\d+ KB\\)\\)</span>`), head);
  }
  const svgBig = "data:image/svg+xml," + "%20".repeat(SVG_MAX + 1);
  assert.doesNotMatch(html(`![s](${svgBig})`), /%20%20/);
  assert.equal(imageKind("data:image/jpg;base64,AAAA"), "data");
  assert.match(html("![j](data:image/jpg;base64,AAAA)"), /<img class="picture" alt="j" src="data:image\/jpg;base64,AAAA"/);
});

test("이미지 크기: 실제로 인코딩한 2MB는 통과, 2MB + 1은 거절(패딩은 바이트가 아니다)", () => {
  const enc = (n: number) => "data:image/png;base64," + Buffer.alloc(n).toString("base64");
  assert.equal(imageKind(enc(DATA_MAX - 1)), "data");
  assert.equal(imageKind(enc(DATA_MAX)), "data");
  assert.equal(imageKind(enc(DATA_MAX + 1)), "none");
  assert.equal(imageKind("data:image/png;base64,AA=A"), "none"); // padding only at the end
});

test("data: SVG: 풀기 전에 인코딩된 길이를 먼저 본다", (t) => {
  const atob = t.mock.method(globalThis, "atob");
  const dec = t.mock.method(globalThis, "decodeURIComponent");
  assert.equal(svgOfData("data:image/svg+xml;base64," + "A".repeat(9 * SVG_MAX + 4)), null);
  assert.equal(svgOfData("data:image/svg+xml," + "%20".repeat(3 * SVG_MAX + 1)), null);
  assert.equal(atob.mock.callCount() + dec.mock.callCount(), 0);
  const svg = "<svg></svg>";
  assert.equal(svgOfData("data:image/svg+xml;base64," + Buffer.from(svg).toString("base64")), svg); // the decoded check still applies after
  assert.equal(svgOfData("data:image/svg+xml," + encodeURIComponent(svg)), svg);
  const cjk = "<svg><text>" + "가".repeat(SVG_MAX - 30) + "</text></svg>"; // within SVG_MAX characters, 9 encoded characters each
  assert.equal(svgOfData("data:image/svg+xml," + encodeURIComponent(cjk)), cjk);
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

test("내보내기: 참조식 이미지도 정의를 따라가 인라인 이미지처럼 넣는다", async () => {
  const asked: string[] = [];
  const [a] = await withImages([line("앞 ![가][M] 뒤 ![나]\n\n[m]: out/a.png\n[나]: <b c.png>")], async (p) => { asked.push(p); return blob(3); });
  assert.deepEqual(asked, ["out/a.png", "b c.png"]);
  assert.equal(a!.text, "앞 ![가](data:image/png;base64,AAAA) 뒤 ![나](data:image/png;base64,AAAA)\n\n[m]: out/a.png\n[나]: <b c.png>");
});

test("내보내기: 남은 한도보다 큰 이미지는 내보내기가 끝날 때까지 붙잡지 않는다", async (t) => {
  // This test depends on the engine's garbage collection and may need revisiting on a Node/V8 upgrade.
  // A fresh context's gc (the flag is read when a context is made); refs are cleared in a later task so the loop's own temporaries are gone.
  v8.setFlagsFromString("--expose-gc");
  const gc = runInNewContext("typeof gc === 'function' ? gc : undefined") as (() => void) | undefined;
  if (!gc) return t.skip("gc를 얻을 수 없어 건너뜀: v8.setFlagsFromString(\"--expose-gc\")가 이 Node에서 듣지 않는다");
  let ref: WeakRef<Blob> | undefined, alive: boolean | undefined;
  const load = async (p: string) => {
    if (p === "big.png") { const b = blob(100); ref = new WeakRef(b); return b; }
    if (p === "c.png") { // by now the loop's own variable holds b.png's Blob, so only the export's cache could keep big.png's
      await new Promise((r) => setTimeout(r, 0));
      gc();
      alive = ref!.deref() !== undefined;
    }
    return blob(3);
  };
  const [a] = await withImages([line("![a](big.png) ![b](b.png) ![c](c.png)")], load, 10);
  assert.equal(a!.text, "이미지: big.png ![b](data:image/png;base64,AAAA) ![c](data:image/png;base64,AAAA)");
  assert.equal(alive, false);
});

test("내보내기 단추: 하나가 도는 동안 다시 눌러도 새로 시작하지 않고, 실패하면 오류를 넘긴다", async () => {
  const busy: boolean[] = [];
  const once = oneAtATime((b) => busy.push(b));
  let runs = 0, finish!: () => void;
  const first = once(() => { runs++; return new Promise<void>((r) => { finish = r; }); });
  await once(async () => { runs++; });
  assert.equal(runs, 1);
  finish();
  await first;
  await once(async () => { runs++; });
  assert.equal(runs, 2);
  await assert.rejects(once(async () => { throw new Error("disk full"); }), /disk full/);
  await once(async () => { runs++; }); // a failure does not leave the button stuck
  assert.equal(runs, 3);
  assert.deepEqual(busy, [true, false, true, false, true, false, true, false]);
});
