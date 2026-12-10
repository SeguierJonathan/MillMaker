// Programme complet : mise en position + toutes les opérations, avec cache par opération.
import { makeGrid, rasterizeTop, rasterizeBox, EMPTY } from './heightmap.js';
import { computeSetup, fixturesTop } from './setup.js';
import { generateOp, opValues, opType } from './ops.js';
import { tools } from './tools.js';
import { boxMesh } from './dropcutter.js';

export const QUALITY = { rapide: { res: 0.6, cells: 150000 }, normal: { res: 0.25, cells: 500000 }, fin: { res: 0.12, cells: 1500000 } };

let ctxCache = { key: null, ctx: null };
const opCache = new Map();

/** Contexte de calcul : cartes de hauteur de la pièce, des fixations et des deux. */
export function buildContext(project, machine) {
  const setup = computeSetup(project, machine);
  if (!setup.model) return null;
  const q = QUALITY[project.setup.quality] || QUALITY.normal;
  const S = setup.stock;
  const pad = 15 + Math.max(0, ...tools.list.map((t) => t.d));
  const x0 = -pad, y0 = -pad, x1 = S.size[0] + pad, y1 = S.size[1] + pad;
  const area = (x1 - x0) * (y1 - y0);
  const res = Math.max(q.res, Math.sqrt(area / q.cells));
  const key = JSON.stringify([project.setup, project.bodies.filter((b) => b.visible).map((b) => b.id), machine && [machine.id, machine.safe, machine.table], res]);
  if (ctxCache.key === key) return ctxCache.ctx;
  const Hm = rasterizeTop(setup.model, makeGrid(x0, y0, x1, y1, res));
  let Hf = null;
  if (setup.fixtures.length) {
    Hf = makeGrid(x0, y0, x1, y1, res);
    for (const f of setup.fixtures) {
      if (f.kind === 'box') rasterizeBox(Hf, f.min[0], f.min[1], f.max[0], f.max[1], f.max[2]);
      else rasterizeTop(f.mesh, Hf);
    }
  }
  const H = { ...Hm, data: Float32Array.from(Hm.data) };
  if (Hf && project.setup.avoidFixtures !== false) for (let k = 0; k < H.data.length; k++) if (Hf.data[k] > H.data[k]) H.data[k] = Hf.data[k];
  const safe = machine ? machine.safe : 3;
  const top = Math.max(S.top, setup.fixtures.length ? fixturesTop(setup) : -Infinity);
  const ctx = {
    setup, Hm, Hf, H, res,
    stockTop: S.top,
    modelTop: setup.modelBounds.max[2], modelBottom: setup.modelBounds.min[2],
    floorZ: -50,
    safe,
    rapid: machine ? machine.feed.rapid : 3000,
    approachZ: top + safe,
    clearZ: top + safe + 10,
    origin: setup.origin,
    roughed: null,
    // Maillages pour le calcul exact des finitions : pièce + fixations à éviter
    meshes: [setup.model, ...(project.setup.avoidFixtures !== false ? setup.fixtures.map((f) => (f.kind === 'box' ? boxMesh(f.min, f.max) : f.mesh)) : [])],
    drops: new Map(),
  };
  ctxCache = { key, ctx };
  opCache.clear();
  return ctx;
}

/**
 * Calcule toutes les opérations. Retourne { ctx, items:[{ op, tool, v, moves, notes, time, length }], checks }.
 * onProgress(i, n) : appelé avant chaque opération recalculée.
 */
export async function computeProgram(project, machine, onProgress = null) {
  const ctx = buildContext(project, machine);
  if (!ctx) return { ctx: null, items: [], checks: [{ level: 'warn', text: 'Importe d’abord une pièce dans Préparation.' }] };
  const items = [];
  let roughed = null;
  const ops = project.ops.filter((o) => o.enabled);
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const tool = tools.resolve(op.toolId, opType(op.type).tools);
    if (!tool) { items.push({ op, tool: null, moves: [], notes: [{ level: 'error', text: 'Aucun outil dans la bibliothèque.' }], time: 0, length: 0 }); continue; }
    const v = opValues(op, tool, machine);
    const key = JSON.stringify([op, tool, roughed, ctxCache.key]);
    let r = opCache.get(op.id);
    if (!r || r.key !== key) {
      if (onProgress) { onProgress(i, ops.length, op); await new Promise((res) => setTimeout(res, 0)); }
      const c = { ...ctx, roughed };
      const t0 = performance.now();
      const g = generateOp(op, tool, c, v);
      r = { key, ...g, ms: performance.now() - t0 };
      opCache.set(op.id, r);
    }
    const st = stats(r.moves, v, machine);
    items.push({ op, tool, v, moves: r.moves, notes: r.notes, ...st });
    if (op.type === 'rough' || op.type === 'face') roughed = op.type === 'rough' ? Math.max(0, op.allowance) + 0.5 : roughed;
  }
  return { ctx, items, checks: ctx.setup.checks };
}

/** Durée (s) et longueur (mm) d'une liste de mouvements. */
export function stats(moves, v, machine) {
  let time = 0, length = 0, cut = 0;
  const rapid = machine ? machine.feed.rapid : 3000;
  let p = null;
  for (const m of moves) {
    if (p) {
      const d = Math.hypot(m.x - p.x, m.y - p.y, m.z - p.z);
      length += d;
      const f = m.t === 'r' ? rapid : m.t === 'p' ? v.plunge : v.feed;
      time += (d / Math.max(1, f)) * 60;
      if (m.t !== 'r') cut += d;
    }
    p = m;
  }
  return { time, length, cut };
}

export const EMPTY_Z = EMPTY;
