// Page « Usinage » : opérations (ordre, outil, réglages) et trajets calculés.
import { h, icon, toast, fmt, numberInput, segmented } from './dom.js';
import { Viewer } from '../viewer/viewer.js';
import { project } from '../core/project.js';
import { computeSetup } from '../cam/setup.js';
import { OP_TYPES, opType, defaultOp, opValues } from '../cam/ops.js';
import { tools, toolLabel, toolTypeName } from '../cam/tools.js';
import { current } from '../cam/current.js';
import { machines } from '../machine/machineStore.js';
import { machineSummary } from '../machine/machine.js';
import { MachineModel } from '../machine/machineModel.js';
import { SetupScene, pathsObject, opColor } from '../viewer/camScene.js';
import { stockBounds } from './prepPage.js';
import { disposeTree } from '../machine/machineModel.js';

export function formatDuration(s) {
  if (!isFinite(s)) return '–';
  s = Math.round(s);
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return hh ? `${hh} h ${String(mm).padStart(2, '0')}` : mm ? `${mm} min ${String(ss).padStart(2, '0')}` : `${ss} s`;
}

export function createCamPage({ leftEl, sideEl, viewEl, statusEl, onTools, onSimulate, onMachine }) {
  const viewer = new Viewer(viewEl);
  const scene = new SetupScene(viewer.world);
  let paths = null, model = null, modelFor = null;
  const show = { all: true, rapids: true, machine: false };
  let selfEdit = false, fitted = false;

  const op = () => project.op(project.selectedOp);
  const itemOf = (id) => (current.program && !current.stale ? current.program.items.find((it) => it.op.id === id) : null)
    || (current.program ? current.program.items.find((it) => it.op.id === id) : null);

  // ---------------------------------------------------------------- liste des opérations
  function renderLeft() {
    leftEl.innerHTML = '';
    const m = machines.current;
    leftEl.append(h('section', { class: 'card' },
      h('h2', {}, 'Machine'),
      m ? h('div', {}, h('div', { class: 'p-name' }, m.name), h('div', { class: 'p-sub' }, machineSummary(m))) : h('button', { class: 'btn primary block', onclick: onMachine }, 'Créer ma machine'),
      h('button', { class: 'btn ghost block', onclick: onTools }, icon('mill'), `Bibliothèque d’outils (${tools.list.length})`)));

    const list = h('ul', { class: 'piece-list ops' });
    project.ops.forEach((o, i) => {
      const it = itemOf(o.id);
      const tool = tools.get(o.toolId);
      const lvl = !o.enabled ? '' : !it ? '' : it.notes.some((n) => n.level === 'error') ? 'error' : it.notes.some((n) => n.level === 'warn') ? 'warn' : 'ok';
      const en = h('input', { type: 'checkbox', checked: o.enabled, title: 'Activer / désactiver', onclick: (e) => e.stopPropagation() });
      en.addEventListener('change', () => project.updateOp(o.id, (c) => { c.enabled = en.checked; }, en.checked ? 'Activer' : 'Désactiver'));
      const li = h('li', { class: 'piece op-item' + (o.id === project.selectedOp ? ' sel' : '') + (o.enabled ? '' : ' hidden-piece') },
        en,
        h('span', { class: 'swatch', style: { background: opColor(i) } }),
        h('div', { class: 'p-text' },
          h('div', { class: 'p-name' }, `${i + 1}. ${o.name}`),
          h('div', { class: 'p-sub' }, `${tool ? `T${tool.number} Ø${fmt(tool.d)}` : 'outil ?'}${it && it.tool ? ` · ${formatDuration(it.time)}` : ''}`)),
        lvl ? h('span', { class: 'status-dot ' + lvl }) : null);
      li.addEventListener('click', () => project.selectOp(o.id));
      list.append(li);
    });
    if (!project.ops.length) list.append(h('li', { class: 'list-empty' }, 'Aucune opération. Ajoute-en une ci-dessous, ou clique sur « Programme type ».'));
    const adds = h('div', { class: 'btn-grid' }, ...OP_TYPES.map((t) => h('button', { class: 'btn small', title: t.hint, onclick: () => addOp(t.id) }, icon('plus'), t.name)));
    const total = current.program ? current.program.items.reduce((s, it) => s + (it.time || 0), 0) : 0;
    leftEl.append(h('section', { class: 'card grow-card' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Opérations ', h('span', { class: 'count' }, String(project.ops.length))),
        total ? h('span', { class: 'p-sub' }, `≈ ${formatDuration(total)}`) : null),
      list,
      h('div', { class: 'p-sub' }, 'Ajouter :'),
      adds,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', title: 'Surfaçage, ébauche, finitions et contournage avec les outils de la bibliothèque', onclick: templateProgram }, 'Programme type'),
        h('button', { class: 'btn primary', onclick: onSimulate }, icon('play'), 'Simuler'))));
  }

  function bestTool(type) {
    const want = opType(type).tools;
    for (const t of want) { const c = tools.list.filter((x) => x.type === t).sort((a, b) => b.d - a.d)[0]; if (c) return c; }
    return tools.list[0] || null;
  }
  function addOp(type) {
    if (!project.bodies.length) { toast('Importe d’abord la pièce (Préparation).', 'warn'); return; }
    project.addOp(defaultOp(type, bestTool(type)));
  }
  function templateProgram() {
    if (!project.bodies.length) { toast('Importe d’abord la pièce (Préparation).', 'warn'); return; }
    const flat = tools.list.filter((t) => t.type === 'flat').sort((a, b) => b.d - a.d);
    const ball = tools.list.filter((t) => t.type === 'ball').sort((a, b) => b.d - a.d);
    const big = flat[0] || tools.list[0], fin = ball[ball.length - 1] || ball[0] || big;
    const ops = [defaultOp('face', big), defaultOp('rough', big), defaultOp('parallel', ball[0] || big), defaultOp('waterline', fin), defaultOp('contour', big)];
    project.commit('Programme type', () => { project.ops = [...project.ops, ...ops]; project.selectedOp = ops[0].id; });
    toast('Programme type ajouté : vérifie les outils et les profondeurs de chaque opération.');
  }

  // ---------------------------------------------------------------- réglages de l'opération
  function renderSide() {
    sideEl.innerHTML = '';
    const o = op();
    if (!o) { sideEl.append(h('section', { class: 'card' }, h('h2', {}, 'Opération'), h('p', { class: 'hint' }, 'Choisis ou ajoute une opération à gauche.'))); return; }
    const t = opType(o.type);
    const tool = tools.resolve(o.toolId, t.tools);
    const v = tool ? opValues(o, tool, machines.current) : null;
    const upd = (label, fn, key = null, rerender = false) => { selfEdit = !rerender; project.updateOp(o.id, fn, label, key); selfEdit = false; };
    const section = (title, ...body) => h('section', { class: 'card' }, h('h2', {}, title), ...body);
    // Champ numérique : vide = valeur par défaut (affichée en grisé)
    const opt = (label, key, placeholder, opts = {}) => {
      const input = h('input', { type: 'number', step: opts.step || 0.1, value: o[key] ?? '', placeholder: placeholder ?? '' });
      input.addEventListener('input', () => {
        const s = input.value.trim();
        const val = s === '' ? null : parseFloat(s);
        if (s !== '' && !isFinite(val)) return;
        upd(label, (c) => { c[key] = val === null ? null : opts.min !== undefined ? Math.max(opts.min, val) : val; }, key);
      });
      return h('label', { class: 'field', title: opts.hint || '' }, h('span', {}, label), h('div', { class: 'unit-input' }, input, h('em', {}, opts.unit ?? 'mm')));
    };
    const num = (label, key, opts = {}) => {
      const n = numberInput({ value: o[key], step: opts.step || 0.1, unit: opts.unit ?? 'mm', onInput: (val) => upd(label, (c) => { c[key] = opts.min !== undefined ? Math.max(opts.min, val) : val; }, key) });
      return h('label', { class: 'field', title: opts.hint || '' }, h('span', {}, label), n.wrap);
    };
    const check = (label, key, rerender = false) => {
      const cb = h('input', { type: 'checkbox', checked: !!o[key] });
      cb.addEventListener('change', () => upd(label, (c) => { c[key] = cb.checked; }, null, rerender));
      return h('label', { class: 'check' }, cb, label);
    };
    const name = h('input', { type: 'text', value: o.name });
    name.addEventListener('input', () => upd('Nom', (c) => { c.name = name.value; }, 'name'));
    sideEl.append(h('div', { class: 'tool-head' },
      h('div', { class: 'title' }, t.name),
      h('label', { class: 'field' }, h('span', {}, 'Nom'), name),
      h('p', { class: 'hint small' }, t.hint),
      h('div', { class: 'op-actions' },
        h('button', { class: 'btn small', title: 'Monter', onclick: () => project.moveOp(o.id, -1) }, icon('up')),
        h('button', { class: 'btn small', title: 'Descendre', onclick: () => project.moveOp(o.id, 1) }, icon('down')),
        h('button', { class: 'btn small', onclick: () => project.duplicateOp(o.id) }, icon('copy'), 'Dupliquer'),
        h('button', { class: 'btn small danger', onclick: () => project.removeOp(o.id) }, icon('trash'), 'Supprimer'))));

    // Outil
    const compatible = tools.list.filter((x) => t.tools.includes(x.type));
    const others = tools.list.filter((x) => !t.tools.includes(x.type));
    const sel = h('select', {},
      ...compatible.map((x) => h('option', { value: x.id, selected: tool && x.id === tool.id }, toolLabel(x))),
      others.length ? h('optgroup', { label: 'Autres outils' }, ...others.map((x) => h('option', { value: x.id, selected: tool && x.id === tool.id }, toolLabel(x)))) : null);
    sel.addEventListener('change', () => upd('Outil', (c) => { c.toolId = sel.value; }, null, true));
    sideEl.append(section('Outil',
      h('label', { class: 'field' }, h('span', {}, 'Outil'), sel),
      tool ? h('div', { class: 'p-sub' }, `${toolTypeName(tool.type)} Ø${fmt(tool.d)}${tool.type === 'bull' ? ` R${fmt(tool.r)}` : ''} · coupe ${fmt(tool.fluteLen)} mm · sortie ${fmt(tool.stickout)} mm`) : null,
      h('button', { class: 'link-btn', onclick: onTools }, 'Modifier la bibliothèque d’outils')));

    // Paramètres
    const sd = tool ? `${fmt(tool.ap)} (outil)` : '';
    const so = tool ? `${fmt(o.type === 'parallel' ? tool.d * 0.1 : (tool.d * tool.ae) / 100, 2)} (outil)` : '';
    const zHint = 'Depuis le zéro pièce (négatif = sous le zéro). Vide : bas de la pièce.';
    const p = [];
    if (o.type === 'face') {
      p.push(h('div', { class: 'grid2' },
        num('Épaisseur enlevée', 'depth', { min: 0, hint: 'Matière enlevée sur le dessus du brut' }),
        opt('Passe en Z', 'stepdown', sd, { min: 0.05 }),
        opt('Pas latéral', 'stepover', so, { min: 0.05 })),
        h('div', { class: 'field' }, h('span', {}, 'Sens des passes'), segmented([['0', 'Le long de X'], ['90', 'Le long de Y']], String(o.angle), (val) => upd('Sens', (c) => { c.angle = +val; }))));
    } else if (o.type === 'rough') {
      p.push(h('div', { class: 'grid2' },
        opt('Passe en Z', 'stepdown', sd, { min: 0.05 }),
        opt('Pas latéral', 'stepover', so, { min: 0.05 }),
        num('Surépaisseur', 'allowance', { min: 0, hint: 'Matière laissée autour de la pièce pour la finition' }),
        opt('Fond (Z)', 'bottom', 'bas de la pièce', { hint: zHint })),
        check('Passe le long des parois à chaque niveau', 'walls'));
    } else if (o.type === 'parallel') {
      p.push(h('div', { class: 'grid2' },
        opt('Pas latéral', 'stepover', so, { min: 0.05, hint: 'Petit pas = surface plus lisse, plus long' }),
        num('Surépaisseur', 'allowance', { min: 0 }),
        opt('Fond (Z)', 'bottom', 'bas de la pièce', { hint: zHint })),
        h('div', { class: 'field' }, h('span', {}, 'Sens des passes'), segmented([['0', 'Le long de X'], ['90', 'Le long de Y']], String(o.angle), (val) => upd('Sens', (c) => { c.angle = +val; }))),
        tool && tool.type === 'ball' ? h('p', { class: 'hint small', id: 'scallop' }) : null);
    } else if (o.type === 'waterline') {
      p.push(h('div', { class: 'grid2' },
        num('Passe en Z', 'stepdown', { min: 0.05 }),
        num('Surépaisseur', 'allowance', { min: 0 }),
        opt('Fond (Z)', 'bottom', 'bas de la pièce', { hint: zHint }),
        opt('Z mini des contours', 'minZ', 'fond', { hint: 'Ne finir que les parois au-dessus de ce Z (depuis le zéro pièce)' })));
    } else if (o.type === 'contour') {
      p.push(h('div', { class: 'grid2' },
        opt('Passe en Z', 'stepdown', sd, { min: 0.05 }),
        num('Surépaisseur', 'allowance', { min: 0 }),
        opt('Fond (Z)', 'bottom', 'bas de la pièce', { hint: zHint }),
        num('Dépassement sous le fond', 'through', { min: 0, hint: 'Pour couper franchement à travers' })),
        check('Usiner aussi les contours intérieurs (trous traversants)', 'inner'),
        check('Descente en rampe (pas de plongée droite)', 'ramp'),
        check('Attaches (la pièce reste tenue)', 'tabs', true),
        o.tabs ? h('div', { class: 'grid3' }, num('Nombre', 'tabCount', { step: 1, min: 1, unit: '' }), num('Largeur', 'tabWidth', { min: 1 }), num('Hauteur', 'tabHeight', { min: 0.2 })) : null);
    } else if (o.type === 'drill') {
      p.push(h('div', { class: 'grid2' },
        num('Profondeur', 'depth', { min: 0.1, hint: 'Depuis le dessus du brut' }),
        num('Débourrage', 'peck', { min: 0, hint: 'Remonte tous les N mm pour dégager les copeaux (0 = d’un coup)' })),
        pointsEditor(o, upd));
    }
    sideEl.append(section('Paramètres', ...p));

    // Conditions de coupe
    sideEl.append(section('Conditions de coupe',
      h('div', { class: 'grid3' },
        opt('Rotation', 'rpm', tool ? String(tool.rpm) : '', { unit: 'tr/min', step: 100, min: 0 }),
        opt('Avance', 'feed', tool ? String(tool.feed) : '', { unit: 'mm/min', step: 10, min: 1 }),
        opt('Plongée', 'plunge', tool ? String(tool.plunge) : '', { unit: 'mm/min', step: 10, min: 1 })),
      h('p', { class: 'hint small' }, 'Vide : valeurs de l’outil (réglables dans Outils, avec le calcul par matière).')));
    sideEl.append(h('section', { class: 'card', id: 'op-result' }));
    updateResult();
    if (v && document.getElementById('scallop')) {
      const R = tool.d / 2, s = v.stepover;
      const hgt = R - Math.sqrt(Math.max(0, R * R - (s / 2) * (s / 2)));
      document.getElementById('scallop').textContent = `Crête théorique sur une surface plate : ${fmt(hgt * 1000, 0)} µm.`;
    }
  }

  function pointsEditor(o, upd) {
    const wrap = h('div', { class: 'points' });
    const rows = h('div', { class: 'pt-rows' });
    (o.points || []).forEach((pt, k) => {
      const cell = (axis) => {
        const n = numberInput({ value: pt[axis], step: 0.5, unit: '', onInput: (val) => upd('Point', (c) => { c.points[k][axis] = val; }, `pt${k}${axis}`) });
        return n.wrap;
      };
      rows.append(h('div', { class: 'pt-row' }, h('span', { class: 'p-sub' }, `${k + 1}`), h('b', {}, 'X'), cell('x'), h('b', {}, 'Y'), cell('y'),
        h('button', { class: 'icon-btn', title: 'Retirer', onclick: () => upd('Retirer le point', (c) => { c.points.splice(k, 1); }, null, true) }, icon('trash'))));
    });
    wrap.append(h('div', { class: 'p-sub' }, 'Points (depuis le zéro pièce)'), rows,
      h('button', { class: 'btn small', onclick: () => upd('Ajouter un point', (c) => { const last = c.points[c.points.length - 1]; c.points.push(last ? { x: last.x + 10, y: last.y } : { x: 10, y: 10 }); }, null, true) }, icon('plus'), 'Point'));
    return wrap;
  }

  function updateResult() {
    const el = document.getElementById('op-result');
    if (!el) return;
    el.innerHTML = '';
    el.append(h('h2', {}, 'Résultat'));
    const o = op();
    const it = o && itemOf(o.id);
    if (current.computing || current.stale) { el.append(h('p', { class: 'hint' }, current.progress || 'Calcul en cours…')); return; }
    if (!o || !o.enabled) { el.append(h('p', { class: 'hint' }, 'Opération désactivée.')); return; }
    if (!it) { el.append(h('p', { class: 'hint' }, 'Pas encore calculée.')); return; }
    if (it.tool) {
      el.append(h('div', { class: 'sim-facts' },
        fact('Durée', formatDuration(it.time)), fact('Longueur de coupe', `${fmt(it.cut / 1000, 2)} m`), fact('Mouvements', fmt(it.moves.length, 0)),
        fact('Rotation', `${fmt(it.v.rpm, 0)} tr/min`), fact('Avance', `${fmt(it.v.feed, 0)} mm/min`)));
    }
    for (const n of it.notes) el.append(h('div', { class: 'check-line ' + n.level }, h('span', { class: 'status-dot ' + n.level }), n.text));
  }
  const fact = (k, v) => h('div', { class: 'fact' }, h('span', {}, k), h('b', {}, v));

  // ---------------------------------------------------------------- vue 3D
  function syncScene() {
    const st = computeSetup(project, machines.current);
    scene.update(st.model ? st : null, { stock: true }, '#7aa2f7');
    if (scene.parts.stock) scene.parts.stock.children[0].material.opacity = 0.08;
    syncMachine(st);
    drawPaths();
    if (!fitted && st.model) { setView('iso'); fitted = true; }
  }
  async function syncMachine(st) {
    const m = machines.current;
    if (!show.machine || !m) { if (model) { viewer.scene.remove(model.root); model.dispose(); model = null; modelFor = null; } return; }
    const sig = JSON.stringify(m);
    if (modelFor !== sig) {
      if (model) { viewer.scene.remove(model.root); model.dispose(); }
      model = new MachineModel(m); modelFor = sig;
      viewer.scene.add(model.root);
      await model.ready;
    }
    if (st && st.stock) model.setPose({ x: st.world[0] + st.stock.size[0] / 2, y: st.world[1] + st.stock.size[1] / 2, z: 0 });
  }
  function drawPaths() {
    if (paths) { scene.root.remove(paths); disposeTree(paths); paths = null; }
    if (!current.program || !current.program.ctx) return;
    const items = current.program.items.filter((it) => show.all || it.op.id === project.selectedOp);
    const idx = new Map(project.ops.map((o, i) => [o.id, i]));
    paths = pathsObject(items, project.selectedOp, { rapids: show.rapids, colorOf: (it) => opColor(idx.get(it.op.id) ?? 0) });
    scene.root.add(paths);
  }
  function setView(name) {
    const st = computeSetup(project, machines.current);
    if (!st.stock) return;
    const b = stockBounds(st);
    const pad = 20;
    const target = { min: b.min.map((v) => v - pad), max: b.max.map((v, k) => v + (k === 2 ? pad * 2 : pad)) };
    target.size = target.max.map((v, k) => v - target.min[k]); target.center = target.max.map((v, k) => (v + target.min[k]) / 2);
    viewer.setView(name, target, model ? model.bounds() : target);
  }
  function setShow(key, on) { show[key] = on; if (key === 'machine') syncScene(); else drawPaths(); }

  function updateStatus() {
    statusEl.innerHTML = '';
    if (current.computing || (current.stale && current.auto)) { statusEl.append(h('span', {}, h('span', { class: 'spinner tiny' }), current.progress || 'Calcul des trajets…')); return; }
    if (current.error) { statusEl.append(h('span', { class: 'error-text' }, 'Erreur de calcul : ' + current.error)); return; }
    const pr = current.program;
    if (!pr || !pr.ctx) return;
    const total = pr.items.reduce((s, it) => s + (it.time || 0), 0);
    statusEl.append(h('span', {}, `${pr.items.length} opération(s)`), h('span', {}, 'Durée estimée ', h('b', {}, formatDuration(total))),
      h('span', {}, `${fmt(pr.items.reduce((s, it) => s + it.moves.length, 0), 0)} mouvements`));
  }

  project.addEventListener('change', (e) => {
    const d = e.detail || {};
    if (d.load) fitted = false;
    renderLeft();
    if (d.select || !selfEdit || d.undo || d.redo || d.load) renderSide();
    if (d.select) drawPaths(); else syncScene();
    updateStatus();
  });
  for (const ev of ['change', 'start', 'progress', 'stale']) current.addEventListener(ev, () => {
    if (!viewEl.offsetParent) return;
    updateStatus();
    if (ev === 'change') { renderLeft(); updateResult(); drawPaths(); }
    if (ev === 'start' || ev === 'progress') updateResult();
  });
  tools.addEventListener('change', () => { renderLeft(); renderSide(); });
  machines.addEventListener('change', () => { renderLeft(); syncScene(); });

  function open() {
    current.setAuto(true);
    renderLeft(); renderSide(); syncScene(); updateStatus();
  }
  function close() { current.setAuto(false); }
  return { viewer, open, close, setView, setShow };
}
