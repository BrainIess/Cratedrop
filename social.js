'use strict';
// Sharing from a user's own storage to people, groups or everyone. Nothing is copied.
const fs = require('fs'), path = require('path');
module.exports = (app, { db, fail, me, run, one, all, folder, send, safeName, noteOf, originOf, log, admin, SHARES }) => {
  db.exec('CREATE TABLE IF NOT EXISTS hold(id INTEGER PRIMARY KEY AUTOINCREMENT, who TEXT, name TEXT, size INTEGER, at INTEGER, audience TEXT, kept INTEGER DEFAULT 0)');
  for (const col of ['seen_at INTEGER', 'hide INTEGER DEFAULT 0', 'avatar INTEGER', 'moderator INTEGER DEFAULT 0']) try { db.exec('ALTER TABLE users ADD ' + col); } catch {}
  db.exec(`CREATE TABLE IF NOT EXISTS msgs(id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT, uid INTEGER, who TEXT, text TEXT, gif INTEGER DEFAULT 0, owner INTEGER, ref TEXT, at INTEGER);
    CREATE TABLE IF NOT EXISTS reads(uid INTEGER, channel TEXT, last INTEGER, PRIMARY KEY(uid,channel));
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, val TEXT)`);
  try { db.exec('ALTER TABLE msgs ADD url TEXT'); } catch {}
  const giphyKey = () => db.prepare("SELECT val FROM settings WHERE key='giphy'").get()?.val || '';
  db.exec('CREATE TABLE IF NOT EXISTS notifs(id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER, kind TEXT, text TEXT, owner INTEGER, name TEXT, target TEXT, at INTEGER, seen INTEGER DEFAULT 0)');
  db.exec('CREATE TABLE IF NOT EXISTS activity(owner INTEGER, name TEXT, who TEXT, at INTEGER)');
  const holdDir = path.join(SHARES, '_hold');
  const describe = t => t === 'all' ? 'Everyone' : t[0] === 'g' ? 'group ' + (one('SELECT name FROM groups_ WHERE id=?', Number(t.slice(2)))?.name || '?')
    : one('SELECT name FROM users WHERE id=?', Number(t.slice(2)))?.name || '?';
  db.exec(`CREATE TABLE IF NOT EXISTS groups_(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, admin INTEGER);
    CREATE TABLE IF NOT EXISTS members(gid INTEGER, uid INTEGER, joined INTEGER, invite INTEGER DEFAULT 0, share INTEGER DEFAULT 1, PRIMARY KEY(gid,uid));
    CREATE TABLE IF NOT EXISTS grants_(owner INTEGER, name TEXT, target TEXT, PRIMARY KEY(owner,name,target))`);
  // joined is NULL while an invite is waiting.
  const member = (gid, uid) => one('SELECT * FROM members WHERE gid=? AND uid=? AND joined IS NOT NULL', gid, uid);
  const drop = (gid, uid) => {
    run('DELETE FROM members WHERE gid=? AND uid=?', gid, uid);
    run('DELETE FROM grants_ WHERE owner=? AND target=?', uid, 'g:' + gid);
    if (one('SELECT admin FROM groups_ WHERE id=?', gid)?.admin !== uid) return;
    const next = one('SELECT uid FROM members WHERE gid=? AND joined IS NOT NULL ORDER BY joined LIMIT 1', gid);
    if (next) run('UPDATE groups_ SET admin=? WHERE id=?', next.uid, gid); else destroy(gid);
  };
  const destroy = gid => { purge('channel=?', 'g:' + gid); run('DELETE FROM grants_ WHERE target=?', 'g:' + gid); run('DELETE FROM members WHERE gid=?', gid); run('DELETE FROM groups_ WHERE id=?', gid); };
  const mayOpen = (uid, s) => s.target === 'all' || s.target === 'u:' + uid || (s.target.startsWith('g:') && !!member(Number(s.target.slice(2)), uid));
  const size = (owner, name) => { try { return fs.statSync(path.join(folder(owner), name)).size; } catch { return null; } };

  app.get('/api/social', (req, res) => {
    const u = me(req), people = all("SELECT id,name FROM users WHERE status='active' ORDER BY name");
    const groups = all('SELECT g.id,g.name,g.admin,m.joined,m.invite,m.share FROM groups_ g JOIN members m ON m.gid=g.id WHERE m.uid=?', u.id)
      .map(g => ({ ...g, members: g.joined ? all('SELECT u.id,u.name,m.joined,m.invite,m.share FROM members m JOIN users u ON u.id=m.uid WHERE m.gid=?', g.id) : [] }));
    const label = t => t === 'all' ? 'Everyone' : t[0] === 'g' ? groups.find(g => 'g:' + g.id === t)?.name || 'a group' : people.find(p => 'u:' + p.id === t)?.name || 'someone';
    const mine = {}, shared = new Map();
    for (const s of all('SELECT s.*, u.name AS who FROM grants_ s JOIN users u ON u.id=s.owner WHERE u.status=?', 'active')) {
      if (s.owner === u.id) (mine[s.name] ??= []).push({ target: s.target, label: label(s.target) });
      else if (mayOpen(u.id, s)) {
        const key = s.owner + '/' + s.name, bytes = size(s.owner, s.name);
        if (bytes === null) continue;
        if (!shared.has(key)) shared.set(key, { owner: s.owner, who: s.who, name: s.name, size: bytes, note: noteOf(s.owner, s.name), from: originOf(s.owner, s.name), via: [], to: [] });
        shared.get(key).via.push(label(s.target));
        shared.get(key).to.push(s.target);
      }
    }
    res.json({ people: people.filter(p => p.id !== u.id && visible(u.id, p.id)), groups, mine, shared: [...shared.values()] });
  });
  // Removes access only, never the file. No target means stop sharing it with everyone listed.
  app.post('/api/unshare', (req, res) => {
    const u = me(req), name = safeName(req.body.name), target = String(req.body.target || '');
    if (target) run('DELETE FROM grants_ WHERE owner=? AND name=? AND target=?', u.id, name, target);
    else run('DELETE FROM grants_ WHERE owner=? AND name=?', u.id, name);
    for (const l of listeners) l.write('data: new\n\n');
    res.json({ ok: true });
  });
  app.post('/api/share', (req, res) => {
    const u = me(req), name = safeName(req.body.name);
    if (size(u.id, name) === null) fail(404, 'File not found');
    const targets = [].concat(req.body.targets || []).map(String).filter(t => t === 'all'
      || (/^u:\d+$/.test(t) && one("SELECT 1 AS x FROM users WHERE id=? AND status='active'", Number(t.slice(2))))
      || (/^g:\d+$/.test(t) && member(Number(t.slice(2)), u.id)?.share));
    const before = all('SELECT target FROM grants_ WHERE owner=? AND name=?', u.id, name).map(r => r.target);
    run('DELETE FROM grants_ WHERE owner=? AND name=?', u.id, name);
    const added = targets.filter(t => !before.includes(t));
    for (const t of added) {
      const to = t === 'all' ? all("SELECT id FROM users WHERE status='active'").map(x => x.id)
        : t[0] === 'g' ? all('SELECT uid FROM members WHERE gid=? AND joined IS NOT NULL', Number(t.slice(2))).map(x => x.uid) : [Number(t.slice(2))];
      for (const uid of to) if (uid !== u.id)
        run("INSERT INTO notifs(uid,kind,text,owner,name,target,at) VALUES(?,'file',?,?,?,?,?)", uid,
          `${u.name} shared ${name}${t[0] === 'g' ? ' in ' + describe(t) : ''}`, u.id, name, t, Date.now());
    }
    for (const l of listeners) l.write('data: new\n\n');
    if (added.length) log(u.id, u.name, name, 'shared with ' + added.map(describe).join(', '), size(u.id, name));
    for (const t of targets) run('INSERT OR IGNORE INTO grants_ VALUES(?,?,?)', u.id, name, t);
    res.json({ ok: true });
  });
  app.get('/d/s', (req, res) => {
    const u = me(req), owner = Number(req.query.owner), name = safeName(req.query.name);
    const ok = one("SELECT 1 AS x FROM users WHERE id=? AND status='active'", owner)
      && all('SELECT * FROM grants_ WHERE owner=? AND name=?', owner, name).some(s => mayOpen(u.id, s));
    if (!ok) fail(404, 'This file is not shared with you');
    if (req.query.dl && !req.get('range')) run('INSERT INTO activity VALUES(?,?,?,?)', owner, name, u.name, Date.now());
    send(res, owner, name);
  });
  app.post('/api/groups', (req, res) => {
    const u = me(req), name = String(req.body.name || '').trim().slice(0, 40);
    if (!name) fail(400, 'Enter a group name');
    if (one('SELECT COUNT(*) AS n FROM groups_ WHERE admin=?', u.id).n >= 20) fail(400, 'You have reached 20 groups');
    const gid = Number(run('INSERT INTO groups_(name,admin) VALUES(?,?)', name, u.id).lastInsertRowid);
    run('INSERT INTO members(gid,uid,joined,invite) VALUES(?,?,?,1)', gid, u.id, Date.now());
    res.json({ ok: true });
  });
  app.post('/api/groups/:id', (req, res) => {
    const u = me(req), gid = Number(req.params.id), { action, uid, invite, share } = req.body;
    const g = one('SELECT * FROM groups_ WHERE id=?', gid), row = one('SELECT * FROM members WHERE gid=? AND uid=?', gid, u.id);
    if (!g || !row) fail(404, 'Group not found');
    const boss = g.admin === u.id, need = ok => ok || fail(403, 'You do not have permission for that');
    if (action === 'accept') run('UPDATE members SET joined=? WHERE gid=? AND uid=? AND joined IS NULL', Date.now(), gid, u.id);
    else if (action === 'leave') drop(gid, u.id);
    else if (action === 'invite') { need(row.joined && (boss || row.invite)); need(one("SELECT 1 AS x FROM users WHERE id=? AND status='active'", Number(uid))); run('INSERT OR IGNORE INTO members(gid,uid) VALUES(?,?)', gid, Number(uid)); }
    else {
      need(boss);
      if (action === 'remove' && Number(uid) !== u.id) drop(gid, Number(uid));
      if (action === 'perm') run('UPDATE members SET invite=?, share=? WHERE gid=? AND uid=?', invite ? 1 : 0, share ? 1 : 0, gid, Number(uid));
      if (action === 'admin' && member(gid, Number(uid))) run('UPDATE groups_ SET admin=? WHERE id=?', Number(uid), gid);
      if (action === 'delete') destroy(gid);
    }
    res.json({ ok: true });
  });
  // A saved copy is independent of the original. A hard link avoids using more disk where the drive supports it,
  // which is safe because CrateDrop never rewrites a finished file.
  app.post('/api/save', async (req, res) => {
    const u = me(req), name = safeName(req.body.name), bucket = req.body.box === 'shared';
    const owner = bucket ? one('SELECT uid FROM shared WHERE name=?', name)?.uid : Number(req.body.owner);
    const box = bucket ? 'shared' : owner, bytes = size(box, name);
    if (!bucket && !all('SELECT * FROM grants_ WHERE owner=? AND name=?', owner, name).some(g => mayOpen(u.id, g))) fail(404, 'This file is not shared with you');
    if (bytes === null) fail(404, 'File not found');
    if (owner === u.id) fail(400, 'That file is already yours');
    const mine = folder(u.id);
    fs.mkdirSync(path.join(mine, '.part'), { recursive: true });
    const used = fs.readdirSync(mine, { withFileTypes: true }).filter(f => f.isFile()).reduce((n, f) => n + fs.statSync(path.join(mine, f.name)).size, 0);
    const disk = await fs.promises.statfs(SHARES);
    if (used + bytes > u.quota * 2 ** 30) fail(413, 'Not enough storage allowance');
    if (disk.bavail * disk.bsize - bytes < Number(process.env.MIN_FREE_GB || 20) * 2 ** 30) fail(507, 'The drive is too full');
    const ext = path.extname(name);
    let as = name;
    for (let i = 2; fs.existsSync(path.join(mine, as)); i++) as = safeName(`${path.basename(name, ext)} (${i})${ext}`);
    const from = path.join(folder(box), name), to = path.join(mine, as);
    await fs.promises.link(from, to).catch(() => fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL));
    const uploader = originOf(box, name) || one('SELECT name FROM users WHERE id=?', owner)?.name || 'Deleted user';
    const prior = one('SELECT approver FROM origin WHERE box=? AND name=?', String(box), name)?.approver;
    const fromGroup = !bucket && all('SELECT target FROM grants_ WHERE owner=? AND name=?', owner, name).some(g => g.target.startsWith('g:') && mayOpen(u.id, g));
    const approver = prior || (fromGroup ? owner : null);
    run('INSERT OR REPLACE INTO origin(box,name,uploader,approver,status) VALUES(?,?,?,?,NULL)', String(u.id), as, uploader, approver === u.id ? null : approver);
    run('INSERT OR REPLACE INTO notes VALUES(?,?,?)', String(u.id), as, noteOf(box, name));
    log(u.id, u.name, as, 'saved from ' + uploader, bytes);
    res.json({ name: as });
  });

  // Account deletion: files shared with a group or everyone wait for the admin. There is no time limit.
  async function hold(uid, everything) {
    const who = one('SELECT name FROM users WHERE id=?', uid)?.name || 'Deleted user', found = new Map();
    for (const g of all("SELECT name,target FROM grants_ WHERE owner=? AND (target='all' OR target LIKE 'g:%')", uid)) {
      const key = uid + '/' + g.name;
      if (!found.has(key)) found.set(key, { box: uid, name: g.name, audience: [] });
      found.get(key).audience.push(describe(g.target));
    }
    for (const f of all('SELECT name FROM shared WHERE uid=?', uid)) found.set('shared/' + f.name, { box: 'shared', name: f.name, audience: ['Shared bucket'] });
    if (everything && fs.existsSync(folder(uid)))
      for (const f of fs.readdirSync(folder(uid), { withFileTypes: true }))
        if (f.isFile() && !found.has(uid + '/' + f.name)) found.set(uid + '/' + f.name, { box: uid, name: f.name, audience: ['Private'] });
    fs.mkdirSync(holdDir, { recursive: true });
    for (const f of found.values()) {
      const bytes = size(f.box, f.name);
      if (bytes === null) continue;
      const id = Number(run('INSERT INTO hold(who,name,size,at,audience) VALUES(?,?,?,?,?)', who, f.name, bytes, Date.now(), f.audience.join(', ')).lastInsertRowid);
      await fs.promises.rename(path.join(folder(f.box), f.name), path.join(holdDir, String(id)));
      if (f.box === 'shared') run('DELETE FROM shared WHERE name=?', f.name);
    }
  }
  const held = () => all('SELECT * FROM hold ORDER BY kept, at DESC');
  app.get('/api/admin/hold/:id', admin, (req, res) => {
    const h = one('SELECT * FROM hold WHERE id=?', Number(req.params.id)) || fail(404, 'Not found');
    res.download(path.join(holdDir, String(h.id)), h.name);
  });
  app.post('/api/admin/hold', admin, async (req, res) => {
    for (const id of [].concat(req.body.ids || []).map(Number).filter(Number.isInteger)) {
      if (req.body.action === 'keep') run('UPDATE hold SET kept=1 WHERE id=?', id);
      if (req.body.action === 'delete') { await fs.promises.rm(path.join(holdDir, String(id)), { force: true }); run('DELETE FROM hold WHERE id=?', id); }
    }
    res.json({ ok: true });
  });

  // Chat. Channels: all, g:<group>, d:<low>:<high> (direct), it:<user> (that user and the server owner).
  const gifFile = id => path.join(SHARES, '_chat', id + '.gif'), avatarFile = id => path.join(SHARES, '_avatars', id + '.png');
  function purge(where, ...args) {
    for (const m of all(`SELECT id FROM msgs WHERE gif=1 AND ${where}`, ...args)) fs.rmSync(gifFile(m.id), { force: true });
    run(`DELETE FROM msgs WHERE ${where}`, ...args);
  }
  // Retention in days, set by the admin. 0 keeps messages forever.
  const days = () => Number(one("SELECT val FROM settings WHERE key='retention'")?.val ?? 30);
  const cutoff = () => days() ? Date.now() - days() * 864e5 : 0;
  const expire = () => { if (days()) purge('at<?', cutoff()); };
  setInterval(expire, 36e5).unref();
  const restricted = () => one("SELECT val FROM settings WHERE key='restrict'")?.val === '1';
  function visible(a, b) {
    return !restricted() || !!one('SELECT 1 AS x FROM members x JOIN members y ON x.gid=y.gid WHERE x.uid=? AND y.uid=? AND x.joined IS NOT NULL AND y.joined IS NOT NULL', a, b);
  }
  const dm = (a, b) => `d:${Math.min(a, b)}:${Math.max(a, b)}`;
  function may(u, ch, writing) {
    const [kind, x, y] = String(ch).split(':');
    if (ch === 'all') return true;
    if (kind === 'g') return !!member(Number(x), u.id);
    if (kind === 'it') return Number(x) === u.id;
    if (kind !== 'd' || (Number(x) !== u.id && Number(y) !== u.id)) return false;
    const other = Number(x) === u.id ? Number(y) : Number(x);
    return !writing || (!!one("SELECT 1 AS x FROM users WHERE id=? AND status='active'", other) && visible(u.id, other));
  }
  const moderates = (u, ch) => (ch === 'all' && !!u.moderator) || (ch.startsWith('g:') && !!member(Number(ch.slice(2)), u.id)
    && (!!u.moderator || one('SELECT admin FROM groups_ WHERE id=?', Number(ch.slice(2)))?.admin === u.id));
  const recent = new Map();
  function post(u, ch, fields) {
    if (!may(u, ch, true)) fail(403, 'You cannot post there');
    const times = (recent.get(u.id) || []).filter(t => t > Date.now() - 10000);
    if (times.length >= 8) fail(429, 'Slow down a little');
    recent.set(u.id, [...times, Date.now()]);
    return Number(run('INSERT INTO msgs(channel,uid,who,text,gif,owner,ref,at) VALUES(?,?,?,?,?,?,?,?)', ch, u.id, u.name,
      fields.text || '', fields.gif || 0, fields.owner || null, fields.ref || null, Date.now()).lastInsertRowid);
  }
  // Real time: a content-free nudge over Server-Sent Events. Browsers then fetch what they are allowed to see.
  // Registered before the chat routes so that it sees every change they make.
  const listeners = new Set();
  app.use(['/api/chat', '/api/admin/chat'], (req, res, next) => {
    if (req.method !== 'GET') res.on('finish', () => { if (res.statusCode < 300) for (const l of listeners) l.write('data: new\n\n'); });
    next();
  });
  setInterval(() => { for (const l of listeners) l.write(': ping\n\n'); }, 25000).unref();
  app.get('/api/chat/stream', (req, res) => {
    me(req);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.write('retry: 3000\n\n'); listeners.add(res);
    const end = setTimeout(() => res.end(), 600000); // reconnecting rechecks the session
    res.on('close', () => { listeners.delete(res); clearTimeout(end); });
  });
  app.get('/api/chat', (req, res) => {
    const u = me(req), now = Date.now();
    run('UPDATE users SET seen_at=? WHERE id=?', now, u.id);
    const unread = ch => one('SELECT COUNT(*) AS n FROM msgs WHERE channel=? AND uid<>? AND id>COALESCE((SELECT last FROM reads WHERE uid=? AND channel=?),0)', ch, u.id, u.id, ch).n;
    const channel = (id, title, extra) => ({ id, title, unread: unread(id), ...extra });
    const people = all("SELECT id,name,avatar,hide,seen_at FROM users WHERE status='active' ORDER BY name").filter(p => p.id !== u.id && visible(u.id, p.id));
    res.json({ giphy: giphyKey(), me: { id: u.id, name: u.name, avatar: u.avatar, hide: !!u.hide }, channels: [
      channel('all', 'Everyone'), channel('it:' + u.id, 'Send IT a message'),
      ...all('SELECT g.id,g.name FROM groups_ g JOIN members m ON m.gid=g.id WHERE m.uid=? AND m.joined IS NOT NULL', u.id).map(g => channel('g:' + g.id, 'Group: ' + g.name)),
      ...people.map(p => channel(dm(u.id, p.id), p.name, { person: p.id, avatar: p.avatar, online: !p.hide && now - p.seen_at < 60000 }))] });
  });
  app.get('/api/chat/messages', (req, res) => {
    const u = me(req), ch = String(req.query.channel);
    if (!may(u, ch)) fail(404, 'Chat not found');
    const messages = all('SELECT * FROM (SELECT * FROM msgs WHERE channel=? AND at>? ORDER BY id DESC LIMIT ?) ORDER BY id', ch, cutoff(), Math.min(Number(req.query.limit) || 200, 100000));
    if (messages.length) run('INSERT OR REPLACE INTO reads VALUES(?,?,?)', u.id, ch, messages.at(-1).id);
    res.json({ messages, moderate: moderates(u, ch), days: days() });
  });
  app.post('/api/chat/messages', (req, res) => {
    const u = me(req), ch = String(req.body.channel), text = String(req.body.text || '').trim();
    if (text.length > 1000) fail(400, 'Messages are limited to 1,000 characters');
    const f = req.body.file;
    let owner = null, ref = null;
    if (f) { // only files already shared with this chat
      owner = Number(f.owner); ref = safeName(f.name);
      const [kind, x, y] = ch.split(':');
      const wanted = kind === 'd' ? 'u:' + (Number(x) === owner ? y : x) : ch;
      if (!one('SELECT 1 AS x FROM grants_ WHERE owner=? AND name=? AND target=?', owner, ref, wanted) || (kind === 'd' && ![Number(x), Number(y)].includes(owner)))
        fail(400, 'Share that file with this chat first');
    }
    const url = String(req.body.url || '');
    if (url && !(giphyKey() && url.length < 500 && /^https:\/\/(media\d*|i)\.giphy\.com\/[\w\-\/.]+\.gif(\?[\w=&.%-]*)?$/.test(url))) fail(400, 'That GIF cannot be sent');
    if (!text && !ref && !url) fail(400, 'Type a message');
    const id = post(u, ch, { text, owner, ref });
    if (url) run('UPDATE msgs SET url=? WHERE id=?', url, id);
    res.json({ ok: true });
  });
  async function body(req, max, magic) {
    const parts = []; let n = 0;
    for await (const chunk of req) { if ((n += chunk.length) > max) fail(413, 'That file is too large'); parts.push(chunk); }
    const data = Buffer.concat(parts);
    if (!data.subarray(0, magic.length).equals(Buffer.from(magic, 'latin1'))) fail(400, 'Wrong file type');
    return data;
  }
  app.put('/api/chat/gif', async (req, res) => {
    const u = me(req), ch = String(req.query.channel), data = await body(req, 5 * 1024 * 1024, 'GIF8');
    const id = post(u, ch, { gif: 1 });
    fs.mkdirSync(path.dirname(gifFile(id)), { recursive: true }); fs.writeFileSync(gifFile(id), data);
    res.json({ ok: true });
  });
  app.get('/api/chat/gif/:id', (req, res) => {
    const m = one('SELECT * FROM msgs WHERE id=? AND gif=1', Number(req.params.id));
    if (!m || !(m.channel.startsWith('it:') && isOwner(req)) && !may(me(req), m.channel)) fail(404, 'Not found');
    res.type('gif').sendFile(gifFile(m.id), { dotfiles: 'allow' });
  });
  app.delete('/api/chat/messages/:id', (req, res) => {
    const u = me(req), m = one('SELECT * FROM msgs WHERE id=?', Number(req.params.id));
    if (!m || !may(u, m.channel) || (m.uid !== u.id && !moderates(u, m.channel))) fail(403, 'You cannot delete that');
    purge('id=?', m.id); res.json({ ok: true });
  });
  app.put('/api/avatar', async (req, res) => {
    const u = me(req), data = await body(req, 2 * 1024 * 1024, '\x89PNG');
    fs.mkdirSync(path.dirname(avatarFile(u.id)), { recursive: true }); fs.writeFileSync(avatarFile(u.id), data);
    run('UPDATE users SET avatar=? WHERE id=?', Date.now(), u.id); res.json({ ok: true });
  });
  app.get('/api/avatar/:id', (req, res) => {
    const u = me(req), id = Number(req.params.id);
    if (id !== u.id && !visible(u.id, id)) fail(404, 'Not found');
    res.type('png').sendFile(avatarFile(id), { dotfiles: 'allow' }, err => { if (err && !res.headersSent) res.sendStatus(404); });
  });
  app.post('/api/presence', (req, res) => { run('UPDATE users SET hide=? WHERE id=?', req.body.hide ? 1 : 0, me(req).id); res.json({ ok: true }); });
  // The admin panel only ever reads the IT support threads.
  const isOwner = req => { let ok = false; admin(req, { status: () => ({ json: () => {} }) }, () => { ok = true; }); return ok; };
  app.get('/api/admin/chat', admin, (req, res) => res.json({ giphy: !!giphyKey(), restrict: restricted(),
    users: all("SELECT id,name,moderator FROM users WHERE status='active'"),
    messages: all("SELECT * FROM msgs WHERE channel LIKE 'it:%' AND at>? ORDER BY id", cutoff()), days: days() }));
  app.post('/api/admin/chat', admin, (req, res) => {
    const b = req.body;
    if (b.days !== undefined) {
      if (!Number.isInteger(b.days) || b.days < 0 || b.days > 36500) fail(400, 'Enter a number of days, or 0 to keep forever');
      run("INSERT OR REPLACE INTO settings VALUES('retention',?)", String(b.days));
      expire();
    }
    if (b.giphy !== undefined) {
      const key = String(b.giphy).trim();
      if (key && !/^\w{10,64}$/.test(key)) fail(400, 'That does not look like a GIPHY API key');
      run("INSERT OR REPLACE INTO settings VALUES('giphy',?)", key);
    }
    if (b.restrict !== undefined) run("INSERT OR REPLACE INTO settings VALUES('restrict',?)", b.restrict ? '1' : '0');
    if (b.moderator !== undefined) run('UPDATE users SET moderator=? WHERE id=?', b.moderator ? 1 : 0, Number(b.uid));
    if (b.text) run("INSERT INTO msgs(channel,uid,who,text,at) VALUES(?,0,'IT',?,?)", 'it:' + Number(b.uid), String(b.text).slice(0, 1000), Date.now());
    if (b.remove) purge("id=? AND channel LIKE 'it:%'", Number(b.remove));
    res.json({ ok: true });
  });
  const forgetChat = uid => {
    run("UPDATE msgs SET who='Deleted user' WHERE uid=?", uid);
    run('UPDATE users SET avatar=NULL WHERE id=?', uid);
    fs.rmSync(avatarFile(uid), { force: true });
  };

  // One-off move out of the retired shared bucket: each file goes to its owner and stays shared with everyone.
  // Files whose owner no longer exists go to the holding area. Nothing is deleted.
  (function retireBucket() {
    const old = folder('shared');
    const free = (dir, name) => {
      const ext = path.extname(name);
      let as = name;
      for (let i = 2; fs.existsSync(path.join(dir, as)); i++) as = safeName(`${path.basename(name, ext)} (${i})${ext}`);
      return as;
    };
    const toHold = (file, name, bytes, audience) => {
      fs.mkdirSync(holdDir, { recursive: true });
      const id = Number(run('INSERT INTO hold(who,name,size,at,audience) VALUES(?,?,?,?,?)', 'Unknown user', name, bytes, Date.now(), audience).lastInsertRowid);
      fs.renameSync(file, path.join(holdDir, String(id)));
    };
    const exists = uid => !!one('SELECT 1 AS x FROM users WHERE id=?', uid);
    for (const f of fs.existsSync(old) ? fs.readdirSync(old, { withFileTypes: true }) : []) {
      if (!f.isFile()) continue;
      const uid = one('SELECT uid FROM shared WHERE name=?', f.name)?.uid, from = path.join(old, f.name);
      if (!exists(uid)) toHold(from, f.name, fs.statSync(from).size, 'Shared bucket');
      else {
        fs.mkdirSync(path.join(folder(uid), '.part'), { recursive: true });
        const as = free(folder(uid), f.name);
        fs.renameSync(from, path.join(folder(uid), as));
        for (const table of ['notes', 'meta', 'origin']) run(`UPDATE OR REPLACE ${table} SET box=?, name=? WHERE box='shared' AND name=?`, String(uid), as, f.name);
        run("INSERT OR IGNORE INTO grants_ VALUES(?,?,'all')", uid, as);
      }
      run('DELETE FROM shared WHERE name=?', f.name);
    }
    for (const b of all("SELECT * FROM bin WHERE box='shared'")) {
      const from = path.join(old, '.trash', String(b.id));
      if (!fs.existsSync(from)) run('DELETE FROM bin WHERE id=?', b.id);
      else if (!exists(b.uid)) { toHold(from, b.name, b.size, 'Shared bucket recycle bin'); run('DELETE FROM bin WHERE id=?', b.id); }
      else {
        const trash = path.join(folder(b.uid), '.trash');
        fs.mkdirSync(trash, { recursive: true });
        fs.renameSync(from, path.join(trash, String(b.id)));
        run('UPDATE bin SET box=? WHERE id=?', String(b.uid), b.id);
      }
    }
    run("DELETE FROM folders WHERE box='shared'");
  })();

  // A file notification disappears if the file is unshared or the person loses access.
  app.get('/api/notifications', (req, res) => {
    const u = me(req);
    res.json(all('SELECT * FROM notifs WHERE uid=? AND seen=0 ORDER BY id DESC LIMIT 100', u.id).filter(n => n.kind !== 'file'
      || (mayOpen(u.id, n) && one('SELECT 1 AS x FROM grants_ WHERE owner=? AND name=? AND target=?', n.owner, n.name, n.target))));
  });
  app.post('/api/notifications', (req, res) => {
    const u = me(req);
    if (req.body.all) {
      run('UPDATE notifs SET seen=1 WHERE uid=?', u.id);
      for (const m of all('SELECT channel, MAX(id) AS last FROM msgs GROUP BY channel'))
        if (may(u, m.channel)) run('INSERT OR REPLACE INTO reads VALUES(?,?,?)', u.id, m.channel, m.last);
    } else run('UPDATE notifs SET seen=1 WHERE uid=? AND id=?', u.id, Number(req.body.id));
    res.json({ ok: true });
  });

  app.get('/api/activity', (req, res) => res.json(all('SELECT name,who,at FROM activity WHERE owner=? AND at>? ORDER BY at DESC LIMIT 100', me(req).id, Date.now() - 90 * 864e5)));

  return { hold, held, forgetFile: (owner, name) => run('DELETE FROM grants_ WHERE owner=? AND name=?', owner, name),
    forgetShares: uid => { forgetChat(uid); run('DELETE FROM grants_ WHERE owner=?', uid); },
    forgetUser: uid => { for (const m of all('SELECT gid FROM members WHERE uid=?', uid)) drop(m.gid, uid); run('DELETE FROM grants_ WHERE owner=? OR target=?', uid, 'u:' + uid); } };
};
