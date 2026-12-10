// Modèle 3D d'une fraiseuse à portique : géométrie simple générée depuis les dimensions,
// chaque partie pouvant être remplacée par un fichier STL / OBJ importé.
// Repère de la vue : x = X machine, y = Y machine (vers l'arrière), z = hauteur (dessus de la table à 0).
import * as THREE from 'three';
import { PARTS } from './machine.js';
import { machines } from './machineStore.js';

const COLORS = { frame: '#5b6472', table: '#b9c0c9', gantry: '#3d4654', carriage: '#f26b0f', spindle: '#2c323c', tool: '#c9ced6' };

export class MachineModel {
  constructor(machine) {
    this.machine = machine;
    this.root = new THREE.Group();
    this.nodes = {};
    for (const p of PARTS) {
      const n = new THREE.Group();
      n.name = p.id;
      this.nodes[p.id] = n;
      this.root.add(n);
    }
    this.toolNode = new THREE.Group();
    this.nodes.spindle.add(this.toolNode);
    this.tool = null;
    this.pose = { x: 0, y: 0, z: 0 };
    this.ready = this.build();
  }

  async build() {
    const m = this.machine;
    for (const p of PARTS) {
      const node = this.nodes[p.id];
      for (const c of [...node.children]) if (c !== this.toolNode) { node.remove(c); disposeTree(c); }
      const ref = m.models[p.id];
      if (ref && ref.meshId) {
        const rec = await machines.getMesh(ref.meshId);
        if (rec) { node.add(importedPart(rec, ref, COLORS[p.id])); continue; }
      }
      if (ref && ref.hidden) continue;
      node.add(defaultPart(p.id, m));
    }
    this.setTool(this.tool);
    this.setPose(this.pose);
  }

  /** Outil monté : cylindre (ou boule, ou cône) de sa longueur sortie, sous le nez de broche. */
  setTool(tool) {
    this.tool = tool;
    for (const c of [...this.toolNode.children]) { this.toolNode.remove(c); disposeTree(c); }
    if (!tool) return;
    const steel = mat(COLORS.tool, { metalness: 0.7, roughness: 0.3 });
    const flute = mat('#e8b04a', { metalness: 0.5, roughness: 0.35 });
    const R = tool.d / 2, L = tool.stickout, F = Math.min(L, tool.fluteLen);
    const add = (geo, material, z) => { const o = new THREE.Mesh(geo, material); o.rotation.x = Math.PI / 2; o.position.z = z; this.toolNode.add(o); };
    const nose = this.machine.noseZ;
    // Queue
    if (L - F > 0.1) add(new THREE.CylinderGeometry(tool.shankD / 2, tool.shankD / 2, L - F, 24), steel, nose - (L - F) / 2);
    // Partie coupante
    if (tool.type === 'vbit' || tool.type === 'drill') {
      const k = Math.tan(((tool.angle || 90) / 2) * Math.PI / 180);
      const tipH = Math.min(F, R / k);
      if (F - tipH > 0.1) add(new THREE.CylinderGeometry(R, R, F - tipH, 24), flute, nose - L + tipH + (F - tipH) / 2);
      add(new THREE.CylinderGeometry(R, 0.01, tipH, 24), flute, nose - L + tipH / 2);
    } else if (tool.type === 'ball') {
      add(new THREE.CylinderGeometry(R, R, Math.max(0.1, F - R), 24), flute, nose - L + R + Math.max(0.1, F - R) / 2);
      const s = new THREE.Mesh(new THREE.SphereGeometry(R, 24, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), flute);
      s.rotation.x = Math.PI / 2; // demi-sphère du bas (−y) tournée vers −z
      s.position.z = nose - L + R;
      this.toolNode.add(s);
    } else add(new THREE.CylinderGeometry(R, R, F, 24), flute, nose - L + F / 2);
  }

  /** Position machine : x, y en mm depuis l'origine, z ≤ 0 (0 = broche en haut). */
  setPose(p) {
    this.pose = { ...this.pose, ...p };
    const { x, y, z } = this.pose;
    this.nodes.gantry.position.set(0, y, 0);
    this.nodes.carriage.position.set(x, y, 0);
    this.nodes.spindle.position.set(x, y, z);
  }

  /** Hauteur de la pointe de l'outil (vue) pour une position machine z. */
  tipZ(z = this.pose.z) { return this.machine.noseZ - (this.tool ? this.tool.stickout : 0) + z; }

  bounds() {
    const b = new THREE.Box3().setFromObject(this.root);
    return { min: b.min.toArray(), max: b.max.toArray(), size: b.getSize(new THREE.Vector3()).toArray(), center: b.getCenter(new THREE.Vector3()).toArray() };
  }

  dispose() { disposeTree(this.root); }
}

const mat = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.7, metalness: 0.15, ...o });
const box = (x0, x1, y0, y1, z0, z1, material) => {
  const b = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.1, x1 - x0), Math.max(0.1, y1 - y0), Math.max(0.1, z1 - z0)), material);
  b.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  return b;
};

/** Pièces par défaut. Le chariot et la broche sont dessinés autour de x = 0, y = 0 (déplacés par setPose). */
function defaultPart(id, m) {
  const g = new THREE.Group();
  const t = m.table, T = m.travel;
  const top = m.noseZ + 60;                            // dessus de la poutre du portique
  const xL = Math.min(t.offsetX, 0) - 70, xR = Math.max(t.offsetX + t.width, T.x) + 70;
  const y0 = Math.min(t.offsetY, 0) - 40, y1 = Math.max(t.offsetY + t.depth, T.y) + 120;
  switch (id) {
    case 'frame': {
      const mt = mat(COLORS.frame);
      g.add(box(xL - 30, xR + 30, y0, y1, -t.thickness - 60, -t.thickness, mt));            // socle
      g.add(box(xL - 30, xL, y0, y1, -t.thickness, 20, mt));                                // rails Y
      g.add(box(xR, xR + 30, y0, y1, -t.thickness, 20, mt));
      break;
    }
    case 'table': {
      g.add(box(t.offsetX, t.offsetX + t.width, t.offsetY, t.offsetY + t.depth, -t.thickness, 0, mat(COLORS.table, { metalness: 0.4, roughness: 0.5 })));
      // Rainures en T
      const groove = mat('#8d95a0');
      for (let x = t.offsetX + 50; x < t.offsetX + t.width - 20; x += 100) g.add(box(x - 4, x + 4, t.offsetY, t.offsetY + t.depth, -0.6, 0.05, groove));
      break;
    }
    case 'gantry': {
      const mt = mat(COLORS.gantry);
      g.add(box(xL - 30, xL + 10, -60, 60, 20, top, mt));                     // montants
      g.add(box(xR - 10, xR + 30, -60, 60, 20, top, mt));
      g.add(box(xL - 30, xR + 30, 60, 140, top - 110, top, mt));             // poutre (derrière l'axe de broche)
      break;
    }
    case 'carriage': {
      g.add(box(-60, 60, 30, 70, m.noseZ - 30, top + 10, mat(COLORS.carriage)));
      break;
    }
    case 'spindle': {
      const sp = mat(COLORS.spindle, { metalness: 0.4, roughness: 0.45 });
      const body = new THREE.Mesh(new THREE.CylinderGeometry(m.spindle.holderD / 2 + 12, m.spindle.holderD / 2 + 12, 160, 36), sp);
      body.rotation.x = Math.PI / 2; body.position.z = m.noseZ + 40 + 80;
      g.add(body);
      g.add(box(-30, 30, 0, 32, m.noseZ + 40, m.noseZ + 200, sp));      // plaque Z
      const nut = new THREE.Mesh(new THREE.CylinderGeometry(m.spindle.holderD / 2, m.spindle.holderD / 2.6, 40, 32), mat('#9aa1ab', { metalness: 0.7, roughness: 0.3 }));
      nut.rotation.x = Math.PI / 2; nut.position.z = m.noseZ + 20;
      g.add(nut);
      break;
    }
    default:
  }
  return g;
}

function importedPart(rec, ref, fallbackColor) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(rec.positions), 3));
  geo.setIndex(new THREE.BufferAttribute(Uint32Array.from(rec.indices), 1));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: ref.color || fallbackColor, roughness: 0.6, metalness: 0.2, side: THREE.DoubleSide }));
  if (ref.offset) mesh.position.set(ref.offset[0] || 0, ref.offset[1] || 0, ref.offset[2] || 0);
  return mesh;
}

export function disposeTree(o) {
  o.traverse((c) => {
    if (c.geometry) c.geometry.dispose();
    if (c.material) (Array.isArray(c.material) ? c.material : [c.material]).forEach((m) => m.dispose());
  });
}
