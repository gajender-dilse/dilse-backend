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
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 90); // 90 din login yaad rahe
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
// OAuth login (Google/Facebook/Instagram/Apple). Har provider tabhi chalega
// jab uske env client id/secret set honge; warna button saaf message dega,
// fake login kabhi nahi hoga. PUBLIC_BASE_URL live domain ke liye set karo,
// jaise https://dilse-backend-p768.onrender.com (redirect URL isi se banta hai).
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
const OAUTH = {
  google: { label: 'Google', clientId: process.env.GOOGLE_CLIENT_ID || '', clientSecret: process.env.GOOGLE_CLIENT_SECRET || '' },
  facebook: { label: 'Facebook', clientId: process.env.FACEBOOK_CLIENT_ID || process.env.FACEBOOK_APP_ID || '', clientSecret: process.env.FACEBOOK_CLIENT_SECRET || process.env.FACEBOOK_APP_SECRET || '' },
  instagram: { label: 'Instagram', clientId: process.env.INSTAGRAM_CLIENT_ID || process.env.INSTAGRAM_APP_ID || '', clientSecret: process.env.INSTAGRAM_CLIENT_SECRET || process.env.INSTAGRAM_APP_SECRET || '' },
  apple: {
    label: 'Apple ID', clientId: process.env.APPLE_CLIENT_ID || process.env.APPLE_SERVICE_ID || '',
    teamId: process.env.APPLE_TEAM_ID || '', keyId: process.env.APPLE_KEY_ID || '',
    privateKey: (process.env.APPLE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
  },
};
function oauthConfigured(provider) {
  const c = OAUTH[provider];
  if (!c) return false;
  if (provider === 'apple') return !!(c.clientId && c.teamId && c.keyId && c.privateKey);
  return !!(c.clientId && c.clientSecret);
}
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
  // Public legal pages — Google OAuth publish ke liye /privacy zaroori hai.
  '/privacy': ['privacy.html', 'text/html; charset=utf-8'],
  '/privacy.html': ['privacy.html', 'text/html; charset=utf-8'],
  '/terms': ['terms.html', 'text/html; charset=utf-8'],
  '/terms.html': ['terms.html', 'text/html; charset=utf-8'],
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
  CREATE TABLE IF NOT EXISTS oauth_accounts (
    provider TEXT NOT NULL,
    provider_user_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL DEFAULT '',
    display_name TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    PRIMARY KEY (provider, provider_user_id)
  );
  CREATE TABLE IF NOT EXISTS oauth_states (
    state_hash TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS partner_preferences (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    min_age INTEGER NOT NULL DEFAULT 18,
    max_age INTEGER NOT NULL DEFAULT 99,
    city TEXT NOT NULL DEFAULT '',
    gender TEXT NOT NULL DEFAULT '',
    looking TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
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
try { db.exec("ALTER TABLE users ADD COLUMN profile_code TEXT"); } catch {}
try { db.exec("ALTER TABLE profiles ADD COLUMN dob TEXT NOT NULL DEFAULT ''"); } catch {}
try { db.exec("ALTER TABLE profiles ADD COLUMN avatar TEXT NOT NULL DEFAULT ''"); } catch {}
try { db.exec("ALTER TABLE profiles ADD COLUMN spotlight_until TEXT NOT NULL DEFAULT ''"); } catch {}
try { db.exec("ALTER TABLE profiles ADD COLUMN photo TEXT NOT NULL DEFAULT ''"); } catch {}
try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_profile_code ON users(profile_code)"); } catch {}
function makeProfileCode() {
  for (let i = 0; i < 50; i++) {
    const code = 'DS' + String(crypto.randomInt(100000, 1000000));
    if (!db.prepare('SELECT 1 FROM users WHERE profile_code=?').get(code)) return code;
  }
  return 'DS' + Date.now().toString().slice(-6);
}
function ensureProfileCode(userId) {
  const row = db.prepare('SELECT profile_code FROM users WHERE id=?').get(userId);
  if (!row) return null;
  if (row.profile_code) return row.profile_code;
  const code = makeProfileCode();
  db.prepare('UPDATE users SET profile_code=? WHERE id=?').run(code, userId);
  return code;
}
// Purane accounts ko bhi Profile ID do (DS123456)
for (const u of db.prepare("SELECT id FROM users WHERE profile_code IS NULL OR profile_code=''").all()) ensureProfileCode(u.id);
function ageFromDob(dob) {
  const m = String(dob || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const birth = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (Number.isNaN(birth.getTime()) || birth.getUTCFullYear() !== +m[1]) return null;
  const today = new Date();
  let age = today.getUTCFullYear() - birth.getUTCFullYear();
  const mm = today.getUTCMonth() - birth.getUTCMonth();
  if (mm < 0 || (mm === 0 && today.getUTCDate() < birth.getUTCDate())) age--;
  return age;
}
function getPartnerPrefs(userId) {
  const r = db.prepare('SELECT * FROM partner_preferences WHERE user_id=?').get(userId);
  if (!r) return null;
  return { minAge: r.min_age, maxAge: r.max_age, city: r.city, gender: r.gender, looking: r.looking };
}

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
  let digits = v.replace(/[^\d]/g, '');
  // Indian mobile ek hi roop mein rakho: 9876543210, 09876543210 aur
  // +91 98765 43210 — teeno ek hi account hain.
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 10 && /^[6-9]/.test(digits)) digits = '91' + digits;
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
  {slug:'vikram',name:'Vikram',age:30,gender:'Ladka',city:'Faridabad',area:'Sector 15',work:'Sales manager',looking:'Serious relationship',verified:1,likesYou:true,bio:'Faridabad se hoon, sales mein kaam karta hoon. Gym roz, jhooth kabhi nahi. Ek achha rishta chahiye bas.',interests:['Gym','Bike ride','Cricket','Gaming'],replies:['Hello, kaise ho? Demo chat hai ye.','Gym jaate ho kya? Main roz subah 6 baje.','Faridabad aana hua hai kabhi?','Batao, tumhe kaisa rishta chahiye?']},
  {slug:'anjali',name:'Anjali',age:25,gender:'Ladki',city:'Delhi',area:'Rohini',work:'Nurse',looking:'Serious relationship',verified:1,likesYou:true,bio:'Hospital mein nurse hoon, logo ki seva mera kaam hai. Thaki hui zindagi mein ek pyaara sa saath chahiye.',interests:['Gaana gaana','Filmein','Chai','Dance'],replies:['Hii! Duty se abhi free hui hoon. Demo chat hai, ghabrana mat.','Gaane sunna pasand hai tumhe? Purane ya naye?','Rohini side rehte ho kya?','Tumhari profile mein sabse achhi baat lagi — sachhai.']},
  {slug:'deepak',name:'Deepak',age:26,gender:'Ladka',city:'Greater Noida',area:'Pari Chowk',work:'Delivery supervisor',looking:'Dosti pehle',verified:0,likesYou:true,bio:'Greater Noida mein rehta hoon. Pehle dosti karte hain, baat bane to aage badhenge. Gaane aur ghumna pasand hai.',interests:['Ghumna','Purane gaane','Bike ride','Comedy'],replies:['Hey! Kya chal raha hai?','Bike ride pasand hai?','Greater Noida kabhi aaye ho?','Dosti se shuruaat karte hain, theek hai?']},
  {slug:'neha',name:'Neha',age:27,gender:'Ladki',city:'Noida',area:'Sector 18',work:'Content writer',looking:'Serious relationship',verified:1,likesYou:true,bio:'Likhna mera kaam bhi hai, shauk bhi. Baaton mein gehrai pasand hai, dikhawa nahi. Serious rishta chahiye.',interests:['Kitabein','Photography','Chai','Filmein'],replies:['Hello! Tumhari bio padh kar smile aa gayi. Ye demo chat hai.','Kitabein padhte ho? Aakhri kaunsi padhi?','Noida Sector 18 ki chai pi hai kabhi?','Baat aaram se karte hain, jaldi koi nahi hai.']},
  {slug:'sandeep',name:'Sandeep',age:29,gender:'Ladka',city:'Delhi',area:'Dwarka',work:'Govt. job ki taiyaari',looking:'Shaadi ke liye',verified:1,likesYou:false,bio:'Dwarka mein rehta hoon, sarkari naukri ki taiyaari chal rahi hai. Seedha-saadha ladka, shaadi ke liye rishta dhoondh raha hoon.',interests:['Kitabein','Cricket','Mandir / Shanti','Chai'],replies:['Namaste, kaise hain aap?','Main taiyaari kar raha hoon, isliye zyada time nahi milta.','Aap kahan se hain?','Ghar walo ko bhi pata hai ki main rishta dhoondh raha hoon.']},
  {slug:'ritu',name:'Ritu',age:23,gender:'Ladki',city:'Delhi',area:'Karol Bagh',work:'Boutique chalati hoon',looking:'Dosti pehle',verified:0,likesYou:true,bio:'Karol Bagh mein apna boutique hai. Fashion, shopping aur hasna — yahi meri duniya hai. Pehle dost bano!',interests:['Shopping','Dance','Comedy','Filmein'],replies:['Hiiiii! Match ho gaya, party kab hai? Demo chat hai waise.','Karol Bagh aaye ho kabhi shopping karne?','Golgappe khilao to dosti pakki.','Tum kya karte ho? Batao batao.']},
  {slug:'arjun',name:'Arjun',age:25,gender:'Ladka',city:'Gurgaon',area:'Cyber City',work:'Video editor',looking:'Serious relationship',verified:1,likesYou:true,bio:'Video editing karta hoon, reels banata hoon. Creative kaam, serious dil. Ek aisi saathi chahiye jo samjhe.',interests:['Photography','Comedy','Filmein','Gaming'],replies:['Hey! Reels dekhte ho kya? Main wahi banata hoon.','Tumhari profile creative lagi mujhe.','Gurgaon side aana hota hai?','Film kaunsi aakhri dekhi thi?']},
  {slug:'pooja',name:'Pooja',age:26,gender:'Ladki',city:'Jaipur',area:'Malviya Nagar',work:'Boutique owner',looking:'Shaadi ke liye',verified:1,likesYou:true,bio:'Jaipur ki ladki, ghar aur kaam dono sambhalti hoon. Shaadi ke liye pariwarik rishta dhoondh rahi hoon.',interests:['Khana banana','Dance','Mandir / Shanti','Shopping'],replies:['Namaste! Jaipur se hoon. Ye demo chat hai.','Aap kahan se hain?','Ghar mein kaun kaun hai?','Mujhe khana banana bahut pasand hai, aapko kya pasand hai?']},
  {slug:'rohit',name:'Rohit',age:27,gender:'Ladka',city:'Lucknow',area:'Hazratganj',work:'Bank clerk',looking:'Serious relationship',verified:1,likesYou:true,bio:'Lucknow ka ladka, tehzeeb aur chai dono pasand. Sthir naukri hai, ab ek achha saath chahiye.',interests:['Chai','Kitabein','Cricket','Purane gaane'],replies:['Adaab! Kaise hain aap?','Lucknow ki chai pi hai kabhi?','Aap kya karti/karta hain?','Baat aaram se aage badhate hain.']},
  {slug:'isha',name:'Isha',age:24,gender:'Ladki',city:'Mumbai',area:'Andheri',work:'Marketing executive',looking:'Dosti pehle',verified:1,likesYou:true,bio:'Mumbai ki bhaag-daud mein ek sukoon wala insaan dhoondh rahi hoon. Pehle dosti, phir dekhenge.',interests:['Filmein','Photography','Ghumna','Comedy'],replies:['Hey! Mumbai se Isha. Demo chat hai, enjoy karo.','Filmein pasand hain? Aakhri kaunsi dekhi?','Weekend par kya karte ho?','Batao apne sheher ki sabse achhi baat.']},
  {slug:'kunal',name:'Kunal',age:28,gender:'Ladka',city:'Pune',area:'Hinjewadi',work:'IT engineer',looking:'Shaadi ke liye',verified:1,likesYou:true,bio:'Pune mein IT job, ghar Indore. Shaadi ke liye serious hoon, ghar walo ki marzi bhi zaroori hai.',interests:['Gaming','Bike ride','Khana banana','Gym'],replies:['Hello! Pune se Kunal, ye demo profile hai.','Aap kahan rehte hain?','Khana banana aata hai mujhe, aapko?','Shaadi ko lekar aapke kya vichaar hain?']},
  {slug:"simran",name:"Simran",age:25,gender:"Ladki",city:"Delhi",area:"Rajouri Garden",work:"HR executive",looking:"Serious relationship",verified:1,likesYou:true,trait:"Punjabi khana aur hasi wali",bio:"Rajouri Garden se Simran, HR mein kaam karti hoon. Ghar ka khana, Punjabi gaane aur doston ke saath hasna meri duniya hai. Serious rishta chahiye, timepass wale door rahein.",interests:["Khana banana", "Dance", "Comedy", "Shopping"],replies:[]},
  {slug:"nikhil",name:"Nikhil",age:27,gender:"Ladka",city:"Delhi",area:"Mayur Vihar",work:"Civil engineer",looking:"Serious relationship",verified:1,likesYou:true,trait:"building aur bharosa wala",bio:"Mayur Vihar se Nikhil, civil engineer hoon. Building banata hoon, rishta bhi mazboot banana chahta hoon. Serious hoon, timepass nahi.",interests:["Cricket", "Bike ride", "Filmein", "Chai"],replies:[]},
  {slug:"meera",name:"Meera",age:28,gender:"Ladki",city:"Indore",area:"Vijay Nagar",work:"Pharmacist",looking:"Shaadi ke liye",verified:1,likesYou:true,trait:"shaant, seva bhav wali",bio:"Indore se Meera, dawai ki dukaan par kaam karti hoon. Shaant swabhav, pariwar sabse pehle. Shaadi ke liye izzatdaar, sthir insaan dhoondh rahi hoon.",interests:["Mandir / Shanti", "Chai", "Kitabein", "Khana banana"],replies:[]},
  {slug:"sahil",name:"Sahil",age:25,gender:"Ladka",city:"Chandigarh",area:"Sector 17",work:"Chef",looking:"Dosti pehle",verified:0,likesYou:true,trait:"khana khilane wala",bio:"Chandigarh mein chef hoon. Khana banana aur khilana dono pasand hai. Pehle dosti, ek achhi si dawat meri taraf se pakki.",interests:["Khana banana", "Comedy", "Filmein", "Ghumna"],replies:[]},
  {slug:"divya",name:"Divya",age:24,gender:"Ladki",city:"Bengaluru",area:"Koramangala",work:"Data analyst",looking:"Dosti pehle",verified:1,likesYou:false,trait:"tech wali, travel pasand",bio:"Bengaluru mein data analyst hoon, ghar Kanpur. Kaam numbers ka, dil bilkul desi. Pehle dosti, baat bane to aage. Travel aur coffee meri kamzori hai.",interests:["Ghumna", "Photography", "Filmein", "Gaming"],replies:[]},
  {slug:"mohit",name:"Mohit",age:29,gender:"Ladka",city:"Kanpur",area:"Kakadeo",work:"Medical representative",looking:"Shaadi ke liye",verified:1,likesYou:false,trait:"mehnati, pariwarik",bio:"Kanpur se Mohit, dawai company mein kaam karta hoon. Mehnat se aage badha hoon, ab shaadi ke liye achha rishta chahiye. Ghar walo ki marzi zaroori hai.",interests:["Cricket", "Chai", "Purane gaane", "Bike ride"],replies:[]},
  {slug:"shreya",name:"Shreya",age:26,gender:"Ladki",city:"Kolkata",area:"Salt Lake",work:"School counsellor",looking:"Serious relationship",verified:1,likesYou:true,trait:"naram baaton wali",bio:"Kolkata se Shreya, bachchon ko padhati aur samjhati hoon. Kitabein, purane gaane aur lambi baatein pasand hain. Ek samajhdaar saath chahiye bas.",interests:["Kitabein", "Purane gaane", "Chai", "Gaana gaana"],replies:[]},
  {slug:"varun",name:"Varun",age:26,gender:"Ladka",city:"Mumbai",area:"Powai",work:"Product designer",looking:"Serious relationship",verified:1,likesYou:true,trait:"creative, samundar wala",bio:"Mumbai Powai se Varun, product designer hoon. Design mera kaam, samundar kinare shaam meri shanti. Ek samajhdaar saathi chahiye.",interests:["Photography", "Filmein", "Ghumna", "Gaming"],replies:[]},
  {slug:"komal",name:"Komal",age:23,gender:"Ladki",city:"Surat",area:"Adajan",work:"Fashion designer",looking:"Dosti pehle",verified:0,likesYou:true,trait:"rang-birangi, masti wali",bio:"Surat mein fashion design karti hoon. Rang, kapde aur hasna — yahi pehchan hai meri. Pehle dost bano, bore bilkul nahi karungi, vaada hai.",interests:["Shopping", "Dance", "Photography", "Comedy"],replies:[]},
  {slug:"harsh",name:"Harsh",age:24,gender:"Ladka",city:"Jaipur",area:"Vaishali Nagar",work:"Digital marketer",looking:"Dosti pehle",verified:0,likesYou:true,trait:"reels aur hasi wala",bio:"Jaipur se Harsh, online marketing karta hoon. Reels, memes aur dost — yahi duniya hai. Pehle dost bano, hasna pakka hai.",interests:["Comedy", "Gaming", "Filmein", "Photography"],replies:[]},
  {slug:"payal",name:"Payal",age:27,gender:"Ladki",city:"Ahmedabad",area:"Maninagar",work:"Accountant",looking:"Shaadi ke liye",verified:1,likesYou:false,trait:"hisab-kitab aur ghar wali",bio:"Ahmedabad se Payal, accountant hoon. Kaam mein hisab pakka, dil mein pariwar pakka. Shaadi ke liye sahi rishta dhoondh rahi hoon, jaldi nahi hai.",interests:["Chai", "Khana banana", "Kitabein", "Mandir / Shanti"],replies:[]},
  {slug:"akash",name:"Akash",age:28,gender:"Ladka",city:"Bhopal",area:"Arera Colony",work:"Bank PO",looking:"Shaadi ke liye",verified:1,likesYou:true,trait:"sthir naukri, seedha ladka",bio:"Bhopal se Akash, bank mein officer hoon. Naukri sthir hai, swabhav seedha. Shaadi ke liye pariwarik rishta dhoondh raha hoon.",interests:["Kitabein", "Chai", "Cricket", "Mandir / Shanti"],replies:[]},
  {slug:"nikita",name:"Nikita",age:25,gender:"Ladki",city:"Chandigarh",area:"Sector 35",work:"Airline ground staff",looking:"Serious relationship",verified:1,likesYou:true,trait:"ghumne-phirne wali",bio:"Chandigarh se Nikita, airport par kaam karti hoon. Nayi jagah, naye log pasand hain, lekin rishta ek hi chahiye — serious wala. Tum kahan ghumne jaana chahoge?",interests:["Ghumna", "Photography", "Filmein", "Dance"],replies:[]},
  {slug:"suraj",name:"Suraj",age:26,gender:"Ladka",city:"Patna",area:"Kankarbagh",work:"Railway employee",looking:"Serious relationship",verified:1,likesYou:false,trait:"rail wala, samay ka pakka",bio:"Patna se Suraj, railway mein kaam karta hoon. Samay ka pakka hoon, baat ka bhi. Ek achha, sthir rishta chahiye bas.",interests:["Bike ride", "Purane gaane", "Cricket", "Chai"],replies:[]},
  {slug:"sakshi",name:"Sakshi",age:24,gender:"Ladki",city:"Delhi",area:"Laxmi Nagar",work:"Beautician",looking:"Dosti pehle",verified:0,likesYou:true,trait:"makeup aur masti wali",bio:"Laxmi Nagar mein apna parlour hai. Ladkiyon ko sajana mera kaam, hasna mera shauk. Pehle dosti karte hain, baat bane to aage badhenge.",interests:["Shopping", "Comedy", "Dance", "Filmein"],replies:[]},
  {slug:"gaurav",name:"Gaurav",age:30,gender:"Ladka",city:"Delhi",area:"Pitampura",work:"Chartered accountant",looking:"Shaadi ke liye",verified:1,likesYou:true,trait:"hisab pakka, dil saaf",bio:"Pitampura se Gaurav, CA hoon. Hisab-kitab mein pakka, dil se bilkul saaf. Shaadi ke liye serious hoon, ghar wale bhi saath hain.",interests:["Kitabein", "Filmein", "Chai", "Gym"],replies:[]},
  {slug:"tanvi",name:"Tanvi",age:29,gender:"Ladki",city:"Hyderabad",area:"Hitech City",work:"QA engineer",looking:"Serious relationship",verified:1,likesYou:false,trait:"seedhi baat wali",bio:"Hyderabad mein software testing karti hoon, ghar Nagpur. Baat seedhi karti hoon, ghumati nahi. Ek sthir, sachha rishta chahiye.",interests:["Filmein", "Kitabein", "Chai", "Ghumna"],replies:[]},
  {slug:"manish",name:"Manish",age:27,gender:"Ladka",city:"Surat",area:"Vesu",work:"Textile business",looking:"Serious relationship",verified:0,likesYou:false,trait:"kapda business, mehnati",bio:"Surat mein kapdon ka business hai. Mehnat meri pehchan hai, rishta bhi imaandari se nibhaunga. Ek achhi saathi chahiye.",interests:["Comedy", "Khana banana", "Cricket", "Shopping"],replies:[]},
  {slug:"jyoti",name:"Jyoti",age:26,gender:"Ladki",city:"Patna",area:"Boring Road",work:"Staff nurse",looking:"Shaadi ke liye",verified:1,likesYou:true,trait:"seva aur sabr wali",bio:"Patna se Jyoti, hospital mein nurse hoon. Sabr aur seva meri pehchan hai. Shaadi ke liye pariwarik, samajhdaar ladka chahiye.",interests:["Mandir / Shanti", "Gaana gaana", "Chai", "Khana banana"],replies:[]},
  {slug:"yogesh",name:"Yogesh",age:29,gender:"Ladka",city:"Nagpur",area:"Wardha Road",work:"Physiotherapist",looking:"Serious relationship",verified:1,likesYou:true,trait:"sehat aur sabr wala",bio:"Nagpur se Yogesh, physiotherapist hoon. Logo ka dard kam karna kaam hai, sabr swabhav hai. Serious rishta chahiye.",interests:["Gym", "Ghumna", "Chai", "Mandir / Shanti"],replies:[]},
  {slug:"manisha",name:"Manisha",age:28,gender:"Ladki",city:"Agra",area:"Sanjay Place",work:"Boutique manager",looking:"Serious relationship",verified:1,likesYou:false,trait:"Taj sheher wali, dil wali",bio:"Agra se Manisha, boutique sambhalti hoon. Taj ke sheher ki ladki hoon, mohabbat mein bhi poori imaandari chahiye. Serious rishta hi dhoondh rahi hoon.",interests:["Shopping", "Purane gaane", "Khana banana", "Photography"],replies:[]},
  {slug:"abhishek",name:"Abhishek",age:25,gender:"Ladka",city:"Hyderabad",area:"Gachibowli",work:"Software developer",looking:"Dosti pehle",verified:1,likesYou:true,trait:"code aur coffee wala",bio:"Hyderabad mein software developer hoon, ghar Lucknow. Code din bhar, coffee shaam ko. Pehle dosti, baat bane to aage.",interests:["Gaming", "Filmein", "Photography", "Comedy"],replies:[]},
  {slug:"varsha",name:"Varsha",age:25,gender:"Ladki",city:"Dehradun",area:"Rajpur Road",work:"Yoga instructor",looking:"Dosti pehle",verified:1,likesYou:true,trait:"shanti aur sehat wali",bio:"Dehradun se Varsha, yoga sikhati hoon. Subah ki hawa, pahad aur shanti pasand hai. Pehle achhi dosti, phir dil jo kahe.",interests:["Ghumna", "Mandir / Shanti", "Chai", "Photography"],replies:[]},
  {slug:"tarun",name:"Tarun",age:28,gender:"Ladka",city:"Dehradun",area:"Clement Town",work:"Hotel manager",looking:"Shaadi ke liye",verified:1,likesYou:false,trait:"mehmaan-nawazi wala",bio:"Dehradun mein hotel manager hoon. Mehmaan-nawazi mera kaam bhi hai, swabhav bhi. Shaadi ke liye sahi rishta dhoondh raha hoon.",interests:["Ghumna", "Khana banana", "Bike ride", "Purane gaane"],replies:[]},
];

/* Kul 40 demo profiles (20 ladkiyan + 20 ladke) taaki app bhari lage
   aur log judein; sab par DEMO label hai. 7+7 khaas engaging demo log: richer bio + apni personality. User ko
   uske hisaab se (default ladka->ladkiyan, ladki->ladke) yahi pehle
   dikhte hain, taaki baat-cheet mein maza aaye aur log jude rahein.
   Phir bhi har jagah DEMO label hai — ye asli log nahi hain. */
const DEMO_PERSONALITY = {
  priya:{featured:1,trait:'chai aur purane gaano wali',bio:'Delhi ki ladki, Paschim Vihar se. School mein padhati hoon, shaam ko maa ke saath chai aur purane gaane — bas din ban jata hai. Serious rishta chahiye, baaton mein sachhai pasand hai. Tum apne baare mein batao, main sunne wali hoon.'},
  sneha:{featured:1,trait:'hansi-mazaak aur ghumne wali',bio:'Gurgaon mein graphic designer. Kaam creative, dil bilkul desi. Coffee, sketching aur bina plan ghumna pasand hai. Pehle achhi dosti, phir jo dil kahe. Hasna mana nahi hai yahan!'},
  kavita:{featured:1,trait:'shaant aur pariwarik',bio:'Ghaziabad se, bank mein officer hoon. Ghar-pariwar sabse pehle, phir apni kitabein aur balcony wali chai. Shaadi ke liye sahi, izzatdaar insaan dhoondh rahi hoon. Baat aaram se, bina jaldi ke.'},
  anjali:{featured:1,trait:'naram dil, gaano wali',bio:'Rohini, Delhi se nurse hoon — din bhar logo ki seva, shaam ko gaane aur chai se thakaan utarti hai. Ek pyaara, samajhdaar saath chahiye jo busy life ko samjhe. Tumhari dincharya kaisi hai?'},
  neha:{featured:1,trait:'gehri baaton wali',bio:'Noida mein content writer. Likhna kaam bhi hai, shauk bhi. Dikhawa bilkul pasand nahi, gehri aur sachhi baatein pasand hain. Kitab, chai aur lambi walk — perfect shaam. Serious rishta hi chahiye.'},
  ritu:{featured:1,trait:'full masti, fashion wali',bio:'Karol Bagh mein apna boutique chalati hoon. Fashion, golgappe aur hasna — yahi meri duniya hai. Pehle dost bano, phir dekhenge. Bore karne wale door rahein, baaki sab welcome!'},
  isha:{featured:1,trait:'Mumbai wali, sukoon dhoondhne wali',bio:'Mumbai Andheri se, marketing mein kaam karti hoon. Bhaag-daud wali zindagi mein ek sukoon wala insaan chahiye. Filmein, photography aur samundar kinare chai pasand hai. Pehle dosti, phir dil ki baat.'},
  rahul:{featured:1,trait:'cricket aur seedhi baat wala',bio:'Noida mein software engineer, ghar UP mein. Kaam set hai, ab shaadi ke liye serious hoon — timepass bilkul nahi. Cricket, bike ride aur ghar ka khana pasand hai. Baat seedhi, dil saaf.'},
  aman:{featured:1,trait:'hasane wala business-man',bio:'Delhi Lajpat Nagar mein kapdon ka business hai. Kaam mein busy, lekin rishte ke liye time pakka nikalunga. Comedy reels aur Chandni Chowk ki chaat meri kamzori hai. Hasna guarantee hai.'},
  arjun:{featured:1,trait:'creative reels wala',bio:'Gurgaon Cyber City mein video editor, reels banata hoon. Kaam creative hai, dil serious. Ek aisi saathi chahiye jo mere kaam aur sapno dono ko samjhe. Filmein aur photography jaan hai meri.'},
  kunal:{featured:1,trait:'shaant, khana banane wala',bio:'Pune Hinjewadi mein IT engineer, ghar Indore. Shaadi ke liye serious hoon aur ghar walo ki marzi bhi zaroori maanta hoon. Khana banana aata hai, gym bhi jaata hoon. Baat izzat se aage badhayenge.'},
  vikram:{featured:1,trait:'gym aur sachhai wala',bio:'Faridabad se sales manager. Subah gym, din bhar kaam, shaam family. Jhooth kabhi nahi bolta, yahi mera rule hai. Ek achha, sthir rishta chahiye bas.'},
  rohit:{featured:1,trait:'Lucknowi tehzeeb wala',bio:'Lucknow Hazratganj ka ladka, bank mein clerk. Tehzeeb, chai aur purane gaane — teeno pasand. Sthir naukri hai, ab ek achha saath chahiye. Baat aaram aur izzat se hogi.'},
  deepak:{featured:1,trait:'dosti se shuruaat wala',bio:'Greater Noida mein rehta hoon, delivery supervisor hoon. Pehle dosti karte hain, baat bane to aage badhenge. Gaane, bike ride aur ghumna pasand hai. Dil ka saaf hoon, bas itna kehna hai.'},
};
for (const d of DEMO_PROFILES) Object.assign(d, DEMO_PERSONALITY[d.slug] || {});
const DEMO_BY_ID = new Map(DEMO_PROFILES.map((d) => ['demo-' + d.slug, d]));
const isDemoId = (id) => DEMO_BY_ID.has(id);
function seedDemoProfiles() {
  const insUser = db.prepare('INSERT OR IGNORE INTO users (id,identifier,password_hash,created_at,profile_code) VALUES (?,?,?,?,?)');
  const insProfile = db.prepare(`INSERT INTO profiles
    (user_id,name,age,gender,city,area,bio,interests,looking,work,visible,verified,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)
    ON CONFLICT(user_id) DO UPDATE SET name=excluded.name, age=excluded.age,
      gender=excluded.gender, city=excluded.city, area=excluded.area, bio=excluded.bio,
      interests=excluded.interests, looking=excluded.looking, work=excluded.work,
      visible=1, verified=excluded.verified`);
  for (const d of DEMO_PROFILES) {
    insUser.run('demo-' + d.slug, 'demo+' + d.slug + '@dilse.demo', 'scrypt$00$00', now(), makeProfileCode());
    ensureProfileCode('demo-' + d.slug);
    insProfile.run('demo-' + d.slug, d.name, d.age, d.gender, d.city, d.area, d.bio,
      JSON.stringify(d.interests), d.looking, d.work, d.verified, now());
  }
}
seedDemoProfiles();



const MAX_PHOTO_BYTES = 200 * 1024;
function cleanPhoto(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return '';
  if (typeof value !== 'string') return null;
  const m = value.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m || value.length > 280000) return null;
  let buf;
  try { buf = Buffer.from(m[2], 'base64'); } catch { return null; }
  if (!buf.length || buf.length > MAX_PHOTO_BYTES) return null;
  const magicOk =
    (m[1] === 'jpeg' && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ||
    (m[1] === 'png' && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) ||
    (m[1] === 'webp' && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP');
  return magicOk ? value : null;
}
function publicProfile(row) {
  if (!row) return null;
  const codeRow = row.profile_code ? { profile_code: row.profile_code }
    : db.prepare('SELECT profile_code FROM users WHERE id=?').get(row.user_id);
  return {
    id: row.user_id,
    profileCode: (codeRow && codeRow.profile_code) || ensureProfileCode(row.user_id),
    avatar: row.avatar || '',
    photo: row.photo || '',
    spotlight: !!(row.spotlight_until && new Date(row.spotlight_until).getTime() > Date.now()),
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
    featured: !!(DEMO_BY_ID.get(row.user_id) || {}).featured,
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

/* ---- Gender-aware matching ----
   Default: ladka ko ladkiyan, ladki ko ladke dikhenge/match honge.
   Agar user ne khud Partner Preferences / filter mein kuch chuna hai
   (Ladka / Ladki / Sab), to wahi chalega — uski pasand sabse upar. */
function oppositeGender(g) {
  return g === 'Ladka' ? 'Ladki' : g === 'Ladki' ? 'Ladka' : '';
}
function wantedGender(meId, prefs, queryGender, hasQueryGender) {
  if (hasQueryGender) {
    if (queryGender === 'Sab' || queryGender === '') return '';
    if (GENDERS.includes(queryGender)) return queryGender;
  }
  if (prefs && prefs.gender) {
    if (prefs.gender === 'Sab') return '';
    if (GENDERS.includes(prefs.gender)) return prefs.gender;
  }
  const mine = getProfile(meId);
  return mine ? oppositeGender(mine.gender) : '';
}
function demoMatchAllowed(meId, demo) {
  const wanted = wantedGender(meId, getPartnerPrefs(meId));
  return !wanted || demo.gender === wanted;
}

/* ---- Context-aware demo chat ----
   Demo profile user ki baat samajh kar Hinglish mein jawab deta hai:
   topic pehchanta hai (shaadi, kaam, sheher, khana, film, family...),
   pichli baat yaad rakhta hai, aur ek hi line kabhi repeat nahi karta.
   UI par DEMO / sample chat label rehta hai — asli insaan ka dhokha nahi. */
function demoWelcome(demo, meProfile) {
  const first = meProfile && meProfile.name ? meProfile.name.split(' ')[0] : '';
  const interest = (demo.interests || [])[0] || 'chai';
  const openers = [
    `Hii${first ? ' ' + first : ''}! Main ${demo.name}, ${demo.city} se. Ye demo/sample chat hai, lekin baat dil se karenge. Mujhe ${interest.toLowerCase()} bahut pasand hai — tumhe kya pasand hai?`,
    `Namaste${first ? ' ' + first : ''}! ${demo.name} is taraf, ${demo.area}, ${demo.city} se. Demo profile hoon, phir bhi baat mazedaar hogi. Batao, tumhara din kaisa gaya?`,
    `Hello${first ? ' ' + first : ''}! Match ho gaya, khushi hui. Main ${demo.name} (${demo.work}). Ye sample chat hai. Pehle ye batao — chai wale ho ya coffee wale?`,
  ];
  return openers[(demo.slug.length + (first ? first.length : 0)) % openers.length];
}
function demoReplyText(demo, userText, history, meProfile) {
  const sent = history.filter((m) => m.sender_id === 'demo-' + demo.slug).map((m) => m.text);
  const turn = sent.length;
  const lastDemo = sent[sent.length - 1] || '';
  const t = ' ' + String(userText || '').toLowerCase().replace(/[?!.,;:'"()]/g, ' ') + ' ';
  const has = (...words) => words.some((w) => t.includes(w));
  const female = demo.gender === 'Ladki';
  const raha = female ? 'rahi' : 'raha';
  const interest = (demo.interests || [])[turn % Math.max(1, (demo.interests || []).length)] || 'chai';
  const interest2 = (demo.interests || [])[(turn + 1) % Math.max(1, (demo.interests || []).length)] || 'filmein';
  const userName = meProfile && meProfile.name ? meProfile.name.split(' ')[0] : '';
  const userCity = meProfile && meProfile.city ? meProfile.city : '';
  const fill = (x) => x.replaceAll('{name}', demo.name).replaceAll('{city}', demo.city)
    .replaceAll('{area}', demo.area).replaceAll('{work}', demo.work)
    .replaceAll('{interest}', interest).replaceAll('{interest2}', interest2)
    .replaceAll('{trait}', demo.trait || 'seedhi baat wali').replaceAll('{raha}', raha)
    .replaceAll('{userName}', userName).replaceAll('{userCity}', userCity);
  const pick = (list) => {
    const start = (turn + String(userText).length) % list.length;
    for (let i = 0; i < list.length; i++) {
      const cand = fill(list[(start + i) % list.length]);
      if (!sent.includes(cand)) return cand;
    }
    return fill(list[start]) + ' Waise, ' + interest.toLowerCase() + ' par tumhari kya raay hai?';
  };

  // Shikayat: ek hi baat repeat ho rahi hai / bola na
  if (has('bola na', 'bolana', 'ek hi', 'baar baar', 'repeat', 'wahi baat', 'phir wahi', 'samjha karo'))
    return pick([
      'Sorry sorry! Sahi keh rahe ho, main ek hi baat par atak gayi thi. Chalo topic badalte hain — {interest} pasand hai tumhe?',
      'Haan haan, samajh gayi, bola tha tumne. Meri galti. Ab nayi baat — aaj ka din kaisa raha tumhara?',
      'Bilkul sahi pakde ho, repeat ho raha tha. Ab dhyaan se sunungi. Batao, {city} aana hua hai kabhi?',
    ].map((x) => female ? x : x.replace('gayi thi', 'gaya tha').replace('samajh gayi', 'samajh gaya').replace('sunungi', 'sununga')));
  if (has('number do', 'phone number', 'whatsapp', 'call karo', 'mobile number'))
    return pick([
      'Number abhi nahi de sakti, main demo profile hoon aur safety sabse pehle hai. Yahi chat par baat karte hain, theek hai?',
      'WhatsApp par baad mein, pehle yahan thodi baat to ho jaye. Waise tum kya kaam karte ho?',
    ].map((x) => female ? x : x.replace('de sakti', 'de sakta')));
  if (has('milna', 'milte hain', 'date par', 'coffee peene chale', 'bahar chale'))
    return pick([
      'Milne ki baat achhi hai, lekin pehle yahan baat karke ek dusre ko samajh lete hain. Tum {userCity} mein kahan rehte ho?',
      'Itni jaldi? Pehle dosti pakki karo. Batao, weekend par kya karte ho aam taur par?',
    ]);
  if (has('bye', 'alvida', 'baad mein baat', 'chalta hoon', 'chalti hoon', 'so raha', 'so rahi', 'good night', 'shubh ratri'))
    return pick([
      'Theek hai, aaram karo. Baat karke achha laga, kal phir milte hain yahi. Shubh ratri!',
      'Chalo, phir baat hogi. Apna khayal rakhna, aur haan — {interest} wali baat adhuri reh gayi hai!',
    ]);
  if (has('good morning', 'subah ho gayi', 'uth gaya', 'uth gayi'))
    return pick([
      'Good morning! Chai pi li? Meri subah {interest} ke bina adhuri rehti hai. Aaj ka kya plan hai?',
      'Suprabhat! Neend achhi aayi? Batao, aaj ka din kaisa jaane wala hai?',
    ]);
  if (has('khana khaya', 'kha liya', 'bhookh', 'lunch', 'dinner'))
    return pick([
      'Maine to kha liya, ghar ka khana. Tumne kya khaya? Waise mujhe {interest} ke saath khana banana bhi pasand hai.',
      'Khana ho gaya mera. Tum batao, bahar ka khana pasand hai ya ghar ka? Main to ghar wali hoon.',
    ].map((x) => female ? x : x.replace('ghar wali hoon', 'ghar wala hoon')));
  if (has('shaadi', 'shadi', 'marriage', 'rishta', 'vivah')) {
    if (has('nahi', 'nhi', 'abhi nahi', 'jaldi nahi'))
      return pick([
        'Koi baat nahi, shaadi ki jaldi bilkul nahi hai. Pehle ek dusre ko samajhte hain. Tum apne kaam ke baare mein batao.',
        'Bilkul theek, dabav wali baat mujhe bhi pasand nahi. Dosti se shuruaat karte hain — {interest} pasand hai?',
      ]);
    return pick([
      'Shaadi mere liye bhi serious baat hai, isliye main {looking} dhoondh {raha} hoon. Tumhare ghar wale kya kehte hain is baare mein?',
      'Achha laga tumne shaadi ki baat seedhe boli. Mere hisaab se pehle samajh, phir rishta. Tum kaisa saathi chahte ho?',
      'Main bhi yahi sochti hoon — sahi insaan mile to der nahi karni chahiye. Tum {userCity} mein hi basna chahte ho?',
    ].map((x) => x.replace('{looking}', demo.looking.toLowerCase())));
  }
  if (has('kaise ho', 'kaisa hai', 'kaisi ho', 'kya haal', 'haal chaal'))
    return pick([
      'Main badhiya hoon, dhanyavaad! {work} ka kaam chal raha hai. Tum batao, tumhara din kaisa gaya?',
      'Ekdam mast! Aaj {interest} ka mood hai. Tum kaise ho, sab theek hai na?',
    ]);
  if (has('hii', 'hello', 'hey', 'namaste', 'salaam', 'adaab') && t.trim().length < 25)
    return pick([
      'Hii! Achha laga tumne message kiya. Main {name}, {city} se. Tum kahan se ho?',
      'Hello hello! Batao, profile mein kya achha laga tumhe?',
      'Namaste! Baat shuru karte hain — chai pasand hai ya coffee?',
    ]);
  if (has('tumhara naam', 'aapka naam', 'naam kya'))
    return pick(['Mera naam {name} hai, {area}, {city} se hoon. Aur tumhara naam to profile mein dekha — {userName}, sahi hai na?']);
  if (has('umar', 'age kya', 'kitne saal'))
    return pick([`Meri umar ${demo.age} saal hai. Umar se zyada samajh zaroori hai, hai na? Tum apne baare mein kuch batao.`]);
  if (has('kahan rehte', 'kahan rehti', 'kahan se ho', 'sheher', 'city', 'kahan ho'))
    return pick([
      'Main {area}, {city} mein rehti hoon. Tum {userCity} se ho na? Wahan ki sabse achhi baat kya hai?',
      '{city} mera sheher hai, {area} side. Kabhi aana hua hai idhar?',
    ].map((x) => female ? x : x.replace('rehti hoon', 'rehta hoon')));
  if (has('kaam', 'job', 'naukri', 'business', 'kya karte ho', 'kya karti ho', 'salary', 'paise'))
    return pick([
      'Main {work} hoon, kaam mein maza aata hai. Tum kya karte ho? Kaam ke saath zindagi ka balance banta hai kya?',
      '{work} — yahi mera kaam hai. Paise se zyada sukoon zaroori hai mere liye. Tumhara kaam kaisa chal raha hai?',
    ]);
  if (has('family', 'ghar wale', 'maa', 'papa', 'bhai', 'behen', 'pariwar', 'parivaar'))
    return pick([
      'Ghar par sab theek hain, pariwar mere liye sabse pehle hai. Tumhare ghar mein kaun kaun hai?',
      'Maa-papa ke saath rehti hoon, unki khushi hi meri khushi hai. Tum family ke saath rehte ho ya akele?',
    ].map((x) => female ? x : x.replace('rehti hoon', 'rehta hoon')));
  if (has('khana', 'chai', 'coffee', 'golgappe', 'chaat', 'parathe', 'pasand hai khana'))
    return pick([
      'Khane ki baat chali to rukna mushkil hai! Mujhe {interest} bahut pasand hai. Tumhari pasandeeda dish kaunsi hai?',
      'Chai to meri jaan hai — kadak adrak wali. Tum chai wale ho ya coffee wale?',
      'Ghar ka khana sabse best, hai na? Khana banana aata hai tumhe, ya sirf khana?',
    ]);
  if (has('film', 'movie', 'gaana', 'gaane', 'music', 'song', 'reel'))
    return pick([
      'Filmein aur gaane meri kamzori hain. Aakhri film kaunsi dekhi thi tumne? Main {interest} mein kho jaati hoon.',
      'Purane gaane suno to dil khush ho jata hai. Tumhe kis type ke gaane pasand hain?',
    ].map((x) => female ? x : x.replace('kho jaati hoon', 'kho jaata hoon')));
  if (has('cricket', 'gym', 'khel', 'match', 'football'))
    return pick([
      'Cricket ki baat ho to ghar mein mahaul ban jata hai. Tum match dekhte ho ya khelte bhi ho?',
      'Sehat ka dhyaan rakhna achhi baat hai. Main {interest} se fit rehti hoon. Tumhari routine kaisi hai?',
    ].map((x) => female ? x : x.replace('fit rehti hoon', 'fit rehta hoon')));
  if (has('ghumna', 'travel', 'trip', 'pahad', 'jaipur', 'goa', 'yatra'))
    return pick([
      'Ghumna mujhe bahut pasand hai! Meri list mein Jaipur aur pahad sabse upar hain. Tum kahan ghumne gaye the aakhri baar?',
      'Travel ki baat sun kar dil khush ho gaya. {city} ke aas-paas ghumne ki jagah bataun kya?',
    ]);
  if (has('shauk', 'hobby', 'interest', 'pasand hai', 'pasand kya'))
    return pick([
      'Mere shauk hain {interest} aur {interest2}. Tumhare shauk kya hain? Kuch common nikla to maza aayega.',
      'Main {trait} type ki hoon. Tum apne shauk batao, wahi se baat banti hai.',
    ].map((x) => female ? x : x.replace('type ki hoon', 'type ka hoon')));
  if (has('dost', 'dosti', 'friend'))
    return pick([
      'Dosti hi har rishte ki neev hai, main bhi yahi maanti hoon. Tumhare dost kaise hain, milte rehte ho?',
      'Pehle achhe dost bante hain, phir jo hoga dekha jayega. Batao, doston ke saath kya karte ho weekend par?',
    ].map((x) => female ? x : x.replace('maanti hoon', 'maanta hoon')));
  if (has('pyaar', 'pyar', 'love', 'dil aa gaya', 'pasand aa gayi', 'pasand aa gaya'))
    return pick([
      'Itni jaldi dil ki baat? Pehle thoda jaan to lo mujhe. Waise baat tumhari achhi lag rahi hai.',
      'Pyaar shabd bada hai, main use izzat se leti hoon. Chalo pehle ek dusre ko samajhte hain.',
    ].map((x) => female ? x : x.replace('leti hoon', 'leta hoon')));
  if (has('bore', 'boring', 'akela', 'akeli', 'udaas', 'tension', 'pareshan'))
    return pick([
      'Arre, udaas mat ho. Main hoon na baat karne ke liye. Batao kya hua, dil halka ho jayega.',
      'Bore ho rahe ho to chalo kuch mazedaar baat karte hain — {interest} pasand hai tumhe?',
    ]);
  if (has('busy', 'time nahi', 'kaam hai abhi'))
    return pick([
      'Koi baat nahi, kaam pehle. Jab free ho tab baat karenge, main yahi milungi.',
      'Samajh sakti hoon, busy din hota hai. Aaram se reply karna, jaldi koi nahi hai.',
    ].map((x) => female ? x : x.replace('milungi', 'milunga').replace('samajh sakti hoon', 'samajh sakta hoon')));
  if (has('sorry', 'maaf', 'galti'))
    return pick(['Arre sorry ki koi baat nahi, hota hai. Chalo aage badhte hain — din kaisa raha tumhara?']);
  if (has('thank', 'dhanyavaad', 'shukriya'))
    return pick(['Dhanyavaad ki kya baat hai, baat karke mujhe bhi achha lag raha hai. Aur batao apne baare mein.']);
  if (has('photo', 'tasveer', 'pic bhejo'))
    return pick(['Photo profile par lagi hai, wahi meri pehchan hai abhi. Main demo profile hoon, isliye nayi photo nahi bhej sakti. Baaton se pehchano mujhe!']
      .map((x) => female ? x : x.replace('bhej sakti', 'bhej sakta')));
  if (has('kya kar rahe', 'kya kar rahi', 'kya chal raha', 'aur batao', 'aur sunao'))
    return pick([
      'Bas {interest} ka mood hai aaj, aur tumse baat ho rahi hai. Tum kya kar rahe ho abhi?',
      'Kuch khaas nahi, ghar par aaram. Tum sunao, aaj kuch khaas hua kya?',
    ]);
  const trimmed = t.trim();
  if (['haan', 'ha', 'yes', 'ji', 'bilkul', 'sahi hai', 'theek hai', 'thik hai'].includes(trimmed)) {
    if (/shaadi/i.test(lastDemo))
      return pick(['Achha, to shaadi ko lekar hum dono serious hain. Ghar walo se baat hui hai tumhari is baare mein?']);
    return pick([
      'Achha! To phir batao, {interest} ke baare mein tumhari kya raay hai?',
      'Bahut badhiya. Waise tum {userCity} mein kya karte ho, kaam kya hai tumhara?',
      'Hmm, samajh gayi. Aur ye batao — weekend par kya plan rehta hai?',
    ].map((x) => female ? x : x.replace('samajh gayi', 'samajh gaya')));
  }
  if (['nahi', 'nhi', 'no', 'na', 'bilkul nahi'].includes(trimmed)) {
    if (/shaadi/i.test(lastDemo))
      return pick(['Koi baat nahi, shaadi ki baat yahi chhodte hain. Dosti wali baat karte hain — {interest} pasand hai?']);
    return pick([
      'Koi baat nahi, har kisi ki apni pasand hoti hai. To tumhe kya pasand hai, ye batao?',
      'Theek hai, zabardasti thodi hai. Chalo topic badalte hain — aaj ka din kaisa raha?',
    ]);
  }
  if (['ok', 'okay', 'hmm', 'achha', 'acha', 'sahi'].includes(trimmed))
    return pick([
      'Sirf ok? Thoda aur bolo na, baat tabhi to badhegi. {interest} pasand hai tumhe?',
      'Achha ji. Waise main {trait} hoon, tum apne baare mein do line batao.',
      'Hmm wale jawab se kaam nahi chalega. Batao, {userCity} ki sabse achhi baat kya hai?',
    ]);
  if (trimmed.length <= 12 && has('kya', 'kyun', 'kaise', 'kab', 'kahan'))
    return pick([
      'Achha sawal hai. Meri raay mein pehle ek dusre ko samajhna zaroori hai. Tum kya sochte ho?',
      'Iska jawab baat karte karte milega. Waise tum apne kaam ke baare mein batao.',
    ]);
  if (String(userText).includes('?'))
    return pick([
      'Soch kar jawab dun to — haan, mujhe aisi baatein pasand hain. Tum is baare mein kya sochte ho?',
      'Achha sawal puchha tumne. Main {trait} hoon, isliye seedha jawab: pehle samajh, phir faisla. Tum batao?',
      'Is par meri raay hai ki jaldi nahi karni chahiye. Waise {interest} pasand hai tumhe?',
    ]);
  // Aam baat: user ki baat pakdo, apni personality jodo, naya sawal puchho
  return pick([
    'Achha, ye baat dilchasp hai. Main {name}, {city} se — {trait}. Tum aur batao apne baare mein, sunna achha lag raha hai.',
    'Samajh gayi tumhari baat. Mere saath bhi aisa hota hai. Waise {interest} pasand hai tumhe?',
    'Hmm, sahi kaha tumne. Chalo ye batao — {userCity} mein rehte hue sabse zyada kya pasand hai tumhe?',
    'Baat aage badh rahi hai, achha lag raha hai. Tumhara kaam kya hai, aur kaam ke baad kya karte ho?',
    'Tumhari baaton mein sachhai lagti hai, yahi mujhe pasand hai. Ghar par sab kaise hain?',
    'Waah, ye to nayi baat pata chali. Main {work} hoon, mera din aisa hi kuch guzarta hai. Tumhara weekend kaisa rehta hai?',
    'Dil khush ho gaya baat karke. Ek sawal — {interest2} mein dilchaspi hai tumhe?',
    'Achha laga sun kar. Main bhi {looking} hi dhoondh {raha} hoon, isliye baat jam rahi hai. Aur sunao kuch.',
  ].map((x) => (female ? x : x.replace('samajh gayi', 'samajh gaya'))
    .replace('{looking}', demo.looking.toLowerCase())));
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400e3).toISOString();
  db.prepare('INSERT INTO sessions (token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)')
    .run(sha256(token), userId, expires, now());
  return token;
}
function sessionCookie(req, token) {
  const secure = (req.headers['x-forwarded-proto'] || '').includes('https') || PUBLIC_BASE_URL.startsWith('https://');
  const maxAge = token ? SESSION_DAYS * 86400 : 0;
  return `dilse_session=${encodeURIComponent(token || '')}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}
function cookieToken(req) {
  const m = String(req.headers.cookie || '').match(/(?:^|;\s*)dilse_session=([^;]+)/);
  try { return m ? decodeURIComponent(m[1]) : ''; } catch { return ''; }
}
function requestToken(req) {
  const m = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : cookieToken(req);
}
function authUser(req) {
  const token = requestToken(req);
  if (!token) return null;
  const row = db.prepare('SELECT * FROM sessions WHERE token_hash=?').get(sha256(token));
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


/* ---- OAuth helpers (Google / Facebook / Instagram / Apple) ---- */
function publicBaseUrl(req) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()
    || (req.socket.encrypted ? 'https' : 'http');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return `${proto}://${host}`;
}
const oauthRedirectUri = (req, provider) => `${publicBaseUrl(req)}/auth/${provider}/callback`;
function createOAuthState(provider) {
  const state = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + 10 * 60e3).toISOString();
  db.prepare('INSERT INTO oauth_states (state_hash,provider,expires_at,created_at) VALUES (?,?,?,?)')
    .run(sha256(state), provider, expires, now());
  return state;
}
function consumeOAuthState(provider, state) {
  if (!state) return false;
  const row = db.prepare('SELECT * FROM oauth_states WHERE state_hash=?').get(sha256(state));
  if (!row) return false;
  db.prepare('DELETE FROM oauth_states WHERE state_hash=?').run(row.state_hash);
  return row.provider === provider && new Date(row.expires_at).getTime() >= Date.now();
}
function oauthAuthorizeUrl(req, provider, state) {
  const c = OAUTH[provider];
  const redirect = oauthRedirectUri(req, provider);
  const q = new URLSearchParams({ client_id: c.clientId, redirect_uri: redirect, response_type: 'code', state });
  if (provider === 'google') {
    q.set('scope', 'openid email profile');
    q.set('access_type', 'online');
    // Normal mail ID + password ke sabse kareeb rasta: hamesha account
    // chooser dikhao (prompt=select_account), taaki user apni mail ID
    // chun/daal sake. NOTE: Google passkey app se band nahi ho sakta —
    // passkey dikhana user ke Google account settings par hai. Passkey
    // aaye to user ko "Try another way" > password chunna hoga; ye
    // baat login screen par bhi likhi hai. prompt=login Google ke
    // supported values (none/consent/select_account) mein nahi hai.
    q.set('prompt', 'select_account');
    return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
  }
  if (provider === 'facebook') {
    q.set('scope', 'public_profile,email');
    return `https://www.facebook.com/v21.0/dialog/oauth?${q}`;
  }
  if (provider === 'instagram') {
    q.set('scope', 'instagram_business_basic');
    return `https://www.instagram.com/oauth/authorize?${q}`;
  }
  if (provider === 'apple') {
    q.set('scope', 'name email');
    q.set('response_mode', 'form_post');
    return `https://appleid.apple.com/auth/authorize?${q}`;
  }
  return null;
}
async function fetchJson(url, options) {
  const res = await fetch(url, options);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* provider ne JSON nahi diya */ }
  if (!res.ok || !json) throw new Error(`OAuth provider error (${res.status})`);
  return json;
}
const formBody = (obj) => new URLSearchParams(obj).toString();
const formHeaders = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
function b64urlJson(part) {
  return JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
}
function appleClientSecret() {
  const c = OAUTH.apple;
  const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const header = enc({ alg: 'ES256', kid: c.keyId, typ: 'JWT' });
  const issued = Math.floor(Date.now() / 1000);
  const payload = enc({ iss: c.teamId, iat: issued, exp: issued + 3600, aud: 'https://appleid.apple.com', sub: c.clientId });
  const unsigned = `${header}.${payload}`;
  const signer = crypto.createSign('SHA256');
  signer.update(unsigned); signer.end();
  const signature = signer.sign({ key: c.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `${unsigned}.${signature}`;
}
async function verifyAppleIdToken(idToken) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) throw new Error('Apple token sahi nahi hai');
  const header = b64urlJson(parts[0]);
  const payload = b64urlJson(parts[1]);
  const keys = await fetchJson('https://appleid.apple.com/auth/keys');
  const jwk = (keys.keys || []).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('Apple key nahi mili');
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${parts[0]}.${parts[1]}`); verifier.end();
  const ok = verifier.verify(crypto.createPublicKey({ key: jwk, format: 'jwk' }),
    Buffer.from(parts[2].replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
  if (!ok || payload.iss !== 'https://appleid.apple.com' || payload.aud !== OAUTH.apple.clientId
      || !payload.sub || Number(payload.exp) * 1000 < Date.now()) {
    throw new Error('Apple login verify nahi hua');
  }
  return payload;
}
async function oauthProfile(req, provider, code, appleUserJson) {
  const c = OAUTH[provider];
  const redirect = oauthRedirectUri(req, provider);
  if (provider === 'google') {
    const token = await fetchJson('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: formHeaders,
      body: formBody({ code, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: redirect, grant_type: 'authorization_code' }),
    });
    const me = await fetchJson('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${token.access_token}` },
    });
    return { id: String(me.sub), email: me.email || '', emailVerified: me.email_verified === true || me.email_verified === 'true', name: me.name || '' };
  }
  if (provider === 'facebook') {
    const token = await fetchJson('https://graph.facebook.com/v21.0/oauth/access_token?' + new URLSearchParams({
      client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: redirect, code,
    }));
    const me = await fetchJson('https://graph.facebook.com/me?' + new URLSearchParams({
      fields: 'id,name,email', access_token: token.access_token,
    }));
    // Facebook email account se juda hota hai; phir bhi linking sirf tab jab
    // email maujood ho (neeche existing-account link isi par hota hai).
    return { id: String(me.id), email: me.email || '', emailVerified: !!me.email, name: me.name || '' };
  }
  if (provider === 'instagram') {
    const token = await fetchJson('https://api.instagram.com/oauth/access_token', {
      method: 'POST', headers: formHeaders,
      body: formBody({ client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'authorization_code', redirect_uri: redirect, code }),
    });
    const me = await fetchJson('https://graph.instagram.com/me?' + new URLSearchParams({
      fields: 'id,username,name', access_token: token.access_token,
    }));
    return { id: String(me.id || token.user_id), email: '', emailVerified: false, name: me.name || me.username || '' };
  }
  if (provider === 'apple') {
    const token = await fetchJson('https://appleid.apple.com/auth/token', {
      method: 'POST', headers: formHeaders,
      body: formBody({ client_id: c.clientId, client_secret: appleClientSecret(), code, grant_type: 'authorization_code', redirect_uri: redirect }),
    });
    const claims = await verifyAppleIdToken(token.id_token);
    let name = '';
    try {
      const parsed = appleUserJson ? JSON.parse(appleUserJson) : null;
      if (parsed && parsed.name) name = [parsed.name.firstName, parsed.name.lastName].filter(Boolean).join(' ');
    } catch { /* Apple naam sirf pehli baar bhejta hai */ }
    return {
      id: String(claims.sub), email: claims.email || '',
      emailVerified: claims.email_verified === true || claims.email_verified === 'true', name,
    };
  }
  throw new Error('Provider nahi mila');
}
function loginWithOAuth(provider, profile) {
  const linked = db.prepare('SELECT user_id FROM oauth_accounts WHERE provider=? AND provider_user_id=?')
    .get(provider, profile.id);
  let userId = linked ? linked.user_id : null;
  if (!userId && profile.email && profile.emailVerified) {
    const byEmail = db.prepare('SELECT id FROM users WHERE identifier=?').get(profile.email.toLowerCase());
    if (byEmail) userId = byEmail.id;
  }
  if (!userId) {
    userId = uid();
    const identifier = `oauth+${provider}+${profile.id}@dilse.local`.toLowerCase();
    // Password login is account par band hai: random hash, kisi ko pata nahi.
    db.prepare('INSERT INTO users (id,identifier,password_hash,created_at,profile_code) VALUES (?,?,?,?,?)')
      .run(userId, identifier, hashPassword(crypto.randomBytes(32).toString('hex')), now(), makeProfileCode());
  }
  const user = db.prepare('SELECT admin_blocked FROM users WHERE id=?').get(userId);
  if (user && user.admin_blocked) throw Object.assign(new Error('Tumhara account band kar diya gaya hai'), { status: 403 });
  db.prepare(`INSERT INTO oauth_accounts (provider,provider_user_id,user_id,email,display_name,created_at)
    VALUES (?,?,?,?,?,?) ON CONFLICT(provider,provider_user_id) DO UPDATE SET
    email=excluded.email, display_name=excluded.display_name`)
    .run(provider, profile.id, userId, cleanStr(profile.email, 120), cleanStr(profile.name, 80), now());
  return { userId, token: createSession(userId), profile: publicProfile(getProfile(userId)), name: profile.name || '' };
}
function redirectHome(res, hash, cookie) {
  const headers = { Location: `/#${hash}`, 'Cache-Control': 'no-store' };
  if (cookie) headers['Set-Cookie'] = cookie;
  res.writeHead(302, headers);
  res.end();
}

/* ---------------- HTTP plumbing ---------------- */
function send(res, status, body, extraHeaders) {
  const data = JSON.stringify(body);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Access-Control-Allow-Origin': CORS_ORIGIN,
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Cache-Control': 'no-store',
  }, extraHeaders || {}));
  res.end(data);
}
const fail = (res, status, error) => send(res, status, { ok: false, error });
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 512 * 1024) { reject(Object.assign(new Error('Body bahut bada hai'), { status: 413 })); req.destroy(); return; }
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


  /* ---- OAuth login routes ---- */
  if (route === 'GET /api/auth/providers') {
    return send(res, 200, { ok: true, providers: {
      mobile: true, email: true,
      google: oauthConfigured('google'), facebook: oauthConfigured('facebook'),
      instagram: oauthConfigured('instagram'), apple: oauthConfigured('apple'),
    }});
  }
  const oauthStart = url.pathname.match(/^\/auth\/(google|facebook|instagram|apple)\/start$/);
  if (oauthStart && req.method === 'GET') {
    const provider = oauthStart[1];
    if (!oauthConfigured(provider)) {
      return redirectHome(res, 'oauth_error=' + encodeURIComponent(
        `${OAUTH[provider].label} login abhi setup ho raha hai, mobile se login karo.`));
    }
    const state = createOAuthState(provider);
    res.writeHead(302, { Location: oauthAuthorizeUrl(req, provider, state), 'Cache-Control': 'no-store' });
    return res.end();
  }
  const oauthCallback = url.pathname.match(/^\/auth\/(google|facebook|instagram|apple)\/callback$/);
  if (oauthCallback && (req.method === 'GET' || req.method === 'POST')) {
    const provider = oauthCallback[1];
    try {
      let code = url.searchParams.get('code') || '';
      let state = url.searchParams.get('state') || '';
      let appleUser = '';
      if (req.method === 'POST') { // Apple form_post
        const raw = await new Promise((resolve, reject) => {
          let size = 0; const chunks = [];
          req.on('data', (ch) => { size += ch.length; if (size > 64 * 1024) { reject(new Error('Body bahut bada hai')); req.destroy(); } else chunks.push(ch); });
          req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
          req.on('error', reject);
        });
        const form = new URLSearchParams(raw);
        code = form.get('code') || code;
        state = form.get('state') || state;
        appleUser = form.get('user') || '';
        if (form.get('error')) throw new Error('Login cancel ho gaya');
      }
      if (url.searchParams.get('error')) throw new Error('Login cancel ho gaya');
      if (!oauthConfigured(provider)) throw new Error(`${OAUTH[provider].label} login abhi setup ho raha hai, mobile se login karo.`);
      if (!code || !consumeOAuthState(provider, state)) throw new Error('Login phir se try karo');
      const profile = await oauthProfile(req, provider, code, appleUser);
      if (!profile.id) throw new Error('Login verify nahi hua');
      const result = loginWithOAuth(provider, profile);
      const hash = new URLSearchParams({
        oauth_token: result.token, oauth_provider: provider,
        profile_complete: result.profile ? '1' : '0',
        oauth_name: result.name || '',
      }).toString();
      return redirectHome(res, hash, sessionCookie(req, result.token));
    } catch (err) {
      console.error('OAuth callback fail:', provider, err.message);
      return redirectHome(res, 'oauth_error=' + encodeURIComponent(
        err.status === 403 ? err.message : 'Login nahi hua. Mobile number se login karo, ya phir try karo.'));
    }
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
    const dobAge = body.dob ? ageFromDob(cleanStr(body.dob, 10)) : null;
    const age = dobAge === null ? Number(body.age) : dobAge;
    if (!identifier) return fail(res, 400, 'Sahi email ya mobile number likho');
    if (password.length < 6) return fail(res, 400, 'Password kam se kam 6 akshar ka rakho');
    if (!Number.isInteger(age) || age < 18) return fail(res, 400, 'DilSe sirf 18 saal se upar ke logo ke liye hai');
    if (age > 99) return fail(res, 400, 'Umar sahi se likho');
    if (db.prepare('SELECT 1 FROM users WHERE identifier=?').get(identifier)) {
      return fail(res, 409, 'Ye email/number pehle se registered hai — login karo');
    }
    const id = uid();
    const profileCode = makeProfileCode();
    db.prepare('INSERT INTO users (id,identifier,password_hash,created_at,profile_code) VALUES (?,?,?,?,?)')
      .run(id, identifier, hashPassword(password), now(), profileCode);
    const token = createSession(id);
    return send(res, 201, { ok: true, token, user: { id, identifier, profileCode } }, { 'Set-Cookie': sessionCookie(req, token) });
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
    const token = createSession(user.id);
    return send(res, 200, {
      ok: true, token,
      user: { id: user.id, identifier: user.identifier, profileCode: ensureProfileCode(user.id) },
      profile: publicProfile(getProfile(user.id)),
      partnerPreferences: getPartnerPrefs(user.id),
    }, { 'Set-Cookie': sessionCookie(req, token) });
  }

  /* everything below needs a session */
  const me = authUser(req);
  if (!me) return fail(res, 401, 'Pehle login karo');
  const meRow = db.prepare('SELECT admin_blocked FROM users WHERE id=?').get(me);
  if (meRow && meRow.admin_blocked) return fail(res, 403, 'Tumhara account band kar diya gaya hai');

  if (route === 'POST /api/auth/logout') {
    db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha256(requestToken(req)));
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '') });
  }

  if (route === 'GET /api/me') {
    const user = db.prepare('SELECT id,identifier,created_at,profile_code FROM users WHERE id=?').get(me);
    if (user) { user.profileCode = ensureProfileCode(me); delete user.profile_code; }
    const prof = getProfile(me);
    const profile = publicProfile(prof);
    if (profile && prof) profile.dob = prof.dob || '';
    return send(res, 200, { ok: true, user, profile, partnerPreferences: getPartnerPrefs(me) });
  }

  if (route === 'DELETE /api/me') {
    // Account + profile + swipes + matches + messages + blocks all cascade.
    db.prepare('DELETE FROM users WHERE id=?').run(me);
    return send(res, 200, { ok: true, deleted: true }, { 'Set-Cookie': sessionCookie(req, '') });
  }

  /* ---- profile ---- */
  if (route === 'PUT /api/profile') {
    const name = cleanStr(body.name, 40);
    const dob = cleanStr(body.dob, 10);
    const dobAge = dob ? ageFromDob(dob) : null;
    if (dob && dobAge === null) return fail(res, 400, 'Janam tareekh sahi se likho');
    const age = dobAge === null ? Number(body.age) : dobAge;
    const gender = cleanStr(body.gender, 20);
    if (!name) return fail(res, 400, 'Naam likho');
    if (!Number.isInteger(age) || age < 18 || age > 99) return fail(res, 400, 'Umar 18 se 99 ke beech honi chahiye');
    if (!GENDERS.includes(gender)) return fail(res, 400, 'Gender chuno: Ladka, Ladki ya Other');
    const interests = cleanInterests(body.interests);
    const photo = cleanPhoto(body.photo);
    if (photo === null) return fail(res, 413, 'Photo sahi nahi hai ya bahut badi hai. Chhoti photo chuno.');
    db.prepare(`
      INSERT INTO profiles (user_id,name,age,gender,city,area,bio,interests,looking,work,visible,updated_at,dob,avatar,photo)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET
        name=excluded.name, age=excluded.age, gender=excluded.gender, city=excluded.city,
        area=excluded.area, bio=excluded.bio, interests=excluded.interests,
        looking=excluded.looking, work=excluded.work, visible=excluded.visible,
        updated_at=excluded.updated_at,
        dob=CASE WHEN excluded.dob='' THEN profiles.dob ELSE excluded.dob END,
        avatar=CASE WHEN excluded.avatar='' THEN profiles.avatar ELSE excluded.avatar END,
        photo=CASE WHEN ? = 0 THEN profiles.photo ELSE excluded.photo END
    `).run(
      me, name, age, gender,
      cleanStr(body.city, 40), cleanStr(body.area, 60), cleanStr(body.bio, 300),
      JSON.stringify(interests), cleanStr(body.looking, 60), cleanStr(body.work, 60),
      body.visible === false ? 0 : 1, now(), dob, cleanStr(body.avatar, 60), photo || '', photo === undefined ? 0 : 1
    );
    const saved = getProfile(me);
    const out = publicProfile(saved); if (out) out.dob = saved.dob || '';
    return send(res, 200, { ok: true, profile: out });
  }

  if (route === 'GET /api/profile') {
    const prof = getProfile(me); const out = publicProfile(prof);
    if (out && prof) out.dob = prof.dob || '';
    return send(res, 200, { ok: true, profile: out, partnerPreferences: getPartnerPrefs(me) });
  }

  /* ---- partner preferences / profile ID / spotlight / biodata / kundli ---- */
  if (route === 'GET /api/partner-preferences') {
    return send(res, 200, { ok: true, partnerPreferences: getPartnerPrefs(me) });
  }
  if (route === 'PUT /api/partner-preferences') {
    let minAge = Math.max(18, Math.min(99, Number(body.minAge) || 18));
    let maxAge = Math.max(18, Math.min(99, Number(body.maxAge) || 99));
    if (maxAge < minAge) [minAge, maxAge] = [maxAge, minAge];
    const genderPref = cleanStr(body.gender, 20);
    if (genderPref && genderPref !== 'Sab' && !GENDERS.includes(genderPref)) return fail(res, 400, 'Partner gender sahi chuno');
    db.prepare(`INSERT INTO partner_preferences (user_id,min_age,max_age,city,gender,looking,updated_at)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET min_age=excluded.min_age,
      max_age=excluded.max_age, city=excluded.city, gender=excluded.gender,
      looking=excluded.looking, updated_at=excluded.updated_at`)
      .run(me, minAge, maxAge, cleanStr(body.city, 40), genderPref, cleanStr(body.looking, 60), now());
    return send(res, 200, { ok: true, partnerPreferences: getPartnerPrefs(me) });
  }
  const byIdMatch = url.pathname.match(/^\/api\/profile-by-id\/([A-Za-z0-9]+)$/);
  if (byIdMatch && req.method === 'GET') {
    const code = byIdMatch[1].toUpperCase();
    const target = db.prepare('SELECT id FROM users WHERE UPPER(profile_code)=?').get(code);
    if (!target) return fail(res, 404, 'Is ID ki profile nahi mili');
    if (target.id !== me && isBlockedEither(me, target.id)) return fail(res, 404, 'Is ID ki profile nahi mili');
    const prof = getProfile(target.id);
    if (!prof || (!prof.visible && target.id !== me)) return fail(res, 404, 'Is ID ki profile nahi mili');
    return send(res, 200, { ok: true, profile: publicProfile(prof) });
  }
  if (route === 'POST /api/spotlight') {
    if (!getProfile(me)) return fail(res, 409, 'Pehle apni profile banao');
    const until = new Date(Date.now() + 24 * 3600e3).toISOString();
    db.prepare('UPDATE profiles SET spotlight_until=?, updated_at=? WHERE user_id=?').run(until, now(), me);
    return send(res, 200, { ok: true, spotlight: true, spotlightUntil: until, message: 'Spotlight chalu! 24 ghante tumhari profile upar dikhegi. Bilkul free.' });
  }
  if (route === 'GET /api/biodata') {
    const prof = getProfile(me);
    if (!prof) return fail(res, 409, 'Pehle apni profile banao');
    const prefs = getPartnerPrefs(me);
    const lines = [
      'DilSe Biodata', 'Naam: ' + prof.name, 'Profile ID: ' + ensureProfileCode(me),
      'Umar: ' + prof.age + ' saal', 'Gender: ' + prof.gender,
      'Sheher: ' + [prof.area, prof.city].filter(Boolean).join(', '),
      prof.work ? 'Kaam: ' + prof.work : '',
      'Dhoondh rahe hain: ' + (prof.looking || 'Serious relationship'),
      'Shauk: ' + JSON.parse(prof.interests || '[]').join(', '),
      prof.bio ? 'Mere baare mein: ' + prof.bio : '',
      prefs ? 'Partner pasand: ' + prefs.minAge + '-' + prefs.maxAge + ' saal'
        + (prefs.city ? ', ' + prefs.city : '') + (prefs.looking ? ', ' + prefs.looking : '') : '',
      'DilSe par sab free hai — Profile ID se mujhe dhoondho!',
    ].filter(Boolean);
    return send(res, 200, { ok: true, biodata: lines.join('\n'), profile: publicProfile(prof), partnerPreferences: prefs });
  }
  const kundliMatch = url.pathname.match(/^\/api\/kundli\/([^/]+)$/);
  if (kundliMatch && req.method === 'GET') {
    const targetId = decodeURIComponent(kundliMatch[1]);
    const mine = getProfile(me); const theirs = getProfile(targetId);
    if (!mine) return fail(res, 409, 'Pehle apni profile banao');
    if (!theirs) return fail(res, 404, 'Ye profile nahi mili');
    // Basic/fun score sirf naam + janam tareekh/umar se — asli jyotish ka daava nahi.
    const seed = (mine.name + '|' + (mine.dob || mine.age) + '|' + theirs.name + '|' + (theirs.dob || theirs.age));
    let h = 0; for (const ch of seed) h = ((h * 31) + ch.charCodeAt(0)) >>> 0;
    const common = JSON.parse(mine.interests || '[]').filter((i) => JSON.parse(theirs.interests || '[]').includes(i));
    const guna = Math.min(36, 18 + (h % 13) + common.length * 2);
    return send(res, 200, { ok: true, kundli: {
      score: guna, outOf: 36, commonInterests: common,
      note: 'Ye sirf ek basic/fun score hai (naam aur janam jaankari se), asli kundli milan nahi hai.',
      profile: publicProfile(theirs),
    }});
  }

  /* ---- discovery ---- */
  if (route === 'GET /api/discover') {
    if (!getProfile(me)) return fail(res, 409, 'Pehle apni profile banao');
    const q = url.searchParams;
    const prefs = getPartnerPrefs(me);
    const has = (k) => q.has(k);
    const city = cleanStr(has('city') ? (q.get('city') || '') : ((prefs && prefs.city) || ''), 40);
    const gender = wantedGender(me, prefs, cleanStr(q.get('gender') || '', 20), has('gender'));
    const looking = cleanStr(has('looking') ? (q.get('looking') || '') : ((prefs && prefs.looking) || ''), 60);
    const minAge = Math.max(18, Number(has('minAge') ? q.get('minAge') : (prefs && prefs.minAge)) || 18);
    const maxAge = Math.min(99, Number(has('maxAge') ? q.get('maxAge') : (prefs && prefs.maxAge)) || 99);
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
      ORDER BY (p.user_id LIKE 'demo-%') ASC, (p.spotlight_until > ?) DESC,
               (p.user_id IN ('demo-priya','demo-sneha','demo-kavita','demo-anjali','demo-neha','demo-ritu','demo-isha','demo-rahul','demo-aman','demo-arjun','demo-kunal','demo-vikram','demo-rohit','demo-deepak')) DESC, p.updated_at DESC
      LIMIT ?
    `).all(me, minAge, maxAge, city, city, gender, gender, looking, looking, me, me, me, now(), limit);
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

    // Demo profiles that "like you" match back instantly (labelled demo) —
    // lekin sirf tab jab gender user ki pasand/default se milta ho
    // (ladka->ladki, ladki->ladka; khud chuna ho to wahi chalega).
    const demoBlocked = action !== 'pass' && isDemoId(targetId) && !demoMatchAllowed(me, DEMO_BY_ID.get(targetId));
    if (action !== 'pass' && isDemoId(targetId) && DEMO_BY_ID.get(targetId).likesYou && !demoBlocked) {
      db.prepare(`INSERT INTO swipes (swiper_id,target_id,action,created_at) VALUES (?,?,?,?)
        ON CONFLICT(swiper_id,target_id) DO UPDATE SET action=excluded.action, created_at=excluded.created_at`)
        .run(targetId, me, 'like', now());
    }
    let match = null;
    if (action !== 'pass' && !demoBlocked) {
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
              .run(uid(), id, targetId, demoWelcome(DEMO_BY_ID.get(targetId), getProfile(me)), now());
          }
        }
      }
    }
    return send(res, 200, {
      ok: true, action, matched: !!match, demoMatchBlocked: !!demoBlocked,
      ...(demoBlocked ? { message: 'Ye demo profile tumhari pasand se match nahi karti — tumhe tumhari pasand wali profiles hi dikhengi.' } : {}),
      match: match ? { id: match.id, profile: publicProfile(getProfile(targetId)), createdAt: match.created_at } : null,
    });
  }

  if (route === 'GET /api/liked-you') {
    const likedPool = DEMO_PROFILES.filter((d) => d.likesYou && demoMatchAllowed(me, d))
      .sort((a, b) => (b.featured || 0) - (a.featured || 0));
    const featuredPool = likedPool.filter((d) => d.featured);
    const rows = (featuredPool.length >= 7 ? featuredPool : likedPool)
      .slice(0, 7)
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
      const history = db.prepare(
        'SELECT sender_id,text FROM messages WHERE match_id=? ORDER BY created_at ASC, rowid ASC'
      ).all(match.id);
      const replyText = demoReplyText(DEMO_BY_ID.get(otherId), text, history, getProfile(me));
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
