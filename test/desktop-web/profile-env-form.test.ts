import assert from "node:assert/strict";
import { test } from "node:test";
import { api, errText } from "../../desktop/web/src/api.ts";
import { canAddSecret, envErrOf, envErrText, formError, formOf, listFailure, nameError, secretError, toEnvBody } from "../../desktop/web/src/admin/profile-env-form.ts";

test("이름 규칙: 대문자·숫자·_ 만, 예약 이름 거절", () => {
  assert.equal(nameError("MY_VAR1"), null);
  for (const n of ["", "1A", "lower", "A-B", "A".repeat(65), "PATH", "path", "PI_X", "docker_host", "BASH_ENV"]) assert.notEqual(nameError(n), null, n);
});

test("formOf와 toEnvBody: 저장된 값을 되살리고 이름·빈 경로를 다듬는다", () => {
  assert.deepEqual(formOf({ env: { A: "1", B: 2 }, pathDirs: ["/x", 3] }), { rows: [{ name: "A", value: "1" }], dirs: ["/x"] });
  assert.deepEqual(formOf(null), { rows: [], dirs: [] });
  assert.deepEqual(toEnvBody({ rows: [{ name: " A ", value: " v " }], dirs: [" /b ", "", "/a"] }), { env: { A: " v " }, pathDirs: ["/b", "/a"] });
});

test("formError: 한도, 중복, 비밀과 겹침", () => {
  const ok = { rows: [{ name: "A", value: "v" }], dirs: ["/a"] };
  assert.equal(formError(ok, ["S"]), null);
  assert.match(formError({ rows: [{ name: "a", value: "" }], dirs: [] }, [])!, /대문자/);
  assert.match(formError({ rows: [{ name: "A", value: "x".repeat(4097) }], dirs: [] }, [])!, /4096/);
  assert.match(formError({ rows: [{ name: "A", value: "a\nb" }], dirs: [] }, [])!, /줄바꿈/);
  assert.match(formError({ rows: [{ name: "A", value: "" }, { name: "A", value: "" }], dirs: [] }, [])!, /두 번/);
  assert.match(formError(ok, ["A"])!, /비밀 환경 변수/);
  assert.match(formError({ rows: Array.from({ length: 21 }, (_, i) => ({ name: `V${i}`, value: "" })), dirs: [] }, [])!, /20개/);
  assert.match(formError({ rows: [], dirs: Array.from({ length: 11 }, (_, i) => `/d${i}`) }, [])!, /10개/);
  assert.match(formError({ rows: [], dirs: ["/a", "/a"] }, [])!, /두 번/);
  assert.match(formError({ rows: [], dirs: ["/" + "a".repeat(1024)] }, [])!, /1024/);
});

test("secretError: 값 필수, 환경 변수와 겹침, 새 이름 중복", () => {
  assert.equal(secretError("GH_TOKEN", "t0k", [], [], true), null);
  assert.match(secretError("GH_TOKEN", "", [], [], true)!, /값을 입력/);
  assert.match(secretError("GH_TOKEN", "x", ["GH_TOKEN"], [], true)!, /환경 변수/);
  assert.match(secretError("GH_TOKEN", "x", [], ["GH_TOKEN"], true)!, /바꾸기/);
  assert.equal(secretError("GH_TOKEN", "x", [], ["GH_TOKEN"], false), null);
  assert.match(secretError("bad", "x", [], [], true)!, /대문자/);
});

test("envErrText: 관문의 영어 답을 한국어로, 모르는 답은 그대로", () => {
  assert.match(envErrText('profile "p": env name "PATH" is reserved: the server sets it or it can run code in every session'), /"PATH".*쓸 수 없습니다/);
  assert.match(envErrText('profile "p": env name "a" must be 1-64 characters of A-Z, 0-9 and _, not starting with a digit'), /대문자/);
  assert.match(envErrText("profile \"p\": pathDirs items must be absolute paths of at most 1024 characters"), /절대 경로/);
  assert.match(envErrText('profile "p": pathDirs must not repeat a folder'), /같은 폴더/);
  assert.match(envErrText("GH_TOKEN is already a secret environment variable of this profile"), /GH_TOKEN.*비밀 환경 변수/);
  assert.match(envErrText("GH_TOKEN is already a plain environment variable of this profile"), /GH_TOKEN.*환경 변수에서 먼저/);
  assert.match(envErrText("a profile has at most 20 secret environment variables"), /20개/);
  assert.match(envErrText("profile secrets file cannot be read"), /읽을 수 없습니다/);
  assert.equal(envErrText("something else"), "something else");
});

test("envErrOf: what the screen shows for a failed call, through api() and errText as the component calls it", async () => {
  const real = globalThis.fetch;
  const fail = async (status: number, error: string) => {
    globalThis.fetch = async () => Response.json({ error }, { status });
    try { await api("/v1/admin/profiles/p/secrets"); } catch (e) { return envErrOf(e, errText); } finally { globalThis.fetch = real; }
    throw new Error("no failure");
  };
  assert.match(await fail(503, "profile secrets file cannot be read"), /저장 파일을 읽을 수 없습니다/); // a 503 errText alone would make "try later"
  assert.equal(await fail(503, "agent server unavailable"), "잠시 후 다시 시도하세요 (503)");
  assert.match(await fail(422, "the secret environment variables of this profile are not valid in the secrets file; clear them and enter them again"), /모두 지운 뒤/);
  assert.match(await fail(422, "the secret environment variables of this profile would not fit in the 6144-character hand-off"), /너무 길어/);
  assert.equal(await fail(403, "admin only"), "권한이 없습니다 (403)");
  assert.equal(await fail(400, "something else"), "something else");
});

test("비밀 환경 변수 추가: 목록을 읽지 못한 동안은 누를 수 없다(이미 있는 값을 모르고 덮어쓰지 않게), 이름·값이 있고 한도 안일 때만", () => {
  assert.equal(canAddSecret("GH_TOKEN", "v", [], true), true);
  assert.equal(canAddSecret("GH_TOKEN", "v", [], false), false);
  assert.equal(canAddSecret(" ", "v", [], true), false);
  assert.equal(canAddSecret("GH_TOKEN", "", [], true), false);
  assert.equal(canAddSecret("GH_TOKEN", "v", Array.from({ length: 20 }, (_, i) => `S${i}`), true), false);
});

test("listFailure: 목록 실패의 문구와, 422(이 프로파일의 항목이 어긋남)일 때만 모두 지우기", () => {
  const err = (status: number, message: string) => Object.assign(new Error(message), { status });
  assert.deepEqual(listFailure(err(422, "the secret environment variables of this profile are not valid in the secrets file; clear them and enter them again"), errText).clear, true);
  const corrupt = listFailure(err(503, "profile secrets file cannot be read"), errText);
  assert.deepEqual([corrupt.clear, /운영자/.test(corrupt.text)], [false, true]);
  assert.equal(listFailure(new Error("network"), errText).clear, false);
});
