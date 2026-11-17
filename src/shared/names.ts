export class BadNameError extends Error {
  statusCode = 400;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// Names become path segments, so reject anything that could escape the NFS folder.
export function assertName(kind: string, value: string): void {
  const max = kind === "session" ? 96 : 64;
  if (value.length > max || !NAME.test(value) || value.includes("..")) {
    throw new BadNameError(`invalid ${kind} name`);
  }
}

const SUBJECT_RE = /^[^\x00-\x1f\x7f]{1,128}$/; // no control characters
// "__proto__" cannot be stored as an own key of a plain object.
export const validSubject = (s: string) => SUBJECT_RE.test(s) && s !== "__proto__";
