import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { area, ceiling, wallProfile, profileAt } from './geometry.js';

// Captured before anything touches the DOM: this is the page's own source,
// re-emitted with a project embedded as the shareable standalone file.
const SRC = '<!DOCTYPE html>\n' + document.documentElement.outerHTML;
const MARK = '<script id="project-data" type="application/json">';
const KEY = 'room-sketch.v1', LAST = 'room-sketch.last';
const M = 0.01; // cm -> three.js metres
const ACCENT = '#c2562d';

const $ = s => document.querySelector(s);
const uid = () => Math.random().toString(36).slice(2, 8);
const clone = o => JSON.parse(JSON.stringify(o));
const esc = s => String(s).replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmt = cm => (cm / 100).toFixed(2) + ' m';
const r1 = v => Math.round(v * 10) / 10;
const forget = k => { try { localStorage.removeItem(k); } catch { /* storage unavailable: nothing to forget */ } };
const stored = k => { try { return localStorage.getItem(k); } catch { return null; } }; // storage can be unavailable
const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

const panel = $('#panel'), planEl = $('#plan'), svg = $('#svg'), viewEl = $('#view'), canvas = $('#gl');

// ───────────────────────── model ─────────────────────────
// Lengths in cm. A room is a ring of corners; corner i owns the wall from corner i to i+1
// (its finish, optional slanted ceiling and openings), so inserting/removing corners keeps walls intact.
let P, sel = null, viewing = false, showDims = true;
const images = {}; // uploaded texture id -> loaded <img>
function setViewing(v) { viewing = v; document.body.classList.toggle('viewing', v); dirty = true; }

const fin = (color, tex = '', color2 = '#ffffff', scale = 50) => ({ color, tex, color2, scale });
const corner = (x, y) => ({ x, y, fin: fin('#ece7dc'), slope: null, openings: [] });
const newRoom = (name, pts) => ({ id: uid(), name, height: 240, floor: fin('#c8a271', 'wood', '#9c7748', 60), ceiling: fin('#ffffff'), c: pts.map(p => corner(p[0], p[1])), furniture: [] });
const opening = (type, o = {}) => ({ id: uid(), type, pos: 50, sill: type === 'window' ? 90 : type === 'roof' ? 40 : 0, w: type === 'window' ? 120 : type === 'roof' ? 78 : 90, h: type === 'window' ? 120 : type === 'roof' ? 118 : 205, color: '#f5f2ea', ...o });
const FURN = { Bed: [160, 200, 50, '#8fa3b8'], Sofa: [200, 90, 80, '#a3907c'], Wardrobe: [100, 60, 200, '#d8cfc0'], Table: [120, 80, 75, '#b08d57'], Box: [60, 60, 60, '#b9b9b9'] };

function demo() {
  const bed = newRoom('Attic bedroom', [[0, 0], [420, 0], [420, 360], [0, 360]]);
  bed.c.forEach(c => c.fin = fin('#e4ebe1'));
  bed.c[3].fin = fin('#e4ebe1', 'stripes', '#b7c9b3', 30);
  bed.c[0].slope = { knee: 100, pitch: 40, fin: fin('#ffffff') };
  bed.c[0].openings.push(opening('roof', { pos: 170 }));
  bed.c[1].openings.push(opening('door', { pos: 220 }));
  bed.c[2].openings.push(opening('window', { pos: 150 }));
  bed.furniture.push({ id: uid(), name: 'Bed', x: 110, y: 250, w: 160, d: 200, h: 50, elev: 0, rot: 0, color: '#8fa3b8' });
  const hall = newRoom('Hall', [[420, 0], [620, 0], [620, 360], [420, 360]]);
  hall.floor = fin('#e9e4da', 'tiles', '#b5ada0', 60);
  hall.c[3].openings.push(opening('passage', { pos: 50 }));
  hall.c[1].openings.push(opening('window', { pos: 120 }));
  return { name: 'My house', rooms: [bed, hall] };
}

// Everything loaded from a file or storage passes through here (files come from other people).
function normalize(p) {
  if (!p || !Array.isArray(p.rooms)) throw new Error('not a project');
  const N = (v, d, lo = -1e5, hi = 1e5) => v !== null && v !== '' && Number.isFinite(+v) ? clamp(+v, lo, hi) : d;
  const S = (v, d) => typeof v === 'string' ? v.slice(0, 80) : d;
  const C = (v, d) => /^#[0-9a-f]{6}$/i.test(v) ? v : d;
  const A = v => Array.isArray(v) ? v : [];
  const textures = {};
  for (const [id, t] of Object.entries(p.textures || {}))
    if (/^\w+$/.test(id) && typeof t?.data === 'string' && t.data.startsWith('data:image/')) textures[id] = { name: S(t.name, 'Image'), data: t.data };
  const F = (f, d) => {
    const t = S(f?.tex, '');
    return { color: C(f?.color, d), tex: Object.hasOwn(PAT, t) || (t.startsWith('u:') && textures[t.slice(2)]) ? t : '', color2: C(f?.color2, '#ffffff'), scale: N(f?.scale, 50, 2, 2000) };
  };
  return {
    name: S(p.name, 'My house'), snap: N(p.snap, 5, 1, 100), textures,
    rooms: p.rooms.filter(r => Array.isArray(r?.c) && r.c.length >= 3).map(r => ({
      id: uid(), name: S(r.name, 'Room'), height: N(r.height, 240, 50, 1000), floor: F(r.floor, '#c8a271'), ceiling: F(r.ceiling, '#ffffff'),
      c: r.c.map(c => ({
        x: N(c?.x, 0), y: N(c?.y, 0), fin: F(c?.fin, '#ece7dc'),
        slope: c?.slope ? { knee: N(c.slope.knee, 100, 0, 1000), pitch: N(c.slope.pitch, 45, 1, 89), fin: F(c.slope.fin, '#ffffff') } : null,
        openings: A(c?.openings).map(o => ({ id: uid(), type: ['door', 'window', 'passage', 'roof'].includes(o?.type) ? o.type : 'window', pos: N(o?.pos, 50, 0), sill: N(o?.sill, 0, 0, 1000), w: N(o?.w, 90, 10, 2000), h: N(o?.h, 120, 10, 1000), color: C(o?.color, '#f5f2ea') })),
      })),
      furniture: A(r.furniture).map(f => ({ id: uid(), name: S(f?.name, 'Box'), x: N(f?.x, 0), y: N(f?.y, 0), w: N(f?.w, 100, 1, 2000), d: N(f?.d, 100, 1, 2000), h: N(f?.h, 50, 1, 1000), elev: N(f?.elev, 0, 0, 1000), rot: N(f?.rot, 0, -360, 360), color: C(f?.color, '#8fa3b8') })),
    })),
  };
}

async function load(p) {
  P = normalize(p);
  for (const k in images) delete images[k];
  await Promise.all(Object.entries(P.textures).map(async ([id, t]) => {
    try { images[id] = await loadImg(t.data); } catch { /* broken image: finish falls back to plain colour */ }
  }));
  sel = null; hist = []; hi = -1; pv.fit = camFit = false;
  commit(); renderPanel();
}

const R = id => P.rooms.find(r => r.id === id);
const ptsOf = room => room.c.map(p => [p.x, p.y]);
const wallLen = (room, i) => { const a = room.c[i], b = room.c[(i + 1) % room.c.length]; return Math.hypot(b.x - a.x, b.y - a.y); };

// Resolve the selection {kind, room, i?, id?} to live objects, or null if it no longer exists.
function cur() {
  const room = sel && R(sel.room);
  if (!room) return null;
  if (sel.kind === 'room') return { room };
  if (sel.kind === 'wall' || sel.kind === 'corner') return room.c[sel.i] ? { room, c: room.c[sel.i], i: sel.i } : null;
  if (sel.kind === 'furn') { const f = room.furniture.find(f => f.id === sel.id); return f ? { room, f } : null; }
  for (const [i, c] of room.c.entries()) { const o = c.openings.find(o => o.id === sel.id); if (o) return { room, c, i, o }; }
  return null;
}
const sameSel = s => !!sel && sel.kind === s.kind && sel.room === s.room && sel.i === s.i && sel.id === s.id;
function select(s) { sel = s; dirty = true; renderPanel(); }

// history: snapshots of rooms (small; uploaded images live outside it)
let hist = [], hi = -1, saveT;
function commit() {
  const s = JSON.stringify(P.rooms);
  if (s !== hist[hi]) { hist.length = hi + 1; hist.push(s); if (hist.length > 80) hist.shift(); hi = hist.length - 1; }
  changed();
}
function undo(d) {
  if (!hist[hi + d]) return;
  hi += d; P.rooms = JSON.parse(hist[hi]);
  if (!cur()) sel = null;
  changed(); renderPanel();
}
function changed() {
  dirty = true;
  $('#undo').disabled = hi <= 0; $('#redo').disabled = hi >= hist.length - 1;
  if (quiet) return;
  if (cloud) { // lives on the server: saved there, the local draft stays untouched
    if (cloud.role !== 'view') { unsaved = true; status('Saving…'); clearTimeout(saveT); saveT = setTimeout(save, 800); }
    return;
  }
  if (embedded) return; // a shared file never overwrites the viewer's own saved project
  clearTimeout(saveT);
  saveT = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(P)); } catch { /* quota: Save project still works */ } }, 400);
}
const done = () => { commit(); renderPanel(); };

// ───────────────────────── finishes & textures ─────────────────────────
// Built-in patterns draw on a 256px tile already filled with `color`; fill/stroke are preset to `color2`.
const PAT = {
  stripes(g) { g.fillRect(0, 0, 64, 256); g.fillRect(128, 0, 64, 256); },
  dots(g) { for (const [x, y] of [[64, 64], [192, 192]]) { g.beginPath(); g.arc(x, y, 22, 0, 7); g.fill(); } },
  diamonds(g) { for (const [x, y] of [[64, 64], [192, 64], [64, 192], [192, 192]]) { g.beginPath(); g.moveTo(x, y - 44); g.lineTo(x + 30, y); g.lineTo(x, y + 44); g.lineTo(x - 30, y); g.fill(); } },
  floral(g) {
    for (const [x, y] of [[64, 64], [192, 192]]) {
      for (let i = 0; i < 6; i++) { g.beginPath(); g.ellipse(x + Math.cos(i * Math.PI / 3) * 24, y + Math.sin(i * Math.PI / 3) * 24, 20, 9, i * Math.PI / 3, 0, 7); g.fill(); }
      g.globalAlpha = .5; g.beginPath(); g.arc(x, y, 9, 0, 7); g.fill(); g.globalAlpha = 1;
    }
    for (const [x, y] of [[192, 64], [64, 192]]) { g.beginPath(); g.arc(x, y, 7, 0, 7); g.fill(); }
  },
  checker(g) { g.fillRect(0, 0, 128, 128); g.fillRect(128, 128, 128, 128); },
  tiles(g) { g.lineWidth = 8; g.strokeRect(0, 0, 128, 128); g.strokeRect(128, 0, 128, 128); g.strokeRect(0, 128, 128, 128); g.strokeRect(128, 128, 128, 128); },
  brick(g) {
    for (let r = 0; r < 4; r++) { g.fillRect(0, r * 64 - 3, 256, 6); for (let x = r % 2 ? 64 : 0; x <= 256; x += 128) g.fillRect(x - 3, r * 64, 6, 64); }
    g.fillRect(0, 253, 256, 3);
  },
  wood(g) {
    let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let r = 0; r < 4; r++) { g.fillRect(0, r * 64, 256, 2); g.fillRect((r * 97 + 40) % 256, r * 64, 2, 64); }
    g.globalAlpha = .13;
    for (let i = 0; i < 70; i++) g.fillRect(rnd() * 256, rnd() * 256, 30 + rnd() * 90, 1);
    g.globalAlpha = 1;
  },
};
const texCache = new Map();
function texFor(f) {
  const up = f.tex.startsWith('u:') && images[f.tex.slice(2)];
  if (!up && !Object.hasOwn(PAT, f.tex)) return null;
  const key = [f.tex, up ? '' : f.color + f.color2, f.scale].join('|');
  let t = texCache.get(key);
  if (!t) {
    if (texCache.size > 80) { texCache.forEach(t => t.dispose()); texCache.clear(); } // colour-picker drags make many
    let src = up, asp = up ? up.naturalHeight / up.naturalWidth || 1 : 1;
    if (!up) {
      src = document.createElement('canvas'); src.width = src.height = 256;
      const g = src.getContext('2d');
      g.fillStyle = f.color; g.fillRect(0, 0, 256, 256);
      g.fillStyle = g.strokeStyle = f.color2; PAT[f.tex](g);
    }
    t = new THREE.Texture(src);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    t.repeat.set(100 / f.scale, 100 / (f.scale * asp)); // geometry UVs are in metres
    t.needsUpdate = true;
    texCache.set(key, t);
  }
  return t;
}
const mat = (f, side = THREE.FrontSide) => { const map = texFor(f); return new THREE.MeshLambertMaterial({ side, map, color: map ? '#ffffff' : f.color }); };

// One real in-page <input type=file>: inputs created off-page are ignored or lost by some browsers (Safari, iOS).
function chooseFile(accept, fn) {
  const inp = $('#file');
  inp.accept = accept; inp.value = '';
  inp.onchange = () => inp.files[0] && fn(inp.files[0]);
  inp.click();
}
// onload rather than img.decode(): decode() rejects for some valid images in Safari
const loadImg = src => new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = no; im.src = src; });

function upload(f) {
  chooseFile('image/*', async file => {
    try {
      const url = URL.createObjectURL(file), im = await loadImg(url);
      // downscale: keeps saved projects and shared pages small
      const k = Math.min(1, 1024 / Math.max(im.naturalWidth, im.naturalHeight)), cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(im.naturalWidth * k)); cv.height = Math.max(1, Math.round(im.naturalHeight * k));
      cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url);
      const id = uid(), small = await loadImg(cv.toDataURL('image/jpeg', .85));
      images[id] = small; P.textures[id] = { name: file.name.replace(/\.\w+$/, '').slice(0, 40), data: small.src };
      f.tex = 'u:' + id; done();
    } catch { alert('Could not read that image. Try a JPEG or PNG file.'); }
  });
}

// ───────────────────────── 3D ─────────────────────────
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color('#dfe7ee');
scene.add(new THREE.HemisphereLight('#ffffff', '#ebe6dc', 2.7)); // ~pi: surfaces show close to the picked colour
const sun = new THREE.DirectionalLight('#fff4e0', .6); sun.position.set(3, 6, 2); scene.add(sun);
const camera = new THREE.PerspectiveCamera(50, 1, .05, 500);
const controls = new OrbitControls(camera, canvas);
controls.maxPolarAngle = Math.PI / 2 - .02;
controls.addEventListener('change', () => need = true);
let group = new THREE.Group(); scene.add(group);
let dirty = true, need = true, camFit = false;

function box(parent, w, h, d, x, y, z, color, opts) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshLambertMaterial({ color, ...opts }));
  m.position.set(x, y, z); parent.add(m); return m;
}
function label(text, x, y, z) {
  const cv = document.createElement('canvas'), g = cv.getContext('2d'), font = '600 40px system-ui,sans-serif';
  g.font = font; cv.width = Math.ceil(g.measureText(text).width) + 28; cv.height = 60;
  g.fillStyle = 'rgba(31,42,55,.9)'; g.fillRect(0, 0, cv.width, 60);
  g.font = font; g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.fillText(text, 14, 32);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false }));
  s.scale.set(cv.width / 60 * .22, .22, 1); s.position.set(x, y, z); s.renderOrder = 10; s.userData.own = true;
  group.add(s);
}
function add(geo, material, selv) {
  const m = new THREE.Mesh(geo, material); m.userData.sel = selv; group.add(m);
  if (sameSel(selv)) { // outline the selected surface
    const l = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 25), new THREE.LineBasicMaterial({ color: ACCENT, depthTest: false }));
    l.renderOrder = 5; m.add(l);
  }
  return m;
}

function build3D() {
  group.traverse(o => { o.geometry?.dispose(); if (o.material) { if (o.userData.own) o.material.map.dispose(); o.material.dispose(); } });
  scene.remove(group); group = new THREE.Group(); scene.add(group);
  P.rooms.forEach(buildRoom);
}

function buildRoom(room) {
  const c = room.c, n = c.length, pts = ptsOf(room), s = area(pts) < 0 ? -1 : 1;
  // Walls and ceilings are one-sided, facing into the room: from outside you look straight in (dollhouse view).
  const side = s > 0 ? THREE.FrontSide : THREE.BackSide, rs = { kind: 'room', room: room.id };

  const fg = new THREE.ShapeGeometry(new THREE.Shape(pts.map(p => new THREE.Vector2(p[0] * M, p[1] * M))));
  fg.rotateX(Math.PI / 2); // (x, y, 0) -> (x, 0, y)
  add(fg, mat(room.floor, THREE.DoubleSide), rs);

  const { planes: pl, polys } = ceiling(room);
  pl.forEach((p, k) => {
    if (!polys[k].length) return;
    const pos = [], uv = [], A = p.wall >= 0 && pts[p.wall];
    const put = ([x, y]) => {
      pos.push(x * M, (p.a + p.bx * x + p.by * y) * M, y * M);
      if (A) uv.push(((x - A[0]) * p.ux + (y - A[1]) * p.uy) * M, ((x - A[0]) * p.nx + (y - A[1]) * p.ny) / p.cos * M); // along wall, up the slope
      else uv.push(x * M, y * M);
    };
    for (const poly of polys[k]) for (let j = 1; j < poly.length - 1; j++) {
      const a = poly[0], b = poly[j], d = poly[j + 1];
      const up = (b[1] - a[1]) * (d[0] - a[0]) - (b[0] - a[0]) * (d[1] - a[1]) > 0; // wind so the face looks down
      put(a); put(up ? d : b); put(up ? b : d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.computeVertexNormals();
    add(g, mat(A ? c[p.wall].slope.fin : room.ceiling), A ? { kind: 'wall', room: room.id, i: p.wall } : rs);
  });

  c.forEach((cn, i) => {
    const A = pts[i], B = pts[(i + 1) % n], L = Math.hypot(B[0] - A[0], B[1] - A[1]);
    if (L < 2) return;
    const ux = (B[0] - A[0]) / L, uz = (B[1] - A[1]) / L, prof = wallProfile(pts, i, pl);
    // wall-local frame: x along the wall, y up, z into the room
    const mx = new THREE.Matrix4().makeBasis(new THREE.Vector3(ux, 0, uz), new THREE.Vector3(0, 1, 0), new THREE.Vector3(-uz, 0, ux)).setPosition(A[0] * M, 0, A[1] * M);

    const sh = new THREE.Shape(); sh.moveTo(0, 0);
    const placed = []; let end = 0;
    for (const o of cn.openings.filter(o => o.type !== 'roof').sort((a, b) => a.pos - b.pos)) {
      const [u0, u1] = span(o, L), top = Math.min(profileAt(prof, u0), profileAt(prof, u1)) - 2;
      const v0 = o.type === 'window' ? Math.max(0, Math.min(o.sill, top - 10)) : 0, v1 = Math.min(v0 + o.h, top);
      if (u0 < end || v1 - v0 < 5) continue; // ponytail: overlapping or squeezed-out openings are skipped, not merged
      end = u1 + 1;
      if (v0 === 0) { sh.lineTo(u0 * M, 0); sh.lineTo(u0 * M, v1 * M); sh.lineTo(u1 * M, v1 * M); sh.lineTo(u1 * M, 0); } // notch
      else { const h = new THREE.Path(); h.moveTo(u0 * M, v0 * M); h.lineTo(u1 * M, v0 * M); h.lineTo(u1 * M, v1 * M); h.lineTo(u0 * M, v1 * M); sh.holes.push(h); }
      placed.push({ o, u0, u1, v0, v1 });
    }
    sh.lineTo(L * M, 0);
    for (let j = prof.length - 1; j >= 0; j--) sh.lineTo(prof[j][0] * M, prof[j][1] * M);
    const g = new THREE.ShapeGeometry(sh); g.applyMatrix4(mx);
    add(g, mat(cn.fin, side), { kind: 'wall', room: room.id, i });

    for (const { o, u0, u1, v0, v1 } of placed) {
      const og = new THREE.Group(); og.applyMatrix4(mx); group.add(og);
      og.userData.sel = { kind: 'opening', room: room.id, id: o.id };
      const on = sameSel(og.userData.sel), fc = on ? ACCENT : '#ffffff';
      const w = (u1 - u0) * M, h = (v1 - v0) * M, cx = (u0 + u1) / 2 * M, cy = (v0 + v1) / 2 * M;
      if (o.type !== 'passage' || on) {
        box(og, .05, h, .1, u0 * M, cy, 0, fc); box(og, .05, h, .1, u1 * M, cy, 0, fc); box(og, w + .05, .05, .1, cx, v1 * M, 0, fc);
        if (o.type === 'window') box(og, w + .05, .05, .1, cx, v0 * M, 0, fc);
      }
      if (o.type === 'door') { box(og, w, h, .04, cx, cy, 0, o.color); box(og, .03, .14, .1, u1 * M - .1, v0 * M + Math.min(1, h / 2), 0, '#4b5563'); }
      if (o.type === 'window') {
        box(og, w, h, .01, cx, cy, 0, '#a9d4ee', { transparent: true, opacity: .35, depthWrite: false });
        if (w > 1) box(og, .04, h, .06, cx, cy, 0, fc);
      }
    }

    // Roof windows sit on the slanted surface (drawn on top of it rather than cut through).
    const p = pl.find(p => p.wall === i);
    if (p) for (const o of cn.openings.filter(o => o.type === 'roof')) {
      const [u0, u1] = span(o, L), len = Math.min(o.h, (room.height - cn.slope.knee) / p.sin - o.sill);
      if (len < 5) continue;
      const X = new THREE.Vector3(p.ux, 0, p.uy), Y = new THREE.Vector3(p.nx * p.cos, p.sin, p.ny * p.cos);
      const og = new THREE.Group();
      og.applyMatrix4(new THREE.Matrix4().makeBasis(X, Y, X.clone().cross(Y)).setPosition(A[0] * M, cn.slope.knee * M, A[1] * M)); group.add(og);
      og.userData.sel = { kind: 'opening', room: room.id, id: o.id };
      const fc = sameSel(og.userData.sel) ? ACCENT : '#ffffff', w = (u1 - u0) * M, h = len * M, cx = (u0 + u1) / 2 * M, cy = (o.sill + len / 2) * M;
      box(og, w, h, .04, cx, cy, 0, '#cfe8f7');
      box(og, .05, h + .05, .08, u0 * M, cy, 0, fc); box(og, .05, h + .05, .08, u1 * M, cy, 0, fc);
      box(og, w, .05, .08, cx, cy - h / 2, 0, fc); box(og, w, .05, .08, cx, cy + h / 2, 0, fc);
    }

    if (showDims) {
      label(fmt(L), ((A[0] + B[0]) / 2 + uz * s * 22) * M, .12, ((A[1] + B[1]) / 2 - ux * s * 22) * M);
      if (i === 0 || cn.slope || c[(i + n - 1) % n].slope) label('↕ ' + fmt(prof[0][1]), A[0] * M, prof[0][1] * M / 2, A[1] * M);
    }
  });

  for (const f of room.furniture) {
    const m = add(new THREE.BoxGeometry(f.w * M, f.h * M, f.d * M), new THREE.MeshLambertMaterial({ color: f.color }), { kind: 'furn', room: room.id, id: f.id });
    m.position.set(f.x * M, (f.elev + f.h / 2) * M, f.y * M); m.rotation.y = -f.rot * Math.PI / 180;
    m.add(new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry), new THREE.LineBasicMaterial({ color: '#1f2a37', transparent: true, opacity: .45 })));
  }
}
// where an opening really sits along a wall of length L (kept inside the wall)
function span(o, L) { const w = Math.min(o.w, L - 2), u0 = clamp(o.pos, 1, L - 1 - w); return [u0, u0 + w]; }

function bounds() {
  const xs = P.rooms.flatMap(r => r.c.map(c => c.x)), ys = P.rooms.flatMap(r => r.c.map(c => c.y));
  return xs.length ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] : [0, 0, 400, 300];
}
function fit3D() {
  const [x0, y0, x1, y1] = bounds(), cx = (x0 + x1) / 2 * M, cz = (y0 + y1) / 2 * M, r = Math.max(3, Math.hypot(x1 - x0, y1 - y0) * M);
  const narrow = .95 + .35 / camera.aspect; // back off on tall, narrow screens
  camera.position.set(cx + r * .35 * narrow, r * .7 * narrow, cz + r * .75 * narrow);
  controls.target.set(cx, 1, cz); controls.update();
}

// walk mode: stand inside at eye height
const walk = { on: false, yaw: 0, pitch: 0, pos: new THREE.Vector3(), jx: 0, jy: 0, saved: null };
const keys = {};
function setMode(w) {
  if (w === walk.on) return;
  walk.on = w; controls.enabled = !w; document.body.classList.toggle('walking', w);
  if (w) {
    const room = R(sel?.room) || P.rooms[0];
    const pts = room ? ptsOf(room) : [[0, 0]];
    walk.pos.set(pts.reduce((a, p) => a + p[0], 0) / pts.length * M, 1.6, pts.reduce((a, p) => a + p[1], 0) / pts.length * M);
    walk.saved = camera.position.clone(); walk.yaw = walk.pitch = 0; camera.fov = 75;
  } else { camera.position.copy(walk.saved); camera.fov = 50; controls.update(); }
  camera.updateProjectionMatrix(); modeButtons(); need = true;
}

// tap in 3D selects the surface under the finger; drag looks around in walk mode
let tap = null;
canvas.addEventListener('pointerdown', e => { tap = { x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, moved: false }; if (walk.on) canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener('pointermove', e => {
  if (!tap) return;
  if (Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 6) tap.moved = true;
  if (walk.on) { walk.yaw += (e.clientX - tap.lx) * .005; walk.pitch = clamp(walk.pitch + (e.clientY - tap.ly) * .005, -1.4, 1.4); need = true; }
  tap.lx = e.clientX; tap.ly = e.clientY;
});
canvas.addEventListener('pointercancel', () => tap = null);
canvas.addEventListener('pointerup', e => {
  const t = tap; tap = null;
  if (!t || t.moved || viewing) return;
  const r = canvas.getBoundingClientRect(), ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1), camera);
  for (const hit of ray.intersectObjects(group.children, true)) {
    let o = hit.object;
    while (o && !o.userData.sel) o = o.parent;
    if (o) return select(o.userData.sel);
  }
});

const stick = $('#stick'), knob = stick.firstElementChild;
const stickMove = e => {
  const r = stick.getBoundingClientRect();
  let x = (e.clientX - r.left) / r.width * 2 - 1, y = (e.clientY - r.top) / r.height * 2 - 1;
  const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; }
  walk.jx = x; walk.jy = y; knob.style.transform = `translate(${x * 30}px,${y * 30}px)`;
};
stick.addEventListener('pointerdown', e => { stick.setPointerCapture(e.pointerId); stickMove(e); });
stick.addEventListener('pointermove', e => { if (stick.hasPointerCapture(e.pointerId)) stickMove(e); });
for (const ev of ['pointerup', 'pointercancel']) stick.addEventListener(ev, () => { walk.jx = walk.jy = 0; knob.style.transform = ''; });

let last = 0;
function frame(t) {
  requestAnimationFrame(frame);
  const dt = Math.min(.1, (t - last) / 1000); last = t;
  const visible = viewEl.clientWidth > 0;
  if (dirty) {
    dirty = false; renderPlan();
    if (visible) { build3D(); if (!camFit) { camFit = true; fit3D(); } } else camStale = true;
    need = true;
  }
  if (visible && camStale) { camStale = false; dirty = true; }
  if (walk.on) {
    const f = (keys.w || keys.arrowup ? 1 : 0) - (keys.s || keys.arrowdown ? 1 : 0) - walk.jy, r = (keys.d ? 1 : 0) - (keys.a ? 1 : 0) + walk.jx;
    const turn = (keys.arrowleft ? 1 : 0) - (keys.arrowright ? 1 : 0);
    if (f || r || turn) {
      walk.yaw += turn * 1.8 * dt; // ponytail: no wall collision; you can walk through walls
      walk.pos.x += (-Math.sin(walk.yaw) * f + Math.cos(walk.yaw) * r) * 2 * dt;
      walk.pos.z += (-Math.cos(walk.yaw) * f - Math.sin(walk.yaw) * r) * 2 * dt;
      need = true;
    }
    camera.position.copy(walk.pos); camera.rotation.set(walk.pitch, walk.yaw, 0, 'YXZ');
  }
  if (need && visible) { need = false; renderer.render(scene, camera); }
}
let camStale = false;

function resize() {
  const w = viewEl.clientWidth, h = viewEl.clientHeight;
  if (w && h) { renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); }
  dirty = true;
}
new ResizeObserver(resize).observe(viewEl);
new ResizeObserver(() => dirty = true).observe(planEl);

// desktop: draggable divider between plan and 3D view (the ResizeObservers above redraw both)
const split = $('#split'), SPLIT = 'room-sketch.split';
function setSplit(f, save = true) {
  f = clamp(f, .15, .85);
  $('main').style.setProperty('--split', f); split.setAttribute('aria-valuenow', Math.round(f * 100));
  if (save) try { localStorage.setItem(SPLIT, f); } catch { /* not remembered, still works */ }
}
const splitAt = e => { const r = $('main').getBoundingClientRect(), left = panel.offsetWidth; setSplit((e.clientX - r.left - left - 4) / (r.width - left - 8)); };
split.addEventListener('pointerdown', e => { split.setPointerCapture(e.pointerId); split.classList.add('on'); e.preventDefault(); });
split.addEventListener('pointermove', e => { if (split.hasPointerCapture(e.pointerId)) splitAt(e); });
for (const ev of ['pointerup', 'pointercancel']) split.addEventListener(ev, () => split.classList.remove('on'));
split.addEventListener('dblclick', () => setSplit(.5));
split.addEventListener('keydown', e => { const d = { ArrowLeft: -.03, ArrowRight: .03 }[e.key]; if (d) { e.preventDefault(); e.stopPropagation(); setSplit(+getComputedStyle($('main')).getPropertyValue('--split') + d || .5); } });
try { setSplit(parseFloat(localStorage.getItem(SPLIT)) || .5, false); } catch { setSplit(.5, false); }

// ───────────────────────── 2D plan ─────────────────────────
const pv = { x: -100, y: -100, s: 1, fit: false }; // viewBox origin (cm) and px per cm

function fitPlan(W, H) {
  const [x0, y0, x1, y1] = bounds(), pad = Math.min(60, W * .12, H * .12);
  pv.s = clamp(Math.min((W - pad * 2) / (x1 - x0 || 1), (H - pad * 2) / (y1 - y0 || 1)), .05, 8);
  pv.x = (x0 + x1) / 2 - W / pv.s / 2; pv.y = (y0 + y1) / 2 - H / pv.s / 2;
}

function renderPlan() {
  const W = planEl.clientWidth, H = planEl.clientHeight;
  if (!W || !H) return;
  if (!pv.fit) { pv.fit = true; fitPlan(W, H); }
  const px = 1 / pv.s; // cm per screen pixel
  svg.setAttribute('viewBox', `${pv.x} ${pv.y} ${W * px} ${H * px}`);
  const text = (x, y, t, cls = '', size = 11) => `<text class="lbl ${cls}" x="${x}" y="${y}" font-size="${size * px}" stroke-width="${3 * px}">${esc(t)}</text>`;
  let h = `<defs><pattern id="grid" width="100" height="100" patternUnits="userSpaceOnUse"><path d="M100 0H0V100" fill="none" stroke="#d9d3c5" stroke-width="${px}"/></pattern>
    <pattern id="hatch" width="${7 * px}" height="${7 * px}" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="${1.4 * px}" height="${7 * px}" fill="${ACCENT}" opacity=".45"/></pattern></defs>
    <rect x="${pv.x}" y="${pv.y}" width="${W * px}" height="${H * px}" fill="url(#grid)"/>`;
  let top = '';

  for (const room of P.rooms) {
    const c = room.c, n = c.length, pts = ptsOf(room), on = sel?.room === room.id, s = area(pts) < 0 ? -1 : 1, id = room.id;
    h += `<polygon data-k="room" data-r="${id}" class="room${on ? ' on' : ''}" points="${pts.join(' ')}" fill="${room.floor.color}"/>`;
    const { planes: pl, polys } = ceiling(room);
    pl.forEach((p, k) => { if (p.wall >= 0) for (const poly of polys[k]) h += `<polygon class="slope" points="${poly.map(q => q.map(r1)).join(' ')}"/>`; });

    for (const f of room.furniture) {
      const fon = sameSel({ kind: 'furn', room: id, id: f.id });
      h += `<rect data-k="furn" data-r="${id}" data-id="${f.id}" class="furn${fon ? ' on' : ''}" x="${-f.w / 2}" y="${-f.d / 2}" width="${f.w}" height="${f.d}" fill="${f.color}" transform="translate(${f.x} ${f.y}) rotate(${f.rot})"/>` + text(f.x, f.y, f.name, 'dim', 10);
    }

    c.forEach((cn, i) => {
      const A = pts[i], B = pts[(i + 1) % n], L = Math.hypot(B[0] - A[0], B[1] - A[1]);
      if (!L) return;
      const ux = (B[0] - A[0]) / L, uy = (B[1] - A[1]) / L, nx = -uy * s, ny = ux * s, at = (u, d = 0) => [r1(A[0] + ux * u + nx * d), r1(A[1] + uy * u + ny * d)];
      const xy = `x1="${A[0]}" y1="${A[1]}" x2="${B[0]}" y2="${B[1]}"`;
      h += `<line class="wall${sameSel({ kind: 'wall', room: id, i }) ? ' on' : ''}" ${xy}/><line class="hit" data-k="wall" data-r="${id}" data-i="${i}" ${xy} stroke-width="${20 * px}"/>`;
      if (showDims) h += text(...at(L / 2, -15 * px), fmt(L), 'dim');
      for (const o of cn.openings) {
        const [u0, u1] = span(o, L), oon = sameSel({ kind: 'opening', room: id, id: o.id }), d = `data-k="opening" data-r="${id}" data-id="${o.id}"`;
        if (o.type === 'roof') {
          if (!cn.slope) continue;
          const k = Math.cos(cn.slope.pitch * Math.PI / 180), d0 = o.sill * k, d1 = (o.sill + o.h) * k;
          h += `<polygon ${d} class="roofw${oon ? ' on' : ''}" points="${[at(u0, d0), at(u1, d0), at(u1, d1), at(u0, d1)].join(' ')}"/>`;
        } else {
          const [a, b] = [at(u0), at(u1)], seg = `x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"`;
          h += `<line class="op ${o.type}${oon ? ' on' : ''}" ${seg}/><line class="hit" ${d} ${seg} stroke-width="${24 * px}"/>`;
        }
      }
      if (on && !viewing) {
        const con = sameSel({ kind: 'corner', room: id, i }), m = at(L / 2);
        top += `<circle class="handle${con ? ' on' : ''}" cx="${A[0]}" cy="${A[1]}" r="${7 * px}"/><circle class="hit" data-k="corner" data-r="${id}" data-i="${i}" cx="${A[0]}" cy="${A[1]}" r="${17 * px}"/>`;
        if (L * pv.s > 70) top += `<circle class="mid" cx="${m[0]}" cy="${m[1]}" r="${8 * px}"/>${text(m[0], m[1], '+', 'plus', 13)}<circle class="hit" data-k="mid" data-r="${id}" data-i="${i}" cx="${m[0]}" cy="${m[1]}" r="${14 * px}"/>`;
      }
    });
    const cx = pts.reduce((a, p) => a + p[0], 0) / n, cy = pts.reduce((a, p) => a + p[1], 0) / n;
    h += text(cx, cy - 8 * px, room.name, '', 13) + text(cx, cy + 8 * px, (Math.abs(area(pts)) / 1e4).toFixed(2) + ' m²', 'dim');
  }
  svg.innerHTML = h + top;
}

const ptrs = new Map();
let drag = null;
const world = e => { const r = planEl.getBoundingClientRect(); return [pv.x + (e.clientX - r.left) / pv.s, pv.y + (e.clientY - r.top) / pv.s]; };
const snap = v => Math.round(v / P.snap) * P.snap;
function zoomAt(cx, cy, k) {
  const r = planEl.getBoundingClientRect(), wx = pv.x + (cx - r.left) / pv.s, wy = pv.y + (cy - r.top) / pv.s;
  pv.s = clamp(pv.s * k, .05, 8);
  pv.x = wx - (cx - r.left) / pv.s; pv.y = wy - (cy - r.top) / pv.s; dirty = true;
}
const pinchState = () => { const [a, b] = [...ptrs.values()]; return { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2 }; };

svg.addEventListener('pointerdown', e => {
  svg.setPointerCapture(e.pointerId);
  ptrs.set(e.pointerId, [e.clientX, e.clientY]);
  if (ptrs.size === 2) { if (drag?.dirty) commit(); drag = { k: 'pinch', ...pinchState() }; return; }
  const d = e.target.closest('[data-k]')?.dataset;
  drag = { k: 'pan', sx: e.clientX, sy: e.clientY, w: world(e), vx: pv.x, vy: pv.y, hit: d && { ...d } };
  if (!d || viewing) return;
  const room = R(d.r), i = +d.i, n = room.c.length;
  // Corners, + handles and openings drag straight away; rooms, walls and furniture must be selected first
  // so that panning the plan with a finger never moves things by accident.
  if (d.k === 'corner') { select({ kind: 'corner', room: room.id, i }); drag.idx = [i]; }
  else if (d.k === 'mid') {
    const a = room.c[i], b = room.c[(i + 1) % n];
    room.c.splice(i + 1, 0, { ...corner(snap((a.x + b.x) / 2), snap((a.y + b.y) / 2)), fin: clone(a.fin) });
    select({ kind: 'corner', room: room.id, i: i + 1 }); drag.idx = [i + 1]; drag.dirty = true;
  }
  else if (d.k === 'wall' && sameSel({ kind: 'wall', room: room.id, i })) drag.idx = [i, (i + 1) % n];
  else if (d.k === 'room' && sameSel({ kind: 'room', room: room.id })) { drag.idx = room.c.map((_, j) => j); drag.furn = room.furniture.map(f => [f.x, f.y]); }
  else if (d.k === 'furn' && sameSel({ kind: 'furn', room: room.id, id: d.id })) { drag.k = 'furn'; drag.f = room.furniture.find(f => f.id === d.id); drag.o = [drag.f.x, drag.f.y]; }
  else if (d.k === 'opening') { select({ kind: 'opening', room: room.id, id: d.id }); drag.k = 'op'; }
  if (drag.idx) { drag.k = 'pts'; drag.room = room; drag.orig = ptsOf(room); }
});
svg.addEventListener('pointermove', e => {
  if (!ptrs.has(e.pointerId) || !drag) return;
  ptrs.set(e.pointerId, [e.clientX, e.clientY]);
  if (drag.k === 'pinch') {
    if (ptrs.size < 2) return;
    const p = pinchState();
    pv.x -= (p.mx - drag.mx) / pv.s; pv.y -= (p.my - drag.my) / pv.s;
    zoomAt(p.mx, p.my, p.d / drag.d); Object.assign(drag, p); return;
  }
  const dxp = e.clientX - drag.sx, dyp = e.clientY - drag.sy;
  if (!drag.moved && Math.hypot(dxp, dyp) < 5) return;
  drag.moved = true; dirty = true;
  const w = world(e), dx = w[0] - drag.w[0], dy = w[1] - drag.w[1];
  if (drag.k === 'pan') { pv.x = drag.vx - dxp / pv.s; pv.y = drag.vy - dyp / pv.s; return; }
  drag.dirty = true;
  if (drag.k === 'pts') {
    const one = drag.idx.length === 1, sx = snap(dx), sy = snap(dy);
    for (const j of drag.idx) { const c = drag.room.c[j], o = drag.orig[j]; c.x = one ? snap(o[0] + dx) : o[0] + sx; c.y = one ? snap(o[1] + dy) : o[1] + sy; }
    drag.furn?.forEach((o, j) => { drag.room.furniture[j].x = o[0] + sx; drag.room.furniture[j].y = o[1] + sy; });
  } else if (drag.k === 'furn') { drag.f.x = snap(drag.o[0] + dx); drag.f.y = snap(drag.o[1] + dy); }
  else if (drag.k === 'op') {
    const s = cur(); if (!s?.o) return;
    const a = s.c, b = s.room.c[(s.i + 1) % s.room.c.length], L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    s.o.pos = clamp(snap(((w[0] - a.x) * (b.x - a.x) + (w[1] - a.y) * (b.y - a.y)) / L - s.o.w / 2), 0, Math.max(0, L - s.o.w));
  }
});
function planUp(e, cancelled) {
  ptrs.delete(e.pointerId);
  const d = drag;
  if (!d) return;
  if (d.k === 'pinch') { if (ptrs.size < 2) drag = null; return; }
  drag = null;
  if (d.dirty) { commit(); renderPanel(); }
  if (d.moved || cancelled || viewing) return;
  const hit = d.hit; // a tap: select what was under it
  if (!hit) select(null);
  else if (hit.k === 'room') select({ kind: 'room', room: hit.r });
  else if (hit.k === 'wall') select({ kind: 'wall', room: hit.r, i: +hit.i });
  else if (hit.k === 'furn') select({ kind: 'furn', room: hit.r, id: hit.id });
}
svg.addEventListener('pointerup', e => planUp(e));
svg.addEventListener('pointercancel', e => planUp(e, true));
svg.addEventListener('wheel', e => { e.preventDefault(); zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * .0015)); }, { passive: false });

// ───────────────────────── properties panel ─────────────────────────
let binds = [], acts = [];
const bind = (o, k, x) => binds.push({ o, k, ...x }) - 1;
const num = (o, k, label, unit = 'cm', min = 0, max = 5000) => `<label>${label}<span class="in"><input type="number" inputmode="decimal" step="any" data-b="${bind(o, k, { num: 1, min, max })}" value="${r1(o[k])}"><i>${unit}</i></span></label>`;
const txt = (o, k, label) => `<label>${label}<input type="text" maxlength="60" data-b="${bind(o, k)}" value="${esc(o[k])}"></label>`;
const col = (o, k, label) => `<label>${label}<input type="color" data-b="${bind(o, k)}" value="${esc(o[k])}"></label>`;
const pick = (o, k, label, opts, isNum) => `<label>${label}<select data-b="${bind(o, k, { re: 1, num: isNum })}">${opts.map(([v, t]) => `<option value="${esc(v)}"${String(o[k]) === String(v) ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
const btn = (label, fn, cls = '') => `<button type="button" class="${cls}" data-a="${acts.push(fn) - 1}">${esc(label)}</button>`;
const back = (label, s) => btn('‹ ' + label, () => select(s), 'back');

panel.addEventListener('input', e => {
  const b = binds[e.target.dataset.b]; if (!b) return;
  let v = e.target.value;
  if (b.num) { v = parseFloat(v); if (!Number.isFinite(v)) return; if (b.min != null) v = clamp(v, b.min, b.max); }
  b.o[b.k] = v; changed();
});
panel.addEventListener('change', e => {
  const b = binds[e.target.dataset.b]; if (!b) return;
  if (b.num && e.target.type === 'number') e.target.value = r1(b.o[b.k]); // show the clamped value
  commit(); if (b.re) renderPanel();
});
panel.addEventListener('click', e => acts[e.target.closest('[data-a]')?.dataset.a]?.());

function finUI(f, title) {
  const opts = [['', 'Plain colour'], ...Object.keys(PAT).map(k => [k, k[0].toUpperCase() + k.slice(1)]), ...Object.entries(P.textures).map(([id, t]) => ['u:' + id, '🖼 ' + t.name])];
  const up = f.tex.startsWith('u:');
  return `<fieldset><legend>${title}</legend>${up ? '' : col(f, 'color', 'Colour')}${pick(f, 'tex', 'Wallpaper / pattern', opts)}
    ${f.tex ? (up ? '' : col(f, 'color2', 'Pattern colour')) + num(f, 'scale', 'Pattern repeat width', 'cm', 2, 2000) : ''}
    <div class="btns">${btn('Upload image…', () => upload(f))}</div></fieldset>`;
}
const opName = o => ({ door: 'Door', window: 'Window', passage: 'Open doorway', roof: 'Roof window' })[o.type];

function renderPanel() {
  binds = []; acts = [];
  const s = cur(); if (!s) sel = null;
  panel.innerHTML = !s ? projectPanel() : sel.kind === 'room' ? roomPanel(s) : sel.kind === 'wall' ? wallPanel(s) : sel.kind === 'corner' ? cornerPanel(s) : sel.kind === 'furn' ? furnPanel(s) : openingPanel(s);
}

function addRoom(name, pts) {
  const x0 = P.rooms.length ? Math.ceil((bounds()[2] + 50) / 50) * 50 : 0;
  const room = newRoom(name, pts.map(([x, y]) => [x + x0, y]));
  P.rooms.push(room); pv.fit = false; select({ kind: 'room', room: room.id }); commit();
}
function projectPanel() {
  return `<h2>Project</h2>${txt(P, 'name', 'Name')}
    <h3>Rooms</h3>${P.rooms.map(r => btn(`${r.name} · ${(Math.abs(area(ptsOf(r))) / 1e4).toFixed(1)} m²`, () => select({ kind: 'room', room: r.id }), 'row')).join('')}
    <div class="btns">${btn('+ Rectangular room', () => addRoom('Room ' + (P.rooms.length + 1), [[0, 0], [400, 0], [400, 300], [0, 300]]))}
    ${btn('+ L-shaped room', () => addRoom('Room ' + (P.rooms.length + 1), [[0, 0], [500, 0], [500, 250], [250, 250], [250, 400], [0, 400]]))}</div>
    <h3>Drawing</h3>${pick(P, 'snap', 'Snap to grid', [1, 5, 10, 25, 50].map(v => [v, v + ' cm']), true)}
    <p class="hint">Tap a room, wall or object to select it — in the plan or in 3D. Drag the round corner handles to reshape a room, tap <b>+</b> on a wall to add a corner. Drag a selected room, wall or furniture to move it. Grid squares are 1 m.</p>`;
}
function roomPanel({ room }) {
  const addF = name => { const [w, d, h, color] = FURN[name], pts = ptsOf(room), f = { id: uid(), name, w, d, h, color, elev: 0, rot: 0, x: snap(pts.reduce((a, p) => a + p[0], 0) / pts.length), y: snap(pts.reduce((a, p) => a + p[1], 0) / pts.length) }; room.furniture.push(f); select({ kind: 'furn', room: room.id, id: f.id }); commit(); };
  return `${back('All rooms', null)}<h2>Room</h2>${txt(room, 'name', 'Name')}${num(room, 'height', 'Ceiling height', 'cm', 50, 1000)}
    ${finUI(room.floor, 'Floor')}${finUI(room.ceiling, 'Ceiling')}
    <h3>Walls</h3>${room.c.map((c, i) => btn(`Wall ${i + 1} · ${fmt(wallLen(room, i))}${c.slope ? ' · slanted ceiling' : ''}`, () => select({ kind: 'wall', room: room.id, i }), 'row')).join('')}
    <h3>Furniture</h3>${room.furniture.map(f => btn(`${f.name} · ${f.w}×${f.d}×${f.h}`, () => select({ kind: 'furn', room: room.id, id: f.id }), 'row')).join('')}
    <div class="btns">${Object.keys(FURN).map(k => btn('+ ' + k, () => addF(k))).join('')}</div>
    <h3>Room</h3><div class="btns">${btn('Duplicate room', () => { const r = clone(room); r.id = uid(); r.name += ' copy'; r.c.forEach(c => { c.x += 50; c.y += 50; c.openings.forEach(o => o.id = uid()); }); r.furniture.forEach(f => { f.id = uid(); f.x += 50; f.y += 50; }); P.rooms.push(r); select({ kind: 'room', room: r.id }); commit(); })}
    ${btn('Delete room', () => { P.rooms = P.rooms.filter(r => r !== room); select(null); commit(); }, 'danger')}</div>`;
}
function wallPanel({ room, c, i }) {
  const n = room.c.length;
  // Changing the length slides the far corner and the wall after it, so right-angled rooms stay right-angled.
  const len = {
    get v() { return wallLen(room, i); },
    set v(v) {
      const b = room.c[(i + 1) % n], d = room.c[(i + 2) % n], L = wallLen(room, i); if (!L) return;
      const dx = (b.x - c.x) / L * (v - L), dy = (b.y - c.y) / L * (v - L);
      b.x = r1(b.x + dx); b.y = r1(b.y + dy); if (n > 3) { d.x = r1(d.x + dx); d.y = r1(d.y + dy); }
    },
  };
  const addO = type => { const o = opening(type, { pos: Math.max(0, snap((len.v - (type === 'window' ? 120 : 90)) / 2)) }); c.openings.push(o); select({ kind: 'opening', room: room.id, id: o.id }); commit(); };
  return `${back(room.name, { kind: 'room', room: room.id })}<h2>Wall ${i + 1}</h2>${num(len, 'v', 'Length', 'cm', 5, 5000)}
    ${finUI(c.fin, 'Wall finish')}
    <div class="btns">${btn('Use this finish on all walls', () => { room.c.forEach(o => o.fin = clone(c.fin)); done(); })}</div>
    <h3>Slanted ceiling</h3>${c.slope
      ? num(c.slope, 'knee', 'Knee wall height', 'cm', 0, 1000) + num(c.slope, 'pitch', 'Roof pitch', '°', 1, 89) + finUI(c.slope.fin, 'Slanted surface') + `<div class="btns">${btn('Remove slanted ceiling', () => { c.slope = null; c.openings = c.openings.filter(o => o.type !== 'roof'); done(); }, 'danger')}</div>`
      : `<p class="hint">Let the ceiling slope up from this wall, as under a pitched roof.</p><div class="btns">${btn('Add slanted ceiling', () => { c.slope = { knee: 100, pitch: 45, fin: clone(room.ceiling) }; done(); })}</div>`}
    <h3>Doors &amp; windows</h3>${c.openings.map(o => btn(`${opName(o)} · ${o.w}×${o.h}`, () => select({ kind: 'opening', room: room.id, id: o.id }), 'row')).join('')}
    <div class="btns">${btn('+ Door', () => addO('door'))}${btn('+ Window', () => addO('window'))}${btn('+ Open doorway', () => addO('passage'))}${c.slope ? btn('+ Roof window', () => addO('roof')) : ''}</div>`;
}
function cornerPanel({ room, c, i }) {
  return `${back(room.name, { kind: 'room', room: room.id })}<h2>Corner ${i + 1}</h2>${num(c, 'x', 'Position X', 'cm', -1e5, 1e5)}${num(c, 'y', 'Position Y', 'cm', -1e5, 1e5)}
    <div class="btns">${room.c.length > 3 ? btn('Delete corner', del, 'danger') : ''}</div><p class="hint">Deleting a corner joins its two walls into one.</p>`;
}
function openingPanel({ room, i, o }) {
  return `${back('Wall ' + (i + 1), { kind: 'wall', room: room.id, i })}<h2>${opName(o)}</h2>${num(o, 'pos', 'Distance from wall start')}${num(o, 'w', 'Width', 'cm', 10, 2000)}
    ${num(o, 'h', o.type === 'roof' ? 'Length up the slope' : 'Height', 'cm', 10, 1000)}
    ${o.type === 'window' ? num(o, 'sill', 'Sill height', 'cm', 0, 1000) : o.type === 'roof' ? num(o, 'sill', 'Distance above knee wall', 'cm', 0, 1000) : ''}
    ${o.type === 'door' ? col(o, 'color', 'Door colour') : ''}<div class="btns">${btn('Delete', del, 'danger')}</div>
    ${o.type === 'roof' ? '' : '<p class="hint">Where two rooms share a wall, add the opening to both rooms.</p>'}`;
}
function furnPanel({ room, f }) {
  return `${back(room.name, { kind: 'room', room: room.id })}<h2>Furniture</h2>${txt(f, 'name', 'Name')}${num(f, 'w', 'Width', 'cm', 1, 2000)}${num(f, 'd', 'Depth', 'cm', 1, 2000)}${num(f, 'h', 'Height', 'cm', 1, 1000)}
    ${num(f, 'elev', 'Height above floor', 'cm', 0, 1000)}${num(f, 'rot', 'Rotation', '°', -360, 360)}${col(f, 'color', 'Colour')}
    <div class="btns">${btn('Rotate 90°', () => { f.rot = (f.rot + 90) % 360; done(); })}${btn('Duplicate', () => { const g = { ...f, id: uid(), x: f.x + 30, y: f.y + 30 }; room.furniture.push(g); select({ kind: 'furn', room: room.id, id: g.id }); commit(); })}${btn('Delete', del, 'danger')}</div>`;
}
function del() {
  const s = cur(); if (!s) return;
  const rs = { kind: 'room', room: s.room.id };
  if (sel.kind === 'corner' && s.room.c.length > 3) { s.room.c.splice(s.i, 1); select(rs); }
  else if (sel.kind === 'opening') { s.c.openings = s.c.openings.filter(o => o !== s.o); select({ kind: 'wall', room: s.room.id, i: s.i }); }
  else if (sel.kind === 'furn') { s.room.furniture = s.room.furniture.filter(f => f !== s.f); select(rs); }
  else return;
  commit();
}

// ───────────────────────── files ─────────────────────────
function serialize() { // drop uploaded images no surface uses any more
  const used = JSON.stringify(P.rooms);
  return { ...P, textures: Object.fromEntries(Object.entries(P.textures).filter(([id]) => used.includes(`"u:${id}"`))) };
}
const blank = () => ({ name: 'My house', rooms: [newRoom('Room 1', [[0, 0], [400, 0], [400, 300], [0, 300]])] });
function download(name, text, type) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const slug = () => P.name.trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'rooms';
// The shareable page is this very page with the project JSON written into its data block.
function shareHTML() {
  const i = SRC.indexOf(MARK) + MARK.length, j = SRC.indexOf('</script>', i);
  return SRC.slice(0, i) + JSON.stringify(serialize()).replace(/</g, '\\u003c') + SRC.slice(j);
}
async function openFile(file) {
  try {
    let t = await file.text();
    if (t.trimStart().startsWith('<')) { // an exported page: pull the project back out
      const i = t.indexOf(MARK); if (i < 0) throw 0;
      t = t.slice(i + MARK.length, t.indexOf('</script>', i));
    }
    await fresh(JSON.parse(t));
  } catch (e) { alert(e?.status ? e.message : 'Could not open that file. Choose a project .json or a shareable .html made with this tool.'); }
}

// ───────────────────────── account & sync ─────────────────────────
// Optional. Needs server.mjs; opened as a file or from plain static hosting, /api/me fails and all of this stays hidden.
// The open project is either the local draft (localStorage) or one kept on the server: `cloud` = { id, key, rev, role, keys }.
// Own projects open at #p=<id> (needs the session cookie), share links are #p=<id>.<key>. The key travels in the
// fragment and a request header, never in a URL the server or a proxy would log.
let server = false, user = null, cloud = null, quiet = false, unsaved = false, saving = false, inflight = Promise.resolve();
const dlg = $('#dlg'), loginDlg = $('#login');
const status = t => $('#sync').textContent = t;
const linkOf = s => /^#p=([\w-]+)(?:\.([\w-]+))?$/.exec(s || '')?.slice(1);

async function api(method, path, body, key = cloud?.key) {
  let r;
  try { r = await fetch('/api/' + path, { method, headers: { ...(body && { 'Content-Type': 'application/json' }), ...(key && { 'X-Share-Key': key }) }, body: body && JSON.stringify(body) }); }
  catch { throw new Error('No connection to the server. Check your network and try again.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || (r.status === 413 ? 'That project is too large to save online. Use smaller or fewer images.' : 'Something went wrong. Try again.')), j, { status: r.status });
  return j;
}

function attach(c) { // call after loading: c describes the server project now open, null means the local draft
  cloud = c; unsaved = false; clearTimeout(saveT);
  if (c || location.hash) history.replaceState(null, '', c ? '#p=' + c.id + (c.key ? '.' + c.key : '') : location.pathname + location.search);
  if (c?.role === 'owner') try { localStorage.setItem(LAST, '#p=' + c.id); } catch { /* next visit starts on the local draft */ }
  setViewing(c?.role === 'view');
  document.title = c ? P.name + ' – Room Sketch' : 'Room Sketch';
  status(!c ? '' : c.role === 'view' ? 'View only' : 'Saved');
  account();
}
function account() { // header follows the sign-in state and what is open
  for (const b of [$('#acct'), $('[data-m=acct]')]) { b.hidden = !server; b.textContent = user ? 'My projects' : 'Sign in'; } // header on desktop, File menu on phones
  $('[data-m=link]').hidden = !server || !!cloud && cloud.role !== 'owner';
}

// Saves run one at a time. The server refuses a save based on an outdated revision (409) instead of overwriting.
const save = () => inflight = inflight.then(push);
const flush = () => { clearTimeout(saveT); return save(); };
async function push() {
  const c = cloud; let failed = false;
  if (!c || !unsaved) return;
  unsaved = false; saving = true;
  try { c.rev = (await api('PUT', 'projects/' + c.id, { rev: c.rev, data: serialize() }, c.key)).rev; }
  catch (e) {
    saving = false;
    if (cloud !== c) return;
    if (e.status === 409) {
      if (confirm('This project was changed somewhere else in the meantime.\n\nOK: load that newer version (your latest changes here are dropped)\nCancel: keep this version and overwrite the other')) return void openCloud(c.id, c.key).catch(e => alert(e.message));
      c.rev = e.rev; unsaved = true;
    } else if (e.status && e.status < 500 && e.status !== 429) return status(e.status === 413 ? 'Not saved: too large' : 'Not saved: no access'); // File → Save project still works
    else failed = unsaved = true;
  }
  saving = false;
  if (cloud !== c) return;
  if (unsaved) { clearTimeout(saveT); saveT = setTimeout(save, failed ? 5000 : 300); }
  status(failed ? 'Not saved, retrying…' : unsaved ? 'Saving…' : 'Saved');
}
addEventListener('beforeunload', e => { if (unsaved || saving) e.preventDefault(); });

async function loadQuiet(p) { quiet = true; try { await load(p); } finally { quiet = false; } } // load without saving it back
async function openCloud(id, key) {
  await flush();
  const { data, ...c } = await api('GET', 'projects/' + id, null, key || '');
  await loadQuiet(data);
  attach({ id, key, ...c });
}
const draft = () => { try { return JSON.parse(stored(KEY)); } catch { return null; } };
async function fresh(p) { // New project / opened file: a new project in the account when signed in, otherwise it replaces the local draft
  if (user) return openCloud((await api('POST', 'projects', { data: normalize(p) })).id);
  await flush(); attach(null); await load(p);
}
async function toAccount() { // put the open project (local draft, opened share link) into the signed-in account
  const c = await api('POST', 'projects', { data: serialize() });
  if (!cloud && !embedded) forget(KEY); // moved, not copied
  attach(c);
}

// Coming back to the tab: pick up changes made on another device or by someone with the edit link.
document.addEventListener('visibilitychange', async () => {
  const c = cloud;
  if (document.hidden || !c || unsaved || saving) return;
  try {
    const r = await api('GET', `projects/${c.id}?rev=${c.rev}`, null, c.key || '');
    if (!r.data || cloud !== c || unsaved) return;
    await loadQuiet(r.data); c.rev = r.rev; pv.fit = camFit = true; // keep the current view
  } catch { /* offline or access gone: the next save says so */ }
});
addEventListener('hashchange', () => { const l = linkOf(location.hash); if (l) openCloud(...l).catch(e => alert(e.message)); }); // a link pasted into the open tab

// dialogs
document.addEventListener('click', e => e.target.closest('[data-close]')?.closest('dialog').close());
function dialog(...kids) {
  dlg.replaceChildren(...kids, el('div', { className: 'btns' }, el('button', { textContent: 'Close', onclick: () => dlg.close() })));
  if (!dlg.open) dlg.showModal();
}
const guard = fn => async () => { try { await fn(); } catch (e) { alert(e.message); } };
const showLogin = () => { loginDlg.querySelector('.err').textContent = ''; loginDlg.showModal(); };
loginDlg.addEventListener('submit', async e => {
  e.preventDefault();
  try {
    user = (await api('POST', e.submitter?.value === 'signup' ? 'signup' : 'login', Object.fromEntries(new FormData(e.target)))).name;
    e.target.reset(); loginDlg.close(); account(); projectsDialog();
  } catch (err) { loginDlg.querySelector('.err').textContent = err.message; }
});

async function projectsDialog() {
  let list;
  try { list = await api('GET', 'projects'); }
  catch (e) { if (e.status !== 401) return alert(e.message); user = null; account(); return showLogin(); } // session ran out
  const own = cloud?.role === 'owner';
  dialog(el('h2', { textContent: 'My projects' }),
    el('p', { className: 'hint', textContent: list.length ? 'Kept in your account. Open them on any device by signing in.' : 'Nothing in your account yet.' }),
    ...list.map(p => el('div', { className: 'line' },
      el('button', { textContent: p.name + (own && cloud.id === p.id ? ' (open)' : ''), title: 'Open · last changed ' + new Date(p.updated).toLocaleString(), onclick: guard(async () => { await openCloud(p.id); dlg.close(); }) }),
      el('button', { className: 'danger', textContent: 'Delete', onclick: guard(async () => {
        if (!confirm(`Delete “${p.name}” for good? Links you shared to it stop working.`)) return;
        await api('DELETE', 'projects/' + p.id);
        if (cloud?.id === p.id) { forget(LAST); attach(null); await load(draft() || demo()); }
        projectsDialog();
      }) }))),
    el('div', { className: 'btns' },
      own ? '' : el('button', { className: 'primary', textContent: cloud ? 'Save a copy of the open project here' : 'Move the open project to my account', onclick: guard(async () => { await toAccount(); projectsDialog(); }) }),
      el('button', { textContent: 'New project', onclick: guard(async () => { await fresh(blank()); dlg.close(); }) })),
    el('p', { className: 'meta' }, `Signed in as ${user} · `, el('button', { className: 'back', textContent: 'Sign out', onclick: guard(async () => {
      await flush(); await api('POST', 'logout');
      forget(LAST);
      location.replace(location.pathname);
    }) })));
}

async function share() {
  if (!user) return showLogin();
  if (cloud?.role !== 'owner') await toAccount();
  const c = cloud;
  const row = (label, key) => {
    const inp = el('input', { readOnly: true, value: `${location.origin}${location.pathname}#p=${c.id}.${key}`, onfocus: () => inp.select() });
    return el('label', {}, label, el('span', { className: 'line' }, inp, el('button', { textContent: 'Copy', onclick: async e => {
      try { await navigator.clipboard.writeText(inp.value); e.target.textContent = 'Copied'; } catch { inp.select(); } // no clipboard access: selected, ready for Ctrl/Cmd+C
    } })));
  };
  dialog(el('h2', { textContent: `Share “${P.name}”` }),
    el('p', { className: 'hint', textContent: 'Anyone who has a link can open this project. They do not need an account.' }),
    row('Link to view', c.keys.view), row('Link to view and edit', c.keys.edit),
    el('p', { className: 'hint', textContent: 'To stop sharing, make new links: the old ones stop working for everyone.' }),
    el('button', { className: 'danger', textContent: 'Make new links', onclick: guard(async () => {
      if (confirm('The current links stop working for everyone you sent them to. Continue?')) { c.keys = await api('POST', `projects/${c.id}/keys`); share(); }
    }) }));
}

// ───────────────────────── toolbar ─────────────────────────
function modeButtons() {
  document.querySelectorAll('[data-mode]').forEach(b => b.setAttribute('aria-pressed', (b.dataset.mode === 'walk') === walk.on));
  document.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tab === document.body.dataset.tab));
  $('#dims').setAttribute('aria-pressed', showDims);
}
$('header').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.mode) setMode(b.dataset.mode === 'walk');
  if (b.dataset.tab) { document.body.dataset.tab = b.dataset.tab; dirty = true; }
  if (b.id === 'undo') undo(-1);
  if (b.id === 'redo') undo(1);
  if (b.id === 'dims') { showDims = !showDims; dirty = true; }
  if (b.id === 'edit') setViewing(false);
  if (b.id === 'acct' || b.dataset.m === 'acct') user ? projectsDialog() : showLogin();
  const m = b.dataset.m;
  if (m) $('#menu').open = false;
  if (m === 'new' && (user || confirm('Start a new, empty project? The current one will be replaced — save it first if you want to keep it.'))) guard(() => fresh(blank()))();
  if (m === 'link') guard(share)();
  if (m === 'open') chooseFile('.json,.html,application/json,text/html', openFile);
  if (m === 'save') download(slug() + '.json', JSON.stringify(serialize()), 'application/json');
  if (m === 'share') download(slug() + '.html', shareHTML(), 'text/html');
  if (m === 'fit') { pv.fit = false; if (walk.on) setMode(false); fit3D(); dirty = true; }
  modeButtons();
});
addEventListener('keydown', e => {
  if (e.target.closest('input,select,textarea,dialog')) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); return undo(e.shiftKey ? 1 : -1); }
  if ((k === 'delete' || k === 'backspace') && !viewing) return del();
  keys[k] = true;
  if (walk.on && k.startsWith('arrow')) e.preventDefault();
});
addEventListener('keyup', e => keys[e.key.toLowerCase()] = false);
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });

// ───────────────────────── start ─────────────────────────
let embedded = null;
try { embedded = JSON.parse($('#project-data').textContent); } catch { /* damaged share file: fall through */ }
(async () => {
  setViewing(!!embedded);
  const online = !embedded && location.protocol.startsWith('http');
  // A link in the address bar wins; otherwise reopen the account project this browser had open last.
  const link = online && (linkOf(location.hash) || linkOf(stored(LAST)));
  let open = false;
  if (link) try { await openCloud(...link); open = true; } catch (e) {
    if (location.hash) { alert(e.message); history.replaceState(null, '', location.pathname + location.search); }
    if (e.status) forget(LAST);
  }
  if (!open) try { await load(embedded || draft() || demo()); } catch { embedded = null; setViewing(false); await load(demo()); }
  if (viewing) document.title = P.name + ' – Room Sketch';
  modeButtons(); resize(); requestAnimationFrame(frame);
  if (online) api('GET', 'me').then(r => { server = true; user = r.name; account(); }, () => { /* no server: local-only tool */ });
  if (new URLSearchParams(location.search).has('debug')) window.__rs = { get P() { return P; }, get sel() { return sel; }, select, shareHTML, serialize, load, camera, setMode, walk };
})();
