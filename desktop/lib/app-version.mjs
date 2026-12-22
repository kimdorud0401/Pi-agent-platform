// The app's version number: the next one for a build, and the new text of package.json / package-lock.json with it. Pure, no file access.
const FORM = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const TOP = /^(  "version":\s*)"[^"]*"/m; // the first 2-space-indented "version": the file's own, ahead of any dependency
const ROOT = /(^  "packages":\s*\{\s*""\s*:\s*\{[^{}]*?"version":\s*)"[^"]*"/m; // packages[""] of the lock file

/** @param {string} version strict x.y.z of non-negative integers @param {"patch"|"minor"|"major"|"same"} kind same: the number stays (the second system's installer of one version) */
export function nextVersion(version, kind) {
  const m = FORM.exec(String(version));
  if (!m) throw new Error(`"${version}" is not a version of the form x.y.z`);
  const [major, minor, patch] = m.slice(1).map(Number);
  if (kind === "same") return m[0];
  if (kind === "major") return `${major + 1}.0.0`;
  if (kind === "minor") return `${major}.${minor + 1}.0`;
  if (kind === "patch") return `${major}.${minor}.${patch + 1}`;
  throw new Error(`unknown bump kind "${kind}" (patch, minor, major or same)`);
}

// Replaces one "version" value and leaves every other byte alone (indent, line endings, trailing newline).
function swap(text, re, version, what) {
  if (!re.test(text)) throw new Error(`no ${what} found`);
  return text.replace(re, (_all, head) => `${head}"${version}"`);
}

/** package.json text with its top-level "version" replaced. */
export const packageText = (text, version) => swap(text, TOP, version, 'top-level "version"');

/** package-lock.json text with its top-level "version" and packages[""].version replaced; no dependency's version is touched. */
export const lockText = (text, version) => swap(swap(text, TOP, version, 'top-level "version"'), ROOT, version, 'packages[""].version');
