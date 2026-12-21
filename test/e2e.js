'use strict';
/* End-to-end test: starts the real server on a temp DB and drives the API. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PORT = 18787;
const BASE = `http://127.0.0.1:${PORT}`;
const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dilse-test-')), 'test.db');

let passed = 0;
function check(name, cond, extra) {
  if (!cond) throw new Error(`FAIL: ${name} ${extra ? JSON.stringify(extra) : ''}`);
  passed++;
  console.log(`  ok - ${name}`);
}
async function api(method, p, { token, body, cookie } = {}) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, json, cors: res.headers.get('access-control-allow-origin'), cookie: res.headers.get('set-cookie') || '' };
}

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DB_PATH: dbPath,
      // Dummy Google OAuth sirf authorize URL test ke liye (asli login nahi)
      GOOGLE_CLIENT_ID: 'test-client-id', GOOGLE_CLIENT_SECRET: 'test-secret',
      PUBLIC_BASE_URL: BASE },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });
  try {
    // wait for health
    for (let i = 0; i < 50; i++) {
      try { const r = await api('GET', '/api/health'); if (r.status === 200) break; } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    const health = await api('GET', '/api/health');
    check('health endpoint', health.status === 200 && health.json.ok === true, health);
    check('CORS header present', health.cors === '*', health.cors);

    // Google OAuth authorize URL: normal mail ID chunne ke liye
    // prompt=select_account hona chahiye (passkey app se band nahi hota)
    const gStart = await fetch(BASE + '/auth/google/start', { redirect: 'manual' });
    const gLoc = gStart.headers.get('location') || '';
    const gUrl = new URL(gLoc);
    check('google start redirects to Google', gStart.status === 302 && gUrl.origin + gUrl.pathname === 'https://accounts.google.com/o/oauth2/v2/auth', gLoc);
    check('google authorize prompt=select_account', gUrl.searchParams.get('prompt') === 'select_account', gLoc);
    check('google authorize scope + redirect_uri sahi', gUrl.searchParams.get('scope') === 'openid email profile'
      && gUrl.searchParams.get('redirect_uri') === BASE + '/auth/google/callback'
      && gUrl.searchParams.get('response_type') === 'code' && !!gUrl.searchParams.get('state'), gLoc);
    const providers = await api('GET', '/api/auth/providers');
    check('providers: google on, baaki social off (dummy env)', providers.json.providers.google === true
      && providers.json.providers.facebook === false && providers.json.providers.instagram === false
      && providers.json.providers.apple === false && providers.json.providers.mobile === true, providers.json);

    // 18+ gate + validation
    const underAge = await api('POST', '/api/auth/register', { body: { identifier: 'chotu@example.com', password: 'secret1', age: 16 } });
    check('under-18 register rejected (400)', underAge.status === 400, underAge);
    const badId = await api('POST', '/api/auth/register', { body: { identifier: 'not-an-email', password: 'secret1', age: 25 } });
    check('bad identifier rejected (400)', badId.status === 400, badId);

    // register two users (email + phone)
    const a = await api('POST', '/api/auth/register', { body: { identifier: 'gajender@example.com', password: 'secret1', age: 26 } });
    check('user A register (201 + token)', a.status === 201 && !!a.json.token, a);
    const b = await api('POST', '/api/auth/register', { body: { identifier: '+91 98765 43210', password: 'secret2', age: 24 } });
    check('user B register by phone (201 + token)', b.status === 201 && !!b.json.token, b);
    const dup = await api('POST', '/api/auth/register', { body: { identifier: 'gajender@example.com', password: 'secret1', age: 26 } });
    check('duplicate register rejected (409)', dup.status === 409, dup);

    // login: wrong then right
    const wrong = await api('POST', '/api/auth/login', { body: { identifier: 'gajender@example.com', password: 'galat' } });
    check('wrong password rejected (401)', wrong.status === 401, wrong);
    const loginA = await api('POST', '/api/auth/login', { body: { identifier: 'gajender@example.com', password: 'secret1' } });
    check('user A login', loginA.status === 200 && !!loginA.json.token, loginA);
    const noAuth = await api('GET', '/api/discover');
    check('discover without token rejected (401)', noAuth.status === 401, noAuth);

    const tokenA = loginA.json.token;
    const tokenB = b.json.token;
    const idA = a.json.user.id;
    const idB = b.json.user.id;

    // profiles
    const profA = await api('PUT', '/api/profile', { token: tokenA, body: { name: 'Gajender', age: 26, gender: 'Ladka', city: 'Delhi', area: 'Paschim Vihar', bio: 'Chai aur dost.', interests: ['Chai', 'Cricket', 'Filmein'], looking: 'Serious relationship' } });
    check('profile A saved', profA.status === 200 && profA.json.profile.name === 'Gajender', profA);
    const profB = await api('PUT', '/api/profile', { token: tokenB, body: { name: 'Priya', age: 24, gender: 'Ladki', city: 'Delhi', area: 'Rohini', bio: 'Purane gaane pasand.', interests: ['Chai', 'Purane gaane'], looking: 'Serious relationship' } });
    check('profile B saved', profB.status === 200 && profB.json.profile.name === 'Priya', profB);
    const badProf = await api('PUT', '/api/profile', { token: tokenA, body: { name: 'X', age: 17, gender: 'Ladka' } });
    check('under-18 profile rejected (400)', badProf.status === 400, badProf);


    // real photo upload: chhoti JPEG save + discover mein dikhe, badi/galat reject
    const tinyJpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==';
    const photoSave = await api('PUT', '/api/profile', { token: tokenA, body: { name: 'Gajender', age: 26, gender: 'Ladka', city: 'Delhi', area: 'Paschim Vihar', bio: 'Chai aur dost.', interests: ['Chai', 'Cricket', 'Filmein'], looking: 'Serious relationship', photo: tinyJpeg } });
    check('profile photo save hoti hai', photoSave.status === 200 && photoSave.json.profile.photo === tinyJpeg, photoSave.status);
    const photoMe = await api('GET', '/api/me', { token: tokenA });
    check('photo login/session ke baad bhi milti hai', photoMe.json.profile.photo === tinyJpeg, photoMe.json.profile && photoMe.json.profile.photo && photoMe.json.profile.photo.length);
    const discPhoto = await api('GET', '/api/discover?limit=50', { token: tokenB });
    check('discover card ke liye dusre user ko photo milti hai', discPhoto.json.profiles.some((x) => x.id === idA && x.photo === tinyJpeg), discPhoto.json.profiles.map((x) => x.name));
    const hugePhoto = await api('PUT', '/api/profile', { token: tokenA, body: { name: 'Gajender', age: 26, gender: 'Ladka', city: 'Delhi', photo: 'data:image/jpeg;base64,' + 'A'.repeat(300000) } });
    check('bahut badi photo reject hoti hai (413)', hugePhoto.status === 413, hugePhoto.status);
    const badPhoto = await api('PUT', '/api/profile', { token: tokenA, body: { name: 'Gajender', age: 26, gender: 'Ladka', city: 'Delhi', photo: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==' } });
    check('galat type photo reject hoti hai (413)', badPhoto.status === 413, badPhoto.status);
    const photoKeep = await api('PUT', '/api/profile', { token: tokenA, body: { name: 'Gajender', age: 26, gender: 'Ladka', city: 'Delhi', area: 'Paschim Vihar', bio: 'Chai aur dost.', interests: ['Chai', 'Cricket', 'Filmein'], looking: 'Serious relationship' } });
    check('photo na bhejne par purani photo bachi rehti hai', photoKeep.json.profile.photo === tinyJpeg, photoKeep.json.profile.photo && photoKeep.json.profile.photo.length);

    // discovery sees each other, not self
    const discA = await api('GET', '/api/discover?city=Delhi&gender=Ladki', { token: tokenA });
    check('A discovers B first, demo after (filtered)', discA.status === 200 && discA.json.profiles[0].id === idB && discA.json.profiles[0].demo === false && discA.json.profiles.slice(1).every((x) => x.demo === true), discA);
    const discB = await api('GET', '/api/discover', { token: tokenB });
    check('B discovers A first, not self, demo labelled', discB.json.profiles[0].id === idA && !discB.json.profiles.some((x) => x.id === idB) && discB.json.profiles.some((x) => x.demo === true), discB);

    // chat before match must fail (no match id exists); swipe one-way = no match
    const swipeA = await api('POST', '/api/swipe', { token: tokenA, body: { targetId: idB, action: 'like' } });
    check('A likes B, no match yet', swipeA.status === 200 && swipeA.json.matched === false, swipeA);
    const discAfter = await api('GET', '/api/discover', { token: tokenA });
    check('swiped profile leaves discovery', !discAfter.json.profiles.some((x) => x.id === idB), discAfter);

    // mutual like -> match
    const swipeB = await api('POST', '/api/swipe', { token: tokenB, body: { targetId: idA, action: 'super' } });
    check('B super-likes A -> MATCH', swipeB.status === 200 && swipeB.json.matched === true && !!swipeB.json.match.id, swipeB);
    const matchId = swipeB.json.match.id;

    const matchesA = await api('GET', '/api/matches', { token: tokenA });
    check('A matches list has Priya', matchesA.json.matches.length === 1 && matchesA.json.matches[0].profile.name === 'Priya', matchesA);

    // chat both ways
    const msg1 = await api('POST', `/api/matches/${matchId}/messages`, { token: tokenA, body: { text: 'Hii Priya! Kaise ho?' } });
    check('A sends chat message (201)', msg1.status === 201, msg1);
    const msg2 = await api('POST', `/api/matches/${matchId}/messages`, { token: tokenB, body: { text: 'Hii! Main badhiya, tum batao?' } });
    check('B replies (201)', msg2.status === 201, msg2);
    const thread = await api('GET', `/api/matches/${matchId}/messages`, { token: tokenA });
    check('thread has 2 messages in order', thread.json.messages.length === 2 && thread.json.messages[0].fromMe === true && thread.json.messages[1].fromMe === false, thread);

    // third user cannot read the thread
    const c = await api('POST', '/api/auth/register', { body: { identifier: 'teesra@example.com', password: 'secret3', age: 30 } });
    await api('PUT', '/api/profile', { token: c.json.token, body: { name: 'Teesra', age: 30, gender: 'Ladka', city: 'Noida' } });
    const snoop = await api('GET', `/api/matches/${matchId}/messages`, { token: c.json.token });
    check('outsider cannot read chat (404)', snoop.status === 404, snoop);

    // report + block: B blocks A -> match/chat/discovery cut off
    const report = await api('POST', '/api/report', { token: tokenB, body: { targetId: idA, reason: 'test report' } });
    check('report saved (201)', report.status === 201, report);
    const block = await api('POST', '/api/block', { token: tokenB, body: { targetId: idA } });
    check('block saved', block.status === 200 && block.json.blocked === true, block);
    const chatAfterBlock = await api('POST', `/api/matches/${matchId}/messages`, { token: tokenA, body: { text: 'hello?' } });
    check('chat after block rejected (403)', chatAfterBlock.status === 403, chatAfterBlock);
    const matchesAfterBlock = await api('GET', '/api/matches', { token: tokenB });
    check('blocked match hidden from list', matchesAfterBlock.json.matches.length === 0, matchesAfterBlock);

    // demo profiles: liked-you, instant demo match, canned reply
    const likedYou = await api('GET', '/api/liked-you', { token: tokenA });
    check('liked-you has labelled demo profiles', likedYou.json.profiles.length > 0 && likedYou.json.profiles.every((x) => x.demo && x.likesYou), likedYou);
    const demoSwipe = await api('POST', '/api/swipe', { token: tokenA, body: { targetId: 'demo-priya', action: 'like' } });
    check('liking demo profile matches', demoSwipe.json.matched === true && demoSwipe.json.match.profile.demo === true, demoSwipe);
    const demoMsg = await api('POST', `/api/matches/${demoSwipe.json.match.id}/messages`, { token: tokenA, body: { text: 'Hii!' } });
    check('demo chat canned reply', demoMsg.status === 201 && !!demoMsg.json.demoReply && demoMsg.json.demoReply.fromMe === false, demoMsg);

    // gender-aware default: ladka ko ladkiyan, ladki ko ladke (demo samet)
    const discMale = await api('GET', '/api/discover?limit=50', { token: tokenA });
    check('male default discover sirf Ladki profiles', discMale.json.profiles.length > 0 && discMale.json.profiles.every((x) => x.gender === 'Ladki'), discMale.json.profiles.map((x) => x.name + '/' + x.gender));
    const discFemale = await api('GET', '/api/discover?limit=50', { token: tokenB });
    check('female default discover sirf Ladka profiles', discFemale.json.profiles.length > 0 && discFemale.json.profiles.every((x) => x.gender === 'Ladka'), discFemale.json.profiles.map((x) => x.name + '/' + x.gender));
    check('40 demo: male ko 19+ ladki demo (Priya swipe ke baad)', discMale.json.profiles.filter((x) => x.demo && x.gender === 'Ladki').length >= 19, discMale.json.profiles.length);
    check('40 demo: female ko 20 ladke demo profiles', discFemale.json.profiles.filter((x) => x.demo && x.gender === 'Ladka').length >= 20, discFemale.json.profiles.length);
    const likedMale = await api('GET', '/api/liked-you', { token: tokenA });
    check('male liked-you sirf ladkiyan, max 7 featured', likedMale.json.profiles.length > 0 && likedMale.json.profiles.length <= 7 && likedMale.json.profiles.every((x) => x.gender === 'Ladki' && x.featured), likedMale.json.profiles.map((x) => x.name));
    const likedFemale = await api('GET', '/api/liked-you', { token: tokenB });
    check('female liked-you sirf ladke, max 7 featured', likedFemale.json.profiles.length > 0 && likedFemale.json.profiles.length <= 7 && likedFemale.json.profiles.every((x) => x.gender === 'Ladka' && x.featured), likedFemale.json.profiles.map((x) => x.name));
    const wrongDemo = await api('POST', '/api/swipe', { token: tokenA, body: { targetId: 'demo-kunal', action: 'like' } });
    check('ladka ka ladka demo se match nahi banta', wrongDemo.json.matched === false && wrongDemo.json.demoMatchBlocked === true, wrongDemo);

    // context-aware demo replies: har jawab alag, baat ke hisaab se
    const seq = ['Bola na', 'Nhi', 'Shaadi ke baare mein kya sochti ho?', 'Main Delhi mein rehta hoon, mera business hai', 'Mujhe chai bahut pasand hai', 'Ok', 'Haan', 'Tum kahan rehti ho?', 'Film dekhna pasand hai'];
    const replies = [demoMsg.json.demoReply.text];
    for (const text of seq) {
      const r = await api('POST', `/api/matches/${demoSwipe.json.match.id}/messages`, { token: tokenA, body: { text } });
      check('demo reply aaya: ' + text, r.status === 201 && !!r.json.demoReply, r);
      replies.push(r.json.demoReply.text);
    }
    check('demo replies kabhi repeat nahi hote', new Set(replies).size === replies.length, replies);
    check('Bola na par sorry + topic badla', /sorry/i.test(replies[1]), replies[1]);
    check('shaadi wala purana canned sawal repeat nahi', !replies.some((x) => x === 'Shaadi ko lekar aapke kya vichaar hain?'), replies);

    // profile ID, partner prefs, search by ID, spotlight, biodata, kundli, DOB
    check('register returns DilSe Profile ID', /^DS\d{6}$/.test(a.json.user.profileCode || ''), a.json.user);
    check('profile carries Profile ID + avatar field', profA.json.profile.profileCode === a.json.user.profileCode && 'avatar' in profA.json.profile, profA.json.profile);
    const prefs = await api('PUT', '/api/partner-preferences', { token: tokenA, body: { minAge: 21, maxAge: 35, city: 'Noida', gender: 'Ladka', looking: '' } });
    check('partner preferences saved', prefs.status === 200 && prefs.json.partnerPreferences.city === 'Noida', prefs);
    const prefsGet = await api('GET', '/api/partner-preferences', { token: tokenA });
    check('partner preferences read back', prefsGet.json.partnerPreferences.minAge === 21 && prefsGet.json.partnerPreferences.gender === 'Ladka', prefsGet);
    const discPrefs = await api('GET', '/api/discover', { token: tokenA });
    check('discover uses saved partner preferences', discPrefs.json.profiles.some((x) => x.id === c.json.user.id) && discPrefs.json.profiles.every((x) => x.city === 'Noida' && x.gender === 'Ladka'), discPrefs.json.profiles.map((x) => x.name));
    const prefsSab = await api('PUT', '/api/partner-preferences', { token: tokenA, body: { minAge: 18, maxAge: 99, city: '', gender: 'Sab', looking: '' } });
    check('explicit Sab partner preference save hoti hai', prefsSab.status === 200 && prefsSab.json.partnerPreferences.gender === 'Sab', prefsSab);
    const discSab = await api('GET', '/api/discover?limit=50', { token: tokenA });
    check('Sab chunne par dono gender dikhte hain', discSab.json.profiles.some((x) => x.gender === 'Ladka') && discSab.json.profiles.some((x) => x.gender === 'Ladki'), discSab.json.profiles.map((x) => x.gender));
    const byId = await api('GET', `/api/profile-by-id/${c.json.user.profileCode}`, { token: tokenA });
    check('search by Profile ID finds user', byId.status === 200 && byId.json.profile.id === c.json.user.id, byId);
    const byIdBad = await api('GET', '/api/profile-by-id/DS000000', { token: tokenA });
    check('unknown Profile ID 404', byIdBad.status === 404, byIdBad);
    const spot = await api('POST', '/api/spotlight', { token: c.json.token, body: {} });
    check('spotlight activates free', spot.status === 200 && spot.json.spotlight === true, spot);
    const discSpot = await api('GET', '/api/discover?city=Noida&gender=Ladka', { token: tokenA });
    check('spotlight profile flagged in discover', discSpot.json.profiles.some((x) => x.id === c.json.user.id && x.spotlight === true), discSpot.json.profiles);
    const biodata = await api('GET', '/api/biodata', { token: tokenA });
    check('biodata text has name + Profile ID', biodata.status === 200 && biodata.json.biodata.includes('Gajender') && biodata.json.biodata.includes(a.json.user.profileCode), biodata);
    const kundli = await api('GET', `/api/kundli/${c.json.user.id}`, { token: tokenA });
    check('kundli basic score out of 36', kundli.status === 200 && kundli.json.kundli.score >= 18 && kundli.json.kundli.score <= 36 && kundli.json.kundli.outOf === 36, kundli);
    const dobUnder = await api('POST', '/api/auth/register', { body: { identifier: 'dobchotu@example.com', password: 'secret1', dob: '2020-01-01' } });
    check('DOB under-18 register rejected (400)', dobUnder.status === 400, dobUnder);
    const dobOk = await api('POST', '/api/auth/register', { body: { identifier: 'dobok@example.com', password: 'secret1', dob: '2000-06-15' } });
    check('DOB register works + Profile ID', dobOk.status === 201 && /^DS\d{6}$/.test(dobOk.json.user.profileCode || ''), dobOk);
    const dobProf = await api('PUT', '/api/profile', { token: dobOk.json.token, body: { name: 'Dob User', dob: '2000-06-15', gender: 'Other', city: 'Delhi', avatar: 'curly|#7c3aed|#ede9fe', interests: ['Chai'] } });
    check('profile from DOB computes age + avatar', dobProf.status === 200 && dobProf.json.profile.age >= 25 && dobProf.json.profile.avatar.startsWith('curly|'), dobProf);

    // regression: screenshot wala profile submit (5 interests, chhota bio, avatar khaali)
    const shot = await api('POST', '/api/auth/register', { body: { identifier: 'shotuser@example.com', password: 'secret1', age: 26, dob: '2000-01-15' } });
    const shotProf = await api('PUT', '/api/profile', { token: shot.json.token, body: { name: 'Gajender', age: 26, dob: '2000-01-15', city: 'Delhi', area: 'Paschim Vihar', work: '', gender: 'Ladka', show: 'Ladki', looking: 'Serious relationship', interests: ['Cricket', 'Khana banana', 'Kitabein', 'Bike ride', 'Photography'], avatar: '', bio: 'Delhi we hu' } });
    check('screenshot profile (5 interests, bio, no avatar) save hoti hai', shotProf.status === 200 && shotProf.json.profile.interests.length === 5, shotProf);
    const homeHtml = await (await fetch(BASE + '/')).text();
    check('frontend submit loading + visible error + default avatar hai',
      homeHtml.includes('Profile ban rahi hai') && homeHtml.includes('toast(msg)') && homeHtml.includes('step==="avatar"&&!selectedAvatar'));

    // login persistence: 90-din cookie, cookie se /api/me, frontend draft/autofill
    const persist = await api('POST', '/api/auth/login', { body: { identifier: 'shotuser@example.com', password: 'secret1' } });
    check('login par 90 din ki session cookie milti hai',
      persist.status === 200 && persist.cookie.includes('dilse_session=') && persist.cookie.includes('Max-Age=' + 90 * 86400) && persist.cookie.includes('HttpOnly'), persist.cookie);
    const cookieMe = await api('GET', '/api/me', { cookie: persist.cookie.split(';')[0] });
    check('sirf cookie se session restore hota hai (localStorage saaf ho tab bhi)',
      cookieMe.status === 200 && cookieMe.json.profile && cookieMe.json.profile.name === 'Gajender', cookieMe);
    check('frontend: last-login autofill + profile draft + token network error par nahi mitta',
      homeHtml.includes('dilse_last_login') && homeHtml.includes('dilse_profile_draft')
      && homeHtml.includes('autocomplete="username tel-national"')
      && homeHtml.includes('e.status===401') && homeHtml.includes('90 din tak save'));

    check('professional polish: DEMO badge hai, AI-sounding copy nahi, version/support hai',
      homeHtml.includes('DEMO PROFILE') && homeHtml.includes('DilSe v1.0')
      && homeHtml.includes('sedel0866@gmail.com') && homeHtml.includes('/privacy')
      && !homeHtml.includes('SAB FREE') && !homeHtml.includes('bilkul free')
      && !homeHtml.includes('Server jaag raha hai') && !homeHtml.includes('Backend check ho raha hai'));


    check('profile tab + photo upload + 5 bottom nav labels hain',
      homeHtml.includes('id="ob-photo"') && homeHtml.includes('accept="image/*"')
      && homeHtml.includes('Apni asli photo lagao') && homeHtml.includes('Photo insights')
      && homeHtml.includes('Abhi sab free hai') && homeHtml.includes('Kya-kya shamil hai')
      && homeHtml.includes('>Profile</span>') && homeHtml.includes('>Discover</span>')
      && homeHtml.includes('>People</span>') && homeHtml.includes('>Liked You</span>')
      && homeHtml.includes('>Chats</span>') && homeHtml.includes('profileCompleteness')
      && homeHtml.includes('processPhotoFile') && homeHtml.includes('DEMO PROFILE'));

    check('PWA install obvious hai: bade button, iPhone steps, Android prompt, standalone hide',
      homeHtml.includes('App install karo') && homeHtml.includes('install-trigger')
      && homeHtml.includes('id="ov-install"') && homeHtml.includes('Add to Home Screen')
      && homeHtml.includes('beforeinstallprompt') && homeHtml.includes('display-mode: standalone')
      && homeHtml.includes('navigator.standalone') && homeHtml.includes("register('/sw.js')"));


    // registration loop fix: snapshot auto-restore (server wipe ke baad refill nahi)
    check('frontend: profile snapshot + auto-restore + complete user ko registration nahi',
      homeHtml.includes('dilse_profile_snapshot') && homeHtml.includes('maybeRestoreProfile')
      && homeHtml.includes('saveSnapshot(me)') && homeHtml.includes('fillFormFromSnapshot')
      && homeHtml.includes('purani profile wapas lag gayi')
      && homeHtml.includes('free hosting reset ho sakta hai')
      && homeHtml.includes('state.onboarded&&!WIZ.editing&&profileIsComplete(state.me)'));
    // wipe simulation: naya account (jaise DB reset ke baad wahi aadmi) + snapshot PUT
    const wipe = await api('POST', '/api/auth/register', { body: { identifier: 'wipeuser@example.com', password: 'secret1', age: 26, dob: '2000-01-15' } });
    const wipeMe = await api('GET', '/api/me', { token: wipe.json.token });
    check('wipe ke baad server profile khaali hoti hai (restore ki zaroorat)', wipeMe.status === 200 && !wipeMe.json.profile, wipeMe);
    const snapBody = { name: 'Gajender', age: 26, dob: '2000-01-15', city: 'Delhi', area: 'Paschim Vihar', work: 'Apna business', gender: 'Ladka', show: 'Ladki', looking: 'Serious relationship', interests: ['Cricket', 'Chai', 'Filmein'], avatar: '', photo: '', bio: 'Delhi se hu, serious rishta chahiye.', visible: true };
    const restored = await api('PUT', '/api/profile', { token: wipe.json.token, body: snapBody });
    const wipeMe2 = await api('GET', '/api/me', { token: wipe.json.token });
    check('snapshot PUT se profile bina refill restore ho jati hai',
      restored.status === 200 && wipeMe2.json.profile && wipeMe2.json.profile.name === 'Gajender'
      && wipeMe2.json.profile.area === 'Paschim Vihar' && wipeMe2.json.profile.interests.length === 3, wipeMe2);

    // account deletion
    const del = await api('DELETE', '/api/me', { token: c.json.token });
    check('account delete works', del.status === 200 && del.json.deleted === true, del);
    const meAfter = await api('GET', '/api/me', { token: c.json.token });
    check('deleted account token dead (401)', meAfter.status === 401, meAfter);

    console.log(`\nALL ${passed} CHECKS PASSED`);
  } finally {
    server.kill('SIGTERM');
    if (process.env.VERBOSE) console.log(serverLog);
  }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
