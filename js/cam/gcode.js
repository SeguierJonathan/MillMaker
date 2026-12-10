// G-code d'un programme de fraisage 3 axes (GRBL / grblHAL / FluidNC).
// Coordonnées depuis le zéro pièce (G54) ; le repère du brut est décalé de ctx.origin.
import { opType } from './ops.js';
import { toolTypeName } from './tools.js';

const n3 = (v) => { const s = (Math.round(v * 1000) / 1000).toFixed(3).replace(/\.?0+$/, ''); return s === '-0' ? '0' : s; };

/**
 * program : résultat de computeProgram. Retourne [{ name, text, tools:[numéros], lines }] :
 * un seul fichier, ou un par outil si machine.toolChange === 'split'.
 */
export function buildGcode(program, machine, projectName = 'piece') {
  const { ctx, items } = program;
  const list = items.filter((it) => it.tool && it.moves.length);
  if (!ctx || !list.length) return [];
  const split = machine.toolChange === 'split';
  const groups = [];
  for (const it of list) {
    const last = groups[groups.length - 1];
    if (split && last && last.tool.id === it.tool.id) last.items.push(it);
    else if (split) groups.push({ tool: it.tool, items: [it] });
    else if (last) last.items.push(it);
    else groups.push({ tool: it.tool, items: [it] });
  }
  const base = (projectName || 'piece').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w\-]+/g, '_');
  // Numéro du premier mouvement de chaque opération dans la suite complète (celle de la simulation)
  const total = list.reduce((s, it) => s + it.moves.length, 0);
  let acc = 0;
  const first = new Map(list.map((it) => { const v = acc; acc += it.moves.length; return [it, v]; }));
  return groups.map((g, k) => {
    const moveLine = new Int32Array(total).fill(-1);
    const L = file(g.items, ctx, machine, projectName, split ? `${k + 1}/${groups.length}` : null, first, moveLine);
    const text = L.join('\n') + '\n';
    return {
      name: split ? `${base}_${k + 1}_T${g.tool.number}.nc` : `${base}.nc`,
      text, rows: L, moveLine, tools: [...new Set(g.items.map((i) => i.tool.number))], lines: L.length,
    };
  });
}

function file(items, ctx, machine, projectName, part, first, moveLine) {
  const o = ctx.origin, L = [];
  const X = (v) => n3(v - o[0]), Y = (v) => n3(v - o[1]), Z = (v) => n3(v - o[2]);
  const S = ctx.setup.stock;
  L.push(`(MillMaker - ${clean(projectName)}${part ? ' - fichier ' + part : ''})`);
  L.push(`(Machine : ${clean(machine.name)})`);
  L.push(`(Brut : ${n3(S.size[0])} x ${n3(S.size[1])} x ${n3(S.size[2])} mm)`);
  L.push(`(Zero piece G54 : ${originText(ctx)})`);
  for (const it of items) L.push(`(  ${clean(it.op.name)} : T${it.tool.number} ${clean(it.tool.name)})`);
  L.push('G21 G90 G17 G94');
  L.push('G54');
  const clearZ = ctx.clearZ;
  L.push(`G0 Z${Z(clearZ)}`);
  let curTool = null, mode = null, feed = null, rpm = null;
  const p = { x: null, y: null, z: null };
  const coolOn = machine.coolant === 'm7' ? 'M7' : machine.coolant === 'm8' ? 'M8' : null;
  for (const it of items) {
    const t = it.tool, v = it.v;
    L.push('');
    L.push(`(--- ${clean(it.op.name)} : ${opType(it.op.type).name} ---)`);
    if (!curTool || curTool.id !== t.id) {
      if (curTool) { L.push('M5'); if (coolOn) L.push('M9'); }
      L.push(`(Outil T${t.number} : ${clean(t.name)}, ${toolTypeName(t.type).toLowerCase()} D${n3(t.d)})`);
      if (curTool || machine.toolChange !== 'split') {
        if (machine.toolChange === 'm6') L.push(`T${t.number} M6`);
        else if (machine.toolChange === 'manual' && curTool) L.push(`G0 Z${Z(clearZ)}`, `(Changer l outil : T${t.number} ${clean(t.name)}, refaire le zero Z)`, 'M0');
      }
      curTool = t; rpm = null;
      mode = null; p.x = p.y = p.z = null;
    }
    if (rpm !== v.rpm) {
      L.push(`S${Math.round(v.rpm)} M3`);
      if (machine.spindle.dwell > 0) L.push(`G4 P${n3(machine.spindle.dwell)}`);
      if (coolOn) L.push(coolOn);
      rpm = v.rpm;
    }
    const m0 = first.get(it);
    for (let q = 0; q < it.moves.length; q++) {
      const m = it.moves[q];
      moveLine[m0 + q] = L.length - 1; // ligne courante si le mouvement ne produit rien
      const g = m.t === 'r' ? 'G0' : 'G1';
      let s = '';
      if (p.x === null || n3(m.x) !== n3(p.x)) s += ` X${X(m.x)}`;
      if (p.y === null || n3(m.y) !== n3(p.y)) s += ` Y${Y(m.y)}`;
      if (p.z === null || n3(m.z) !== n3(p.z)) s += ` Z${Z(m.z)}`;
      if (!s) continue;
      let line = (g !== mode ? g : '') + s;
      if (g === 'G1') {
        const f = Math.round(m.t === 'p' ? v.plunge : v.feed);
        if (f !== feed) { line += ` F${f}`; feed = f; }
      }
      L.push(line.trim());
      moveLine[m0 + q] = L.length - 1;
      mode = g;
      p.x = m.x; p.y = m.y; p.z = m.z;
    }
  }
  L.push('');
  L.push(`G0 Z${Z(clearZ)}`);
  L.push('M5');
  if (coolOn) L.push('M9');
  L.push('M30');
  return L;
}

export function originText(ctx) {
  const s = ctx.setup, S = s.stock.size, o = ctx.origin;
  const ax = (v, L) => (Math.abs(v) < 1e-6 ? 'min' : Math.abs(v - L) < 1e-6 ? 'max' : Math.abs(v - L / 2) < 1e-6 ? 'centre' : n3(v));
  const z = Math.abs(o[2] - S[2]) < 1e-6 ? 'dessus du brut' : Math.abs(o[2]) < 1e-6 ? 'dessous du brut' : 'dessus de la piece';
  return `X ${ax(o[0], S[0])}, Y ${ax(o[1], S[1])}, Z ${z}`;
}

const clean = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[()]/g, '').replace(/[^\x20-\x7e]/g, '');
