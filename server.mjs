// Room Sketch server: serves dist/index.html plus a small JSON API for accounts, saved projects and share links.
// No dependencies (node:http, node:sqlite, node:crypto); needs Node 24+. Run: node server.mjs
// Meant to sit behind a TLS-terminating reverse proxy (Caddy) and not be reachable directly:
// it trusts X-Forwarded-For (rate limits) and X-Forwarded-Proto (Secure cookies) from that proxy.
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';

const PORT = process.env.PORT || 3000, DIR = process.env.DATA_DIR || 'data';
const MAX_BODY = 8 << 20, MAX_PROJECTS = 100, SESSION_S = 90 * 86400;
const scrypt = promisify(scryptCb), SCRYPT = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 << 20 };
const rid = bytes => randomBytes(bytes).toString('base64url');
const sha = s => createHash('sha256').update(s).digest('base64url');
const E = (status, error, extra) => Object.assign(new Error(error), { status, extra });

mkdirSync(DIR, { recursive: true });
const db = new DatabaseSync(`${DIR}/room-sketch.db`);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA max_page_count = 524288; -- 2 GB cap: a flood of sign-ups cannot fill the disk
  CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, pw TEXT NOT NULL, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL,
    data TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1, updated INTEGER NOT NULL, view_key TEXT NOT NULL, edit_key TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS projects_owner ON projects(owner);
`);
const q = Object.fromEntries(Object.entries({
  user: 'SELECT id, name, pw FROM users WHERE name = ?',
  addUser: 'INSERT INTO users(name, pw, created) VALUES(?, ?, ?)',
  session: 'SELECT u.id, u.name FROM sessions s JOIN users u ON u.id = s.user WHERE s.hash = ? AND s.expires > ?',
  addSession: 'INSERT INTO sessions(hash, user, expires) VALUES(?, ?, ?)',
  renew: 'UPDATE sessions SET expires = ? WHERE hash = ?',
  dropSession: 'DELETE FROM sessions WHERE hash = ?',
  expire: 'DELETE FROM sessions WHERE expires < ?',
  list: 'SELECT id, name, updated FROM projects WHERE owner = ? ORDER BY updated DESC',
  count: 'SELECT count(*) n FROM projects WHERE owner = ?',
  meta: 'SELECT owner, rev, view_key, edit_key FROM projects WHERE id = ?',
  data: 'SELECT data FROM projects WHERE id = ?',
  add: 'INSERT INTO projects(id, owner, name, data, updated, view_key, edit_key) VALUES(?, ?, ?, ?, ?, ?, ?)',
  save: 'UPDATE projects SET name = ?, data = ?, updated = ?, rev = rev + 1 WHERE id = ? AND rev = ?',
  rekey: 'UPDATE projects SET view_key = ?, edit_key = ? WHERE id = ?',
  del: 'DELETE FROM projects WHERE id = ?',
}).map(([k, sql]) => [k, db.prepare(sql)]));

// ── passwords ──
async function hashPw(pw, salt = rid(16)) { return salt + '.' + (await scrypt(pw.normalize('NFKC'), salt, 32, SCRYPT)).toString('base64url'); }
const same = (a, b) => { const A = Buffer.from(String(a)), B = Buffer.from(b); return A.length === B.length && timingSafeEqual(A, B); };
const checkPw = async (pw, stored) => same(await hashPw(pw, stored.split('.')[0]), stored);
const goodPw = pw => typeof pw === 'string' && pw.length >= 8 && pw.length <= 200;

if (process.argv[2] === 'passwd') { // node server.mjs passwd <username> <new password>: the only password reset there is
  const [name, pw] = process.argv.slice(3);
  if (!goodPw(pw)) { console.error('usage: node server.mjs passwd <username> <new password, 8+ characters>'); process.exit(2); }
  const u = q.user.get(name ?? '');
  if (u) { db.prepare('UPDATE users SET pw = ? WHERE id = ?').run(await hashPw(pw), u.id); db.prepare('DELETE FROM sessions WHERE user = ?').run(u.id); }
  console.log(u ? `password changed for ${u.name}, signed out everywhere` : 'no such user');
  process.exit(u ? 0 : 1);
}
const DUMMY = await hashPw(rid(16)); // checked when the username does not exist, so both cases take equally long

// ── rate limiting ──
// ponytail: in-memory fixed windows, forgotten on restart and per process; move to SQLite if this ever runs as several instances
const hits = new Map();
function limited(key, max, ms) {
  const now = Date.now(), h = hits.get(key);
  if (!h || now > h.until) { hits.set(key, { n: 1, until: now + ms }); return false; }
  return ++h.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (now > h.until) hits.delete(k); q.expire.run(now); }, 60e3).unref();

// ── static page ──
const html = readFileSync(new URL('dist/index.html', import.meta.url), 'utf8'), etag = `"${sha(html).slice(0, 16)}"`;
// The page is one inline script: allow exactly that script (by hash) and nothing injected.
const CSP = `default-src 'none'; script-src 'sha256-${createHash('sha256').update(/<script>([\s\S]*?)<\/script>/.exec(html)[1]).digest('base64')}'; ` +
  `style-src 'unsafe-inline'; img-src data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

// ── http helpers ──
function send(res, status, body, headers) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}
async function readBody(req) {
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw E(415, 'Expected JSON.');
  const big = E(413, 'That project is too large to save here (8 MB). Use smaller or fewer images.');
  if (+req.headers['content-length'] > MAX_BODY) throw big; // node drains the unread upload, so the client still gets this answer
  const chunks = []; let n = 0;
  for await (const c of req) if ((n += c.length) <= MAX_BODY) chunks.push(c); else chunks.length = 0; // over the limit: keep reading, keep nothing
  if (n > MAX_BODY) throw big;
  try { return JSON.parse(Buffer.concat(chunks)); } catch { throw E(400, 'Bad JSON.'); }
}
const sidOf = req => /(?:^|;\s*)sid=([\w-]+)/.exec(req.headers.cookie || '')?.[1];
const cookie = (req, sid, age) => `sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`;
const session = req => { const sid = sidOf(req); return sid && q.session.get(sha(sid), Date.now()); };
function need(req) { const me = session(req); if (!me) throw E(401, 'Sign in first.'); return me; }
function signIn(req, res, id, name) { // the cookie holds the token, the database only its hash
  const sid = rid(32);
  q.addSession.run(sha(sid), id, Date.now() + SESSION_S * 1000);
  send(res, 200, { name }, { 'Set-Cookie': cookie(req, sid, SESSION_S) });
}
// Who may do what with a project: its owner (signed in), or anyone holding its edit or view key (share links).
function access(req, id) {
  const p = q.meta.get(id), key = req.headers['x-share-key'] || '';
  const role = !p ? null : session(req)?.id === p.owner ? 'owner' : same(key, p.edit_key) ? 'edit' : same(key, p.view_key) ? 'view' : null;
  if (!role) throw E(404, 'Project not found, or you do not have access to it.');
  return { p, role };
}
function projectOf(body) {
  if (!body?.data || !Array.isArray(body.data.rooms)) throw E(400, 'Not a project.');
  return [typeof body.data.name === 'string' && body.data.name.trim() ? body.data.name.slice(0, 80) : 'Untitled', JSON.stringify(body.data)];
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x'), https = req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('X-Frame-Options', 'DENY');
  if (https) res.setHeader('Strict-Transport-Security', 'max-age=31536000');

  if (!url.pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD' || url.pathname !== '/' && url.pathname !== '/index.html') return send(res, 404, { error: 'Not found' });
    const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ETag: etag, 'Content-Security-Policy': CSP };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
    res.writeHead(200, headers); return res.end(req.method === 'HEAD' ? undefined : html);
  }

  const ip = (req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress;
  if (limited('ip ' + ip, 300, 60e3)) throw E(429, 'Too many requests. Wait a minute and try again.');
  // CSRF: the session cookie is SameSite=Lax, bodies must be JSON, and a browser's Origin must be this site.
  const origin = req.headers.origin;
  if (req.method !== 'GET' && origin && origin.replace(/^https?:\/\//, '') !== req.headers.host) throw E(403, 'Cross-site request refused.');

  const [what, id, sub] = url.pathname.split('/').slice(2);
  switch (`${req.method} ${what}${id ? '/:id' : ''}${sub ? '/' + sub : ''}`) {
    case 'GET me': {
      const me = session(req);
      if (!me) return send(res, 200, { name: null });
      q.renew.run(Date.now() + SESSION_S * 1000, sha(sidOf(req))); // stay signed in while the site is in use
      return send(res, 200, { name: me.name }, { 'Set-Cookie': cookie(req, sidOf(req), SESSION_S) });
    }
    case 'POST signup': {
      const { name, password } = await readBody(req);
      if (typeof name !== 'string' || !/^[\w.@+-]{3,40}$/.test(name)) throw E(400, 'Username: 3–40 letters, digits or . _ - @ +');
      if (!goodPw(password)) throw E(400, 'Password: at least 8 characters.');
      if (limited('signup ' + ip, 5, 3600e3)) throw E(429, 'Too many new accounts from this network. Try again in an hour.');
      if (q.user.get(name)) throw E(409, 'That username is taken.');
      const pw = await hashPw(password);
      let row;
      try { row = q.addUser.run(name, pw, Date.now()); } catch { throw E(409, 'That username is taken.'); } // lost a race for the name
      return signIn(req, res, row.lastInsertRowid, name);
    }
    case 'POST login': {
      const { name, password } = await readBody(req);
      if (typeof name !== 'string' || typeof password !== 'string' || name.length > 40 || password.length > 200) throw E(400, 'Enter a username and password.');
      // Per IP and per username: the second stops a guesser who rotates addresses, at the price that they can lock that user out for 15 minutes.
      if (limited('login ' + ip, 20, 900e3) || limited('login ' + name.toLowerCase(), 20, 900e3)) throw E(429, 'Too many attempts. Try again in 15 minutes.');
      const u = q.user.get(name);
      if (!await checkPw(password, u?.pw || DUMMY) || !u) throw E(401, 'Wrong username or password.');
      return signIn(req, res, u.id, u.name);
    }
    case 'POST logout': {
      const sid = sidOf(req);
      if (sid) q.dropSession.run(sha(sid));
      return send(res, 200, {}, { 'Set-Cookie': cookie(req, '', 0) });
    }
    case 'GET projects': return send(res, 200, q.list.all(need(req).id));
    case 'POST projects': {
      const me = need(req), [name, data] = projectOf(await readBody(req));
      if (q.count.get(me.id).n >= MAX_PROJECTS) throw E(403, `An account holds at most ${MAX_PROJECTS} projects. Delete one first.`);
      const pid = rid(12), keys = { view: rid(16), edit: rid(16) };
      q.add.run(pid, me.id, name, data, Date.now(), keys.view, keys.edit);
      return send(res, 200, { id: pid, rev: 1, role: 'owner', keys });
    }
    case 'GET projects/:id': {
      const { p, role } = access(req, id);
      if (url.searchParams.get('rev') === String(p.rev)) return send(res, 200, { rev: p.rev }); // caller is up to date
      const head = { rev: p.rev, role, ...(role === 'owner' && { keys: { view: p.view_key, edit: p.edit_key } }) };
      return send(res, 200, `${JSON.stringify(head).slice(0, -1)},"data":${q.data.get(id).data}}`); // stored JSON spliced in, not re-parsed
    }
    case 'PUT projects/:id': {
      const { role } = access(req, id);
      if (role === 'view') throw E(403, 'This link is view-only.');
      const body = await readBody(req), [name, data] = projectOf(body);
      // Optimistic locking: a save based on an outdated revision is refused, so two editors cannot silently overwrite each other.
      if (!q.save.run(name, data, Date.now(), id, +body.rev).changes) throw E(409, 'This project was changed somewhere else.', { rev: q.meta.get(id)?.rev });
      return send(res, 200, { rev: +body.rev + 1 });
    }
    case 'DELETE projects/:id': {
      if (access(req, id).role !== 'owner') throw E(403, 'Only the owner can delete a project.');
      q.del.run(id);
      return send(res, 200, {});
    }
    case 'POST projects/:id/keys': { // new share links; the old ones stop working
      if (access(req, id).role !== 'owner') throw E(403, 'Only the owner can change the share links.');
      const keys = { view: rid(16), edit: rid(16) };
      q.rekey.run(keys.view, keys.edit, id);
      return send(res, 200, keys);
    }
    default: throw E(404, 'Not found');
  }
}

http.createServer((req, res) => handle(req, res).catch(e => {
  const full = e.errcode === 13; // SQLITE_FULL: the max_page_count cap above
  if (!e.status && !full) console.error(e);
  if (res.headersSent) return res.destroy();
  send(res, e.status || (full ? 507 : 500), { error: e.status ? e.message : full ? 'The server is out of storage.' : 'Server error.', ...e.extra });
})).listen(PORT, function () { console.log(`Room Sketch on http://localhost:${this.address().port}`); });
