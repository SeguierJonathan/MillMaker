// « Drop cutter » exact : hauteur la plus basse de la pointe de l'outil au-dessus d'un point (x, y)
// sans entrer dans les triangles d'un maillage. Sert aux finitions (parallèle, Z constant) et au contournage.
//
// Outil de révolution décrit par son profil f(d) (hauteur au-dessus de la pointe à la distance d de l'axe),
// convexe et croissant : plate, boule, torique, conique. Pour chaque triangle, on prend le plus haut des
// contacts possibles : sur un sommet, sur une arête (recherche dorée : la fonction est concave), sur la face.
import { toolShape, EMPTY } from './heightmap.js';

/** Profil d'outil agrandi de `allow` (surépaisseur) : la pointe remonte d'autant. */
function profile(tool, allow) {
  const a = Math.max(0, allow);
  const R = tool.d / 2;
  if (tool.type === 'vbit' || tool.type === 'drill') {
    const { f } = toolShape(tool);
    return { R, f, lift: a, cone: true, k: f(1) }; // surépaisseur : simple décalage vertical
  }
  const r0 = tool.type === 'ball' ? R : tool.type === 'bull' ? Math.min(R, Math.max(0, tool.r || 0)) : 0;
  const c = R - r0, r = r0 + a;
  return {
    R: c + r, c, r, lift: a,
    f: (d) => (d <= c ? 0 : r - Math.sqrt(Math.max(0, r * r - (d - c) * (d - c)))),
  };
}

/**
 * meshes : [{ positions, indices }] dans le même repère que les requêtes.
 * Retourne { drop(x, y, floor) } ; floor : valeur si rien n'est à portée.
 */
export function createDropCutter(meshes, tool, allow = 0) {
  const P = profile(tool, allow);
  const { R, f } = P;
  // Triangles à plat : sommets, boîte XY, plan z = a + gx·x + gy·y
  let n = 0;
  for (const m of meshes) n += m.indices.length / 3;
  const T = new Float64Array(n * 9);
  const box = new Float64Array(n * 4);
  const plane = new Float64Array(n * 4); // a, gx, gy, det (0 : triangle vertical)
  let t = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const m of meshes) {
    const p = m.positions, I = m.indices;
    for (let k = 0; k < I.length; k += 3, t++) {
      for (let v = 0; v < 3; v++) { const s = I[k + v] * 3; T[t * 9 + v * 3] = p[s]; T[t * 9 + v * 3 + 1] = p[s + 1]; T[t * 9 + v * 3 + 2] = p[s + 2]; }
      const o = t * 9;
      const ax = T[o], ay = T[o + 1], az = T[o + 2], bx = T[o + 3], by = T[o + 4], bz = T[o + 5], cx = T[o + 6], cy = T[o + 7], cz = T[o + 8];
      box[t * 4] = Math.min(ax, bx, cx); box[t * 4 + 1] = Math.min(ay, by, cy);
      box[t * 4 + 2] = Math.max(ax, bx, cx); box[t * 4 + 3] = Math.max(ay, by, cy);
      minX = Math.min(minX, box[t * 4]); minY = Math.min(minY, box[t * 4 + 1]);
      maxX = Math.max(maxX, box[t * 4 + 2]); maxY = Math.max(maxY, box[t * 4 + 3]);
      const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(det) > 1e-12) {
        const gx = ((bz - az) * (cy - ay) - (cz - az) * (by - ay)) / det;
        const gy = ((cz - az) * (bx - ax) - (bz - az) * (cx - ax)) / det;
        plane[t * 4] = az - gx * ax - gy * ay; plane[t * 4 + 1] = gx; plane[t * 4 + 2] = gy; plane[t * 4 + 3] = det;
      }
    }
  }
  // Index spatial : cases de taille ~ R
  const bs = Math.max(0.5, R);
  const bnx = Math.max(1, Math.ceil((maxX - minX) / bs) + 1), bny = Math.max(1, Math.ceil((maxY - minY) / bs) + 1);
  const bins = Array.from({ length: bnx * bny }, () => []);
  for (let k = 0; k < n; k++) {
    const i0 = Math.floor((box[k * 4] - minX) / bs), i1 = Math.floor((box[k * 4 + 2] - minX) / bs);
    const j0 = Math.floor((box[k * 4 + 1] - minY) / bs), j1 = Math.floor((box[k * 4 + 3] - minY) / bs);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) bins[j * bnx + i].push(k);
  }
  const binArr = bins.map((b) => Int32Array.from(b));
  const seen = new Int32Array(n);
  let stamp = 0;

  // Optimum sur un plan de pente G : distance à l'axe du point de contact
  const sOpt = P.cone
    ? (G) => (G > P.k ? R : 0)
    : (G) => (G <= 1e-12 ? 0 : P.r > 0 ? P.c + (P.r * G) / Math.sqrt(1 + G * G) : P.c);
  const inTri = (o, x, y) => {
    const ax = T[o], ay = T[o + 1], bx = T[o + 3], by = T[o + 4], cx = T[o + 6], cy = T[o + 7];
    const d1 = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    const d2 = (cx - bx) * (y - by) - (cy - by) * (x - bx);
    const d3 = (ax - cx) * (y - cy) - (ay - cy) * (x - cx);
    const e = -1e-9;
    return (d1 >= e && d2 >= e && d3 >= e) || (d1 <= -e && d2 <= -e && d3 <= -e);
  };
  const GR = (Math.sqrt(5) - 1) / 2;
  // Contact sur une arête : max de z(t) - f(dist) sur la partie à portée (fonction concave)
  const edge = (x, y, x1, y1, z1, x2, y2, z2, best) => {
    const ex = x2 - x1, ey = y2 - y1, L2 = ex * ex + ey * ey;
    if (L2 < 1e-14) return best;
    if (Math.max(z1, z2) <= best) return best;
    const L = Math.sqrt(L2), ux = ex / L, uy = ey / L;
    const tf = (x - x1) * ux + (y - y1) * uy;
    const dp = Math.abs((x - x1) * uy - (y - y1) * ux);
    if (dp >= R) return best;
    const h = Math.sqrt(R * R - dp * dp);
    let lo = Math.max(0, tf - h), hi = Math.min(L, tf + h);
    if (lo > hi) return best;
    const m = (z2 - z1) / L;
    const g = (s) => z1 + m * s - f(Math.min(R, Math.hypot(s - tf, dp)));
    let a = lo, b = hi;
    let c1 = b - GR * (b - a), c2 = a + GR * (b - a), g1 = g(c1), g2 = g(c2);
    for (let it = 0; it < 28 && b - a > 1e-5; it++) {
      if (g1 < g2) { a = c1; c1 = c2; g1 = g2; c2 = a + GR * (b - a); g2 = g(c2); }
      else { b = c2; c2 = c1; g2 = g1; c1 = b - GR * (b - a); g1 = g(c1); }
    }
    return Math.max(best, g1, g2, g(lo), g(hi));
  };

  function drop(x, y, floor = EMPTY) {
    let best = floor;
    const i0 = Math.max(0, Math.floor((x - R - minX) / bs)), i1 = Math.min(bnx - 1, Math.floor((x + R - minX) / bs));
    const j0 = Math.max(0, Math.floor((y - R - minY) / bs)), j1 = Math.min(bny - 1, Math.floor((y + R - minY) / bs));
    if (i0 > i1 || j0 > j1) return best;
    stamp++;
    const R2 = R * R;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const list = binArr[j * bnx + i];
      for (let q = 0; q < list.length; q++) {
        const k = list[q];
        if (seen[k] === stamp) continue;
        seen[k] = stamp;
        const b4 = k * 4;
        if (box[b4] > x + R || box[b4 + 2] < x - R || box[b4 + 1] > y + R || box[b4 + 3] < y - R) continue;
        const o = k * 9;
        // Triangle entièrement plus bas que le meilleur contact : inutile
        if (Math.max(T[o + 2], T[o + 5], T[o + 8]) <= best) continue;
        // Sommets
        for (let v = 0; v < 9; v += 3) {
          const dx = T[o + v] - x, dy = T[o + v + 1] - y, d2 = dx * dx + dy * dy;
          if (d2 < R2) { const z = T[o + v + 2] - f(Math.sqrt(d2)); if (z > best) best = z; }
        }
        // Face
        if (plane[b4 + 3] !== 0) {
          const gx = plane[b4 + 1], gy = plane[b4 + 2], G = Math.hypot(gx, gy);
          const s = Math.min(R, sOpt(G));
          const qx = G > 1e-12 ? x + (gx / G) * s : x, qy = G > 1e-12 ? y + (gy / G) * s : y;
          if (inTri(o, qx, qy)) {
            const z = plane[b4] + gx * qx + gy * qy - f(s);
            if (z > best) best = z;
          }
        }
        // Arêtes
        best = edge(x, y, T[o], T[o + 1], T[o + 2], T[o + 3], T[o + 4], T[o + 5], best);
        best = edge(x, y, T[o + 3], T[o + 4], T[o + 5], T[o + 6], T[o + 7], T[o + 8], best);
        best = edge(x, y, T[o + 6], T[o + 7], T[o + 8], T[o], T[o + 1], T[o + 2], best);
      }
    }
    return best > EMPTY / 2 ? best + P.lift : best;
  }
  return { drop, R };
}

/** Boîte → maillage (12 triangles). */
export function boxMesh(min, max) {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const positions = new Float64Array([x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1]);
  const indices = new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]);
  return { positions, indices };
}
