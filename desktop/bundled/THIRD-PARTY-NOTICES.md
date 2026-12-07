# Third-party packages shipped with the desktop app

The installer carries these next to the app (`resources/bundled`). Each package keeps its own licence file inside its folder.

## superpowers 7.0.2 (MIT)

- Source: https://github.com/obra/superpowers, tag v7.0.2, commit 22f0b463e7a5e579904dd6211a520321035526f7
- Shipped: `superpowers/skills/` (15 skills), `superpowers/.pi/extensions/superpowers.ts`, `superpowers/package.json` and `superpowers/LICENSE` (Copyright (c) 2025 Jesse Vincent).
- Modified: yes, a subset. Only what Pi reads is copied, and the material for other agents' harnesses is removed: the tool maps of six other harnesses and the lines pointing at them. The exact list of deleted files and edited passages is in `superpowers/SOURCE.md`.

## pi-subagents 0.90.0 and its dependencies

Installed by `npm ci --ignore-scripts --omit=peer` from `pi-subagents/package-lock.json` when the installer is built (not stored in git).

| Package | Version | Licence | Source |
|---|---|---|---|
| pi-subagents | 0.90.0 | MIT | https://github.com/nicobailon/pi-subagents |
| @js-temporal/polyfill | 0.5.1 | ISC | https://github.com/js-temporal/temporal-polyfill |
| acorn | 8.18.0 | MIT | https://github.com/acornjs/acorn |
| jiti | 2.7.0 | MIT | https://github.com/unjs/jiti |
| jsbi | 4.3.2 | Apache-2.0 | https://github.com/GoogleChromeLabs/jsbi |
| undici | 8.12.4 | MIT | https://github.com/nodejs/undici |
| yaml | 2.8.3 | ISC | https://github.com/eemeli/yaml |

Versions and licences come from `package-lock.json` and `npm view`.
