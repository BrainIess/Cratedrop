'use strict';
const ACCOUNT_DELETE_NOTICE = 'Delete your account? Your private files are permanently deleted. Files you shared with a group or everyone go to the server admin, who can keep or delete them. Copies other people saved stay with them, labelled with your username.';
// A small dialog used for picking folders and share targets. Resolves null when cancelled.
function dialog(title, body, read) {
  return new Promise(done => {
    const d = h('dialog', {}, h('h2', { textContent: title }), body,
      h('div', { className: 'bar' }, h('button', { textContent: 'OK', onclick: () => d.close('ok') }), h('button', { textContent: 'Cancel', className: 'quiet', onclick: () => d.close() })));
    d.onclose = () => { done(d.returnValue === 'ok' ? read() : null); d.remove(); };
    document.body.append(d); d.showModal();
  });
}
async function pickFolder(folders) {
  const select = h('select', {}, h('option', { value: '', textContent: 'No folder' }), ...folders.map(f => h('option', { value: f, textContent: f })),
    h('option', { value: '\n', textContent: 'New folder…' }));
  const name = h('input', { placeholder: 'New folder name', hidden: true });
  select.onchange = () => { name.hidden = select.value !== '\n'; };
  return dialog('Move to folder', h('div', { className: 'card' }, select, name), () => select.value === '\n' ? name.value.trim() : select.value);
}
async function shareWith(name, social) {
  const current = (social.mine[name] || []).map(s => s.target);
  const options = [['all', 'Everyone'], ...social.groups.filter(g => g.joined && g.share).map(g => ['g:' + g.id, 'Group: ' + g.name]), ...social.people.map(p => ['u:' + p.id, p.name])];
  const boxes = options.map(([value, text]) => h('label', { className: 'check' }, h('input', { type: 'checkbox', value, checked: current.includes(value) }), text));
  const targets = await dialog('Share ' + name, h('div', { className: 'card scroll' }, ...boxes), () => boxes.map(b => b.firstChild).filter(i => i.checked).map(i => i.value));
  if (targets) { await post('/api/share', { name, targets }); home(); }
}
function deleteWarning(box, name, social) {
  const to = box === 'me' && social.mine[name];
  const kept = ' Anyone who saved a copy keeps it.';
  return (to ? `Are you sure? You are currently sharing ${name} with ${to.map(s => s.label).join(', ')}.` : `Delete ${name}?`) + kept;
}
const opened = new Set();
function drop(key, title, ...kids) {
  return h('details', { open: opened.has(key), ontoggle: e => e.target.open ? opened.add(key) : opened.delete(key) },
    h('summary', { textContent: title }), h('div', { className: 'dropbody' }, ...kids));
}
function sharedRow(f) {
  const url = `/d/s?owner=${f.owner}&name=${encodeURIComponent(f.name)}`;
  return h('div', { className: 'row' }, preview(url, f), h('span', { textContent: f.name }),
    h('small', { textContent: `${size(f.size)} from ${f.who}` }), f.note && h('small', { textContent: f.note }), f.from && h('small', { textContent: 'uploaded by ' + f.from }),
    btn('Save to my files', async () => { await post('/api/save', { owner: f.owner, name: f.name }); home(); }),
    h('a', { className: 'btn', href: url + '&dl=1', textContent: 'Download' }));
}
function groupSection(social, me, tab) {
  const act = (g, body) => async () => { await post('/api/groups/' + g.id, body); home(); };
  const filesFor = test => social.shared.filter(f => f.to.some(test));
  const ownRow = (f, target) => {
    const url = `/d/box/me?name=${encodeURIComponent(f.name)}`;
    return h('div', { className: 'row' }, preview(url, f), h('span', { textContent: f.name }), h('small', { className: 'tag', textContent: 'Your file' }),
      h('small', { textContent: size(f.size) }), btn('Unshare', async () => { await post('/api/unshare', { name: f.name, target }); home(); }),
      h('a', { className: 'btn', href: url, textContent: 'Download' }));
  };
  const fileDrop = (key, list, target) => {
    const own = target ? me.files.filter(f => social.mine[f.name]?.some(t => t.target === target)) : [];
    const count = list.length + own.length;
    return drop(key, `Files (${count})`, ...own.map(f => ownRow(f, target)), ...list.map(sharedRow), !count && h('small', { textContent: 'No files yet.' }));
  };
  const card = g => {
    if (!g.joined) return h('div', { className: 'group-box' }, row(`Invited to ${g.name}`, btn('Accept', act(g, { action: 'accept' }), ''), btn('Decline', act(g, { action: 'leave' }))));
    const boss = g.admin === me.id, others = social.people.filter(p => !g.members.some(m => m.id === p.id));
    const who = h('select', { ariaLabel: 'Person to invite' }, ...others.map(p => h('option', { value: p.id, textContent: p.name })));
    return h('div', { className: 'group-box' }, h('h3', { textContent: g.name }),
      drop('m' + g.id, `Members (${g.members.filter(m => m.joined).length})`,
        ...g.members.map(m => row(m.name + (m.id === g.admin ? ' (admin)' : m.joined ? '' : ' (invited)'),
          boss && m.id !== me.id && btn(m.share ? 'Can share' : 'Cannot share', act(g, { action: 'perm', uid: m.id, invite: m.invite, share: !m.share })),
          boss && m.id !== me.id && btn(m.invite ? 'Can invite' : 'Cannot invite', act(g, { action: 'perm', uid: m.id, invite: !m.invite, share: m.share })),
          boss && m.id !== me.id && m.joined && btn('Make admin', act(g, { action: 'admin', uid: m.id })),
          boss && m.id !== me.id && btn('Remove', act(g, { action: 'remove', uid: m.id })))),
        (boss || g.invite) && others.length && h('div', { className: 'bar' }, who, btn('Invite', async () => act(g, { action: 'invite', uid: who.value })())),
        h('div', { className: 'bar' },
          btn('Leave group', async () => { if (confirm(`Leave ${g.name}? Your files shared there will be unshared.`)) await act(g, { action: 'leave' })(); }),
          boss && btn('Delete group', async () => { if (confirm(`Delete ${g.name}? Deleting a group unshares its files. Members keep them.`)) await act(g, { action: 'delete' })(); }))),
      fileDrop('f' + g.id, filesFor(t => t === 'g:' + g.id), 'g:' + g.id));
  };
  const plain = (key, title, list, target) => h('div', { className: 'group-box' }, h('h3', { textContent: title }), fileDrop(key, list, target));
  const newGroup = btn('New group', async () => { const name = prompt('Group name'); if (name) { await post('/api/groups', { name }); home(); } });
  if (tab === 'shared') return section('Shared with me', plain('direct', 'Sent straight to me', filesFor(t => t.startsWith('u:'))), plain('all', 'Shared with everyone', filesFor(t => t === 'all'), 'all'));
  const current = social.groups.find(g => g.id === groupTab) || social.groups[0];
  return section('Groups', newGroup, h('div', { className: 'bar' }, ...social.groups.map(g => h('button', { className: 'folder' + (g === current ? ' on' : ''),
    textContent: g.name + (g.joined ? '' : ' (invite)'), onclick: () => { groupTab = g.id; home(); } }))),
    current ? card(current) : h('small', { textContent: 'You are not in any groups yet.' }));
}
// Everything you are sharing, and where, in one place.
function sharedByMe(social, me) {
  const linked = me.links.filter(l => !l.folder), names = [...new Set([...Object.keys(social.mine), ...linked.map(l => l.name)])].sort();
  const chip = (label, remove) => h('span', { className: 'tag' }, label + ' ', h('button', { className: 'quiet x', textContent: '✕', ariaLabel: 'Stop sharing with ' + label, onclick: async () => {
    try { await remove(); home(); } catch (e) { alert(e.message); } } }));
  const linkChip = l => chip(l.folder ? 'folder link' : 'public link', () => del('/api/links/' + l.id));
  return section('Shared by me', !names.length && !me.links.some(l => l.folder) && h('small', { textContent: 'You are not sharing anything.' }),
    ...names.map(name => {
      const to = social.mine[name] || [], links = linked.filter(l => l.name === name);
      return row(name, ...to.map(t => chip(t.label, () => post('/api/unshare', { name, target: t.target }))), ...links.map(linkChip),
        btn('Stop sharing', async () => {
          if (!confirm(`Stop sharing ${name} everywhere? The file stays in My files. Anyone who saved a copy keeps it.`)) return;
          await post('/api/unshare', { name });
          for (const l of links) await del('/api/links/' + l.id);
          home();
        }));
    }),
    ...me.links.filter(l => l.folder).map(l => row('📁 ' + l.name, linkChip(l))));
}
function guide() {
  let seen; try { seen = localStorage.getItem('cd_guide'); } catch {}
  if (seen) return false;
  const tips = ['Drop files onto My files to upload. Add a note while they upload.', 'Drag files onto a folder card, or tick them and press Move to folder.',
    'Share sends a file to a person, group or everyone without copying it. Public link is for people without an account.',
    'Shared by me lists what you are sharing and where. Removing a share never deletes your file.',
    'The bell shows new chats and files shared with you. Folder links let people download one file or everything as a ZIP.',
    'Create a group under the Groups tab, where each group has its own members and files. Invited people choose to accept. Deleting a group unshares its files. Members keep them.',
    'Save to my files keeps your own copy of something shared with you, even if the uploader later deletes theirs.', 'Hover over a picture or 3D tile to preview it.',
    'Chat talks to everyone, a group, one person or IT. The admin chooses how long messages are kept. Set your picture under the cog.',
    'Under the cog you can also turn on two-factor, link a Google, Microsoft or work account, and download the Windows app.'];
  const el = section('Quick guide', h('ul', {}, ...tips.map(t => h('li', { textContent: t }))),
    btn('Got it', async () => { try { localStorage.setItem('cd_guide', '1'); } catch {} el.remove(); }, ''));
  return el;
}
function holdingSection(items, warnGB) {
  const picked = new Set(), total = items.reduce((n, i) => n + i.size, 0);
  const act = async action => {
    if (!picked.size) return alert('Tick some files first');
    if (action === 'delete' && !confirm(`Permanently delete ${picked.size} held file(s)?`)) return;
    await post('/api/admin/hold', { ids: [...picked], action }); adminPage();
  };
  const all = h('input', { type: 'checkbox', onchange: () => { for (const b of el.querySelectorAll('.pick')) { b.checked = all.checked; b.onchange(); } } });
  const el = section('Holding area (deleted accounts)',
    h('small', { textContent: items.length ? `${size(total)} held. Nothing here expires.` : 'Nothing is being held.' }),
    total > warnGB * 2 ** 30 && h('p', { className: 'err', textContent: `Held files are over ${warnGB} GB. Consider deleting what you do not need.` }),
    items.length && h('div', { className: 'bar' }, h('label', { className: 'check' }, all, 'Select all'), btn('Keep selected', () => act('keep')), btn('Delete selected', () => act('delete'))),
    ...items.map(i => {
      const tick = h('input', { type: 'checkbox', className: 'pick', ariaLabel: 'Select ' + i.name, onchange: () => tick.checked ? picked.add(i.id) : picked.delete(i.id) });
      return h('div', { className: 'row' }, tick, h('span', { textContent: i.name }),
        h('small', { textContent: `${i.kept ? 'Kept. ' : ''}${size(i.size)}, from ${i.who}, was shared with ${i.audience}, ${new Date(i.at).toLocaleDateString()}` }),
        h('a', { className: 'btn', href: '/api/admin/hold/' + i.id, textContent: 'Download' }));
    }));
  return el;
}
function avatar(id, name, version) {
  if (version) return h('img', { className: 'avatar', src: `/api/avatar/${id}?v=${version}`, alt: name });
  const parts = name.split(/[._-]+/).filter(Boolean);
  const el = h('span', { className: 'avatar', textContent: parts.slice(0, 2).map(p => p[0].toUpperCase()).join('') });
  el.style.background = `hsl(${id * 67 % 360} 45% 38%)`;
  return el;
}
let chatButton, chatOpen = 'all', chatUnread = 0, chatMuted = localStorage.getItem('cd_chatmute') === '1';
let chatRefresh = () => {}, refreshBell = () => {};
async function inbox() {
  const [items, chat] = await Promise.all([api('/api/notifications'), api('/api/chat')]);
  const d = h('dialog', {});
  const item = (text, go) => h('button', { className: 'quiet', textContent: text, onclick: async () => { d.close(); try { await go(); refreshBell(); } catch (e) { alert(e.message); } } });
  const open = n => async () => {
    await post('/api/notifications', { id: n.id });
    if (n.kind === 'request') homeTab = 'files';
    else if (n.target.startsWith('g:')) { homeTab = 'groups'; groupTab = Number(n.target.slice(2)); opened.add('f' + groupTab); }
    else { homeTab = 'shared'; opened.add(n.target === 'all' ? 'all' : 'direct'); }
    await home();
  };
  const chats = chat.channels.filter(c => c.unread).map(c => item(`${c.unread} new in ${c.title}`, async () => { chatOpen = c.id; await chatView(); }));
  const list = [...chats, ...items.map(n => item(`${n.text} (${ago(n.at)})`, open(n)))];
  d.append(h('h2', { textContent: 'Notifications' }), h('div', { className: 'dropbody' }, ...(list.length ? list : [h('small', { textContent: 'Nothing new.' })])),
    h('div', { className: 'bar' }, h('button', { textContent: 'Mark all as read', onclick: async () => { d.close(); await post('/api/notifications', { all: true }); refreshBell(); } }),
      h('button', { className: 'quiet', textContent: 'Close', onclick: () => d.close() })));
  d.onclose = () => d.remove(); d.onclick = e => { if (e.target === d) d.close(); };
  document.body.append(d); d.showModal();
}
// "just now", "2 minutes ago", "5 days ago": built into the browser, so no extra library is needed.
function ago(at) {
  const seconds = (Date.now() - at) / 1000;
  if (seconds < 60) return 'just now';
  const [unit, length] = [['year', 31536000], ['month', 2592000], ['day', 86400], ['hour', 3600], ['minute', 60]].find(u => seconds >= u[1]);
  return new Intl.RelativeTimeFormat('en').format(-Math.floor(seconds / length), unit);
}
function startChat() {
  if (chatButton) return;
  chatButton = h('button', { className: 'quiet', textContent: 'Chat', onclick: () => chatView().catch(e => alert(e.message)) });
  const bell = h('button', { className: 'quiet', textContent: '🔔', ariaLabel: 'Notifications', onclick: () => inbox().catch(e => alert(e.message)) });
  cog.before(chatButton, bell);
  const tick = async () => {
    try {
      const d = await api('/api/chat'), n = d.channels.reduce((t, c) => t + c.unread, 0);
      if (n > chatUnread && !chatMuted) chime();
      chatUnread = n; chatButton.textContent = n ? `Chat (${n})` : 'Chat';
      const total = n + (await api('/api/notifications')).length;
      bell.textContent = total ? `🔔 ${total}` : '🔔';
      refreshBell = tick;
    } catch {}
  };
  tick(); setInterval(() => { tick(); chatRefresh(); }, 30000);
  new EventSource('/api/chat/stream').onmessage = () => { tick(); chatRefresh(); };
}
async function chatView() {
  view = 'chat';
  const list = h('div', { className: 'channels' }), log = h('div', { className: 'messages' }), title = h('h2');
  const text = h('input', { placeholder: 'Message', maxLength: 1000 }), files = h('select', { ariaLabel: 'Link a shared file' });
  const gif = h('input', { type: 'file', accept: 'image/gif', hidden: true });
  let data, last = '', limit = 200;
  const kept = h('small'), older = h('button', { className: 'quiet', textContent: 'Show older messages', hidden: true, onclick: () => { limit += 200; load(); } });
  async function load() {
    const channel = chatOpen;
    const got = await api('/api/chat/messages?limit=' + limit + '&channel=' + encodeURIComponent(channel));
    kept.textContent = got.days ? `Messages are deleted after ${got.days} day${got.days === 1 ? '' : 's'}.` : 'Messages are kept until someone deletes them.';
    older.hidden = got.messages.length < limit;
    data = await api('/api/chat');
    if (channel !== chatOpen) return;
    title.textContent = data.channels.find(c => c.id === channel)?.title || 'Chat';
    list.replaceChildren(...data.channels.map(c => h('button', { className: 'folder' + (c.id === channel ? ' on' : ''), onclick: () => open(c.id) },
      c.person ? avatar(c.person, c.title, c.avatar) : '', ` ${c.title}${c.unread && c.id !== channel ? ` (${c.unread})` : ''}`, c.online ? h('span', { className: 'dot', title: 'Online' }) : '')));
    const key = JSON.stringify(got);
    if (key === last) return;
    last = key;
    const near = log.scrollHeight - log.scrollTop - log.clientHeight < 80 || log.dataset.channel !== channel;
    log.dataset.channel = channel;
    const face = m => avatar(m.uid, m.who, m.uid === data.me.id ? data.me.avatar : data.channels.find(c => c.person === m.uid)?.avatar);
    log.replaceChildren(...got.messages.map(m => h('div', { className: 'msg' },
      h('div', { className: 'from' }, face(m), h('div', {}, h('b', { textContent: m.who }),
        h('time', { textContent: ago(m.at), title: new Date(m.at).toLocaleString(), dateTime: new Date(m.at).toISOString() }))),
      h('div', { className: 'body' }, m.text && h('span', { textContent: m.text }), m.gif ? h('img', { className: 'gif', src: '/api/chat/gif/' + m.id, alt: 'GIF' }) : '',
        m.url ? h('img', { className: 'gif', src: m.url, alt: 'GIF from GIPHY' }) : '', m.url && h('small', { textContent: 'via GIPHY' }),
        m.ref && h('a', { href: `/d/s?owner=${m.owner}&name=${encodeURIComponent(m.ref)}`, textContent: '📎 ' + m.ref }),
        (m.uid === data.me.id || got.moderate) && btn('Delete', async () => { await del('/api/chat/messages/' + m.id); load(); })))));
    if (near) log.scrollTop = log.scrollHeight;
  }
  async function open(id) {
    chatOpen = id; last = ''; limit = 200;
    await load();
    const s = await api('/api/social'), [kind, x, y] = id.split(':');
    const other = kind === 'd' ? (Number(x) === data.me.id ? y : x) : null;
    const usable = [
      ...s.shared.filter(f => kind === 'g' ? f.via.includes(s.groups.find(g => g.id === Number(x))?.name) : id === 'all' ? f.via.includes('Everyone') : String(f.owner) === other),
      ...Object.entries(s.mine).filter(([, to]) => to.some(t => t.target === (other ? 'u:' + other : id))).map(([name]) => ({ owner: data.me.id, name }))];
    files.replaceChildren(h('option', { value: '', textContent: 'No file link' }), ...usable.map(f => h('option', { value: JSON.stringify({ owner: f.owner, name: f.name }), textContent: f.name })));
  }
  const send = async () => {
    try { await post('/api/chat/messages', { channel: chatOpen, text: text.value, file: files.value ? JSON.parse(files.value) : null }); text.value = ''; files.value = ''; await load(); }
    catch (e) { alert(e.message); }
  };
  text.onkeydown = e => { if (e.key === 'Enter') send(); };
  gif.onchange = async () => {
    const f = gif.files[0]; gif.value = '';
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) return alert('GIFs are limited to 5 MB');
    try { await api('/api/chat/gif?channel=' + encodeURIComponent(chatOpen), { method: 'PUT', body: f }); await load(); } catch (e) { alert(e.message); }
  };
  app.replaceChildren(section('Chat', h('div', { className: 'chat' }, list, h('div', {}, title, kept, older, log,
    h('div', { className: 'bar' }, text, btn('Send', send, ''), btn('GIF', async () => data.giphy ? giphyPicker(data.giphy, gif, async url => { await post('/api/chat/messages', { channel: chatOpen, url }); await load(); }) : gif.click()), files, gif)))));
  await open(chatOpen);
  chatRefresh = () => { if (view === 'chat' && log.isConnected) load().catch(() => {}); };
  const timer = setInterval(() => {
    if (view !== 'chat' || !log.isConnected) return clearInterval(timer);
    for (const t of log.querySelectorAll('time')) t.textContent = ago(Date.parse(t.dateTime));
  }, 30000);
}
// Searches run from the browser and GIFs load from GIPHY, as its API terms require.
function giphyPicker(key, upload, pick) {
  const grid = h('div', { className: 'gifs' }), q = h('input', { type: 'search', placeholder: 'Search GIPHY, then press Enter' });
  const show = async () => {
    const term = q.value.trim();
    const url = `https://api.giphy.com/v1/gifs/${term ? 'search' : 'trending'}?` + new URLSearchParams({ api_key: key, limit: 24, rating: 'pg', ...(term && { q: term }) });
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(r.status === 429 ? 'GIPHY hourly limit reached. Try again later.' : 'GIPHY did not accept the request. Check the key in admin.');
      const { data } = await r.json();
      grid.replaceChildren(...data.map(g => h('button', { className: 'quiet', onclick: async () => {
        d.close(); try { await pick(g.images.fixed_height.url); } catch (e) { alert(e.message); } } },
        h('img', { src: g.images.fixed_width_small.url, alt: g.title, loading: 'lazy' }))));
    } catch (e) { grid.textContent = e.message; }
  };
  q.onkeydown = e => { if (e.key === 'Enter') show(); };
  const d = h('dialog', {}, q, grid, h('b', { textContent: 'Powered By GIPHY' }),
    h('div', { className: 'bar' }, h('button', { textContent: 'Upload my own', onclick: () => { d.close(); upload.click(); } }),
      h('button', { className: 'quiet', textContent: 'Close', onclick: () => d.close() })));
  d.onclose = () => d.remove();
  document.body.append(d); d.showModal(); show();
}
function profileSection() {
  const box = h('div', { className: 'bar' });
  const pick = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', hidden: true });
  const fill = async () => {
    const { me } = await api('/api/chat');
    box.replaceChildren(avatar(me.id, me.name, me.avatar), h('b', { textContent: me.name }),
      btn('Change picture', async () => pick.click()),
      btn(me.hide ? 'Online status: hidden' : 'Online status: shown', async () => { await post('/api/presence', { hide: !me.hide }); fill(); }),
      btn(chatMuted ? 'Chat sound: off' : 'Chat sound: on', async () => { chatMuted = !chatMuted; localStorage.setItem('cd_chatmute', chatMuted ? '1' : '0'); fill(); }), pick);
  };
  pick.onchange = async () => {
    const f = pick.files[0];
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) return alert('Pictures are limited to 2 MB');
    const img = await createImageBitmap(f), side = Math.min(img.width, img.height), c = h('canvas', { width: 256, height: 256 }), x = c.getContext('2d');
    x.arc(128, 128, 128, 0, 7); x.clip();
    x.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256);
    c.toBlob(async blob => { try { await api('/api/avatar', { method: 'PUT', body: blob }); fill(); } catch (e) { alert(e.message); } }, 'image/png');
  };
  fill().catch(() => {});
  return section('Profile', box);
}
function chatAdmin() {
  const el = section('Messages to IT');
  const fill = async () => {
    const d = await api('/api/admin/chat'), send = body => async () => { await post('/api/admin/chat', body); fill(); };
    const threads = [...new Set(d.messages.map(m => m.channel))];
    el.replaceChildren(h('h2', { textContent: 'Messages to IT' }),
      btn(d.days ? `Keep messages: ${d.days} days` : 'Keep messages: forever', async () => {
        const answer = prompt('Days to keep messages and GIFs. 0 keeps them forever.', d.days);
        if (answer === null || answer.trim() === '') return;
        const days = Number(answer);
        if (days && (!d.days || days < d.days) && !confirm(`Messages older than ${days} days will be permanently deleted now. Continue?`)) return;
        try { await post('/api/admin/chat', { days }); fill(); } catch (e) { alert(e.message); }
      }),
      btn(d.giphy ? 'GIPHY search: on' : 'GIPHY search: off', async () => {
        const giphy = prompt('GIPHY API key from developers.giphy.com. Leave empty to turn off. When on, users\' browsers contact GIPHY.');
        if (giphy === null) return;
        try { await post('/api/admin/chat', { giphy }); location.reload(); } catch (e) { alert(e.message); }
      }),
      btn(d.restrict ? 'People see: shared groups only' : 'People see: everyone', send({ restrict: !d.restrict })),
      h('div', { className: 'bar' }, h('small', { textContent: 'Chat moderators:' }), ...d.users.map(u => btn(`${u.name}: ${u.moderator ? 'yes' : 'no'}`, send({ uid: u.id, moderator: !u.moderator })))),
      ...(threads.length ? threads.map(t => {
        const uid = Number(t.slice(3)), name = d.users.find(u => u.id === uid)?.name || 'Deleted user';
        return h('div', { className: 'group' }, h('b', { textContent: name }),
          ...d.messages.filter(m => m.channel === t).map(m => row(`${m.who}: ${m.text || '(GIF)'}`, m.gif ? h('img', { className: 'gif', src: '/api/chat/gif/' + m.id, alt: 'GIF' }) : '', btn('Delete', send({ remove: m.id })))),
          btn('Reply', async () => { const reply = prompt('Reply to ' + name); if (reply) await send({ uid, text: reply })(); }));
      }) : [h('small', { textContent: 'No messages yet.' })]));
  };
  fill().catch(() => {});
  return el;
}
function activitySection() {
  const box = h('div', { className: 'dropbody' });
  api('/api/activity').then(list => box.append(...(list.length ? list.map(x => row(x.name, h('small', { textContent: `${x.who}, ${ago(x.at)}` }))) : [h('small', { textContent: 'No downloads recorded yet.' })])));
  return section('Recent downloads of your files', box);
}
function searchAll(social, me) {
  const out = h('div', { className: 'dropbody' });
  const q = h('input', { type: 'search', placeholder: 'Search everything', oninput: () => {
    const term = q.value.trim().toLowerCase(), has = f => [f.name, f.note, f.tags, f.folder, f.who].join(' ').toLowerCase().includes(term);
    const hit = (f, where, url) => row(f.name, h('small', { textContent: where }), h('a', { className: 'btn', href: url, textContent: 'Download' }));
    out.replaceChildren(...(term ? [...me.files.filter(has).map(f => hit(f, 'My files', `/d/box/me?name=${encodeURIComponent(f.name)}`)),
      ...social.shared.filter(has).map(f => hit(f, `${f.who}, ${f.via.join(', ')}`, `/d/s?owner=${f.owner}&name=${encodeURIComponent(f.name)}&dl=1`))] : []));
  } });
  return h('div', {}, q, out);
}
function devicesSection() {
  const box = h('div', { className: 'card' });
  const end = id => async () => { await post('/api/sessions/end', { id }); id ? fill() : location.reload(); };
  const fill = async () => box.replaceChildren(...(await api('/api/sessions')).map(x => row(x.agent.slice(0, 90), h('small', { textContent: `${x.ip}, ${ago(x.at)}${x.current ? ', this device' : ''}` }), !x.current && btn('Sign out', end(x.id)))),
    btn('Sign out everywhere', end()));
  fill().catch(() => {});
  return section('Signed-in devices', box);
}
function backupSection() {
  const state = h('small');
  const fill = async () => { const b = await api('/api/admin/backup'); state.textContent = b.running ? 'Backing up now…' : 'Last backup: ' + b.last; if (b.running) setTimeout(fill, 3000); };
  fill().catch(() => {});
  return section('Backups', state, h('small', { textContent: 'Runs daily. Set BACKUP_DIR to a different drive.' }), btn('Back up now', async () => { await post('/api/admin/backup'); fill(); }));
}
