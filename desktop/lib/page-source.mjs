/**
 * Where a page is shown from: the file when writing it works, else a data: address of the same HTML without the splash image
 * (a file: image cannot be read from a data: page). Writing a page must never break shutdown or the failure page.
 * @param {string} html
 * @param {(html: string) => void} write
 * @returns {{ file: true } | { url: string }}
 */
export function pageSource(html, write) {
  try { write(html); return { file: true }; }
  catch { return { url: `data:text/html;charset=utf-8,${encodeURIComponent(html.replace(/<img class="splash"[^>]*>/, ""))}` }; }
}
