'use strict';
// Hover previews and a small dependency-free WebGL viewer for OBJ and GLB (with base colour textures).
let pop;
function hidePop() { pop?.stop?.(); pop?.remove(); pop = null; }
function hover(el, fill) {
  let timer;
  el.onpointerenter = e => {
    if (e.pointerType !== 'mouse') return;
    timer = setTimeout(() => {
      hidePop(); if (!el.isConnected) return;
      pop = h('div', { className: 'pop' }); document.body.append(pop);
      const r = el.getBoundingClientRect(), side = Math.min(420, innerWidth - 24, innerHeight - 24);
      pop.style.left = Math.max(12, Math.min(r.right + 12, innerWidth - side - 12)) + 'px';
      pop.style.top = Math.max(12, Math.min(r.top - side / 3, innerHeight - side - 12)) + 'px';
      pop.style.width = pop.style.height = side + 'px';
      fill(pop);
    }, 250);
  };
  el.onpointerleave = el.onpointerdown = () => { clearTimeout(timer); hidePop(); };
  return el;
}
function modal(title, content, onClose) {
  hidePop();
  const d = h('dialog', { className: 'lightbox' }, h('div', { className: 'bar' }, h('b', { textContent: title }),
    h('button', { className: 'quiet close', textContent: '✕', ariaLabel: 'Close preview', onclick: () => d.close() })), content);
  d.onclick = e => { if (e.target === d) d.close(); };
  d.onclose = () => { d.remove(); onClose?.(); };
  document.body.append(d); d.showModal();
}
function preview(url, f) {
  if (/\.(png|jpe?g|gif|webp|bmp)$/i.test(f.name) && f.size < 15e6)
    return hover(h('a', { href: url, onclick: e => { e.preventDefault(); modal(f.name, h('img', { src: url, alt: f.name })); } }, h('img', { src: url, className: 'thumb', loading: 'lazy', alt: f.name })),
      box => box.append(h('img', { src: url, alt: f.name })));
  if (!/\.(obj|glb)$/i.test(f.name) || f.size >= 6e7) return false;
  return hover(h('button', { className: 'thumb quiet', textContent: '3D', ariaLabel: 'Preview ' + f.name, onclick: () => view3d(url, f.name).catch(e => alert(e.message)) }),
    box => { const c = h('canvas', { width: 600, height: 600 }); box.append(c);
      spin(c, url, f.name).then(stop => { if (box.isConnected) box.stop = stop; else stop(); }).catch(e => { box.textContent = e.message; }); });
}
function parseObj(text) {
  const v = [], tris = [];
  for (const line of text.split('\n')) {
    const p = line.trim().split(/\s+/);
    if (p[0] === 'v') v.push([+p[1], +p[2], +p[3]]);
    else if (p[0] === 'f') {
      const ids = p.slice(1).map(s => { const n = parseInt(s); return n < 0 ? v.length + n : n - 1; });
      for (let i = 2; i < ids.length; i++) tris.push([v[ids[0]], v[ids[i - 1]], v[ids[i]]]);
    }
  }
  return tris;
}
function parseGlb(buf) {
  const d = new DataView(buf), len = d.getUint32(12, true);
  const g = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, len))), bin = 28 + len, parts = [];
  const read = i => {
    const a = g.accessors[i], b = g.bufferViews[a.bufferView], n = { SCALAR: 1, VEC2: 2, VEC3: 3 }[a.type];
    const [bytes, get, max] = { 5121: [1, 'getUint8', 255], 5123: [2, 'getUint16', 65535], 5125: [4, 'getUint32'], 5126: [4, 'getFloat32'] }[a.componentType];
    const at = bin + (b.byteOffset || 0) + (a.byteOffset || 0), step = b.byteStride || n * bytes;
    return Array.from({ length: a.count }, (_, k) => Array.from({ length: n }, (_, j) => d[get](at + k * step + j * bytes, true) / (a.normalized ? max : 1)));
  };
  const apply = (p, node) => {
    let [x, y, z] = p;
    const m = node.matrix;
    if (m) return [0, 1, 2].map(i => m[i] * x + m[i + 4] * y + m[i + 8] * z + m[i + 12]);
    const s = node.scale || [1, 1, 1], [a, b, c, w] = node.rotation || [0, 0, 0, 1], t = node.translation || [0, 0, 0];
    x *= s[0]; y *= s[1]; z *= s[2];
    const u = 2 * (b * z - c * y), v = 2 * (c * x - a * z), q = 2 * (a * y - b * x);
    return [x + w * u + b * q - c * v + t[0], y + w * v + c * u - a * q + t[1], z + w * q + a * v - b * u + t[2]];
  };
  const picture = mat => {
    const tex = g.textures?.[mat?.pbrMetallicRoughness?.baseColorTexture?.index];
    const img = g.images?.[tex?.extensions?.EXT_texture_webp?.source ?? tex?.source], b = g.bufferViews[img?.bufferView];
    return b && new Blob([new Uint8Array(buf, bin + (b.byteOffset || 0), b.byteLength)], { type: img.mimeType });
  };
  const walk = (i, chain) => {
    const node = g.nodes[i], up = [node, ...chain];
    for (const p of g.meshes?.[node.mesh]?.primitives || []) {
      if ((p.mode ?? 4) !== 4) continue;
      const mat = g.materials?.[p.material];
      const pts = read(p.attributes.POSITION).map(v => up.reduce(apply, v));
      const uv = p.attributes.TEXCOORD_0 === undefined ? null : read(p.attributes.TEXCOORD_0);
      const ids = p.indices === undefined ? pts.map((_, k) => k) : read(p.indices).map(a => a[0]);
      parts.push({ pos: ids.flatMap(k => pts[k]), uv: ids.flatMap(k => uv ? uv[k] : [0, 0]),
        color: mat?.pbrMetallicRoughness?.baseColorFactor || [.85, .82, .78, 1], image: uv && picture(mat) });
    }
    for (const c of node.children || []) walk(c, up);
  };
  for (const i of g.scenes[g.scene || 0].nodes) walk(i, []);
  return parts;
}
const models = new Map();
async function load(url, name) {
  if (models.has(url)) return models.get(url);
  const r = await fetch(url);
  if (!r.ok) throw new Error('Could not load the model');
  let parts;
  if (/\.obj$/i.test(name)) {
    const tris = parseObj(await r.text());
    parts = [{ pos: tris.flat(2), uv: new Array(tris.length * 6).fill(0), color: [.85, .82, .78, 1] }];
  } else parts = parseGlb(await r.arrayBuffer());
  const lo = [1e30, 1e30, 1e30], hi = [-1e30, -1e30, -1e30];
  for (const p of parts) for (let i = 0; i < p.pos.length; i++) { lo[i % 3] = Math.min(lo[i % 3], p.pos[i]); hi[i % 3] = Math.max(hi[i % 3], p.pos[i]); }
  if (lo[0] > hi[0]) throw new Error('No viewable shapes (compressed models are not supported)');
  const model = { parts, mid: lo.map((n, i) => (n + hi[i]) / 2), span: Math.max(...hi.map((n, i) => n - lo[i])) || 1 };
  models.clear(); models.set(url, model);
  return model;
}
async function renderer(c, url, name) {
  const { parts, mid, span } = await load(url, name), gl = c.getContext('webgl2');
  if (!gl) throw new Error('3D preview needs WebGL');
  const prog = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, `#version 300 es
    in vec3 p; in vec2 t; uniform vec3 mid; uniform float span, yaw, pitch, zoom; out vec2 uv; out vec3 at;
    void main() { vec3 v = (p - mid) / span; float a = cos(yaw), b = sin(yaw), c = cos(pitch), d = sin(pitch);
      v = vec3(v.x * a + v.z * b, v.y, v.z * a - v.x * b); v = vec3(v.x, v.y * c - v.z * d, v.y * d + v.z * c);
      at = v; uv = t; gl_Position = vec4(v.xy * zoom, -v.z * .5, 1); }`], [gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float; in vec2 uv; in vec3 at; uniform sampler2D tex; uniform vec4 color; out vec4 o;
    void main() { vec3 n = normalize(cross(dFdx(at), dFdy(at))); vec4 s = texture(tex, uv);
      o = vec4(s.rgb * pow(color.rgb, vec3(.4545)) * (.45 + .65 * abs(n.z)), 1); }`]]) {
    const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh); gl.attachShader(prog, sh);
  }
  gl.linkProgram(prog); gl.useProgram(prog); gl.enable(gl.DEPTH_TEST);
  const U = n => gl.getUniformLocation(prog, n);
  gl.uniform3fv(U('mid'), mid); gl.uniform1f(U('span'), span);
  const meshes = [];
  for (const part of parts) {
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    for (const [attr, data, n] of [['p', part.pos, 3], ['t', part.uv, 2]]) {
      const i = gl.getAttribLocation(prog, attr);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 0, 0);
    }
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    const img = part.image && await createImageBitmap(part.image).catch(() => null);
    if (img) { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img); gl.generateMipmap(gl.TEXTURE_2D); }
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    meshes.push({ vao, tex, color: part.color, count: part.pos.length / 3 });
  }
  const draw = (yaw, pitch, zoom) => {
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniform1f(U('yaw'), yaw); gl.uniform1f(U('pitch'), pitch); gl.uniform1f(U('zoom'), zoom);
    for (const m of meshes) { gl.bindVertexArray(m.vao); gl.bindTexture(gl.TEXTURE_2D, m.tex); gl.uniform4fv(U('color'), m.color); gl.drawArrays(gl.TRIANGLES, 0, m.count); }
  };
  draw.free = () => gl.getExtension('WEBGL_lose_context')?.loseContext();
  return draw;
}
async function spin(c, url, name) {
  const draw = await renderer(c, url, name);
  let frame;
  (function turn(t) { draw((t || 0) / 1200, .35, 1.5); frame = requestAnimationFrame(turn); })();
  return () => { cancelAnimationFrame(frame); draw.free(); };
}
async function view3d(url, name) {
  hidePop();
  const c = h('canvas', { width: 800, height: 800 }), draw = await renderer(c, url, name);
  let yaw = .6, pitch = .35, zoom = 1.5, last;
  const redraw = () => requestAnimationFrame(() => draw(yaw, pitch, zoom));
  c.onpointerdown = e => { last = e; c.setPointerCapture(e.pointerId); };
  c.onpointerup = c.onpointercancel = () => { last = null; };
  c.onpointermove = e => { if (!last) return; yaw += (e.clientX - last.clientX) / 120; pitch += (e.clientY - last.clientY) / 120; last = e; redraw(); };
  c.onwheel = e => { e.preventDefault(); zoom *= e.deltaY < 0 ? 1.1 : .9; redraw(); };
  modal(name + ' (drag to turn, scroll to zoom)', c, () => draw.free());
  redraw();
}
function binSection(items, base, done) {
  const act = async (id, action) => { await post(base + id, { action }); done(); };
  return section('Recycle bin', h('small', { textContent: items.length ? 'Deleted files are removed for good after 30 days.' : 'The bin is empty.' }),
    ...items.map(i => row(i.name, h('small', { textContent: `${i.box === 'shared' ? 'Shared' : 'Private'}, ${size(i.size)}, deleted ${new Date(i.at).toLocaleDateString()}` }),
      btn('Restore', () => act(i.id, 'restore')), btn('Delete forever', async () => { if (confirm('Delete ' + i.name + ' for good?')) await act(i.id, 'purge'); }))));
}
