export function startMcpTest(): Promise<{
  port: number; url: string; log: { method: string; rpc?: string; headers: Record<string, string | string[] | undefined> }[];
  calls: { name: string; args: any }[]; close(): Promise<void>;
}>;
