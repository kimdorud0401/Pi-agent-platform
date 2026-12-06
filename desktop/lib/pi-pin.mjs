// The Pi build step ships tools/pi-runtime/node_modules as it is; after a version bump without `npm run setup:pi` that is the old Pi.
// Returns "" when the installed version equals the pinned one, else the message for the build to stop with. A missing pin or a missing installed version is a problem too.
export const piPinProblem = (pinned, installed) =>
  typeof pinned === "string" && pinned !== "" && pinned === installed ? "" : `tools/pi-runtime/node_modules has @earendil-works/pi-coding-agent ${installed ?? "(not readable)"} but tools/pi-runtime/package.json pins ${typeof pinned === "string" && pinned !== "" ? pinned : "(none)"}; install the pinned one with: npm run setup:pi`;
