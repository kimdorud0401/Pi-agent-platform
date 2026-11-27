// Preloaded by npm run test:pi: real-Pi tests use tools/pi-runtime when PI_CLI is not set (install it with npm run setup:pi).
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../tools/pi-runtime/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js", import.meta.url));
if (!process.env.PI_CLI && existsSync(cli)) process.env.PI_CLI = cli;
