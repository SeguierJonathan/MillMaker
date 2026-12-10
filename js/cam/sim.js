// Simulation d'enlèvement de matière : carte des hauteurs du brut (vue de dessus), creusée par l'outil.
// Instantanés réguliers pour revenir en arrière sans tout recalculer.
import { toolShape, envelope, sample, rasterizeTop, EMPTY } from './heightmap.js';

/**
 * program : résultat de computeProgram. Retourne un objet de simulation :
 * { grid, inside, moves (tous, avec .item), times (cumul s), total, at(k, frac) → zmap, collisions, compare(zmap) }
 */
export function createSim(program, quality = 'normal') {
  const { ctx, items } = program;
  const S = ctx.setup.stock;
  const target = { rapide: 60000, normal: 160000, fin: 400000 }[quality] || 160000;
  const res = Math.max(0.1, Math.sqrt((S.size[0] * S.size[1]) / target));
  // Cases carrées ; la dernière rangée peut déborder un peu du brut (elle est alors hors matière)
  const nx = Math.max(2, Math.ceil(S.size[0] / res)), ny = Math.max(2, Math.ceil(S.size[1] / res));
  const grid = { x0: 0, y0: 0, res, resY: res, nx, ny };
  const rx = res, ry = res;
  const inside = new Uint8Array(nx * ny);
  const init = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = (i + 0.5) * rx, y = (j + 0.5) * ry, k = j * nx + i;
    const ok = S.shape === 'cyl' ? Math.hypot(x - S.size[0] / 2, y - S.size[1] / 2) <= S.size[0] / 2 : x <= S.size[0] && y <= S.size[1];
    inside[k] = ok ? 1 : 0;
    init[k] = ok ? S.top : EMPTY;
  }
  // Mouvements à plat, avec leur opération et le temps cumulé
  const moves = [], times = [];
  let t = 0, prev = null;
  const rapid = ctx.rapid || 3000;
  items.forEach((it, idx) => {
    if (!it.tool) return;
    const v = it.v;
    for (const m of it.moves) {
      if (prev) {
        const d = Math.hypot(m.x - prev.x, m.y - prev.y, m.z - prev.z);
        t += (d / Math.max(1, m.t === 'r' ? rapid : m.t === 'p' ? v.plunge : v.feed)) * 60;
      }
      moves.push({ ...m, item: idx });
      times.push(t);
      prev = m;
    }
  });
  // Noyaux d'outil (par outil)
  const kernels = new Map();
  const kernelOf = (tool) => {
    if (kernels.has(tool.id)) return kernels.get(tool.id);
    const { R, f } = toolShape(tool);
    const ci = Math.ceil(R / rx), cj = Math.ceil(R / ry);
    const di = [], dj = [], df = [];
    for (let b = -cj; b <= cj; b++) for (let a = -ci; a <= ci; a++) {
      const d = Math.hypot(a * rx, b * ry);
      if (d <= R + 1e-9) { di.push(a); dj.push(b); df.push(f(d)); }
    }
    const k = { R, f, di: Int32Array.from(di), dj: Int32Array.from(dj), df: Float32Array.from(df) };
    kernels.set(tool.id, k);
    return k;
  };
  // Volume balayé par l'outil le long d'un segment : pour chaque case, point du segment le plus proche
  // (exact pour un segment horizontal, très proche pour une pente).
  const stampSeg = (Z, K, a, b, hit) => {
    const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
    const R = K.R, f = K.f, dz = b.z - a.z;
    const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - R) / rx)), i1 = Math.min(nx - 1, Math.floor((Math.max(a.x, b.x) + R) / rx));
    const j0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - R) / ry)), j1 = Math.min(ny - 1, Math.floor((Math.max(a.y, b.y) + R) / ry));
    const R2 = R * R;
    for (let j = j0; j <= j1; j++) {
      const y = (j + 0.5) * ry;
      for (let i = i0; i <= i1; i++) {
        const x = (i + 0.5) * rx;
        let u = L2 > 1e-12 ? ((x - a.x) * dx + (y - a.y) * dy) / L2 : (dz > 0 ? 0 : 1); // vertical : point le plus bas
        u = u < 0 ? 0 : u > 1 ? 1 : u;
        const px = a.x + dx * u - x, py = a.y + dy * u - y, d2 = px * px + py * py;
        if (d2 > R2) continue;
        const c = j * nx + i, zt = a.z + dz * u + f(Math.sqrt(d2));
        if (Z[c] > zt) {
          if (hit && Z[c] - zt > 0.05) hit.v = true;
          Z[c] = zt;
        }
      }
    }
  };
  const toolAt = (k) => items[moves[k].item].tool;

  // Passe complète : instantanés + collisions (rapides dans la matière, fixations touchées)
  const collisions = [];
  const snaps = [{ k: 0, data: init.slice() }];
  const Z = init.slice();
  let work = 0;
  const per = Math.max(20000, totalWork() / 80);
  const fixEnv = new Map();
  const fixtureEnv = (tool) => {
    if (!ctx.Hf) return null;
    if (!fixEnv.has(tool.id)) fixEnv.set(tool.id, envelope(ctx.Hf, tool, 0, EMPTY));
    return fixEnv.get(tool.id);
  };
  for (let k = 1; k < moves.length; k++) {
    const a = moves[k - 1], b = moves[k];
    if (a.item !== b.item && items[a.item].tool.id !== items[b.item].tool.id) { stampSeg(Z, kernelOf(toolAt(k)), b, b, null); continue; }
    const tool = toolAt(k), K = kernelOf(tool);
    const hit = b.t === 'r' ? { v: false } : null;
    stampSeg(Z, K, a, b, hit);
    if (hit && hit.v && collisions.length < 200) collisions.push({ k, kind: 'rapid', x: b.x, y: b.y, z: b.z, text: `Déplacement rapide dans la matière (${items[b.item].op.name})` });
    const Ef = fixtureEnv(tool);
    if (Ef && collisions.length < 200) {
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / Ef.res));
      for (let s = 0; s <= n; s++) {
        const x = a.x + (b.x - a.x) * s / n, y = a.y + (b.y - a.y) * s / n, z = a.z + (b.z - a.z) * s / n;
        if (sample(Ef, x, y) > z + 0.01) { collisions.push({ k, kind: 'fixture', x, y, z, text: `L’outil touche une fixation (${items[b.item].op.name})` }); break; }
      }
    }
    work += (Math.hypot(b.x - a.x, b.y - a.y) + 2 * K.R) * 2 * K.R / (rx * ry);
    if (work >= per) { snaps.push({ k, data: Z.slice() }); work = 0; }
  }
  const final = Z.slice();
  function totalWork() {
    let w = 0;
    for (let k = 1; k < moves.length; k++) { const R = kernelOf(toolAt(k)).R; w += (Math.hypot(moves[k].x - moves[k - 1].x, moves[k].y - moves[k - 1].y) + 2 * R) * 2 * R / (rx * ry); }
    return w;
  }

  // État courant (lecture) : continue depuis l'état précédent si on avance, sinon repart d'un instantané
  const cur = { k: 0, data: init.slice() };
  function at(k, frac = 0) {
    k = Math.max(0, Math.min(moves.length - 1, k));
    if (k === moves.length - 1 && frac === 0) return final;
    let s = snaps[0];
    for (const x of snaps) if (x.k <= k) s = x; else break;
    if (k < cur.k || s.k > cur.k) { cur.k = s.k; cur.data.set(s.data); }
    for (let q = cur.k + 1; q <= k; q++) {
      if (moves[q - 1].item !== moves[q].item && toolAt(q - 1).id !== toolAt(q).id) continue;
      stampSeg(cur.data, kernelOf(toolAt(q)), moves[q - 1], moves[q], null);
    }
    cur.k = k;
    if (frac > 0 && k + 1 < moves.length) {
      const a = moves[k], b = moves[k + 1];
      if (!(a.item !== b.item && toolAt(k).id !== toolAt(k + 1).id)) {
        stampSeg(cur.data, kernelOf(toolAt(k + 1)), a, { x: a.x + (b.x - a.x) * frac, y: a.y + (b.y - a.y) * frac, z: a.z + (b.z - a.z) * frac }, null);
      }
    }
    return cur.data;
  }

  /** Position de l'outil au temps t (s) : { k, frac, x, y, z, item }. */
  function pose(time) {
    if (!moves.length) return null;
    let lo = 0, hi = times.length - 1;
    if (time >= times[hi]) return { k: hi, frac: 0, ...moves[hi] };
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (times[m] <= time) lo = m; else hi = m; }
    const span = times[hi] - times[lo];
    const frac = span > 0 ? (time - times[lo]) / span : 1;
    const a = moves[lo], b = moves[hi];
    return { k: lo, frac, x: a.x + (b.x - a.x) * frac, y: a.y + (b.y - a.y) * frac, z: a.z + (b.z - a.z) * frac, item: b.item, t: b.t };
  }

  /** Écart à la pièce : > 0 matière restante, < 0 pièce entamée. NaN : pas de pièce à cet endroit. */
  function compare(data) {
    const out = new Float32Array(nx * ny);
    const Hm = modelTop();
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const hm = Hm[k];
      out[k] = !inside[k] || hm <= EMPTY / 2 ? NaN : data[k] - hm;
    }
    return out;
  }

  // Dessus de la pièce sur la grille de la simulation (hauteur exacte au centre des cases)
  let mt = null;
  function modelTop() {
    if (mt) return mt;
    const g = { x0: 0, y0: 0, res: rx, nx, ny, data: new Float32Array(nx * ny).fill(EMPTY) };
    mt = rasterizeTop(ctx.setup.model, g, false).data;
    return mt;
  }

  /** Bilan final : matière restante, pièce entamée (en % de la surface de la pièce). */
  function summary() {
    const d = compare(final);
    let n = 0, left = 0, gouge = 0, maxLeft = 0, maxGouge = 0;
    for (const v of d) {
      if (Number.isNaN(v)) continue;
      n++;
      if (v > 0.1) { left++; maxLeft = Math.max(maxLeft, v); }
      if (v < -0.1) { gouge++; maxGouge = Math.max(maxGouge, -v); }
    }
    return { cells: n, left: n ? left / n : 0, gouge: n ? gouge / n : 0, maxLeft, maxGouge };
  }

  return { grid, inside, init, final, moves, times, total: t, at, pose, compare, summary, collisions, snapshots: snaps.length };
}
