import path from "node:path";
import { parseArgs } from "node:util";
import { paths } from "../shared/paths.ts";
import { buildGateway, validSubject } from "./http.ts";
import { KeyStore } from "./keys.ts";

const env = process.env;
const die = (msg: string): never => {
  console.error(msg);
  process.exit(1);
};
const need = (names: string[]) => {
  const missing = names.filter((k) => !env[k]);
  if (missing.length) die(`missing required environment variables: ${missing.join(", ")}`);
};
const keyStore = () => new KeyStore(path.join(paths(env.NFS_ROOT!, env.LOG_ROOT ?? "").authDir, "keys.json"));

if (process.argv[2] === "issue-key") {
  need(["NFS_ROOT"]);
  const { values } = parseArgs({ args: process.argv.slice(3), options: { subject: { type: "string" }, profiles: { type: "string" }, admin: { type: "boolean" }, base: { type: "boolean" } }, strict: true });
  if (values.subject !== undefined && !validSubject(values.subject)) die("invalid subject: 1..128 characters, no control characters");
  if (!values.subject || values.profiles === undefined) die("usage: issue-key --subject <name> --profiles a,b [--admin] [--base]");
  const { key } = await keyStore().issue({
    subject: values.subject!, profiles: values.profiles!.split(",").map((s) => s.trim()).filter(Boolean),
    admin: values.admin ?? false, canWriteBaseSession: values.base ?? false,
  });
  console.log(key); // shown once; only the hash is stored
  process.exit(0);
}

need(["NFS_ROOT", "LOG_ROOT", "INTERNAL_TOKEN"]);
const port = Number(env.PORT ?? 8080);
if (!Number.isInteger(port) || port < 1 || port > 65535) die(`invalid PORT: ${env.PORT}`);
const app = buildGateway({ nfsRoot: env.NFS_ROOT!, logRoot: env.LOG_ROOT!, internalToken: env.INTERNAL_TOKEN!, keys: keyStore(), logger: true });
await app.listen({ port, host: "0.0.0.0" });
let closing = false;
const shutdown = async () => {
  if (closing) process.exit(1); // second signal: stop waiting
  closing = true;
  try {
    await app.close();
  } catch (e) {
    console.error("close failed:", e);
  }
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
