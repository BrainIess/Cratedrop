'use strict';
// Triangle grid that splits apart around the pointer. Preferences are cached here and synced per account.
const THEMES = { clay: ['#262624', '#30302e', '#d97757'], oled: ['#000000', '#111111', '#d97757'], navy: ['#0f172a', '#1e293b', '#38bdf8'],
  forest: ['#10201a', '#1a3027', '#6fbf8b'], plum: ['#211829', '#31233d', '#c084fc'], slate: ['#202428', '#2d3339', '#e2b85c'] };
const getPrefs = () => { try { return JSON.parse(localStorage.getItem('cd_prefs')) || {}; } catch { return {}; } };
let setPrefs;
(() => {
  const c = document.createElement('canvas'); c.id = 'bg'; c.setAttribute('aria-hidden', 'true'); document.body.prepend(c);
  const x = c.getContext('2d'), S = 64, H = S * .866;
  let p, w, h, mx = -999, my = -999, tris = [];
  function size() {
    w = c.width = innerWidth; h = c.height = innerHeight; tris = [];
    for (let r = 0; r * H < h; r++) for (let i = -1; i * S / 2 < w; i++) {
      const up = (i + r) & 1, X = i * S / 2, a = r * H + (up ? H : 0), b = r * H + (up ? 0 : H);
      tris.push({ pts: [[X, a], [X + S, a], [X + S / 2, b]], cx: X + S / 2, cy: r * H + H * (up ? 2 / 3 : 1 / 3), o: 0 });
    }
  }
  function draw(t) {
    x.clearRect(0, 0, w, h); x.strokeStyle = x.fillStyle = THEMES[p.theme][2];
    const lines = new Path2D(), fills = [new Path2D(), new Path2D(), new Path2D()];
    for (const q of tris) {
      const dx = q.cx - mx, dy = q.cy - my, d = dx * dx + dy * dy < 28900 ? Math.hypot(dx, dy) || 1 : 170;
      q.o += ((p.on ? 1 - d / 170 : 0) - q.o) * .18;
      if (q.o < .002) q.o = 0;
      const wave = !p.on ? 0 : p.style === 'wave' ? Math.sin((q.cx + q.cy) / 120 - t / 900) : p.style === 'pulse' ? Math.sin(Math.hypot(q.cx - w / 2, q.cy - h / 2) / 70 - t / 600) : 0;
      const drift = p.on && p.style === 'drift' ? Math.sin(t / 1400 + q.cx * .05 + q.cy * .03) * 5 : 0;
      const ox = q.cx + (q.o ? dx / d * q.o * 30 : 0) + drift, oy = q.cy + (q.o ? dy / d * q.o * 30 : 0) - drift, k = 1 - q.o * .3;
      const level = q.o > .2 ? 2 : wave > .75 ? 1 : wave > .35 ? 0 : -1;
      for (const path of level < 0 ? [lines] : [lines, fills[level]]) {
        q.pts.forEach(([a, b], i) => path[i ? 'lineTo' : 'moveTo'](ox + (a - q.cx) * k, oy + (b - q.cy) * k)); path.closePath();
      }
    }
    x.globalAlpha = .13; x.stroke(lines);
    fills.forEach((f, i) => { x.globalAlpha = [.03, .06, .14][i]; x.fill(f); });
  }
  setPrefs = next => {
    p = { theme: 'clay', style: 'wave', on: !matchMedia('(prefers-reduced-motion: reduce)').matches, ...next };
    if (!THEMES[p.theme]) p.theme = 'clay';
    try { localStorage.setItem('cd_prefs', JSON.stringify(p)); } catch {}
    ['--bg', '--panel', '--accent'].forEach((v, i) => document.documentElement.style.setProperty(v, THEMES[p.theme][i]));
  };
  addEventListener('resize', size);
  addEventListener('pointermove', e => { mx = e.clientX; my = e.clientY; });
  document.addEventListener('pointerleave', () => { mx = my = -999; });
  addEventListener('pointerup', e => { if (e.pointerType === 'touch') mx = my = -999; });
  setPrefs(getPrefs()); size();
  (function loop(t) { if (p.on || !loop.done) draw(t || 0); loop.done = !p.on; requestAnimationFrame(loop); })();
})();
