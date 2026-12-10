// Bibliothèque d'outils (gardée dans le navigateur) et conditions de coupe par matière.
//
// Outil : { id, number (T), name, type, d, r, angle, flutes, fluteLen, stickout, shankD,
//           rpm, feed, plunge, ap (passe maxi en Z), ae (pas latéral, % du diamètre) }
// type : 'flat' (fraise plate), 'ball' (hémisphérique), 'bull' (torique, rayon de coin r),
//        'vbit' (fraise à graver / chanfreiner, angle), 'drill' (foret, angle de pointe).

const KEY = 'mm.tools';

export const TOOL_TYPES = [
  ['flat', 'Fraise plate'], ['ball', 'Fraise boule'], ['bull', 'Fraise torique'], ['vbit', 'Fraise en V'], ['drill', 'Foret'],
];
export const toolTypeName = (t) => (TOOL_TYPES.find(([k]) => k === t) || [t, t])[1];

/** Matières usinées : vitesse de coupe (m/min) et avance par dent (mm) pour une fraise de 6 mm environ. */
export const MATERIALS = [
  { id: 'bois', name: 'Bois tendre', vc: 400, fz: 0.08 },
  { id: 'dur', name: 'Bois dur / contreplaqué', vc: 300, fz: 0.06 },
  { id: 'mdf', name: 'MDF', vc: 350, fz: 0.07 },
  { id: 'mousse', name: 'Mousse / Ureol', vc: 300, fz: 0.15 },
  { id: 'pvc', name: 'PVC / Dibond', vc: 250, fz: 0.05 },
  { id: 'pmma', name: 'Plexiglas (PMMA)', vc: 200, fz: 0.04 },
  { id: 'alu', name: 'Aluminium', vc: 150, fz: 0.025 },
  { id: 'laiton', name: 'Laiton', vc: 100, fz: 0.02 },
];

/** Vitesse de rotation et avance conseillées. */
export function cuttingData(tool, mat, maxRpm = 24000) {
  const d = Math.max(0.5, tool.d);
  const rpm = Math.min(maxRpm, Math.round((mat.vc * 1000) / (Math.PI * d) / 100) * 100);
  const fz = mat.fz * Math.min(1.6, Math.max(0.3, d / 6)); // avance par dent selon le diamètre
  const feed = Math.round(rpm * Math.max(1, tool.flutes || 2) * fz / 10) * 10;
  return { rpm, feed, plunge: Math.round(feed / 3 / 10) * 10 };
}

const DEFAULT_TOOLS = [
  { number: 1, name: 'Fraise plate Ø6 2 dents', type: 'flat', d: 6, flutes: 2, fluteLen: 22, stickout: 30, shankD: 6, rpm: 18000, feed: 1500, plunge: 400, ap: 2, ae: 45 },
  { number: 2, name: 'Fraise plate Ø3 2 dents', type: 'flat', d: 3, flutes: 2, fluteLen: 12, stickout: 20, shankD: 3.175, rpm: 20000, feed: 900, plunge: 250, ap: 1, ae: 40 },
  { number: 3, name: 'Fraise boule Ø6', type: 'ball', d: 6, flutes: 2, fluteLen: 22, stickout: 30, shankD: 6, rpm: 18000, feed: 1800, plunge: 500, ap: 1, ae: 10 },
  { number: 4, name: 'Fraise boule Ø3', type: 'ball', d: 3, flutes: 2, fluteLen: 12, stickout: 22, shankD: 3.175, rpm: 20000, feed: 1200, plunge: 300, ap: 0.5, ae: 10 },
  { number: 5, name: 'Foret Ø3', type: 'drill', d: 3, angle: 118, flutes: 2, fluteLen: 30, stickout: 35, shankD: 3, rpm: 6000, feed: 300, plunge: 150, ap: 3, ae: 100 },
  { number: 6, name: 'Fraise en V 90°', type: 'vbit', d: 6, angle: 90, flutes: 1, fluteLen: 6, stickout: 25, shankD: 6, rpm: 18000, feed: 800, plunge: 300, ap: 1, ae: 30 },
];

const newId = () => 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export function normalizeTool(t) {
  return {
    id: t.id || newId(), number: 1, name: 'Outil', type: 'flat', d: 6, r: 0, angle: 90, flutes: 2,
    fluteLen: 20, stickout: 30, shankD: 6, rpm: 18000, feed: 1200, plunge: 300, ap: 1.5, ae: 40, ...t,
  };
}

class ToolLibrary extends EventTarget {
  constructor() {
    super();
    let list = null;
    try { list = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { list = null; }
    this.list = (list && list.length ? list : DEFAULT_TOOLS).map(normalizeTool);
    if (!list) this.save();
  }
  save() { localStorage.setItem(KEY, JSON.stringify(this.list)); this.dispatchEvent(new Event('change')); }
  get(id) { return this.list.find((t) => t.id === id) || null; }
  /** Outil d'un id, ou le premier d'un type compatible. */
  resolve(id, types = null) {
    return this.get(id) || (types && this.list.find((t) => types.includes(t.type))) || this.list[0] || null;
  }
  put(tool) {
    const t = normalizeTool(tool);
    const i = this.list.findIndex((x) => x.id === t.id);
    if (i >= 0) this.list[i] = t; else this.list.push(t);
    this.list.sort((a, b) => a.number - b.number);
    this.save();
    return t;
  }
  remove(id) { this.list = this.list.filter((t) => t.id !== id); this.save(); }
  nextNumber() { return this.list.reduce((m, t) => Math.max(m, t.number), 0) + 1; }
}

export const tools = new ToolLibrary();

export function toolLabel(t) {
  if (!t) return '—';
  return `T${t.number} · ${t.name}`;
}
