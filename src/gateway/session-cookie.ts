import { createHmac, timingSafeEqual } from "node:crypto";

export const COOKIE_NAME = "agent_session";
const mac = (secret: string, body: string) => createHmac("sha256", secret).update(body).digest();

export function signSession(secret: string, subject: string, now: number, ttlMs: number): string {
  const body = Buffer.from(JSON.stringify({ s: subject, iat: now, exp: now + ttlMs })).toString("base64url");
  return `${body}.${mac(secret, body).toString("base64url")}`;
}

export function verifySession(secret: string, value: string, now: number): { subject: string } | null {
  const parts = value.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const want = mac(secret, body), got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const { s, exp } = JSON.parse(Buffer.from(body, "base64url").toString());
    return typeof s === "string" && typeof exp === "number" && now < exp ? { subject: s } : null;
  } catch {
    return null;
  }
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}
