'use strict';
// Optional two-factor sign-in, OpenID Connect sign-in (Google, Microsoft, business/school) and the Windows app download.
const crypto = require('crypto'), fs = require('fs'), path = require('path');
const VERSION = require('./package.json').version;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function totpOk(secret, code) {
  const bits = [...secret].map(c => B32.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
  return [-1, 0, 1].some(d => {
    const t = Buffer.alloc(8); t.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 3e4) + d));
    const m = crypto.createHmac('sha1', key).update(t).digest();
    return String((m.readUInt32BE(m[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0') === code;
  });
}
module.exports = (app, { db, fail, me, run, one, admin, limit, sha, random, hashPw, bcrypt, mailer, session }) => {
  for (const col of ['totp TEXT', 'mfa TEXT', 'recovery TEXT']) try { db.exec('ALTER TABLE users ADD ' + col); } catch {}
  db.exec('CREATE TABLE IF NOT EXISTS ids(provider TEXT, sub TEXT, uid INTEGER, PRIMARY KEY(provider,sub)); CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, val TEXT)');
  const base = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
  const setting = k => one('SELECT val FROM settings WHERE key=?', k)?.val || '';
  const save = (k, v) => run('INSERT OR REPLACE INTO settings VALUES(?,?)', k, v);
  const codes = new Map(), pending = new Map();
  function emailCode(u) {
    if (!mailer || !u.email || !u.verified) fail(400, 'Add and confirm an email first');
    const code = String(crypto.randomInt(1e6)).padStart(6, '0');
    codes.set(u.id, { hash: sha(code), until: Date.now() + 6e5 });
    mailer.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to: u.email, subject: 'Your CRATE sign-in code', text: `${code}\n\nExpires in 10 minutes.` })
      .catch(e => console.error('Email failed:', e.message));
  }
  function verify(u, code) {
    code = String(code || '').replace(/\s/g, '').toLowerCase();
    const sent = codes.get(u.id);
    if (u.mfa === 'app' && totpOk(u.totp, code)) return true;
    if (u.mfa === 'email' && sent && sent.until > Date.now() && sent.hash === sha(code)) return codes.delete(u.id);
    const left = JSON.parse(u.recovery || '[]');
    if (!left.includes(sha(code))) return false;
    run('UPDATE users SET recovery=? WHERE id=?', JSON.stringify(left.filter(h => h !== sha(code))), u.id);
    return true;
  }
  // Returns null when sign-in may continue, or tells the browser to ask for a code.
  function step(u, code) {
    if (!u.mfa) return null;
    if (!code) { if (u.mfa === 'email') emailCode(u); return { mfa: u.mfa }; }
    limit('mfa|' + u.id, 8);
    if (!verify(u, code)) fail(401, 'Wrong code');
    return null;
  }
  const enable = (u, mfa) => {
    const list = Array.from({ length: 8 }, () => crypto.randomBytes(5).toString('hex'));
    run('UPDATE users SET mfa=?, recovery=? WHERE id=?', mfa, JSON.stringify(list.map(sha)), u.id);
    return { recovery: list };
  };
  app.post('/api/2fa', async (req, res) => {
    const u = me(req), b = req.body;
    if (b.action === 'status') return res.json({ mfa: u.mfa });
    limit('2fa|' + u.id, 12);
    if (!await bcrypt.compare(String(b.password || ''), u.pw)) fail(403, 'Wrong password');
    if (b.action === 'off') { run('UPDATE users SET mfa=NULL, totp=NULL, recovery=NULL WHERE id=?', u.id); return res.json({ ok: true }); }
    if (u.mfa) fail(400, 'Turn two-factor off first');
    if (b.action === 'app') {
      const secret = [...crypto.randomBytes(32)].map(n => B32[n % 32]).join('');
      run('UPDATE users SET totp=? WHERE id=?', secret, u.id);
      return res.json({ secret });
    }
    if (b.action === 'email') { emailCode(u); return res.json({ sent: true }); }
    const code = String(b.code || '').trim(), sent = codes.get(u.id);
    if (b.type === 'app' && u.totp && totpOk(u.totp, code)) return res.json(enable(u, 'app'));
    if (b.type === 'email' && sent && sent.until > Date.now() && sent.hash === sha(code)) return res.json(enable(u, 'email'));
    fail(400, 'Wrong code');
  });
  app.post('/api/admin/reset2fa', admin, (req, res) => { run('UPDATE users SET mfa=NULL, totp=NULL, recovery=NULL WHERE id=?', Number(req.body.uid)); res.json({ ok: true }); });

  const config = () => JSON.parse(setting('oauth') || '{}');
  function provider(id) {
    const p = config()[id];
    if (!base || !p?.id || !p.secret) return null;
    if (id === 'google') return { ...p, label: 'Google', issuer: 'https://accounts.google.com' };
    if (id === 'microsoft') return { ...p, label: 'Microsoft', issuer: `https://login.microsoftonline.com/${p.tenant || 'common'}/v2.0` };
    return id === 'domain' && /^https:\/\/|^http:\/\/127\.0\.0\.1/.test(p.issuer) ? { ...p, label: p.label || 'work or school account' } : null;
  }
  const discover = async p => (await fetch(p.issuer.replace(/\/$/, '') + '/.well-known/openid-configuration')).json();
  app.get('/api/providers', (req, res) => res.json(['google', 'microsoft', 'domain'].filter(provider).map(id => ({ id, label: provider(id).label }))));
  app.get('/auth/:p/start', async (req, res) => {
    limit('oauth|' + req.ip, 30);
    const p = provider(req.params.p) || fail(404, 'That sign-in method is off');
    const { mode, invite } = req.query, uid = mode === 'link' ? me(req).id : null;
    const state = random(), nonce = random(), verifier = crypto.randomBytes(32).toString('base64url');
    for (const [k, v] of pending) if (v.until < Date.now()) pending.delete(k);
    pending.set(state, { id: req.params.p, mode, uid, invite: String(invite || ''), nonce, verifier, until: Date.now() + 6e5 });
    res.cookie('cd_oa', state, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 6e5 });
    const doc = await discover(p);
    res.redirect(doc.authorization_endpoint + '?' + new URLSearchParams({ client_id: p.id, redirect_uri: `${base}/auth/${req.params.p}/callback`,
      response_type: 'code', scope: 'openid email profile', state, nonce, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' }));
  });
  const back = (res, msg) => res.redirect('/?msg=' + encodeURIComponent(msg));
  app.get('/auth/:p/callback', async (req, res) => {
    const s = pending.get(String(req.query.state)), id = req.params.p, p = provider(id);
    pending.delete(String(req.query.state));
    if (!p || !s || s.id !== id || s.until < Date.now() || !(req.headers.cookie || '').includes('cd_oa=' + req.query.state) || !req.query.code)
      return back(res, 'Sign-in was cancelled or took too long. Try again.');
    const doc = await discover(p);
    const token = await (await fetch(doc.token_endpoint, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code: String(req.query.code),
      redirect_uri: `${base}/auth/${id}/callback`, client_id: p.id, client_secret: p.secret, code_verifier: s.verifier }) })).json();
    if (!token.id_token) return back(res, 'The provider rejected the sign-in. Check the keys in admin.');
    // The ID token came straight from the provider over TLS, so its claims are checked without a separate signature step.
    const c = JSON.parse(Buffer.from(token.id_token.split('.')[1], 'base64url'));
    const issuer = String(doc.issuer).replace('{tenantid}', c.tid);
    if (c.iss !== issuer || ![].concat(c.aud).includes(p.id) || c.exp * 1000 < Date.now() || c.nonce !== s.nonce || !c.sub) return back(res, 'Sign-in could not be verified.');
    const key = `${id}|${c.iss}`, linked = one('SELECT uid FROM ids WHERE provider=? AND sub=?', key, c.sub);
    if (s.mode === 'link') {
      if (linked && linked.uid !== s.uid) return back(res, 'That account is linked to someone else.');
      run('INSERT OR REPLACE INTO ids VALUES(?,?,?)', key, c.sub, s.uid);
      return back(res, p.label + ' linked.');
    }
    if (s.mode === 'join' && !linked) {
      const hash = await hashPw(random().slice(0, 16) + 'Aa1!');
      const inviter = one('SELECT inviter FROM invites WHERE hash=?', sha(s.invite))?.inviter;
      if (!run('DELETE FROM invites WHERE hash=? AND expires>?', sha(s.invite), Date.now()).changes) return back(res, 'This invite has been used or has expired.');
      const stem = String(c.email || c.preferred_username || 'user').split('@')[0].replace(/[^\w.-]/g, '').slice(0, 20).padEnd(3, '_');
      let name = stem;
      for (let i = 2; one('SELECT 1 AS x FROM users WHERE name=?', name); i++) name = stem + i;
      // Only an address the provider says it verified is trusted, and never to join two accounts together.
      const email = c.email_verified === true && !one('SELECT 1 AS x FROM users WHERE email=?', c.email.toLowerCase()) ? c.email.toLowerCase() : null;
      const uid = Number(run('INSERT INTO users(name,pw,email,verified) VALUES(?,?,?,1)', name, hash, email).lastInsertRowid);
      run('INSERT INTO ids VALUES(?,?,?)', key, c.sub, uid);
      run('UPDATE users SET quota=? WHERE id=?', Number(setting('default_quota') || 20), uid);
      if (inviter) run('UPDATE users SET invited_by=? WHERE id=?', inviter, uid);
      return back(res, `Account ${name} created. You can sign in once it is approved.`);
    }
    const u = linked && one('SELECT * FROM users WHERE id=?', linked.uid);
    if (!u) return back(res, `No CRATE account is linked to that ${p.label} account. Sign in with your password, then link it under the cog.`);
    if (u.status !== 'active') return back(res, u.status === 'pending' ? 'Waiting for approval' : 'Account disabled');
    if (u.mfa) {
      const ticket = random();
      pending.set(ticket, { uid: u.id, until: Date.now() + 6e5 });
      if (u.mfa === 'email') emailCode(u);
      return res.redirect('/mfa/' + ticket);
    }
    session(req, res, u); res.redirect('/');
  });
  app.post('/api/mfa/:ticket', (req, res) => {
    const t = pending.get(req.params.ticket), u = t?.uid && t.until > Date.now() && one('SELECT * FROM users WHERE id=?', t.uid);
    if (!u || u.status !== 'active') fail(410, 'Start the sign-in again');
    if (step(u, req.body.code)) fail(400, 'Enter your code');
    pending.delete(req.params.ticket); session(req, res, u); res.json({ ok: true });
  });
  app.get('/mfa/:t', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
  app.get('/api/links-status', (req, res) => { const u = me(req); res.json(db.prepare('SELECT provider FROM ids WHERE uid=?').all(u.id).map(r => r.provider.split('|')[0])); });
  app.post('/api/unlink', async (req, res) => {
    const u = me(req);
    if (!await bcrypt.compare(String(req.body.password || ''), u.pw)) fail(403, 'Wrong password. Use Forgot password to set one first.');
    run("DELETE FROM ids WHERE uid=? AND provider LIKE ?", u.id, String(req.body.provider) + '|%'); res.json({ ok: true });
  });

  app.get('/api/admin/signin', admin, (req, res) => {
    const c = config();
    for (const k in c) c[k].secret = c[k].secret ? 'saved' : '';
    res.json({ providers: c, redirect: base ? base + '/auth/PROVIDER/callback' : '', appUrl: setting('app_url') || base,
      users: db.prepare('SELECT id,name,mfa FROM users WHERE mfa IS NOT NULL').all() });
  });
  app.post('/api/admin/signin', admin, (req, res) => {
    const b = req.body;
    if (b.appUrl !== undefined) {
      if (b.appUrl && !/^https?:\/\/[^\s]+$/.test(b.appUrl)) fail(400, 'Enter a full address starting with http');
      save('app_url', String(b.appUrl).replace(/\/+$/, ''));
    } else if (['google', 'microsoft', 'domain'].includes(b.provider)) {
      const c = config(), secret = b.secret && b.secret !== 'saved' ? b.secret : c[b.provider]?.secret;
      c[b.provider] = { id: String(b.id || '').trim(), secret, tenant: b.tenant, issuer: b.issuer, label: b.label };
      save('oauth', JSON.stringify(c));
    }
    res.json({ ok: true });
  });

  app.get('/api/app-version', (req, res) => res.json({ version: VERSION }));
  app.get('/app/CRATE.exe', (req, res) => {
    me(req);
    const url = setting('app_url') || base, exe = path.join(__dirname, 'dist', 'CRATE.exe');
    if (!url || !fs.existsSync(exe)) fail(404, 'The admin has not set up the Windows app yet');
    res.attachment('CRATE.exe').send(Buffer.concat([fs.readFileSync(exe), Buffer.from('\nCDURL:' + url)]));
  });
  return { step };
};
