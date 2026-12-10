// Page « Outils » : bibliothèque de fraises et forets, conditions de coupe par matière, programmes rapides.
import * as THREE from 'three';
import { h, icon, toast, fmt, numberInput, segmented, choiceDialog } from './dom.js';
import { Viewer } from '../viewer/viewer.js';
import { tools, TOOL_TYPES, toolTypeName, MATERIALS, cuttingData } from '../cam/tools.js';
import { machines } from '../machine/machineStore.js';
import { toolObject } from '../viewer/camScene.js';
import { disposeTree } from '../machine/machineModel.js';
import { buildGcode } from '../cam/gcode.js';
import { downloadBlob } from '../io/files.js';

export function createToolsPage({ leftEl, viewEl, rightEl }) {
  const viewer = new Viewer(viewEl);
  const holder = new THREE.Group();
  viewer.world.add(holder);
  let selId = tools.list[0] ? tools.list[0].id : null;
  let mat = localStorage.getItem('mm.material') || MATERIALS[0].id;
  let selfEdit = false;

  const sel = () => tools.get(selId);

  function renderLeft() {
    leftEl.innerHTML = '';
    const list = h('ul', { class: 'piece-list' });
    for (const t of tools.list) {
      list.append(h('li', { class: 'piece' + (t.id === selId ? ' sel' : ''), onclick: () => { selId = t.id; renderAll(); } },
        h('span', { class: 'tool-num' }, `T${t.number}`),
        h('div', { class: 'p-text' }, h('div', { class: 'p-name' }, t.name), h('div', { class: 'p-sub' }, `${toolTypeName(t.type)} Ø${fmt(t.d)} · ${fmt(t.rpm, 0)} tr/min · ${fmt(t.feed, 0)} mm/min`))));
    }
    leftEl.append(h('section', { class: 'card grow-card' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Bibliothèque d’outils ', h('span', { class: 'count' }, String(tools.list.length)))),
      list,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', onclick: () => { const t = tools.put({ number: tools.nextNumber(), name: 'Nouvelle fraise', type: 'flat', d: 6 }); selId = t.id; renderAll(); } }, icon('plus'), 'Nouvel outil'),
        h('button', { class: 'btn', disabled: !sel(), onclick: () => { const s = sel(); const t = tools.put({ ...s, id: undefined, number: tools.nextNumber(), name: s.name + ' (copie)' }); selId = t.id; renderAll(); } }, icon('copy'), 'Dupliquer')),
      h('p', { class: 'hint small' }, 'Les outils sont gardés dans ce navigateur. Le numéro T est celui du changeur ou de ta liste d’outils.')));
  }

  function renderRight() {
    rightEl.innerHTML = '';
    const t = sel();
    if (!t) { rightEl.append(h('section', { class: 'card' }, h('p', { class: 'hint' }, 'Ajoute un outil à gauche.'))); return; }
    const upd = (patch, rerender = false) => { selfEdit = !rerender; tools.put({ ...sel(), ...patch }); selfEdit = false; if (rerender) renderAll(); else { renderLeft(); drawTool(); } };
    const num = (label, key, opts = {}) => {
      const n = numberInput({ value: t[key], step: opts.step || 0.1, unit: opts.unit ?? 'mm', onInput: (v) => upd({ [key]: opts.min !== undefined ? Math.max(opts.min, v) : v }) });
      return h('label', { class: 'field', title: opts.hint || '' }, h('span', {}, label), n.wrap);
    };
    const section = (title, ...body) => h('section', { class: 'card' }, h('h2', {}, title), ...body);
    const name = h('input', { type: 'text', value: t.name });
    name.addEventListener('input', () => upd({ name: name.value }));
    rightEl.append(h('div', { class: 'tool-head' },
      h('div', { class: 'title' }, `T${t.number} · ${t.name}`),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn danger', onclick: remove }, icon('trash'), 'Supprimer'))));
    rightEl.append(section('Outil',
      h('div', { class: 'grid2' }, num('Numéro (T)', 'number', { step: 1, min: 1, unit: '' }), h('label', { class: 'field' }, h('span', {}, 'Nom'), name)),
      h('div', { class: 'field' }, h('span', {}, 'Type'), segmented(TOOL_TYPES.map(([k, l]) => [k, l.replace('Fraise ', '')]), t.type, (v) => upd({ type: v }, true))),
      h('div', { class: 'grid3' },
        num('Diamètre', 'd', { min: 0.1 }),
        t.type === 'bull' ? num('Rayon de coin', 'r', { min: 0 }) : null,
        t.type === 'vbit' || t.type === 'drill' ? num('Angle de pointe', 'angle', { unit: '°', step: 1, min: 10 }) : null,
        num('Dents', 'flutes', { step: 1, min: 1, unit: '' }),
        num('Longueur coupante', 'fluteLen', { min: 0.5 }),
        num('Longueur sortie', 'stickout', { min: 1, hint: 'Longueur qui dépasse de la pince : profondeur maxi avant que la pince touche' }),
        num('Ø de queue', 'shankD', { min: 0.5 }))));
    rightEl.append(section('Conditions de coupe',
      h('div', { class: 'grid3' },
        num('Rotation', 'rpm', { unit: 'tr/min', step: 100, min: 0 }),
        num('Avance', 'feed', { unit: 'mm/min', step: 10, min: 1 }),
        num('Plongée', 'plunge', { unit: 'mm/min', step: 10, min: 1 }),
        num('Passe en Z maxi', 'ap', { min: 0.05, hint: 'Profondeur par passe en ébauche' }),
        num('Pas latéral', 'ae', { unit: '% Ø', step: 1, min: 1, hint: 'Engagement latéral en ébauche, en % du diamètre' })),
      calculator(t, upd)));
    rightEl.append(quickPrograms());
  }

  function calculator(t, upd) {
    const m = MATERIALS.find((x) => x.id === mat) || MATERIALS[0];
    const mx = machines.current ? machines.current.spindle.max : 24000;
    const c = cuttingData(t, m, mx);
    const select = h('select', {}, ...MATERIALS.map((x) => h('option', { value: x.id, selected: x.id === m.id }, x.name)));
    select.addEventListener('change', () => { mat = select.value; localStorage.setItem('mm.material', mat); renderRight(); });
    return h('div', { class: 'calc' },
      h('label', { class: 'field' }, h('span', {}, 'Calcul pour la matière'), select),
      h('div', { class: 'sim-facts' },
        h('div', { class: 'fact' }, h('span', {}, 'Rotation'), h('b', {}, `${fmt(c.rpm, 0)} tr/min`)),
        h('div', { class: 'fact' }, h('span', {}, 'Avance'), h('b', {}, `${fmt(c.feed, 0)} mm/min`)),
        h('div', { class: 'fact' }, h('span', {}, 'Plongée'), h('b', {}, `${fmt(c.plunge, 0)} mm/min`))),
      h('button', { class: 'btn small', onclick: () => upd({ rpm: c.rpm, feed: c.feed, plunge: c.plunge }, true) }, 'Appliquer à l’outil'),
      h('p', { class: 'hint small' }, `Vitesse de coupe ${m.vc} m/min, ${m.fz} mm par dent (ajusté au diamètre), broche limitée à ${fmt(mx, 0)} tr/min. Valeurs de départ : écoute la coupe et ajuste.`));
  }

  async function remove() {
    const t = sel();
    const r = await choiceDialog({ title: 'Supprimer l’outil', message: h('span', {}, 'Supprimer ', h('b', {}, `T${t.number} ${t.name}`), ' ? Les opérations qui l’utilisent prendront un autre outil.'), buttons: [{ label: 'Annuler', value: null, kind: 'ghost' }, { label: 'Supprimer', value: 'ok', kind: 'danger' }] });
    if (r !== 'ok') return;
    tools.remove(t.id);
    selId = tools.list[0] ? tools.list[0].id : null;
    renderAll();
  }

  // ---------------------------------------------------------------- programmes rapides
  const quick = JSON.parse(localStorage.getItem('mm.quick') || 'null') || { kind: 'face', w: 200, l: 150, depth: 0.5, step: 0.5, over: 70, nx: 4, ny: 3, px: 20, py: 20, ddepth: 5, peck: 2 };
  function quickPrograms() {
    const save = () => localStorage.setItem('mm.quick', JSON.stringify(quick));
    const num = (label, key, opts = {}) => {
      const n = numberInput({ value: quick[key], step: opts.step || 1, unit: opts.unit ?? 'mm', onInput: (v) => { quick[key] = v; save(); } });
      return h('label', { class: 'field', title: opts.hint || '' }, h('span', {}, label), n.wrap);
    };
    const body = quick.kind === 'face'
      ? [h('div', { class: 'grid3' }, num('Longueur X', 'w'), num('Largeur Y', 'l'), num('Profondeur', 'depth', { step: 0.1 }), num('Passe en Z', 'step', { step: 0.1 }), num('Recouvrement', 'over', { unit: '% Ø' })),
        h('p', { class: 'hint small' }, 'Surface la zone X0 Y0 → X Y depuis le zéro actuel (Z0 = dessus) : martyr, plateau, dessus d’un brut.')]
      : [h('div', { class: 'grid3' }, num('Trous en X', 'nx', { unit: '' }), num('Trous en Y', 'ny', { unit: '' }), num('Entraxe X', 'px'), num('Entraxe Y', 'py'), num('Profondeur', 'ddepth', { step: 0.5 }), num('Débourrage', 'peck', { step: 0.5 })),
        h('p', { class: 'hint small' }, 'Grille de trous à partir du zéro actuel (premier trou en X0 Y0).')];
    return h('section', { class: 'card' },
      h('h2', {}, 'Programmes rapides'),
      segmented([['face', 'Surfaçage'], ['grid', 'Perçage en grille']], quick.kind, (v) => { quick.kind = v; save(); renderRight(); }),
      ...body,
      h('button', { class: 'btn primary', onclick: makeQuick }, icon('download'), `G-code avec T${sel() ? sel().number : '?'}`));
  }

  function makeQuick() {
    const t = sel(), m = machines.current;
    if (!t || !m) { toast(m ? 'Choisis un outil.' : 'Crée d’abord ta machine.', 'warn'); return; }
    const safe = m.safe, moves = [];
    const R = t.d / 2;
    let size;
    if (quick.kind === 'face') {
      const step = Math.max(0.1, (t.d * Math.min(95, Math.max(10, 100 - quick.over))) / 100);
      const n = Math.max(1, Math.ceil(Math.max(0.01, quick.depth) / Math.max(0.05, quick.step)));
      for (let k = 1; k <= n; k++) {
        const z = -(quick.depth * k) / n;
        let dir = 1;
        moves.push({ t: 'r', x: -R - 2, y: 0, z: safe }, { t: 'p', x: -R - 2, y: 0, z });
        for (let y = 0; y <= quick.l + 1e-9; y += step) {
          const x0 = dir > 0 ? -R - 2 : quick.w + R + 2, x1 = dir > 0 ? quick.w + R + 2 : -R - 2;
          moves.push({ t: 'f', x: x0, y, z }, { t: 'f', x: x1, y, z });
          dir = -dir;
        }
        moves.push({ t: 'r', x: moves[moves.length - 1].x, y: moves[moves.length - 1].y, z: safe });
      }
      size = [quick.w, quick.l, quick.depth];
    } else {
      for (let j = 0; j < quick.ny; j++) for (let i0 = 0; i0 < quick.nx; i0++) {
        const i = j % 2 ? quick.nx - 1 - i0 : i0;
        const x = i * quick.px, y = j * quick.py;
        moves.push({ t: 'r', x, y, z: safe });
        let z = 0;
        while (z > -quick.ddepth + 1e-9) {
          const nz = Math.max(-quick.ddepth, z - (quick.peck > 0 ? quick.peck : quick.ddepth));
          if (z < 0) moves.push({ t: 'r', x, y, z: z + 0.5 });
          moves.push({ t: 'p', x, y, z: nz }, { t: 'r', x, y, z: safe });
          z = nz;
        }
      }
      size = [(quick.nx - 1) * quick.px, (quick.ny - 1) * quick.py, quick.ddepth];
    }
    const name = quick.kind === 'face' ? 'Surfaçage' : 'Perçage en grille';
    const ctx = { origin: [0, 0, 0], clearZ: safe + 10, setup: { stock: { size, shape: 'box' }, origin: [0, 0, 0] } };
    const item = { op: { id: 'q', name, type: quick.kind === 'face' ? 'face' : 'drill' }, tool: t, v: { rpm: Math.min(m.spindle.max, t.rpm), feed: Math.min(m.feed.max, t.feed), plunge: t.plunge }, moves };
    const files = buildGcode({ ctx, items: [item] }, { ...m, toolChange: 'manual' }, quick.kind === 'face' ? 'surfacage' : 'percage');
    for (const f of files) downloadBlob(new Blob([f.text], { type: 'text/plain' }), f.name);
    toast(`${files[0].name} : ${fmt(files[0].lines, 0)} lignes.`);
  }

  // ---------------------------------------------------------------- vue 3D de l'outil
  function drawTool() {
    for (const c of [...holder.children]) { holder.remove(c); disposeTree(c); }
    const t = sel();
    if (!t) return;
    holder.add(toolObject(t));
  }
  function setView(name) {
    const t = sel();
    const s = t ? Math.max(t.stickout, t.d * 3) : 40;
    const b = { min: [-s / 2, -s / 2, 0], max: [s / 2, s / 2, s], size: [s, s, s], center: [0, 0, s / 2] };
    viewer.setView(name, b);
  }

  function renderAll() { renderLeft(); renderRight(); drawTool(); }
  tools.addEventListener('change', () => { if (!selfEdit) { if (!sel()) selId = tools.list[0] ? tools.list[0].id : null; renderLeft(); } });

  function open() { if (!sel()) selId = tools.list[0] ? tools.list[0].id : null; renderAll(); setView('iso'); }
  return { viewer, open, setView, select: (id) => { selId = id; } };
}
