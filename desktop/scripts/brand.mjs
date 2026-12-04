// Makes the files the screen and the installer use from the owner's originals in desktop/brand (never changed).
// usage: npm --prefix desktop run brand      Needs sharp (a devDependency of desktop/ only); the results are committed, so a build does not need it.
//   web/public/brand/icon.png (256) and build/icon.png (512): the rounded square cut out of its black surround, transparent corners.
//   web/public/brand/logo-dark.webp: black background turned into transparency (luminance becomes alpha). logo-light*.webp: white background turned into transparency (colour to alpha).
//   pages/splash.webp: the splash, only smaller.
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = (n) => path.join(desktop, "brand", n);
const raw = async (file) => { const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true }); return { data, w: info.width, h: info.height }; };
const rgba = (data, w, h, alpha) => { // data: RGB, alpha: one byte per pixel
  const out = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) { out[i * 4] = data[i * 3]; out[i * 4 + 1] = data[i * 3 + 1]; out[i * 4 + 2] = data[i * 3 + 2]; out[i * 4 + 3] = alpha[i]; }
  return sharp(out, { raw: { width: w, height: h, channels: 4 } });
};

// Icon: the part not reachable from the corners through near-black pixels is the icon. The mask is pulled in a little (blur, threshold) so the dark rim of the glow does not stay as a fringe, then softened by 1px.
async function icon() {
  const { data, w, h } = await raw(src("app-icon.png"));
  const dark = (p) => Math.max(data[p * 3], data[p * 3 + 1], data[p * 3 + 2]) < 70;
  const outside = new Uint8Array(w * h), stack = [0, w - 1, (h - 1) * w, h * w - 1];
  while (stack.length) {
    const p = stack.pop();
    if (outside[p] || !dark(p)) continue;
    outside[p] = 1;
    const x = p % w;
    if (x > 0) stack.push(p - 1);
    if (x < w - 1) stack.push(p + 1);
    if (p >= w) stack.push(p - w);
    if (p < w * (h - 1)) stack.push(p + w);
  }
  const m = Buffer.alloc(w * h);
  for (let i = 0; i < w * h; i++) m[i] = outside[i] ? 0 : 255;
  const hard = await sharp(m, { raw: { width: w, height: h, channels: 1 } }).blur(4).threshold(190).blur(1).extractChannel(0).raw().toBuffer(); // threshold leaves three channels; one is the mask
  const base = rgba(data, w, h, hard);
  await base.clone().resize(256, 256, { kernel: "lanczos3" }).png({ compressionLevel: 9 }).toFile(path.join(desktop, "web", "public", "brand", "icon.png"));
  const big = base.clone().resize(512, 512, { kernel: "lanczos3" }).png({ compressionLevel: 9 });
  await big.clone().toFile(path.join(desktop, "build", "icon.png"));
  await big.clone().toFile(path.join(desktop, "pages", "icon.png")); // the window icon: pages/ is in the packaged files
}

// Logo on black: alpha = brightest channel, colour divided by it (what the glow would look like over any dark background).
async function logoDark() {
  const { data, w, h } = await raw(src("logo-dark.png"));
  const out = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const m = Math.max(data[i * 3], data[i * 3 + 1], data[i * 3 + 2]);
    const a = Math.min(1, Math.max(0, (m - 6) / 249));
    for (let c = 0; c < 3; c++) out[i * 4 + c] = m === 0 ? 0 : Math.min(255, Math.round((data[i * 3 + c] * 255) / m));
    out[i * 4 + 3] = Math.round(a * 255);
  }
  await sharp(out, { raw: { width: w, height: h, channels: 4 } }).resize({ width: 1086 }).webp({ quality: 90, alphaQuality: 100 }).toFile(path.join(desktop, "web", "public", "brand", "logo-dark.webp"));
}

// Logo on white (254,252,253 at the corners): the background is scaled to pure white, then colour-to-alpha with white.
async function logoLight(name) {
  const { data, w, h } = await raw(src(`${name}.png`));
  const bg = [0, 1, 2].map((c) => data[c] / 2 + data[(w - 1) * 3 + c] / 2); // the two top corners
  const out = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const c = [0, 1, 2].map((k) => Math.min(255, (data[i * 3 + k] * 255) / bg[k]));
    const a = Math.min(1, Math.max(0, (255 - Math.min(...c)) / 255)); // how far the darkest channel is from white
    const a2 = a < 0.02 ? 0 : a;
    for (let k = 0; k < 3; k++) out[i * 4 + k] = a2 === 0 ? 255 : Math.min(255, Math.max(0, Math.round((c[k] - 255 * (1 - a2)) / a2)));
    out[i * 4 + 3] = Math.round(a2 * 255);
  }
  await sharp(out, { raw: { width: w, height: h, channels: 4 } }).resize({ width: 1086 }).webp({ quality: 90, alphaQuality: 100 }).toFile(path.join(desktop, "web", "public", "brand", `${name}.webp`));
}

async function splash() {
  await sharp(src("splash.png")).resize({ height: 1200 }).webp({ quality: 82 }).toFile(path.join(desktop, "pages", "splash.webp"));
}

await icon();
await logoDark();
await logoLight("logo-light");
await logoLight("logo-light-full");
await splash();
console.log("[brand] done");
