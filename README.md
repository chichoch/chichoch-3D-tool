# Room Sketch

Browser tool for sketching rooms in 3D while renovating: free-form floor plans, slanted
ceilings, colours and wallpapers, doors/windows, furniture boxes. Metric (cm in, m / m² out).
Works on phones and desktops.

## Use

Open `dist/index.html` in a browser. No server or install needed; it is one self-contained file
and can be hosted anywhere static.

- **Plan**: tap to select, drag corner handles to reshape, `+` on a wall adds a corner.
- **3D**: Orbit (look in from outside) or Walk (stand inside). Tap a surface to select it.
- **File → Download shareable page (.html)**: one file with the viewer and your design inside.
  Send it to anyone; it opens offline in view mode, with an *Edit this plan* button.
- **File → Save project (.json)** / **Open project…**: your working file. Open also accepts a shared `.html`.
- Work is autosaved in the browser between visits.

With the server (below) there is also an optional account:

- **Sign in** (File menu on phones): username + password, *Create account* on the same form. No e-mail involved.
- **My projects**: projects kept in the account, autosaved, open on any device. A project in the account
  lives at its own address (`#p=…`), the local draft stays separate.
- **File → Share by link…**: one link to view, one to view and edit. No account needed to use them.
  *Make new links* revokes the old ones.
- Two people editing at once: whoever saves second is asked whether to load the other version or overwrite it.
  Changes made elsewhere are picked up when you return to the tab. There is no live co-editing.

## Develop

```
npm install
npm run build   # src/ -> dist/index.html
npm test        # geometry self-check + server self-check (accounts, share-link permissions, conflicts)
npm run serve   # http://localhost:8123, page + API (restart after a build)
```

`src/geometry.js` is the slanted-ceiling maths, `src/main.js` everything else in the page.
`server.mjs` is the whole backend: Node 24+, no dependencies, SQLite file in `data/`.

## Deploy

`dist/index.html` still works alone on any static host (no accounts then). With accounts, on the VPS:

```
git pull && docker compose up -d --build
```

and in the proxy's Caddyfile (then reload Caddy; the old `dist` bind mount is no longer needed):

```
room.chichoch.se {
	encode zstd gzip
	request_body {
		max_size 9MB
	}
	reverse_proxy room-sketch:3000
}
```

- Keep the container off the public network (no `ports:`): it trusts `X-Forwarded-For` / `X-Forwarded-Proto` from Caddy.
- Everything is in the `data` volume (`room-sketch.db`). Back that file up.
- Forgotten password: `docker compose exec room-sketch node server.mjs passwd <username> <new password>`.

Security, in short: scrypt password hashes; session cookie `HttpOnly; Secure; SameSite=Lax`, only its hash stored;
cross-site requests refused (Origin check, JSON-only bodies); login and sign-up rate-limited per IP and per username;
share keys are 128-bit random and travel in the URL fragment and a header, so they do not show up in access logs;
a CSP pins the page to its own inline script; 8 MB per project, 100 projects per account, 2 GB database cap.
