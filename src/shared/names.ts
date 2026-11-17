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
