export type FakeMode = {
  token: "ok" | "400" | "401" | "500" | "503_quoting_401" | "no_access" | "no_refresh" | "no_account" | "bad_json" | "echo";
  devicePending: number;
  chat: "ok" | "tool" | "401" | "500" | "slow" | "echo" | "bash";
  cmd: string; // the command of chat "bash"
};
export type FakeProvider = {
  url: string; // http://127.0.0.1:<port>
  seen: { method: string; url: string; headers: Record<string, string | string[] | undefined>; body: unknown }[];
  secrets: string[]; // every access and refresh token handed out and the device-flow values, for leak checks (unique per run)
  userCodes: string[]; // one OpenAI user code per device-code start, in order
  set(m: Partial<FakeMode>): void;
  close(): void;
};
export function startFakeProvider(o?: { port?: number }): Promise<FakeProvider>;
