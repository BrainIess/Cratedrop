'use strict';
// Spiderweb background: drifting nodes joined by links, pushed away by pointer and touch.
const THEMES = { clay: ['#191918', '#242422', '#d97757'], oled: ['#000000', '#111111', '#d97757'], navy: ['#0f172a', '#1e293b', '#38bdf8'],
  forest: ['#10201a', '#1a3027', '#6fbf8b'], plum: ['#211829', '#31233d', '#c084fc'], slate: ['#202428', '#2d3339', '#e2b85c'] };
const getPrefs = () => { try { return JSON.parse(localStorage.getItem('cd_prefs')) || {}; } catch { return {}; } };
let setPrefs;
(() => {
  const c = document.getElementById('webCanvas'), x = c.getContext('2d'), calm = matchMedia('(prefers-reduced-motion: reduce)');
  const LINK = 130, REACH = 140;
  let p, w, h, nodes = [], mx = -999, my = -999, frame;
  const spawn = () => ({ x: Math.random() * w, y: Math.random() * h, vx: (Math.random() - .5) * .35, vy: (Math.random() - .5) * .35 });
  function size() {
    const r = Math.min(devicePixelRatio || 1, 2);
    w = innerWidth; h = innerHeight; c.width = w * r; c.height = h * r; x.setTransform(r, 0, 0, r, 0, 0);
    nodes = Array.from({ length: Math.min(w < 700 ? 40 : 100, Math.round(w * h / 13000)) }, spawn);
    draw(false);
  }
  function draw(move) {
    x.clearRect(0, 0, w, h);
    const accent = THEMES[p.theme][2], warm = accent === '#d97757';
    if (move) for (const n of nodes) {
      n.x = (n.x + n.vx + w) % w; n.y = (n.y + n.vy + h) % h;
      const dx = n.x - mx, dy = n.y - my, d = Math.hypot(dx, dy);
      if (d && d < REACH) { n.x += dx / d * (1 - d / REACH) * 4; n.y += dy / d * (1 - d / REACH) * 4; }
    }
    x.lineWidth = 1;
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j], d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d > LINK) continue;
      if (move && d < 4) { Object.assign(b, spawn()); continue; } // merged vertices respawn
      x.globalAlpha = (1 - d / LINK) * .45;
      x.strokeStyle = !warm ? accent : d > LINK / 2 ? '#c9b49a' : accent;
      x.beginPath(); x.moveTo(a.x, a.y); x.lineTo(b.x, b.y); x.stroke();
    }
    x.globalAlpha = .75; x.fillStyle = accent;
    for (const n of nodes) { x.beginPath(); x.arc(n.x, n.y, 1.8, 0, 7); x.fill(); }
  }
  const moving = () => p.on && !calm.matches && !document.hidden;
  function loop() { frame = 0; if (!moving()) return; draw(true); frame = requestAnimationFrame(loop); }
  const start = () => { if (!frame && moving()) frame = requestAnimationFrame(loop); };
  setPrefs = next => {
    p = { theme: 'clay', on: true, ...next };
    if (!THEMES[p.theme]) p.theme = 'clay';
    try { localStorage.setItem('cd_prefs', JSON.stringify(p)); } catch {}
    ['--bg', '--panel', '--accent'].forEach((v, i) => document.documentElement.style.setProperty(v, THEMES[p.theme][i]));
    if (w) { draw(false); start(); }
  };
  const point = e => { mx = e.clientX; my = e.clientY; }, away = () => { mx = my = -999; };
  const on = [[window, 'resize', size], [window, 'pointermove', point], [window, 'pointerdown', point], [window, 'pointerup', e => e.pointerType === 'touch' && away()],
    [document, 'pointerleave', away], [document, 'visibilitychange', start]];
  for (const [t, n, f] of on) t.addEventListener(n, f, { passive: true });
  window.destroyWeb = () => { cancelAnimationFrame(frame); frame = 0; for (const [t, n, f] of on) t.removeEventListener(n, f); x.clearRect(0, 0, w, h); };
  setPrefs(getPrefs()); size(); start();
})();
