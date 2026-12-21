'use strict';
/*
 * DilSe backend — zero dependencies.
 * Node >= 22.5 (uses built-in node:sqlite). Tested on Node 24.
 * Run:  node server.js        (PORT env, default 8787)
 * Data: SQLite file at DB_PATH env, default ./data/dilse.db
 */
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'dilse.db');
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 30);
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
// The app frontend lives next to this file; GET / serves it so the backend
// URL itself opens the live app. Fixed path only — no user input, no traversal.
const INDEX_PATH = path.join(__dirname, 'public', 'index.html');
let INDEX_HTML = null;
try { INDEX_HTML = fs.readFileSync(INDEX_PATH); } catch { INDEX_HTML = null; }
const ADMIN_PATH = path.join(__dirname, 'public', 'admin.html');
let ADMIN_HTML = null;
try { ADMIN_HTML = fs.readFileSync(ADMIN_PATH); } catch { ADMIN_HTML = null; }
// Admin password order: panel se badla hua (DB admin_settings) > env
// ADMIN_PASSWORD > hashed default (hash only, plaintext owner ko privately).
// Bhool jao to env ADMIN_PASSWORD set karke login = reset (DB password saaf).
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const ADMIN_PASSWORD_HASH = 'scrypt$b64d3419d4a0e252c3c85f8f85478db4$bacd23402318981055a5e88d583254fc43e062bb45909d1484e6d3bbf90f73f290be8a5b2c7d7de47abeea48a70c62f16b7e0d9b0b2513d2c3a8701349f42bd8';
const ADMIN_SESSION_HOURS = Number(process.env.ADMIN_SESSION_HOURS || 24);
// PWA files (manifest, service worker, icons) — fixed allowlist only,
// fixed paths, no user input, so no path traversal.
const STATIC_FILES = {
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
  '/icon-maskable-512.png': ['icon-maskable-512.png', 'image/png'],
  '/apple-touch-icon.png': ['apple-touch-icon.png', 'image/png'],
  '/wallpaper.webp': ['wallpaper.webp', 'image/webp'],
};
const STATIC_CACHE = {};
for (const [route, [file]] of Object.entries(STATIC_FILES)) {
  try { STATIC_CACHE[route] = fs.readFileSync(path.join(__dirname, 'public', file)); }
  catch { STATIC_CACHE[route] = null; }
}

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    identifier TEXT NOT NULL UNIQUE,          -- normalised email or phone
    password_hash TEXT NOT NULL,              -- scrypt$salt$hash (hex)
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,              -- sha256 of the bearer token
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS profiles (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    age INTEGER NOT NULL CHECK (age >= 18 AND age <= 99),
    gender TEXT NOT NULL,
    city TEXT NOT NULL DEFAULT '',
    area TEXT NOT NULL DEFAULT '',
    bio TEXT NOT NULL DEFAULT '',
    interests TEXT NOT NULL DEFAULT '[]',     -- JSON array
    looking TEXT NOT NULL DEFAULT '',
    work TEXT NOT NULL DEFAULT '',
    visible INTEGER NOT NULL DEFAULT 1,
    verified INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS swipes (
    swiper_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    action TEXT NOT NULL CHECK (action IN ('like','pass','super')),
    created_at TEXT NOT NULL,
    PRIMARY KEY (swiper_id, target_id)
  );
  CREATE TABLE IF NOT EXISTS matches (
    id TEXT PRIMARY KEY,
    user_a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    UNIQUE (user_a, user_b)
  );
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS blocks (
    blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id)
  );
  CREATE TABLE IF NOT EXISTS reports (
    id TEXT PRIMARY KEY,
    reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reported_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS admin_sessions (
    token_hash TEXT PRIMARY KEY,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS admin_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);
// Migrations for existing DBs
try { db.exec("ALTER TABLE users ADD COLUMN admin_blocked INTEGER NOT NULL DEFAULT 0"); } catch {}
try { db.exec("ALTER TABLE reports ADD COLUMN status TEXT NOT NULL DEFAULT 'open'"); } catch {}

/* ---------------- helpers ---------------- */
const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const candidate = crypto.scryptSync(password, parts[1], 64);
  const expected = Buffer.from(parts[2], 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}
function normaliseIdentifier(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return v;                 // email
  const digits = v.replace(/[^\d]/g, '');
  if (digits.length >= 10 && digits.length <= 15) return '+' + digits; // phone
  return null;
}
function cleanStr(v, max) {
  if (typeof v !== 'string') return '';
  return v.trim().slice(0, max);
}
function cleanInterests(v) {
  if (!Array.isArray(v)) return [];
  return v.filter((x) => typeof x === 'string').map((x) => x.trim().slice(0, 40)).filter(Boolean).slice(0, 10);
}
const GENDERS = ['Ladka', 'Ladki', 'Other'];

/* ---- Demo/sample profiles ----
   Clearly labelled demo profiles so discover never feels empty before real
   users join. They are NOT real people: identifier demo+<slug>@dilse.demo,
   publicProfile() adds demo:true and the UI shows a DEMO PROFILE chip.
   Real profiles always sort before demo ones in discover. Liking a demo
   profile marked likesYou creates a demo match with canned Hinglish replies
   (labelled demo in the UI) so the flow can be tried end to end. */
const DEMO_PROFILES = [
  {slug:'priya',name:'Priya',age:26,gender:'Ladki',city:'Delhi',area:'Paschim Vihar',work:'School teacher',looking:'Serious relationship',verified:1,likesYou:true,bio:'Delhi ki ladki, chai aur purane gaano ki deewani. Family ke saath rehti hoon, serious rishta dhoondh rahi hoon.',interests:['Chai','Purane gaane','Kitabein','Khana banana'],replies:['Hii! Ye demo chat hai, lekin baat karne ka maza pura milega. Delhi mein kahan rehte ho?','Mujhe bhi chai bahut pasand hai. Tum kadak wali peete ho ya adrak wali?','Sunday ko kya karte ho aam taur par?','Baat karke achha laga. Asli users aate hi aisi hi chat hogi!']},
  {slug:'rahul',name:'Rahul',age:28,gender:'Ladka',city:'Noida',area:'Sector 62',work:'Software engineer',looking:'Shaadi ke liye',verified:1,likesYou:true,bio:'Noida mein job, ghar UP mein. Shaadi ke liye serious hoon, timepass bilkul nahi. Cricket aur bike ride pasand hai.',interests:['Cricket','Bike ride','Filmein','Gym'],replies:['Hello! Demo profile se baat ho rahi hai. Kaise ho?','Cricket dekhte ho? Kal ka match dekha tha?','Main shaadi ke liye serious hoon, isliye seedha bol raha hoon.','Tum apne baare mein kuch batao.']},
  {slug:'sneha',name:'Sneha',age:24,gender:'Ladki',city:'Gurgaon',area:'Sector 29',work:'Graphic designer',looking:'Dosti pehle',verified:1,likesYou:true,bio:'Design wali ladki. Pehle dosti, phir jo hoga dekha jayega. Coffee, sketching aur nayi jagah ghumna pasand hai.',interests:['Photography','Ghumna','Dance','Shopping'],replies:['Heyy! Demo chat mein swagat hai. Kya haal hai?','Tumhe ghumna pasand hai? Meri list mein Jaipur sabse upar hai.','Weekend par kya plan rehta hai tumhara?','Design ki baatein karun to rukti nahi main, pehle bata rahi hoon.']},
  {slug:'aman',name:'Aman',age:27,gender:'Ladka',city:'Delhi',area:'Lajpat Nagar',work:'Apna business',looking:'Serious relationship',verified:0,likesYou:true,bio:'Delhi mein kapdon ka business hai. Kaam mein busy, lekin rishte ke liye time pakka nikalunga. Comedy reels ka shaukeen.',interests:['Comedy','Filmein','Khana banana','Cricket'],replies:['Match ho gaya! Ye demo chat hai, maza lo. Kya haal hai?','Comedy pasand hai? Main to roz reels dekhta hoon.','Delhi mein ho to kabhi chaat khane chalte hain.','Business ki baat baad mein, pehle tum batao apne baare mein.']},
  {slug:'kavita',name:'Kavita',age:29,gender:'Ladki',city:'Ghaziabad',area:'Indirapuram',work:'Bank officer',looking:'Shaadi ke liye',verified:1,likesYou:true,bio:'Bank mein naukri, ghar Ghaziabad. Shaadi ke liye sahi insaan dhoondh rahi hoon. Kitabein aur shanti pasand hai.',interests:['Kitabein','Mandir / Shanti','Chai','Purane gaane'],replies:['Namaste. Ye demo profile hai, phir bhi izzat se baat karte hain.','Main shaadi ke liye serious hoon, isliye pehle hi saaf bol rahi hoon.','Aap kya kaam karte hain?','Ghar par sab kaise hain?']},
  {slug:'vikram',name:'Vikram',age:30,gender:'Ladka',city:'Faridabad',area:'Sector 15',work:'Sales manager',looking:'Serious relationship',verified:1,likesYou:false,bio:'Faridabad se hoon, sales mein kaam karta hoon. Gym roz, jhooth kabhi nahi. Ek achha rishta chahiye bas.',interests:['Gym','Bike ride','Cricket','Gaming'],replies:['Hello, kaise ho? Demo chat hai ye.','Gym jaate ho kya? Main roz subah 6 baje.','Faridabad aana hua hai kabhi?','Batao, tumhe kaisa rishta chahiye?']},
  {slug:'anjali',name:'Anjali',age:25,gender:'Ladki',city:'Delhi',area:'Rohini',work:'Nurse',looking:'Serious relationship',verified:1,likesYou:true,bio:'Hospital mein nurse hoon, logo ki seva mera kaam hai. Thaki hui zindagi mein ek pyaara sa saath chahiye.',interests:['Gaana gaana','Filmein','Chai','Dance'],replies:['Hii! Duty se abhi free hui hoon. Demo chat hai, ghabrana mat.','Gaane sunna pasand hai tumhe? Purane ya naye?','Rohini side rehte ho kya?','Tumhari profile mein sabse achhi baat lagi — sachhai.']},
  {slug:'deepak',name:'Deepak',age:26,gender:'Ladka',city:'Greater Noida',area:'Pari Chowk',work:'Delivery supervisor',looking:'Dosti pehle',verified:0,likesYou:false,bio:'Greater Noida mein rehta hoon. Pehle dosti karte hain, baat bane to aage badhenge. Gaane aur ghumna pasand hai.',interests:['Ghumna','Purane gaane','Bike ride','Comedy'],replies:['Hey! Kya chal raha hai?','Bike ride pasand hai?','Greater Noida kabhi aaye ho?','Dosti se shuruaat karte hain, theek hai?']},
  {slug:'neha',name:'Neha',age:27,gender:'Ladki',city:'Noida',area:'Sector 18',work:'Content writer',looking:'Serious relationship',verified:1,likesYou:true,bio:'Likhna mera kaam bhi hai, shauk bhi. Baaton mein gehrai pasand hai, dikhawa nahi. Serious rishta chahiye.',interests:['Kitabein','Photography','Chai','Filmein'],replies:['Hello! Tumhari bio padh kar smile aa gayi. Ye demo chat hai.','Kitabein padhte ho? Aakhri kaunsi padhi?','Noida Sector 18 ki chai pi hai kabhi?','Baat aaram se karte hain, jaldi koi nahi hai.']},
  {slug:'sandeep',name:'Sandeep',age:29,gender:'Ladka',city:'Delhi',area:'Dwarka',work:'Govt. job ki taiyaari',looking:'Shaadi ke liye',verified:1,likesYou:false,bio:'Dwarka mein rehta hoon, sarkari naukri ki taiyaari chal rahi hai. Seedha-saadha ladka, shaadi ke liye rishta dhoondh raha hoon.',interests:['Kitabein','Cricket','Mandir / Shanti','Chai'],replies:['Namaste, kaise hain aap?','Main taiyaari kar raha hoon, isliye zyada time nahi milta.','Aap kahan se hain?','Ghar walo ko bhi pata hai ki main rishta dhoondh raha hoon.']},
  {slug:'ritu',name:'Ritu',age:23,gender:'Ladki',city:'Delhi',area:'Karol Bagh',work:'Boutique chalati hoon',looking:'Dosti pehle',verified:0,likesYou:true,bio:'Karol Bagh mein apna boutique hai. Fashion, shopping aur hasna — yahi meri duniya hai. Pehle dost bano!',interests:['Shopping','Dance','Comedy','Filmein'],replies:['Hiiiii! Match ho gaya, party kab hai? Demo chat hai waise.','Karol Bagh aaye ho kabhi shopping karne?','Golgappe khilao to dosti pakki.','Tum kya karte ho? Batao batao.']},
  {slug:'arjun',name:'Arjun',age:25,gender:'Ladka',city:'Gurgaon',area:'Cyber City',work:'Video editor',looking:'Serious relationship',verified:1,likesYou:true,bio:'Video editing karta hoon, reels banata hoon. Creative kaam, serious dil. Ek aisi saathi chahiye jo samjhe.',interests:['Photography','Comedy','Filmein','Gaming'],replies:['Hey! Reels dekhte ho kya? Main wahi banata hoon.','Tumhari profile creative lagi mujhe.','Gurgaon side aana hota hai?','Film kaunsi aakhri dekhi thi?']},
  {slug:'pooja',name:'Pooja',age:26,gender:'Ladki',city:'Jaipur',area:'Malviya Nagar',work:'Boutique owner',looking:'Shaadi ke liye',verified:1,likesYou:true,bio:'Jaipur ki ladki, ghar aur kaam dono sambhalti hoon. Shaadi ke liye pariwarik rishta dhoondh rahi hoon.',interests:['Khana banana','Dance','Mandir / Shanti','Shopping'],replies:['Namaste! Jaipur se hoon. Ye demo chat hai.','Aap kahan se hain?','Ghar mein kaun kaun hai?','Mujhe khana banana bahut pasand hai, aapko kya pasand hai?']},
  {slug:'rohit',name:'Rohit',age:27,gender:'Ladka',city:'Lucknow',area:'Hazratganj',work:'Bank clerk',looking:'Serious relationship',verified:1,likesYou:false,bio:'Lucknow ka ladka, tehzeeb aur chai dono pasand. Sthir naukri hai, ab ek achha saath chahiye.',interests:['Chai','Kitabein','Cricket','Purane gaane'],replies:['Adaab! Kaise hain aap?','Lucknow ki chai pi hai kabhi?','Aap kya karti/karta hain?','Baat aaram se aage badhate hain.']},
  {slug:'isha',name:'Isha',age:24,gender:'Ladki',city:'Mumbai',area:'Andheri',work:'Marketing executive',looking:'Dosti pehle',verified:1,likesYou:true,bio:'Mumbai ki bhaag-daud mein ek sukoon wala insaan dhoondh rahi hoon. Pehle dosti, phir dekhenge.',interests:['Filmein','Photography','Ghumna','Comedy'],replies:['Hey! Mumbai se Isha. Demo chat hai, enjoy karo.','Filmein pasand hain? Aakhri kaunsi dekhi?','Weekend par kya karte ho?','Batao apne sheher ki sabse achhi baat.']},
  {slug:'kunal',name:'Kunal',age:28,gender:'Ladka',city:'Pune',area:'Hinjewadi',work:'IT engineer',looking:'Shaadi ke liye',verified:1,likesYou:true,bio:'Pune mein IT job, ghar Indore. Shaadi ke liye serious hoon, ghar walo ki marzi bhi zaroori hai.',interests:['Gaming','Bike ride','Khana banana','Gym'],replies:['Hello! Pune se Kunal, ye demo profile hai.','Aap kahan rehte hain?','Khana banana aata hai mujhe, aapko?','Shaadi ko lekar aapke kya vichaar hain?']},
];
const DEMO_BY_ID = new Map(DEMO_PROFILES.map((d) => ['demo-' + d.slug, d]));
const isDemoId = (id) => DEMO_BY_ID.has(id);
function seedDemoProfiles() {
  const insUser = db.prepare('INSERT OR IGNORE INTO users (id,identifier,password_hash,created_at) VALUES (?,?,?,?)');
  const insProfile = db.prepare(`INSERT OR IGNORE INTO profiles
    (user_id,name,age,gender,city,area,bio,interests,looking,work,visible,verified,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)`);
  for (const d of DEMO_PROFILES) {
    insUser.run('demo-' + d.slug, 'demo+' + d.slug + '@dilse.demo', 'scrypt$00$00', now());
    insProfile.run('demo-' + d.slug, d.name, d.age, d.gender, d.city, d.area, d.bio,
      JSON.stringify(d.interests), d.looking, d.work, d.verified, now());
  }
}
seedDemoProfiles();


function publicProfile(row) {
  if (!row) return null;
  return {
    id: row.user_id,
    name: row.name,
    age: row.age,
    gender: row.gender,
    city: row.city,
    area: row.area,
    bio: row.bio,
    interests: JSON.parse(row.interests || '[]'),
    looking: row.looking,
    work: row.work,
    verified: !!row.verified,
    visible: !!row.visible,
    demo: isDemoId(row.user_id),
    likesYou: !!(DEMO_BY_ID.get(row.user_id) || {}).likesYou,
  };
}
function getProfile(userId) {
  return db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(userId) || null;
}
function isBlockedEither(a, b) {
  return !!db.prepare(
    'SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)'
  ).get(a, b, b, a);
}
function matchBetween(a, b) {
  const [x, y] = [a, b].sort();
  return db.prepare('SELECT * FROM matches WHERE user_a=? AND user_b=?').get(x, y) || null;
}
function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400e3).toISOString();
  db.prepare('INSERT INTO sessions (token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)')
    .run(sha256(token), userId, expires, now());
  return token;
}
function authUser(req) {
  const header = req.headers.authorization || '';
  const m = header.match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const row = db.prepare('SELECT * FROM sessions WHERE token_hash=?').get(sha256(m[1].trim()));
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash=?').run(row.token_hash);
    return null;
  }
  return row.user_id;
}

/* ---- admin helpers ---- */
function maskIdentifier(id) {
  const v = String(id || '');
  if (v.includes('@')) { const [a, d] = v.split('@'); return (a[0] || '*') + '***@' + d; }
  const digits = v.replace(/[^\d]/g, '');
  return digits.length > 4 ? '******' + digits.slice(-4) : '******';
}
/* Admin password order: panel se badla hua (DB) > env ADMIN_PASSWORD > code default.
   Recovery: agar password bhool jao to Render mein ADMIN_PASSWORD set karke usi se
   login karo — env login DB wala badla password saaf kar deta hai (reset). */
function getDbAdminPasswordHash() {
  const row = db.prepare("SELECT value FROM admin_settings WHERE key='password_hash'").get();
  return row ? row.value : null;
}
function timingEqualStr(a, b) {
  const x = Buffer.from(a); const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
// Returns 'db' | 'env' | 'default' | null
function checkAdminPassword(password) {
  if (typeof password !== 'string' || !password) return null;
  const dbHash = getDbAdminPasswordHash();
  if (dbHash && verifyPassword(password, dbHash)) return 'db';
  if (ADMIN_PASSWORD && timingEqualStr(password, ADMIN_PASSWORD)) return 'env';
  if (!dbHash && !ADMIN_PASSWORD && verifyPassword(password, ADMIN_PASSWORD_HASH)) return 'default';
  return null;
}
// Change ke liye current password: DB wala hai to wahi, warna env/default.
function checkCurrentAdminPassword(password) {
  if (typeof password !== 'string' || !password) return false;
  const dbHash = getDbAdminPasswordHash();
  if (dbHash) return verifyPassword(password, dbHash);
  if (ADMIN_PASSWORD) return timingEqualStr(password, ADMIN_PASSWORD);
  return verifyPassword(password, ADMIN_PASSWORD_HASH);
}
function createAdminSession() {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + ADMIN_SESSION_HOURS * 3600e3).toISOString();
  db.prepare('INSERT INTO admin_sessions (token_hash,expires_at,created_at) VALUES (?,?,?)')
    .run(sha256(token), expires, now());
  return token;
}
function authAdmin(req) {
  const m = (req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  if (!m) return false;
  const row = db.prepare('SELECT * FROM admin_sessions WHERE token_hash=?').get(sha256(m[1].trim()));
  if (!row) return false;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM admin_sessions WHERE token_hash=?').run(row.token_hash);
    return false;
  }
  return true;
}
const adminLoginFails = new Map(); // ip -> {count, lockedUntil}
function adminRateLimited(ip) {
  const e = adminLoginFails.get(ip);
  return !!(e && e.lockedUntil > Date.now());
}
function adminLoginFailed(ip) {
  const e = adminLoginFails.get(ip) || { count: 0, lockedUntil: 0 };
  e.count += 1;
  if (e.count >= 5) { e.lockedUntil = Date.now() + 15 * 60e3; e.count = 0; }
  adminLoginFails.set(ip, e);
}

/* ---------------- HTTP plumbing ---------------- */
function send(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Access-Control-Allow-Origin': CORS_ORIGIN,
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Cache-Control': 'no-store',
  });
  res.end(data);
}
const fail = (res, status, error) => send(res, status, { ok: false, error });
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024) { reject(Object.assign(new Error('Body bahut bada hai'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('JSON sahi nahi hai'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

/* ---------------- routes ---------------- */
async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const route = `${req.method} ${url.pathname}`;
  if (req.method === 'OPTIONS') return send(res, 204, {});

  if (route === 'GET /api/health') {
    return send(res, 200, { ok: true, app: 'DilSe', version: '1.0.0', time: now() });
  }

  if (route === 'GET /' || route === 'GET /index.html') {
    if (!INDEX_HTML) return fail(res, 500, 'App file nahi mili');
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': INDEX_HTML.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    return res.end(INDEX_HTML);
  }

  if (req.method === 'GET' && STATIC_FILES[url.pathname]) {
    const data = STATIC_CACHE[url.pathname];
    if (!data) return fail(res, 404, 'File nahi mili');
    res.writeHead(200, {
      'Content-Type': STATIC_FILES[url.pathname][1],
      'Content-Length': data.length,
      // Service worker/manifest hamesha fresh; icons cache ho sakte hain.
      'Cache-Control': (url.pathname.endsWith('.png') || url.pathname.endsWith('.webp')) ? 'public, max-age=604800' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      ...(url.pathname === '/sw.js' ? { 'Service-Worker-Allowed': '/' } : {}),
    });
    return res.end(data);
  }

  if (route === 'GET /admin' || route === 'GET /admin.html') {
    if (!ADMIN_HTML) return fail(res, 500, 'Admin page nahi mili');
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': ADMIN_HTML.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    return res.end(ADMIN_HTML);
  }

  const body = ['POST', 'PUT', 'DELETE'].includes(req.method) ? await readBody(req) : {};

  /* ---- admin API (owner only) ---- */
  if (url.pathname.startsWith('/api/admin/')) {
    if (route === 'POST /api/admin/login') {
      const ip = req.socket.remoteAddress || 'unknown';
      if (adminRateLimited(ip)) return fail(res, 429, 'Bahut galat koshish hui. 15 minute baad try karo');
      const source = checkAdminPassword(body.password);
      if (!source) {
        adminLoginFailed(ip);
        return fail(res, 401, 'Admin password galat hai');
      }
      adminLoginFails.delete(ip);
      // Recovery reset: env password se login = DB wala badla password saaf.
      let passwordReset = false;
      if (source === 'env' && getDbAdminPasswordHash()) {
        db.prepare("DELETE FROM admin_settings WHERE key='password_hash'").run();
        db.prepare('DELETE FROM admin_sessions').run();
        passwordReset = true;
      }
      return send(res, 200, { ok: true, token: createAdminSession(), passwordReset });
    }
    if (!authAdmin(req)) return fail(res, 401, 'Pehle admin login karo');
    if (route === 'POST /api/admin/logout') {
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
      db.prepare('DELETE FROM admin_sessions WHERE token_hash=?').run(sha256(token));
      return send(res, 200, { ok: true });
    }
    if (route === 'POST /api/admin/change-password') {
      const ip = req.socket.remoteAddress || 'unknown';
      if (adminRateLimited(ip)) return fail(res, 429, 'Bahut galat koshish hui. 15 minute baad try karo');
      const current = typeof body.currentPassword === 'string' ? body.currentPassword : '';
      const next = typeof body.newPassword === 'string' ? body.newPassword : '';
      const confirm = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';
      if (!checkCurrentAdminPassword(current)) {
        adminLoginFailed(ip);
        return fail(res, 401, 'Purana password galat hai');
      }
      if (next.length < 8) return fail(res, 400, 'Naya password kam se kam 8 akshar ka rakho');
      if (next.length > 128) return fail(res, 400, 'Naya password bahut lamba hai');
      if (next !== confirm) return fail(res, 400, 'Naya password dono jagah ek jaisa nahi hai');
      if (next === current) return fail(res, 400, 'Naya password purane se alag rakho');
      adminLoginFails.delete(ip);
      db.prepare(`INSERT INTO admin_settings (key,value,updated_at) VALUES ('password_hash',?,?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`)
        .run(hashPassword(next), now());
      // Current session chalta rahe, baaki sab band.
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
      db.prepare('DELETE FROM admin_sessions WHERE token_hash != ?').run(sha256(token));
      return send(res, 200, { ok: true, message: 'Password badal gaya. Ab naye password se login hoga.' });
    }
    if (route === 'GET /api/admin/stats') {
      const one = (sql) => db.prepare(sql).get().n;
      return send(res, 200, { ok: true, stats: {
        users: one("SELECT COUNT(*) n FROM users WHERE id NOT LIKE 'demo-%'"),
        demoProfiles: one("SELECT COUNT(*) n FROM users WHERE id LIKE 'demo-%'"),
        profiles: one("SELECT COUNT(*) n FROM profiles WHERE user_id NOT LIKE 'demo-%'"),
        matches: one('SELECT COUNT(*) n FROM matches'),
        messages: one('SELECT COUNT(*) n FROM messages'),
        reportsOpen: one("SELECT COUNT(*) n FROM reports WHERE status='open'"),
        reportsTotal: one('SELECT COUNT(*) n FROM reports'),
        blockedUsers: one('SELECT COUNT(*) n FROM users WHERE admin_blocked=1'),
      }});
    }
    if (route === 'GET /api/admin/users') {
      const q = cleanStr(url.searchParams.get('q') || '', 60).toLowerCase();
      const rows = db.prepare(`
        SELECT u.id,u.identifier,u.created_at,u.admin_blocked,
               p.name,p.age,p.gender,p.city,p.area,p.looking,p.work,p.bio,p.verified,p.visible
        FROM users u LEFT JOIN profiles p ON p.user_id=u.id
        ORDER BY (u.id LIKE 'demo-%') ASC, u.created_at DESC LIMIT 500`).all();
      const users = rows.filter((r) => !q ||
        [r.name, r.city, r.identifier].some((v) => String(v || '').toLowerCase().includes(q)))
        .map((r) => ({
          id: r.id, contact: maskIdentifier(r.identifier), createdAt: r.created_at,
          adminBlocked: !!r.admin_blocked, demo: isDemoId(r.id),
          name: r.name || '(profile nahi banayi)', age: r.age, gender: r.gender,
          city: r.city, area: r.area, looking: r.looking, work: r.work,
          bio: r.bio, verified: !!r.verified, visible: r.visible === null ? null : !!r.visible,
        }));
      return send(res, 200, { ok: true, users });
    }
    if (route === 'GET /api/admin/reports') {
      const rows = db.prepare(`
        SELECT r.id,r.reason,r.created_at,r.status,r.reporter_id,r.reported_id,
               pr.name AS reporter_name, pd.name AS reported_name
        FROM reports r
        LEFT JOIN profiles pr ON pr.user_id=r.reporter_id
        LEFT JOIN profiles pd ON pd.user_id=r.reported_id
        ORDER BY (r.status='open') DESC, r.created_at DESC LIMIT 500`).all();
      return send(res, 200, { ok: true, reports: rows.map((r) => ({
        id: r.id, reason: r.reason, createdAt: r.created_at, status: r.status,
        reporterId: r.reporter_id, reporterName: r.reporter_name || r.reporter_id,
        reportedId: r.reported_id, reportedName: r.reported_name || r.reported_id,
        reportedDemo: isDemoId(r.reported_id),
      }))});
    }
    const userAction = url.pathname.match(/^\/api\/admin\/users\/([^/]+)\/(block|unblock|delete)$/);
    if (userAction && req.method === 'POST') {
      const targetId = decodeURIComponent(userAction[1]);
      const action = userAction[2];
      const target = db.prepare('SELECT id FROM users WHERE id=?').get(targetId);
      if (!target) return fail(res, 404, 'User nahi mila');
      if (isDemoId(targetId) && action === 'delete') return fail(res, 400, 'Demo profile delete nahi hoti');
      if (action === 'block') {
        db.prepare('UPDATE users SET admin_blocked=1 WHERE id=?').run(targetId);
        db.prepare('DELETE FROM sessions WHERE user_id=?').run(targetId);
      } else if (action === 'unblock') {
        db.prepare('UPDATE users SET admin_blocked=0 WHERE id=?').run(targetId);
      } else {
        db.prepare('DELETE FROM users WHERE id=?').run(targetId);
      }
      return send(res, 200, { ok: true, action, id: targetId });
    }
    const reportAction = url.pathname.match(/^\/api\/admin\/reports\/([^/]+)\/(resolve|delete)$/);
    if (reportAction && req.method === 'POST') {
      const rid = decodeURIComponent(reportAction[1]);
      if (reportAction[2] === 'resolve') {
        const info = db.prepare("UPDATE reports SET status='resolved' WHERE id=?").run(rid);
        if (!info.changes) return fail(res, 404, 'Report nahi mili');
      } else {
        const info = db.prepare('DELETE FROM reports WHERE id=?').run(rid);
        if (!info.changes) return fail(res, 404, 'Report nahi mili');
      }
      return send(res, 200, { ok: true, action: reportAction[2], id: rid });
    }
    return fail(res, 404, 'Admin rasta nahi mila');
  }

  /* ---- auth ---- */
  if (route === 'POST /api/auth/register') {
    const identifier = normaliseIdentifier(body.identifier);
    const password = typeof body.password === 'string' ? body.password : '';
    const age = Number(body.age);
    if (!identifier) return fail(res, 400, 'Sahi email ya mobile number likho');
    if (password.length < 6) return fail(res, 400, 'Password kam se kam 6 akshar ka rakho');
    if (!Number.isInteger(age) || age < 18) return fail(res, 400, 'DilSe sirf 18 saal se upar ke logo ke liye hai');
    if (age > 99) return fail(res, 400, 'Umar sahi se likho');
    if (db.prepare('SELECT 1 FROM users WHERE identifier=?').get(identifier)) {
      return fail(res, 409, 'Ye email/number pehle se registered hai — login karo');
    }
    const id = uid();
    db.prepare('INSERT INTO users (id,identifier,password_hash,created_at) VALUES (?,?,?,?)')
      .run(id, identifier, hashPassword(password), now());
    return send(res, 201, { ok: true, token: createSession(id), user: { id, identifier } });
  }

  if (route === 'POST /api/auth/login') {
    const identifier = normaliseIdentifier(body.identifier);
    const password = typeof body.password === 'string' ? body.password : '';
    if (!identifier || !password) return fail(res, 400, 'Email/number aur password dono likho');
    const user = db.prepare('SELECT * FROM users WHERE identifier=?').get(identifier);
    // Same error either way, so accounts cannot be enumerated.
    if (!user || !verifyPassword(password, user.password_hash)) {
      return fail(res, 401, 'Email/number ya password galat hai');
    }
    if (user.admin_blocked) return fail(res, 403, 'Tumhara account band kar diya gaya hai');
    return send(res, 200, {
      ok: true, token: createSession(user.id),
      user: { id: user.id, identifier: user.identifier },
      profile: publicProfile(getProfile(user.id)),
    });
  }

  /* everything below needs a session */
  const me = authUser(req);
  if (!me) return fail(res, 401, 'Pehle login karo');
  const meRow = db.prepare('SELECT admin_blocked FROM users WHERE id=?').get(me);
  if (meRow && meRow.admin_blocked) return fail(res, 403, 'Tumhara account band kar diya gaya hai');

  if (route === 'POST /api/auth/logout') {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha256(token));
    return send(res, 200, { ok: true });
  }

  if (route === 'GET /api/me') {
    const user = db.prepare('SELECT id,identifier,created_at FROM users WHERE id=?').get(me);
    return send(res, 200, { ok: true, user, profile: publicProfile(getProfile(me)) });
  }

  if (route === 'DELETE /api/me') {
    // Account + profile + swipes + matches + messages + blocks all cascade.
    db.prepare('DELETE FROM users WHERE id=?').run(me);
    return send(res, 200, { ok: true, deleted: true });
  }

  /* ---- profile ---- */
  if (route === 'PUT /api/profile') {
    const name = cleanStr(body.name, 40);
    const age = Number(body.age);
    const gender = cleanStr(body.gender, 20);
    if (!name) return fail(res, 400, 'Naam likho');
    if (!Number.isInteger(age) || age < 18 || age > 99) return fail(res, 400, 'Umar 18 se 99 ke beech honi chahiye');
    if (!GENDERS.includes(gender)) return fail(res, 400, 'Gender chuno: Ladka, Ladki ya Other');
    const interests = cleanInterests(body.interests);
    db.prepare(`
      INSERT INTO profiles (user_id,name,age,gender,city,area,bio,interests,looking,work,visible,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET
        name=excluded.name, age=excluded.age, gender=excluded.gender, city=excluded.city,
        area=excluded.area, bio=excluded.bio, interests=excluded.interests,
        looking=excluded.looking, work=excluded.work, visible=excluded.visible,
        updated_at=excluded.updated_at
    `).run(
      me, name, age, gender,
      cleanStr(body.city, 40), cleanStr(body.area, 60), cleanStr(body.bio, 300),
      JSON.stringify(interests), cleanStr(body.looking, 60), cleanStr(body.work, 60),
      body.visible === false ? 0 : 1, now()
    );
    return send(res, 200, { ok: true, profile: publicProfile(getProfile(me)) });
  }

  if (route === 'GET /api/profile') {
    return send(res, 200, { ok: true, profile: publicProfile(getProfile(me)) });
  }

  /* ---- discovery ---- */
  if (route === 'GET /api/discover') {
    if (!getProfile(me)) return fail(res, 409, 'Pehle apni profile banao');
    const q = url.searchParams;
    const city = cleanStr(q.get('city') || '', 40);
    const gender = cleanStr(q.get('gender') || '', 20);
    const looking = cleanStr(q.get('looking') || '', 60);
    const minAge = Math.max(18, Number(q.get('minAge')) || 18);
    const maxAge = Math.min(99, Number(q.get('maxAge')) || 99);
    const limit = Math.min(50, Math.max(1, Number(q.get('limit')) || 20));
    const rows = db.prepare(`
      SELECT p.* FROM profiles p
      WHERE p.user_id != ? AND p.visible = 1
        AND p.age BETWEEN ? AND ?
        AND (? = '' OR p.city = ?)
        AND (? = '' OR p.gender = ?)
        AND (? = '' OR p.looking = ?)
        AND p.user_id NOT IN (SELECT target_id FROM swipes WHERE swiper_id = ?)
        AND p.user_id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = ?)
        AND p.user_id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = ?)
        AND p.user_id NOT IN (SELECT id FROM users WHERE admin_blocked = 1)
      ORDER BY (p.user_id LIKE 'demo-%') ASC, p.updated_at DESC
      LIMIT ?
    `).all(me, minAge, maxAge, city, city, gender, gender, looking, looking, me, me, me, limit);
    return send(res, 200, { ok: true, profiles: rows.map(publicProfile) });
  }

  /* ---- swipe / match ---- */
  if (route === 'POST /api/swipe') {
    const targetId = cleanStr(body.targetId, 64);
    const action = cleanStr(body.action, 10);
    if (!['like', 'pass', 'super'].includes(action)) return fail(res, 400, 'Action like, pass ya super hona chahiye');
    if (!targetId || targetId === me) return fail(res, 400, 'Sahi profile chuno');
    if (!getProfile(targetId)) return fail(res, 404, 'Ye profile nahi mili');
    if (isBlockedEither(me, targetId)) return fail(res, 403, 'Ye profile block hai');
    db.prepare(`
      INSERT INTO swipes (swiper_id,target_id,action,created_at) VALUES (?,?,?,?)
      ON CONFLICT(swiper_id,target_id) DO UPDATE SET action=excluded.action, created_at=excluded.created_at
    `).run(me, targetId, action, now());

    // Demo profiles that "like you" match back instantly (labelled demo).
    if (action !== 'pass' && isDemoId(targetId) && DEMO_BY_ID.get(targetId).likesYou) {
      db.prepare(`INSERT INTO swipes (swiper_id,target_id,action,created_at) VALUES (?,?,?,?)
        ON CONFLICT(swiper_id,target_id) DO UPDATE SET action=excluded.action, created_at=excluded.created_at`)
        .run(targetId, me, 'like', now());
    }
    let match = null;
    if (action !== 'pass') {
      const back = db.prepare(
        "SELECT action FROM swipes WHERE swiper_id=? AND target_id=? AND action IN ('like','super')"
      ).get(targetId, me);
      if (back) {
        match = matchBetween(me, targetId);
        if (!match) {
          const [a, b] = [me, targetId].sort();
          const id = uid();
          db.prepare('INSERT INTO matches (id,user_a,user_b,created_at) VALUES (?,?,?,?)').run(id, a, b, now());
          match = { id, user_a: a, user_b: b, created_at: now() };
          if (isDemoId(targetId)) {
            db.prepare('INSERT INTO messages (id,match_id,sender_id,text,created_at) VALUES (?,?,?,?,?)')
              .run(uid(), id, targetId, DEMO_BY_ID.get(targetId).replies[0], now());
          }
        }
      }
    }
    return send(res, 200, {
      ok: true, action, matched: !!match,
      match: match ? { id: match.id, profile: publicProfile(getProfile(targetId)), createdAt: match.created_at } : null,
    });
  }

  if (route === 'GET /api/liked-you') {
    const rows = DEMO_PROFILES.filter((d) => d.likesYou)
      .map((d) => getProfile('demo-' + d.slug)).filter(Boolean)
      .filter((row) => !db.prepare('SELECT 1 FROM swipes WHERE swiper_id=? AND target_id=?').get(me, row.user_id))
      .filter((row) => !isBlockedEither(me, row.user_id));
    return send(res, 200, { ok: true, profiles: rows.map(publicProfile) });
  }

  if (route === 'GET /api/matches') {
    const rows = db.prepare(
      'SELECT * FROM matches WHERE user_a=? OR user_b=? ORDER BY created_at DESC'
    ).all(me, me);
    const matches = rows
      .map((m) => {
        const otherId = m.user_a === me ? m.user_b : m.user_a;
        if (isBlockedEither(me, otherId)) return null;
        const last = db.prepare(
          'SELECT text,created_at,sender_id FROM messages WHERE match_id=? ORDER BY created_at DESC LIMIT 1'
        ).get(m.id);
        return {
          id: m.id, createdAt: m.created_at,
          profile: publicProfile(getProfile(otherId)),
          lastMessage: last ? { text: last.text, createdAt: last.created_at, fromMe: last.sender_id === me } : null,
        };
      })
      .filter((m) => m && m.profile);
    return send(res, 200, { ok: true, matches });
  }

  /* ---- chat (matched users only) ---- */
  const chatMatch = url.pathname.match(/^\/api\/matches\/([0-9a-f-]{36})\/messages$/i);
  if (chatMatch && (req.method === 'GET' || req.method === 'POST')) {
    const match = db.prepare('SELECT * FROM matches WHERE id=?').get(chatMatch[1]);
    if (!match || (match.user_a !== me && match.user_b !== me)) {
      return fail(res, 404, 'Ye match nahi mila');
    }
    const otherId = match.user_a === me ? match.user_b : match.user_a;
    if (isBlockedEither(me, otherId)) return fail(res, 403, 'Ye chat block hai');

    if (req.method === 'GET') {
      const rows = db.prepare(
        'SELECT * FROM messages WHERE match_id=? ORDER BY created_at ASC LIMIT 200'
      ).all(match.id);
      return send(res, 200, {
        ok: true,
        messages: rows.map((r) => ({
          id: r.id, text: r.text, createdAt: r.created_at,
          fromMe: r.sender_id === me, senderId: r.sender_id,
        })),
      });
    }
    const text = cleanStr(body.text, 1000);
    if (!text) return fail(res, 400, 'Message khaali hai');
    const id = uid();
    const createdAt = now();
    db.prepare('INSERT INTO messages (id,match_id,sender_id,text,created_at) VALUES (?,?,?,?,?)')
      .run(id, match.id, me, text, createdAt);
    let demoReply = null;
    if (isDemoId(otherId)) {
      const replies = DEMO_BY_ID.get(otherId).replies;
      const mine = db.prepare('SELECT COUNT(*) AS n FROM messages WHERE match_id=? AND sender_id=?')
        .get(match.id, me).n;
      const replyText = replies[Math.min(mine, replies.length - 1)];
      const rid = uid(); const rAt = now();
      db.prepare('INSERT INTO messages (id,match_id,sender_id,text,created_at) VALUES (?,?,?,?,?)')
        .run(rid, match.id, otherId, replyText, rAt);
      demoReply = { id: rid, text: replyText, createdAt: rAt, fromMe: false, senderId: otherId };
    }
    return send(res, 201, { ok: true, message: { id, text, createdAt, fromMe: true, senderId: me }, demoReply });
  }

  /* ---- report / block ---- */
  if (route === 'POST /api/report') {
    const targetId = cleanStr(body.targetId, 64);
    if (!targetId || targetId === me || !getProfile(targetId)) return fail(res, 400, 'Sahi profile chuno');
    db.prepare('INSERT INTO reports (id,reporter_id,reported_id,reason,created_at) VALUES (?,?,?,?,?)')
      .run(uid(), me, targetId, cleanStr(body.reason, 300), now());
    return send(res, 201, { ok: true, reported: true });
  }
  if (route === 'POST /api/block') {
    const targetId = cleanStr(body.targetId, 64);
    if (!targetId || targetId === me || !getProfile(targetId)) return fail(res, 400, 'Sahi profile chuno');
    db.prepare('INSERT OR IGNORE INTO blocks (blocker_id,blocked_id,created_at) VALUES (?,?,?)')
      .run(me, targetId, now());
    return send(res, 200, { ok: true, blocked: true });
  }
  if (route === 'POST /api/unblock') {
    const targetId = cleanStr(body.targetId, 64);
    db.prepare('DELETE FROM blocks WHERE blocker_id=? AND blocked_id=?').run(me, targetId);
    return send(res, 200, { ok: true, blocked: false });
  }

  return fail(res, 404, 'Ye rasta nahi mila');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) fail(res, err.status || 500, err.status ? err.message : 'Server mein gadbad ho gayi');
  });
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`DilSe backend chal raha hai: http://${HOST}:${PORT}  (DB: ${DB_PATH})`);
  });
}
module.exports = { server, db };
