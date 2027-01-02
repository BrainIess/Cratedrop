'use strict';
const express = require('express'), bcrypt = require('bcryptjs'), archiver = require('archiver');
const fs = require('fs'), fsp = fs.promises, path = require('path'), crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { DatabaseSync } = require('node:sqlite');

const E = process.env;
if (!E.ADMIN_PASSWORD || E.ADMIN_PASSWORD.length < 10 || !E.SESSION_SECRET || E.SESSION_SECRET.length < 32)
  throw new Error('Set ADMIN_PASSWORD (10+ chars) and SESSION_SECRET (32+ chars) in .env');
const DATA = E.DATA_DIR || '/data', SHARES = path.join(DATA, 'shares');
const QUOTA = Number(E.SHARE_QUOTA_GB || 50) * 2 ** 30;
fs.mkdirSync(SHARES, { recursive: true }); fs.mkdirSync(path.join(DATA, 'db'), { recursive: true });
const db = new DatabaseSync(path.join(DATA, 'db', 'cratedrop.sqlite'));
db.exec(`CREATE TABLE IF NOT EXISTS shares(id TEXT PRIMARY KEY, title TEXT, notes TEXT, pw TEXT,
  expires INTEGER, max INTEGER, downloads INTEGER DEFAULT 0, allow INTEGER, created INTEGER)`);

const app = express();
app.set('trust proxy', Number(E.TRUST_PROXY ?? 1));
app.disable('x-powered-by');
app.use((req, res, next) => {
  if (req.socket.localPort !== Number(E.ADMIN_PORT || 2119)) return next();
  // No proxy sits in front of the admin port, so forwarded headers cannot be trusted.
  delete req.headers['x-forwarded-for']; delete req.headers['x-forwarded-proto']; delete req.headers['x-forwarded-host'];
  next();
});
let giphyOn = () => false;
try { const q = db.prepare("SELECT val FROM settings WHERE key='giphy'"); giphyOn = () => !!q.get()?.val; }
catch { giphyOn = () => { try { return !!db.prepare("SELECT val FROM settings WHERE key='giphy'").get()?.val; } catch { return false; } }; }
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'"
      + (giphyOn() ? "; img-src 'self' https://*.giphy.com; connect-src 'self' https://api.giphy.com" : '') });
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  if (!['GET', 'HEAD'].includes(req.method) && !req.get('x-cratedrop')) return res.sendStatus(403);
  next();
});
app.use(express.json({ limit: '20kb', type: req => req.method !== 'PUT' && !!req.is('application/json') }));
app.locals.listeners = new Set();
let pending = null;
app.locals.nudge = () => { pending ??= setTimeout(() => { pending = null; for (const l of app.locals.listeners) l.write('data: new\n\n'); }, 300); };
app.use(['/api'], (req, res, next) => {
  if (!['GET', 'HEAD'].includes(req.method)) res.on('finish', () => { if (res.statusCode < 300) app.locals.nudge(); });
  next();
});
app.use(express.static(path.join(__dirname, 'public'), { index: false })); // pages are served with preview cards

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const mac = s => crypto.createHmac('sha256', E.SESSION_SECRET).update(s).digest('base64url');
const same = (a, b) => crypto.timingSafeEqual(Buffer.from(mac(a)), Buffer.from(mac(b)));
function grant(req, res, name, scope, hours = 12) {
  const exp = Date.now() + hours * 36e5;
  res.cookie(name, `${exp}.${mac(scope + '|' + exp)}`, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: hours * 36e5 });
}
function has(req, name, scope) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|; )${name}=(\\d+)\\.([\\w-]+)`));
  return !!m && +m[1] > Date.now() && same(m[2], mac(scope + '|' + m[1]));
}
const adminScope = 'admin|' + E.ADMIN_PASSWORD;
const ADMIN_PORT = Number(E.ADMIN_PORT || 2119);
const onAdminPort = req => req.socket.localPort === ADMIN_PORT;
const isAdmin = req => onAdminPort(req) && has(req, 'cd_admin', adminScope);
const admin = (req, res, next) => isAdmin(req) ? next() : res.status(401).json({ error: 'Sign in required' });

const tries = new Map();
function limit(key, max) {
  const now = Date.now(); let t = tries.get(key);
  if (!t || t.until < now) tries.set(key, t = { n: 0, until: now + 15 * 6e4 });
  if (++t.n > max) fail(429, 'Too many attempts. Try again in 15 minutes.');
}
setInterval(() => { for (const [k, t] of tries) if (t.until < Date.now()) tries.delete(k); }, 6e5).unref();

function safeName(n) {
  let s = path.basename(String(n || '').replace(/\\/g, '/')).normalize('NFC')
    .replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/^\.+/, '').replace(/[. ]+$/, '');
  while (Buffer.byteLength(s) > 180) s = s.slice(1);
  return s.replace(/^\.+/, '') || fail(400, 'Invalid file name');
}
const find = id => db.prepare('SELECT * FROM shares WHERE id=?').get(String(id));
const dir = s => path.join(SHARES, s.id);
async function files(s) {
  const out = [];
  for (const f of await fsp.readdir(dir(s), { withFileTypes: true }))
    if (f.isFile() && !f.name.startsWith('.')) out.push({ name: f.name, size: (await fsp.stat(path.join(dir(s), f.name))).size });
  return out;
}
const unlocked = (req, s) => !s.pw || has(req, 'cd_u_' + s.id, 'unlock|' + s.id + s.pw);
function live(req) {
  const s = find(req.params.id);
  if (!s || (s.expires && s.expires < Date.now())) fail(404, 'This link does not exist or has expired.');
  return s;
}

// Standard 6-digit TOTP (RFC 6238), allowing one 30 s step of clock drift.
function totp(code) {
  const bits = [...E.ADMIN_TOTP_SECRET.toUpperCase().replace(/[^A-Z2-7]/g, '')]
    .map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from((bits.match(/.{8}/g) || []).map(b => parseInt(b, 2)));
  return [-1, 0, 1].some(d => {
    const t = Buffer.alloc(8); t.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 3e4) + d));
    const m = crypto.createHmac('sha1', key).update(t).digest();
    return String((m.readUInt32BE(m[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0') === code;
  });
}
app.get(/^\/admin\/?$/i, (req, res, next) => onAdminPort(req) ? next() : res.sendStatus(404));
app.post('/api/login', (req, res) => {
  if (!onAdminPort(req)) fail(404, 'Not found');
  limit('admin|' + req.ip, 8);
  if (!same(String(req.body.password || ''), E.ADMIN_PASSWORD)) fail(401, 'Wrong password');
  if (E.ADMIN_TOTP_SECRET && !totp(String(req.body.code || ''))) fail(401, 'Wrong two-factor code');
  grant(req, res, 'cd_admin', adminScope); res.json({ ok: true });
});
app.post('/api/logout', (req, res) => res.clearCookie('cd_admin').json({ ok: true }));
app.get('/api/shares', admin, async (req, res) => {
  const rows = db.prepare('SELECT * FROM shares ORDER BY created DESC').all();
  res.json(await Promise.all(rows.map(async ({ pw, ...s }) => ({ ...s, locked: !!pw, files: await files(s) }))));
});
app.delete('/api/shares/:id', admin, async (req, res) => {
  const s = find(req.params.id) || fail(404, 'Not found');
  db.prepare('DELETE FROM shares WHERE id=?').run(s.id);
  await fsp.rm(dir(s), { recursive: true, force: true });
  res.json({ ok: true });
});

app.post('/api/s/:id/unlock', async (req, res) => {
  const s = live(req);
  limit(`pw|${s.id}|${req.ip}`, 5); limit('pw|' + s.id, 50);
  if (s.pw && !await bcrypt.compare(String(req.body.password || ''), s.pw)) fail(401, 'Wrong password or PIN');
  grant(req, res, 'cd_u_' + s.id, 'unlock|' + s.id + s.pw); res.json({ ok: true });
});
app.get('/api/s/:id', async (req, res) => {
  const s = live(req);
  if (!unlocked(req, s)) return res.status(401).json({ locked: true });
  res.json({ id: s.id, title: s.title, notes: s.notes, allow: !!s.allow, expires: s.expires,
    left: s.max ? Math.max(0, s.max - s.downloads) : null, files: await files(s) });
});

// One "download" = one visitor session, so resumes, Range requests and multi-file grabs count once.
function countDownload(req, res, s, table = 'shares') {
  const name = 'cd_d_' + s.id, scope = 'dl|' + s.id;
  if (has(req, name, scope)) return;
  if (req.method === 'HEAD') return;
  if (!db.prepare(`UPDATE ${table} SET downloads=downloads+1 WHERE id=? AND (max IS NULL OR downloads<max)`).run(s.id).changes)
    fail(410, 'Download limit reached');
  grant(req, res, name, scope);
}
const gate = req => { const s = live(req); if (!unlocked(req, s)) fail(401, 'Locked. Open the share page first.'); return s; };
app.get('/d/:id/file', async (req, res) => {
  const s = gate(req), name = safeName(req.query.name), full = path.join(dir(s), name);
  await fsp.access(full).catch(() => fail(404, 'File not found'));
  countDownload(req, res, s);
  res.download(full, name, err => { if (err && !res.headersSent) res.sendStatus(err.status || 500); });
});
app.get('/d/:id/zip', async (req, res) => {
  const s = gate(req), list = await files(s);
  if (!list.length) fail(404, 'No files');
  countDownload(req, res, s);
  res.attachment((s.title.replace(/[^\w -]/g, '_') || 'share') + '.zip');
  const zip = archiver('zip', { store: true });
  zip.on('error', () => res.destroy()); res.on('close', () => { if (!res.writableFinished) zip.abort(); });
  zip.pipe(res);
  for (const f of list) zip.file(path.join(dir(s), f.name), { name: f.name });
  zip.finalize();
});

// Resumable upload: GET returns the offset, PUT appends one raw chunk at that offset.
const busy = new Set();
async function target(req) {
  const owner = isAdmin(req), s = owner ? find(req.params.id) || fail(404, 'Not found') : gate(req);
  if (!owner && !s.allow) fail(403, 'Uploads are turned off');
  const name = safeName(req.query.name), size = Number(req.query.size);
  if (!Number.isSafeInteger(size) || size < 0) fail(400, 'Bad size');
  const final = path.join(dir(s), name), part = path.join(dir(s), '.part', `${size}-${name}`);
  const done = await fsp.stat(final).catch(() => null);
  if (done && done.size !== size) fail(409, 'A different file with this name already exists');
  const offset = done ? size : (await fsp.stat(part).catch(() => ({ size: 0 }))).size;
  if (!owner && !done) {
    const parts = await fsp.readdir(path.join(dir(s), '.part'));
    const reserved = parts.reduce((n, p) => n + (p === `${size}-${name}` ? 0 : parseInt(p) || 0), 0);
    const used = (await files(s)).reduce((n, f) => n + f.size, 0);
    if (used + reserved + size > QUOTA) fail(413, 'This share does not have room for that file');
  }
  return { final, part, size, offset, done };
}
app.get('/api/s/:id/upload', async (req, res) => res.json({ offset: (await target(req)).offset }));
app.put('/api/s/:id/upload', async (req, res) => {
  const t = await target(req);
  if (t.done) return res.json({ offset: t.size });
  if (busy.has(t.part)) fail(423, 'Upload already running');
  busy.add(t.part);
  try {
    const at = (await fsp.stat(t.part).catch(() => ({ size: 0 }))).size;
    if (Number(req.query.offset) !== at) return res.status(409).json({ error: 'Offset mismatch', offset: at });
    let got = at;
    await pipeline(req, async function* (src) {
      for await (const c of src) { if ((got += c.length) > t.size) fail(413, 'Too much data'); yield c; }
    }, fs.createWriteStream(t.part, { flags: 'a' }));
    if (got === t.size) await fsp.rename(t.part, t.final);
    res.json({ offset: got });
  } finally { busy.delete(t.part); }
});

require('./users')(app, { db, SHARES, fail, admin, grant, has, limit, safeName, unlocked, countDownload });
app.delete('/api/s/:id/upload', async (req, res) => { await fsp.rm((await target(req)).part, { force: true }); res.json({ ok: true }); });
// Finished files never change, so only new ones are copied. The mirror drops files you delete, so deletion stays real.
const BACKUP = path.join(DATA, 'backups'), stamp = () => path.join(BACKUP, 'last.txt');
let backingUp = false;
const walk = async (dir, at = '') => (await Promise.all((await fsp.readdir(path.join(dir, at), { withFileTypes: true }).catch(() => []))
  .filter(e => e.name !== '.part').map(e => e.isDirectory() ? walk(dir, path.join(at, e.name)) : [path.join(at, e.name)]))).flat();
async function backup() {
  if (backingUp) return;
  backingUp = true;
  try {
    const dbs = path.join(BACKUP, 'db'), copy = path.join(BACKUP, 'files');
    await fsp.mkdir(dbs, { recursive: true });
    const snapshot = path.join(dbs, `cratedrop-${new Date().toISOString().slice(0, 10)}.sqlite`);
    await fsp.rm(snapshot, { force: true });
    db.prepare('VACUUM INTO ?').run(snapshot);
    for (const old of (await fsp.readdir(dbs)).sort().slice(0, -14)) await fsp.rm(path.join(dbs, old));
    const now = await walk(SHARES);
    for (const f of now) {
      const from = await fsp.stat(path.join(SHARES, f)).catch(() => null), to = await fsp.stat(path.join(copy, f)).catch(() => null);
      if (!from || (to && to.size === from.size && Math.abs(to.mtimeMs - from.mtimeMs) < 2000)) continue;
      await fsp.mkdir(path.dirname(path.join(copy, f)), { recursive: true });
      await fsp.copyFile(path.join(SHARES, f), path.join(copy, f));
      await fsp.utimes(path.join(copy, f), from.atime, from.mtime);
    }
    const keep = new Set(now);
    if (now.length) for (const f of await walk(copy)) if (!keep.has(f)) await fsp.rm(path.join(copy, f)); // an empty source never wipes the backup
    await fsp.writeFile(stamp(), `OK ${new Date().toISOString()} ${now.length} files`);
  } catch (e) {
    console.error('Backup failed:', e.message);
    await fsp.writeFile(stamp(), `FAILED ${new Date().toISOString()} ${e.message}`).catch(() => {});
  } finally { backingUp = false; }
}
setInterval(async () => { const s = await fsp.stat(stamp()).catch(() => null); if (!s || Date.now() - s.mtimeMs > 864e5) backup(); }, 36e5).unref();
app.get('/api/admin/backup', admin, async (req, res) => res.json({ running: backingUp, last: await fsp.readFile(stamp(), 'utf8').catch(() => 'Never') }));
app.post('/api/admin/backup', admin, (req, res) => { backup(); res.json({ ok: true }); });
app.get('/s/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.use((err, req, res, next) => {
  if (res.headersSent) return res.destroy();
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Server error' : err.message });
});
const server = app.listen(Number(E.PORT || 8080), () => console.log('CRATE listening'));
server.requestTimeout = 0;
app.listen(ADMIN_PORT, () => console.log('Admin on port ' + ADMIN_PORT)).requestTimeout = 0; // slow links need longer than Node's 5 minute default
