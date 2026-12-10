// Page « Préparation » : corps importés, orientation, brut, zéro pièce, fixations, place sur la table.
import { h, icon, toast, fmt, dimsText, numberInput, segmented } from './dom.js';
import { Viewer } from '../viewer/viewer.js';
import { project, newId } from '../core/project.js';
import { computeSetup, FIXTURE_TYPES, defaultFixture } from '../cam/setup.js';
import { computeBounds } from '../geometry/mesh.js';
import { machines } from '../machine/machineStore.js';
import { MachineModel } from '../machine/machineModel.js';
import { SetupScene } from '../viewer/camScene.js';

export function createPrepPage({ listEl, countEl, sideEl, viewEl, statusEl, emptyEl }) {
  const viewer = new Viewer(viewEl);
  const scene = new SetupScene(viewer.world);
  let model = null, modelFor = null;
  const show = { machine: true, stock: true };
  let selfEdit = false;
  let fitted = false;

  const setup = () => computeSetup(project, machines.current);

  // ---------------------------------------------------------------- liste des corps
  function renderList() {
    listEl.innerHTML = '';
    countEl.textContent = String(project.bodies.length);
    for (const b of project.bodies) {
      const fixture = b.role === 'fixture';
      const vis = h('button', { class: 'icon-btn', title: b.visible ? 'Masquer' : 'Afficher', onclick: () => project.updateBody(b.id, { visible: !b.visible }, b.visible ? 'Masquer' : 'Afficher') }, icon(b.visible ? 'eye' : 'eyeOff'));
      const role = h('button', { class: 'chip-btn', title: 'Pièce à usiner, ou gabarit de fixation (non usiné)', onclick: () => setRole(b, fixture ? 'part' : 'fixture') }, fixture ? 'Gabarit' : 'Pièce');
      const del = h('button', { class: 'icon-btn', title: 'Supprimer', onclick: () => project.removeBody(b.id) }, icon('trash'));
      listEl.append(h('li', { class: 'piece' + (b.visible ? '' : ' hidden-piece') },
        h('span', { class: 'swatch', style: { background: fixture ? '#5a67d8' : b.color } }),
        h('div', { class: 'p-text' }, h('div', { class: 'p-name', title: b.name }, b.name), h('div', { class: 'p-sub' }, dimsText(computeBounds(b.mesh)))),
        role, vis, del));
    }
    if (!project.bodies.length) listEl.append(h('li', { class: 'list-empty' }, 'Aucun corps importé.'));
  }

  function setRole(b, role) {
    project.commit(role === 'fixture' ? 'Corps en gabarit' : 'Corps en pièce', () => {
      project.bodies = project.bodies.map((x) => (x.id === b.id ? { ...x, role } : x));
      const S = structuredClone(project.setup);
      if (role === 'fixture' && !S.fixtures.some((f) => f.type === 'mesh' && f.bodyId === b.id)) {
        S.fixtures.push({ ...defaultFixture('mesh', newId('f')), name: b.name, bodyId: b.id, offset: { x: -20, y: 0, z: -computeBounds(b.mesh).size[2] } });
      }
      if (role === 'part') S.fixtures = S.fixtures.filter((f) => !(f.type === 'mesh' && f.bodyId === b.id));
      project.setup = S;
    });
  }

  // ---------------------------------------------------------------- panneau de droite
  function renderSide() {
    sideEl.innerHTML = '';
    const S = project.setup;
    const st = setup();
    const upd = (label, fn, key, rerender = false) => {
      selfEdit = !rerender;
      project.updateSetup(fn, label, key);
      selfEdit = false;
    };
    const num = (label, get, setter, opts = {}) => {
      const n = numberInput({ value: round(get()), step: opts.step || 1, min: opts.min, unit: opts.unit ?? 'mm', onInput: (v) => upd(opts.label || label, (s) => setter(s, v), opts.key || label) });
      return h('label', { class: 'field', title: opts.hint || '' }, h('span', {}, label), n.wrap);
    };
    const section = (title, ...body) => h('section', { class: 'card' }, h('h2', {}, title), ...body);
    if (!project.bodies.some((b) => b.role !== 'fixture')) {
      sideEl.append(section('Mise en position', h('p', { class: 'hint' }, 'Importe la pièce à usiner pour définir le brut, le zéro et les fixations.')));
      return;
    }

    // Orientation
    const rotBtn = (axis, label) => h('button', { class: 'btn small', title: `Tourner de 90° autour de ${axis.toUpperCase()}`, onclick: () => upd('Tourner la pièce', (s) => { const k = 'xyz'.indexOf(axis); s.rot[k] = ((s.rot[k] || 0) + 90) % 360; }, null, true) }, icon('rotate'), label);
    sideEl.append(section('Orientation de la pièce',
      h('div', { class: 'btn-row' }, rotBtn('x', 'X'), rotBtn('y', 'Y'), rotBtn('z', 'Z'),
        h('button', { class: 'btn small ghost', onclick: () => upd('Orientation d’origine', (s) => { s.rot = [0, 0, 0]; }, null, true) }, 'Origine')),
      h('div', { class: 'grid3' },
        num('X', () => S.rot[0], (s, v) => { s.rot[0] = v; }, { unit: '°', step: 15, label: 'Rotation X' }),
        num('Y', () => S.rot[1], (s, v) => { s.rot[1] = v; }, { unit: '°', step: 15, label: 'Rotation Y' }),
        num('Z', () => S.rot[2], (s, v) => { s.rot[2] = v; }, { unit: '°', step: 15, label: 'Rotation Z' })),
      h('p', { class: 'hint small' }, 'La fraise travaille par le dessus : tourne la pièce pour que la face à usiner soit en haut.'),
    ));

    // Brut
    const stk = S.stock;
    const stockBody = [
      h('div', { class: 'field' }, h('span', {}, 'Forme'), segmented([['box', 'Bloc'], ['cyl', 'Cylindre']], stk.shape, (v) => upd('Forme du brut', (s) => { s.stock.shape = v; }, null, true))),
      h('div', { class: 'field' }, h('span', {}, 'Dimensions'), segmented([['auto', 'Autour de la pièce'], ['manual', 'Saisies']], stk.mode, (v) => upd('Brut', (s) => {
        if (v === 'manual' && st.stock) { s.stock.size = { x: round(st.stock.size[0]), y: round(st.stock.size[1]), z: round(st.stock.size[2]) }; s.stock.diameter = round(st.stock.size[0]); }
        s.stock.mode = v;
      }, null, true))),
    ];
    if (stk.mode === 'auto') {
      stockBody.push(h('div', { class: 'grid3' },
        num('Autour', () => stk.margin, (s, v) => { s.stock.margin = Math.max(0, v); }, { hint: 'Surépaisseur sur les côtés' }),
        num('Dessus', () => stk.top, (s, v) => { s.stock.top = Math.max(0, v); }, { hint: 'Matière au-dessus de la pièce (enlevée par le surfaçage)' }),
        num('Dessous', () => stk.bottom, (s, v) => { s.stock.bottom = Math.max(0, v); }, { hint: 'Matière sous la pièce : sert à la tenir (mors de l’étau) ; elle reste attachée par les attaches du contournage.' })));
    } else {
      stockBody.push(stk.shape === 'cyl'
        ? h('div', { class: 'grid2' }, num('Diamètre', () => stk.diameter, (s, v) => { s.stock.diameter = Math.max(1, v); }), num('Hauteur', () => stk.size.z, (s, v) => { s.stock.size.z = Math.max(1, v); }))
        : h('div', { class: 'grid3' }, num('X', () => stk.size.x, (s, v) => { s.stock.size.x = Math.max(1, v); }, { label: 'Brut X' }), num('Y', () => stk.size.y, (s, v) => { s.stock.size.y = Math.max(1, v); }, { label: 'Brut Y' }), num('Z', () => stk.size.z, (s, v) => { s.stock.size.z = Math.max(1, v); }, { label: 'Brut Z' })),
      h('div', { class: 'grid3' },
        num('Dessus', () => stk.top, (s, v) => { s.stock.top = Math.max(0, v); }, { hint: 'Matière au-dessus de la pièce' }),
        num('Décal. X', () => stk.offset.x, (s, v) => { s.stock.offset.x = v; }, { hint: 'Décalage de la pièce dans le brut (0 = centrée)' }),
        num('Décal. Y', () => stk.offset.y, (s, v) => { s.stock.offset.y = v; }, { hint: 'Décalage de la pièce dans le brut (0 = centrée)' })));
    }
    stockBody.push(h('div', { class: 'p-sub', id: 'prep-stock-size' }));
    sideEl.append(section('Brut', ...stockBody));

    // Zéro pièce
    sideEl.append(section('Zéro pièce (G54)',
      h('div', { class: 'field' }, h('span', {}, 'X'), segmented([['min', 'Gauche'], ['center', 'Centre'], ['max', 'Droite']], S.origin.x, (v) => upd('Zéro X', (s) => { s.origin.x = v; }))),
      h('div', { class: 'field' }, h('span', {}, 'Y'), segmented([['min', 'Avant'], ['center', 'Centre'], ['max', 'Arrière']], S.origin.y, (v) => upd('Zéro Y', (s) => { s.origin.y = v; }))),
      h('div', { class: 'field' }, h('span', {}, 'Z'), segmented([['top', 'Dessus du brut'], ['part', 'Dessus pièce'], ['bottom', 'Dessous']], S.origin.z, (v) => upd('Zéro Z', (s) => { s.origin.z = v; }))),
      h('p', { class: 'hint small' }, 'C’est le point que tu palperas sur la machine (page Commande) : le coin ou le centre du brut, en haut le plus souvent.'),
    ));

    // Fixations
    const fx = h('div', { class: 'fixture-list' });
    S.fixtures.forEach((f, i) => fx.append(fixtureCard(f, i, upd, num)));
    if (!S.fixtures.length) fx.append(h('p', { class: 'hint small' }, 'Aucune fixation : le brut est posé (ou collé, vissé) directement sur la table ou un martyr.'));
    const add = (type, label) => h('button', { class: 'btn small', onclick: () => addFixture(type) }, icon('plus'), label);
    sideEl.append(section('Fixations',
      fx,
      h('div', { class: 'btn-row wrap' }, add('vise', 'Étau'), add('clamps', 'Brides'), add('block', 'Cale'), add('mesh', 'Gabarit')),
      !S.fixtures.some((f) => f.type === 'vise') ? num('Hauteur sous le brut', () => S.baseZ, (s, v) => { s.baseZ = Math.max(0, v); }, { hint: 'Épaisseur du martyr ou des cales sous le brut (pour la vue de la machine)' }) : null,
      checkLine('Les trajets contournent les fixations', S.avoidFixtures !== false, (on) => upd('Éviter les fixations', (s) => { s.avoidFixtures = on; })),
    ));

    // Machine
    const m = machines.current;
    sideEl.append(section('Sur la machine',
      m ? h('div', { class: 'p-sub' }, m.name) : h('p', { class: 'hint' }, 'Aucune machine : crée-la dans la page Machine.'),
      m ? h('div', { class: 'field' }, h('span', {}, 'Place du brut'), segmented([['auto', 'Centrée sur la table'], ['manual', 'Saisie']], S.place.x === null ? 'auto' : 'manual', (v) => upd('Place du brut', (s) => {
        if (v === 'auto') s.place = { x: null, y: null };
        else s.place = { x: round(st.world[0]), y: round(st.world[1]) };
      }, null, true))) : null,
      m && S.place.x !== null ? h('div', { class: 'grid2' },
        num('X machine', () => S.place.x, (s, v) => { s.place.x = v; }, { hint: 'Position du coin avant gauche du brut (X machine)' }),
        num('Y machine', () => S.place.y, (s, v) => { s.place.y = v; }, { hint: 'Position du coin avant gauche du brut (Y machine)' })) : null,
    ));

    sideEl.append(section('Précision du calcul',
      segmented([['rapide', 'Rapide'], ['normal', 'Normale'], ['fin', 'Fine']], S.quality, (v) => upd('Précision', (s) => { s.quality = v; })),
      h('p', { class: 'hint small' }, 'Pas de la grille de calcul : 0,6 / 0,25 / 0,12 mm. Les finitions sont calculées exactement sur la pièce ; la précision joue sur l’ébauche et le temps de calcul.'),
    ));
    sideEl.append(h('section', { class: 'card', id: 'prep-checks' }));
    updateInfo();
  }

  function checkLine(label, on, onChange) {
    const cb = h('input', { type: 'checkbox', checked: on });
    cb.addEventListener('change', () => onChange(cb.checked));
    return h('label', { class: 'check' }, cb, label);
  }

  function addFixture(type) {
    if (type === 'mesh') {
      const fixtureBodies = project.bodies.filter((b) => b.role === 'fixture');
      if (!fixtureBodies.length) { toast('Importe d’abord le gabarit (STL, STEP…) puis passe-le en « Gabarit » dans la liste des corps.', 'warn', 7000); return; }
    }
    project.updateSetup((s) => {
      const f = defaultFixture(type, newId('f'));
      if (type === 'mesh') { const b = project.bodies.find((x) => x.role === 'fixture'); f.bodyId = b.id; f.name = b.name; }
      if (type === 'vise') s.fixtures = s.fixtures.filter((x) => x.type !== 'vise'); // un seul étau
      s.fixtures.push(f);
    }, 'Ajouter une fixation');
  }

  function fixtureCard(f, i, upd, num) {
    const name = (FIXTURE_TYPES.find(([k]) => k === f.type) || [f.type, f.type])[1];
    const set = (key, v) => (s) => { s.fixtures[i][key] = v; };
    const field = (label, key, opts = {}) => num(label, () => f[key], (s, v) => { s.fixtures[i][key] = opts.min !== undefined ? Math.max(opts.min, v) : v; }, { label: `${name} : ${label}`, key: `${f.id}.${key}`, ...opts });
    const head = h('div', { class: 'fx-head' }, icon(f.type === 'vise' ? 'vise' : 'box'), h('b', {}, f.type === 'mesh' ? `Gabarit : ${f.name || ''}` : name),
      h('button', { class: 'icon-btn', title: 'Retirer', onclick: () => upd('Retirer la fixation', (s) => { s.fixtures.splice(i, 1); }, null, true) }, icon('trash')));
    const body = [];
    if (f.type === 'vise') {
      body.push(
        h('div', { class: 'field' }, h('span', {}, 'Serrage'), segmented([['x', 'Mors à gauche / droite'], ['y', 'Mors devant / derrière']], f.axis, (v) => upd('Sens de l’étau', set('axis', v)))),
        h('div', { class: 'grid2' },
          field('Hauteur serrée', 'grip', { min: 1, hint: 'Hauteur du brut prise dans les mors (depuis le dessous du brut)' }),
          field('Largeur des mors', 'jawWidth', { min: 10 }),
          field('Hauteur des mors', 'jawHeight', { min: 5 }),
          field('Épaisseur des mors', 'jawThick', { min: 5 })),
        checkLine('Cales parallèles sous le brut', f.parallels, (on) => upd('Cales parallèles', set('parallels', on))));
    } else if (f.type === 'clamps') {
      body.push(
        h('div', { class: 'grid2' },
          h('div', { class: 'field' }, h('span', {}, 'Nombre'), segmented([['2', '2'], ['4', '4']], String(f.count), (v) => upd('Brides', set('count', +v)))),
          h('div', { class: 'field' }, h('span', {}, 'Côtés'), segmented([['x', 'Gauche / droite'], ['y', 'Devant / derrière']], f.side, (v) => upd('Brides', set('side', v))))),
        h('div', { class: 'grid2' }, field('Longueur', 'length', { min: 5 }), field('Largeur', 'width', { min: 3 }), field('Hauteur', 'height', { min: 2 }), field('Appui sur le brut', 'overlap', { min: 0 })));
    } else if (f.type === 'block') {
      body.push(h('div', { class: 'grid3' }, field('X', 'x'), field('Y', 'y'), field('Z', 'z'), field('Long. X', 'sx', { min: 1 }), field('Long. Y', 'sy', { min: 1 }), field('Haut. Z', 'sz', { min: 1 })),
        h('p', { class: 'hint small' }, 'Position du coin depuis le coin avant gauche du dessous du brut.'));
    } else if (f.type === 'mesh') {
      const bodies = project.bodies.filter((b) => b.role === 'fixture');
      const sel = h('select', {}, ...bodies.map((b) => h('option', { value: b.id, selected: b.id === f.bodyId }, b.name)));
      sel.addEventListener('change', () => upd('Gabarit', (s) => { s.fixtures[i].bodyId = sel.value; s.fixtures[i].name = (bodies.find((b) => b.id === sel.value) || {}).name; }, null, true));
      const off = (label, k) => num(label, () => f.offset[k], (s, v) => { s.fixtures[i].offset[k] = v; }, { label: `Gabarit ${label}`, key: `${f.id}.o${k}` });
      body.push(h('label', { class: 'field' }, h('span', {}, 'Corps'), sel),
        h('div', { class: 'grid2' }, off('X', 'x'), off('Y', 'y'), off('Z', 'z'), field('Rotation Z', 'rotZ', { unit: '°', step: 90 })),
        h('p', { class: 'hint small' }, 'Coin avant gauche du dessous du gabarit, depuis le coin avant gauche du dessous du brut.'));
    }
    return h('div', { class: 'fixture' }, head, ...body);
  }

  // ---------------------------------------------------------------- vue 3D et infos
  async function syncMachine() {
    const m = machines.current;
    if (!show.machine || !m) { if (model) { viewer.scene.remove(model.root); model.dispose(); model = null; modelFor = null; } return; }
    const sig = JSON.stringify(m);
    if (modelFor === sig) return;
    if (model) { viewer.scene.remove(model.root); model.dispose(); }
    model = new MachineModel(m);
    modelFor = sig;
    viewer.scene.add(model.root);
    await model.ready;
    // Broche dégagée au-dessus du brut
    const st = setup();
    model.setPose({ x: st.world[0] + (st.stock ? st.stock.size[0] / 2 : 0), y: st.world[1] + (st.stock ? st.stock.size[1] / 2 : 0), z: 0 });
  }

  function syncScene() {
    const st = setup();
    scene.update(st.model ? st : null, { stock: show.stock });
    emptyEl.classList.toggle('hidden', !!project.bodies.length);
    syncMachine();
    if (!fitted && st.model) { setView('brut'); fitted = true; }
  }

  function updateInfo() {
    const st = setup();
    const sz = document.getElementById('prep-stock-size');
    if (sz && st.stock) sz.textContent = `Brut ${fmt(st.stock.size[0])} × ${fmt(st.stock.size[1])} × ${fmt(st.stock.size[2])} mm · pièce ${dimsText(st.modelBounds)}`;
    const chk = document.getElementById('prep-checks');
    if (chk) {
      chk.innerHTML = '';
      chk.append(h('h2', {}, 'Vérifications'));
      const list = st.checks.length ? st.checks : [{ level: 'ok', text: 'Mise en position correcte.' }];
      for (const c of list) chk.append(h('div', { class: 'check-line ' + c.level }, h('span', { class: 'status-dot ' + c.level }), c.text));
    }
    statusEl.innerHTML = '';
    if (st.model) {
      const tris = project.bodies.filter((b) => b.visible && b.role !== 'fixture').reduce((s, b) => s + b.mesh.indices.length / 3, 0);
      statusEl.append(h('span', {}, 'Pièce ', h('b', {}, dimsText(st.modelBounds))), h('span', {}, `Brut ${fmt(st.stock.size[0])} × ${fmt(st.stock.size[1])} × ${fmt(st.stock.size[2])} mm`), h('span', {}, `${fmt(tris, 0)} triangles`));
    }
  }

  function setView(name) {
    const st = setup();
    let target = name === 'brut' || !model || !show.machine
      ? (st.stock ? stockBounds(st) : null)
      : model.bounds();
    if (!target) return;
    if (name === 'brut') { // un peu d'air autour du brut et de ses fixations
      const pad = Math.max(15, Math.max(...target.size) * 0.15);
      const min = target.min.map((v) => v - pad), max = target.max.map((v) => v + pad);
      target = { min, max, size: max.map((v, k) => v - min[k]), center: max.map((v, k) => (v + min[k]) / 2) };
    }
    viewer.setView(name === 'brut' ? 'iso' : name, target, model && show.machine ? model.bounds() : target);
  }
  function setShow(key, on) { show[key] = on; scene.sig = null; syncScene(); }

  project.addEventListener('change', (e) => {
    renderList();
    if (!selfEdit || (e.detail && (e.detail.undo || e.detail.redo || e.detail.load))) renderSide(); else updateInfo();
    if (e.detail && e.detail.load) fitted = false;
    syncScene();
  });
  machines.addEventListener('change', () => { renderSide(); syncScene(); });

  renderList();
  renderSide();
  syncScene();
  return { viewer, setView, setShow, fit: () => setView('brut'), refresh: () => { renderSide(); syncScene(); } };
}

const round = (v) => Math.round((v ?? 0) * 100) / 100;
export function stockBounds(st) {
  const min = st.world.slice(), max = st.world.map((v, k) => v + st.stock.size[k]);
  for (const f of st.fixtures) {
    if (f.kind !== 'box') continue;
    for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], st.world[k] + f.min[k]); max[k] = Math.max(max[k], st.world[k] + f.max[k]); }
  }
  return { min, max, size: max.map((v, k) => v - min[k]), center: max.map((v, k) => (v + min[k]) / 2) };
}
