import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, writeFileSync } from "node:fs";
import { access, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acquireLease,
  createGeneration,
  readLease,
  releaseLease,
  renewLease,
  type Lease,
} from "../../src/shared/lease.ts";
import { readJson } from "../../src/shared/json-file.ts";

// One fresh folder per test; the lease base path is <folder>/lease.json.
async function setup(): Promise<{ f: string; dir: string; done: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "lease-test-"));
  return { f: join(dir, "lease.json"), dir, done: () => rm(dir, { recursive: true, force: true }) };
}
const exists = (p: string) => access(p).then(() => true, () => false);
const lease = (owner: string, expiresAt = 1e12): Lease => ({ owner, addr: `${owner}:1`, expiresAt });

test("빈 자리는 획득", async () => {
  const { f, done } = await setup();
  try {
    assert.equal(await acquireLease(f, "A", "a:1"), true);
    assert.equal(await exists(`${f}.1`), true);
  } finally {
    await done();
  }
});

test("남이 잡고 있으면 실패", async () => {
  const { f, done } = await setup();
  try {
    await acquireLease(f, "A", "a:1");
    assert.equal(await acquireLease(f, "B", "b:1"), false);
    assert.equal((await readLease(f))?.owner, "A");
  } finally {
    await done();
  }
});

test("자기 것은 다시 획득", async () => {
  const { f, done } = await setup();
  try {
    await acquireLease(f, "A", "a:1");
    assert.equal(await acquireLease(f, "A", "a:1"), true);
    assert.equal(await exists(`${f}.2`), false);
  } finally {
    await done();
  }
});

test("만료되면 인수하고 세대가 올라감", async () => {
  const { f, done } = await setup();
  try {
    await acquireLease(f, "A", "a:1", 30_000, () => 0);
    assert.equal(await acquireLease(f, "B", "b:1", 30_000, () => 30_001), true);
    assert.equal((await readLease(f, () => 30_002))?.owner, "B");
    assert.equal(await exists(`${f}.2`), true);
  } finally {
    await done();
  }
});

test("인수 후에도 낮은 세대 파일은 남아 있음", async () => {
  const { f, done } = await setup();
  try {
    await acquireLease(f, "A", "a:1", 30_000, () => 0);
    await acquireLease(f, "B", "b:1", 30_000, () => 30_001);
    assert.equal(await exists(`${f}.1`), true);
  } finally {
    await done();
  }
});

test("해제와 재획득 뒤 늦은 경쟁자는 쓰인 세대를 다시 만들 수 없음 (빈 자리)", async () => {
  const { f, done } = await setup();
  try {
    assert.equal(await acquireLease(f, "X", "x:1"), true);
    await releaseLease(f, "X");
    assert.equal(await acquireLease(f, "Y", "y:1"), true);
    assert.equal(await createGeneration(f, 1, lease("B")), false);
    assert.equal((await readLease(f))?.owner, "Y");
  } finally {
    await done();
  }
});

test("해제와 재인수 뒤 늦은 경쟁자는 쓰인 세대를 다시 만들 수 없음 (만료)", async () => {
  const { f, done } = await setup();
  try {
    await acquireLease(f, "A", "a:1", 30_000, () => 0);
    assert.equal(await acquireLease(f, "C", "c:1", 30_000, () => 30_001), true);
    await releaseLease(f, "C");
    assert.equal(await acquireLease(f, "D", "d:1", 30_000, () => 30_002), true);
    assert.equal(await createGeneration(f, 2, lease("B")), false);
    assert.equal((await readLease(f, () => 30_003))?.owner, "D");
  } finally {
    await done();
  }
});

// "만든 직후 더 높은 세대가 보이면 획득 실패": not covered. Reaching it needs a hook between
// createGeneration and the re-read, which the public API does not offer.

test("동시 획득은 하나만 성공 (빈 자리)", async () => {
  const { f, done } = await setup();
  try {
    const owners = Array.from({ length: 20 }, (_, i) => `O${i}`);
    const r = await Promise.all(owners.map((o) => acquireLease(f, o, `${o}:1`)));
    assert.equal(r.filter(Boolean).length, 1);
    assert.equal((await readLease(f))?.owner, owners[r.indexOf(true)]);
  } finally {
    await done();
  }
});

test("동시 인수는 하나만 성공", async () => {
  for (let round = 0; round < 20; round++) {
    const { f, done } = await setup();
    try {
      await acquireLease(f, "A", "a:1", 30_000, () => 0);
      const owners = Array.from({ length: 20 }, (_, i) => `O${i}`);
      const r = await Promise.all(owners.map((o) => acquireLease(f, o, `${o}:1`, 30_000, () => 40_000)));
      assert.equal(r.filter(Boolean).length, 1);
      assert.equal((await readLease(f, () => 40_001))?.owner, owners[r.indexOf(true)]);
    } finally {
      await done();
    }
  }
});

test("createGeneration은 이미 있는 세대를 덮어쓰지 않음", async () => {
  const { f, done } = await setup();
  try {
    await acquireLease(f, "A", "a:1", 30_000, () => 0);
    await acquireLease(f, "C", "c:1", 30_000, () => 30_001);
    const before = await readJson<Lease>(`${f}.2`);
    assert.equal(await createGeneration(f, 2, lease("B")), false);
    assert.deepEqual(await readJson<Lease>(`${f}.2`), before);
    assert.equal(before?.owner, "C");
  } finally {
    await done();
  }
});

test("늦게 도착한 경쟁자는 실패", async () => {
  const { f, done } = await setup();
  try {
    assert.equal(await createGeneration(f, 1, lease("A", 30_000)), true);
    assert.equal(await createGeneration(f, 2, lease("C", 90_000)), true);
    assert.equal(await acquireLease(f, "B", "b:1", 30_000, () => 40_000), false);
    assert.equal((await readLease(f, () => 40_000))?.owner, "C");
  } finally {
    await done();
  }
});

test("인수당한 뒤 갱신은 실패하고 후임 임대를 건드리지 않음", async () => {
  const { f, done } = await setup();
  try {
    await acquireLease(f, "A", "a:1", 30_000, () => 0);
    await acquireLease(f, "B", "b:1", 30_000, () => 30_001);
    const before = await readJson<Lease>(`${f}.2`);
    assert.equal(await renewLease(f, "A", 30_000, () => 30_002), false);
    assert.deepEqual(await readJson<Lease>(`${f}.2`), before);
  } finally {
    await done();
  }
});

test("후임 세대가 생기면 갱신 실패", async () => {
  const { f, done } = await setup();
  try {
    await acquireLease(f, "A", "a:1", 30_000, () => 0);
    // renew reads generation 1 first, then calls now(): the successor appears between that read and the successor check
    const now = () => {
      if (!existsSync(`${f}.2`)) writeFileSync(`${f}.2`, JSON.stringify(lease("B")));
      return 10;
    };
    assert.equal(await renewLease(f, "A", 30_000, now), false);
    assert.equal((await readLease(f, () => 20))?.owner, "B");
  } finally {
    await done();
  }
});

test("만료된 자기 임대의 갱신은 실패", async () => {
  const { f, done } = await setup();
  try {
    await acquireLease(f, "A", "a:1", 30_000, () => 0);
    assert.equal(await renewLease(f, "A", 30_000, () => 30_001), false);
    assert.equal((await readJson<Lease>(`${f}.1`))?.expiresAt, 30_000);
  } finally {
    await done();
  }
});

test("갱신하면 만료 시각이 늘어남", async () => {
  const { f, done } = await setup();
  try {
    await acquireLease(f, "A", "a:1", 30_000, () => 0);
    assert.equal(await renewLease(f, "A", 30_000, () => 20_000), true);
    assert.equal((await readJson<Lease>(`${f}.1`))?.expiresAt, 50_000);
    assert.equal((await readLease(f, () => 40_000))?.owner, "A");
  } finally {
    await done();
  }
});

test("쓰는 동안 옛 만료를 넘기면 갱신 실패하고 임대를 놓음", async () => {
  const { f, done } = await setup();
  try {
    await acquireLease(f, "A", "a:1", 30_000, () => 0);
    let calls = 0;
    const now = () => (calls++ === 0 ? 1000 : 40_000);
    assert.equal(await renewLease(f, "A", 30_000, now), false);
    assert.equal(await readLease(f, () => 1_001), null); // before both the old (30_000) and the renewed (31_000) expiry: only the release explains null
  } finally {
    await done();
  }
});

test("해제는 파일을 지우지 않고 만료로 표시", async () => {
  const { f, done } = await setup();
  try {
    await acquireLease(f, "A", "a:1");
    await releaseLease(f, "A");
    assert.equal(await readLease(f), null);
    assert.equal(await exists(`${f}.1`), true);
    assert.equal(await acquireLease(f, "B", "b:1"), true);
    assert.equal(await exists(`${f}.2`), true);
  } finally {
    await done();
  }
});

test("같은 소유자의 해제 뒤 재획득은 새 세대를 만듦", async () => {
  const { f, done } = await setup();
  try {
    await acquireLease(f, "A", "a:1");
    await releaseLease(f, "A");
    assert.equal(await acquireLease(f, "A", "a:1"), true);
    assert.equal(await exists(`${f}.2`), true);
    assert.equal((await readLease(f))?.owner, "A");
  } finally {
    await done();
  }
});

test("남의 임대는 해제하지 않음", async () => {
  const { f, done } = await setup();
  try {
    await acquireLease(f, "A", "a:1");
    await releaseLease(f, "B");
    assert.equal((await readLease(f))?.owner, "A");
  } finally {
    await done();
  }
});

test("깨진 최고 세대는 획득 실패, readLease는 null", async () => {
  const { f, done } = await setup();
  try {
    await writeFile(`${f}.3`, "{");
    assert.equal(await acquireLease(f, "B", "b:1", 30_000, () => 1e12), false);
    assert.equal(await readLease(f), null);
  } finally {
    await done();
  }
});

test("형태가 틀린 임대도 깨진 것으로 취급", async () => {
  const { f, done } = await setup();
  try {
    await writeFile(`${f}.1`, "{}");
    assert.equal(await acquireLease(f, "B", "b:1", 30_000, () => 1e12), false);
    assert.equal(await readLease(f), null);
    // the caller's own owner without expiresAt: taken as valid, it would be renewed
    await writeFile(`${f}.1`, JSON.stringify({ owner: "B", addr: "b:1" }));
    assert.equal(await acquireLease(f, "B", "b:1", 30_000, () => 1e12), false);
    assert.equal(await readLease(f), null);
  } finally {
    await done();
  }
});

test("임시 파일은 세대로 세지 않음", async () => {
  const { f, done } = await setup();
  try {
    await writeFile(`${f}.tmp.abc`, "{");
    assert.equal(await acquireLease(f, "A", "a:1"), true);
    assert.equal(await exists(`${f}.1`), true);
  } finally {
    await done();
  }
});

test("폴더가 없으면 readLease는 null이고 acquire는 예외", async () => {
  const { dir, done } = await setup();
  try {
    const f = join(dir, "missing", "lease.json");
    assert.equal(await readLease(f), null);
    await assert.rejects(acquireLease(f, "A", "a:1"));
  } finally {
    await done();
  }
});

test("성공한 createGeneration 뒤 임시 파일이 남지 않음", async () => {
  const { f, dir, done } = await setup();
  try {
    assert.equal(await createGeneration(f, 1, lease("A")), true);
    assert.equal(await createGeneration(f, 1, lease("B")), false);
    assert.deepEqual(await readdir(dir), ["lease.json.1"]);
  } finally {
    await done();
  }
});

test("acquire는 읽기 전에 now()를 먼저 부름", async () => {
  const { f, done } = await setup();
  try {
    assert.equal(await createGeneration(f, 1, lease("A", 30_000)), true);
    const now = () => {
      writeFileSync(`${f}.1`, JSON.stringify(lease("A", 60_000)));
      return 30_000;
    };
    assert.equal(await acquireLease(f, "B", "b:1", 30_000, now), false);
    assert.equal(await exists(`${f}.2`), false);
  } finally {
    await done();
  }
});

test("획득에 ttl/3 이상 걸리면 임대를 놓고 실패", async () => {
  const { f, done } = await setup();
  try {
    let calls = 0;
    assert.equal(await acquireLease(f, "B", "b:1", 30_000, () => (calls++ === 0 ? 0 : 10_000)), false);
    assert.equal(await readLease(f, () => 10_001), null);
  } finally {
    await done();
  }
});

test("획득이 ttl/3 미만이면 성공 (대조)", async () => {
  const { f, done } = await setup();
  try {
    let calls = 0;
    assert.equal(await acquireLease(f, "B", "b:1", 30_000, () => (calls++ === 0 ? 0 : 9_999)), true);
    assert.equal((await readLease(f, () => 10_001))?.owner, "B");
  } finally {
    await done();
  }
});

test("임대 파일을 읽다 난 오류는 '손상'이 아니라 예외(갱신 쪽이 다음 주기에 다시 함), 내용이 깨진 파일만 손상", async () => {
  const { f, done } = await setup();
  try {
    assert.equal(await acquireLease(f, "A", "A:1"), true);
    const { mkdir } = await import("node:fs/promises");
    await rm(`${f}.1`);
    await mkdir(`${f}.1`); // reading it fails with EISDIR: an I/O error, like an NFS blip
    await assert.rejects(renewLease(f, "A"), (e: any) => !(e instanceof SyntaxError));
    await assert.rejects(readLease(f));
    await rm(`${f}.1`, { recursive: true });
    await writeFile(`${f}.1`, "{ not json");
    assert.equal(await renewLease(f, "A"), false);
    assert.equal(await readLease(f), null);
    assert.equal(await acquireLease(f, "B", "B:1"), false); // a corrupt highest generation still blocks acquisition
  } finally { await done(); }
});
