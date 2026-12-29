'use strict';
const app = document.getElementById('app'), CHUNK = 16 * 1024 * 1024;
const h = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(Boolean)); return e; };
const size = n => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return n.toFixed(i ? 1 : 0) + ' ' + u[i]; };
async function api(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { 'x-cratedrop': '1', ...opts.headers } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || 'Request failed (' + r.status + ')'), { status: r.status, data: d });
  return d;
}
const post = (url, body) => api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

function sendChunk(url, blob, onProgress) {
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url); x.setRequestHeader('x-cratedrop', '1');
    x.upload.onprogress = e => onProgress(e.loaded);
    x.onerror = () => no(new Error('Connection lost'));
    x.onload = () => {
      let d = {}; try { d = JSON.parse(x.responseText); } catch {}
      if (x.status === 200 || (x.status === 409 && d.offset >= 0)) ok(d.offset);
      else no(Object.assign(new Error(d.error || 'Upload failed (' + x.status + ')'), { status: x.status }));
    };
    x.send(blob);
  });
}
async function upload(id, file, list) {
  const bar = h('progress', { max: file.size || 1, value: 0 }), note = h('small');
  list.append(h('div', { className: 'row' }, h('span', { textContent: file.name }), bar, note));
  const url = `${id}?name=${encodeURIComponent(file.name)}&size=${file.size}`;
  for (let fails = 0; ;) {
    try {
      let at = (await api(url)).offset;
      do {
        at = await sendChunk(url + '&offset=' + at, file.slice(at, at + CHUNK), n => { bar.value = at + n; note.textContent = size(at + n) + ' of ' + size(file.size); });
        fails = 0;
      } while (at < file.size);
      bar.value = bar.max; note.textContent = 'Uploaded'; return true;
    } catch (e) {
      const retry = !e.status || e.status === 423 || e.status >= 500;
      if (!retry || ++fails > 8) { note.textContent = e.message + '. Add the same file again to resume.'; return false; }
      note.textContent = 'Retrying…'; await new Promise(r => setTimeout(r, fails * 2000));
    }
  }
}
function dropzone(onFiles) {
  const input = h('input', { type: 'file', multiple: true, hidden: true });
  const zone = h('button', { type: 'button', className: 'drop', textContent: 'Drop files here or click to choose', onclick: () => input.click() });
  input.onchange = () => { onFiles([...input.files]); input.value = ''; };
  zone.ondragover = e => { e.preventDefault(); zone.classList.add('over'); };
  zone.ondragleave = () => zone.classList.remove('over');
  zone.ondrop = e => { e.preventDefault(); zone.classList.remove('over'); onFiles([...e.dataTransfer.files]); };
  return h('div', {}, zone, input);
}
window.ondragover = window.ondrop = e => e.preventDefault();
let uploading = 0;
window.onbeforeunload = e => { if (uploading) e.preventDefault(); };
async function run(id, chosen, list) {
  uploading++; let ok = true;
  for (const f of chosen) ok = await upload(id, f, list) && ok;
  uploading--; return ok;
}
function login(title, label, submit, then) {
  const pw = h('input', { type: 'password', placeholder: label, required: true }), err = h('p', { className: 'err' });
  app.replaceChildren(h('form', { className: 'card', onsubmit: async e => {
    e.preventDefault();
    try { await submit(pw.value); then(); } catch (x) { err.textContent = x.message; }
  } }, h('h1', { textContent: title }), pw, h('button', { textContent: 'Unlock' }), err));
}

async function sharePage(id) {
  let s;
  try { s = await api('/api/s/' + id); } catch (e) {
    if (e.status === 401) return login('This share is locked', 'Password or PIN', password => post(`/api/s/${id}/unlock`, { password }), () => sharePage(id));
    return app.replaceChildren(h('p', { textContent: e.message }));
  }
  const list = h('div');
  app.replaceChildren(h('section', { className: 'card' },
    h('h1', { textContent: s.title }), h('p', { textContent: s.notes }),
    s.left !== null && h('small', { textContent: s.left + ' new visitor downloads left' }),
    s.expires && h('small', { textContent: 'Expires ' + new Date(s.expires).toLocaleString() }),
    ...s.files.map(f => h('div', { className: 'row' }, h('span', { textContent: f.name }), h('small', { textContent: size(f.size) }),
      h('a', { className: 'btn', href: `/d/${id}/file?name=${encodeURIComponent(f.name)}`, textContent: 'Download' }))),
    s.files.length > 1 && h('a', { className: 'btn', href: `/d/${id}/zip`, textContent: 'Download all as zip' }),
    !s.files.length && h('p', { textContent: 'No files yet.' })),
    s.allow && h('section', { className: 'card' }, h('h2', { textContent: 'Add files to this share' }),
      dropzone(async chosen => { if (await run(`/api/s/${id}/upload`, chosen, list)) sharePage(id); }), list));
}

function form(title, fields, label, submit) {
  const err = h('p', { className: 'err' });
  const f = h('form', { className: 'card', onsubmit: async e => {
    e.preventDefault(); err.textContent = '';
    try { await submit(Object.fromEntries(new FormData(f))); } catch (x) { err.textContent = x.message; }
  } }, h('h1', { textContent: title }), ...fields.map(([name, text, type = 'text']) =>
    h('label', {}, text, h('input', { name, type }))), h('button', { textContent: label }), err);
  return f;
}
const del = url => api(url, { method: 'DELETE' });
const btn = (text, fn, className = 'quiet') => h('button', { textContent: text, className, onclick: async () => { try { await fn(); } catch (e) { alert(e.message); } } });
const row = (text, ...kids) => h('div', { className: 'row' }, h('span', { textContent: text }), ...kids);
const section = (title, ...kids) => h('section', { className: 'card' }, h('h2', { textContent: title }), ...kids);
const copy = url => btn('Copy link', async () => prompt('Copy this link', url));

async function home() {
  let me;
  try { me = await api('/api/me'); } catch (e) {
    return app.replaceChildren(form('Sign in', [['name', 'Username'], ['password', 'Password', 'password']], 'Sign in',
      async v => { await post('/api/signin', v); home(); }), btn('Forgot password?', async () => forgot()));
  }
  const files = (box, list) => {
    const progress = h('div'), q = f => 'name=' + encodeURIComponent(f.name);
    return [...list.map(f => row(f.name,
      h('small', { textContent: size(f.size) + (box === 'shared' ? ` from ${f.owner || 'unknown'}${f.checked ? '' : ', not scanned'}` : '') }),
      h('a', { className: 'btn', href: `/d/box/${box}?${q(f)}`, textContent: 'Download' }),
      box === 'me' && btn('Share', async () => share(f.name)),
      (box === 'me' || f.uid === me.id) && btn('Delete', async () => { if (confirm('Delete ' + f.name + '?')) { await del(`/api/up/${box}?${q(f)}`); home(); } }))),
      dropzone(async chosen => { if (await run('/api/up/' + box, chosen, progress)) home(); }), progress];
  };
  const panel = h('div');
  const share = name => {
    panel.replaceChildren(form('Share ' + name, [['password', 'Password (optional)', 'password'], ['expires', 'Expires (optional)', 'datetime-local'], ['max', 'Max downloads (optional)', 'number']],
      'Create public link', async v => {
        if (v.expires) v.expires = new Date(v.expires).toISOString();
        panel.textContent = 'Creating the link. Large files take a while.';
        try { await post('/api/links', { ...v, name }); } catch (e) { alert(e.message); }
        home();
      }));
    panel.scrollIntoView();
  };
  const used = me.files.reduce((n, f) => n + f.size, 0);
  app.replaceChildren(
    row(`${me.name}: ${size(used)} of ${me.quota} GB used`, me.mail && btn(me.email || 'Add email for resets', async () => {
      const email = prompt('Email address', me.email || '');
      if (email) { await post('/api/email', { email }); alert('Check your email to confirm it.'); }
    }), btn('Sign out', async () => { await post('/api/signout'); home(); })), panel,
    section('My files', ...files('me', me.files)),
    section('My public links', ...me.links.map(l => row(l.name, h('small', { textContent: `${l.downloads}${l.max ? ' of ' + l.max : ''} downloads` }),
      copy(location.origin + '/f/' + l.id), btn('Revoke', async () => { await del('/api/links/' + l.id); home(); })))),
    section('Shared bucket', ...files('shared', me.shared)));
}

async function adminPage() {
  let d;
  try { d = await api('/api/admin'); } catch (e) {
    return app.replaceChildren(form('Admin sign in', [['password', 'Admin password', 'password'], ['code', 'Two-factor code (if set up)']], 'Sign in',
      async v => { await post('/api/login', v); adminPage(); }));
  }
  const act = async p => { await p; adminPage(); };
  const set = (u, body) => act(post('/api/users/' + u.id, body));
  const fileRow = (box, f, label) => row(label, h('small', { textContent: size(f.size) }),
    box === 'shared' && !f.checked && btn('Mark scanned', () => act(post('/api/admin/checked', { name: f.name }))),
    btn('Delete', async () => { if (confirm('Delete ' + f.name + '?')) await act(del(`/api/admin/file?box=${box}&name=${encodeURIComponent(f.name)}`)); }));
  const invite = h('p');
  app.replaceChildren(
    section('Invite someone', btn('Create invite link', async () => {
      const url = (d.base || location.origin) + '/join/' + (await post('/api/invites')).token;
      invite.textContent = url;
      prompt('Single use, expires in 7 days', url);
    }, ''), invite),
    ...d.users.map(u => section(`${u.name} (${u.status})`,
      u.email && h('small', { textContent: u.email + (u.verified ? '' : ', not confirmed') }),
      h('div', { className: 'row' },
        btn(u.status === 'active' ? 'Disable' : 'Approve', () => set(u, { status: u.status === 'active' ? 'disabled' : 'active' }), ''),
        u.status === 'pending' && btn('Reject', () => act(del('/api/users/' + u.id))),
        btn(`Limit: ${u.quota} GB`, async () => { const quota = Number(prompt('Storage limit in GB', u.quota)); if (quota > 0) await set(u, { quota }); }),
        btn(u.exe ? 'Program links: allowed' : 'Program links: blocked', () => set(u, { exe: !u.exe })),
        btn('Reset password', async () => { const password = prompt('New password: 10+ characters with a capital, number and symbol'); if (password) await set(u, { password }); })),
      ...u.files.map(f => fileRow(u.id, f, f.name)))),
    section('Shared bucket', ...d.shared.map(f => fileRow('shared', f, `${f.name} from ${f.owner || 'unknown'}`))),
    section('Public links', ...d.links.map(l => row(`${l.name} by ${l.owner}`, h('small', { textContent: l.downloads + ' downloads' }),
      btn('Revoke', () => act(del('/api/admin/link/' + l.id)))))),
    section('Version 1 shares', ...d.old.map(s => row(s.title, copy((d.base || location.origin) + '/s/' + s.id),
      btn('Delete', async () => { if (confirm('Delete this share and its files?')) await act(del('/api/shares/' + s.id)); })))));
}

async function linkPage(id) {
  let f;
  try { f = await api('/api/f/' + id); } catch (e) {
    if (e.status !== 401) return app.replaceChildren(h('p', { textContent: e.message }));
    return app.replaceChildren(form('This link is locked', [['password', 'Password', 'password']], 'Unlock',
      async v => { await post(`/api/f/${id}/unlock`, v); linkPage(id); }));
  }
  app.replaceChildren(section(f.name, h('p', { textContent: `${size(f.size)}, shared by ${f.owner}` }),
    f.program && h('p', { className: 'err', textContent: 'This is a program or script. Only run it if you trust the sender.' }),
    h('a', { className: 'btn', href: '/d/f/' + id, textContent: 'Download' }), h('small', { textContent: 'SHA-256: ' + f.sha })));
}

const [, kind, id] = location.pathname.split('/');
if (kind === 's') sharePage(id);
else if (kind === 'f') linkPage(id);
else if (kind === 'admin') adminPage();
else if (kind === 'join') joinPage();
else if (kind === 'reset') app.replaceChildren(form('Choose a new password', [['password', 'New password (10+ characters with a capital, number and symbol)', 'password'], ['confirm', 'Confirm password', 'password']], 'Save password',
  async v => { await post('/api/reset/' + id, v); done('Password changed. You can now sign in.'); }));
else if (kind === 'confirm') app.replaceChildren(form('Confirm your email', [], 'Confirm',
  async () => { await post('/api/confirm/' + id); done('Email confirmed. You can sign in once your account is approved.'); }));
else home();

function done(text) { app.replaceChildren(h('p', { textContent: text }), h('a', { href: '/', textContent: 'Go to sign in' })); }
function forgot() {
  app.replaceChildren(form('Reset your password', [['email', 'Your email address', 'email']], 'Send reset link',
    async v => { await post('/api/forgot', v); done('If that address is on an account, a reset link is on its way.'); }));
}
async function joinPage() {
  const { mail } = await api('/api/config');
  app.replaceChildren(form('Create your account', [['name', 'Username'], mail && ['email', 'Email', 'email'], ['password', 'Password (10+ characters with a capital, number and symbol)', 'password'], ['confirm', 'Confirm password', 'password']].filter(Boolean), 'Create account',
    async v => { await post('/api/join/' + id, v); done(mail ? 'Check your email to confirm your address. The account then needs approval.' : 'Account created. You can sign in once it is approved.'); }));
}
