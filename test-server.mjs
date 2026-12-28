// Self-check for the server's security paths: accounts, sessions, share-link permissions, edit conflicts.
// Starts a real server on a throwaway database. Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(tmpdir() + '/room-sketch-');
const srv = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: 0, DATA_DIR: dir }, stdio: ['ignore', 'pipe', 'inherit'] });
const base = await new Promise((ok, no) => { srv.stdout.on('data', d => { const m = /http:\S+/.exec(d); if (m) ok(m[0]); }); srv.on('exit', () => no(new Error('server did not start'))); });

// tiny client: keeps one cookie jar per "browser"
const browser = () => {
  let jar = '';
  return async (method, path, body, headers = {}) => {
    const r = await fetch(base + path, { method, headers: { ...(body && { 'Content-Type': 'application/json' }), ...(jar && { Cookie: jar }), ...headers }, body: body && JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) jar = set.split(';')[0];
    return { status: r.status, cookie: set, headers: r.headers, body: r.status === 304 ? null : await r.json().catch(() => null) };
  };
};
const anna = browser(), bob = browser(), anon = browser();
const plan = name => ({ name, rooms: [] });

try {
  // the page, with a CSP that pins the inline script
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /script-src 'sha256-[\w+/=]+';/);
  assert.equal((await fetch(base + '/', { headers: { 'If-None-Match': page.headers.get('etag') } })).status, 304);
  assert.equal((await fetch(base + '/server.mjs')).status, 404);
  assert.equal((await fetch(base + '/../data/room-sketch.db')).status, 404);

  // accounts
  assert.equal((await anon('GET', '/api/me')).body.name, null);
  assert.equal((await anna('POST', '/api/signup', { name: 'anna', password: 'short' })).status, 400);
  assert.equal((await anna('POST', '/api/signup', { name: '<b>', password: 'long enough' })).status, 400);
  const up = await anna('POST', '/api/signup', { name: 'anna', password: 'correct horse' });
  assert.equal(up.status, 200);
  assert.match(up.cookie, /^sid=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+$/); // no Secure: this test is plain http
  assert.equal((await anna('GET', '/api/me')).body.name, 'anna');
  assert.equal((await bob('POST', '/api/signup', { name: 'ANNA', password: 'another one' })).status, 409, 'names are case-insensitive');
  assert.equal((await bob('POST', '/api/login', { name: 'anna', password: 'wrong horse' })).status, 401);
  assert.equal((await bob('POST', '/api/login', { name: 'nobody', password: 'wrong horse' })).status, 401);
  assert.equal((await bob('POST', '/api/signup', { name: 'bob', password: 'battery staple' })).status, 200);
  const secure = await browser()('POST', '/api/login', { name: 'anna', password: 'correct horse' }, { 'X-Forwarded-Proto': 'https' });
  assert.match(secure.cookie, /; Secure$/, 'cookie is Secure behind the https proxy');
  assert.ok(secure.headers.get('strict-transport-security'));

  // CSRF: another site's Origin is refused, and so are non-JSON bodies
  assert.equal((await anna('POST', '/api/projects', { data: plan('x') }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await anna('POST', '/api/projects', { data: plan('x') }, { Origin: base })).status, 200);
  assert.equal((await fetch(base + '/api/login', { method: 'POST', body: 'name=anna&password=x', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status, 415);

  // projects are private to their owner
  assert.equal((await anon('POST', '/api/projects', { data: plan('x') })).status, 401);
  assert.equal((await anna('POST', '/api/projects', { data: 'nope' })).status, 400);
  const made = (await anna('POST', '/api/projects', { data: plan('Attic') })).body, url = '/api/projects/' + made.id;
  assert.deepEqual((await anna('GET', '/api/projects')).body.map(p => p.name), ['Attic', 'x']);
  assert.deepEqual((await bob('GET', '/api/projects')).body, []);
  assert.equal((await bob('GET', url)).status, 404);
  assert.equal((await anon('GET', url)).status, 404);
  assert.equal((await bob('PUT', url, { rev: 1, data: plan('stolen') })).status, 404);
  assert.equal((await bob('DELETE', url)).status, 404);

  // share links: the view key reads, the edit key reads and writes, neither owns
  const view = { 'X-Share-Key': made.keys.view }, edit = { 'X-Share-Key': made.keys.edit };
  const seen = (await anon('GET', url, null, view)).body;
  assert.deepEqual([seen.role, seen.data.name, seen.keys], ['view', 'Attic', undefined], 'keys are only shown to the owner');
  assert.equal((await anon('PUT', url, { rev: 1, data: plan('defaced') }, view)).status, 403);
  assert.equal((await anon('GET', url, null, { 'X-Share-Key': made.keys.view.slice(0, -1) + '_' })).status, 404);
  assert.equal((await anon('PUT', url, { rev: 1, data: plan('Attic v2') }, edit)).body.rev, 2);
  assert.equal((await anon('DELETE', url, null, edit)).status, 403);
  assert.equal((await anon('POST', url + '/keys', null, edit)).status, 403);
  assert.equal((await bob('GET', url, null, edit)).body.role, 'edit', 'a signed-in non-owner with the link is an editor');

  // conflicts: a save based on an old revision is refused and told the current one
  const stale = await anna('PUT', url, { rev: 1, data: plan('Attic mine') });
  assert.deepEqual([stale.status, stale.body.rev], [409, 2]);
  assert.equal((await anna('PUT', url, { rev: 2, data: plan('Attic mine') })).body.rev, 3);
  assert.deepEqual((await anna('GET', url + '?rev=3')).body, { rev: 3 }, 'no data when the caller is up to date');
  assert.equal((await anna('GET', url + '?rev=2')).body.data.name, 'Attic mine');

  // new links revoke the old ones
  const keys = (await anna('POST', url + '/keys')).body;
  assert.equal((await anon('GET', url, null, edit)).status, 404);
  assert.equal((await anon('GET', url, null, { 'X-Share-Key': keys.edit })).body.role, 'edit');

  // oversized upload, sign-out, delete
  assert.equal((await anna('PUT', url, { rev: 3, data: { ...plan('big'), pad: 'x'.repeat(9 << 20) } })).status, 413);
  assert.equal((await anna('DELETE', url)).status, 200);
  assert.equal((await anon('GET', url, null, { 'X-Share-Key': keys.edit })).status, 404);
  assert.equal((await anna('POST', '/api/logout')).status, 200);
  assert.equal((await anna('GET', '/api/projects')).status, 401);

  // brute force is cut off (20 tries per 15 min)
  let last;
  for (let i = 0; i < 21; i++) last = await anon('POST', '/api/login', { name: 'bob', password: 'guess ' + i });
  assert.equal(last.status, 429);
  console.log('server ok');
} finally {
  srv.kill();
  rmSync(dir, { recursive: true, force: true });
}
