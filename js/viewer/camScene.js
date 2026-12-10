// Objets 3D de l'usinage : brut, pièce, fixations, zéro pièce, trajets d'outil, brut simulé.
// Tout est construit dans le repère du brut ; le groupe racine est placé sur la table (setup.world).
import * as THREE from 'three';
import { disposeTree } from '../machine/machineModel.js';

const OP_COLORS = ['#2f6fdb', '#3f9c35', '#b04fd1', '#0fa3a3', '#d6364f', '#c78a00', '#5a67d8', '#e05f05'];
export const opColor = (i) => OP_COLORS[i % OP_COLORS.length];

export function meshObject(mesh, color, opts = {}) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(mesh.positions), 3));
  geo.setIndex(new THREE.BufferAttribute(Uint32Array.from(mesh.indices), 1));
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.1, side: THREE.DoubleSide, ...opts }));
  return m;
}

/** Scène de mise en position : { root, setWorld, update(setup, opts), dispose } */
export class SetupScene {
  constructor(parent) {
    this.root = new THREE.Group();
    parent.add(this.root);
    this.parts = {};
  }
  clear(key) { if (this.parts[key]) { this.root.remove(this.parts[key]); disposeTree(this.parts[key]); delete this.parts[key]; } }
  set(key, obj) { this.clear(key); if (obj) { this.parts[key] = obj; this.root.add(obj); } }

  /**
   * setup : résultat de computeSetup. show : { model, stock, fixtures, origin } (booléens).
   * modelColor : couleur de la pièce.
   */
  update(setup, show = {}, modelColor = '#7aa2f7') {
    const sig = setup;
    if (this.sig === sig && JSON.stringify(show) === this.showSig) return;
    this.sig = sig; this.showSig = JSON.stringify(show);
    if (!setup || !setup.model) { for (const k of Object.keys(this.parts)) this.clear(k); return; }
    this.root.position.set(...setup.world);
    this.set('model', show.model === false ? null : meshObject(setup.model, modelColor));
    this.set('stock', show.stock === false ? null : stockObject(setup.stock));
    this.set('fixtures', show.fixtures === false ? null : fixturesObject(setup.fixtures));
    this.set('origin', show.origin === false ? null : originObject(setup.origin, Math.max(15, Math.min(40, Math.max(...setup.stock.size) * 0.25))));
  }
  dispose() { for (const k of Object.keys(this.parts)) this.clear(k); this.root.parent && this.root.parent.remove(this.root); }
}

export function stockObject(stock, opacity = 0.16) {
  const g = new THREE.Group();
  const [sx, sy, sz] = stock.size;
  let geo;
  if (stock.shape === 'cyl') {
    geo = new THREE.CylinderGeometry(sx / 2, sx / 2, sz, 64);
    geo.rotateX(Math.PI / 2);
    geo.translate(sx / 2, sy / 2, sz / 2);
  } else {
    geo = new THREE.BoxGeometry(sx, sy, sz);
    geo.translate(sx / 2, sy / 2, sz / 2);
  }
  g.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: '#d9b77e', transparent: true, opacity, depthWrite: false, roughness: 0.9 })));
  g.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), new THREE.LineBasicMaterial({ color: '#a8823f' })));
  return g;
}

export function fixturesObject(fixtures) {
  const g = new THREE.Group();
  const colors = { vise: '#6b7685', clamp: '#2f6fdb', block: '#8a6d3b', mesh: '#5a67d8' };
  for (const f of fixtures) {
    const material = new THREE.MeshStandardMaterial({ color: colors[f.part] || '#6b7685', roughness: 0.5, metalness: 0.35, transparent: true, opacity: 0.92 });
    if (f.kind === 'box') {
      const s = [0, 1, 2].map((k) => Math.max(0.1, f.max[k] - f.min[k]));
      const geo = new THREE.BoxGeometry(...s);
      const m = new THREE.Mesh(geo, material);
      m.position.set(...[0, 1, 2].map((k) => (f.min[k] + f.max[k]) / 2));
      g.add(m);
      const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: '#2d333c', transparent: true, opacity: 0.5 }));
      e.position.copy(m.position);
      g.add(e);
    } else {
      const m = meshObject(f.mesh, colors.mesh);
      m.material.transparent = true; m.material.opacity = 0.85;
      g.add(m);
    }
  }
  return g;
}

/** Trièdre du zéro pièce. */
export function originObject(o, L = 25) {
  const g = new THREE.Group();
  const axis = (dir, color) => {
    const a = new THREE.ArrowHelper(new THREE.Vector3(...dir), new THREE.Vector3(0, 0, 0), L, color, L * 0.25, L * 0.12);
    a.line.material.depthTest = false; a.cone.material.depthTest = false;
    a.renderOrder = 10;
    return a;
  };
  g.add(axis([1, 0, 0], '#d6364f'), axis([0, 1, 0], '#3f9c35'), axis([0, 0, 1], '#2f6fdb'));
  const dot = new THREE.Mesh(new THREE.SphereGeometry(L * 0.07, 16, 8), new THREE.MeshBasicMaterial({ color: '#f26b0f', depthTest: false }));
  dot.renderOrder = 11;
  g.add(dot);
  g.position.set(...o);
  return g;
}

/**
 * Trajets d'outil. items : [{ op, moves }] ; selected : id de l'opération mise en avant (les autres sont pâles).
 * Rapides en rouge pointillé, plongées en orange, coupe dans la couleur de l'opération.
 */
export function pathsObject(items, selected = null, opts = {}) {
  const g = new THREE.Group();
  items.forEach((it, idx) => {
    if (!it.moves || it.moves.length < 2) return;
    const dim = selected && it.op.id !== selected;
    const cut = [], rap = [], plu = [];
    for (let k = 1; k < it.moves.length; k++) {
      const a = it.moves[k - 1], b = it.moves[k];
      const arr = b.t === 'r' ? rap : b.t === 'p' ? plu : cut;
      arr.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
    const color = opts.colorOf ? opts.colorOf(it, idx) : opColor(idx);
    const seg = (arr, material) => {
      if (!arr.length) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(arr), 3));
      const l = new THREE.LineSegments(geo, material);
      if (material.isLineDashedMaterial) l.computeLineDistances();
      g.add(l);
    };
    seg(cut, new THREE.LineBasicMaterial({ color, transparent: dim, opacity: dim ? 0.18 : 1 }));
    if (!dim && opts.rapids !== false) seg(rap, new THREE.LineDashedMaterial({ color: '#e2401c', dashSize: 2, gapSize: 2, transparent: true, opacity: 0.7 }));
    if (!dim) seg(plu, new THREE.LineBasicMaterial({ color: '#f59e0b' }));
  });
  return g;
}

/**
 * Brut simulé : surface en relief de la carte des hauteurs, avec des flancs jusqu'au dessous du brut.
 * colorMode : 'stock' (teinte du brut, ombrée) ou 'compare' (écart à la pièce : bleu = matière restante,
 * vert = à la cote, rouge = pièce entamée).
 */
export class SimStockMesh {
  constructor(sim) {
    this.sim = sim;
    const { nx, ny, res } = sim.grid;
    // Sous-échantillonnage d'affichage : 300 × 300 points au plus
    const step = Math.max(1, Math.ceil(Math.max(nx, ny) / 320));
    this.step = step;
    const vx = Math.ceil(nx / step), vy = Math.ceil(ny / step);
    this.vx = vx; this.vy = vy;
    const n = vx * vy;
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
    for (let j = 0; j < vy; j++) for (let i = 0; i < vx; i++) {
      const k = j * vx + i;
      pos[k * 3] = (Math.min(nx - 1, i * step) + 0.5) * res;
      pos[k * 3 + 1] = (Math.min(ny - 1, j * step) + 0.5) * res;
    }
    const idx = [];
    for (let j = 0; j < vy - 1; j++) for (let i = 0; i < vx - 1; i++) {
      const a = j * vx + i, b = a + 1, c = a + vx, d = c + 1;
      idx.push(a, b, d, a, d, c);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(idx);
    this.geo = geo;
    this.mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.05, side: THREE.DoubleSide }));
    // Flancs (bord de la grille jusqu'à z = 0)
    const border = [];
    for (let i = 0; i < vx; i++) border.push(i);
    for (let j = 1; j < vy; j++) border.push(j * vx + vx - 1);
    for (let i = vx - 2; i >= 0; i--) border.push((vy - 1) * vx + i);
    for (let j = vy - 2; j > 0; j--) border.push(j * vx);
    border.push(0);
    this.border = border;
    const wpos = new Float32Array(border.length * 2 * 3);
    const widx = [];
    for (let k = 0; k < border.length - 1; k++) { const a = k * 2, b = a + 1, c = a + 2, d = a + 3; widx.push(a, c, b, b, c, d); }
    const wgeo = new THREE.BufferGeometry();
    wgeo.setAttribute('position', new THREE.BufferAttribute(wpos, 3));
    wgeo.setIndex(widx);
    this.wgeo = wgeo;
    this.walls = new THREE.Mesh(wgeo, new THREE.MeshStandardMaterial({ color: '#c9a56c', roughness: 0.9, side: THREE.DoubleSide }));
    this.root = new THREE.Group();
    this.root.add(this.mesh, this.walls);
    this.mode = 'stock';
    this.deviation = null;
  }

  setMode(mode) { this.mode = mode; }

  /** Met à jour la surface avec une carte des hauteurs (Float32Array de la simulation). */
  update(Z, deviation = null) {
    const { nx, ny } = this.sim.grid, step = this.step, inside = this.sim.inside;
    const pos = this.geo.attributes.position.array, col = this.geo.attributes.color.array;
    const top = this.sim.init.find((v) => v > -1e8) ?? 0;
    const base = [0.85, 0.71, 0.49];
    for (let j = 0; j < this.vy; j++) for (let i = 0; i < this.vx; i++) {
      const k = j * this.vx + i;
      const c = Math.min(ny - 1, j * step) * nx + Math.min(nx - 1, i * step);
      const z = inside[c] ? Z[c] : 0;
      pos[k * 3 + 2] = z;
      let r = base[0], g = base[1], b = base[2];
      if (!inside[c]) { r = g = b = 0.5; }
      else if (this.mode === 'compare' && deviation) {
        const d = deviation[c];
        if (Number.isNaN(d)) { const s = z < top - 0.01 ? 0.78 : 1; r = base[0] * s; g = base[1] * s; b = base[2] * s; }
        else if (d < -0.05) { r = 0.86; g = 0.2; b = 0.25; }
        else if (d <= 0.05) { r = 0.3; g = 0.7; b = 0.3; }
        else { const t = Math.min(1, d / 2); r = 0.45 - 0.25 * t; g = 0.65 - 0.3 * t; b = 0.95; }
      } else if (z < top - 0.01) { r *= 0.82; g *= 0.82; b *= 0.85; } // surface usinée : un peu plus sombre
      col[k * 3] = r; col[k * 3 + 1] = g; col[k * 3 + 2] = b;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
    this.geo.computeVertexNormals();
    const wpos = this.wgeo.attributes.position.array;
    this.border.forEach((v, k) => {
      wpos[k * 6] = pos[v * 3]; wpos[k * 6 + 1] = pos[v * 3 + 1]; wpos[k * 6 + 2] = pos[v * 3 + 2];
      wpos[k * 6 + 3] = pos[v * 3]; wpos[k * 6 + 4] = pos[v * 3 + 1]; wpos[k * 6 + 5] = 0;
    });
    this.wgeo.attributes.position.needsUpdate = true;
    this.wgeo.computeVertexNormals();
    this.geo.computeBoundingSphere(); this.wgeo.computeBoundingSphere();
  }

  dispose() { disposeTree(this.root); }
}

/** Outil seul (pour les vues sans machine) : cylindre posé sur sa pointe en (0,0,0). */
export function toolObject(tool) {
  const g = new THREE.Group();
  if (!tool) return g;
  const R = tool.d / 2, L = tool.stickout;
  const m = new THREE.MeshStandardMaterial({ color: '#e8b04a', metalness: 0.5, roughness: 0.35 });
  const c = new THREE.Mesh(new THREE.CylinderGeometry(R, R, L, 24), m);
  c.rotation.x = Math.PI / 2; c.position.z = L / 2 + (tool.type === 'ball' ? R : 0);
  g.add(c);
  if (tool.type === 'ball') { const s = new THREE.Mesh(new THREE.SphereGeometry(R, 24, 12), m); s.position.z = R; g.add(s); }
  return g;
}
