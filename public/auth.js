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
  const box = h('div', {}, h('small', { textContent: 'Loading…' }));
  const ask = () => prompt('Your CrateDrop password');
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
      h('a', { className: 'btn', href: '/app/CrateDrop.exe', textContent: 'Download Windows app' }),
      h('small', { textContent: 'The Windows app opens CrateDrop in an Edge or Chrome window. Closing it stops uploads; add the same file again to resume. It does not run in the tray.' }));
    api('/api/app-version').then(v => box.append(h('small', { textContent: 'CrateDrop version ' + v.version })));
  };
  fill().catch(e => box.replaceChildren(h('p', { className: 'err', textContent: 'Could not load these settings: ' + e.message })));
  return section('Sign-in and app', box);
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
