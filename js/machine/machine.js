// Définition d'une fraiseuse CNC 3 axes.
//
// Repère machine : X vers la droite, Y vers l'arrière, Z vers le haut. X0 Y0 : coin avant gauche de la course.
// Z machine : 0 en haut (après la prise d'origine), négatif en descendant (convention GRBL / FluidNC).
// Dans la vue 3D, le dessus de la table est à la hauteur 0 et le nez de broche est à `noseZ` quand Z = 0.

export const CONTROLLERS = [
  { id: 'grbl', label: 'GRBL / grblHAL (USB)' },
  { id: 'fluidnc', label: 'FluidNC (WiFi)' },
];

export const TOOL_CHANGES = [
  ['manual', 'Manuel (pause M0)'],
  ['m6', 'M6 Tn'],
  ['split', 'Un fichier par outil'],
];

export const COOLANTS = [['none', 'Aucun'], ['m7', 'Brouillard (M7)'], ['m8', 'Arrosage (M8)']];

export const PARTS = [
  { id: 'frame', label: 'Bâti', moves: [] },
  { id: 'table', label: 'Table', moves: [] },
  { id: 'gantry', label: 'Portique (axe Y)', moves: ['y'] },
  { id: 'carriage', label: 'Chariot (axe X)', moves: ['x', 'y'] },
  { id: 'spindle', label: 'Broche (axe Z)', moves: ['x', 'y', 'z'] },
];

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

export function defaultMachine(name = 'Ma fraiseuse') {
  return {
    id: uid(),
    name,
    controller: 'grbl',
    travel: { x: 600, y: 400, z: 100 },
    table: { width: 640, depth: 440, thickness: 20, offsetX: -20, offsetY: -20 }, // table : coin avant gauche depuis X0 Y0
    noseZ: 200,                                    // hauteur du nez de broche au-dessus de la table, Z en haut
    spindle: { min: 8000, max: 24000, dwell: 3, holderD: 35, holderLen: 45 },
    coolant: 'none',
    toolChange: 'manual',
    feed: { rapid: 3000, max: 4000 },              // vitesse des déplacements à vide, avance maxi en coupe
    safe: 3,                                       // garde au-dessus de la matière pour les déplacements rapides
    connection: { host: '', port: 80, storage: 'sd' },
    motors: {
      x: { steps: 200, micro: 8, pitch: 8 },
      y: { steps: 200, micro: 8, pitch: 8 },
      z: { steps: 200, micro: 8, pitch: 8 },
    },
    models: {},
    createdAt: new Date().toISOString(),
  };
}

export function normalizeMachine(m) {
  const d = defaultMachine(m.name || 'Machine');
  return {
    ...d, ...m,
    travel: { ...d.travel, ...(m.travel || {}) },
    table: { ...d.table, ...(m.table || {}) },
    spindle: { ...d.spindle, ...(m.spindle || {}) },
    feed: { ...d.feed, ...(m.feed || {}) },
    connection: { ...d.connection, ...(m.connection || {}) },
    motors: Object.fromEntries(Object.entries(d.motors).map(([k, v]) => [k, { ...v, ...((m.motors || {})[k] || {}) }])),
    models: { ...(m.models || {}) },
    id: m.id || d.id,
  };
}

export const stepsPerMm = (m, a) => { const mo = m.motors[a]; return (mo.steps * mo.micro) / mo.pitch; };

export function machineSummary(m) {
  const c = CONTROLLERS.find((x) => x.id === m.controller);
  return `Course ${m.travel.x} × ${m.travel.y} × ${m.travel.z} mm · ${c ? c.label.split(' ')[0] : m.controller} · broche ${m.spindle.max} tr/min`;
}

export function checkMachine(m) {
  const out = [];
  const pos = (v) => typeof v === 'number' && v > 0;
  if (!m.name || !m.name.trim()) out.push({ level: 'error', text: 'Donne un nom à la machine.' });
  if (!pos(m.travel.x) || !pos(m.travel.y) || !pos(m.travel.z)) out.push({ level: 'error', text: 'Les courses X, Y et Z doivent être positives.' });
  if (!pos(m.table.width) || !pos(m.table.depth)) out.push({ level: 'error', text: 'Les dimensions de la table doivent être positives.' });
  if (!pos(m.noseZ)) out.push({ level: 'error', text: 'La hauteur sous la broche doit être positive.' });
  if (m.noseZ - m.travel.z > 60) out.push({ level: 'warn', text: `Broche en bas, le nez reste à ${Math.round(m.noseZ - m.travel.z)} mm de la table : les outils courts n'atteindront pas les pièces fines (prévois un martyr ou des cales).` });
  if (!pos(m.spindle.max) || m.spindle.min > m.spindle.max) out.push({ level: 'error', text: 'Broche : la vitesse maxi doit être positive et plus grande que la mini.' });
  if (!pos(m.feed.rapid) || !pos(m.feed.max)) out.push({ level: 'error', text: 'Les vitesses de déplacement doivent être positives.' });
  for (const a of ['x', 'y', 'z']) {
    const mo = m.motors[a];
    if (!pos(mo.steps) || !pos(mo.micro) || !pos(mo.pitch)) { out.push({ level: 'error', text: `Moteur ${a.toUpperCase()} : pas, micropas et mm par tour doivent être positifs.` }); break; }
  }
  return out;
}
