'use strict';
async function signIn(v) {
  const r = await post('/api/signin', v);
  if (!r.mfa) return home();
  app.replaceChildren(form(r.mfa === 'email' ? 'Enter the code we emailed' : 'Enter your authenticator code', [['code', 'Code (or a recovery code)']], 'Verify',
    async c => { await post('/api/signin', { ...v, ...c }); home(); }));
}
function providerButtons(mode, invite = '') {
  const box = h('div', { className: 'bar' });
  api('/api/providers').then(list => box.append(...list.map(p => h('a', { className: 'btn', textContent: `${mode === 'join' ? 'Sign up' : mode === 'link' ? 'Link' : 'Sign in'} with ${p.label}`,
    href: `/auth/${p.id}/start?mode=${mode}&invite=${encodeURIComponent(invite)}` })))).catch(() => {});
  return box;
}
function securitySection() {
  const box = h('div', { className: 'stack' }, h('small', { textContent: 'Loading…' }));
  const ask = () => prompt('Your CRATE password');
  const run = fn => async () => { await fn(); fill(); };
  const enrol = type => run(async () => {
    const password = ask(); if (!password) return;
    const r = await post('/api/2fa', { action: type, password });
    const code = prompt(type === 'app' ? `In your authenticator app, add a key by hand:\n${r.secret}\nThen type the 6-digit code.` : 'Type the code we emailed you.');
    if (!code) return;
    const done = await post('/api/2fa', { action: 'confirm', type, code, password });
    prompt('Save these one-time recovery codes somewhere safe. They are shown once.', done.recovery.join(' '));
  });
  const fill = async () => {
    const [{ mfa }, linked] = await Promise.all([post('/api/2fa', { action: 'status' }), api('/api/links-status')]);
    box.replaceChildren(h('small', { textContent: mfa ? `Two-factor is on (${mfa === 'app' ? 'authenticator app' : 'email code'}).` : 'Two-factor is off.' }),
      mfa ? btn('Turn two-factor off', run(async () => { const password = ask(); if (password) await post('/api/2fa', { action: 'off', password }); }))
        : h('div', { className: 'bar' }, btn('Use an authenticator app', enrol('app')), btn('Use email codes', enrol('email'))),
      ...linked.map(p => btn('Unlink ' + p, run(async () => { const password = ask(); if (password) await post('/api/unlink', { provider: p, password }); }))),
      providerButtons('link'),
    );
  };
  fill().catch(e => box.replaceChildren(h('p', { className: 'err', textContent: 'Could not load these settings: ' + e.message })));
  return section('Sign-in and two-factor', box);
}
function signinAdmin() {
  const el = section('Sign-in and Windows app');
  let tab = '';
  const fill = async () => {
    const d = await api('/api/admin/signin'), names = { google: 'Google', microsoft: 'Microsoft', domain: 'Work or school' };
    const copyBtn = text => btn('Copy', async () => navigator.clipboard ? navigator.clipboard.writeText(text) : prompt('Copy', text));
    const providerForm = id => {
      const p = d.providers[id] || {};
      const f = form(names[id], [['id', 'Client ID'], ['secret', 'Client secret', 'password'], ...(id === 'microsoft' ? [['tenant', 'Tenant ID (optional)']] : id === 'domain' ? [['issuer', 'Issuer (https)'], ['label', 'Button name']] : [])],
        'Save', async v => { await post('/api/admin/signin', { ...v, provider: id }); fill(); });
      for (const i of f.querySelectorAll('input')) if (i.name !== 'secret') i.value = p[i.name] || '';
      if (p.secret) {
        const label = f.querySelector('input[name=secret]').parentElement;
        label.hidden = true;
        label.after(btn('Secret saved ••••  Replace', async () => { label.hidden = false; }));
      }
      return f;
    };
    el.replaceChildren(h('h2', { textContent: 'Sign-in and Windows app' }),
      h('div', { className: 'grid2' },
        row('Callback: ' + (d.redirect || 'set PUBLIC_URL in .env'), d.redirect && copyBtn(d.redirect)),
        row('App address: ' + (d.appUrl || 'not set'), d.appUrl && copyBtn(d.appUrl), btn('Change', async () => { const appUrl = prompt('Address the Windows app opens', d.appUrl); if (appUrl !== null) { await post('/api/admin/signin', { appUrl }); fill(); } }))),
      h('div', { className: 'bar' }, ...Object.entries(names).map(([id, n]) => h('button', { className: 'folder' + (tab === id ? ' on' : ''), textContent: `${n}: ${d.providers[id]?.secret ? 'on' : 'off'}`, onclick: () => { tab = tab === id ? '' : id; fill(); } }))),
      tab ? providerForm(tab) : '',
      ...d.users.map(u => btn(`Reset two-factor for ${u.name}`, async () => { if (confirm('Reset two-factor for ' + u.name + '?')) { await post('/api/admin/reset2fa', { uid: u.id }); fill(); } })));
  };
  fill().catch(() => {});
  return el;
}
const notice = new URLSearchParams(location.search).get('msg');
if (notice) { history.replaceState(null, '', '/'); setTimeout(() => alert(notice.slice(0, 200)), 100); }
const releaseList = list => h('div', { className: 'dropbody' }, ...list.flatMap(r => [h('h3', { textContent: 'Version ' + r.version }), h('ul', {}, ...r.notes.map(n => h('li', { textContent: n })))]));
// Plain DOM here: this file loads before app.js defines its helpers.
const versionLabel = Object.assign(document.createElement('button'), { className: 'version', disabled: true });
function allowChangelog(url) {
  versionLabel.disabled = false;
  versionLabel.textContent = versionLabel.dataset.v + ' · Change log';
  versionLabel.onclick = () => api(url).then(list => modal('Change log', releaseList(list))).catch(e => alert(e.message));
}
async function versionTag(kind) {
  document.body.append(versionLabel);
  const { version } = await api('/api/app-version');
  versionLabel.dataset.v = versionLabel.textContent = 'v' + version;
  if (kind === 'admin') allowChangelog('/api/admin/changelog');
}
async function whatsNew() {
  const news = await api('/api/whatsnew');
  versionLabel.dataset.v = versionLabel.textContent = 'v' + news.version;
  if (news.announce) document.querySelector('header').after(h('p', { className: 'announce', textContent: news.announce }));
  if (news.staff) allowChangelog('/api/changelog');
  if (news.releases.length) modal("What's new", releaseList(news.releases), () => post('/api/whatsnew').catch(() => {}));
}
function appSection() {
  return section('Windows app', h('div', { className: 'stack' }, h('a', { className: 'btn', href: '/app/CRATE.exe', textContent: 'Download Windows app' }),
    h('small', { textContent: 'Opens CRATE in an Edge or Chrome window. Closing it stops uploads; add the same file again to resume. It does not run in the tray.' })));
}
// Groups the sections already on screen into tabs, by heading.
const tabChoice = {};
function tabbed(page, rules, other) {
  const kids = [...app.children], where = el => rules.find(r => r[1].test(el.querySelector('h1,h2')?.textContent || ''))?.[0] || other;
  const names = [...rules.map(r => r[0]), other].filter(n => kids.some(k => where(k) === n));
  const bar = h('nav', { className: 'tabs' });
  const show = name => {
    tabChoice[page] = name;
    for (const k of kids) k.hidden = where(k) !== name;
    bar.replaceChildren(...names.map(n => h('button', { className: n === name ? 'on' : '', textContent: n, onclick: () => show(n) })));
  };
  app.prepend(bar);
  show(names.includes(tabChoice[page]) ? tabChoice[page] : names[0]);
}
function toolsSection() {
  const box = h('div', { className: 'stack' });
  const send = async body => { try { await post('/api/admin/tools', body); fill(); return true; } catch (e) { alert(e.message); } };
  const fill = async () => {
    const d = await api('/api/admin/tools');
    const who = h('select', { ariaLabel: 'Account to sign out' }, ...d.users.map(u => h('option', { value: u.id, textContent: u.name })));
    box.replaceChildren(
      h('small', { textContent: `Up ${d.hours} hours on Node ${d.node}. Email ${d.mail ? 'is' : 'is not'} set up.` }),
      btn('Announcement: ' + (d.announce || 'none'), async () => { const announce = prompt('Shown to everyone at the top of the page. Leave empty to clear.', d.announce); if (announce !== null) await send({ announce }); }),
      btn(`Storage limit for new accounts: ${d.quota} GB`, async () => { const quota = Number(prompt('GB', d.quota)); if (quota > 0) await send({ quota }); }),
      btn('Send a test email', async () => { const testmail = prompt('Send to'); if (testmail && await send({ testmail })) alert('Sent'); }),
      d.users.length ? h('div', { className: 'bar' }, who, btn('Sign this account out everywhere', async () => { await send({ signout: who.value }); })) : '',
      h('a', { className: 'btn', href: '/api/admin/audit.csv', textContent: 'Download audit log (CSV)' }));
  };
  fill().catch(() => {});
  return section('Admin tools', box);
}
