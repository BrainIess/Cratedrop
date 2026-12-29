'use strict';
// Drifting line-art crates, drops and sparks that lean away from the pointer.
(() => {
  const c = document.createElement('canvas'); c.id = 'bg'; c.setAttribute('aria-hidden', 'true'); document.body.prepend(c);
  const x = c.getContext('2d'), still = matchMedia('(prefers-reduced-motion: reduce)');
  const shapes = [new Path2D('M-10-10H10V10H-10ZM-10-10 10 10M10-10-10 10'), new Path2D('M0-12C0-12-8-2-8 4a8 8 0 0 0 16 0C8-2 0-12 0-12Z'),
    new Path2D('M0-11V11M-11 0H11M-6-6 6 6M6-6-6 6')];
  let w, h, dots = [], mx = -999, my = -999;
  function size() {
    const r = devicePixelRatio || 1; w = innerWidth; h = innerHeight;
    c.width = w * r; c.height = h * r; x.setTransform(r, 0, 0, r, 0, 0);
    dots = Array.from({ length: Math.min(70, Math.round(w * h / 18000)) }, (_, i) => ({ x: Math.random() * w, y: Math.random() * h,
      vx: (Math.random() - .5) * .25, vy: .08 + Math.random() * .22, px: 0, py: 0, a: Math.random() * 6, s: .6 + Math.random(), k: i % 3 }));
    draw(false);
  }
  function draw(move) {
    x.clearRect(0, 0, w, h);
    for (const d of dots) {
      if (move) {
        d.x = (d.x + d.vx + w) % w; d.y = d.y > h + 20 ? -20 : d.y + d.vy; d.a += .003 * d.s;
        const dx = d.x - mx, dy = d.y - my, far = Math.hypot(dx, dy) || 1, push = Math.max(0, 1 - far / 160) * 40;
        d.px += (dx / far * push - d.px) * .08; d.py += (dy / far * push - d.py) * .08;
      }
      const X = d.x + d.px, Y = d.y + d.py, near = Math.hypot(X - mx, Y - my);
      x.strokeStyle = x.fillStyle = '#d97757';
      if (near < 190) { x.globalAlpha = (1 - near / 190) * .5; x.lineWidth = 1; x.beginPath(); x.moveTo(X, Y); x.lineTo(mx, my); x.stroke(); }
      x.save(); x.translate(X, Y); x.rotate(d.k === 1 ? 0 : d.a); x.scale(d.s, d.s);
      x.globalAlpha = near < 190 ? .7 : .25; x.lineWidth = 1.4 / d.s; x.stroke(shapes[d.k]); x.restore();
    }
  }
  addEventListener('resize', size);
  addEventListener('pointermove', e => { mx = e.clientX; my = e.clientY; });
  document.addEventListener('pointerleave', () => { mx = my = -999; });
  size();
  (function loop() { if (!still.matches) draw(true); requestAnimationFrame(loop); })();
})();
