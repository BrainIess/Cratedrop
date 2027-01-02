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
    const b = f.querySelector('button:last-of-type'); if (b.disabled) return;
    const values = Object.fromEntries(new FormData(f)); b.disabled = true;
    try { await submit(values, b); } catch (x) { err.textContent = x.message; }
    b.disabled = b.dataset.done === '1';
  } }, h('h1', { textContent: title }), ...fields.map(([name, text, type = 'text']) =>
    h('label', {}, text, h('input', { name, type }))), h('button', { textContent: label }), err);
  return f;
}
const del = url => api(url, { method: 'DELETE' });
const btn = (text, fn, className = 'quiet') => h('button', { textContent: text, className, onclick: async e => {
  const b = e.currentTarget; if (b.disabled) return; b.disabled = true;
  try { await fn(b); } catch (x) { alert(x.message); }
  b.disabled = b.dataset.done === '1'; } });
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
let shown = '';
async function refresh() {
  const busy = () => view !== 'home' || document.activeElement?.matches('input,select,textarea') || document.querySelector('dialog[open], details.more[open], main input[type=checkbox]:checked, main form');
  if (busy()) return;
  const key = JSON.stringify([await api('/api/me'), await api('/api/social')]);
  if (key !== shown && !busy()) home();
}

let homeTab = 'files', groupTab = 0;
const ui = { folder: '', sel: '', q: '', sort: 'name', source: '', checked: new Set() };
const iconFor = n => /\.(exe|msi|bat)$/i.test(n) ? '⚙️' : /\.(zip|7z|rar)$/i.test(n) ? '🗜️' : /\.(png|jpe?g|gif|webp|bmp)$/i.test(n) ? '🖼️' : /\.(glb|obj|fbx|blend)$/i.test(n) ? '🧊' : '📄';
async function home() {
  let me;
  try { me = await api('/api/me'); } catch (e) { return landing(); }
  view = 'home'; hidePop();
  const social = await api('/api/social');
  shown = JSON.stringify([me, social]);
  if (me.prefs) setPrefs(me.prefs);
  cog.hidden = false; cog.onclick = () => settings(me);
  startChat();
  const act = fn => async () => { try { await fn(); } catch (e) { alert(e.message); } };
  const meta = (names, key, value) => post('/api/meta', { box: 'me', names, [key]: value }).then(home);
  const remove = async names => {
    if (!names.length || !confirm(`${names.length === 1 ? deleteWarning('me', names[0], social) : `Delete ${names.length} files?`}`)) return;
    for (const n of names) await api('/api/up/me?name=' + encodeURIComponent(n), { method: 'DELETE' });
    ui.checked.clear(); home();
  };
  const publicLink = (name, isFolder) => {
    const f = form('Public link: ' + name, [['password', 'Password (optional)', 'password'], ['expires', 'Expires (optional)', 'datetime-local'], ['max', 'Max downloads (optional)', 'number']], 'Create link', async v => {
      if (v.expires) v.expires = new Date(v.expires).toISOString();
      await post('/api/links', { ...v, ...(isFolder ? { folder: name } : { name }) });
      document.querySelector('dialog')?.close(); home();
    });
    modal('Public link', f);
  };
  const newFolder = act(async () => { const name = prompt('Folder name'); if (name) { await post('/api/folder', { box: 'me', name }); home(); } });
  const upload_ = () => { const p = h('input', { type: 'file', multiple: true }); p.onchange = () => enqueue('me', [...p.files], ui.folder); p.click(); };
  const folders = [...new Set([...me.folders.me, ...me.files.map(f => f.folder)])].filter(Boolean).sort();
  const shares = name => [...(social.mine[name] || []).map(t => t.label), ...(me.links.some(l => !l.folder && l.name === name) ? ['Link'] : [])];
  const mineUrl = n => '/d/box/me?name=' + encodeURIComponent(n), theirs = f => `/d/s?owner=${f.owner}&name=${encodeURIComponent(f.name)}`;
  const ownRow = f => ({ key: 'f:' + f.name, name: f.name, icon: iconFor(f.name), at: f.at, size: f.size, info: shares(f.name).join(', ') || 'Private', url: mineUrl(f.name), f, own: f.name,
    note: f.note, actions: [['Share', () => shareWith(f.name, social)], ['Public link', () => publicLink(f.name)],
      ['Note', async () => { const note = prompt('What is this file?', f.note); if (note !== null) { await post('/api/note', { box: 'me', name: f.name, note }); home(); } }],
      ['Tags', async () => { const v = prompt('Tags, separated by commas', f.tags); if (v !== null) await meta([f.name], 'tags', v); }],
      ['Move', async () => { const to = await pickFolder(folders); if (to !== null) await meta([f.name], 'folder', to); }],
      ['New version', () => newVersion(f.name)], ['History', () => history_(f.name)], ['Comments', () => commentsFor(me.id, f.name)], ['Delete', () => remove([f.name])]] });
  const sharedRow_ = f => ({ key: `s:${f.owner}/${f.name}`, name: f.name, icon: iconFor(f.name), who: f.who, size: f.size, info: f.via.join(', '), url: theirs(f), dl: theirs(f) + '&dl=1', f, note: f.note,
    actions: [['Save to my files', async () => { await post('/api/save', { owner: f.owner, name: f.name }); home(); }], ['Comments', () => commentsFor(f.owner, f.name)]] });
  const group = social.groups.find(g => g.id === groupTab) || social.groups[0];
  const views = {
    files: ['My files', ['Modified', 'Size', 'Sharing'], () => [
      ...(ui.folder || ui.q ? [] : folders.map(n => ({ key: 'd:' + n, name: n, icon: '📁', info: me.files.filter(f => f.folder === n).length + ' items', folder: n,
        actions: [['Share folder', () => publicLink(n, true)], ...(me.files.some(f => f.folder === n) ? [] : [['Remove folder', async () => { await post('/api/folder', { box: 'me', name: n, remove: true }); home(); }]])] }))),
      ...me.files.filter(f => ui.q || f.folder === ui.folder).map(ownRow)]],
    shared: ['Shared with me', ['Shared by', 'Size', 'Scope'], () => social.shared.filter(f => !ui.source || f.via.includes(ui.source)).map(sharedRow_)],
    mine: ['Shared by me', ['', 'Downloads', 'Shared with'], () => [
      ...[...new Set([...Object.keys(social.mine), ...me.links.filter(l => !l.folder).map(l => l.name)])].map(name => {
        const links = me.links.filter(l => !l.folder && l.name === name), to = social.mine[name] || [];
        return { key: 'm:' + name, name, icon: iconFor(name), size: null, count: links.reduce((n, l) => n + l.downloads, 0), info: shares(name).join(', '),
          actions: [...to.map(t => ['Unshare from ' + t.label, async () => { await post('/api/unshare', { name, target: t.target }); home(); }]),
            ...links.flatMap(l => [['Copy link', () => prompt('Copy this link', location.origin + '/f/' + l.id)], ['Revoke link', async () => { await del('/api/links/' + l.id); home(); }]]),
            ['Stop sharing', async () => { if (!confirm('Stop sharing ' + name + ' everywhere?')) return; await post('/api/unshare', { name }); for (const l of links) await del('/api/links/' + l.id); home(); }]] };
      }),
      ...me.links.filter(l => l.folder).map(l => ({ key: 'l:' + l.id, name: l.name, icon: '📁', count: l.downloads, info: 'Folder link',
        actions: [['Copy link', () => prompt('Copy this link', location.origin + '/f/' + l.id)], ['Revoke link', async () => { await del('/api/links/' + l.id); home(); }]] }))]],
    groups: [group ? group.name : 'Groups', ['Owner', 'Size', 'Note'], () => !group?.joined ? [] : [
      ...me.files.filter(f => social.mine[f.name]?.some(t => t.target === 'g:' + group.id)).map(f => ({ ...ownRow(f), who: 'Your file', info: f.note,
        actions: [['Unshare', async () => { await post('/api/unshare', { name: f.name, target: 'g:' + group.id }); home(); }], ['Comments', () => commentsFor(me.id, f.name)]] })),
      ...social.shared.filter(f => f.to.includes('g:' + group.id)).map(f => ({ ...sharedRow_(f), info: f.note }))]],
    bin: ['Recycle bin', ['Deleted', 'Size', ''], () => me.bin.map(b => ({ key: 'b:' + b.id, name: b.name, icon: iconFor(b.name), at: b.at, size: b.size, info: '',
      actions: [['Restore', async () => { await post('/api/bin/' + b.id, { action: 'restore' }); home(); }], ['Delete forever', async () => { if (confirm('Delete for good?')) { await post('/api/bin/' + b.id, { action: 'purge' }); home(); } }]] }))]
  };
  const groupAct = body => act(async () => { await post('/api/groups/' + group.id, body); home(); });
  function members() {
    if (!group) return [h('p', { textContent: 'You are not in any groups yet.' })];
    if (!group.joined) return [h('h3', { textContent: 'Invited to ' + group.name }), btn('Accept', groupAct({ action: 'accept' }), ''), btn('Decline', groupAct({ action: 'leave' }))];
    const boss = group.admin === me.id, others = social.people.filter(p => !group.members.some(m => m.id === p.id));
    const who = h('select', { ariaLabel: 'Person to invite' }, ...others.map(p => h('option', { value: p.id, textContent: p.name })));
    return [h('h3', { textContent: `Members (${group.members.filter(m => m.joined).length})` }),
      ...group.members.map(m => h('div', {}, h('div', { textContent: m.name + (m.id === group.admin ? ' · Admin' : m.joined ? '' : ' · Invited') }),
        boss && m.id !== me.id ? h('div', { className: 'bar mini' }, btn(m.share ? 'Can share' : 'Cannot share', groupAct({ action: 'perm', uid: m.id, invite: m.invite, share: !m.share })),
          btn(m.invite ? 'Can invite' : 'Cannot invite', groupAct({ action: 'perm', uid: m.id, invite: !m.invite, share: m.share })),
          m.joined ? btn('Make admin', groupAct({ action: 'admin', uid: m.id })) : '', btn('Remove', groupAct({ action: 'remove', uid: m.id }))) : '')),
      (boss || group.invite) && others.length ? h('div', { className: 'bar' }, who, btn('Invite member', async () => groupAct({ action: 'invite', uid: who.value })())) : '',
      btn('Leave group', async () => { if (confirm(`Leave ${group.name}? Your files shared there will be unshared.`)) await groupAct({ action: 'leave' })(); }),
      boss ? btn('Delete group', async () => { if (confirm(`Delete ${group.name}? Deleting a group unshares its files. Members keep them.`)) await groupAct({ action: 'delete' })(); }) : ''];
  }
  const side = h('aside', { className: 'side' }), main = h('div', { className: 'center' }), inspect = h('aside', { className: 'inspect' });
  const go = (tab, gid) => { homeTab = tab; if (gid) groupTab = gid; Object.assign(ui, { folder: '', sel: '', source: '' }); ui.checked.clear(); home(); };
  const used = me.files.reduce((n, f) => n + f.size, 0), gb = used / 2 ** 30;
  const nav = (icon, label, tab, on, gid) => h('button', { className: on ? 'on' : '', textContent: `${icon} ${label}`, onclick: () => go(tab, gid) });
  side.append(nav('📁', 'My files', 'files', homeTab === 'files'), nav('👥', 'Shared with me', 'shared', homeTab === 'shared'), nav('🔗', 'Shared by me', 'mine', homeTab === 'mine'),
    nav('🗂️', 'Groups', 'groups', homeTab === 'groups'), ...(homeTab === 'groups' ? social.groups.map(g => nav('↳', g.name + (g.joined ? '' : ' (invite)'), 'groups', g === group, g.id)) : []),
    nav('🗑️', 'Recycle bin', 'bin', homeTab === 'bin'),
    h('div', { className: 'meter' }, h('small', { textContent: `Storage ${gb.toFixed(2)} / ${me.quota} GB` }), h('progress', { max: me.quota, value: gb })));
  const [title, cols, rowsOf] = views[homeTab];
  function draw() {
    const term = ui.q.toLowerCase(), order = { name: (a, b) => a.name.localeCompare(b.name), size: (a, b) => (b.size || 0) - (a.size || 0), newest: (a, b) => (b.at || 0) - (a.at || 0),
      type: (a, b) => a.name.split('.').pop().localeCompare(b.name.split('.').pop()) };
    const rows = rowsOf().filter(r => [r.name, r.info, r.who, r.note, r.f?.tags].join(' ').toLowerCase().includes(term)).sort((a, b) => !!b.folder - !!a.folder || order[ui.sort](a, b));
    const select = r => { ui.sel = r.key; draw(); };
    const cell = (r, i) => i === 0 ? (homeTab === 'files' || homeTab === 'bin' ? (r.at ? ago(r.at) : '') : r.who || '') : i === 1 ? (r.count ?? (r.size === undefined || r.size === null ? '' : size(r.size))) : r.info || '';
    const line = r => {
      const tick = homeTab === 'files' && r.own ? h('input', { type: 'checkbox', checked: ui.checked.has(r.own), ariaLabel: 'Select ' + r.name, onclick: e => e.stopPropagation(), onchange: () => { tick.checked ? ui.checked.add(r.own) : ui.checked.delete(r.own); draw(); } }) : h('span');
      const el = h('div', { className: 'tr' + (ui.sel === r.key ? ' on' : ''), tabIndex: 0, draggable: !!r.own && homeTab === 'files',
        onclick: () => { if (r.folder) { ui.folder = r.folder; ui.sel = ''; draw(); } else select(r); }, onkeydown: e => e.key === 'Enter' && el.click() },
        tick, h('span', { className: 'nm' }, r.icon + ' ' + r.name, r.f ? scanBadge(r.f) || '' : '', h('small', { textContent: [cell(r, 1), cell(r, 2)].filter(Boolean).join(' · ') })),
        ...[0, 1, 2].map(i => h('span', { className: 'col', textContent: cell(r, i) })),
        h('button', { className: 'quiet x', textContent: '⋯', ariaLabel: 'Actions for ' + r.name, onclick: e => { e.stopPropagation(); select(r); } }));
      if (r.own) el.ondragstart = e => e.dataTransfer.setData('text/cratedrop', JSON.stringify([r.own]));
      if (r.folder) { el.ondragover = e => e.preventDefault(); el.ondrop = e => { e.preventDefault(); e.stopPropagation(); const moved = e.dataTransfer.getData('text/cratedrop');
        moved ? meta(JSON.parse(moved), 'folder', r.folder) : enqueue('me', [...e.dataTransfer.files], r.folder); }; }
      return el;
    };
    const sorter = h('select', { ariaLabel: 'Sort by', onchange: () => { ui.sort = sorter.value; draw(); } }, ...['name', 'type', 'size', 'newest'].map(v => h('option', { value: v, textContent: 'Sort: ' + v })));
    sorter.value = ui.sort;
    const sources = h('select', { ariaLabel: 'Source', onchange: () => { ui.source = sources.value; draw(); } }, h('option', { value: '', textContent: 'All sources' }), ...[...new Set(social.shared.flatMap(f => f.via))].map(v => h('option', { textContent: v })));
    sources.value = ui.source;
    const picked = [...ui.checked];
    main.replaceChildren(...[
      h('div', { className: 'crumbs' }, h('button', { className: 'quiet name', textContent: title, onclick: () => { ui.folder = ''; draw(); } }), ui.folder ? h('b', { textContent: '› ' + ui.folder }) : '', h('span', { className: 'grow' }),
        picked.length ? h('span', { className: 'bar' }, btn('Move', async () => { const to = await pickFolder(folders); if (to !== null) await meta(picked, 'folder', to); }),
          btn('Tag', async () => { const v = prompt('Tags, separated by commas'); if (v !== null) await meta(picked, 'tags', v); }), btn(`Delete ${picked.length}`, () => remove(picked))) : '',
        homeTab === 'files' ? btn('Select all', async () => { for (const r of rows) if (r.own) ui.checked.add(r.own); draw(); }) : '',
        homeTab === 'shared' ? sources : '', homeTab === 'groups' ? btn('+ New group', async () => { const name = prompt('Group name'); if (name) { await post('/api/groups', { name }); home(); } }) : '',
        homeTab === 'bin' && me.bin.length ? btn('Empty bin', async () => { if (confirm('Delete everything in the bin for good?')) { for (const b of me.bin) await post('/api/bin/' + b.id, { action: 'purge' }); home(); } }) : '', sorter),
      ...(homeTab === 'files' ? me.approvals.requests.map(r => row(`${r.who} wants a public link for ${r.name}`, btn('Approve', async () => { await post('/api/approvals', { ...r, ok: true }); home(); }, ''), btn('Deny', async () => { await post('/api/approvals', { ...r, ok: false }); home(); }))) : []),
      h('div', { className: 'tr th' }, h('span'), h('span', { className: 'nm', textContent: 'Name' }), ...cols.map(c => h('span', { className: 'col', textContent: c })), h('span')),
      ...rows.map(line), rows.length ? '' : h('p', { className: 'empty', textContent: homeTab === 'files' ? 'Nothing here yet. Press Upload or drop files in.' : 'Nothing here yet.' }),
      homeTab === 'mine' ? requestSection() : '', homeTab === 'mine' ? activitySection() : ''].filter(Boolean));
    const r = rows.find(x => x.key === ui.sel);
    inspect.classList.toggle('open', !!r);
    inspect.replaceChildren(...(r ? [h('button', { className: 'quiet x shut', textContent: '✕', ariaLabel: 'Close details', onclick: () => { ui.sel = ''; draw(); } }),
      r.url && r.f ? preview(r.url, r.f) || '' : '', h('h3', { textContent: r.name }), r.f?.note ? h('p', { className: 'under', textContent: r.f.note }) : '', h('small', { textContent: [r.size != null ? size(r.size) : '', r.who].filter(Boolean).join(' · ') }),
      r.url ? h('a', { className: 'btn', href: r.dl || r.url, textContent: 'Download' }) : '', ...r.actions.map(([label, fn]) => btn(label, fn)),
      
      r.f?.from ? h('small', { textContent: 'Uploaded by ' + r.f.from }) : '', r.info && homeTab !== 'groups' ? h('div', {}, h('small', { textContent: 'Shared with' }), h('p', { textContent: r.info })) : '']
      : homeTab === 'groups' ? members() : [h('p', { className: 'empty', textContent: 'Select a file to see its details.' })]));
  }
  const search = h('input', { type: 'search', placeholder: 'Search files, notes, tags', value: ui.q, oninput: () => { ui.q = search.value; draw(); } });
  main.ondragover = e => e.preventDefault();
  main.ondrop = e => { e.preventDefault(); if (!e.dataTransfer.getData('text/cratedrop')) enqueue('me', [...e.dataTransfer.files], ui.folder); };
  const tabbar = h('nav', { className: 'tabbar' }, nav('📁', 'Files', 'files', homeTab === 'files'), nav('👥', 'Shared', 'shared', homeTab === 'shared'),
    h('button', { textContent: '💬 Chat', onclick: () => { chatOpen = null; chatView(); } }), h('button', { textContent: '⚙️ Settings', onclick: () => settings(me) }));
  app.replaceChildren(...[guide(), h('div', { className: 'shell' }, h('div', { className: 'topbar' }, search, btn('+ Upload', async () => upload_(), ''), btn('+ New folder', newFolder)), side, main, inspect), tabbar].filter(Boolean));
  draw();
}
function landing() {
  view = ''; cog.hidden = true;
  const point = (t, x) => h('div', {}, h('b', { textContent: t }), h('p', { textContent: x }));
  app.replaceChildren(h('div', { className: 'landing' },
    h('div', {}, form('Sign in', [['name', 'Username'], ['password', 'Password', 'password']], 'Sign in', signIn), providerButtons('login'),
      h('section', { className: 'card' }, btn('Forgot password?', async () => forgot()), h('p', { textContent: 'No account yet? CRATE is invite only. Contact your admin for an invite link.' }))),
    h('section', { className: 'card' }, h('h1', { textContent: 'Share files with your own people' }), h('p', { textContent: 'CRATE is a private, self-hosted place for friends and family to swap files, big and small. They live on our own server, not a commercial cloud.' }),
      point('Your own folders', 'Upload, tag, add notes and keep things organised.'), point('Sharing and groups', 'Share with a person, group or everyone without copying files.'),
      point('Chat', 'Message everyone, a group or one person with live updates.'), point('Public and request links', 'Send files or receive them, with optional expiry and password.'))));
}
let adminFind = '';
function adminSettings() {
  const prefs = { theme: 'clay', style: 'wave', on: true, ...getPrefs() };
  const pick = (key, label, options) => {
    const s = h('select', { onchange: () => { prefs[key] = key === 'on' ? s.value === 'On' : s.value; setPrefs(prefs); } }, ...options.map(o => h('option', { textContent: o })));
    s.value = key === 'on' ? (prefs.on ? 'On' : 'Off') : prefs[key];
    return h('label', {}, label, s);
  };
  app.replaceChildren(section('Background (this device)', pick('theme', 'Colour', Object.keys(THEMES)), pick('on', 'Animation', ['On', 'Off'])),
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
    section('Admin', h('small', { textContent: `${d.users.length} accounts, ${pending} waiting for approval, ${size(d.users.reduce((n, u) => n + u.used, 0))} stored, ${size(d.disk.free)} free of ${size(d.disk.total)} on the drive` }),
      btn('Create invite link', async () => {
        const url = (d.base || location.origin) + '/join/' + (await post('/api/invites')).token;
        invite.textContent = url; prompt('Single use, expires in 7 days', url);
      }, ''), btn('Create dummy account', async () => {
        const name = prompt('Username (2 or more characters)'); if (!name) return;
        const password = prompt('Password (4 or more characters)'); if (!password) return;
        await act(post('/api/users', { name, password }));
      }), btn('Email an invite', async b => {
        const email = prompt('Email address to invite'); if (!email) return;
        b.textContent = 'Sending…';
        try { await post('/api/admin/invite-email', { email }); } catch (x) { b.textContent = 'Email an invite'; throw x; }
        b.textContent = 'Sent ✓'; b.dataset.done = '1';
      }),
      invite, h('div', { className: 'bar' }, search)),
    ...d.users.map(u => section(`${u.name} (${u.dummy ? 'dummy, ' : ''}${u.status})`,
      u.status !== 'pending' && btn('Delete account', async () => {
        if (!confirm(`Delete ${u.name}? Shared files go to the holding area. Saved copies other people made are kept.`)) return;
        const keep = confirm('Also move their unshared private files to the holding area?\n\nOK moves them there. Cancel deletes them permanently.');
        await act(del(`/api/users/${u.id}?files=${keep ? 'hold' : 'delete'}`));
      }),
      h('small', { textContent: `${(u.used / 2 ** 30).toFixed(2)} of ${u.quota} GB used. Private files are hidden.` + (u.email ? `, ${u.email}${u.verified ? '' : ' (not confirmed)'}` : '') }),
      h('div', { className: 'bar' },
        btn(u.status === 'active' ? 'Disable' : 'Approve', () => set(u, { status: u.status === 'active' ? 'disabled' : 'active' }), ''),
        u.status === 'pending' && btn('Reject', () => act(del('/api/users/' + u.id))),
        btn(`Limit: ${u.quota} GB`, async () => { const quota = Number(prompt('Storage limit in GB', u.quota)); if (quota > 0) await set(u, { quota }); }),
        btn(u.exe ? 'Program links: allowed' : 'Program links: blocked', () => set(u, { exe: !u.exe })),
        btn(u.staff ? 'Admin role: yes' : 'Admin role: no', () => set(u, { staff: !u.staff })),
        btn('Reset password', async () => { const password = prompt('New password: 10+ characters with a capital, number and symbol'); if (password) await set(u, { password }); })),
      ...u.files.map(f => fileRow(u.id, f, u.name)))),
    toolsSection(), signinAdmin(), chatAdmin(),
    holdingSection(d.hold, d.holdWarnGB),
    backupSection(),
    section('Public links', ...d.links.map(l => track(row(`${l.name} by ${l.owner}`, h('small', { textContent: l.downloads + ' downloads' }),
      btn('Revoke', () => act(del('/api/admin/link/' + l.id)))), l.name, l.owner))),
    section('Upload audit log', ...d.audit.map(x => track(row(`${x.who}: ${x.name}`, h('small', { textContent: `${x.box}, ${size(x.size)}, ${new Date(x.at).toLocaleString()}` })), x.who, x.name, x.box))),
    section('Version 1 shares', ...d.old.map(s => row(s.title, copy((d.base || location.origin) + '/s/' + s.id),
      btn('Delete', async () => { if (confirm('Delete this share and its files?')) await act(del('/api/shares/' + s.id)); })))));
  apply();
  tabbed('admin', [['Overview', /^Admin( tools)?$|Backups/], ['People', /\((active|pending|disabled)\)|\(dummy/], ['Messages', /Messages/], ['Sign-in and app', /Sign-in/]], 'Files and logs');
}

async function linkPage(id) {
  let f;
  try { f = await api('/api/f/' + id); } catch (e) {
    if (e.status !== 401) return app.replaceChildren(h('p', { textContent: e.message }));
    return app.replaceChildren(form('This link is locked', [['password', 'Password', 'password']], 'Unlock',
      async v => { await post(`/api/f/${id}/unlock`, v); linkPage(id); }));
  }
  if (f.folder) return app.replaceChildren(section('📁 ' + f.name, h('p', { textContent: `Shared by ${f.owner}. Only download programs from people you trust.` }),
    ...f.files.map(x => row(x.name, h('small', { textContent: size(x.size) }), x.note && h('small', { textContent: x.note }), h('a', { className: 'btn', href: `/d/f/${id}?name=${encodeURIComponent(x.name)}`, textContent: 'Download' }))),
    f.files.length ? h('a', { className: 'btn', href: '/d/f/' + id, textContent: 'Download all as ZIP' }) : h('p', { textContent: 'This folder is empty.' })));
  app.replaceChildren(h('section', { className: 'card pill' },
    h('img', { src: '/logo.svg', alt: '' }),
    h('small', { textContent: 'CRATE - Self-hosted file storage' }),
    h('h1', { textContent: f.name }),
    h('p', { textContent: `${size(f.size)} · Shared by ${f.owner}` + (f.expires ? ` · Expires ${new Date(f.expires).toLocaleDateString()}` : '') }),
    f.note && h('p', { textContent: f.note }),
    f.program && h('p', { className: 'err', textContent: 'This is a program or script. Only run it if you trust the sender.' }),
    h('a', { className: 'btn big', href: '/d/f/' + id, textContent: '⬇ Download' }),
    h('details', {}, h('summary', { textContent: 'Verify this file' }), h('small', { textContent: 'SHA-256: ' + f.sha }))));
}

const [, kind, id] = location.pathname.split('/');
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
let installPrompt;
const install = h('button', { textContent: 'Install app', className: 'quiet', hidden: true, onclick: async () => {
  await installPrompt?.prompt(); installPrompt = null; install.hidden = true; } });
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; if (kind !== 'admin') install.hidden = false; });
addEventListener('appinstalled', () => { install.hidden = true; });
const cog = h('button', { textContent: '⚙', title: 'Account settings', className: 'quiet', hidden: true });
const mute = h('button', { className: 'quiet', textContent: muted ? 'Sound off' : 'Sound on', onclick: () => {
  muted = !muted; localStorage.setItem('cd_muted', muted ? '1' : '0'); mute.textContent = muted ? 'Sound off' : 'Sound on'; } });
document.querySelector('header').append(install, cog,
  h('a', { className: 'btn kofi', textContent: '☕ Support me on Ko-fi', href: 'https://ko-fi.com/P4T42DD7DL', target: '_blank', rel: 'noopener noreferrer' }));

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
    section('Background', pick('theme', 'Colour', Object.keys(THEMES)), pick('on', 'Animation', ['On', 'Off'])),
    form(me.email ? 'Change email: ' + me.email : 'Add email', [['email', 'New email', 'email'], ['password', 'Current password', 'password']], 'Send confirmation',
      async v => { await post('/api/email', v); sent(); }),
    me.staff ? section('Admin: invite someone', form('Invite by email', [['email', 'Their email', 'email']], 'Send invite', async (v, b) => {
        b.textContent = 'Sending…';
        try { await post('/api/invite-email', v); } catch (x) { b.textContent = 'Send invite'; throw x; }
        b.textContent = 'Sent ✓'; b.dataset.done = '1';
        b.form.oninput = () => { b.textContent = 'Send invite'; b.disabled = false; delete b.dataset.done; };
      }),
      btn('Create invite link', async () => { const url = location.origin + '/join/' + (await post('/api/staff/invite-link')).token; prompt('Single use, expires in 7 days', url); }),
      ...me.pending.map(p => row(p.name + (p.verified ? '' : ' (email not confirmed)'),
        btn('Approve', async () => { await post('/api/staff/approve', { uid: p.id, ok: true }); home(); }, ''),
        btn('Reject', async () => { await post('/api/staff/approve', { uid: p.id, ok: false }); home(); })))) : '',
    section('Support', h('a', { className: 'btn', textContent: '☕ Support me on Ko-fi', href: 'https://ko-fi.com/P4T42DD7DL', target: '_blank', rel: 'noopener noreferrer' })),
    section('Sound', mute),
    profileSection(), securitySection(), appSection(), devicesSection(),
    section('Help', btn('Show quick guide', async () => { localStorage.removeItem('cd_guide'); home(); })),
    section('Install on your device', h('p', { textContent: 'iPhone or iPad: open this site in Safari, press Share, then Add to Home Screen. Android or computer: use Install app, or your browser menu.' })),
    section('Signed in as ' + me.name,
      btn('Sign out', async () => { await post('/api/signout'); location.reload(); })),
    section('Account',
      btn('Change password (20+ characters)', async () => { await post('/api/password'); sent(); }),
      btn('Download my data', async () => { if (confirm('Download a zip of your account details and files?')) location.href = '/api/export'; }),
      btn('Delete all personal data', async () => { if (confirm('Permanently delete your files, links, notes, email and preferences? Your login stays. Copies that other people saved stay with them, labelled with your username.')) { await post('/api/wipe'); localStorage.removeItem('cd_prefs'); location.reload(); } }),
      btn('Delete account', async () => { if (confirm(ACCOUNT_DELETE_NOTICE)) { await post('/api/delete-account'); sent(); } })));
  tabbed('settings', [['Account', /email|Signed in|Profile|^Account/i], ['Display and sound', /Background|Sound/], ['Security', /two-factor|devices/i], ['Admin', /^Admin/], ['App', /Windows app/]], 'Help');
}
const brand = document.querySelector('.brand');
if (kind === 'admin') brand.href = '/admin';
// Signed in: switch to My files without reloading, so uploads in progress keep going.
brand.onclick = e => { if (cog.hidden || kind === 'admin') return; e.preventDefault(); homeTab = 'files'; scrollTo(0, 0); home(); };
versionTag(kind).catch(() => {});
if (kind === 's') sharePage(id);
else if (kind === 'f') linkPage(id);
else if (kind === 'admin') adminPage();
else if (kind === 'join') joinPage();
else if (kind === 'mfa') app.replaceChildren(form('Enter your two-factor code', [['code', 'Code (or a recovery code)']], 'Verify', async v => { await post('/api/mfa/' + id, v); location.href = '/'; }));
else if (kind === 'reset') app.replaceChildren(form('Choose a new password', [['password', 'New password (20+ characters with a capital, number and symbol)', 'password'], ['confirm', 'Confirm password', 'password']], 'Save password',
  async v => { await post('/api/reset/' + id, v); done('Password changed. You can now sign in.'); }));
else if (kind === 'confirm') app.replaceChildren(form('Confirm your email', [], 'Confirm',
  async () => { await post('/api/confirm/' + id); done('Email confirmed. You can sign in once your account is approved.'); }));
else if (kind === 'r') requestPage(id);
else if (kind === 'delete') app.replaceChildren(form(ACCOUNT_DELETE_NOTICE, [], 'Delete permanently',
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
    async v => { await post('/api/join/' + id, v); done(mail ? 'Check your email to confirm your address. The account then needs approval.' : 'Account created. You can sign in once it is approved.'); }), providerButtons('join', id));
}
