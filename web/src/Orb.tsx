import { useEffect, useRef } from "react";
import { nextScale, orbPoints } from "./orb.ts";

const ORBITS = [[1.12, 0.34, -0.5, 0.00021], [1.02, 0.5, 0.9, -0.00016], [1.2, 0.22, 0.25, 0.00012]]; // rx, ry (of R), rotation, node speed
const rgb = (s: string, d: string) => (s.trim() || d).split(/\s+/).join(","); // CSS triple "1 2 3" -> canvas "1,2,3"

export function Orb() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current, ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let dot = "", core = "", glow = true;
    const colors = () => {
      const cs = getComputedStyle(canvas);
      dot = rgb(cs.getPropertyValue("--orb-dot"), "120 220 245"); core = rgb(cs.getPropertyValue("--orb-core"), "150 235 255"); glow = cs.getPropertyValue("--orb-glow").trim() !== "0";
    };
    let scale = 1, pts = orbPoints(scale); // at scale 0 the last non-zero set is kept for the still frame
    let w = 0, h = 0, raf = 0, looping = false, last = 0, prev = 0, skip = true, sum = 0, cnt = 0, measuring = !still;
    const size = () => { const k = Math.min(devicePixelRatio || 1, 2); w = canvas.clientWidth; h = canvas.clientHeight; canvas.width = w * k; canvas.height = h * k; ctx.setTransform(k, 0, 0, k, 0, 0); };
    const draw = (ms: number) => {
      last = ms;
      const R = Math.min(w, h) * 0.4, ox = w / 2, oy = h * 0.46, a = ms * 0.00007, ca = Math.cos(a), sa = Math.sin(a), ct = Math.cos(0.35), st = Math.sin(0.35);
      ctx.clearRect(0, 0, w, h);
      ctx.globalCompositeOperation = glow ? "lighter" : "source-over";
      if (glow) for (const [rad, al] of [[1.5, 0.10], [0.95, 0.16], [0.45, 0.16]]) {
        const g = ctx.createRadialGradient(ox, oy, 0, ox, oy, R * rad); g.addColorStop(0, `rgba(${core},${al})`); g.addColorStop(1, `rgba(${core},0)`);
        ctx.globalAlpha = 1; ctx.fillStyle = g; ctx.fillRect(ox - R * rad, oy - R * rad, R * rad * 2, R * rad * 2);
      }
      ctx.fillStyle = `rgb(${dot})`;
      for (let i = 0; i < pts.length; i += 4) {
        const x = pts[i], y = pts[i + 1], z = pts[i + 2];
        const x1 = x * ca + z * sa, z1 = z * ca - x * sa, y1 = y * ct - z1 * st, z2 = y * st + z1 * ct, p = 1 / (1.9 - z2 * 0.6), s = 0.5 + p * 1.5;
        ctx.globalAlpha = pts[i + 3] * (0.35 + p * 0.75) * (glow ? 0.8 : 0.5);
        ctx.fillRect(ox + x1 * R * p * 1.9 - s / 2, oy + y1 * R * p * 1.9 - s / 2, s, s);
      }
      for (const [rx, ry, rot, sp] of ORBITS) {
        ctx.save(); ctx.translate(ox, oy); ctx.rotate(rot);
        ctx.globalAlpha = 0.09; ctx.strokeStyle = `rgb(${dot})`; ctx.lineWidth = 0.6; ctx.beginPath(); ctx.ellipse(0, 0, R * rx, R * ry, 0, 0, 6.2832); ctx.stroke();
        const t = ms * sp + rot * 9; ctx.globalAlpha = 0.95; ctx.fillStyle = `rgb(${core})`; ctx.beginPath(); ctx.arc(Math.cos(t) * R * rx, Math.sin(t) * R * ry, 2, 0, 6.2832); ctx.fill();
        ctx.restore(); ctx.fillStyle = `rgb(${dot})`;
      }
    };
    const restart = () => { prev = 0; skip = true; sum = cnt = 0; };
    // shortcut: a display throttled to 30 fps ends as a still picture (24 ms guard), upgrade if such screens matter
    const loop = (ms: number) => {
      if (prev && measuring) {
        if (skip) skip = false; // first interval includes setup
        else { sum += ms - prev; if (++cnt === 60) {
          const ns = nextScale(sum / cnt, scale);
          restart();
          if (ns === scale) measuring = false; // fast enough, or the one re-measure after a step down is done
          else if (ns) { scale = ns; pts = orbPoints(ns); }
          else { scale = 0; measuring = false; looping = false; draw(ms); return; } // still picture
        } }
      }
      prev = ms; draw(ms); raf = requestAnimationFrame(loop);
    };
    const run = () => {
      cancelAnimationFrame(raf); looping = false; restart();
      if (document.hidden) return;
      if (still || !scale) draw(last || performance.now()); else { looping = true; raf = requestAnimationFrame(loop); }
    };
    const ro = new ResizeObserver(() => { size(); if (!looping) draw(last); }); // resizing clears the canvas
    const onTheme = () => { colors(); if (!looping) draw(last); };
    colors(); size();
    ro.observe(canvas);
    document.addEventListener("visibilitychange", run);
    window.addEventListener("themechange", onTheme);
    run();
    return () => { cancelAnimationFrame(raf); ro.disconnect(); document.removeEventListener("visibilitychange", run); window.removeEventListener("themechange", onTheme); };
  }, []);
  return <canvas ref={ref} className="orb" aria-hidden="true" />;
}
