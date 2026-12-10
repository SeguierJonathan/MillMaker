// Mise en position : pièce orientée dans le brut, zéro pièce, fixations, place sur la table de la machine.
//
// Repère du brut : X vers la droite, Y vers l'arrière, Z vers le haut ; coin avant gauche du dessous du brut en (0, 0, 0).
// Toutes les trajectoires sont calculées dans ce repère ; le G-code est exprimé depuis le zéro pièce (origin).
import { mergeMeshes, transformMesh, computeBounds } from '../geometry/mesh.js';

// ------------------------------------------------------------------ matrices (column-major 4x4)
export function mul(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
const rad = (d) => (d * Math.PI) / 180;
const snap = (v) => (Math.abs(v) < 1e-12 ? 0 : Math.abs(v - Math.round(v)) < 1e-12 ? Math.round(v) : v);
export function rotX(d) { const c = snap(Math.cos(rad(d))), s = snap(Math.sin(rad(d))); return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]; }
export function rotY(d) { const c = snap(Math.cos(rad(d))), s = snap(Math.sin(rad(d))); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]; }
export function rotZ(d) { const c = snap(Math.cos(rad(d))), s = snap(Math.sin(rad(d))); return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; }
export function trans(x, y, z) { return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]; }

export const FIXTURE_TYPES = [
  ['vise', 'Étau'], ['clamps', 'Brides'], ['block', 'Cale / butée'], ['mesh', 'Gabarit (STL)'],
];

export function defaultFixture(type, id) {
  switch (type) {
    case 'vise': return { id, type, axis: 'y', jawWidth: 125, jawHeight: 30, jawThick: 18, grip: 8, bodyHeight: 40, parallels: true };
    case 'clamps': return { id, type, count: 2, side: 'x', length: 60, width: 18, height: 14, overlap: 10 };
    case 'block': return { id, type, x: -30, y: 0, z: 0, sx: 20, sy: 40, sz: 20 };
    case 'mesh': return { id, type, name: 'Gabarit', bodyId: null, offset: { x: 0, y: 0, z: 0 }, rotZ: 0 };
    default: return { id, type };
  }
}

const cache = { key: null, value: null };

/**
 * Calcule la mise en position. bodies : corps visibles ; table : machine.table (pour le placement).
 * Retourne { model, modelBounds, stock:{shape, size:[x,y,z], diameter}, origin:[x,y,z], fixtures:[solides],
 *            baseZ (dessous du brut au-dessus de la table), world:[x,y,z] (coin du brut dans la vue machine), checks }
 * Solides de fixation : { kind:'box', min, max, name } ou { kind:'mesh', mesh, name } (repère du brut).
 */
export function computeSetup(project, machine) {
  const bodies = project.bodies.filter((b) => b.visible && b.role !== 'fixture');
  const key = JSON.stringify([bodies.map((b) => b.id), project.setup, machine ? [machine.id, machine.updatedAt, machine.table, machine.travel] : null]);
  if (cache.key === key) return cache.value;
  const meshOf = (id) => (project.bodies.find((b) => b.id === id) || {}).mesh || null;
  const value = build(bodies, project.setup, machine, meshOf);
  cache.key = key; cache.value = value;
  return value;
}

function build(bodies, S, machine, meshOf) {
  const checks = [];
  if (!bodies.length) return { model: null, modelBounds: null, stock: null, origin: [0, 0, 0], fixtures: [], baseZ: 0, world: [0, 0, 0], checks, empty: true };
  const raw = bodies.length === 1 ? bodies[0].mesh : mergeMeshes(bodies.map((b) => b.mesh));
  const rot = mul(rotZ(S.rot[2] || 0), mul(rotY(S.rot[1] || 0), rotX(S.rot[0] || 0)));
  const rb = computeBounds(transformMesh(raw, rot));
  const st = S.stock;
  let size, offset;
  const ms = rb.size;
  if (st.mode === 'manual') {
    size = st.shape === 'cyl' ? [st.diameter, st.diameter, st.size.z] : [st.size.x, st.size.y, st.size.z];
    offset = [(size[0] - ms[0]) / 2 + (st.offset.x || 0), (size[1] - ms[1]) / 2 + (st.offset.y || 0), size[2] - st.top - ms[2]];
  } else if (st.shape === 'cyl') {
    const d = Math.hypot(ms[0], ms[1]) + 2 * st.margin;
    size = [d, d, ms[2] + st.top + st.bottom];
    offset = [(d - ms[0]) / 2, (d - ms[1]) / 2, st.bottom];
  } else {
    size = [ms[0] + 2 * st.margin, ms[1] + 2 * st.margin, ms[2] + st.top + st.bottom];
    offset = [st.margin, st.margin, st.bottom];
  }
  const m = mul(trans(offset[0] - rb.min[0], offset[1] - rb.min[1], offset[2] - rb.min[2]), rot);
  const model = transformMesh(raw, m);
  const mb = computeBounds(model);
  const stock = { shape: st.shape, size, diameter: st.shape === 'cyl' ? size[0] : null, top: size[2] };
  if (st.mode === 'manual') {
    if (mb.min[0] < -0.01 || mb.min[1] < -0.01 || mb.max[0] > size[0] + 0.01 || mb.max[1] > size[1] + 0.01) checks.push({ level: 'error', text: 'La pièce dépasse du brut sur les côtés : agrandis le brut ou recentre la pièce.' });
    if (mb.min[2] < -0.01) checks.push({ level: 'error', text: 'La pièce dépasse sous le brut : le brut est moins haut que la pièce plus la surépaisseur du dessus.' });
  }
  // Zéro pièce
  const ax = { min: 0, center: 0.5, max: 1 };
  const origin = [
    size[0] * (ax[S.origin.x] ?? 0),
    size[1] * (ax[S.origin.y] ?? 0),
    S.origin.z === 'bottom' ? 0 : S.origin.z === 'part' ? mb.max[2] : size[2],
  ];
  // Fixations
  const fixtures = [];
  let baseZ = S.baseZ || 0;
  for (const f of S.fixtures || []) {
    if (f.type === 'vise') {
      const along = f.axis === 'x' ? 0 : 1, across = 1 - along;          // les mors serrent les faces perpendiculaires à `along`
      const L = size[along], C = size[across] / 2;
      const zt = f.grip, zb = f.grip - f.jawHeight, zbody = zb - f.bodyHeight;
      const box = (a0, a1, c0, c1, z0, z1, name) => {
        const min = [0, 0, z0], max = [0, 0, z1];
        min[along] = a0; max[along] = a1; min[across] = c0; max[across] = c1;
        fixtures.push({ kind: 'box', min, max, name, part: 'vise' });
      };
      const hw = f.jawWidth / 2;
      box(-f.jawThick, 0, C - hw, C + hw, zb, zt, 'mors fixe de l’étau');
      box(L, L + f.jawThick, C - hw, C + hw, zb, zt, 'mors mobile de l’étau');
      box(-f.jawThick - 30, L + f.jawThick + 90, C - hw, C + hw, zbody, zb, 'corps de l’étau');
      if (f.parallels && zb < 0) {
        box(0, Math.min(8, L / 4), C - hw * 0.9, C + hw * 0.9, zb, 0, 'cale parallèle');
        box(L - Math.min(8, L / 4), L, C - hw * 0.9, C + hw * 0.9, zb, 0, 'cale parallèle');
      }
      baseZ = f.bodyHeight + f.jawHeight - f.grip;
      if (f.grip > size[2] - 1) checks.push({ level: 'error', text: 'Étau : la hauteur serrée dépasse le brut.' });
      if (f.grip > mb.min[2] + 0.01) checks.push({ level: 'warn', text: `Les mors de l’étau (hauteur serrée ${f.grip} mm) montent plus haut que le bas de la pièce (${round(mb.min[2])} mm) : le bas de la pièce ne pourra pas être usiné.` });
      if (size[across] > f.jawWidth + 0.01) checks.push({ level: 'warn', text: 'Le brut est plus large que les mors de l’étau.' });
    } else if (f.type === 'clamps') {
      const n = f.count === 4 ? 4 : 2;
      const along = f.side === 'y' ? 1 : 0, across = 1 - along;
      const pos = n === 4 ? [0.2, 0.8] : [0.5];
      for (const end of [0, 1]) for (const p of pos) {
        const min = [0, 0, size[2]], max = [0, 0, size[2] + f.height];
        const a0 = end ? size[along] - f.overlap : -f.length + f.overlap;
        min[along] = a0; max[along] = a0 + f.length;
        min[across] = size[across] * p - f.width / 2; max[across] = size[across] * p + f.width / 2;
        fixtures.push({ kind: 'box', min, max, name: 'bride', part: 'clamp' });
      }
    } else if (f.type === 'block') {
      fixtures.push({ kind: 'box', min: [f.x, f.y, f.z], max: [f.x + f.sx, f.y + f.sy, f.z + f.sz], name: 'cale', part: 'block' });
    } else if (f.type === 'mesh' && meshOf(f.bodyId)) {
      // Gabarit : posé avec son coin avant gauche du dessous en (offset), tourné autour de Z
      const src = meshOf(f.bodyId);
      const turned = transformMesh(src, rotZ(f.rotZ || 0));
      const gb = computeBounds(turned);
      const mesh = transformMesh(turned, trans(f.offset.x - gb.min[0], f.offset.y - gb.min[1], f.offset.z - gb.min[2]));
      fixtures.push({ kind: 'mesh', mesh, bounds: computeBounds(mesh), name: f.name || 'gabarit', part: 'mesh' });
    }
  }
  // Placement sur la table
  let world = [0, 0, baseZ];
  if (machine) {
    const t = machine.table;
    const px = S.place.x ?? t.offsetX + (t.width - size[0]) / 2;
    const py = S.place.y ?? t.offsetY + (t.depth - size[1]) / 2;
    world = [px, py, baseZ];
    if (px < -0.01 || py < -0.01 || px + size[0] > machine.travel.x + 0.01 || py + size[1] > machine.travel.y + 0.01) {
      checks.push({ level: 'warn', text: 'Le brut sort de la course X / Y de la machine à cet emplacement : une partie ne sera pas atteinte.' });
    }
  }
  return { model, modelBounds: mb, stock, origin, fixtures, baseZ, world, checks, matrix: m };
}

/** Hauteur maxi des fixations au-dessus du brut (pour les déplacements rapides). */
export function fixturesTop(setup) {
  let z = -Infinity;
  for (const f of setup.fixtures) {
    if (f.kind === 'box') z = Math.max(z, f.max[2]);
    else z = Math.max(z, f.bounds.max[2]);
  }
  return z;
}

const round = (v) => Math.round(v * 10) / 10;
