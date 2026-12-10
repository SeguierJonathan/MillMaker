// Cartes de hauteur (vue de dessus) : base de tous les calculs d'usinage 3 axes.
//
// Grille : { x0, y0, res, nx, ny, data: Float32Array } ; la case (i, j) a son centre en
// (x0 + (i + 0.5)·res, y0 + (j + 0.5)·res). EMPTY = rien (ni pièce ni fixation) à cet endroit.
//
// - rasterizeTop : hauteur maximale d'un maillage dans chaque case (dessus de la pièce vue d'en haut) ;
// - envelope : hauteur la plus basse possible de la pointe de l'outil sans entrer dans la matière
//   (dilatation de la carte par la forme de l'outil, « drop cutter » sur grille) ;
// - contours : lignes de niveau (marching squares) d'un champ, pour les contournages et le Z constant.

export const EMPTY = -1e9;

export function makeGrid(x0, y0, x1, y1, res) {
  const nx = Math.max(2, Math.ceil((x1 - x0) / res));
  const ny = Math.max(2, Math.ceil((y1 - y0) / res));
  const data = new Float32Array(nx * ny).fill(EMPTY);
  return { x0, y0, res, nx, ny, data };
}

export const cx = (g, i) => g.x0 + (i + 0.5) * g.res;
export const cy = (g, j) => g.y0 + (j + 0.5) * g.res;

/** Valeur de la grille au point (x, y) (case la plus proche ; EMPTY hors de la grille). */
export function sample(g, x, y) {
  const i = Math.floor((x - g.x0) / g.res), j = Math.floor((y - g.y0) / g.res);
  if (i < 0 || j < 0 || i >= g.nx || j >= g.ny) return EMPTY;
  return g.data[j * g.nx + i];
}

/** Valeur interpolée (bilinéaire) ; les cases vides comptent comme `empty`. */
export function sampleLinear(g, x, y, empty = EMPTY) {
  const fx = (x - g.x0) / g.res - 0.5, fy = (y - g.y0) / g.res - 0.5;
  const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
  const at = (a, b) => {
    if (a < 0 || b < 0 || a >= g.nx || b >= g.ny) return empty;
    const z = g.data[b * g.nx + a];
    return z <= EMPTY / 2 ? empty : z;
  };
  return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
}

/**
 * Dessus d'un maillage (positions en mm, repère du brut) dans la grille (max avec l'existant).
 * conservative : hauteur maxi sur toute la case (et pas seulement en son centre), pour que l'outil
 * ne morde jamais la pièce entre deux centres de case ; sinon hauteur exacte au centre.
 */
export function rasterizeTop(mesh, g, conservative = true) {
  const P = mesh.positions, I = mesh.indices, { x0, y0, res, nx, ny, data } = g;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ax = P[a], ay = P[a + 1], az = P[a + 2];
    const bx = P[b], by = P[b + 1], bz = P[b + 2];
    const qx = P[c], qy = P[c + 1], qz = P[c + 2];
    const det = (by - qy) * (ax - qx) + (qx - bx) * (ay - qy);
    const half = conservative ? res * 0.5 : 0;
    // Triangle vertical : on garde quand même ses arêtes (parois fines vues de dessus)
    if (Math.abs(det) < 1e-12) { if (!conservative) continue; edgeTop(g, ax, ay, az, bx, by, bz, conservative); edgeTop(g, bx, by, bz, qx, qy, qz, conservative); continue; }
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx, qx) - half - x0) / res - 0.5));
    const i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx, qx) + half - x0) / res - 0.5));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by, qy) - half - y0) / res - 0.5));
    const j1 = Math.min(ny - 1, Math.ceil((Math.max(ay, by, qy) + half - y0) / res - 0.5));
    // Tolérances : la case touche le triangle si son centre est à moins d'une demi-case de chaque arête
    const ad = Math.abs(det);
    const e1 = 1e-9 + (half * (Math.abs(bx - qx) + Math.abs(by - qy))) / ad;
    const e2 = 1e-9 + (half * (Math.abs(qx - ax) + Math.abs(qy - ay))) / ad;
    const e3 = 1e-9 + (half * (Math.abs(ax - bx) + Math.abs(ay - by))) / ad;
    // Pente du plan : la hauteur peut monter de (|gx| + |gy|) · demi-case dans la case
    const gx = ((by - qy) * az + (qy - ay) * bz + (ay - by) * qz) / det;
    const gy = ((qx - bx) * az + (ax - qx) * bz + (bx - ax) * qz) / det;
    const rise = half * (Math.abs(gx) + Math.abs(gy));
    const zTop = Math.max(az, bz, qz);
    for (let j = j0; j <= j1; j++) {
      const y = y0 + (j + 0.5) * res;
      for (let i = i0; i <= i1; i++) {
        const x = x0 + (i + 0.5) * res;
        const l1 = ((by - qy) * (x - qx) + (qx - bx) * (y - qy)) / det;
        const l2 = ((qy - ay) * (x - qx) + (ax - qx) * (y - qy)) / det;
        const l3 = 1 - l1 - l2;
        if (l1 < -e1 || l2 < -e2 || l3 < -e3) continue;
        const z = Math.min(zTop, l1 * az + l2 * bz + l3 * qz + rise);
        const k = j * nx + i;
        if (z > data[k]) data[k] = z;
      }
    }
  }
  // Petits triangles (plus petits qu'une case) : leurs sommets comptent aussi
  if (conservative) for (let v = 0; v < P.length; v += 3) {
    const i = Math.floor((P[v] - x0) / res), j = Math.floor((P[v + 1] - y0) / res);
    if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
    const k = j * nx + i;
    if (P[v + 2] > data[k]) data[k] = P[v + 2];
  }
  return g;
}

function edgeTop(g, ax, ay, az, bx, by, bz, conservative) {
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (g.res * 0.5)));
  const zm = Math.max(az, bz);
  for (let s = 0; s <= n; s++) {
    const u = s / n, x = ax + (bx - ax) * u, y = ay + (by - ay) * u;
    const z = conservative ? Math.min(zm, az + (bz - az) * u + Math.abs(bz - az) / n) : az + (bz - az) * u;
    const i = Math.floor((x - g.x0) / g.res), j = Math.floor((y - g.y0) / g.res);
    if (i < 0 || j < 0 || i >= g.nx || j >= g.ny) continue;
    const k = j * g.nx + i;
    if (z > g.data[k]) g.data[k] = z;
  }
}

/** Boîte pleine (fixation) : dessus à z1 sur le rectangle [x0,x1]×[y0,y1]. */
export function rasterizeBox(g, bx0, by0, bx1, by1, z1) {
  const i0 = Math.max(0, Math.floor((bx0 - g.x0) / g.res)), i1 = Math.min(g.nx - 1, Math.floor((bx1 - g.x0) / g.res));
  const j0 = Math.max(0, Math.floor((by0 - g.y0) / g.res)), j1 = Math.min(g.ny - 1, Math.floor((by1 - g.y0) / g.res));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const k = j * g.nx + i;
    if (z1 > g.data[k]) g.data[k] = z1;
  }
}

/**
 * Forme de l'outil : hauteur de sa surface au-dessus de la pointe, à la distance d de l'axe.
 * flat : plate ; ball : hémisphérique ; bull : torique (rayon de coin r) ; vbit / drill : conique.
 */
export function toolShape(tool) {
  const R = tool.d / 2;
  switch (tool.type) {
    case 'ball': return { R, f: (d) => R - Math.sqrt(Math.max(0, R * R - d * d)) };
    case 'bull': {
      const r = Math.min(R, Math.max(0, tool.r || 0)), c = R - r;
      return { R, f: (d) => (d <= c ? 0 : r - Math.sqrt(Math.max(0, r * r - (d - c) * (d - c)))) };
    }
    case 'vbit': case 'drill': {
      const half = ((tool.angle || (tool.type === 'drill' ? 118 : 90)) / 2) * Math.PI / 180;
      const k = 1 / Math.tan(half);
      return { R, f: (d) => d * k };
    }
    default: return { R, f: () => 0 };
  }
}

/**
 * Enveloppe de l'outil : pour chaque case, z le plus bas de la pointe sans toucher la carte H
 * (agrandie de `allow` mm). Les cases sans rien autour valent `floor`.
 */
export function envelope(H, tool, allow = 0, floor = EMPTY) {
  const { R, f } = toolShape({ ...tool, d: tool.d + 2 * Math.max(0, allow) });
  const { nx, ny, res, data } = H;
  const out = new Float32Array(nx * ny);
  const rc = Math.max(0, Math.ceil(R / res + 0.5));
  // Noyau : décalages et hauteur de la forme de l'outil au point de la case le plus proche de l'axe
  // (une case est un carré plein : l'outil ne doit toucher aucun de ses points)
  const ki = [], kj = [], kf = [];
  for (let dj = -rc; dj <= rc; dj++) for (let di = -rc; di <= rc; di++) {
    const d = Math.hypot(Math.max(0, Math.abs(di) - 0.5), Math.max(0, Math.abs(dj) - 0.5)) * res;
    if (d >= R - 1e-9) continue;
    ki.push(di); kj.push(dj); kf.push(f(d));
  }
  const K = ki.length;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      let best = floor;
      for (let k = 0; k < K; k++) {
        const a = i + ki[k], b = j + kj[k];
        if (a < 0 || b < 0 || a >= nx || b >= ny) continue;
        const z = data[b * nx + a];
        if (z <= EMPTY / 2) continue;
        const v = z + Math.max(0, allow) - kf[k];
        if (v > best) best = v;
      }
      out[j * nx + i] = best;
    }
  }
  return { ...H, data: out };
}

/**
 * Enveloppe en un point quelconque (x, y) : même calcul qu'envelope, sans se limiter aux centres de case.
 * Sert à placer exactement les contours (Z constant, contournage).
 */
export function envelopeAt(H, tool, allow = 0, floor = EMPTY) {
  const { R, f } = toolShape({ ...tool, d: tool.d + 2 * Math.max(0, allow) });
  const { nx, ny, res, data, x0, y0 } = H;
  const up = Math.max(0, allow);
  return (x, y) => {
    let best = floor;
    const i0 = Math.max(0, Math.floor((x - R - x0) / res)), i1 = Math.min(nx - 1, Math.floor((x + R - x0) / res));
    const j0 = Math.max(0, Math.floor((y - R - y0) / res)), j1 = Math.min(ny - 1, Math.floor((y + R - y0) / res));
    for (let j = j0; j <= j1; j++) {
      const cy0 = y0 + j * res, dy = y < cy0 ? cy0 - y : y > cy0 + res ? y - cy0 - res : 0;
      for (let i = i0; i <= i1; i++) {
        const z = data[j * nx + i];
        if (z <= EMPTY / 2) continue;
        const cx0 = x0 + i * res, dx = x < cx0 ? cx0 - x : x > cx0 + res ? x - cx0 - res : 0;
        const d = Math.hypot(dx, dy);
        if (d >= R - 1e-9) continue;
        const v = z + up - f(d);
        if (v > best) best = v;
      }
    }
    return best;
  };
}

/** Point de la frontière entre a (dedans) et b (dehors) par dichotomie sur le prédicat inside(x, y). */
export function bisect(a, b, inside, steps = 10) {
  let p = a, q = b;
  for (let s = 0; s < steps; s++) {
    const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    if (inside(m.x, m.y)) p = m; else q = m;
  }
  return p;
}

/** Copie de grille avec une autre donnée. */
export const withData = (g, data) => ({ x0: g.x0, y0: g.y0, res: g.res, nx: g.nx, ny: g.ny, data });

/**
 * Lignes de niveau : frontière de la zone { inside(v) } d'une grille. Les bords de la grille comptent comme
 * « dehors » : toutes les lignes sont fermées. Retourne [[{x, y}…]] (boucles, premier point non répété),
 * parcourues avec la zone « dedans » à droite.
 * level : interpolation sur les arêtes (champ continu) ; sans level, frontière au milieu des cases.
 * refine(dedans, dehors) : place lui-même le point sur l'arête (par exemple par dichotomie).
 */
export function contours(g, inside, level = null, refine = null) {
  const { nx, ny, data } = g;
  const W = nx + 2, Hh = ny + 2;
  // Champ bordé : valeur et appartenance
  const val = (i, j) => (i < 0 || j < 0 || i >= nx || j >= ny ? null : data[j * nx + i]);
  const ins = new Uint8Array(W * Hh);
  for (let j = -1; j <= ny; j++) for (let i = -1; i <= nx; i++) {
    const v = val(i, j);
    ins[(j + 1) * W + (i + 1)] = v !== null && inside(v) ? 1 : 0;
  }
  const isIn = (i, j) => ins[(j + 1) * W + (i + 1)];
  // Point sur l'arête entre deux centres de case (interpolé si level)
  const pt = (i1, j1, i2, j2) => {
    if (refine) {
      const a = { x: g.x0 + (i1 + 0.5) * g.res, y: g.y0 + (j1 + 0.5) * g.res }, b = { x: g.x0 + (i2 + 0.5) * g.res, y: g.y0 + (j2 + 0.5) * g.res };
      const inA = isIn(i1, j1);
      // Hors de la grille : on reste sur le centre de la case intérieure
      if (val(i1, j1) === null) return b;
      if (val(i2, j2) === null) return a;
      return inA ? refine(a, b) : refine(b, a);
    }
    let u = 0.5;
    if (level !== null) {
      const a = val(i1, j1), b = val(i2, j2);
      if (a !== null && b !== null && a !== b) u = Math.min(1, Math.max(0, (level - a) / (b - a)));
    }
    return { x: g.x0 + (i1 + 0.5 + (i2 - i1) * u) * g.res, y: g.y0 + (j1 + 0.5 + (j2 - j1) * u) * g.res };
  };
  // Clés d'arêtes du réseau des centres (cellules duales de (i, j) à (i+1, j+1), i et j de -1 à n-1)
  const hKey = (i, j) => ((j + 1) * W + (i + 1)) * 2;      // arête de (i,j) à (i+1,j)
  const vKey = (i, j) => ((j + 1) * W + (i + 1)) * 2 + 1;  // arête de (i,j) à (i,j+1)
  const pts = new Map();
  const point = (key) => {
    if (pts.has(key)) return pts.get(key);
    const c = Math.floor(key / 2), i = (c % W) - 1, j = Math.floor(c / W) - 1;
    const p = key % 2 === 0 ? pt(i, j, i + 1, j) : pt(i, j, i, j + 1);
    pts.set(key, p);
    return p;
  };
  // Segments orientés : la zone « dedans » toujours à droite du sens de parcours
  const next = new Map();
  const seg = (a, b) => { next.set(a, b); };
  for (let j = -1; j < ny; j++) {
    for (let i = -1; i < nx; i++) {
      const a = isIn(i, j), b = isIn(i + 1, j), c = isIn(i + 1, j + 1), d = isIn(i, j + 1);
      const code = a | (b << 1) | (c << 2) | (d << 3);
      if (code === 0 || code === 15) continue;
      const S = hKey(i, j), E = vKey(i + 1, j), N = hKey(i, j + 1), Wk = vKey(i, j);
      switch (code) {
        case 1: seg(Wk, S); break;
        case 2: seg(S, E); break;
        case 3: seg(Wk, E); break;
        case 4: seg(E, N); break;
        case 5: { // diagonale : selon le centre
          const mid = level !== null ? avg4(val, i, j) : 1;
          if (level !== null ? inside(mid) : true) { seg(Wk, N); seg(E, S); } else { seg(Wk, S); seg(E, N); }
          break;
        }
        case 6: seg(S, N); break;
        case 7: seg(Wk, N); break;
        case 8: seg(N, Wk); break;
        case 9: seg(N, S); break;
        case 10: {
          const mid = level !== null ? avg4(val, i, j) : 1;
          if (level !== null ? inside(mid) : true) { seg(S, Wk); seg(N, E); } else { seg(S, E); seg(N, Wk); }
          break;
        }
        case 11: seg(N, E); break;
        case 12: seg(E, Wk); break;
        case 13: seg(E, S); break;
        case 14: seg(S, Wk); break;
        default:
      }
    }
  }
  // Chaînage en boucles
  const loops = [];
  const used = new Set();
  for (const start of next.keys()) {
    if (used.has(start)) continue;
    const loop = [];
    let k = start, guard = 0;
    while (!used.has(k) && next.has(k) && guard++ < 1e7) {
      used.add(k);
      loop.push(point(k));
      k = next.get(k);
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}

function avg4(val, i, j) {
  const v = [val(i, j), val(i + 1, j), val(i + 1, j + 1), val(i, j + 1)].filter((x) => x !== null);
  return v.reduce((s, x) => s + x, 0) / (v.length || 1);
}

/** Aire signée d'une boucle (positive : sens trigonométrique). */
export function loopArea(loop) {
  let a = 0;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) a += (loop[j].x - loop[i].x) * (loop[j].y + loop[i].y);
  return a / 2;
}

/**
 * Écart d'un point P à la corde A→B, mesuré séparément en plan (distance au segment en XY) et en hauteur
 * (écart en Z au même endroit du segment) : une corde presque verticale ne doit pas cacher un écart en Z.
 */
export function chordError(A, B, P) {
  const dx = B.x - A.x, dy = B.y - A.y, L2 = dx * dx + dy * dy;
  if (L2 < 1e-12) {
    const lo = Math.min(A.z, B.z), hi = Math.max(A.z, B.z);
    return Math.max(Math.hypot(P.x - A.x, P.y - A.y), P.z < lo ? lo - P.z : P.z > hi ? P.z - hi : 0);
  }
  let t = ((P.x - A.x) * dx + (P.y - A.y) * dy) / L2;
  t = Math.max(0, Math.min(1, t));
  return Math.max(Math.hypot(A.x + dx * t - P.x, A.y + dy * t - P.y), Math.abs(A.z + (B.z - A.z) * t - P.z));
}

/** Simplification d'une polyligne 3D (Douglas-Peucker), tolérance en mm (en plan et en hauteur). */
export function simplify(pts, tol = 0.01) {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const A = pts[a], B = pts[b];
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = chordError(A, B, pts[i]);
      if (d > best) { best = d; bi = i; }
    }
    if (best > tol) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
