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
  return h('div', { className: 'row' }, preview(url, f), h('span', {}, f.name, f.note && h('em', { className: 'note', textContent: f.note })),
    h('small', { textContent: `${size(f.size)} from ${f.who}` }), scanBadge(f), btn('Comments', () => commentsFor(f.owner, f.name)), f.from && h('small', { textContent: 'uploaded by ' + f.from }),
    btn('Save to my files', async () => { await post('/api/save', { owner: f.owner, name: f.name }); home(); }),
    h('a', { className: 'btn', href: url + '&dl=1', textContent: 'Download' }));
}
function groupSection(social, me, tab) {
  const act = (g, body) => async () => { await post('/api/groups/' + g.id, body); home(); };
  const filesFor = test => social.shared.filter(f => f.to.some(test));
  const ownRow = (f, target) => {
    const url = `/d/box/me?name=${encodeURIComponent(f.name)}`;
    return h('div', { className: 'row' }, preview(url, f), h('span', {}, f.name, f.note && h('em', { className: 'note', textContent: f.note })), h('small', { className: 'tag', textContent: 'Your file' }),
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
  if (tab === 'shared') {
    const direct = filesFor(t => t.startsWith('u:')), every = filesFor(t => t === 'all'), own = Object.values(social.mine).some(to => to.some(t => t.target === 'all'));
    return section('Shared with me', direct.length ? plain('direct', 'Sent straight to me', direct) : '', every.length || own ? plain('all', 'Shared with everyone', every, 'all') : '',
      !direct.length && !every.length && !own ? h('small', { textContent: 'Nothing has been shared with you yet.' }) : '');
  }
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
    'Extra file actions are under More. Tick files to show bulk actions. Tap a chat name for their bio and shared files.',
    'Open Chat and press Add to send someone a request. You can also chat with everyone, a group or IT, and attach files with the plus button. The admin chooses how long messages are kept. Set your picture under the cog.',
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
let chatButton, chatOpen = null, chatUnread = 0, chatMuted = localStorage.getItem('cd_chatmute') === '1';
let chatRefresh = () => {}, refreshBell = () => {};
const SOUNDS = { send: [520, 780], receive: [880, 660], error: [220, 160], file: [660, 880, 1100], notify: [784, 988, 784] };
const playedAt = {};
function play(kind) {
  const chatKind = kind !== 'notify';
  if (muted || (chatKind && chatMuted) || !audio || Date.now() - (playedAt[kind] || 0) < 1000) return;
  playedAt[kind] = Date.now();
  SOUNDS[kind].forEach((pitch, i) => {
    const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + i * .09;
    o.type = kind === 'error' ? 'square' : 'sine';
    o.frequency.value = pitch; g.gain.setValueAtTime(kind === 'error' ? .03 : .06, t); g.gain.exponentialRampToValueAtTime(.001, t + .18);
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + .2);
  });
}
// Browsers only allow sound after the person has tapped or typed something.
for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => { audio ??= new AudioContext(); audio.resume(); }, { passive: true });
let seenUnread = null, seenItems = null;
async function inbox() {
  const [items, chat] = await Promise.all([api('/api/notifications'), api('/api/chat')]);
  const d = h('dialog', {});
  const item = (text, go) => h('button', { className: 'quiet', textContent: text, onclick: async () => { d.close(); try { await go(); refreshBell(); } catch (e) { alert(e.message); } } });
  const open = n => async () => {
    await post('/api/notifications', { id: n.id });
    if (n.kind === 'friend') { chatOpen = null; return chatView(); }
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
  chatButton = h('button', { className: 'quiet', textContent: 'Chat', onclick: () => { chatOpen = null; chatView().catch(e => alert(e.message)); } });
  const bell = h('button', { className: 'quiet', textContent: '🔔', ariaLabel: 'Notifications', onclick: () => inbox().catch(e => alert(e.message)) });
  cog.before(chatButton, bell);
  whatsNew().catch(() => {});
  const tick = async () => {
    try {
      const d = await api('/api/chat'), n = d.channels.reduce((t, c) => t + c.unread, 0);
      if (seenUnread !== null && n > seenUnread) play('receive');
      seenUnread = n; chatUnread = n; chatButton.textContent = n ? `Chat (${n})` : 'Chat';
      const items = (await api('/api/notifications')).length, total = n + items;
      if (seenItems !== null && items > seenItems) play('notify');
      seenItems = items;
      bell.textContent = total ? `🔔 ${total}` : '🔔';
      refreshBell = tick;
    } catch {}
  };
  tick(); const update = () => { tick(); chatRefresh(); refresh().catch(() => {}); };
  setInterval(update, 30000);
  const stream = new EventSource('/api/chat/stream');
  stream.onmessage = update;
  stream.onopen = update; // catch up after a reconnect
}
const EMOJI = '😀 😂 🤣 😊 😍 😘 😎 🤔 😅 😭 😡 😴 🤯 🥳 👍 👎 👏 🙏 💪 👀 🔥 ✨ 🎉 ❤️ 💀 💯 ✅ ❌ 🚀 🎮'.split(' ');
const isImage = n => /\.(png|jpe?g|gif|webp|bmp)$/i.test(n);
async function chatView() {
  view = 'chat';
  const side = h('div', { className: 'dc-side' }), pane = h('div', { className: 'dc-pane' });
  const root = h('div', { className: 'dc' }, side, pane);
  app.replaceChildren(root);
  let data, last = '', limit = 200, parts, newest = null;
  const face = (id, name, version, online) => h('span', { className: 'face' }, avatar(id, name, version), online ? h('span', { className: 'dot', title: 'Online' }) : '');
  const friend = (uid, action) => async () => { await post('/api/friends', { uid, action }); last = ''; await load(); };
  function showList() {
    const seen = [...data.channels].sort((a, b) => (b.last?.at || 0) - (a.last?.at || 0));
    const preview_ = m => !m ? 'No messages yet' : `${m.who}: ${m.text || (m.gif || m.url ? 'GIF' : '📎 ' + m.ref)}`;
    side.replaceChildren(h('h2', { textContent: 'Messages' }),
      ...seen.map(x => h('button', { className: 'line' + (x.id === chatOpen ? ' on' : ''), onclick: () => open(x.id) },
        x.person ? face(x.person, x.title, x.avatar, x.online) : h('span', { className: 'avatar hash', textContent: x.id.startsWith('it:') ? '?' : '#' }),
        h('span', { className: 'who' }, h('b', { textContent: x.title }), h('small', { textContent: preview_(x.last) })),
        h('small', { textContent: x.last ? ago(x.last.at) : '' }), x.unread ? h('span', { className: 'badge', textContent: x.unread }) : '')),
      h('h3', { textContent: 'Add people' }),
      ...data.add.map(p => h('div', { className: 'line' }, face(p.id, p.name, p.avatar), h('span', { className: 'who' }, h('b', { textContent: p.name })),
        p.state === 'none' ? btn('Add', friend(p.id, 'add'), '') : p.state === 'sent' ? btn('Requested ✕', friend(p.id, 'remove')) : h('span', { className: 'bar' }, btn('Accept', friend(p.id, 'add'), ''), btn('Decline', friend(p.id, 'remove'))))),
      !data.add.length ? h('small', { textContent: 'You have added everyone.' }) : '');
  }
  async function info(here) {
    const s = await api('/api/social'), id = here.id, gid = id.startsWith('g:') ? Number(id.slice(2)) : 0;
    const files = s.shared.filter(f => gid ? f.to.includes(id) : here.person ? f.owner === here.person : f.to.includes('all'));
    const target = gid ? id : here.person ? 'u:' + here.person : 'all';
    const mine = Object.entries(s.mine).filter(([, to]) => to.some(t => t.target === target)).map(([name]) => name);
    modal(here.title, h('div', { className: 'dropbody' }, here.person && h('p', { textContent: here.bio || 'No bio yet.' }),
      gid ? h('small', { textContent: 'Members: ' + (s.groups.find(g => g.id === gid)?.members.filter(m => m.joined).map(m => m.name).join(', ') || '') }) : '',
      h('h3', { textContent: 'Shared files' }), ...files.map(sharedRow), ...mine.map(n => row(n, h('small', { textContent: 'Your file' }))),
      !files.length && !mine.length ? h('small', { textContent: 'Nothing shared yet.' }) : ''));
  }
  async function load() {
    const channel = chatOpen;
    data = await api('/api/chat');
    showList();
    if (!channel) return;
    const got = await api('/api/chat/messages?limit=' + limit + '&channel=' + encodeURIComponent(channel));
    if (channel !== chatOpen || !parts) return;
    const here = data.channels.find(x => x.id === channel);
    parts.title.replaceChildren(here?.person ? face(here.person, here.title, here.avatar, here.online) : '', h('button', { className: 'quiet name', textContent: (here?.title || 'Chat') + ' ⓘ', onclick: () => info(here).catch(e => alert(e.message)) }),
      here?.person ? btn('Remove', async () => { if (confirm(`Remove ${here.title}? You will need to add them again to chat.`)) { await friend(here.person, 'remove')(); open(null); } }) : '');
    parts.kept.textContent = got.days ? `Messages are deleted after ${got.days} days.` : 'Messages are kept until someone deletes them.';
    const key = JSON.stringify(got);
    const tail = got.messages.at(-1);
    if (newest !== null && tail && tail.id > newest && tail.uid !== data.me.id) play('receive');
    newest = tail?.id ?? 0;
    if (key === last) return;
    const log = parts.log, near = !last || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    last = key;
    const attachment = m => m.files.map(f => {
      if (f.gone) return h('div', { className: 'gone', textContent: `${f.who} deleted this file` });
      const own = f.owner === data.me.id, url = own ? `/d/box/me?name=${encodeURIComponent(f.name)}` : `/d/s?owner=${f.owner}&name=${encodeURIComponent(f.name)}`;
      return h('div', { className: 'attach' }, isImage(f.name) ? h('img', { className: 'gif', src: url, alt: f.name }) : '',
        h('a', { href: url + (own ? '' : '&dl=1'), textContent: '📎 ' + f.name }), f.note && h('small', { textContent: f.note }));
    });
    log.replaceChildren(got.messages.length >= limit ? btn('Show older messages', async () => { limit += 200; last = ''; await load(); }) : '',
      ...got.messages.map(m => h('div', { className: 'dm' },
        avatar(m.uid, m.who, m.uid === data.me.id ? data.me.avatar : data.channels.find(x => x.person === m.uid)?.avatar),
        h('div', {}, h('div', {}, h('b', { textContent: m.who }), h('time', { textContent: ago(m.at), title: new Date(m.at).toLocaleString(), dateTime: new Date(m.at).toISOString() })),
          m.text && h('div', { className: 'said', textContent: m.text }), m.gif ? h('img', { className: 'gif', src: '/api/chat/gif/' + m.id, alt: 'GIF' }) : '',
          m.url ? h('img', { className: 'gif', src: m.url, alt: 'GIF from GIPHY' }) : '', ...attachment(m)),
        (m.uid === data.me.id || got.moderate) ? h('button', { className: 'quiet x', textContent: '✕', ariaLabel: 'Delete message', onclick: async () => { if (confirm('Delete this message?')) { await del('/api/chat/messages/' + m.id); await load(); } } }) : '')));
    if (near) log.scrollTop = log.scrollHeight;
  }
  const safe = fn => async () => { try { await fn(); } catch (e) { play('error'); alert(e.message); } };
  let draft = [], strip, sending = false;
  const target = () => { const [kind, x, y] = chatOpen.split(':'); return kind === 'd' ? 'u:' + (Number(x) === data.me.id ? y : x) : chatOpen; };
  function showDraft() {
    for (const img of strip.querySelectorAll('img[src^="blob:"]')) URL.revokeObjectURL(img.src);
    strip.replaceChildren(...draft.map((item, i) => h('div', { className: 'chip' },
      item.file && item.file.type.startsWith('image/') ? h('img', { src: URL.createObjectURL(item.file), alt: '' }) : '',
      h('span', { textContent: item.name }), h('button', { className: 'quiet x', textContent: '✕', ariaLabel: 'Remove ' + item.name, onclick: () => { if (!sending) { draft.splice(i, 1); showDraft(); } } }))));
  }
  function stage(items) {
    if (draft.length + items.length > 10) alert('Up to 10 attachments per message');
    draft.push(...items.slice(0, 10 - draft.length)); showDraft();
  }
  const stageFiles = files => stage([...files].map(file => ({ file, name: file.name || 'image.png' })));
  async function fromMyFiles() {
    const { files } = await api('/api/me');
    const list = h('div', { className: 'dropbody' }, ...files.map(f => h('button', { className: 'quiet', textContent: `${f.name} (${size(f.size)})`,
      onclick: () => { list.closest('dialog').close(); stage([{ name: f.name }]); } })), !files.length ? h('small', { textContent: 'You have no files yet.' }) : '');
    modal('Share from my files', list);
  }
  function pickFiles() {
    const pick = h('input', { type: 'file', multiple: true });
    pick.onchange = () => stageFiles(pick.files);
    pick.click();
  }
  // Nothing is uploaded or shared until Send. Then the text and every attachment go as one message.
  async function submit(text) {
    const channel = chatOpen, to = target(), progress = parts.progress;
    for (const item of draft) {
      if (!item.file) continue;
      const names = new Set((await api('/api/me')).files.map(f => f.name)), dot = item.name.lastIndexOf('.');
      let name = item.name.replace(/[<>:"/\\|?*]/g, '_').replace(/^\.+/, '') || 'image.png';
      const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
      for (let i = 2; names.has(name); i++) name = `${stem} (${i})${ext}`;
      uploading++;
      const ok = await upload('/api/up/me', new File([item.file], name, { type: item.file.type }), progress);
      uploading--;
      if (!ok) throw new Error('Upload did not finish. Your message has not been sent.');
      delete item.file; item.name = name; // a retry will not upload it again
    }
    const mine = (await api('/api/social')).mine;
    for (const item of draft) {
      const current = (mine[item.name] || []).map(t => t.target);
      if (!current.includes(to)) await post('/api/share', { name: item.name, targets: [...current, to] });
    }
    await post('/api/chat/messages', { channel, text, files: draft.map(item => ({ owner: data.me.id, name: item.name })) });
    play(draft.length ? 'file' : 'send');
    draft = []; showDraft(); progress.replaceChildren();
  }
  async function open(id) {
    chatOpen = id; last = ''; limit = 200; parts = null; newest = null;
    root.classList.toggle('open', !!id);
    if (!id) { pane.replaceChildren(h('p', { className: 'empty', textContent: 'Pick a conversation.' })); return load(); }
    const it = id.startsWith('it:');
    const text = h('input', { placeholder: 'Message', maxLength: 1000, ariaLabel: 'Message' }), gif = h('input', { type: 'file', accept: 'image/gif', hidden: true });
    const tray = h('div', { className: 'tray', hidden: true });
    const toggle = (kind, items) => () => { const same = tray.dataset.kind === kind && !tray.hidden; tray.dataset.kind = kind; tray.hidden = same; tray.replaceChildren(...items()); };
    draft = []; strip = h('div', { className: 'strip' });
    const send = safe(async () => {
      if (sending || (!text.value.trim() && !draft.length)) return;
      sending = true; tray.hidden = true;
      try { await submit(text.value); text.value = ''; } finally { sending = false; }
      await load();
    });
    text.onpaste = e => {
      const images = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
      if (!images.length) return;
      e.preventDefault();
      if (it) return alert('Attachments cannot be sent to IT');
      stageFiles(images);
    };
    text.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) send(); };
    gif.onchange = safe(async () => {
      const f = gif.files[0]; gif.value = '';
      if (!f) return;
      if (f.size > 5 * 1024 * 1024) return alert('GIFs are limited to 5 MB');
      await api('/api/chat/gif?channel=' + encodeURIComponent(chatOpen), { method: 'PUT', body: f }); play('file'); await load();
    });
    const tool = (label, title, onclick) => h('button', { className: 'quiet tool', textContent: label, title, ariaLabel: title, onclick });
    parts = { title: h('span', { className: 'title' }), kept: h('small'), log: h('div', { className: 'log' }), progress: h('div') };
    pane.replaceChildren(h('div', { className: 'top' }, tool('←', 'Back to messages', () => open(null)), parts.title), parts.kept, parts.log, parts.progress, strip, tray,
      h('div', { className: 'composer' },
        it ? '' : tool('＋', 'Attach a file', toggle('file', () => [btn('Share from my files', safe(fromMyFiles)), btn('Attach files or images', async () => pickFiles())])),
        text, tool('GIF', 'Send a GIF', safe(async () => data.giphy ? giphyPicker(data.giphy, gif, async url => { try { await post('/api/chat/messages', { channel: chatOpen, url }); } catch (e) { play('error'); throw e; }
          play('send'); await load(); }) : gif.click())),
        tool('😊', 'Emoji', toggle('emoji', () => EMOJI.map(e => tool(e, e, () => { text.value += e; text.focus(); })))),
        tool('➤', 'Send', send), gif));
    await load();
  }
  chatRefresh = () => { if (view === 'chat' && root.isConnected) load().catch(() => {}); };
  const timer = setInterval(() => {
    if (view !== 'chat' || !root.isConnected) return clearInterval(timer);
    for (const t of root.querySelectorAll('time')) t.textContent = ago(Date.parse(t.dateTime));
  }, 30000);
  data = await api('/api/chat');
  await open(chatOpen);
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
      btn('Edit bio', async () => { const bio = prompt('Your bio (300 characters)', me.bio); if (bio !== null) { await post('/api/bio', { bio }); fill(); } }), me.bio && h('small', { textContent: me.bio }),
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
  const fill = async () => box.replaceChildren(...(await api('/api/sessions')).map(x => row(deviceName(x.agent), h('small', { textContent: `${x.ip}, ${ago(x.at)}${x.current ? ', this device' : ''}` }), !x.current && btn('Sign out', end(x.id)))),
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
const scanBadge = f => f.scan && h('small', { className: f.scan === 'infected' ? 'err' : 'tag', textContent: f.scan === 'clean' ? 'Scanned' : f.scan === 'infected' ? 'Virus: blocked' : 'Not scanned: too large' });
async function commentsFor(owner, name) {
  const list = h('div', { className: 'dropbody' }), input = h('input', { placeholder: 'Add a comment', maxLength: 1000 });
  const fill = async () => list.replaceChildren(...(await api(`/api/comments?owner=${owner}&name=${encodeURIComponent(name)}`)).map(x => row(`${x.who}: ${x.text}`, h('small', { textContent: ago(x.at) }),
    x.mine && btn('Delete', async () => { await del('/api/comments/' + x.id); fill(); }))));
  const send = async () => { try { await post('/api/comments', { owner, name, text: input.value }); input.value = ''; await fill(); } catch (e) { alert(e.message); } };
  input.onkeydown = e => { if (e.key === 'Enter') send(); };
  await fill();
  modal('Comments on ' + name, h('div', { className: 'card' }, list, input, btn('Post', send, '')));
}
function newVersion(name) {
  const pick = h('input', { type: 'file' });
  pick.onchange = async () => {
    const file = pick.files[0];
    if (!file) return;
    const temp = `new-version-${Date.now()}-${name}`.slice(0, 150), box = h('div');
    modal('New version of ' + name, box);
    uploading++;
    const ok = await upload('/api/up/me', new File([file], temp), box);
    uploading--;
    if (ok) { try { await post('/api/replace', { name, with: temp }); document.querySelector('dialog')?.close(); home(); } catch (e) { alert(e.message); } }
  };
  pick.click();
}
async function history_(name) {
  const list = await api('/api/versions?name=' + encodeURIComponent(name));
  modal('Older versions of ' + name, h('div', { className: 'dropbody' }, ...(list.length ? list.map(v => row(new Date(v.at).toLocaleString(), h('small', { textContent: size(v.size) }),
    h('a', { className: 'btn', href: '/d/v/' + v.id, textContent: 'Download' }))) : [h('small', { textContent: 'No older versions.' })])));
}
function requestSection() {
  const box = h('div', { className: 'card' });
  const fill = async () => box.replaceChildren(...(await api('/api/requests')).map(r => row(r.title, h('small', { textContent: `${size(r.used)} of ${size(r.cap)}, ${r.expires < Date.now() ? 'closed' : 'closes ' + new Date(r.expires).toLocaleDateString()}` }),
    copy(location.origin + '/r/' + r.id), btn('Close link', async () => { await del('/api/requests/' + r.id); fill(); }))),
    btn('New request link', async () => {
      const title = prompt('What should they send you?', 'Send me a file'); if (title === null) return;
      const days = prompt('Days the link stays open', '7'), gb = prompt('Most it can receive, in GB', '5');
      await post('/api/requests', { title, days, gb }); fill();
    }));
  fill().catch(() => {});
  return section('File requests', h('small', { textContent: 'Anyone with the link can send you files. They cannot see anything. Files arrive in your Received folder.' }), box);
}
async function requestPage(id) {
  let r;
  try { r = await api('/api/r/' + id); } catch (e) { return app.replaceChildren(h('p', { textContent: e.message })); }
  const list = h('div');
  app.replaceChildren(section(r.title, h('p', { textContent: `Send files to ${r.owner}. Up to ${size(r.left)} left.` }),
    dropzone(async files => { uploading++; for (const f of files) await upload(`/api/r/${id}/up`, f, list); uploading--; }), list));
}
const deviceName = ua => [(ua.match(/iPhone|iPad|Android|Windows|Mac|Linux/) || ['Unknown device'])[0], (ua.match(/Edg|OPR|Firefox|CriOS|Chrome|Safari/) || [''])[0].replace('Edg', 'Edge').replace('CriOS', 'Chrome')].filter(Boolean).join(' · ');
