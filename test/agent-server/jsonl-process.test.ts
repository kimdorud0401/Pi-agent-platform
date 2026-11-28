import assert from "node:assert/strict";
import { test } from "node:test";
import { JsonlProcess } from "../../src/agent-server/jsonl-process.ts";

// Child scripts run under `node -e`. READER calls on(msg) per stdin line and exits when stdin ends.
const READER =
  "let b='';process.stdin.setEncoding('utf8');" +
  "process.stdin.on('data',d=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const l=b.slice(0,i);b=b.slice(i+1);on(JSON.parse(l))}});" +
  "process.stdin.on('end',()=>process.exit(0));";
const OUT = "const out=o=>process.stdout.write(JSON.stringify(o)+'\\n');";

const spawnNode = (script: string, env: Record<string, string> = {}) =>
  new JsonlProcess(process.execPath, ["-e", script], { cwd: process.cwd(), env });

const exited = (p: JsonlProcess) =>
  new Promise<{ code: number | null; tail: string }>((r) => p.onExit((code, tail) => r({ code, tail })));

const collect = (p: JsonlProcess) => {
  const got: any[] = [];
  p.onEvent((m) => got.push(m));
  return got;
};

test("요청과 응답을 id로 맞춤", async () => {
  // Child holds the first request and answers both in reverse order once the second arrives.
  const p = spawnNode(OUT + "const q=[];function on(m){q.push(m);if(q.length===2)q.reverse().forEach(m=>out({id:m.id,n:m.n}))}" + READER);
  const [a, b] = await Promise.all([p.request({ type: "x", n: 1 }), p.request({ type: "x", n: 2 })]);
  assert.equal(a.n, 1);
  assert.equal(b.n, 2);
  assert.notEqual(a.id, b.id);
  await p.stop();
});

test("U+2028이 든 줄을 한 줄로 처리", async () => {
  const p = spawnNode("process.stdout.write('{\"type\":\"e\",\"t\":\"a\\u2028b\"}\\n')");
  const got = collect(p);
  await exited(p);
  assert.equal(got.length, 1);
  assert.equal(got[0].t, "a\u2028b");
});

test("여러 조각으로 나뉜 줄을 이어 붙임", async () => {
  // Split inside a 3-byte UTF-8 character (U+D55C) as well as inside the JSON text.
  const p = spawnNode(
    "const b=Buffer.from('{\"t\":\"\\uD55C\"}\\n{\"t\":2}\\n');" +
      "process.stdout.write(b.subarray(0,7));setTimeout(()=>process.stdout.write(b.subarray(7)),50)",
  );
  const got = collect(p);
  await exited(p);
  assert.deepEqual(got, [{ t: "\uD55C" }, { t: 2 }]);
});

// JSON.parse already ignores a trailing CR, so this checks that CRLF replies are read, not that the CR is cut.
test("CRLF로 끝난 응답 줄도 응답으로 읽음", async () => {
  const p = spawnNode("function on(m){process.stdout.write(JSON.stringify({id:m.id,ok:true})+'\\r\\n')}" + READER);
  const got = collect(p);
  const r = await p.request({ type: "x" });
  assert.equal(r.ok, true);
  assert.equal(got.length, 0);
  await p.stop();
});

test("JSON이 아닌 줄은 무시", async () => {
  const p = spawnNode("process.stdout.write('hello\\n\\n{broken\\n42\\nnull\\n{\"a\":1}\\n')");
  const got = collect(p);
  await exited(p);
  assert.deepEqual(got, [{ a: 1 }]);
});

test("응답 없으면 시간 초과로 거부", async () => {
  const p = spawnNode("function on(){}" + READER);
  await assert.rejects(p.request({ type: "x" }, 100), /timed out/);
  await p.stop();
});

test("시간 초과 뒤 늦은 응답은 무시되고 계속 동작", async () => {
  // First answer is delayed past the timeout; later ones are immediate.
  const p = spawnNode(OUT + "let k=0;function on(m){if(k++===0)setTimeout(()=>out({id:m.id,late:true}),300);else out({id:m.id,late:false})}" + READER);
  const got = collect(p);
  await assert.rejects(p.request({ type: "x" }, 100), /timed out/);
  await new Promise((r) => setTimeout(r, 400));
  // The late response matches no pending request, so it arrives as an event and resolves nothing.
  assert.equal(got.length, 1);
  assert.equal(got[0].late, true);
  const r = await p.request({ type: "x" });
  assert.equal(r.late, false);
  await p.stop();
});

test("프로세스가 죽으면 대기 중 요청이 모두 거부되고 onExit 호출", async () => {
  const p = spawnNode("function on(){process.stderr.write('boom');setTimeout(()=>process.exit(3),20)}" + READER);
  const exit = exited(p);
  const r1 = p.request({ type: "x" });
  const r2 = p.request({ type: "y" });
  await assert.rejects(r1, /exited/);
  await assert.rejects(r2, /exited/);
  const { code, tail } = await exit;
  assert.equal(code, 3);
  assert.match(tail, /boom$/);
  // Registered after exit: still fires, exactly once.
  let late = 0;
  p.onExit(() => late++);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(late, 1);
});

test("종료 뒤 request는 거부", async () => {
  const p = spawnNode("");
  await exited(p);
  await assert.rejects(p.request({ type: "x" }), /exited/);
});

test("stderr는 마지막 4096자만 보관", async () => {
  const p = spawnNode("process.stderr.write('x'.repeat(10000)+'END')");
  const { tail } = await exited(p);
  assert.equal(tail.length, 4096);
  assert.ok(tail.endsWith("END"));
});

test("실행 파일이 없으면 onExit로 알림", async () => {
  const p = new JsonlProcess("no-such-command-jsonl-test", [], { cwd: process.cwd(), env: {} });
  const pending = p.request({ type: "x" });
  const { code } = await exited(p);
  assert.equal(code, null);
  await assert.rejects(pending, /exited/);
  await assert.rejects(p.request({ type: "x" }), /exited/);
  await p.stop();
});

test("던지는 구독자가 있어도 다른 구독자에게 전달", async () => {
  const p = spawnNode("process.stdout.write('{\"n\":1}\\n');setTimeout(()=>process.stdout.write('{\"n\":2}\\n'),30)");
  p.onEvent(() => {
    throw new Error("listener failure");
  });
  const got = collect(p);
  await exited(p);
  assert.deepEqual(got, [{ n: 1 }, { n: 2 }]);
});

test("구독 해제하면 더 받지 않음", async () => {
  const p = spawnNode("process.stdout.write('{\"n\":1}\\n');setTimeout(()=>process.stdout.write('{\"n\":2}\\n'),100)");
  const got: any[] = [];
  const off = p.onEvent((m) => {
    got.push(m);
    off();
  });
  await exited(p);
  assert.deepEqual(got, [{ n: 1 }]);
});

test("env는 그대로 자식 환경이 됨", async () => {
  process.env.JSONL_TEST_LEAK = "1";
  const p = spawnNode("process.stdout.write(JSON.stringify({x:process.env.X,leak:process.env.JSONL_TEST_LEAK??null})+'\\n')", { X: "1" });
  const got = collect(p);
  await exited(p);
  delete process.env.JSONL_TEST_LEAK;
  assert.deepEqual(got, [{ x: "1", leak: null }]);
});

test("stop은 표준입력을 닫아 정상 종료시킴", async () => {
  const p = spawnNode("function on(){}" + READER);
  const exit = exited(p);
  assert.ok(p.pid > 0);
  await p.stop();
  assert.equal((await exit).code, 0);
  await p.stop(); // second call after exit resolves
});

test("손자 프로세스가 stdout을 쥐고 있어도 종료를 알림", { timeout: 4000 }, async () => {
  // Grandchild inherits the child's stdout and outlives it, so 'close' never arrives on its own.
  // detached: on Windows a non-detached grandchild is killed with the child (libuv job object).
  const p = spawnNode(
    "const c=require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},5000)'],{stdio:'inherit',detached:true});" +
      "process.stdout.write(JSON.stringify({gpid:c.pid})+'\\n');function on(){}" + READER,
  );
  const gpid = await new Promise<number>((r) => p.onEvent((m) => r(m.gpid)));
  try {
    const exit = exited(p);
    const t0 = Date.now();
    await p.stop();
    assert.equal((await exit).code, 0);
    assert.ok(Date.now() - t0 < 3000);
    await assert.rejects(p.request({ type: "x" }), /exited/);
  } finally {
    try {
      process.kill(gpid);
    } catch {}
  }
});

test("stop은 유예 시간 뒤 강제 종료", async () => {
  const p = spawnNode("setInterval(()=>{},1000)");
  const exit = exited(p);
  const t0 = Date.now();
  await Promise.all([p.stop(200), p.stop(200)]);
  assert.ok(Date.now() - t0 < 3000);
  assert.equal((await exit).code, null);
});

test("stdout/stderr 파이프 오류가 서버를 죽이지 않음", async () => {
  const p = spawnNode("setInterval(()=>{},1000);" + OUT + "function on(m){out({id:m.id,ok:true})}" + READER);
  const child = (p as any).child;
  assert.doesNotThrow(() => { child.stdout.emit("error", new Error("EIO")); child.stderr.emit("error", new Error("EIO")); });
  assert.equal((await p.request({ type: "x" })).ok, true);
  await p.stop();
});

test("stderr 끝부분을 읽을 수 있음", async () => {
  const p = spawnNode("process.stderr.write('x'.repeat(5000)+'TAIL');process.exit(1)");
  await exited(p);
  assert.ok(p.stderr.endsWith("TAIL"));
});

test("강제 종료 뒤에만 afterKill을 부르고 stop은 그 뒤에 끝남", async () => {
  const log: string[] = [];
  const mk = (script: string, hook: () => Promise<void>) =>
    new JsonlProcess(process.execPath, ["-e", script], { cwd: process.cwd(), env: {}, afterKill: hook });
  const p = mk("setInterval(()=>{},1000)", async () => {
    await new Promise((r) => setTimeout(r, 100));
    log.push("hook");
  });
  await Promise.all([p.stop(200), p.stop(200)]);
  assert.deepEqual(log, ["hook"]);
  const q = mk("function on(){}" + READER, async () => {
    log.push("bad");
  });
  await q.stop();
  assert.deepEqual(log, ["hook"]);
});

test("afterKill은 클라이언트 종료를 기다리지 않고, 끝나지 않는 클라이언트는 한도 뒤 포기", async () => {
  let hookAt = 0;
  const p = new JsonlProcess(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
    cwd: process.cwd(), env: {}, afterKill: async () => { hookAt = Date.now(); },
  });
  const child = (p as any).child;
  child.kill = () => true; // the SIGKILL never arrives (e.g. EPERM on a sudo client)
  try {
    const exit = exited(p);
    const t0 = Date.now();
    await p.stop(0);
    assert.ok(hookAt > 0 && hookAt - t0 < 500, "removal started with the kill");
    assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
    assert.equal((await exit).code, null);
    await assert.rejects(p.request({ type: "x" }), /exited/);
  } finally {
    process.kill(p.pid);
  }
});

test("write는 응답을 기다리지 않고 한 줄을 자식 stdin에 씀, 끝난 프로세스에는 조용함", async () => {
  const p = spawnNode(OUT + "function on(m){out({type:'echo',m})}" + READER);
  const got = collect(p);
  p.write({ type: "x", n: 1 });
  while (!got.length) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(got[0], { type: "echo", m: { type: "x", n: 1 } });
  await p.stop();
  assert.doesNotThrow(() => p.write({ type: "late" }));
});

test("줄 길이 상한을 넘긴 자식은 종료되고 대기 요청은 거부", { timeout: 5000 }, async () => {
  // Never sends a newline: without the cap the buffer would grow for as long as the child lives.
  let hooks = 0;
  const p = new JsonlProcess(process.execPath, ["-e", "setInterval(()=>process.stdout.write('x'.repeat(4096)),5)"], { cwd: process.cwd(), env: {}, maxLineChars: 20_000, afterKill: async () => { hooks++; } });
  const pending = p.request({ type: "x" });
  const { tail } = await exited(p);
  assert.match(tail, /stdout line over 20000 chars/);
  await assert.rejects(pending, /exited/);
  await p.stop();
  assert.equal(hooks, 1); // a container client's container is removed, as on a forced stop
});

test("상한 안의 긴 줄은 그대로 전달", async () => {
  const p = new JsonlProcess(process.execPath, ["-e", "process.stdout.write(JSON.stringify({t:'y'.repeat(15000)})+'\\n')"], { cwd: process.cwd(), env: {}, maxLineChars: 20_000 });
  const got = collect(p);
  await exited(p);
  assert.equal(got[0].t.length, 15000);
});
