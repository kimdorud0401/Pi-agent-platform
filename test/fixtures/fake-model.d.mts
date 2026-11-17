export function startFakeModel(): Promise<{
  port: number; baseUrl: string; calls(): number; bodies(): any[]; lastBody(): any;
  setMode(m: "ok" | "fail" | "hang"): void; queueToolCall(name: string, args: object): void; close(): Promise<void>;
}>;
