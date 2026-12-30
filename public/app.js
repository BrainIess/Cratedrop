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

let muted = localStorage.getItem('cd_muted') === '1', audio;
function chime() {
  if (muted || !audio) return;
  [660, 880].forEach((f, i) => {
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + i * .12;
    o.frequency.value = f; g.gain.setValueAtTime(.06, t); g.gain.exponentialRampToValueAtTime(.001, t + .3);
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + .3);
  });
}
function sendChunk(x, url, blob, onProgress) {
  return new Promise((ok, no) => {
    x.open('PUT', url); x.setRequestHeader('x-cratedrop', '1');
    x.upload.onprogress = e => onProgress(e.loaded);
    x.onerror = () => no(new Error('Connection lost'));
    x.onabort = () => no(Object.assign(new Error('Cancelled'), { status: 499 }));
    x.onload = () => {
      let d = {}; try { d = JSON.parse(x.responseText); } catch {}
      if (x.status === 200 || (x.status === 409 && d.offset >= 0)) ok(d.offset);
      else no(Object.assign(new Error(d.error || 'Upload failed (' + x.status + ')'), { status: x.status }));
    };
    x.send(blob);
  });
}
async function upload(base, file, list) {
  const bar = h('progress', { max: file.size || 1, value: 0 }), note = h('small');
  let cancelled = false, xhr, speed = 0;
  const cancel = h('button', { textContent: 'Cancel', className: 'quiet', onclick: () => { cancelled = true; xhr?.abort(); } });
  list.append(h('div', { className: 'row' }, h('span', { textContent: file.name }), bar, note, cancel));
  const url = `${base}?name=${encodeURIComponent(file.name)}&size=${file.size}`;
  for (let fails = 0; ;) {
    try {
      let at = (await api(url)).offset, last = at, when = performance.now();
      do {
        if (cancelled) throw Object.assign(new Error('Cancelled'), { status: 499 });
        xhr = new XMLHttpRequest();
        at = await sendChunk(xhr, url + '&offset=' + at, file.slice(at, at + CHUNK), n => {
          const now = performance.now(), sent = at + n;
          if (now - when > 500) { const r = (sent - last) / (now - when) * 1000; speed = speed ? speed * .7 + r * .3 : r; last = sent; when = now; }
          bar.value = sent;
          const eta = speed > 0 ? Math.ceil((file.size - sent) / speed) : 0;
          note.textContent = `${size(sent)} of ${size(file.size)}` + (speed > 0 ? `, ${(speed * 8 / 1e6).toFixed(1)} Mbps, ${eta > 60 ? Math.ceil(eta / 60) + ' min' : eta + ' s'} left` : '');
        });
        fails = 0;
      } while (at < file.size);
      bar.value = bar.max; note.textContent = 'Uploaded'; cancel.remove(); chime(); return true;
    } catch (e) {
      if (cancelled) { await api(url + '&part=1', { method: 'DELETE' }).catch(() => {}); note.textContent = 'Cancelled'; cancel.remove(); return false; }
      const retry = !e.status || e.status === 423 || e.status >= 500;
      if (!retry || ++fails > 8) { note.textContent = e.message; cancel.remove(); return false; }
      note.textContent = 'Retrying'; await new Promise(r => setTimeout(r, fails * 2000));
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
  audio ??= new AudioContext(); audio.resume();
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

let view = '', waiting = [], working = false;
const find = { me: { text: '', tag: '', folder: '' }, shared: { text: '', tag: '', folder: '' } };
const queue = h('section', { className: 'card', hidden: true });
const queued = h('div');
queue.append(h('h2', { textContent: 'Uploads' }), queued, h('button', { className: 'quiet', textContent: 'Clear finished',
  onclick: () => { for (const e of [...queued.children]) if (e.dataset.done) e.remove(); queue.hidden = !queued.children.length; } }));
app.before(queue);
function enqueue(box, files, folder = find[box].folder) {
  if (!files.length) return;
  audio ??= new AudioContext(); audio.resume();
  for (const file of files) {
    const slot = h('div'), memo = h('input', { placeholder: 'Add a note: what is this?', maxLength: 500 });
    const item = { box, file, slot, memo, folder };
    const save = () => { if (item.ok && memo.value) post('/api/note', { box, name: item.name, note: memo.value }).then(refresh).catch(e => alert(e.message)); };
    memo.onchange = () => { if (!working) save(); else if (item.ok) save(); };
    item.save = save;
    item.el = h('div', { className: 'q' }, slot, memo);
    slot.append(row(`${file.name} (queued)`, btn('Remove', async () => { waiting = waiting.filter(w => w !== item); item.el.remove(); })));
    queued.append(item.el); waiting.push(item);
  }
  queue.hidden = false; work();
}
async function work() {
  if (working) return;
  working = true; uploading++;
  while (waiting.length) {
    const item = waiting.shift();
    item.slot.replaceChildren();
    item.ok = await upload('/api/up/' + item.box, item.file, item.slot);
    item.el.dataset.done = '1';
    // The server stores names with unsafe characters replaced.
    item.name = item.file.name.replace(/[<>:"/\\|?*]/g, '_');
    if (item.ok && item.folder) await post('/api/meta', { box: item.box, names: [item.name], folder: item.folder }).catch(() => {});
    if (item.ok && item.memo.value) await post('/api/note', { box: item.box, name: item.name, note: item.memo.value }).catch(() => {});
  }
  working = false; uploading--; refresh();
}
function refresh() { if (view === 'home' && !document.activeElement?.matches('input,select')) home(); }

async function home() {
  let me;
  try { me = await api('/api/me'); } catch (e) {
    view = ''; cog.hidden = true;
    const point = (title, text) => h('div', {}, h('b', { textContent: title }), h('p', { textContent: text }));
    return app.replaceChildren(h('div', { className: 'landing' },
      h('section', { className: 'card' },
        h('h1', { textContent: 'Share files with your own people' }),
        h('p', { textContent: 'CrateDrop is a private, self-hosted place for friends and family to swap files, big and small. Files live on our own server, not a commercial cloud.' }),
        point('Your own folders', 'Upload, tag, add notes and keep things organised.'),
        point('A shared bucket', 'Drop files where everyone with an account can grab them.'),
        point('Download links', 'Send a file to anyone, with an optional password, expiry or download limit.')),
      h('div', {},
        form('Sign in', [['name', 'Username'], ['password', 'Password', 'password']], 'Sign in', async v => { await post('/api/signin', v); home(); }),
        h('section', { className: 'card' },
          btn('Forgot password?', async () => forgot()),
          h('p', { textContent: 'No account yet? CrateDrop is invite only. Contact your admin for an invite link.' })))));
  }
  view = 'home'; hidePop();
  if (me.prefs) setPrefs(me.prefs);
  cog.hidden = false; cog.onclick = () => settings(me);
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
  const bucket = (box, title, files, extra) => {
    const state = find[box], rows = [], picked = new Set();
    const folders = [...new Set([...me.folders[box], ...files.map(f => f.folder)])].filter(Boolean).sort();
    const tags = [...new Set(files.flatMap(f => f.tags.split(',')))].filter(Boolean).sort();
    const move = async (names, folder) => { await post('/api/meta', { box, names, folder }); home(); };
    const ask = async (key, label, current = '') => {
      if (!picked.size) return alert('Tick some files first');
      const value = prompt(label, current);
      if (value !== null) { await post('/api/meta', { box, names: [...picked], [key]: value }); home(); }
    };
    const fileRow = f => {
      const mine = box === 'me' || f.uid === me.id, q = 'name=' + encodeURIComponent(f.name), own = f.tags ? f.tags.split(',') : [];
      const tick = mine && h('input', { type: 'checkbox', ariaLabel: 'Select ' + f.name, onchange: () => tick.checked ? picked.add(f.name) : picked.delete(f.name) });
      const el = h('div', { className: 'row file', draggable: mine,
        ondragstart: e => e.dataTransfer.setData('text/cratedrop', JSON.stringify({ box, names: picked.has(f.name) ? [...picked] : [f.name] })) },
        h('div', { className: 'top' }, tick || h('span', { className: 'gap' }), preview(`/d/box/${box}?${q}`, f), h('b', { textContent: f.name }), f.isNew && h('small', { className: 'new', textContent: 'New' }),
          h('small', { textContent: size(f.size) + (box === 'shared' ? ` from ${f.owner || 'unknown'}${f.checked ? '' : ', not scanned'}` : '') }),
          f.folder && h('small', { textContent: '📁 ' + f.folder }), ...own.map(t => h('small', { className: 'tag', textContent: t }))),
        h('div', { className: 'memo', textContent: f.note || '' }),
        h('div', { className: 'acts' },
          h('a', { className: 'btn', href: `/d/box/${box}?${q}`, textContent: 'Download' }),
          mine && btn('Note', async () => { const note = prompt('What is this file?', f.note); if (note !== null) { await post('/api/note', { box, name: f.name, note }); home(); } }),
          mine && btn('Tags', async () => { const value = prompt('Tags, separated by commas', f.tags); if (value !== null) { await post('/api/meta', { box, names: [f.name], tags: value }); home(); } }),
          box === 'me' && btn('Share', async () => share(f.name)),
          mine && btn('Delete', async () => { if (confirm('Delete ' + f.name + '?')) { await api(`/api/up/${box}?${q}`, { method: 'DELETE' }); home(); } })));
      rows.push({ el, f, own, text: [f.name, f.note, f.tags, f.folder, f.owner].join(' ').toLowerCase() });
      return el;
    };
    const apply = () => { for (const r of rows) r.el.hidden = !r.text.includes(state.text) || (state.tag && !r.own.includes(state.tag)) || (state.folder && r.f.folder !== state.folder); };
    const choose = (key, label, values) => {
      const s = h('select', { ariaLabel: label, onchange: () => { state[key] = s.value; key === 'folder' ? home() : apply(); } },
        h('option', { value: '', textContent: label }), ...values.map(v => h('option', { textContent: v })));
      s.value = values.includes(state[key]) ? state[key] : ''; state[key] = s.value; return s;
    };
    const search = h('input', { type: 'search', placeholder: 'Search', value: state.text, oninput: () => { state.text = search.value.toLowerCase(); apply(); } });
    const selects = [choose('tag', 'All tags', tags), choose('folder', 'All folders', folders)];
    const dropTo = (el, name) => {
      el.ondragover = e => { e.preventDefault(); e.stopPropagation(); };
      el.ondrop = e => {
        e.preventDefault(); e.stopPropagation();
        const data = e.dataTransfer.getData('text/cratedrop');
        if (!data) return enqueue(box, [...e.dataTransfer.files], name);
        const moved = JSON.parse(data);
        if (moved.box === box) move(moved.names, name).catch(x => alert(x.message));
      };
      return el;
    };
    files.map(fileRow);
    const groups = folders.map(name => {
      const inside = rows.filter(r => r.f.folder === name);
      const el = dropTo(h('div', { className: 'group' },
        h('div', { className: 'head' }, h('h3', { textContent: '📁 ' + name }), h('small', { textContent: inside.length + (inside.length === 1 ? ' file' : ' files') }),
          inside.length ? btn('Share folder', async () => {
            if (box === 'shared' && !confirm('The public link will include only the files you uploaded to this folder. Continue?')) return;
            const made = await post('/api/zipfolder', { box, folder: name }); share(made.name);
          }) : btn('Remove folder', async () => { await post('/api/folder', { box, name, remove: true }); state.folder = ''; home(); })),
        ...inside.map(r => r.el)), name);
      return { name, el, inside };
    });
    const loose = dropTo(h('div', { className: 'loose' }, ...rows.filter(r => !r.f.folder).map(r => r.el)), '');
    const filter = () => {
      apply();
      for (const g of groups) g.el.hidden = (state.folder && g.name !== state.folder) || ((state.text || state.tag) && g.inside.every(r => r.el.hidden));
    };
    search.oninput = () => { state.text = search.value.toLowerCase(); filter(); };
    selects[0].onchange = () => { state.tag = selects[0].value; filter(); };
    filter();
    return h('section', { className: 'card' },
      h('div', { className: 'head' }, h('h2', { textContent: title }), extra, search, ...selects),
      h('div', { className: 'bar' },
        btn('New folder', async () => { const name = prompt('Folder name'); if (name) { await post('/api/folder', { box, name }); home(); } }),
        btn('Move to folder', () => ask('folder', 'Folder name (empty to take out)', state.folder)),
        btn('Tag selected', () => ask('tags', 'Tags, separated by commas'))),
      ...groups.map(g => g.el), loose, dropzone(chosen => enqueue(box, chosen)));
  };
  const used = me.files.reduce((n, f) => n + f.size, 0);
  app.replaceChildren(panel,
    bucket('me', 'My files', me.files, h('small', { textContent: `${size(used)} of ${me.quota} GB used` })),
    section('My public links', !me.links.length && h('small', { textContent: 'No links yet. Press Share on one of your files.' }), ...me.links.map(l => row(l.name, h('small', { textContent: `${l.downloads}${l.max ? ' of ' + l.max : ''} downloads` }),
      copy(location.origin + '/f/' + l.id), btn('Revoke', async () => { await del('/api/links/' + l.id); home(); })))),
    bucket('shared', 'Shared bucket', me.shared, h('small', { textContent: `${size(me.shared.reduce((n, f) => n + f.size, 0))} of ${me.sharedQuota} GB used` })),
    binSection(me.bin, '/api/bin/', home));
}

let adminFind = '';
function adminSettings() {
  const prefs = { theme: 'clay', style: 'wave', on: true, ...getPrefs() };
  const pick = (key, label, options) => {
    const s = h('select', { onchange: () => { prefs[key] = key === 'on' ? s.value === 'On' : s.value; setPrefs(prefs); } }, ...options.map(o => h('option', { textContent: o })));
    s.value = key === 'on' ? (prefs.on ? 'On' : 'Off') : prefs[key];
    return h('label', {}, label, s);
  };
  app.replaceChildren(section('Background (this device)', pick('theme', 'Colour', Object.keys(THEMES)), pick('style', 'Animation style', ['wave', 'pulse', 'drift', 'still']), pick('on', 'Animation', ['On', 'Off'])),
    section('Admin session', btn('Back to admin', adminPage, ''), btn('Sign out', async () => { await post('/api/logout'); location.reload(); })));
}
async function adminPage() {
  let d;
  try { d = await api('/api/admin'); } catch (e) {
    return app.replaceChildren(form('Admin sign in', [['password', 'Admin password', 'password'], ['code', 'Two-factor code (if set up)']], 'Sign in',
      async v => { await post('/api/login', v); adminPage(); }));
  }
  cog.hidden = false; cog.onclick = adminSettings;
  const act = async p => { await p; adminPage(); };
  const set = (u, body) => act(post('/api/users/' + u.id, body));
  const rows = [], track = (el, ...text) => { rows.push({ el, text: text.join(' ').toLowerCase() }); return el; };
  const apply = () => { for (const r of rows) r.el.hidden = !r.text.includes(adminFind); };
  const total = list => size(list.reduce((n, f) => n + f.size, 0));
  const fileRow = (box, f, owner) => {
    const q = `box=${box}&name=${encodeURIComponent(f.name)}`;
    return track(h('div', { className: 'row file' },
      h('div', { className: 'top' }, preview('/api/admin/file?' + q, f), h('b', { textContent: f.name }), h('small', { textContent: size(f.size) + (box === 'shared' ? ` from ${owner}${f.checked ? '' : ', not scanned'}` : '') }),
        f.folder && h('small', { textContent: '📁 ' + f.folder }), ...(f.tags ? f.tags.split(',') : []).map(t => h('small', { className: 'tag', textContent: t }))),
      h('div', { className: 'memo', textContent: f.note || '' }),
      h('div', { className: 'acts' }, h('a', { className: 'btn', href: '/api/admin/file?' + q, textContent: 'Download' }),
        btn('Note', async () => { const note = prompt('Note', f.note); if (note !== null) await act(post('/api/admin/note', { box, name: f.name, note })); }),
        box === 'shared' && !f.checked && btn('Mark scanned', () => act(post('/api/admin/checked', { name: f.name }))),
        btn('Delete', async () => { if (confirm('Delete ' + f.name + '?')) await act(del('/api/admin/file?' + q)); }))),
      f.name, f.note, f.tags, f.folder, owner);
  };
  const invite = h('p');
  const search = h('input', { type: 'search', placeholder: 'Search files, notes, tags, people', value: adminFind, oninput: () => { adminFind = search.value.toLowerCase(); apply(); } });
  const pending = d.users.filter(u => u.status === 'pending').length;
  const all = [...d.shared, ...d.users.flatMap(u => u.files)];
  app.replaceChildren(
    section('Admin', h('small', { textContent: `${d.users.length} accounts, ${pending} waiting for approval, ${total(all)} stored, ${size(d.disk.free)} free of ${size(d.disk.total)} on the drive` }),
      btn('Create invite link', async () => {
        const url = (d.base || location.origin) + '/join/' + (await post('/api/invites')).token;
        invite.textContent = url; prompt('Single use, expires in 7 days', url);
      }, ''), invite, h('div', { className: 'bar' }, search)),
    ...d.users.map(u => section(`${u.name} (${u.status})`,
      h('small', { textContent: `${total(u.files)} of ${u.quota} GB used` + (u.email ? `, ${u.email}${u.verified ? '' : ' (not confirmed)'}` : '') }),
      h('div', { className: 'bar' },
        btn(u.status === 'active' ? 'Disable' : 'Approve', () => set(u, { status: u.status === 'active' ? 'disabled' : 'active' }), ''),
        u.status === 'pending' && btn('Reject', () => act(del('/api/users/' + u.id))),
        btn(`Limit: ${u.quota} GB`, async () => { const quota = Number(prompt('Storage limit in GB', u.quota)); if (quota > 0) await set(u, { quota }); }),
        btn(u.exe ? 'Program links: allowed' : 'Program links: blocked', () => set(u, { exe: !u.exe })),
        btn('Reset password', async () => { const password = prompt('New password: 10+ characters with a capital, number and symbol'); if (password) await set(u, { password }); })),
      ...u.files.map(f => fileRow(u.id, f, u.name)))),
    section('Shared bucket', h('small', { textContent: total(d.shared) + ' used' }), ...d.shared.map(f => fileRow('shared', f, f.owner || 'unknown'))),
    binSection(d.bin, '/api/admin/bin/', adminPage),
    section('Public links', ...d.links.map(l => track(row(`${l.name} by ${l.owner}`, h('small', { textContent: l.downloads + ' downloads' }),
      btn('Revoke', () => act(del('/api/admin/link/' + l.id)))), l.name, l.owner))),
    section('Upload audit log', ...d.audit.map(x => track(row(`${x.who}: ${x.name}`, h('small', { textContent: `${x.box}, ${size(x.size)}, ${new Date(x.at).toLocaleString()}` })), x.who, x.name, x.box))),
    section('Version 1 shares', ...d.old.map(s => row(s.title, copy((d.base || location.origin) + '/s/' + s.id),
      btn('Delete', async () => { if (confirm('Delete this share and its files?')) await act(del('/api/shares/' + s.id)); })))));
  apply();
}

async function linkPage(id) {
  let f;
  try { f = await api('/api/f/' + id); } catch (e) {
    if (e.status !== 401) return app.replaceChildren(h('p', { textContent: e.message }));
    return app.replaceChildren(form('This link is locked', [['password', 'Password', 'password']], 'Unlock',
      async v => { await post(`/api/f/${id}/unlock`, v); linkPage(id); }));
  }
  app.replaceChildren(section(f.name, f.note && h('p', { textContent: f.note }),
    h('p', { textContent: `${size(f.size)}, shared by ${f.owner}` }),
    f.program && h('p', { className: 'err', textContent: 'This is a program or script. Only run it if you trust the sender.' }),
    h('a', { className: 'btn', href: '/d/f/' + id, textContent: 'Download' }), h('small', { textContent: 'SHA-256: ' + f.sha })));
}

const [, kind, id] = location.pathname.split('/');
const cog = h('button', { textContent: '⚙', title: 'Account settings', className: 'quiet', hidden: true });
const mute = h('button', { className: 'quiet', textContent: muted ? 'Sound off' : 'Sound on', onclick: () => {
  muted = !muted; localStorage.setItem('cd_muted', muted ? '1' : '0'); mute.textContent = muted ? 'Sound off' : 'Sound on'; } });
document.querySelector('header').append(h('a', { className: 'btn home', textContent: 'Home', href: kind === 'admin' ? '/admin' : '/' }), cog,
  h('a', { className: 'btn', textContent: '☕ Support me on Ko-fi', href: 'https://ko-fi.com/P4T42DD7DL', target: '_blank', rel: 'noopener noreferrer' }));

function settings(me) {
  const sent = () => alert('Check your email for the link.');
  view = 'settings';
  const prefs = { theme: 'clay', style: 'wave', on: true, ...getPrefs() };
  const pick = (key, label, options) => {
    const s = h('select', { onchange: async () => { prefs[key] = key === 'on' ? s.value === 'On' : s.value; setPrefs(prefs); await post('/api/prefs', prefs); } },
      ...options.map(o => h('option', { textContent: o })));
    s.value = key === 'on' ? (prefs.on ? 'On' : 'Off') : prefs[key];
    return h('label', {}, label, s);
  };
  app.replaceChildren(
    section('Background', pick('theme', 'Colour', Object.keys(THEMES)), pick('style', 'Animation style', ['wave', 'pulse', 'drift', 'still']), pick('on', 'Animation', ['On', 'Off'])),
    form(me.email ? 'Change email: ' + me.email : 'Add email', [['email', 'New email', 'email'], ['password', 'Current password', 'password']], 'Send confirmation',
      async v => { await post('/api/email', v); sent(); }),
    section('Sound', mute),
    section('Signed in as ' + me.name,
      btn('Sign out', async () => { await post('/api/signout'); location.reload(); })),
    section('Account',
      btn('Change password (20+ characters)', async () => { await post('/api/password'); sent(); }),
      btn('Download my data', async () => { if (confirm('Download a zip of your account details and files?')) location.href = '/api/export'; }),
      btn('Delete all personal data', async () => { if (confirm('Permanently delete your files, links, notes, email and preferences? Your login stays.')) { await post('/api/wipe'); localStorage.removeItem('cd_prefs'); location.reload(); } }),
      btn('Delete account', async () => { await post('/api/delete-account'); sent(); })));
}
if (kind === 's') sharePage(id);
else if (kind === 'f') linkPage(id);
else if (kind === 'admin') adminPage();
else if (kind === 'join') joinPage();
else if (kind === 'reset') app.replaceChildren(form('Choose a new password', [['password', 'New password (20+ characters with a capital, number and symbol)', 'password'], ['confirm', 'Confirm password', 'password']], 'Save password',
  async v => { await post('/api/reset/' + id, v); done('Password changed. You can now sign in.'); }));
else if (kind === 'confirm') app.replaceChildren(form('Confirm your email', [], 'Confirm',
  async () => { await post('/api/confirm/' + id); done('Email confirmed. You can sign in once your account is approved.'); }));
else if (kind === 'delete') app.replaceChildren(form('Delete your account and all its files', [], 'Delete permanently',
  async () => { await post('/api/delete/' + id); localStorage.removeItem('cd_prefs'); done('Your account has been deleted.'); }));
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
