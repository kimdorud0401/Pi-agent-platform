import { lstat, readFile, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { DEVICE_RE } from "./names.ts";

// The extension library (<NFS>/agent/extension-library/<name>/): the gateway writes it, the agent server reads meta.json to build `pi -e <path>`.
export const EXT_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// Device names (con, nul, com1 ...) cannot be folders on an SMB/NTFS share.
export const extNameOk = (n: unknown): n is string => typeof n === "string" && n.length <= 64 && EXT_NAME_RE.test(n) && !DEVICE_RE.test(n);

export type Carries = { skills: boolean; prompts: boolean };
export type ExtMeta =
  | { kind: "file"; file: string; entry: string; carries: Carries; size: number; addedAt: string }
  | { kind: "npm"; package: string; version: string; entry: string; carries: Carries; size: number; addedAt: string };

// entry is written with "/" on any OS (a Windows gateway, a Linux agent server): plain segments only, so it never leaves the extension's folder.
const SEG_RE = /^[A-Za-z0-9@._~-]{1,214}$/; // ~ is legal in npm names
export const entryOk = (e: unknown): e is string =>
  typeof e === "string" && e.length <= 500 && e.split("/").every((s) => SEG_RE.test(s) && s !== "." && s !== "..");

const str = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 300;
function metaError(m: any): string {
  if (!m || typeof m !== "object" || Array.isArray(m)) return "meta.json이 객체가 아닙니다";
  if (m.kind !== "file" && m.kind !== "npm") return "meta.json의 kind가 file이나 npm이 아닙니다";
  if (!entryOk(m.entry)) return "meta.json의 entry가 폴더 안의 상대 경로가 아닙니다";
  if (m.kind === "file" && !str(m.file)) return "meta.json에 file이 없습니다";
  if (m.kind === "npm" && (!str(m.package) || !str(m.version))) return "meta.json에 package나 version이 없습니다";
  return "";
}

// The extension's meta and the absolute path to hand Pi; error is a Korean sentence for the admin screen and the agent server's log.
export async function readExtension(lib: string, name: string): Promise<{ ok: true; meta: ExtMeta; path: string } | { ok: false; error: string }> {
  if (!extNameOk(name)) return { ok: false, error: "확장 이름이 규칙에 맞지 않습니다" };
  // A link would hand Pi (and a container mount) the host path it points to: lstat does not follow it. A missing name falls through to meta.json.
  const dir = join(lib, name);
  if ((await lstat(dir).catch(() => null))?.isDirectory() === false) return { ok: false, error: "보관함의 확장이 폴더가 아닙니다(링크나 파일은 쓰지 않습니다)" };
  // meta.json sits right in that real folder, so a plain file (not a link) cannot be outside it.
  const ms = await lstat(join(dir, "meta.json")).catch((e) => (e?.code === "ENOENT" ? null : e?.code ?? "error"));
  if (ms === null) return { ok: false, error: "meta.json이 없습니다" };
  if (typeof ms === "string") return { ok: false, error: `meta.json을 읽지 못했습니다(${ms})` };
  if (!ms.isFile()) return { ok: false, error: "meta.json이 일반 파일이 아닙니다(링크는 쓰지 않습니다)" };
  let m: any;
  try { m = JSON.parse((await readFile(join(dir, "meta.json"), "utf8")).replace(/^﻿/, "")); } catch (e: any) {
    return { ok: false, error: e?.code === "ENOENT" ? "meta.json이 없습니다" : e instanceof SyntaxError ? "meta.json이 올바른 JSON이 아닙니다" : `meta.json을 읽지 못했습니다(${e?.code ?? "error"})` };
  }
  const bad = metaError(m);
  if (bad) return { ok: false, error: bad };
  const path = join(dir, ...m.entry.split("/"));
  // The entry's real path, links inside the folder followed, must stay in the folder's real path: else Pi would load code from elsewhere.
  const real = await Promise.all([realpath(dir), realpath(path)]).catch(() => null);
  if (!real) return { ok: false, error: `진입점이 없습니다: ${m.entry}` };
  if (!real[1].startsWith(real[0] + sep)) return { ok: false, error: `진입점이 확장 폴더 밖을 가리킵니다(링크는 쓰지 않습니다): ${m.entry}` };
  const carries = { skills: m.carries?.skills === true, prompts: m.carries?.prompts === true };
  const size = Number.isFinite(m.size) ? m.size : 0, addedAt = typeof m.addedAt === "string" ? m.addedAt : "";
  const meta: ExtMeta = m.kind === "file" ? { kind: "file", file: m.file, entry: m.entry, carries, size, addedAt } : { kind: "npm", package: m.package, version: m.version, entry: m.entry, carries, size, addedAt };
  return { ok: true, meta, path };
}
