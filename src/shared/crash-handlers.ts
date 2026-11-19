// A stray rejected promise must not stop a server that otherwise runs fine: log it and go on.
// After an uncaught exception the process state is unknown: log it and exit, the service manager restarts it.
export function installCrashHandlers(service: string): void {
  const line = (msg: string, e: unknown) => console.error(JSON.stringify({ time: new Date().toISOString(), level: "fatal", service, msg, err: e instanceof Error ? (e.stack ?? e.message) : String(e) }));
  process.on("unhandledRejection", (e) => line("unhandled rejection (continuing)", e));
  process.on("uncaughtException", (e) => { line("uncaught exception (exiting)", e); process.exit(1); });
}
