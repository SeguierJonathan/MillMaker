// Page « Machine » : créer, modifier, choisir et partager les profils de fraiseuse.
import { h, icon, toast, fmt, numberInput, segmented, choiceDialog } from './dom.js';
import { Viewer } from '../viewer/viewer.js';
import { machines } from '../machine/machineStore.js';
import { MachineModel } from '../machine/machineModel.js';
import { defaultMachine, checkMachine, machineSummary, CONTROLLERS, TOOL_CHANGES, COOLANTS, PARTS, stepsPerMm } from '../machine/machine.js';
import { readMeshFile } from '../io/meshImport.js';
import { downloadBlob, safeFileName } from '../io/files.js';

export function createMachinePage({ listEl, formEl, viewEl, axesEl }) {
  const viewer = new Viewer(viewEl);
  let draft = null, isNew = false, model = null, timer = null, firstFit = true, savedJson = '';
  const pose = { x: 0, y: 0, z: 0 };
  const dirty = () => draft && JSON.stringify(draft) !== savedJson;

  function renderList() {
    listEl.innerHTML = '';
    if (machines.error) listEl.append(h('div', { class: 'warn' }, machines.error));
    for (const m of machines.machines) {
      const active = m.id === machines.currentId;
      const card = h('div', { class: 'machine-card' + (draft && draft.id === m.id ? ' editing' : '') },
        h('div', { class: 'mc-head' }, h('span', { class: 'mc-name' }, m.name), active ? h('span', { class: 'badge' }, 'Active') : null),
        h('div', { class: 'mc-sub' }, machineSummary(m)),
        !active ? h('button', { class: 'btn small', onclick: (e) => { e.stopPropagation(); machines.setCurrent(m.id); toast(`Machine active : ${m.name}`); } }, 'Utiliser') : null);
      card.addEventListener('click', () => edit(m.id));
      listEl.append(card);
    }
    listEl.append(h('div', { class: 'btn-row' },
      h('button', { class: 'btn', onclick: newDraft }, icon('filePlus'), 'Nouvelle'),
      h('button', { class: 'btn', onclick: importMachine }, icon('folder'), 'Importer')));
  }

  async function confirmLeave() {
    if (!dirty()) return true;
    const r = await choiceDialog({
      title: 'Modifications non enregistrées',
      message: h('span', {}, 'La machine ', h('b', {}, draft.name || 'sans nom'), ' a été modifiée.'),
      buttons: [{ label: 'Annuler', value: null, kind: 'ghost' }, { label: 'Abandonner', value: 'discard' }, { label: 'Enregistrer', value: 'save', kind: 'primary' }],
    });
    if (r === 'save') return save();
    if (r === 'discard') { draft = null; return true; }
    return false;
  }
  async function edit(id) {
    if (draft && draft.id === id) return;
    if (!(await confirmLeave())) return;
    draft = structuredClone(machines.get(id)); isNew = false; savedJson = JSON.stringify(draft); firstFit = true;
    refresh();
  }
  async function newDraft() {
    if (!(await confirmLeave())) return;
    draft = defaultMachine(machines.machines.length ? `Fraiseuse ${machines.machines.length + 1}` : 'Ma fraiseuse');
    isNew = true; savedJson = ''; firstFit = true;
    refresh();
  }
  async function save() {
    const errors = checkMachine(draft).filter((i) => i.level === 'error');
    if (errors.length) { toast(errors[0].text, 'error', 6000); return false; }
    try {
      const first = !machines.machines.length;
      draft = structuredClone(await machines.save(draft));
      savedJson = JSON.stringify(draft); isNew = false;
      if (first) machines.setCurrent(draft.id);
      toast(`Machine « ${draft.name} » enregistrée.`);
      refresh();
      return true;
    } catch (e) { toast('Enregistrement impossible : ' + e.message, 'error', 7000); return false; }
  }
  async function removeMachine() {
    const r = await choiceDialog({ title: 'Supprimer la machine', message: h('span', {}, 'Supprimer ', h('b', {}, draft.name), ' ?'), buttons: [{ label: 'Annuler', value: null, kind: 'ghost' }, { label: 'Supprimer', value: 'ok', kind: 'danger' }] });
    if (r !== 'ok') return;
    await machines.remove(draft.id);
    draft = machines.current ? structuredClone(machines.current) : null;
    savedJson = JSON.stringify(draft);
    refresh();
  }
  async function exportMachine() {
    const blob = await machines.exportMachine(draft.id);
    downloadBlob(blob, safeFileName(draft.name) + '.mmmachine');
  }
  function importMachine() {
    const input = h('input', { type: 'file', accept: '.mmmachine,.json' });
    input.addEventListener('change', async () => {
      const f = input.files[0];
      if (!f) return;
      try { const m = await machines.importMachine(await f.text()); toast(`Machine « ${m.name} » importée.`); await edit(m.id); } catch (e) { toast(e.message, 'error', 7000); }
    });
    input.click();
  }

  // ---------------------------------------------------------------- formulaire
  function refresh() { renderList(); renderForm(); schedule(); }
  function renderForm() {
    formEl.innerHTML = '';
    if (!draft) { formEl.append(h('section', { class: 'card' }, h('p', { class: 'hint' }, 'Choisis une machine à gauche ou crée-en une.'))); return; }
    const set = (path, v, rerender = false) => {
      const keys = path.split('.');
      let o = draft;
      for (const k of keys.slice(0, -1)) o = o[k];
      o[keys[keys.length - 1]] = v;
      updateHeader(); schedule();
      if (rerender) renderForm();
    };
    const get = (path) => path.split('.').reduce((o, k) => o[k], draft);
    const num = (label, path, unit = 'mm', step = 1, hint) => h('label', { class: 'field', title: hint || '' }, h('span', {}, label), numberInput({ value: get(path), step, unit, onInput: (v) => set(path, v) }).wrap);
    const select = (label, path, options) => {
      const s = h('select', {}, ...options.map(([v, l]) => h('option', { value: v, selected: v === get(path) }, l)));
      s.addEventListener('change', () => set(path, s.value, true));
      return h('label', { class: 'field' }, h('span', {}, label), s);
    };
    const section = (title, ...body) => h('section', { class: 'card' }, h('h2', {}, title), ...body);
    const name = h('input', { type: 'text', value: draft.name });
    name.addEventListener('input', () => set('name', name.value));
    formEl.append(h('div', { class: 'tool-head machine-head' },
      h('div', { class: 'title', id: 'mh-title' }), h('div', { class: 'dims', id: 'mh-sub' }), h('div', { class: 'issues', id: 'mh-issues' }),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn primary', onclick: save }, icon('save'), 'Enregistrer'),
        !isNew ? h('button', { class: 'btn', onclick: async () => { const c = await machines.duplicate(draft.id); if (c) { toast('Copie créée.'); edit(c.id); } } }, 'Dupliquer') : null,
        !isNew ? h('button', { class: 'btn', title: 'Exporter vers un fichier', onclick: exportMachine }, icon('download')) : null,
        !isNew ? h('button', { class: 'btn danger', title: 'Supprimer', onclick: removeMachine }, icon('trash')) : null)));
    formEl.append(
      section('Général',
        h('label', { class: 'field' }, h('span', {}, 'Nom'), name),
        select('Contrôleur', 'controller', CONTROLLERS.map((c) => [c.id, c.label]))),
      section('Courses',
        h('div', { class: 'grid3' }, num('X', 'travel.x', 'mm', 10), num('Y', 'travel.y', 'mm', 10), num('Z', 'travel.z', 'mm', 5)),
        num('Hauteur sous la broche', 'noseZ', 'mm', 5, 'Distance entre le nez de broche (bout de la pince) et la table, broche tout en haut (Z = 0)'),
        h('p', { class: 'hint small' }, 'Origine machine X0 Y0 : coin avant gauche ; Z0 : broche en haut, Z négatif en descendant (réglage habituel de GRBL après la prise d’origine).')),
      section('Table',
        h('div', { class: 'grid2' }, num('Largeur (X)', 'table.width', 'mm', 10), num('Profondeur (Y)', 'table.depth', 'mm', 10),
          num('Bord gauche (X)', 'table.offsetX', 'mm', 5, 'Position du bord gauche de la table depuis X0'), num('Bord avant (Y)', 'table.offsetY', 'mm', 5, 'Position du bord avant de la table depuis Y0'),
          num('Épaisseur', 'table.thickness', 'mm', 1))),
      section('Broche et outils',
        h('div', { class: 'grid2' }, num('Vitesse mini', 'spindle.min', 'tr/min', 500), num('Vitesse maxi', 'spindle.max', 'tr/min', 500),
          num('Attente au démarrage', 'spindle.dwell', 's', 0.5, 'Pause après M3 pour que la broche prenne sa vitesse'), num('Ø de l’écrou de pince', 'spindle.holderD', 'mm', 1)),
        select('Changement d’outil', 'toolChange', TOOL_CHANGES),
        select('Arrosage', 'coolant', COOLANTS)),
      section('Déplacements',
        h('div', { class: 'grid2' }, num('Vitesse à vide', 'feed.rapid', 'mm/min', 100, 'Pour estimer la durée des déplacements rapides (G0)'), num('Avance maxi en coupe', 'feed.max', 'mm/min', 100),
          num('Garde au-dessus de la matière', 'safe', 'mm', 0.5, 'Hauteur des déplacements rapides au-dessus du brut et des fixations'))),
      section('Moteurs', motorsGrid(set), h('div', { class: 'hint small', id: 'motors-info' })),
      draft.controller === 'fluidnc' ? section('Connexion WiFi',
        h('div', { class: 'grid2' }, (() => { const i = h('input', { type: 'text', value: draft.connection.host, placeholder: '192.168.1.50' }); i.addEventListener('input', () => set('connection.host', i.value.trim())); return h('label', { class: 'field' }, h('span', {}, 'Adresse IP'), i); })(),
          num('Port', 'connection.port', '', 1))) : null,
      section('Modèle 3D', ...PARTS.map(partRow),
        h('p', { class: 'hint small' }, 'Chaque partie peut être remplacée par ton propre fichier STL ou OBJ, en mm, dessiné en position d’origine. Le chariot et la broche sont dessinés autour de l’axe de broche (X0 Y0), nez de broche à la hauteur indiquée.')),
    );
    updateHeader();
    updateMotorsInfo();
  }

  function motorsGrid(set) {
    const g = h('div', { class: 'motor-grid mm' }, h('span', {}), h('b', {}, 'Pas / tour'), h('b', {}, 'Micropas'), h('b', {}, 'mm / tour'));
    for (const a of ['x', 'y', 'z']) {
      g.append(h('b', { class: 'mg-axis' }, a.toUpperCase()));
      for (const k of ['steps', 'micro', 'pitch']) {
        const i = h('input', { type: 'number', value: draft.motors[a][k], step: k === 'pitch' ? 0.5 : 1 });
        i.addEventListener('input', () => { const v = +i.value; if (v > 0) { set(`motors.${a}.${k}`, v); updateMotorsInfo(); } });
        g.append(i);
      }
    }
    return g;
  }
  function updateMotorsInfo() {
    const el = document.getElementById('motors-info');
    if (!el || !draft) return;
    const grblKeys = { x: '$100', y: '$101', z: '$102' };
    el.textContent = ['x', 'y', 'z'].map((a) => `${a.toUpperCase()} : ${fmt(stepsPerMm(draft, a), 2)} pas/mm${draft.controller === 'grbl' ? ` (${grblKeys[a]})` : ''}`).join(' · ');
  }

  function partRow(p) {
    const ref = draft.models[p.id];
    const file = h('input', { type: 'file', accept: '.stl,.obj', hidden: true });
    file.addEventListener('change', async () => {
      const f = file.files[0];
      if (!f) return;
      try {
        const mesh = readMeshFile(await f.arrayBuffer(), f.name);
        const meshId = await machines.putMesh(mesh);
        draft.models[p.id] = { meshId, name: f.name };
        renderForm(); schedule();
      } catch (e) { toast(e.message, 'error'); }
    });
    return h('div', { class: 'part-row' },
      h('span', { class: 'p-name' }, p.label),
      h('span', { class: 'p-sub' }, ref && ref.meshId ? ref.name : ref && ref.hidden ? 'masquée' : 'par défaut'),
      h('button', { class: 'btn small', onclick: () => file.click() }, 'Fichier…'),
      ref ? h('button', { class: 'btn small ghost', onclick: () => { delete draft.models[p.id]; renderForm(); schedule(); } }, 'Par défaut')
        : h('button', { class: 'btn small ghost', onclick: () => { draft.models[p.id] = { hidden: true }; renderForm(); schedule(); } }, 'Masquer'),
      file);
  }

  function updateHeader() {
    const t = document.getElementById('mh-title'), s = document.getElementById('mh-sub'), is = document.getElementById('mh-issues');
    if (!t || !draft) return;
    t.textContent = draft.name + (dirty() ? ' •' : '');
    s.textContent = machineSummary(draft);
    is.innerHTML = '';
    for (const c of checkMachine(draft)) is.append(h('div', { class: 'check-line ' + c.level }, h('span', { class: 'status-dot ' + c.level }), c.text));
  }

  // ---------------------------------------------------------------- 3D et axes
  function schedule() { clearTimeout(timer); timer = setTimeout(rebuild, 150); }
  async function rebuild() {
    if (model) { viewer.scene.remove(model.root); model.dispose(); model = null; }
    if (!draft) { axesEl.innerHTML = ''; return; }
    model = new MachineModel(structuredClone(draft));
    viewer.scene.add(model.root);
    await model.ready;
    model.setTool({ type: 'flat', d: 6, stickout: 30, fluteLen: 20, shankD: 6 });
    model.setPose(pose);
    if (firstFit) { setView('iso'); firstFit = false; }
    renderAxes();
  }
  function renderAxes() {
    axesEl.innerHTML = '';
    if (!draft) return;
    const slider = (a, min, max) => {
      const r = h('input', { type: 'range', min, max, step: 1, value: pose[a] });
      const val = h('span', { class: 'axis-val' }, fmt(pose[a], 0));
      r.addEventListener('input', () => { pose[a] = +r.value; val.textContent = fmt(pose[a], 0); if (model) model.setPose(pose); });
      return h('div', { class: 'axis-slider' }, h('b', { class: 'axis-letter' }, a.toUpperCase()), r, val);
    };
    axesEl.append(h('div', { class: 'axes-title' }, 'Tester les axes'), slider('x', 0, draft.travel.x), slider('y', 0, draft.travel.y), slider('z', -draft.travel.z, 0));
  }
  function setView(name) { if (model) viewer.setView(name, model.bounds()); }

  function open() {
    if (!draft) { const m = machines.current; if (m) { draft = structuredClone(m); savedJson = JSON.stringify(draft); isNew = false; } else { draft = defaultMachine('Ma fraiseuse'); isNew = true; savedJson = ''; } firstFit = true; }
    refresh();
  }
  machines.addEventListener('change', () => { if (viewEl.offsetParent) renderList(); });
  return { viewer, open, setView, confirmLeave };
}
