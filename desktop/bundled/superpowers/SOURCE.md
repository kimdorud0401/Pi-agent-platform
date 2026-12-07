# superpowers (vendored)

- Repository: https://github.com/obra/superpowers
- Tag: v7.0.2
- Commit: 22f0b463e7a5e579904dd6211a520321035526f7
- Copied on: 2026-12-07
- Script: desktop/scripts/vendor-superpowers.mjs (re-run it to refresh)
- Copied: skills/ (all files), LICENSE (MIT)
- package.json: rewritten; keeps name, version, description, keywords; adds license "MIT"; the pi manifest declares only `"skills": ["./skills"]` (no extensions)
- Modification: each skills/*/SKILL.md has the line `disable-model-invocation: true` added at the end of its front matter, so Pi leaves the skills out of the prompt and the user runs them with /skill:<name>. Nothing else in those files is changed.
