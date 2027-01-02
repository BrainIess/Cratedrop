'use strict';
// Accounts, private folders, the shared bucket and single-file public links.
const fs = require('fs'), fsp = fs.promises, path = require('path'), crypto = require('crypto');
const bcrypt = require('bcryptjs'), { pipeline } = require('stream/promises');
const PROGRAM = /\.(exe|msi|msix|bat|cmd|ps1|vbs|wsf|js|jar|scr|com|reg|lnk|hta|apk|sh)$/i;
const GB = 2 ** 30;

module.exports = (app, c) => {
  const { db, SHARES, fail, admin, grant, has, limit, safeName, unlocked, countDownload } = c;
  db.exec(`CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE COLLATE NOCASE,
    pw TEXT, status TEXT DEFAULT 'pending', quota INTEGER DEFAULT 20, exe INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS invites(hash TEXT PRIMARY KEY, expires INTEGER);
  CREATE TABLE IF NOT EXISTS shared(name TEXT PRIMARY KEY, uid INTEGER, checked INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS links(id TEXT PRIMARY KEY, uid INTEGER, name TEXT, sha TEXT, pw TEXT,
    expires INTEGER, max INTEGER, downloads INTEGER DEFAULT 0)`);
  for (const col of ['email TEXT', 'verified INTEGER DEFAULT 1'])
    try { db.exec('ALTER TABLE users ADD ' + col); } catch {} // already added
  db.exec('CREATE TABLE IF NOT EXISTS tokens(hash TEXT PRIMARY KEY, uid INTEGER, kind TEXT, email TEXT, expires INTEGER)');
  const E = process.env, base = (E.PUBLIC_URL || '').replace(/\/+$/, '');
  const port = Number(E.SMTP_PORT || 587);
  const mailer = E.SMTP_HOST && base && require('nodemailer').createTransport({ host: E.SMTP_HOST, port,
    secure: port === 465, requireTLS: true, auth: { user: E.SMTP_USER, pass: E.SMTP_PASS } });
  if (mailer) {
    const plainSend = mailer.sendMail.bind(mailer), safe = s => String(s).replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);
    const labels = { join: 'Accept invite', reset: 'Set new password', confirm: 'Confirm email', delete: 'Confirm deletion' };
    mailer.sendMail = m => {
      const logo = require('path').join(__dirname, 'public', 'icon-192.png'), hasLogo = require('fs').existsSync(logo);
      const body = String(m.text || '').split(/\n+/).filter(Boolean).map(line => {
        if (/^https?:\/\/\S+$/.test(line)) {
          const label = labels[line.split('/').at(-2)] || 'Open CRATE';
          return `<p style="margin:24px 0"><a href="${safe(line)}" style="background:#d97757;color:#1b1a18;font-weight:bold;text-decoration:none;padding:13px 28px;border-radius:99px;display:inline-block">${label}</a></p><p style="font-size:12px;color:#aaa69b;word-break:break-all">${safe(line)}</p>`;
        }
        if (/^\d{6}$/.test(line)) return `<p style="font-size:34px;letter-spacing:10px;font-weight:bold;color:#d97757;margin:20px 0">${line}</p>`;
        return `<p style="margin:10px 0">${safe(line)}</p>`;
      }).join('');
      const html = `<div style="background:#1b1a18;padding:32px 12px;font-family:Segoe UI,Arial,sans-serif;color:#f0eee6"><table role="presentation" align="center" width="100%" style="max-width:480px;background:#262522;border:1px solid #45423c;border-radius:16px;border-collapse:separate"><tr><td style="padding:28px;text-align:center">
${hasLogo ? '<img src="cid:cratelogo" width="72" height="72" alt="" style="border-radius:14px">' : ''}<div style="font-size:26px;font-weight:bold;letter-spacing:7px;color:#ead7b5;margin-top:10px">CRATE</div><div style="font-size:11px;letter-spacing:2px;color:#aaa69b">SELF-HOSTED FILE STORAGE</div>
<h1 style="font-size:19px;margin:24px 0 8px;color:#f0eee6">${safe(String(m.subject || '').replace(/^CRATE:?\s*/, ''))}</h1>${body}</td></tr></table></div>`;
      return plainSend({ ...m, html, attachments: hasLogo ? [{ filename: 'crate.png', path: logo, cid: 'cratelogo' }] : [] });
    };
  }
  try { db.exec('ALTER TABLE users ADD prefs TEXT'); } catch {}
  db.exec(`CREATE TABLE IF NOT EXISTS notes(box TEXT, name TEXT, note TEXT, PRIMARY KEY(box,name));
    CREATE TABLE IF NOT EXISTS audit(at INTEGER, uid INTEGER, who TEXT, name TEXT, box TEXT, size INTEGER)`);
  const log = (uid, who, name, box, size) => db.prepare('INSERT INTO audit VALUES(?,?,?,?,?,?)').run(Date.now(), uid, who, name, box, size);
  const noteOf = (box, name) => db.prepare('SELECT note FROM notes WHERE box=? AND name=?').get(String(box), name)?.note || '';
  db.exec('CREATE TABLE IF NOT EXISTS meta(box TEXT, name TEXT, folder TEXT, tags TEXT, PRIMARY KEY(box,name))');
  const metaOf = (box, name) => db.prepare('SELECT folder,tags FROM meta WHERE box=? AND name=?').get(String(box), name) || { folder: '', tags: '' };
  db.exec('CREATE TABLE IF NOT EXISTS folders(box TEXT, name TEXT, PRIMARY KEY(box,name))');
  for (const col of ['seen INTEGER', 'prev INTEGER']) try { db.exec('ALTER TABLE users ADD ' + col); } catch {}
  db.exec('CREATE TABLE IF NOT EXISTS bin(id INTEGER PRIMARY KEY AUTOINCREMENT, box TEXT, name TEXT, at INTEGER, uid INTEGER, size INTEGER, note TEXT, folder TEXT, tags TEXT)');
  const binFile = b => path.join(folder(b.box), '.trash', String(b.id));
  async function trash(box, name) {
    const from = path.join(folder(box), name), st = await fsp.stat(from).catch(() => null);
    if (!st) return;
    const uid = box === 'shared' ? one('SELECT uid FROM shared WHERE name=?', name)?.uid ?? 0 : Number(box), m = metaOf(box, name);
    const added = run('INSERT INTO bin(box,name,at,uid,size,note,folder,tags) VALUES(?,?,?,?,?,?,?,?)', String(box), name, Date.now(), uid, st.size, noteOf(box, name), m.folder, m.tags);
    await fsp.mkdir(path.join(folder(box), '.trash'), { recursive: true });
    await fsp.rename(from, binFile({ box: String(box), id: Number(added.lastInsertRowid) }));
  }
  async function binAction(b, action) {
    if (!b) fail(404, 'Not in the bin');
    if (action === 'restore') {
      const to = path.join(folder(b.box), b.name);
      if (fs.existsSync(to)) fail(409, 'A file with that name exists now');
      await fsp.rename(binFile(b), to);
      if (b.box === 'shared') run('INSERT OR REPLACE INTO shared(name,uid) VALUES(?,?)', b.name, b.uid);
      run('INSERT OR REPLACE INTO notes VALUES(?,?,?)', b.box, b.name, b.note);
      run('INSERT OR REPLACE INTO meta VALUES(?,?,?,?)', b.box, b.name, b.folder, b.tags);
    } else await fsp.rm(binFile(b), { force: true });
    run('DELETE FROM bin WHERE id=?', b.id);
  }
  setInterval(async () => {
    for (const b of all('SELECT * FROM bin WHERE at<?', Date.now() - 30 * 864e5)) await binAction(b, 'purge').catch(console.error);
  }, 36e5).unref();
  // Optional alerts to the admin: a Discord webhook and/or an email address.
  function notify(text) {
    const hook = process.env.DISCORD_WEBHOOK, to = process.env.ADMIN_EMAIL;
    if (hook?.startsWith('https://')) fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: text.slice(0, 500), allowed_mentions: { parse: [] } }) }).catch(e => console.error('Discord failed:', e.message));
    if (to && mailer) mailer.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to, subject: 'CRATE alert', text }).catch(e => console.error('Email failed:', e.message));
  }
  let social, auth;
  db.exec('CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, uid INTEGER, agent TEXT, ip TEXT, at INTEGER)');
  const sidOf = req => (req.headers.cookie || '').match(/(?:^|; )cd_sid=([\w-]+)/)?.[1] || '';
  const session = (req, res, u) => {
    const sid = random(), agent = String(req.get('user-agent') || 'Unknown device').slice(0, 200);
    if (one('SELECT 1 AS x FROM sessions WHERE uid=?', u.id) && !one('SELECT 1 AS x FROM sessions WHERE uid=? AND agent=?', u.id, agent))
      run("INSERT INTO notifs(uid,kind,text,at) VALUES(?,'request',?,?)", u.id, 'New sign-in from ' + agent.slice(0, 80), Date.now());
    run('DELETE FROM sessions WHERE at<?', Date.now() - 12 * 36e5);
    run('INSERT INTO sessions VALUES(?,?,?,?,?)', sid, u.id, agent, req.ip, Date.now());
    res.cookie('cd_sid', sid, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 12 * 36e5 });
    grant(req, res, 'cd_user', scope(u) + '|' + sid);
    run('UPDATE users SET prev=seen, seen=? WHERE id=?', Date.now(), u.id);
    res.cookie('cd_uid', String(u.id), { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 12 * 36e5 });
  };
  db.exec('CREATE TABLE IF NOT EXISTS origin(box TEXT, name TEXT, uploader TEXT, PRIMARY KEY(box,name))');
  const originOf = (box, name) => db.prepare('SELECT uploader FROM origin WHERE box=? AND name=?').get(String(box), name)?.uploader || '';
  try { db.exec('ALTER TABLE users ADD dummy INTEGER DEFAULT 0'); } catch {}
  for (const col of ['approver INTEGER', 'status TEXT']) try { db.exec('ALTER TABLE origin ADD ' + col); } catch {}
  try { db.exec('ALTER TABLE links ADD folder TEXT'); } catch {}
  const tell = (uid, text) => db.prepare("INSERT INTO notifs(uid,kind,text,at) VALUES(?,'request',?,?)").run(uid, text, Date.now());
  const blocked = (uid, name) => !!db.prepare("SELECT 1 AS x FROM origin o JOIN users a ON a.id=o.approver WHERE o.box=? AND o.name=? AND IFNULL(o.status,'')<>'approved'").get(String(uid), name);
  db.exec('CREATE TABLE IF NOT EXISTS scans(box TEXT, name TEXT, size INTEGER, mtime INTEGER, result TEXT, PRIMARY KEY(box,name))');
  const scanOf = (box, name) => db.prepare('SELECT result FROM scans WHERE box=? AND name=?').get(String(box), name)?.result || '';
  try { db.exec('ALTER TABLE users ADD staff INTEGER DEFAULT 0'); } catch {}
  for (const q of ['ALTER TABLE invites ADD inviter INTEGER', 'ALTER TABLE users ADD invited_by INTEGER']) try { db.exec(q); } catch {}
  try { db.exec('ALTER TABLE users ADD seen_version TEXT'); } catch {}
  const one = (q, ...a) => db.prepare(q).get(...a), all = (q, ...a) => db.prepare(q).all(...a), run = (q, ...a) => db.prepare(q).run(...a);
  const sha = s => crypto.createHash('sha256').update(s).digest('hex');
  const random = () => crypto.randomBytes(16).toString('base64url');
  const folder = box => box === 'shared' ? path.join(SHARES, '_shared') : path.join(SHARES, '_users', String(box));
  const prepare = box => fs.mkdirSync(path.join(folder(box), '.part'), { recursive: true });
  prepare('shared');
  const stat = p => fsp.stat(p).catch(() => null);
  async function list(box) {
    prepare(box);
    const out = [];
    for (const f of await fsp.readdir(folder(box), { withFileTypes: true }))
      if (f.isFile()) out.push({ name: f.name, note: noteOf(box, f.name), from: originOf(box, f.name), scan: scanOf(box, f.name), ...metaOf(box, f.name), ...await fsp.stat(path.join(folder(box), f.name)).then(s => ({ size: s.size, at: s.mtimeMs })) });
    return out;
  }
  const sharedList = async () => (await list('shared')).map(f => ({ ...f,
    ...one('SELECT uid, checked, u.name AS owner FROM shared s LEFT JOIN users u ON u.id=s.uid WHERE s.name=?', f.name) }));

  const scope = u => `user|${u.id}|${u.pw}`;
  function me(req) {
    const id = (req.headers.cookie || '').match(/(?:^|; )cd_uid=(\d+)/)?.[1];
    const u = id && one('SELECT * FROM users WHERE id=?', Number(id));
    if (!u || u.status !== 'active' || !has(req, 'cd_user', scope(u) + '|' + sidOf(req)) || !one('SELECT 1 AS x FROM sessions WHERE id=? AND uid=?', sidOf(req), u.id)) fail(401, 'Sign in required');
    return u;
  }
  const hashPw = p => {
    p = String(p || '');
    if (p.length < 10 || Buffer.byteLength(p) > 72) fail(400, 'Password must be 10 to 72 characters');
    if (!/[A-Z]/.test(p) || !/[0-9]/.test(p) || !/[^A-Za-z0-9\s]/.test(p))
      fail(400, 'Password needs at least 1 capital letter, 1 number and 1 symbol');
    return bcrypt.hash(p, 12);
  };

  // Emailed links are random, stored hashed, single use and short lived. They are built from PUBLIC_URL only.
  function sendLink(uid, kind, email) {
    const token = random(), reset = kind === 'reset';
    run('DELETE FROM tokens WHERE (uid=? AND kind=?) OR expires<?', uid, kind, Date.now());
    run('INSERT INTO tokens VALUES(?,?,?,?,?)', sha(token), uid, kind, email, Date.now() + (kind === 'confirm' ? 24 : 1) * 36e5);
    mailer.sendMail({ from: E.MAIL_FROM || E.SMTP_USER, to: email,
      subject: 'CRATE: ' + { reset: 'set a new password', confirm: 'confirm your email', delete: 'confirm account deletion' }[kind],
      text: `${base}/${kind}/${token}\n\nThis link works once and expires in ${kind === 'confirm' ? '24 hours' : '1 hour'}. If you did not ask for it, ignore this email.` })
      .catch(err => console.error('Email failed:', err.message));
  }
  const cleanEmail = v => {
    const email = String(v || '').trim().toLowerCase();
    if (email.length > 200 || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email)) fail(400, 'Enter a valid email address');
    return email;
  };
  const taken = (email, uid = 0) => one('SELECT 1 AS x FROM users WHERE email=? AND id<>?', email, uid) && fail(409, 'That email is already in use');
  const take = (token, kind) => {
    const t = one('SELECT * FROM tokens WHERE hash=? AND kind=? AND expires>?', sha(String(token)), kind, Date.now());
    if (!t) fail(410, 'This link has been used or has expired');
    return t;
  };
  app.get('/api/config', (req, res) => res.json({ mail: !!mailer }));
  app.post('/api/forgot', (req, res) => {
    limit('forgot|' + req.ip, 5);
    const email = cleanEmail(req.body.email);
    limit('forgot|' + email, 3);
    const u = mailer && one("SELECT id FROM users WHERE email=? AND verified=1 AND status<>'disabled'", email);
    if (u) sendLink(u.id, 'reset', email);
    res.json({ ok: true }); // same answer whether or not the address exists
  });
  app.post('/api/reset/:token', async (req, res) => {
    limit('reset|' + req.ip, 10);
    if (req.body.password !== req.body.confirm) fail(400, 'Passwords do not match');
    if (String(req.body.password || '').length < 20) fail(400, 'Use at least 20 characters');
    const pw = await hashPw(req.body.password), t = take(req.params.token, 'reset');
    run('UPDATE users SET pw=? WHERE id=?', pw, t.uid);
    run('DELETE FROM tokens WHERE uid=?', t.uid);
    res.json({ ok: true });
  });
  app.post('/api/confirm/:token', (req, res) => {
    limit('confirm|' + req.ip, 10);
    const t = take(req.params.token, 'confirm');
    taken(t.email, t.uid);
    run('UPDATE users SET email=?, verified=1 WHERE id=?', t.email, t.uid);
    run('DELETE FROM tokens WHERE uid=?', t.uid);
    res.json({ ok: true });
  });
  app.post('/api/email', async (req, res) => {
    const u = me(req);
    limit('email|' + u.id, 3);
    if (!await bcrypt.compare(String(req.body.password || ''), u.pw)) fail(403, 'Wrong password');
    if (!mailer) fail(400, 'Email is not set up');
    const email = cleanEmail(req.body.email);
    taken(email, u.id);
    sendLink(u.id, 'confirm', email); // saved only once confirmed
    res.json({ ok: true });
  });

  const record = (uid, who, what) => run("INSERT INTO audit VALUES(?,?,?,?,'invite',0)", Date.now(), uid, who, what);
  const staff = req => { const u = me(req); if (!u.staff) fail(403, 'Only admins can do that'); return u; };
  app.post('/api/staff/invite-link', (req, res) => {
    const u = staff(req), token = random();
    limit('invite|' + u.id, 20);
    run('INSERT INTO invites(hash,expires,inviter) VALUES(?,?,?)', sha(token), Date.now() + 7 * 864e5, u.id);
    record(u.id, u.name, 'Invite link created');
    res.json({ token });
  });
  app.post('/api/staff/approve', (req, res) => {
    const u = staff(req), t = one("SELECT id,name,verified FROM users WHERE id=? AND invited_by=? AND status='pending'", Number(req.body.uid), u.id) || fail(404, 'Not found');
    if (req.body.ok) {
      if (!t.verified) fail(400, 'They have not confirmed their email yet');
      run("UPDATE users SET status='active' WHERE id=?", t.id);
    } else run('DELETE FROM users WHERE id=?', t.id);
    record(u.id, u.name, `${req.body.ok ? 'Approved' : 'Rejected'} ${t.name}`);
    res.json({ ok: true });
  });
  async function emailInvite(raw, uid, who) {
    const site = (process.env.PUBLIC_URL || '').replace(/\/+$/, ''), email = cleanEmail(raw);
    if (!mailer || !site) fail(400, 'Email and PUBLIC_URL need to be set up first');
    const token = random();
    run('INSERT INTO invites(hash,expires,inviter) VALUES(?,?,?)', sha(token), Date.now() + 7 * 864e5, uid || null);
    await mailer.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to: email, subject: `${who} has invited you to join CRATE`,
      text: `${who} has invited you to join CRATE.\n\n${site}/join/${token}\n\nThis link works once and expires in 7 days.` });
    run("INSERT INTO audit VALUES(?,?,?,?,'invite',0)", Date.now(), uid, who, 'Invite sent to ' + email);
  }
  app.post('/api/admin/invite-email', admin, async (req, res) => { await emailInvite(req.body.email, 0, 'IT'); res.json({ ok: true }); });
  app.post('/api/invite-email', async (req, res) => {
    const u = me(req);
    if (!u.staff) fail(403, 'Only admins can invite people');
    limit('invite|' + u.id, 20);
    await emailInvite(req.body.email, u.id, u.name); res.json({ ok: true });
  });
  app.post('/api/invites', admin, (req, res) => {
    const token = random();
    run('INSERT INTO invites(hash,expires) VALUES(?,?)', sha(token), Date.now() + 7 * 864e5);
    record(0, 'IT', 'Invite link created');
    res.json({ token });
  });
  app.post('/api/join/:token', async (req, res) => {
    limit('join|' + req.ip, 10);
    const name = String(req.body.name || '').trim();
    if (!/^[\w.-]{3,24}$/.test(name)) fail(400, 'Username: 3 to 24 letters, numbers, dots or dashes');
    if (req.body.password !== req.body.confirm) fail(400, 'Passwords do not match');
    const pw = await hashPw(req.body.password);
    if (one('SELECT 1 AS x FROM users WHERE name=?', name)) fail(409, 'That username is taken');
    const email = mailer ? cleanEmail(req.body.email) : null;
    if (email) taken(email);
    const inviter = one('SELECT inviter FROM invites WHERE hash=?', sha(req.params.token))?.inviter;
    if (!run('DELETE FROM invites WHERE hash=? AND expires>?', sha(req.params.token), Date.now()).changes)
      fail(410, 'This invite has been used or has expired');
    const added = run('INSERT INTO users(name,pw,email,verified) VALUES(?,?,?,?)', name, pw, email, email ? 0 : 1);
    run('UPDATE users SET quota=? WHERE id=?', Number(one("SELECT val FROM settings WHERE key='default_quota'")?.val || 20), Number(added.lastInsertRowid));
    if (inviter) { run('UPDATE users SET invited_by=? WHERE id=?', inviter, Number(added.lastInsertRowid)); run("INSERT INTO notifs(uid,kind,text,at) VALUES(?,'request',?,?)", inviter, `${name} signed up. Approve them under the cog.`, Date.now()); }
    if (email) sendLink(Number(added.lastInsertRowid), 'confirm', email);
    notify(`CRATE: ${name} signed up and needs approval.`);
    res.json({ ok: true });
  });
  const dummy = bcrypt.hashSync(random(), 12);
  app.post('/api/signin', async (req, res) => {
    const name = String(req.body.name || '').trim();
    limit(`in|${req.ip}`, 20); limit(`in|${req.ip}|${name.toLowerCase()}`, 6);
    const u = one('SELECT * FROM users WHERE name=?', name);
    if (u?.dummy) limit('dummy|' + u.id, 30); // short passwords: cap guesses from all addresses together
    if (!await bcrypt.compare(String(req.body.password || ''), u?.pw || dummy) || !u) fail(401, 'Wrong username or password');
    if (!u.verified && mailer) { sendLink(u.id, 'confirm', u.email); fail(403, 'Confirm your email first. We have sent a new link.'); }
    if (u.status !== 'active') fail(403, u.status === 'pending' ? 'Waiting for approval' : 'Account disabled');
    const step = auth.step(u, req.body.code);
    if (step) return res.json(step);
    session(req, res, u);
    res.json({ ok: true });
  });
  app.get('/api/sessions', (req, res) => { const u = me(req); res.json(all('SELECT id,agent,ip,at FROM sessions WHERE uid=? AND at>? ORDER BY at DESC', u.id, Date.now() - 12 * 36e5).map(x => ({ ...x, current: x.id === sidOf(req) }))); });
  app.post('/api/sessions/end', (req, res) => {
    const u = me(req);
    if (req.body.id) run('DELETE FROM sessions WHERE uid=? AND id=?', u.id, String(req.body.id)); else run('DELETE FROM sessions WHERE uid=?', u.id);
    res.json({ ok: true });
  });
  app.post('/api/signout', (req, res) => (run('DELETE FROM sessions WHERE id=?', sidOf(req)), res) && res.clearCookie('cd_user').clearCookie('cd_uid').json({ ok: true }));
  app.get('/api/me', async (req, res) => {
    const u = me(req);
    const foldersOf = box => all('SELECT name FROM folders WHERE box=?', String(box)).map(f => f.name);
    const approvals = { mine: all('SELECT name,status FROM origin WHERE box=? AND approver IS NOT NULL', String(u.id)),
      requests: all("SELECT o.box, o.name, x.name AS who FROM origin o JOIN users x ON x.id=CAST(o.box AS INTEGER) WHERE o.approver=? AND o.status='pending'", u.id) };
    res.json({ pending: u.staff ? all("SELECT id,name,verified FROM users WHERE invited_by=? AND status='pending'", u.id) : [], staff: !!u.staff, approvals, folders: { me: foldersOf(u.id), shared: foldersOf('shared') }, prefs: JSON.parse(u.prefs || 'null'), email: u.email, mail: !!mailer, id: u.id, name: u.name, quota: u.quota, files: await list(u.id), shared: (await sharedList()).map(f => ({ ...f, isNew: !!u.prev && f.at > u.prev && f.uid !== u.id })),
      sharedQuota: Number(process.env.SHARED_QUOTA_GB || 100), bin: all("SELECT id,box,name,at,size FROM bin WHERE uid=? ORDER BY at DESC", u.id),
      links: all('SELECT id,name,folder,downloads,max,expires FROM links WHERE uid=?', u.id) });
  });

  // Uploads: same offset protocol as version 1.
  const busy = new Set();
  async function target(req) {
    const u = me(req), shared = req.params.box === 'shared', box = shared ? 'shared' : u.id;
    if (shared) fail(410, 'The shared bucket has been replaced. Upload to My files, then press Share.');
    prepare(box);
    const name = safeName(req.query.name), size = Number(req.query.size);
    if (!Number.isSafeInteger(size) || size < 0) fail(400, 'Bad size');
    const parts = path.join(folder(box), '.part'), key = `${u.id}-${size}-${name}`;
    const final = path.join(folder(box), name), part = path.join(parts, key);
    const done = await stat(final), owner = shared && one('SELECT uid FROM shared WHERE name=?', name);
    if ((owner && owner.uid !== u.id) || (done && done.size !== size)) fail(409, 'A file with this name already exists');
    const offset = done ? size : (await stat(part))?.size || 0;
    if (!done) {
      const reserved = (await fsp.readdir(parts)).filter(p => p !== key && (shared || p.startsWith(u.id + '-')))
        .reduce((n, p) => n + Number(p.split('-')[1] || 0), 0);
      const used = (await list(box)).reduce((n, f) => n + f.size, 0);
      const quota = (shared ? Number(process.env.SHARED_QUOTA_GB || 100) : u.quota) * GB;
      if (used + reserved + size > quota) fail(413, 'Not enough storage allowance');
      const disk = await fsp.statfs(SHARES);
      if (disk.bavail * disk.bsize - (size - offset) < Number(process.env.MIN_FREE_GB || 20) * GB) fail(507, 'The drive is too full');
    }
    return { u, shared, name, size, final, part, offset, done };
  }
  app.get('/api/up/:box', async (req, res) => res.json({ offset: (await target(req)).offset }));
  app.put('/api/up/:box', async (req, res) => {
    const t = await target(req);
    if (t.done) return res.json({ offset: t.size });
    if (busy.has(t.final)) fail(423, 'Upload already running');
    busy.add(t.final);
    try {
      if (t.shared) run('INSERT OR IGNORE INTO shared(name,uid) VALUES(?,?)', t.name, t.u.id);
      let got = (await stat(t.part))?.size || 0;
      if (Number(req.query.offset) !== got) return res.status(409).json({ offset: got });
      await pipeline(req, async function* (src) {
        for await (const chunk of src) { if ((got += chunk.length) > t.size) fail(413, 'Too much data'); yield chunk; }
      }, fs.createWriteStream(t.part, { flags: 'a' }));
      if (got === t.size) { await fsp.rename(t.part, t.final); run('DELETE FROM origin WHERE box=? AND name=?', String(t.shared ? 'shared' : t.u.id), t.name); log(t.u.id, t.u.name, t.name, t.shared ? 'shared' : 'private', t.size); if (t.shared) notify(`CRATE: ${t.u.name} added ${t.name} to the shared bucket.`); }
      res.json({ offset: got });
    } finally { busy.delete(t.final); }
  });

  const send = (res, box, name) => scanOf(box, name) === 'infected' ? res.status(403).json({ error: 'Blocked: a virus was detected in this file' }) : res.download(path.join(folder(box), name), name, { dotfiles: 'allow' },
    err => { if (err && !res.headersSent) res.sendStatus(err.status || 500); });
  app.get('/d/box/:box', (req, res) => { const u = me(req); send(res, req.params.box === 'shared' ? 'shared' : u.id, safeName(req.query.name)); });
  async function remove(box, name) {
    await trash(box, name);
    if (box !== 'shared') social.forgetFile(Number(box), name);
    run('DELETE FROM notes WHERE box=? AND name=?', String(box), name);
    run('DELETE FROM meta WHERE box=? AND name=?', String(box), name);
    if (box === 'shared') run('DELETE FROM shared WHERE name=?', name);
    else run('DELETE FROM links WHERE uid=? AND name=? AND folder IS NULL', box, name);
  }
  app.delete('/api/up/:box', async (req, res) => {
    if (req.query.part) { // cancelled upload: discard the partial file
      const t = await target(req);
      await fsp.rm(t.part, { force: true });
      if (t.shared && !t.done) run('DELETE FROM shared WHERE name=? AND uid=?', t.name, t.u.id);
      return res.json({ ok: true });
    }
    const u = me(req), name = safeName(req.query.name), shared = req.params.box === 'shared';
    if (shared && one('SELECT uid FROM shared WHERE name=?', name)?.uid !== u.id) fail(403, 'You can only delete your own uploads');
    await remove(shared ? 'shared' : u.id, name); res.json({ ok: true });
  });

  app.post('/api/approvals', (req, res) => {
    if (String(Number(req.body.box)) === String(req.body.box)) tell(Number(req.body.box), `${me(req).name} ${req.body.ok ? 'approved' : 'declined'} a public link for ${String(req.body.name).slice(0, 200)}`);
    run("UPDATE origin SET status=? WHERE box=? AND name=? AND approver=? AND status='pending'", req.body.ok ? 'approved' : 'denied', String(req.body.box), String(req.body.name), me(req).id);
    res.json({ ok: true });
  });
  const folderFiles = async l => (await list(l.uid)).filter(f => f.folder === l.folder && (l.exe || !PROGRAM.test(f.name)) && !blocked(l.uid, f.name) && f.scan !== 'infected');
  async function folderLink(req, res) {
    const u = me(req), b = req.body, wanted = String(b.folder).slice(0, 60);
    const inside = (await list(u.id)).filter(f => f.folder === wanted);
    if (!inside.length) fail(404, 'That folder is empty');
    if (!u.exe && inside.some(f => PROGRAM.test(f.name))) fail(403, 'This folder holds programs. Ask the admin to allow public program links.');
    const waiting = inside.filter(f => blocked(u.id, f.name));
    if (waiting.length) {
      for (const f of waiting) {
        const o = one('SELECT * FROM origin WHERE box=? AND name=?', String(u.id), f.name);
        if (o.status) continue;
        tell(o.approver, `${u.name} wants a public link for ${f.name}`);
        run("UPDATE origin SET status='pending' WHERE box=? AND name=?", String(u.id), f.name);
      }
      fail(403, 'Some files in this folder need their uploader to approve a public link first. Requests have been sent.');
    }
    const pw = b.password ? String(b.password) : '';
    if (pw && (pw.length < 4 || Buffer.byteLength(pw) > 72)) fail(400, 'Link password must be 4 to 72 characters');
    const id = random();
    run('INSERT INTO links(id,uid,name,folder,pw,expires,max) VALUES(?,?,?,?,?,?,?)', id, u.id, wanted, wanted,
      pw ? await bcrypt.hash(pw, 12) : null, Date.parse(b.expires) || null, Math.max(0, parseInt(b.max) || 0) || null);
    res.json({ id });
  }
  app.post('/api/links', async (req, res) => {
    if (req.body.folder) return folderLink(req, res);
    const u = me(req), b = req.body, name = safeName(b.name), file = path.join(folder(u.id), name);
    if (!await stat(file)) fail(404, 'File not found');
    if (PROGRAM.test(name) && !u.exe) fail(403, 'Ask the admin to allow public program links');
    const pw = b.password ? String(b.password) : '';
    if (pw && (pw.length < 4 || Buffer.byteLength(pw) > 72)) fail(400, 'Link password must be 4 to 72 characters');
    const o = one('SELECT * FROM origin WHERE box=? AND name=?', String(u.id), name);
    if (o?.approver && o.status !== 'approved' && one('SELECT 1 AS x FROM users WHERE id=?', o.approver)) {
      if (o.status === 'denied') fail(403, o.uploader + ' declined a public link for this file');
      if (o.status !== 'pending') tell(o.approver, `${u.name} wants a public link for ${name}`);
      run("UPDATE origin SET status='pending' WHERE box=? AND name=?", String(u.id), name);
      fail(403, `${o.uploader} needs to approve this first. A request has been sent.`);
    }
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    const id = random();
    run('INSERT INTO links(id,uid,name,sha,pw,expires,max) VALUES(?,?,?,?,?,?,?)', id, u.id, name, hash.digest('hex'),
      pw ? await bcrypt.hash(pw, 12) : null, Date.parse(b.expires) || null, Math.max(0, parseInt(b.max) || 0) || null);
    res.json({ id });
  });
  app.delete('/api/links/:id', (req, res) => { run('DELETE FROM links WHERE id=? AND uid=?', req.params.id, me(req).id); res.json({ ok: true }); });
  function link(req) {
    const l = one(`SELECT l.*, u.name AS owner, u.status, u.exe FROM links l JOIN users u ON u.id=l.uid WHERE l.id=?`, req.params.id);
    if (!l || l.status !== 'active' || (l.expires && l.expires < Date.now()) || (!l.folder && PROGRAM.test(l.name) && !l.exe))
      fail(404, 'This link does not exist or has expired.');
    return l;
  }
  app.post('/api/f/:id/unlock', async (req, res) => {
    const l = link(req);
    limit(`pw|${l.id}|${req.ip}`, 5); limit('pw|' + l.id, 50);
    if (l.pw && !await bcrypt.compare(String(req.body.password || ''), l.pw)) fail(401, 'Wrong password');
    grant(req, res, 'cd_u_' + l.id, 'unlock|' + l.id + l.pw); res.json({ ok: true });
  });
  app.get('/api/f/:id', async (req, res) => {
    const l = link(req);
    if (!unlocked(req, l)) return res.status(401).json({ locked: true });
    if (l.folder) return res.json({ name: l.folder, folder: true, owner: l.owner, files: (await folderFiles(l)).map(f => ({ name: f.name, size: f.size, note: f.note })) });
    res.json({ expires: l.expires, note: noteOf(l.uid, l.name), name: l.name, owner: l.owner, sha: l.sha, program: PROGRAM.test(l.name), size: (await stat(path.join(folder(l.uid), l.name)))?.size || 0 });
  });
  app.get('/d/f/:id', async (req, res) => {
    const l = link(req);
    if (!unlocked(req, l)) fail(401, 'Locked. Open the link page first.');
    if (!req.get('range')) run('INSERT INTO activity VALUES(?,?,?,?)', l.uid, req.query.name ? safeName(req.query.name) : l.name, 'Public link', Date.now());
    if (!l.folder) { countDownload(req, res, l, 'links'); return send(res, l.uid, l.name); }
    const inside = await folderFiles(l);
    if (req.query.name) {
      const name = safeName(req.query.name);
      if (!inside.some(f => f.name === name)) fail(404, 'File not found');
      countDownload(req, res, l, 'links'); return send(res, l.uid, name);
    }
    if (!inside.length) fail(404, 'This folder is empty');
    countDownload(req, res, l, 'links');
    const zip = require('archiver')('zip', { store: true });
    res.attachment((l.folder.replace(/[^\w -]/g, '_') || 'folder') + '.zip');
    zip.on('error', () => res.destroy()); res.on('close', () => { if (!res.writableFinished) zip.abort(); });
    zip.pipe(res);
    for (const f of inside) zip.file(path.join(folder(l.uid), f.name), { name: f.name });
    zip.finalize();
  });

  async function wipe(uid) {
    for (const f of all('SELECT name FROM shared WHERE uid=?', uid)) await remove('shared', f.name);
    await fsp.rm(folder(uid), { recursive: true, force: true });
    const parts = path.join(folder('shared'), '.part');
    for (const p of await fsp.readdir(parts)) if (p.startsWith(uid + '-')) await fsp.rm(path.join(parts, p), { force: true });
    run('DELETE FROM notes WHERE box=?', String(uid)); run('DELETE FROM meta WHERE box=?', String(uid)); run('DELETE FROM folders WHERE box=?', String(uid));
    for (const b of all('SELECT * FROM bin WHERE uid=?', uid)) await binAction(b, 'purge'); run('DELETE FROM links WHERE uid=?', uid); run('DELETE FROM tokens WHERE uid=?', uid);
    run("UPDATE audit SET who='deleted user', name='(removed)' WHERE uid=?", uid);
    run('UPDATE users SET email=NULL, verified=1, prefs=NULL WHERE id=?', uid);
    social.forgetShares(uid); run('DELETE FROM origin WHERE box=?', String(uid));
  }
  app.post('/api/note', (req, res) => {
    const u = me(req), name = safeName(req.body.name), shared = req.body.box === 'shared', box = shared ? 'shared' : String(u.id);
    if (shared ? one('SELECT uid FROM shared WHERE name=?', name)?.uid !== u.id : !fs.existsSync(path.join(folder(u.id), name))) fail(403, 'Not your file');
    run('INSERT OR REPLACE INTO notes VALUES(?,?,?)', box, name, String(req.body.note || '').slice(0, 500));
    res.json({ ok: true });
  });
  app.post('/api/folder', (req, res) => {
    const u = me(req), box = req.body.box === 'shared' ? 'shared' : String(u.id), name = String(req.body.name || '').trim().slice(0, 60);
    if (!name) fail(400, 'Enter a folder name');
    if (!req.body.remove) run('INSERT OR IGNORE INTO folders VALUES(?,?)', box, name);
    else if (one('SELECT 1 AS x FROM meta WHERE box=? AND folder=?', box, name)) fail(409, 'Move the files out first');
    else run('DELETE FROM folders WHERE box=? AND name=?', box, name);
    res.json({ ok: true });
  });
  app.post('/api/meta', (req, res) => {
    const u = me(req), b = req.body, shared = b.box === 'shared', box = shared ? 'shared' : String(u.id);
    for (const raw of [].concat(b.names || []).slice(0, 500)) {
      const name = safeName(raw);
      if (shared ? one('SELECT uid FROM shared WHERE name=?', name)?.uid !== u.id : !fs.existsSync(path.join(folder(u.id), name))) continue;
      const m = metaOf(box, name);
      const tags = b.tags === undefined ? m.tags : [...new Set(String(b.tags).toLowerCase().split(',').map(t => t.trim().slice(0, 30)).filter(Boolean))].join(',');
      run('INSERT OR REPLACE INTO meta VALUES(?,?,?,?)', box, name, b.folder === undefined ? m.folder : String(b.folder).trim().slice(0, 60), tags);
    }
    res.json({ ok: true });
  });
  // Sharing a folder: snapshot it into one zip in My files, which then gets an ordinary public link.
  app.post('/api/zipfolder', async (req, res) => {
    const u = me(req), wanted = String(req.body.folder || ''), all_ = await list(u.id);
    const shared = req.body.box === 'shared', from = folder(shared ? 'shared' : u.id); // shared: only your own uploads
    const picked = (shared ? (await sharedList()).filter(f => f.uid === u.id) : all_).filter(f => wanted && f.folder === wanted);
    if (!picked.length) fail(404, 'You have no files of your own in that folder');
    if (!u.exe && picked.some(f => PROGRAM.test(f.name))) fail(403, 'This folder holds programs. Ask the admin to allow public program links.');
    if (picked.some(f => one("SELECT 1 AS x FROM origin WHERE box=? AND name=? AND approver IS NOT NULL AND IFNULL(status,'')<>'approved'", String(u.id), f.name)))
      fail(403, 'This folder has a saved group file that its uploader has not approved for public links');
    const bytes = list_ => list_.reduce((n, f) => n + f.size, 0), disk = await fsp.statfs(SHARES);
    if (bytes(all_) + bytes(picked) > u.quota * GB || disk.bavail * disk.bsize - bytes(picked) < Number(process.env.MIN_FREE_GB || 20) * GB)
      fail(413, 'Not enough space to zip this folder');
    const name = safeName(`${wanted}-${Date.now()}.zip`), tmp = path.join(folder(u.id), '.part', `${u.id}-${bytes(picked)}-${name}`);
    const zip = require('archiver')('zip', { store: true });
    for (const f of picked) zip.file(path.join(from, f.name), { name: f.name });
    zip.finalize();
    await pipeline(zip, fs.createWriteStream(tmp));
    await fsp.rename(tmp, path.join(folder(u.id), name));
    log(u.id, u.name, name, 'private', bytes(picked));
    res.json({ name });
  });
  app.post('/api/prefs', (req, res) => { run('UPDATE users SET prefs=? WHERE id=?', JSON.stringify(req.body).slice(0, 200), me(req).id); res.json({ ok: true }); });
  for (const [route, kind] of [['/api/password', 'reset'], ['/api/delete-account', 'delete']])
    app.post(route, (req, res) => {
      const u = me(req); limit(kind + '|' + u.id, 3);
      if (!mailer || !u.email || !u.verified) fail(400, 'Add and confirm an email first');
      sendLink(u.id, kind, u.email); res.json({ ok: true });
    });
  app.post('/api/delete/:token', async (req, res) => {
    const t = take(req.params.token, 'delete');
    await social.hold(t.uid); await wipe(t.uid); social.forgetUser(t.uid); run('DELETE FROM ids WHERE uid=?', t.uid); run('DELETE FROM users WHERE id=?', t.uid); res.json({ ok: true });
  });
  app.post('/api/wipe', async (req, res) => { await wipe(me(req).id); res.json({ ok: true }); });
  app.get('/api/export', async (req, res) => {
    const u = me(req), zip = require('archiver')('zip', { store: true });
    res.attachment('cratedrop-my-data.zip'); zip.on('error', () => res.destroy()); zip.pipe(res);
    zip.append(JSON.stringify({ name: u.name, email: u.email, preferences: JSON.parse(u.prefs || 'null'),
      links: all('SELECT name,downloads,expires FROM links WHERE uid=?', u.id),
      uploads: all('SELECT at,name,box,size FROM audit WHERE uid=?', u.id),
      notes: [...await list(u.id), ...(await sharedList()).filter(f => f.uid === u.id)].map(f => ({ name: f.name, note: f.note })) }, null, 2), { name: 'account.json' });
    for (const f of await list(u.id)) zip.file(path.join(folder(u.id), f.name), { name: 'private/' + f.name });
    for (const f of all('SELECT name FROM shared WHERE uid=?', u.id))
      if (fs.existsSync(path.join(folder('shared'), f.name))) zip.file(path.join(folder('shared'), f.name), { name: 'shared/' + f.name });
    zip.finalize();
  });

  app.post('/api/bin/:id', async (req, res) => {
    await binAction(one('SELECT * FROM bin WHERE id=? AND uid=?', Number(req.params.id), me(req).id), req.body.action); res.json({ ok: true });
  });
  app.post('/api/admin/bin/:id', admin, async (req, res) => {
    await binAction(one('SELECT * FROM bin WHERE id=?', Number(req.params.id)), req.body.action); res.json({ ok: true });
  });
  app.get('/api/admin', admin, async (req, res) => {
    const users = all('SELECT id,name,status,quota,exe,email,verified,dummy,staff FROM users ORDER BY status DESC, name');
    for (const u of users) {
      const mine = await list(u.id);
      u.used = mine.reduce((n, f) => n + f.size, 0); u.files = mine.filter(f => isShared(u.id, f.name));
    }
    const st = await fsp.statfs(SHARES);
    res.json({ hold: social.held(), holdWarnGB: Number(process.env.HOLD_WARN_GB || 20), disk: { free: st.bavail * st.bsize, total: st.blocks * st.bsize }, bin: [], base: (process.env.PUBLIC_URL || '').replace(/\/+$/, ''), users, shared: await sharedList(),
      links: all('SELECT l.id,l.name,l.downloads,u.name AS owner FROM links l JOIN users u ON u.id=l.uid'),
      audit: all("SELECT at,who,name,box,size FROM audit WHERE box<>'private' ORDER BY at DESC LIMIT 500"),
      old: all('SELECT id,title FROM shares ORDER BY created DESC') });
  });
  app.post('/api/users/:id', admin, async (req, res) => {
    const id = Number(req.params.id), b = req.body;
    if (b.status === 'active' && one('SELECT verified FROM users WHERE id=?', id)?.verified === 0) fail(400, 'They have not confirmed their email yet');
    if (b.staff !== undefined) run('UPDATE users SET staff=? WHERE id=?', b.staff ? 1 : 0, id);
    if (b.staff === false) run('DELETE FROM invites WHERE inviter=?', id);
    if (b.status === 'active') record(0, 'IT', 'Approved ' + one('SELECT name FROM users WHERE id=?', id)?.name);
    if (b.password) run('DELETE FROM tokens WHERE uid=?', id);
    if (['active', 'disabled'].includes(b.status)) run('UPDATE users SET status=? WHERE id=?', b.status, id);
    if (b.status === 'disabled') run('DELETE FROM links WHERE uid=?', id);
    if (b.quota > 0) run('UPDATE users SET quota=? WHERE id=?', Number(b.quota), id);
    if (b.exe !== undefined) run('UPDATE users SET exe=? WHERE id=?', b.exe ? 1 : 0, id);
    if (b.password) run('UPDATE users SET pw=? WHERE id=?', one('SELECT dummy FROM users WHERE id=?', id)?.dummy ? await shortPw(b.password) : await hashPw(b.password), id);
    res.json({ ok: true });
  });
  app.delete('/api/users/:id', admin, async (req, res) => {
    const id = Number(req.params.id), t = one('SELECT status FROM users WHERE id=?', id) || fail(404, 'Not found');
    if (t.status !== 'pending') { await social.hold(id, req.query.files === 'hold'); await wipe(id); social.forgetUser(id); run('DELETE FROM ids WHERE uid=?', id); }
    run('DELETE FROM users WHERE id=?', id); // sessions stop working at once: the account no longer exists
    res.json({ ok: true });
  });
  // Dummy accounts: made only from the admin port, active at once, no email, short password allowed.
  const shortPw = p => {
    p = String(p || '');
    if (p.length < 4 || Buffer.byteLength(p) > 72) fail(400, 'Password must be 4 to 72 characters');
    return bcrypt.hash(p, 12);
  };
  app.post('/api/users', admin, async (req, res) => {
    const name = String(req.body.name || '').trim();
    if (!/^[\w.-]{2,24}$/.test(name)) fail(400, 'Username: 2 to 24 letters, numbers, dots or dashes');
    const pw = await shortPw(req.body.password);
    if (one('SELECT 1 AS x FROM users WHERE name=?', name)) fail(409, 'That username is taken');
    run("INSERT INTO users(name,pw,status,quota,verified,dummy) VALUES(?,?,'active',5,1,1)", name, pw);
    res.json({ ok: true });
  });
  const isShared = (uid, name) => !!db.prepare("SELECT 1 AS x FROM grants_ WHERE owner=? AND name=? AND (target='all' OR target LIKE 'g:%')").get(Number(uid), name);
  const adminBox = (v, name) => isShared(v, safeName(name)) ? String(Number(v)) : fail(403, 'That file is private');
  app.get('/api/admin/file', admin, (req, res) => send(res, adminBox(req.query.box, req.query.name), safeName(req.query.name)));
  app.post('/api/admin/note', admin, (req, res) => {
    run('INSERT OR REPLACE INTO notes VALUES(?,?,?)', adminBox(req.body.box, req.body.name), safeName(req.body.name), String(req.body.note || '').slice(0, 500));
    res.json({ ok: true });
  });
  app.delete('/api/admin/file', admin, async (req, res) => {
    await remove(Number(adminBox(req.query.box, req.query.name)), safeName(req.query.name)); res.json({ ok: true });
  });
  app.post('/api/admin/checked', admin, (req, res) => { run('UPDATE shared SET checked=1 WHERE name=?', String(req.body.name)); res.json({ ok: true }); });
  app.delete('/api/admin/link/:id', admin, (req, res) => { run('DELETE FROM links WHERE id=?', req.params.id); res.json({ ok: true }); });

  social = require('./social')(app, { db, fail, me, run, one, all, folder, send, safeName, noteOf, originOf, log, admin, SHARES, limit });
  auth = require('./auth')(app, { db, fail, me, run, one, admin, limit, sha, random, hashPw, bcrypt, mailer, session });
  // Link preview cards for Discord and other chat apps. They are fetched without signing in, so protected links reveal nothing.
  const esc = s => String(s).replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);
  const human = n => { let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return n.toFixed(i ? 1 : 0) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][i]; };
  app.get(['/', '/f/:id', '/r/:id', '/s/:id', '/join/:id', '/reset/:id', '/confirm/:id', '/delete/:id'], async (req, res) => {
    let title = 'CRATE', text = 'Self-hosted file storage';
    try {
      const kind = req.path.split('/')[1];
      const plain = { reset: ['🔑 Set a new password', 'A one-time link for your CRATE account.'], confirm: ['✉️ Confirm your email', 'A one-time link for your CRATE account.'],
        delete: ['⚠️ Confirm account deletion', 'Only continue if you asked to delete your account.'], '': ['CRATE', 'Private file storage and sharing. Sign in to continue.'] }[kind];
      if (plain) [title, text] = plain;
      else if (kind === 'join') {
        const i = one('SELECT u.name FROM invites i LEFT JOIN users u ON u.id=i.inviter WHERE i.hash=? AND i.expires>?', sha(req.params.id), Date.now());
        title = i ? `📨 ${i.name ? i.name + ' invited you' : 'You are invited'} to join CRATE` : 'CRATE invite';
        text = i ? 'Private file storage and sharing.\n➜ Open to create your account. Single use.' : 'This invite has been used or has expired.';
      } else if (kind === 's') {
        const s = one('SELECT title, pw FROM shares WHERE id=? AND (expires IS NULL OR expires>?)', req.params.id, Date.now());
        if (s) { title = s.pw ? '🔒 Protected files' : '📁 ' + s.title; text = s.pw ? 'Open the link and enter the password.' : 'Files shared with you.\n⬇ Open to download'; }
      } else if (kind === 'r') {
        const r = one('SELECT r.title, u.name FROM requests r JOIN users u ON u.id=r.uid WHERE r.id=? AND r.expires>?', req.params.id, Date.now());
        if (r) { title = r.title; text = `Send files to ${r.name}. Open the link to upload.`; }
      } else {
        const l = link(req), until = l.expires ? ` · Expires ${new Date(l.expires).toISOString().slice(0, 10)}` : '';
        if (l.pw) { title = '🔒 Protected download'; text = 'Open the link and enter the password.'; }
        else if (l.folder) { const f = await folderFiles(l); title = '📁 ' + l.folder; text = `${f.length} files · ${human(f.reduce((n, x) => n + x.size, 0))} · Shared by ${l.owner}${until}\n⬇ Open to download`; }
        else { title = '📦 ' + l.name; text = `${human((await fsp.stat(path.join(folder(l.uid), l.name))).size)} · Shared by ${l.owner}${until}\n⬇ Open to download`; }
      }
    } catch {} // closed or unknown links get the plain card
    const site = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
    const tags = Object.entries({ 'og:site_name': 'CRATE - Self-hosted file storage', 'og:title': title, 'og:description': text, 'og:url': site + req.path, 'og:image': site + '/icon-512.png?v=2' })
      .map(([k, v]) => `<meta property="${k}" content="${esc(v)}">`).join('');
    const html = await fsp.readFile(path.join(__dirname, 'public', 'index.html'), 'utf8');
    res.set('Cache-Control', 'no-cache').type('html').send(html.replace('<title>CRATE</title>', () => `${tags}<title>CRATE</title>`).replace('content="#262624"', 'content="#d97757"'));
  });
  // Releases come from CHANGELOG.md, newest first. Lines about admins or IT are hidden from everyone else.
  const releases = fs.readFileSync(path.join(__dirname, 'CHANGELOG.md'), 'utf8').split(/^## v/m).slice(1).map(block => {
    const [head, ...lines] = block.split(/\r?\n/);
    return { version: head.split(' ')[0], notes: lines.filter(l => l.startsWith('- ')).map(l => l.slice(2)) };
  });
  app.get('/api/whatsnew', (req, res) => {
    const u = me(req), at = releases.findIndex(r => r.version === u.seen_version);
    // Never seen one: people who have used the app before get the latest, brand new people get nothing.
    const missed = at >= 0 ? releases.slice(0, at) : u.prev ? releases.slice(0, 1) : [];
    if (!u.seen_version && !u.prev) run('UPDATE users SET seen_version=? WHERE id=?', releases[0].version, u.id);
    const mine = r => ({ ...r, notes: u.staff ? r.notes : r.notes.filter(n => !/\bIT\b/.test(n) && !/\badmins?\b/i.test(n)) });
    res.json({ announce: one("SELECT val FROM settings WHERE key='announce'")?.val || '', staff: !!u.staff, version: releases[0].version, releases: missed.map(mine).filter(r => r.notes.length) });
  });
  app.post('/api/whatsnew', (req, res) => { run('UPDATE users SET seen_version=? WHERE id=?', releases[0].version, me(req).id); res.json({ ok: true }); });
  app.get('/api/changelog', (req, res) => { if (!me(req).staff) fail(403, 'Only admins can see the change log'); res.json(releases); });
  app.get('/api/admin/changelog', admin, (req, res) => res.json(releases));
  const setting = k => one('SELECT val FROM settings WHERE key=?', k)?.val || '';
  app.get('/api/admin/tools', admin, (req, res) => res.json({ announce: setting('announce'), quota: Number(setting('default_quota') || 20), mail: !!mailer,
    hours: Math.round(process.uptime() / 36e2), node: process.version, users: all("SELECT id,name FROM users WHERE status='active' ORDER BY name") }));
  app.post('/api/admin/tools', admin, async (req, res) => {
    const b = req.body, save = (k, v) => run('INSERT OR REPLACE INTO settings VALUES(?,?)', k, v);
    if (b.announce !== undefined) save('announce', String(b.announce).trim().slice(0, 300));
    if (b.quota > 0) save('default_quota', String(Number(b.quota)));
    if (b.signout) run('DELETE FROM sessions WHERE uid=?', Number(b.signout));
    if (b.testmail) {
      if (!mailer) fail(400, 'Email is not set up');
      await mailer.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to: cleanEmail(b.testmail), subject: 'CRATE test email', text: 'Email from CRATE is working.' });
    }
    res.json({ ok: true });
  });
  app.get('/api/admin/audit.csv', admin, (req, res) => {
    const cell = v => '"' + String(v).replace(/^[=+\-@]/, "'$&").replace(/"/g, '""') + '"';
    res.attachment('crate-audit.csv').send(['When,Who,What,Where,Bytes', ...all("SELECT * FROM audit WHERE box<>'private' ORDER BY at DESC")
      .map(x => [new Date(x.at).toISOString(), x.who, x.name, x.box, x.size].map(cell).join(','))].join('\r\n'));
  });
  app.get(['/admin', '/join/:id', '/f/:id', '/confirm/:id', '/reset/:id', '/delete/:id', '/r/:id'], (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
};
