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
`);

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

  const body = ['POST', 'PUT', 'DELETE'].includes(req.method) ? await readBody(req) : {};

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
    return send(res, 200, {
      ok: true, token: createSession(user.id),
      user: { id: user.id, identifier: user.identifier },
      profile: publicProfile(getProfile(user.id)),
    });
  }

  /* everything below needs a session */
  const me = authUser(req);
  if (!me) return fail(res, 401, 'Pehle login karo');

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
      ORDER BY p.updated_at DESC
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
        }
      }
    }
    return send(res, 200, {
      ok: true, action, matched: !!match,
      match: match ? { id: match.id, profile: publicProfile(getProfile(targetId)), createdAt: match.created_at } : null,
    });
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
    return send(res, 201, { ok: true, message: { id, text, createdAt, fromMe: true, senderId: me } });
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
