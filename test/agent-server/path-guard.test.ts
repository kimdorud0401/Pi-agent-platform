import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import guard, { isAllowed, isReinterpreted, shellPathProblem } from "../../src/agent-server/path-guard.ts";

const BLOCK = { block: true, reason: "path outside allowed roots" };

// Fresh root with a sibling "outside" folder; both live under the OS temp dir.
const makeFixture = () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "path-guard-"));
  const root = path.join(base, "root");
  const outside = path.join(base, "outside");
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  return { base, root, outside };
};

// Registers the extension on a fake pi object and returns the tool_call handler.
const loadHandler = () => {
  let handler: ((event: any, ctx: unknown) => Promise<any>) | undefined;
  guard({
    on: (name: string, fn: any) => {
      if (name === "tool_call") handler = fn;
    },
  });
  assert.ok(handler, "tool_call handler was not registered");
  return handler;
};

const withEnv = async (value: string | undefined, fn: () => Promise<void>) => {
  const before = process.env.AGENT_ALLOWED_ROOTS;
  if (value === undefined) delete process.env.AGENT_ALLOWED_ROOTS;
  else process.env.AGENT_ALLOWED_ROOTS = value;
  try {
    await fn();
  } finally {
    if (before === undefined) delete process.env.AGENT_ALLOWED_ROOTS;
    else process.env.AGENT_ALLOWED_ROOTS = before;
  }
};

const withCwd = async (dir: string, fn: () => Promise<void>) => {
  const before = process.cwd();
  process.chdir(dir);
  try {
    await fn();
  } finally {
    process.chdir(before);
  }
};

test("root 안은 허용", () => {
  const { root } = makeFixture();
  assert.equal(isAllowed(path.join(root, "a/b.log"), root, [root]), true);
});

test("상대 경로는 cwd 기준", () => {
  const { root } = makeFixture();
  assert.equal(isAllowed("a.log", root, [root]), true);
});

test("..로 빠져나가면 차단", () => {
  const { root } = makeFixture();
  assert.equal(isAllowed("../outside/x", root, [root]), false);
});

test("이름이 root로 시작하는 형제 폴더는 차단", () => {
  const { root } = makeFixture();
  assert.equal(isAllowed(root + "-evil/x", root, [root]), false);
});

test("root 밖을 가리키는 심볼릭 링크는 차단", (t) => {
  const { root, outside } = makeFixture();
  const link = path.join(root, "link");
  try {
    // Junctions need no privilege on Windows; dir links are used elsewhere.
    fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
  } catch {
    t.skip("symlink를 만들 수 없는 환경");
    return;
  }
  assert.equal(isAllowed(path.join(link, "x"), root, [root]), false);
  assert.equal(isAllowed(path.join(root, "inside.log"), root, [root]), true);
});

test("허용 루트 자체가 링크여도 그 안은 읽힌다 (다른 디스크로 옮긴 LOT_WIKI_ROOT)", (t) => {
  const { base, outside } = makeFixture();
  const link = path.join(base, "wiki-link");
  try {
    fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
  } catch {
    t.skip("symlink를 만들 수 없는 환경");
    return;
  }
  assert.equal(isAllowed(path.join(link, "L1", "wiki", "index.md"), link, [link]), true);
  assert.equal(isAllowed(path.join(outside, "L1", "wiki", "index.md"), link, [link]), true); // the real path of the same file
  assert.equal(isAllowed(path.join(base, "root", "x"), link, [link]), false);
});

test("root 뒤에 구분자가 붙어도 동작", () => {
  const { root } = makeFixture();
  assert.equal(isAllowed(path.join(root, "a.log"), root, [root + path.sep]), true);
  assert.equal(isAllowed(root + "-evil/x", root, [root + path.sep]), false);
});

test("tool_call: path 없는 도구는 통과", async () => {
  const { root } = makeFixture();
  await withEnv(root, async () => {
    const result = await loadHandler()({ toolName: "other", input: {} }, {});
    assert.equal(result, undefined);
  });
});

test("tool_call: 허용 안 read는 통과", async () => {
  const { root } = makeFixture();
  fs.writeFileSync(path.join(root, "a.log"), "x");
  await withEnv(root, async () => {
    const result = await loadHandler()({ toolName: "read", input: { path: path.join(root, "a.log") } }, {});
    assert.equal(result, undefined);
  });
});

test("tool_call: 허용 밖 read는 block", async () => {
  const { root, outside } = makeFixture();
  fs.writeFileSync(path.join(outside, "x.log"), "x"); // exists, so only the root check can block it
  await withEnv(root, async () => {
    const result = await loadHandler()({ toolName: "read", input: { path: path.join(outside, "x.log") } }, {});
    assert.deepEqual(result, BLOCK);
  });
});

test("mcp__ 도구의 path 인자는 검사하지 않음", async () => {
  const { root, outside } = makeFixture();
  await withEnv(root, async () => {
    assert.equal(await loadHandler()({ toolName: "mcp__docs__read_file", input: { path: path.join(outside, "x") } }, {}), undefined);
    assert.equal(await loadHandler()({ toolName: "mcp__docs__read_file", input: { path: 5 } }, {}), undefined);
  });
});

test("이름이 mcp__로 시작하지 않는 도구는 그대로 검사", async () => {
  const { root, outside } = makeFixture();
  await withEnv(root, async () => {
    for (const toolName of ["my_mcp__x", "MCP__docs__x", "read", "x_mcp__"]) assert.deepEqual(await loadHandler()({ toolName, input: { path: path.join(outside, "x") } }, {}), BLOCK, toolName);
  });
});

test("tool_call: grep의 glob에 ..이 있으면 block", async () => {
  const { root } = makeFixture();
  await withEnv(root, async () => {
    const handler = loadHandler();
    const result = await handler({ toolName: "grep", input: { pattern: "x", path: root, glob: "../*" } }, {});
    assert.deepEqual(result, BLOCK);
    const absolute = await handler({ toolName: "grep", input: { pattern: "x", path: root, glob: "/etc/*" } }, {});
    assert.deepEqual(absolute, BLOCK);
    const ok = await handler({ toolName: "grep", input: { pattern: "x", path: root, glob: "*.log" } }, {});
    assert.equal(ok, undefined);
  });
});

test("tool_call: find의 pattern에 ..이 있으면 block", async () => {
  const { root } = makeFixture();
  await withEnv(root, async () => {
    const result = await loadHandler()({ toolName: "find", input: { pattern: "../*", path: root } }, {});
    assert.deepEqual(result, BLOCK);
  });
});

test("tool_call: 환경변수가 없으면 read를 block", async () => {
  const { root } = makeFixture();
  fs.writeFileSync(path.join(root, "a.log"), "x"); // exists, so the missing-file rule cannot be what blocks
  await withEnv(undefined, async () => {
    const result = await loadHandler()({ toolName: "read", input: { path: path.join(root, "a.log") } }, {});
    assert.deepEqual(result, BLOCK);
  });
});

test("tool_call: 환경변수가 비어 있으면 read를 block", async () => {
  const { root } = makeFixture();
  fs.writeFileSync(path.join(root, "a.log"), "x"); // exists, so the missing-file rule cannot be what blocks
  await withEnv("", async () => {
    const result = await loadHandler()({ toolName: "read", input: { path: path.join(root, "a.log") } }, {});
    assert.deepEqual(result, BLOCK);
  });
});

test("tool_call: ls에 path가 없으면 process.cwd()로 검사", async () => {
  const { root, outside } = makeFixture();
  await withEnv(root, async () => {
    const handler = loadHandler();
    await withCwd(outside, async () => {
      assert.deepEqual(await handler({ toolName: "ls", input: {} }, {}), BLOCK);
    });
    await withCwd(root, async () => {
      assert.equal(await handler({ toolName: "ls", input: {} }, {}), undefined);
    });
  });
});

test("isReinterpreted: Pi가 다시 해석하는 문자열은 true", () => {
  for (const p of ["~", "~/.ssh/id_rsa", "~\\x","@/etc/passwd", "@a.txt", "file:///etc/passwd", "FILE:///x", "a\u00A0b.log", "a\u202Fb"]) {
    assert.equal(isReinterpreted(p, "linux"), true, p);
  }
  for (const p of ["a.log", "sub/a~b.log", "a@b.log", "/abs/x"]) {
    assert.equal(isReinterpreted(p, "linux"), false, p);
  }
});

test("isReinterpreted: win32에서만 MSYS/WSL 드라이브 경로를 막음", () => {
  for (const p of ["/c/Users/x", "/C", "\\c\\x","/cygdrive/c/x", "/mnt/c/x"]) {
    assert.equal(isReinterpreted(p, "win32"), true, p);
  }
  for (const p of ["/c/Users/x", "/mnt/data/x"]) {
    assert.equal(isReinterpreted(p, "linux"), false, p);
  }
});

test("tool_call: ~ 와 @ 로 시작하는 path는 block", async () => {
  const { root } = makeFixture();
  // Read literally these files exist inside root; Pi reads ~ as the home folder and drops the @, so only the prefix check can block.
  fs.mkdirSync(path.join(root, "~", ".ssh"), { recursive: true });
  fs.writeFileSync(path.join(root, "~", ".ssh", "id_rsa"), "x");
  fs.writeFileSync(path.join(root, "@a.txt"), "x");
  await withEnv(root, async () => {
    const handler = loadHandler();
    await withCwd(root, async () => {
      assert.deepEqual(await handler({ toolName: "read", input: { path: "~/.ssh/id_rsa" } }, {}), BLOCK);
      assert.deepEqual(await handler({ toolName: "read", input: { path: "@a.txt" } }, {}), BLOCK);
      assert.deepEqual(await handler({ toolName: "ls", input: { path: "~" } }, {}), BLOCK);
    });
  });
});

test("tool_call: 문자열이 아닌 glob/pattern과 배열 path는 block", async () => {
  const { root } = makeFixture();
  await withEnv(root, async () => {
    const handler = loadHandler();
    assert.deepEqual(await handler({ toolName: "grep", input: { pattern: "x", path: root, glob: ["../*"] } }, {}), BLOCK);
    assert.deepEqual(await handler({ toolName: "find", input: { path: root, pattern: { a: 1 } } }, {}), BLOCK);
    assert.deepEqual(await handler({ toolName: "read", input: { path: [root] } }, {}), BLOCK);
    assert.equal(await handler({ toolName: "grep", input: { pattern: "x", path: root } }, {}), undefined);
  });
});

test("tool_call: read는 없는 파일이면 block, ls/grep/find는 통과", async () => {
  const { root } = makeFixture();
  fs.writeFileSync(path.join(root, "a.txt"), "x");
  await withEnv(root, async () => {
    const handler = loadHandler();
    const missing = path.join(root, "missing.txt");
    assert.deepEqual(await handler({ toolName: "read", input: { path: missing } }, {}), BLOCK);
    assert.equal(await handler({ toolName: "read", input: { path: path.join(root, "a.txt") } }, {}), undefined);
    assert.equal(await handler({ toolName: "ls", input: { path: missing } }, {}), undefined);
    assert.equal(await handler({ toolName: "grep", input: { pattern: "x", path: missing } }, {}), undefined);
    assert.equal(await handler({ toolName: "find", input: { pattern: "*.log", path: missing } }, {}), undefined);
  });
});

test("tool_call: ctx.cwd로 상대 경로와 기본 경로를 해석", async () => {
  const { root, outside } = makeFixture();
  fs.writeFileSync(path.join(root, "a.txt"), "x");
  fs.writeFileSync(path.join(outside, "a.txt"), "x");
  await withEnv(root, async () => {
    const handler = loadHandler();
    const read = { toolName: "read", input: { path: "a.txt" } };
    await withCwd(outside, async () => {
      assert.equal(await handler(read, { cwd: root }), undefined);
    });
    await withCwd(root, async () => {
      assert.deepEqual(await handler(read, { cwd: outside }), BLOCK);
      assert.deepEqual(await handler({ toolName: "ls", input: {} }, { cwd: outside }), BLOCK);
      assert.equal(await handler({ toolName: "ls", input: {} }, { cwd: "" }), undefined);
    });
  });
});

test("AGENT_WRITE_ROOTS: write/edit는 쓰기 폴더 안만, 읽기 도구는 읽기 폴더 기준", async () => {
  const { root, outside } = makeFixture();
  const wiki = path.join(root, "wiki"), logs = path.join(root, "logs");
  fs.mkdirSync(wiki);
  fs.mkdirSync(logs);
  fs.writeFileSync(path.join(logs, "a.log"), "x");
  process.env.AGENT_WRITE_ROOTS = wiki;
  try {
    await withEnv([wiki, logs].join(path.delimiter), async () => {
      const h = loadHandler();
      const c = { cwd: wiki };
      assert.equal(await h({ toolName: "write", input: { path: "index.md", content: "x" } }, c), undefined);
      assert.equal(await h({ toolName: "edit", input: { path: path.join(wiki, "issues", "a.md") } }, c), undefined);
      assert.deepEqual(await h({ toolName: "write", input: { path: path.join(logs, "a.log"), content: "x" } }, c), BLOCK); // 로그에 쓰기
      assert.deepEqual(await h({ toolName: "write", input: { path: "../x.md", content: "x" } }, c), BLOCK); // 위키 밖
      assert.deepEqual(await h({ toolName: "edit", input: { path: path.join(outside, "x.md") } }, c), BLOCK);
      assert.deepEqual(await h({ toolName: "write", input: { file_path: path.join(wiki, "x.md") } }, c), BLOCK); // 문자열 path가 없는 쓰기
      assert.deepEqual(await h({ toolName: "write", input: { path: "~/x.md" } }, c), BLOCK);
      assert.deepEqual(await h({ toolName: "bash", input: { command: "echo" } }, c), BLOCK);
      assert.deepEqual(await h({ toolName: "mcp__docs__write", input: {} }, c), BLOCK); // 쓰기 모드에서는 MCP도 막음
      assert.equal(await h({ toolName: "read", input: { path: path.join(logs, "a.log") } }, c), undefined); // 로그 읽기는 허용
      assert.deepEqual(await h({ toolName: "write", input: { path: "x.txt" } }, c), BLOCK); // .md만
      assert.deepEqual(await h({ toolName: "write", input: { path: ".pi/APPEND_SYSTEM.md" } }, c), BLOCK); // .으로 시작하는 마디
      assert.deepEqual(await h({ toolName: "edit", input: { path: "issues/.hidden.md" } }, c), BLOCK);
      assert.deepEqual(await h({ toolName: "write", input: { path: "." } }, c), BLOCK);
    });
    process.env.AGENT_WRITE_ROOTS = path.delimiter; // 빈 목록(piEnv가 writeRoots: []를 이렇게 넘긴다): 모든 쓰기 거부
    await withEnv([wiki, logs].join(path.delimiter), async () => {
      assert.deepEqual(await loadHandler()({ toolName: "write", input: { path: "index.md" } }, { cwd: wiki }), BLOCK);
    });
  } finally {
    delete process.env.AGENT_WRITE_ROOTS;
  }
});

test("AGENT_FILE_WRITE_ROOTS: 채팅 세션의 write/edit는 자기 세션 폴더만, lot 폴더는 읽기만", async () => {
  const { root } = makeFixture();
  const lot = path.join(root, "lot"), sess = path.join(root, "sess");
  fs.mkdirSync(lot);
  fs.mkdirSync(sess);
  fs.writeFileSync(path.join(lot, "a.md"), "x");
  process.env.AGENT_FILE_WRITE_ROOTS = sess;
  try {
    await withEnv([lot, sess].join(path.delimiter), async () => {
      const h = loadHandler();
      const c = { cwd: lot };
      const w = await h({ toolName: "write", input: { path: "a.md", content: "x" } }, c);
      assert.equal(w?.block, true); // lot 폴더(작업 폴더)에 쓰기
      assert.match(w.reason, new RegExp(sess.replace(/[\\.]/g, "\\$&"))); // 쓸 곳을 알려 줌
      assert.equal((await h({ toolName: "edit", input: { path: path.join(lot, "a.md") } }, c))?.block, true);
      assert.equal(await h({ toolName: "write", input: { path: path.join(sess, "out.txt") } }, c), undefined); // 아무 파일이나
      assert.equal(await h({ toolName: "read", input: { path: "a.md" } }, c), undefined);
      assert.equal(await h({ toolName: "bash", input: { command: "echo" } }, c), undefined); // 경로 없는 도구는 그대로
      assert.equal(await h({ toolName: "mcp__docs__write", input: { path: "a.md" } }, c), undefined);
    });
  } finally {
    delete process.env.AGENT_FILE_WRITE_ROOTS;
  }
});

test("AGENT_WRITE_ROOTS가 없으면 지금과 같음", async () => {
  const { root } = makeFixture();
  assert.equal(process.env.AGENT_WRITE_ROOTS, undefined);
  await withEnv(root, async () => {
    assert.equal(await loadHandler()({ toolName: "other", input: {} }, {}), undefined);
    assert.equal(await loadHandler()({ toolName: "write", input: { path: path.join(root, "a.md") } }, {}), undefined);
  });
});

const winOnly = process.platform === "win32", posixOnly = !winOnly;
const made: string[] = [];
const mk = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "shell-check-")); made.push(d); return d; };
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

test("shellPathProblem: 명령 문자열 검사 표", () => {
  const W = path.join(mk(), "work"), X = mk(), O = mk();
  fs.mkdirSync(W);
  const roots = [W, X];
  const pass: [string, boolean][] = [
    ["ls -la", true], ["cat notes.txt | grep x > out.txt", true], ["cat ./sub/a.txt", true], [`cat ${X}/a.txt`, true],
    [`cp a.txt "${X}/b.txt"`, true], [`tool --out=${X}/r.json`, true], ["cmd 2>/dev/null", posixOnly], ["/usr/bin/env node x.js", posixOnly],
    ["curl https://example.com/a/b", true],
  ];
  for (const [cmd, run] of pass) if (run) assert.equal(shellPathProblem(cmd, W, roots), null, cmd);
  const up = `../../${path.relative(path.dirname(path.dirname(W)), O)}/x`;
  const deny: [string, string, boolean][] = [
    [`cat ${O}/secret`, `${O}/secret`, true], [`cat ${up}`, up, true], ["cd .. && ls", "..", true],
    ["cat ~/.ssh/id_rsa", "~/.ssh/id_rsa", true], [`echo x > "${O}/f"`, `${O}/f`, true],
    ["type C:\\Windows\\win.ini", "C:\\Windows\\win.ini", winOnly], ["cat /c/Windows/win.ini", "/c/Windows/win.ini", winOnly],
    ["dir \\\\host\\share", "\\\\host\\share", winOnly],
  ];
  for (const [cmd, frag, run] of deny) if (run) assert.equal(shellPathProblem(cmd, W, roots), frag, cmd);
  // exemptions are non-win32 only; win32 rules on a POSIX host resolve "\usr\bin\env" as a file name under cwd, so this holds on Windows only
  if (winOnly) assert.notEqual(shellPathProblem("/usr/bin/env x", W, roots, "win32"), null);
});

test("shellPathProblem: POSIX 규칙은 어느 호스트에서나 platform=linux로 시험", () => {
  const roots = ["/work"], L = "linux";
  for (const cmd of ["cmd 2>/dev/null", "/usr/bin/env node x.js", "cat /dev/stdout /bin/ls /lib64/x"]) assert.equal(shellPathProblem(cmd, "/work", roots, L), null, cmd);
  const deny: [string, string][] = [
    ["cat /etc/passwd", "/etc/passwd"], ["ls /tmp", "/tmp"], ["cat /usr/../etc/passwd", "/usr/../etc/passwd"],
    ["cat /dev/null/../../etc/x", "/dev/null/../../etc/x"],
    ["cat \\/etc/passwd", "/etc/passwd"], ["cat \\.\\./\\.\\./etc/passwd", "../../etc/passwd"], // backslash escapes
    ["cat .\"\"./x", "../x"], ["cat .''./.''./x", "../../x"], // quote joins
    ["cat {/etc/passwd,x}", "/etc/passwd"], ["cat a,/etc/passwd", "/etc/passwd"], ["cat {..,}/x", ".."], // brace lists
  ];
  for (const [cmd, frag] of deny) assert.equal(shellPathProblem(cmd, "/work", roots, L), frag, cmd);
  const W2 = "/home/u/work";
  for (const [cmd, frag] of [["cat x,/../../usr/bin/x", "x,/../../usr/bin/x"], ["cat x{/../../usr/bin/x", "x{/../../usr/bin/x"], ["cat /../../usr/bin/x", "/../../usr/bin/x"]])
    assert.equal(shellPathProblem(cmd, W2, [W2], L), frag, cmd);
  for (const cmd of ["/usr/bin/env node x.js", "cmd 2>/dev/null"]) assert.equal(shellPathProblem(cmd, W2, [W2], L), null, cmd);
  // Single-quoted backslash is literal: stripping it must not make the path climb higher than the shell does.
  assert.equal(shellPathProblem("cat '.\\./../../usr/bin/x'", "/home/u/work", ["/home/u/work"], L), ".\\./../../usr/bin/x");
  // Only dot segments that can expand to .. are blocked (dash, bash < 5.2); other globs pass.
  const segs: [string, boolean][] = [[".*", false], [".?", false], [".[.]", false], [".[!a]", false], [".[^a]", false], ["..*", false], [".*?", false],
    [".[[:punct:]]", false], [".[--0]", false], [".**", false], ["..?", false],
    [".env*", true], [".*foo", true], [".items[]", true], [".[0]", true], [".a?", true], [".git", true], ["*.ts", true], ["...", true]];
  for (const [seg, ok] of segs) for (const cmd of [`cat ${seg}`, `cat a/${seg}/b`])
    assert.equal(shellPathProblem(cmd, W2, [W2], L) === null, ok, cmd);
  for (const cmd of ["jq '.[0]' f", "jq '.items[]' f", "jq '.a?' f", "cat .env*", "sed 's/.*foo/bar/' f"]) assert.equal(shellPathProblem(cmd, W2, [W2], L), null, cmd);
  for (const [cmd, frag] of [["cat /usr/bin/.?/.?/etc/passwd", "/usr/bin/.?/.?/etc/passwd"], ["cat /usr/bin/.[.]/.[.]/etc/passwd", "/usr/bin/.[.]/.[.]/etc/passwd"],
    ["cat .?/.?/.?/etc/passwd", ".?/.?/.?/etc/passwd"], ["ls .*", ".*"]])
    assert.equal(shellPathProblem(cmd, W2, [W2], L), frag, cmd);
  for (const cmd of ["ls *.txt", "cat src/*.ts", "cat file?.log", "cat .gitignore", "ls ./sub"]) assert.equal(shellPathProblem(cmd, W2, [W2], L), null, cmd);
  assert.equal(shellPathProblem("cat .?/x", mk(), [mk()]), ".?/x");
});

test("shell 검사: 처리기", async () => {
  const W = mk(), O = mk();
  const c = { cwd: W };
  const before = process.env.AGENT_SHELL_CHECK;
  try {
    await withEnv(W, async () => {
      const h = loadHandler();
      delete process.env.AGENT_SHELL_CHECK;
      assert.equal(await h({ toolName: "bash", input: { command: `cat ${O}/s` } }, c), undefined);
      process.env.AGENT_SHELL_CHECK = "1";
      const r = await h({ toolName: "bash", input: { command: `cat ${O}/s` } }, c);
      assert.equal(r?.block, true);
      assert.match(r.reason, /^path outside allowed roots: /);
      assert.ok(r.reason.includes(`${O}/s`));
      assert.equal((await h({ toolName: "powershell", input: { command: `cat ${O}/s` } }, c))?.block, true);
      assert.equal((await h({ toolName: "bash", input: { cmd: "ls" } }, c))?.block, true);
      assert.equal(await h({ toolName: "bash", input: { command: "ls" } }, c), undefined);
      assert.equal(await h({ toolName: "mcp__x__y", input: { command: `cat ${O}/s` } }, c), undefined);
    });
  } finally {
    if (before === undefined) delete process.env.AGENT_SHELL_CHECK;
    else process.env.AGENT_SHELL_CHECK = before;
  }
});
