// Opérations d'usinage et calcul de leurs trajectoires (repère du brut, mm).
//
// Mouvement : { t: 'r' (rapide) | 'f' (avance de coupe) | 'p' (plongée), x, y, z }.
// Le contexte (ctx, voir plan.js) fournit les cartes de hauteur de la pièce (Hm), des fixations (Hf) et des
// deux (H), le dessus du brut, la hauteur d'approche et de dégagement.
import { envelope, bisect, chordError, contours, simplify, sample, EMPTY, withData, loopArea } from './heightmap.js';
import { newId } from '../core/project.js';
import { createDropCutter } from './dropcutter.js';

/** Drop cutter exact pour un outil et une surépaisseur (gardé dans le contexte). */
function dropper(ctx, tool, allow = 0) {
  const key = JSON.stringify([tool.type, tool.d, tool.r, tool.angle, allow]);
  ctx.drops = ctx.drops || new Map();
  if (!ctx.drops.has(key)) ctx.drops.set(key, createDropCutter(ctx.meshes, tool, allow).drop);
  return ctx.drops.get(key);
}

/** Maximum d'une fonction le long d'un segment. */
function lineMaxFn(fn, a, b, step) {
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
  let m = -Infinity;
  for (let s = 0; s <= n; s++) m = Math.max(m, fn(a.x + (b.x - a.x) * s / n, a.y + (b.y - a.y) * s / n));
  return m;
}

/** Ajoute des points tant que la corde passe sous la surface exacte (arêtes vives). */
function refineLine(pts, zOf, tol = 0.004, depth = 8) {
  const out = [pts[0]];
  // On teste plusieurs points de la corde (une falaise près d'un bout échappe au seul milieu) et on coupe au pire
  const rec = (a, b, d) => {
    let worst = tol, wp = null;
    for (const u of [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]) {
      const x = a.x + (b.x - a.x) * u, y = a.y + (b.y - a.y) * u, z = zOf(x, y);
      const e = z - (a.z + (b.z - a.z) * u);
      if (e > worst) { worst = e; wp = { x, y, z }; }
    }
    if (!wp) { out.push(b); return; }
    if (d > 0) { rec(a, wp, d - 1); rec(wp, b, d - 1); return; }
    // Dernier recours : marche d'escalier par le plus haut des deux bouts
    if (a.z >= b.z) out.push({ x: b.x, y: b.y, z: Math.max(a.z, wp.z) }, b);
    else out.push({ x: a.x, y: a.y, z: Math.max(b.z, wp.z) }, b);
  };
  for (let i = 1; i < pts.length; i++) rec(pts[i - 1], pts[i], depth);
  return out;
}

export const OP_TYPES = [
  { id: 'face', name: 'Surfaçage', tools: ['flat', 'bull'], hint: 'Met le dessus du brut à plat : balayage en aller-retour sur toute la surface.' },
  { id: 'rough', name: 'Ébauche 3D', tools: ['flat', 'bull', 'ball'], hint: 'Enlève la matière par niveaux en Z en laissant une surépaisseur autour de la pièce.' },
  { id: 'parallel', name: 'Finition parallèle', tools: ['ball', 'bull', 'flat'], hint: 'Passes parallèles qui suivent la surface : formes douces, dessus de pièce.' },
  { id: 'waterline', name: 'Finition Z constant', tools: ['ball', 'bull', 'flat'], hint: 'Contours à hauteur constante qui suivent les parois : flancs raides.' },
  { id: 'contour', name: 'Contournage', tools: ['flat', 'bull'], hint: 'Détoure la pièce (tour extérieur), avec des attaches pour qu’elle reste tenue.' },
  { id: 'drill', name: 'Perçage', tools: ['drill', 'flat'], hint: 'Trous aux points donnés (coordonnées depuis le zéro pièce), avec débourrage.' },
];
export const opType = (id) => OP_TYPES.find((t) => t.id === id) || OP_TYPES[0];

export function defaultOp(type, tool) {
  const t = opType(type);
  const base = { id: newId('o'), type, name: t.name, enabled: true, toolId: tool ? tool.id : null, feed: null, plunge: null, rpm: null };
  switch (type) {
    case 'face': return { ...base, depth: 1, stepdown: null, stepover: null, angle: 0 };
    case 'rough': return { ...base, stepdown: null, stepover: null, allowance: 0.5, bottom: null, walls: true };
    case 'parallel': return { ...base, stepover: tool ? round2(Math.max(0.1, tool.d * 0.1)) : 0.5, angle: 0, allowance: 0, bottom: null };
    case 'waterline': return { ...base, stepdown: 0.5, allowance: 0, bottom: null, minZ: null };
    case 'contour': return { ...base, stepdown: null, allowance: 0, through: 0.5, inner: false, tabs: true, tabCount: 4, tabWidth: 8, tabHeight: 2, bottom: null, ramp: true };
    case 'drill': return { ...base, points: [], depth: 10, peck: 3, dwell: 0 };
    default: return base;
  }
}
const round2 = (v) => Math.round(v * 100) / 100;
/** Cote Z saisie depuis le zéro pièce (null : valeur par défaut) → repère du brut. */
const zFrom = (ctx, v, def) => (v === null || v === undefined || v === '' ? def : v + ctx.origin[2]);

/** Valeurs effectives d'une opération (champs vides = valeurs de l'outil). */
export function opValues(op, tool, machine) {
  const maxRpm = machine ? machine.spindle.max : 30000;
  return {
    rpm: Math.min(maxRpm, op.rpm ?? tool.rpm),
    feed: Math.min(machine ? machine.feed.max : 1e9, op.feed ?? tool.feed),
    plunge: op.plunge ?? tool.plunge,
    stepdown: Math.max(0.05, op.stepdown ?? tool.ap),
    stepover: Math.max(0.05, op.type === 'parallel' ? (op.stepover ?? tool.d * 0.1) : (op.stepover ?? (tool.d * tool.ae) / 100)),
  };
}

// ------------------------------------------------------------------ construction d'un trajet
class Out {
  constructor(ctx) { this.ctx = ctx; this.moves = []; this.cur = null; }
  push(t, x, y, z) {
    const c = this.cur;
    if (c && Math.abs(c.x - x) < 1e-6 && Math.abs(c.y - y) < 1e-6 && Math.abs(c.z - z) < 1e-6) return;
    this.moves.push({ t, x, y, z });
    this.cur = { x, y, z };
  }
  rapid(x, y, z) { this.push('r', x, y, z); }
  feed(x, y, z) { this.push('f', x, y, z); }
  plunge(x, y, z) { this.push('p', x, y, z); }
  /**
   * Va au point (x, y, z) pour y commencer à couper : monte à linkZ, se déplace, descend vite jusqu'à
   * `clear` + garde (rien au-dessus de `clear` à l'arrivée), puis plonge.
   */
  travel(x, y, z, linkZ, clear) {
    const ctx = this.ctx, safe = ctx.safe;
    if (!this.cur) this.rapid(x, y, ctx.clearZ);
    else {
      const up = Math.max(linkZ, this.cur.z);
      if (this.cur.z < up) this.rapid(this.cur.x, this.cur.y, up);
      this.rapid(x, y, up);
    }
    const zs = Math.max(z, clear) + safe;
    if (zs < this.cur.z) this.rapid(x, y, zs);
    this.plunge(x, y, z);
  }
  retract() { if (this.cur && this.cur.z < this.ctx.clearZ) this.rapid(this.cur.x, this.cur.y, this.ctx.clearZ); }
}

/** Maximum d'une grille le long d'un segment (pas de la grille). */
function lineMax(g, a, b) {
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / g.res));
  let m = -Infinity;
  for (let s = 0; s <= n; s++) m = Math.max(m, sample(g, a.x + (b.x - a.x) * s / n, a.y + (b.y - a.y) * s / n));
  return m;
}

/** Niveaux de Z entre top (exclu) et bottom (inclus), passes de `step` au plus, réparties également. */
function levels(top, bottom, step) {
  if (bottom >= top - 1e-6) return [];
  const n = Math.max(1, Math.ceil((top - bottom) / step - 1e-9));
  return Array.from({ length: n }, (_, k) => top - ((k + 1) * (top - bottom)) / n);
}

/** Zone que le centre de l'outil parcourt pour couvrir le brut : brut agrandi de r. */
function stockRegion(ctx, r) {
  const S = ctx.setup.stock;
  if (S.shape === 'cyl') {
    const c = S.size[0] / 2, rr = S.size[0] / 2 + r;
    return (x, y) => Math.hypot(x - c, y - c) <= rr;
  }
  return (x, y) => x >= -r && y >= -r && x <= S.size[0] + r && y <= S.size[1] + r;
}

// ------------------------------------------------------------------ calcul
export function generateOp(op, tool, ctx, v) {
  const notes = [];
  const out = new Out(ctx);
  switch (op.type) {
    case 'face': face(op, tool, ctx, v, out, notes); break;
    case 'rough': rough(op, tool, ctx, v, out, notes); break;
    case 'parallel': parallel(op, tool, ctx, v, out, notes); break;
    case 'waterline': waterline(op, tool, ctx, v, out, notes); break;
    case 'contour': contour(op, tool, ctx, v, out, notes); break;
    case 'drill': drill(op, tool, ctx, v, out, notes); break;
    default:
  }
  out.retract();
  out.moves = compact(out.moves);
  // Profondeur atteinte et longueur utile de l'outil
  let minZ = Infinity;
  for (const m of out.moves) if (m.t !== 'r') minZ = Math.min(minZ, m.z);
  if (isFinite(minZ)) {
    const depth = ctx.stockTop - minZ;
    if (depth > tool.fluteLen + 0.01) notes.push({ level: 'warn', text: `L’outil descend ${fmt1(depth)} mm sous le dessus du brut, plus que sa longueur coupante (${tool.fluteLen} mm).` });
    if (depth > tool.stickout - 2) notes.push({ level: 'error', text: `L’outil descend ${fmt1(depth)} mm : le porte-outil touchera le brut (outil sorti de ${tool.stickout} mm).` });
  }
  if (!out.moves.length) notes.push({ level: 'warn', text: 'Rien à usiner avec ces réglages.' });
  return { moves: out.moves, notes };
}
/** Retire les points intermédiaires alignés (même type de mouvement, écart < 2 µm). */
function compact(moves) {
  const out = [];
  for (const m of moves) {
    const n = out.length;
    if (n >= 2) {
      const a = out[n - 2], b = out[n - 1];
      if (a.t === b.t && b.t === m.t) {
        // b entre a et m (en avançant) et sur la corde a→m
        const fwd = (b.x - a.x) * (m.x - b.x) + (b.y - a.y) * (m.y - b.y) + (b.z - a.z) * (m.z - b.z) >= 0;
        if (fwd && chordError(a, m, b) < 0.002) { out[n - 1] = m; continue; }
      }
    }
    out.push(m);
  }
  return out;
}
const fmt1 = (v) => String(Math.round(v * 10) / 10).replace('.', ',');

// ------------------------------------------------------------------ surfaçage
function face(op, tool, ctx, v, out, notes) {
  const S = ctx.setup.stock, R = tool.d / 2;
  const target = ctx.stockTop - Math.max(0, op.depth);
  if (target < ctx.modelTop - 0.01) notes.push({ level: 'warn', text: `Le surfaçage descend sous le dessus de la pièce (${fmt1(ctx.modelTop)} mm) : il entame la pièce.` });
  const Ef = ctx.Hf ? envelope(ctx.Hf, tool, 0.5, EMPTY) : null; // les fixations ne doivent pas être touchées
  const swap = op.angle === 90;
  const LX = swap ? S.size[1] : S.size[0], LY = swap ? S.size[0] : S.size[1];
  const xy = (a, b) => (swap ? { x: b, y: a } : { x: a, y: b });
  const ov = Math.min(R * 0.8, Math.max(0.1, R - 0.2));
  const rows = [];
  if (LY <= 2 * ov) rows.push(LY / 2);
  else {
    const n = Math.max(1, Math.ceil((LY - 2 * ov) / v.stepover));
    for (let k = 0; k <= n; k++) rows.push(ov + ((LY - 2 * ov) * k) / n);
  }
  const zs = levels(ctx.stockTop, target, v.stepdown);
  for (const z of zs) {
    let dir = 1;
    for (const r of rows) {
      const a0 = -R - 2, a1 = LX + R + 2;
      // Morceaux de ligne hors des fixations
      const step = ctx.res;
      const n = Math.ceil((a1 - a0) / step);
      const segs = [];
      let start = null;
      for (let s = 0; s <= n; s++) {
        const a = a0 + ((a1 - a0) * s) / n, p = xy(a, r);
        const ok = !Ef || sample(Ef, p.x, p.y) <= z + 1e-6;
        if (ok && start === null) start = a;
        if ((!ok || s === n) && start !== null) { segs.push([start, ok ? a : a - step]); start = null; }
      }
      const list = dir > 0 ? segs : segs.map(([p, q]) => [q, p]).reverse();
      for (const [p, q] of list) {
        const A = xy(p, r), B = xy(q, r);
        const near = out.cur && Math.abs(out.cur.z - z) < 1e-6 && Math.hypot(out.cur.x - A.x, out.cur.y - A.y) <= v.stepover * 1.5 + 1e-6;
        if (near && (!Ef || lineMax(Ef, out.cur, A) <= z)) out.feed(A.x, A.y, z);
        else out.travel(A.x, A.y, z, ctx.approachZ, z + Math.max(0, op.depth));
        out.feed(B.x, B.y, z);
      }
      dir = -dir;
    }
  }
}

// ------------------------------------------------------------------ ébauche par niveaux
function rough(op, tool, ctx, v, out, notes) {
  const R = tool.d / 2;
  const bottom = Math.max(ctx.floorZ, zFrom(ctx, op.bottom, ctx.modelBottom));
  const E = envelope(ctx.H, tool, Math.max(0, op.allowance), bottom);
  const inStock = stockRegion(ctx, R * 0.95);
  const { nx, ny, res } = E;
  const region = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) region[j * nx + i] = inStock(E.x0 + (i + 0.5) * res, E.y0 + (j + 0.5) * res) ? 1 : 0;
  const rowStep = Math.max(1, Math.round(v.stepover / res));
  let zPrev = ctx.stockTop;
  const zs = levels(ctx.stockTop, bottom, v.stepdown);
  // Toujours un dernier niveau au fond de chaque palier : les niveaux tombent sur les plats de la pièce
  for (const z of zs) {
    const ok = (i, j) => region[j * nx + i] && E.data[j * nx + i] <= z + 1e-6;
    let dir = 1;
    let any = false;
    for (let j = 0; j < ny; j += rowStep) {
      const y = E.y0 + (j + 0.5) * res;
      const segs = [];
      let s0 = -1;
      for (let i = 0; i <= nx; i++) {
        const in_ = i < nx && ok(i, j);
        if (in_ && s0 < 0) s0 = i;
        if (!in_ && s0 >= 0) { segs.push([s0, i - 1]); s0 = -1; }
      }
      const list = dir > 0 ? segs : segs.map(([a, b]) => [b, a]).reverse();
      for (const [a, b] of list) {
        const A = { x: E.x0 + (a + 0.5) * res, y }, B = { x: E.x0 + (b + 0.5) * res, y };
        link(out, A, z, E, zPrev, ok, ctx, res);
        out.feed(B.x, B.y, z);
        any = true;
      }
      dir = -dir;
    }
    // Passe le long des parois (contour de la zone usinable à ce niveau)
    if (op.walls && any) {
      const field = withData(E, Float32Array.from(E.data, (val, k) => (region[k] ? val : 1e9)));
      for (const loop of contours(field, (val) => val <= z + 1e-6)) {
        // On ne garde pas le tour du brut (dans le vide), seulement les parois de la pièce
        let edge = 0;
        for (const p of loop) if (!inStock(p.x, p.y) || !stockRegion(ctx, R * 0.95 - 1.5 * res)(p.x, p.y)) edge++;
        if (edge > loop.length * 0.5) continue;
        const pts = simplify(loop.slice().reverse().map((p) => ({ ...p, z })), 0.02); // matière à droite : en avalant
        if (pts.length < 3) continue;
        link(out, pts[0], z, E, zPrev, null, ctx, res);
        for (const p of pts.slice(1)) out.feed(p.x, p.y, z);
        out.feed(pts[0].x, pts[0].y, z);
      }
    }
    zPrev = z;
  }
  if (!zs.length) notes.push({ level: 'warn', text: 'Le fond de l’ébauche est au-dessus du brut.' });
}

/** Liaison vers A au niveau z : en coupe si le trajet reste dans la zone dégagée, sinon par le haut. */
function link(out, A, z, E, zPrev, ok, ctx, res) {
  const c = out.cur;
  if (c && Math.abs(c.z - z) < 1e-6 && ok) {
    const n = Math.max(1, Math.ceil(Math.hypot(A.x - c.x, A.y - c.y) / res));
    let inside = true;
    for (let s = 1; s < n && inside; s++) {
      const x = c.x + (A.x - c.x) * s / n, y = c.y + (A.y - c.y) * s / n;
      const i = Math.floor((x - E.x0) / res), j = Math.floor((y - E.y0) / res);
      inside = i >= 0 && j >= 0 && i < E.nx && j < E.ny && ok(i, j);
    }
    if (inside) { out.feed(A.x, A.y, z); return; }
  }
  // Par le haut : au-dessus du niveau précédent (déjà dégagé) et de la pièce le long du trajet
  const from = c || A;
  const h = Math.min(ctx.approachZ, Math.max(zPrev, lineMax(E, from, A)) + ctx.safe);
  out.travel(A.x, A.y, z, h, zPrev);
}

// ------------------------------------------------------------------ finition parallèle
function parallel(op, tool, ctx, v, out, notes) {
  const R = tool.d / 2;
  const bottom = Math.max(ctx.floorZ, zFrom(ctx, op.bottom, ctx.modelBottom));
  const drop = dropper(ctx, tool, Math.max(0, op.allowance));
  const zOf = (x, y) => Math.max(bottom, drop(x, y, bottom));
  // Zone : autour de la pièce (à moins d'un rayon d'outil + 1 mm) et sur le brut
  const near = envelope(ctx.Hm, { type: 'flat', d: tool.d + 2 }, 0, EMPTY);
  const E = near;
  const inStock = stockRegion(ctx, R * 0.95);
  const { nx, ny, res } = E;
  const ok = (i, j) => near.data[j * nx + i] > EMPTY / 2 && inStock(E.x0 + (i + 0.5) * res, E.y0 + (j + 0.5) * res);
  const swap = op.angle === 90;
  const NA = swap ? ny : nx, NB = swap ? nx : ny;
  const cell = (a, b) => (swap ? [b, a] : [a, b]);
  const step = Math.max(1, Math.round(v.stepover / res));
  if (v.stepover < res * 0.75) notes.push({ level: 'warn', text: `Pas latéral (${v.stepover} mm) plus fin que la précision du calcul (${fmt1(res)} mm) : passe la précision sur « fine » dans Préparation.` });
  const pt = (a, b) => { const [i, j] = cell(a, b); const x = E.x0 + (i + 0.5) * res, y = E.y0 + (j + 0.5) * res; return { x, y, z: zOf(x, y) }; };
  let dir = 1;
  const clearAt = (p) => (ctx.roughed ? p.z + ctx.roughed + 0.5 : ctx.stockTop);
  for (let b = 0; b < NB; b += step) {
    const segs = [];
    let s0 = -1;
    for (let a = 0; a <= NA; a++) {
      const in_ = a < NA && ok(...cell(a, b));
      if (in_ && s0 < 0) s0 = a;
      if (!in_ && s0 >= 0) { segs.push([s0, a - 1]); s0 = -1; }
    }
    const list = dir > 0 ? segs : segs.map(([p, q]) => [q, p]).reverse();
    for (const [p, q] of list) {
      const pts = [];
      const d = p <= q ? 1 : -1;
      for (let a = p; d > 0 ? a <= q : a >= q; a += d) pts.push(pt(a, b));
      const line = simplify(refineLine(pts, zOf), 0.003);
      const A = line[0];
      const c = out.cur;
      if (c && Math.hypot(c.x - A.x, c.y - A.y) <= v.stepover * 2.5 + res) {
        // Passe suivante : on suit la surface pendant le décalage
        const n = Math.max(1, Math.ceil(Math.hypot(A.x - c.x, A.y - c.y) / res));
        for (let s = 1; s <= n; s++) {
          const x = c.x + (A.x - c.x) * s / n, y = c.y + (A.y - c.y) * s / n;
          out.feed(x, y, s === n ? A.z : zOf(x, y));
        }
      } else {
        const h = Math.min(ctx.approachZ, (c ? lineMaxFn(zOf, c, A, res) : A.z) + ctx.safe + (ctx.roughed || 0));
        out.travel(A.x, A.y, A.z, c ? h : ctx.approachZ, clearAt(A));
      }
      for (const q2 of line.slice(1)) out.feed(q2.x, q2.y, q2.z);
    }
    dir = -dir;
  }
}

// ------------------------------------------------------------------ finition Z constant
function waterline(op, tool, ctx, v, out, notes) {
  const R = tool.d / 2;
  const bottom = Math.max(ctx.floorZ, zFrom(ctx, op.bottom, ctx.modelBottom));
  const drop = dropper(ctx, tool, Math.max(0, op.allowance));
  const inStock = stockRegion(ctx, R * 0.95);
  // Champ : hauteur de l'outil sur une grille deux fois plus lâche que celle du contexte (les contours sont ensuite exacts)
  const near = envelope(ctx.Hm, { type: 'flat', d: tool.d + 2 }, 0, EMPTY);
  const r2 = ctx.res * 2;
  const fnx = Math.ceil(ctx.Hm.nx / 2), fny = Math.ceil(ctx.Hm.ny / 2);
  const fdata = new Float32Array(fnx * fny);
  for (let j = 0; j < fny; j++) for (let i = 0; i < fnx; i++) {
    const x = ctx.Hm.x0 + (i + 0.5) * r2, y = ctx.Hm.y0 + (j + 0.5) * r2;
    fdata[j * fnx + i] = inStock(x, y) && sample(near, x, y) > EMPTY / 2 ? Math.max(bottom, drop(x, y, bottom)) : bottom;
  }
  const field = { x0: ctx.Hm.x0, y0: ctx.Hm.y0, res: r2, nx: fnx, ny: fny, data: fdata };
  const E = field;
  const top = Math.min(ctx.stockTop, ctx.modelTop + 0.01);
  const zs = levels(top, Math.max(bottom, zFrom(ctx, op.minZ, bottom)), v.stepdown);
  const exact = (x, y) => drop(x, y, bottom);
  const clear = (z) => (ctx.roughed ? z + ctx.roughed + 0.5 : ctx.stockTop);
  for (const z of zs) {
    const free = (x, y) => !inStock(x, y) || exact(x, y) <= z + 1e-6;
    const loops = contours(field, (val) => val <= z + 1e-6, z, (a, b) => bisect(a, b, free))
      .map((l) => simplify(l.slice().reverse().map((p) => ({ ...p, z })), 0.01))
      .filter((l) => l.length >= 3 && Math.abs(loopArea(l)) > (E.res * E.res));
    // Boucles dans l'ordre le plus proche
    while (loops.length) {
      let best = 0, bd = Infinity;
      const c = out.cur || { x: 0, y: 0 };
      loops.forEach((l, k) => { const d = Math.hypot(l[0].x - c.x, l[0].y - c.y); if (d < bd) { bd = d; best = k; } });
      const l = loops.splice(best, 1)[0];
      const h = out.cur ? Math.min(ctx.approachZ, Math.max(out.cur.z, lineMax(E, out.cur, l[0])) + ctx.safe + (ctx.roughed || 0)) : ctx.approachZ; // champ = hauteurs exactes aux centres
      out.travel(l[0].x, l[0].y, z, h, clear(z));
      for (const p of l.slice(1)) out.feed(p.x, p.y, z);
      out.feed(l[0].x, l[0].y, z);
    }
  }
  if (!zs.length) notes.push({ level: 'warn', text: 'Aucun niveau entre le dessus de la pièce et le fond.' });
}

// ------------------------------------------------------------------ contournage
function contour(op, tool, ctx, v, out, notes) {
  const R = tool.d / 2;
  const partBottom = zFrom(ctx, op.bottom, ctx.modelBottom);
  const bottom = partBottom - Math.max(0, op.through || 0);
  if (bottom < ctx.floorZ - 0.01) notes.push({ level: 'warn', text: `Le contournage descend à ${fmt1(bottom)} mm, sous le dessous du brut : il entame ce qui est dessous (martyr, cales).` });
  // Silhouette de la pièce agrandie du rayon de l'outil (+ surépaisseur)
  const sil = envelope(ctx.Hm, { type: 'flat', d: tool.d + 2 * Math.max(0, op.allowance) }, 0, EMPTY);
  const g = sil;
  const silDrop = createDropCutter([ctx.setup.model], { type: 'flat', d: tool.d + 2 * Math.max(0, op.allowance) }, 0).drop;
  const loops = contours(g, (val) => val <= EMPTY / 2, null, (a, b) => bisect(a, b, (x, y) => silDrop(x, y, EMPTY) <= EMPTY / 2));
  const border = (p) => p.x < g.x0 + 2 * g.res || p.y < g.y0 + 2 * g.res || p.x > g.x0 + (g.nx - 2) * g.res || p.y > g.y0 + (g.ny - 2) * g.res;
  const paths = [];
  for (const l of loops) {
    if (l.some(border)) continue;
    const hole = loopArea(l) < 0; // dehors à droite ; sens horaire = trou dans la pièce
    if (hole && !op.inner) continue;
    paths.push(simplify(l.slice().reverse().map((p) => ({ ...p, z: 0 })), 0.01)); // matière à droite : en avalant
  }
  if (!paths.length) { notes.push({ level: 'warn', text: 'Pas de contour trouvé autour de la pièce.' }); return; }
  // Les fixations sur le trajet : on le signale (le contour ne les évite pas)
  if (ctx.Hf) {
    const Ef = envelope(ctx.Hf, tool, 0, EMPTY);
    const hit = paths.some((l) => l.some((p) => sample(Ef, p.x, p.y) > bottom + 0.01));
    if (hit) notes.push({ level: 'error', text: 'Le contour passe sur une fixation (étau, bride, cale) : déplace-la ou change le fond du contournage.' });
  }
  const tabTop = partBottom + Math.max(0, op.tabHeight);
  const zs = levels(ctx.stockTop, bottom, v.stepdown);
  for (const loop of paths) {
    const res = resample(loop, Math.max(0.5, ctx.res));
    const L = res.total;
    const tabs = op.tabs && op.tabCount > 0 && L > 0 ? Array.from({ length: op.tabCount }, (_, k) => ((k + 0.5) * L) / op.tabCount) : [];
    const half = op.tabWidth / 2 + R;
    const inTab = (s) => tabs.some((c) => Math.abs(s - c) <= half || Math.abs(s - c + L) <= half || Math.abs(s - c - L) <= half);
    let zPrev = ctx.stockTop;
    for (const z of zs) {
      const zAt = (s) => (tabs.length && z < tabTop && inTab(s) ? tabTop : z);
      const P0 = res.pts[0];
      if (!out.cur || out.cur.z > zPrev + 1e-6 || Math.hypot(out.cur.x - P0.x, out.cur.y - P0.y) > 1e-3) out.travel(P0.x, P0.y, zPrev, ctx.approachZ, zPrev);
      // Descente en rampe le long du contour (pas de plongée droite dans la matière)
      const rampLen = op.ramp ? Math.min(L * 0.5, Math.max(2 * tool.d, (zPrev - z) / Math.tan((5 * Math.PI) / 180))) : 0;
      for (let k = 1; k < res.pts.length; k++) {
        const p = res.pts[k], s = res.s[k];
        let zz = zAt(s);
        if (rampLen > 0 && s < rampLen) zz = Math.max(zz, zPrev - ((zPrev - z) * s) / rampLen);
        if (!op.ramp && k === 1) out.plunge(P0.x, P0.y, zAt(0));
        out.feed(p.x, p.y, zz);
      }
      out.feed(P0.x, P0.y, zAt(0));
      // Reprise de la rampe à la bonne hauteur
      for (let k = 1; k < res.pts.length && res.s[k] <= rampLen; k++) out.feed(res.pts[k].x, res.pts[k].y, zAt(res.s[k]));
      zPrev = z;
    }
    out.retract();
  }
  if (op.tabs && op.tabCount > 0) notes.push({ level: 'ok', text: `${op.tabCount} attache(s) de ${op.tabWidth} × ${op.tabHeight} mm par contour : coupe-les à la main à la fin.` });
}

/** Points tous les `step` mm le long d'une boucle fermée ; s = abscisse curviligne. */
function resample(loop, step) {
  const pts = [], s = [];
  let acc = 0;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.ceil(L / step));
    for (let k = 0; k < n; k++) { pts.push({ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n }); s.push(acc + (L * k) / n); }
    acc += L;
  }
  return { pts, s, total: acc };
}

// ------------------------------------------------------------------ perçage
function drill(op, tool, ctx, v, out, notes) {
  const pts = (op.points || []).map((p) => ({ x: p.x + ctx.origin[0], y: p.y + ctx.origin[1] }));
  if (!pts.length) { notes.push({ level: 'warn', text: 'Ajoute les points à percer.' }); return; }
  const S = ctx.setup.stock;
  for (const p of pts) {
    const outS = S.shape === 'cyl' ? Math.hypot(p.x - S.size[0] / 2, p.y - S.size[1] / 2) > S.size[0] / 2 : p.x < 0 || p.y < 0 || p.x > S.size[0] || p.y > S.size[1];
    if (outS) notes.push({ level: 'warn', text: `Le point X${fmt1(p.x - ctx.origin[0])} Y${fmt1(p.y - ctx.origin[1])} est hors du brut.` });
  }
  if (tool.type !== 'drill' && tool.d > 0) notes.push({ level: 'ok', text: `Perçage avec une fraise : trous de Ø ${tool.d} mm.` });
  const top = ctx.stockTop, zEnd = top - Math.max(0, op.depth);
  const rz = top + ctx.safe;
  // Ordre : le plus proche à chaque fois
  const left = pts.slice();
  let c = { x: 0, y: 0 };
  while (left.length) {
    let bi = 0, bd = Infinity;
    left.forEach((p, k) => { const d = Math.hypot(p.x - c.x, p.y - c.y); if (d < bd) { bd = d; bi = k; } });
    const p = left.splice(bi, 1)[0];
    out.travel(p.x, p.y, rz, ctx.approachZ, rz);
    if (op.peck > 0) {
      let z = top;
      while (z > zEnd + 1e-6) {
        const next = Math.max(zEnd, z - op.peck);
        if (z < top) out.rapid(p.x, p.y, z + 0.5);
        out.plunge(p.x, p.y, next);
        out.rapid(p.x, p.y, rz);
        z = next;
      }
    } else {
      out.plunge(p.x, p.y, zEnd);
      out.rapid(p.x, p.y, rz);
    }
    c = p;
  }
}
