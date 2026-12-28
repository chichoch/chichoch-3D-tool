// Pure room geometry. All lengths in cm, plan coordinates [x, y].
// A room's ceiling is the lower envelope of planes: one flat plane at room.height
// plus one rising plane per slanted wall (knee height + pitch).
import { ShapeUtils, Vector2 } from 'three';

export const area = pts => pts.reduce((a, p, i) => {
  const q = pts[(i + 1) % pts.length];
  return a + p[0] * q[1] - q[0] * p[1];
}, 0) / 2;

// Each plane: height(x, y) = a + bx*x + by*y. wall = -1 for the flat ceiling.
export function planes(room) {
  const c = room.c, n = c.length, pts = c.map(p => [p.x, p.y]), s = area(pts) < 0 ? -1 : 1;
  const out = [{ wall: -1, a: room.height, bx: 0, by: 0 }];
  c.forEach((cn, i) => {
    if (!cn.slope) return;
    const A = pts[i], B = pts[(i + 1) % n], L = Math.hypot(B[0] - A[0], B[1] - A[1]);
    if (L < 1) return;
    const ux = (B[0] - A[0]) / L, uy = (B[1] - A[1]) / L, nx = -uy * s, ny = ux * s; // n = inward normal
    const r = cn.slope.pitch * Math.PI / 180, k = Math.tan(r);
    out.push({ wall: i, a: cn.slope.knee - k * (nx * A[0] + ny * A[1]), bx: k * nx, by: k * ny, ux, uy, nx, ny, cos: Math.cos(r), sin: Math.sin(r) });
  });
  return out;
}

// Keep the part of a convex polygon where g(p) <= 0.
function clip(poly, g) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length], a = g(p), b = g(q);
    if (a <= 0) out.push(p);
    if ((a < 0 && b > 0) || (a > 0 && b < 0)) {
      const t = a / (a - b);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

// Returns { planes, polys } where polys[k] are the convex plan polygons on which plane k is lowest.
export function ceiling(room) {
  const pl = planes(room), pts = room.c.map(p => [p.x, p.y]);
  const tris = ShapeUtils.triangulateShape(pts.map(p => new Vector2(p[0], p[1])), []);
  const polys = pl.map(() => []);
  for (const t of tris) pl.forEach((P, k) => {
    let poly = t.map(i => pts[i]);
    for (let j = 0; j < pl.length && poly.length > 2; j++) {
      if (j === k) continue;
      const Q = pl[j], e = j < k ? 1e-7 : 0; // tie-break identical planes
      poly = clip(poly, p => P.a - Q.a + (P.bx - Q.bx) * p[0] + (P.by - Q.by) * p[1] + e);
    }
    if (poly.length > 2) polys[k].push(poly);
  });
  return { planes: pl, polys };
}

// Top edge of wall i as [[distance along wall, height], ...].
export function wallProfile(pts, i, pl) {
  const A = pts[i], B = pts[(i + 1) % pts.length], L = Math.hypot(B[0] - A[0], B[1] - A[1]);
  const fA = pl.map(p => p.a + p.bx * A[0] + p.by * A[1]), fB = pl.map(p => p.a + p.bx * B[0] + p.by * B[1]);
  const ts = [0, 1];
  for (let j = 0; j < pl.length; j++) for (let l = j + 1; l < pl.length; l++) {
    const dA = fA[j] - fA[l], dB = fB[j] - fB[l];
    if (dA * dB < 0) ts.push(dA / (dA - dB));
  }
  return [...new Set(ts)].sort((a, b) => a - b)
    .map(t => [t * L, Math.max(1, Math.min(...fA.map((a, j) => a + (fB[j] - a) * t)))]);
}

export function profileAt(prof, u) {
  for (let i = 1; i < prof.length; i++) if (u <= prof[i][0]) {
    const [u0, h0] = prof[i - 1], [u1, h1] = prof[i];
    return h0 + (h1 - h0) * (u - u0) / (u1 - u0 || 1);
  }
  return prof[prof.length - 1][1];
}
