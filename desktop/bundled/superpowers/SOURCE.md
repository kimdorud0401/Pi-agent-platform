# superpowers (vendored)

- Repository: https://github.com/obra/superpowers
- Tag: v7.0.2
- Commit: 22f0b463e7a5e579904dd6211a520321035526f7
- Copied on: 2026-12-07
- Script: desktop/scripts/vendor-superpowers.mjs (re-run it to refresh)
- Copied: skills, .pi, package.json, LICENSE (a subset of the repository; no docs, tests, hooks or other tools' files)
- Modifications: six files deleted and two passages edited (listed below), nothing else; everything else is byte-identical to the tag. Other mentions of other agents remain (e.g. skills/writing-skills/references/CLAUDE_MD_TESTING.md, skills/brainstorming/visual-companion.md, the Claude Code mention in .pi/extensions/superpowers.ts).
- Deleted files:
  - skills/using-superpowers/references/antigravity-tools.md
  - skills/using-superpowers/references/claude-code-tools.md
  - skills/using-superpowers/references/codex-tools.md
  - skills/using-superpowers/references/gemini-tools.md
  - skills/using-superpowers/references/hermes-tools.md
  - skills/using-superpowers/references/muse-tools.md
- Edited passages (the exact text is EDITS in the script):
  - skills/using-superpowers/SKILL.md, "Platform Adaptation": the list keeps only the Pi line; the Claude Code, Codex, Antigravity, Hermes Agent and Muse lines are removed.
  - skills/writing-skills/SKILL.md, line 12: the Claude Code path, the links to codex-tools.md and gemini-tools.md and the sentence on Codex, Copilot CLI and Gemini CLI are removed; the first sentence stays.
- Kept as it is: .pi/extensions/superpowers.ts and what it reads (skills/using-superpowers/SKILL.md), skills/using-superpowers/references/pi-tools.md, and skills/diagnosing-superpowers (it works from whatever session history the harness exposes, not one harness's logs).
