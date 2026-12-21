'use strict';
/* Optional UI integration test. Needs jsdom (not a backend dependency):
   npm install jsdom   then   node test/ui_test.js
   The dependency-free API test is test/e2e.js (npm test). */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { JSDOM } = require('jsdom');

const API_PORT = 18788;
const API = `http://127.0.0.1:${API_PORT}`;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let passed = 0;
function check(name, cond, extra) {
  if (!cond) throw new Error(`FAIL: ${name} :: ${String(extra).slice(0, 300)}`);
  passed++; console.log('  ok -', name);
}
async function api(method, p, token, body) {
  const res = await fetch(API + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json() };
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dilse-ui-'));
  const backend = spawn(process.execPath, [path.join(os.homedir(), 'workspace/dating-app-backend/server.js')],
    { env: { ...process.env, PORT: String(API_PORT), HOST: '127.0.0.1', DB_PATH: path.join(tmp, 't.db') }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 50; i++) { try { const r = await fetch(API + '/api/health'); if (r.ok) break; } catch {} await sleep(100); }

    const priya = await api('POST', '/api/auth/register', null, { identifier: 'priya@example.com', password: 'secret2', age: 24 });
    await api('PUT', '/api/profile', priya.json.token, { name: 'Priya', age: 24, gender: 'Ladki', city: 'Delhi', area: 'Rohini', bio: 'Purane gaane pasand.', interests: ['Chai', 'Purane gaane', 'Filmein'], looking: 'Serious relationship' });

    const html = fs.readFileSync(path.join(os.homedir(), 'workspace/your_files/dating-app/dating-app-live.html'), 'utf8');
    const dom = new JSDOM(html, {
      url: `http://127.0.0.1:9999/dating-app-live.html?api=${encodeURIComponent(API)}`,
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      beforeParse(window) {
        window.fetch = fetch;
        window.AbortController = AbortController;
        window.scrollTo = () => {};
        window.HTMLElement.prototype.scrollIntoView = () => {};
        window.HTMLElement.prototype.setPointerCapture = () => {};
      },
    });
    const { document } = dom.window;
    const $ = (id) => document.getElementById(id);
    await sleep(2000);

    check('mode pill shows LIVE', $('mode-pill').textContent === 'LIVE', $('mode-pill').textContent);
    check('onboarding note says LIVE', $('ob-mode-note').textContent.includes('LIVE'), $('ob-mode-note').textContent);

    $('ob-name').value = 'Gajender';
    $('ob-age').value = '26';
    $('ob-identifier').value = 'gajender@example.com';
    $('ob-password').value = 'secret1';
    document.querySelector('#ob-gender .chip[data-v="Ladka"]').click();
    document.querySelector('#ob-show .chip[data-v="Ladki"]').click();
    ['Chai', 'Cricket', 'Filmein'].forEach(i => document.querySelector(`#ob-interests .chip[data-v="${i}"]`).click());
    $('ob-adult').click();
    $('ob-start').click();
    await sleep(2500);

    const deckText = $('deck').textContent;
    check('discovery shows real Priya from backend', deckText.includes('Priya'), deckText.slice(0, 200));
    check('no DEMO PROFILE chip in live card', !deckText.includes('DEMO PROFILE'), deckText.slice(0, 200));
    check('disc sub says asli profiles', $('disc-sub').textContent.includes('asli'), $('disc-sub').textContent);

    const gaj = await api('POST', '/api/auth/login', null, { identifier: 'gajender@example.com', password: 'secret1' });
    check('UI-registered account exists on backend', gaj.status === 200 && gaj.json.profile.name === 'Gajender', JSON.stringify(gaj.json).slice(0, 200));
    await api('POST', '/api/swipe', priya.json.token, { targetId: gaj.json.user.id, action: 'like' });

    $('act-like').click();
    await sleep(2000);
    check('match modal appears', $('ov-match').classList.contains('show'), $('ov-match').className);

    $('match-chat').click();
    await sleep(1200);
    $('composer-input').value = 'Hii Priya, UI se message!';
    $('composer-send').click();
    await sleep(1200);
    const matches = await api('GET', '/api/matches', priya.json.token);
    const thread = await api('GET', `/api/matches/${matches.json.matches[0].id}/messages`, priya.json.token);
    check('UI chat message saved on backend', thread.json.messages.some(m => m.text.includes('UI se message')), JSON.stringify(thread.json));

    await api('POST', `/api/matches/${matches.json.matches[0].id}/messages`, priya.json.token, { text: 'Hii Gajender! Reply backend se.' });
    $('thread-back').click();
    await sleep(500);
    document.querySelector('[data-thread]').click();
    await sleep(1500);
    check('backend reply visible in UI chat', $('msgs').textContent.includes('Reply backend se'), $('msgs').textContent.slice(0, 300));

    // Report/block wiring from detail sheet
    $('thread-menu').click();
    await sleep(500);
    $('d-report').click();
    await sleep(800);
    check('report sent without error toast', !$('toast').textContent.toLowerCase().includes('galat'), $('toast').textContent);

    // Demo fallback: fresh DOM, api pointing nowhere
    const dom2 = new JSDOM(html, {
      url: 'http://127.0.0.1:9999/dating-app-live.html?api=http://127.0.0.1:1',
      runScripts: 'dangerously', pretendToBeVisual: true,
      beforeParse(window) {
        window.fetch = fetch; window.AbortController = AbortController;
        window.HTMLElement.prototype.scrollIntoView = () => {};
        window.HTMLElement.prototype.setPointerCapture = () => {};
      },
    });
    await sleep(2000);
    check('unreachable backend -> DEMO mode', dom2.window.document.getElementById('mode-pill').textContent === 'DEMO',
      dom2.window.document.getElementById('mode-pill').textContent);
    dom2.window.close();
    dom.window.close();

    console.log(`\nALL ${passed} UI CHECKS PASSED`);
  } finally {
    backend.kill('SIGTERM');
  }
}
main().catch(e => { console.error(e.message); process.exit(1); });
