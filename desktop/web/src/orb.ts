// Pure point generator for the orb background (no DOM). Fixed seed: same shape on every load.
export function orbPoints(scale = 1): Float32Array {
  let seed = 7;
  const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) / 1.15;
  const onSphere = (): [number, number, number] => { const u = rnd() * 2 - 1, a = rnd() * Math.PI * 2, s = Math.sqrt(1 - u * u); return [s * Math.cos(a), u, s * Math.sin(a)]; };
  const n = (c: number) => Math.round(c * scale);
  const pts: number[] = []; // x, y, z, brightness
  const add = (x: number, y: number, z: number, b: number) => { pts.push(x, y, z, b); };
  for (let i = n(1100); i > 0; i--) { const [x, y, z] = onSphere(), r = 0.08 + Math.abs(gauss()) * 0.6; add(x * r, y * r, z * r, 0.5 + rnd() * 0.5); } // dense core
  for (const tilt of [0.65, -0.65]) for (let i = n(750); i > 0; i--) { // two crossing bands
    const a = rnd() * Math.PI * 2, r = 0.2 + Math.abs(gauss()) * 0.65, x = Math.cos(a) * r, z = Math.sin(a) * r, y = gauss() * 0.05;
    add(x * Math.cos(tilt) - y * Math.sin(tilt), x * Math.sin(tilt) + y * Math.cos(tilt), z, 0.5 + rnd() * 0.5);
  }
  for (let f = 0; f < 26; f++) { // filaments: arcs of random great circles
    const [ax, ay, az] = onSphere(), [bx, by, bz] = onSphere(), r = 0.55 + rnd() * 0.45, from = rnd() * 6.28, len = 1 + rnd() * 3;
    const d = ax * bx + ay * by + az * bz; let cx = bx - d * ax, cy = by - d * ay, cz = bz - d * az; const m = Math.hypot(cx, cy, cz); cx /= m; cy /= m; cz /= m;
    for (let i = n(75); i > 0; i--) { const t = from + rnd() * len, c = Math.cos(t) * r, s = Math.sin(t) * r, j = 0.035; add(ax * c + cx * s + gauss() * j, ay * c + cy * s + gauss() * j, az * c + cz * s + gauss() * j, 0.4 + rnd() * 0.6); }
  }
  for (let i = n(1300); i > 0; i--) { const [x, y, z] = onSphere(), r = 0.85 + gauss() * 0.16; add(x * r, y * r, z * r, 0.25 + rnd() * 0.45); } // sparse shell
  return Float32Array.from(pts);
}

// 0 = still picture
export function nextScale(avgFrameMs: number, scale: number): number {
  return avgFrameMs <= 24 ? scale : scale === 1 ? 0.5 : 0;
}
