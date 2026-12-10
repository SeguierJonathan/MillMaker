// Page « Commande » : piloter la fraiseuse (GRBL par USB ou FluidNC par WiFi), faire les zéros, lancer le programme.
import { h, icon, toast, fmt, segmented, busy } from './dom.js';
import { Viewer } from '../viewer/viewer.js';
import { project } from '../core/project.js';
import { computeSetup } from '../cam/setup.js';
import { current } from '../cam/current.js';
import { machines } from '../machine/machineStore.js';
import { MachineModel } from '../machine/machineModel.js';
import { SetupScene } from '../viewer/camScene.js';
import { fluidnc } from '../machine/fluidnc.js';
import { grbl, GrblSerial } from '../machine/grblSerial.js';
import { formatDuration } from './camPage.js';

const STATES = { Idle: 'Prête', Run: 'En marche', Hold: 'En pause', Jog: 'Déplacement', Alarm: 'Alarme', Door: 'Porte ouverte', Check: 'Test', Home: 'Prise d’origine', Sleep: 'Veille' };

export function createControlPage({ leftEl, viewEl, rightEl, onMachine }) {
  const viewer = new Viewer(viewEl);
  const scene = new SetupScene(viewer.world);
  let model = null, modelFor = null, fitted = false;
  const ui = { step: +(localStorage.getItem('mm.jogStep') || 1), feed: +(localStorage.getItem('mm.jogFeed') || 1000), rpm: 12000, file: 0 };
  const L = {};
  const logLines = [];

  const m = () => machines.current;
  const link = () => (m() && m().controller === 'fluidnc' ? fluidnc : grbl);

  for (const drv of [fluidnc, grbl]) {
    drv.addEventListener('state', () => { if (drv === link()) { renderLeft(); renderRight(); } });
    drv.addEventListener('status', (e) => { if (drv === link()) onStatus(e.detail); });
    drv.addEventListener('log', (e) => { if (drv === link()) log(e.detail.text, e.detail.kind); });
    drv.addEventListener('alarm', (e) => { if (drv === link()) toast(`Alarme machine : ${e.detail}. Fais « Déverrouiller » ou une prise d’origine.`, 'error', 8000); });
    drv.addEventListener('stream', (e) => { if (drv === link()) onStream(e.detail); });
  }

  // ---------------------------------------------------------------- panneau de gauche : connexion, position, déplacements
  function renderLeft() {
    leftEl.innerHTML = '';
    const mm = m();
    if (!mm) { leftEl.append(h('section', { class: 'card' }, h('h2', {}, 'Machine'), h('p', { class: 'hint' }, 'Crée d’abord ta machine.'), h('button', { class: 'btn primary block', onclick: onMachine }, 'Page Machine'))); return; }
    const d = link();
    const on = d.online;
    const usb = mm.controller !== 'fluidnc';
    const host = h('input', { type: 'text', value: mm.connection.host || '', placeholder: '192.168.1.50', disabled: on });
    const connect = async () => {
      try {
        if (usb) await d.connect(null, { baudRate: 115200 });
        else {
          const hv = host.value.trim();
          if (hv !== mm.connection.host) await machines.save({ ...mm, connection: { ...mm.connection, host: hv } });
          await busy(`Connexion à ${hv}…`, () => d.connect(hv, { port: mm.connection.port }));
        }
        toast(`Connecté${d.version ? ` (${d.version})` : ''}.`);
      } catch (e) { toast(e.message, 'error', 8000); }
    };
    leftEl.append(h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Connexion'), h('span', { class: 'conn-badge ' + d.state }, { online: 'Connectée', connecting: 'Connexion…', offline: 'Déconnectée' }[d.state])),
      h('div', { class: 'p-sub' }, `${mm.name} · ${usb ? 'GRBL par USB' : 'FluidNC par WiFi'}`),
      !usb ? h('label', { class: 'field' }, h('span', {}, 'Adresse IP'), host) : null,
      usb && !GrblSerial.supported ? h('div', { class: 'warn' }, 'L’USB série demande Chrome ou Edge sur ordinateur.') : null,
      h('div', { class: 'btn-row' }, on
        ? h('button', { class: 'btn', onclick: () => d.disconnect() }, 'Déconnecter')
        : h('button', { class: 'btn primary', onclick: connect, disabled: d.state === 'connecting' }, icon('plug'), usb ? 'Connecter (USB)' : 'Connecter'))));

    // Position
    L.state = h('div', { class: 'ctl-state' });
    L.dro = h('div', { class: 'dro' });
    const zero = (axes, label) => h('button', { class: 'btn small', disabled: !on, title: `Zéro pièce (G54) ${axes.toUpperCase()} à la position actuelle`, onclick: () => send(`G10 L20 P1 ${axes.split('').map((a) => a.toUpperCase() + '0').join(' ')}`) }, label);
    leftEl.append(h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Position (pièce)'), L.state),
      L.dro,
      h('div', { class: 'btn-row wrap' }, zero('x', 'Zéro X'), zero('y', 'Zéro Y'), zero('z', 'Zéro Z'), zero('xy', 'Zéro XY'), zero('xyz', 'Tout')),
      h('p', { class: 'hint small' }, 'Amène la pointe de l’outil sur le zéro choisi dans Préparation (coin ou centre du brut, dessus), puis clique sur le zéro correspondant.')));

    // Déplacements
    const steps = [[0.01, '0,01'], [0.1, '0,1'], [1, '1'], [10, '10'], [50, '50']];
    const feed = h('input', { type: 'number', value: ui.feed, step: 100, min: 10 });
    feed.addEventListener('input', () => { const v = +feed.value; if (v > 0) { ui.feed = v; localStorage.setItem('mm.jogFeed', v); } });
    const jb = (cls, title, axis, dir, label) => h('button', { class: 'jog ' + cls, title, disabled: !on, onclick: () => jog(axis, dir) }, label);
    leftEl.append(h('section', { class: 'card' },
      h('h2', {}, 'Déplacements'),
      h('div', { class: 'field' }, h('span', {}, 'Pas (mm)'), segmented(steps.map(([v, l]) => [String(v), l]), String(ui.step), (v) => { ui.step = +v; localStorage.setItem('mm.jogStep', v); })),
      h('label', { class: 'field' }, h('span', {}, 'Vitesse'), h('div', { class: 'unit-input' }, feed, h('em', {}, 'mm/min'))),
      h('div', { class: 'jog-pads' },
        h('div', { class: 'jog-pad' }, h('div', { class: 'jog-title' }, 'X Y'), jb('up', 'Y +', 'Y', 1, '▲'), jb('left', 'X −', 'X', -1, '◀'), jb('right', 'X +', 'X', 1, '▶'), jb('down', 'Y −', 'Y', -1, '▼')),
        h('div', { class: 'jog-pad z' }, h('div', { class: 'jog-title' }, 'Z'), jb('up', 'Z + (monter)', 'Z', 1, '▲'), jb('down', 'Z − (descendre)', 'Z', -1, '▼'))),
      h('div', { class: 'btn-row wrap' },
        h('button', { class: 'btn small', disabled: !on, onclick: () => send('$H'), title: 'Prise d’origine ($H)' }, icon('home'), 'Origine'),
        h('button', { class: 'btn small', disabled: !on, onclick: () => send('$X'), title: 'Déverrouiller après une alarme ($X)' }, 'Déverrouiller'),
        h('button', { class: 'btn small', disabled: !on, onclick: goZero, title: 'Remonte en Z puis va au-dessus du zéro pièce' }, icon('target'), 'Aller au zéro'),
        h('button', { class: 'btn small', disabled: !on, onclick: () => send('G53 G0 Z-1'), title: 'Remonte la broche presque en haut (coordonnées machine)' }, 'Broche en haut')),
      h('p', { class: 'hint small' }, 'Clavier : flèches = X / Y, Page haut / bas = Z (page Commande ouverte).')));

    // Broche
    const rpm = h('input', { type: 'number', value: ui.rpm, step: 500, min: 0 });
    rpm.addEventListener('input', () => { ui.rpm = +rpm.value; });
    leftEl.append(h('section', { class: 'card' },
      h('h2', {}, 'Broche'),
      h('label', { class: 'field' }, h('span', {}, 'Vitesse'), h('div', { class: 'unit-input' }, rpm, h('em', {}, 'tr/min'))),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', disabled: !on, onclick: () => send(`S${Math.round(ui.rpm)} M3`) }, 'Démarrer'),
        h('button', { class: 'btn', disabled: !on, onclick: () => send('M5') }, 'Arrêter'))));
    if (d.status) onStatus(d.status);
    else drawDro(null);
  }

  // ---------------------------------------------------------------- panneau de droite : programme, console
  function renderRight() {
    rightEl.innerHTML = '';
    const d = link(), on = d.online;
    const files = current.files || [];
    const f = files[ui.file] || files[0];
    const total = current.program ? current.program.items.reduce((s, it) => s + (it.time || 0), 0) : 0;
    L.prog = h('div', { class: 'prog-state' });
    rightEl.append(h('section', { class: 'card' },
      h('h2', {}, 'Programme'),
      f ? h('div', {},
        files.length > 1 ? h('div', { class: 'field' }, h('span', {}, 'Fichier (un par outil)'), segmented(files.map((x, i) => [String(i), `T${x.tools.join(',')}`]), String(ui.file), (v) => { ui.file = +v; renderRight(); })) : null,
        h('div', { class: 'sim-facts' },
          h('div', { class: 'fact' }, h('span', {}, 'Fichier'), h('b', {}, f.name)),
          h('div', { class: 'fact' }, h('span', {}, 'Lignes'), h('b', {}, fmt(f.lines, 0))),
          h('div', { class: 'fact' }, h('span', {}, 'Durée estimée'), h('b', {}, formatDuration(total)))),
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn primary', disabled: !on || !!d.stream, onclick: () => start(f) }, icon('play'), 'Lancer'),
          h('button', { class: 'btn', disabled: !on, onclick: () => d.realtime('hold') }, icon('pause'), 'Pause'),
          h('button', { class: 'btn', disabled: !on, onclick: () => d.realtime('resume') }, 'Reprendre'),
          h('button', { class: 'btn danger', disabled: !on, onclick: stop }, icon('stop'), 'Arrêter')),
        L.prog)
        : h('p', { class: 'hint' }, 'Pas de programme : prépare les opérations dans Usinage.'),
      h('p', { class: 'hint small' }, 'Avant de lancer : outil monté, zéros faits, brut bien serré. Garde la main près de l’arrêt d’urgence.')));
    L.log = h('div', { class: 'ctl-log' });
    const cmd = h('input', { type: 'text', placeholder: 'Commande (ex. G0 X0 Y0, $$, $I)…', disabled: !on });
    cmd.addEventListener('keydown', (e) => { if (e.key === 'Enter' && cmd.value.trim()) { send(cmd.value.trim()); cmd.value = ''; } });
    rightEl.append(h('section', { class: 'card grow-card console-card' }, h('h2', {}, 'Console'), L.log, cmd));
    for (const l of logLines) L.log.append(l);
    L.log.scrollTop = L.log.scrollHeight;
  }

  // ---------------------------------------------------------------- actions
  async function send(line) {
    try { await link().command(line); } catch (e) { toast(e.message, 'error', 6000); }
  }
  function jog(axis, dir) {
    const d = link();
    if (!d.online) return;
    d.command(`$J=G91 G21 ${axis}${fmt3(dir * ui.step)} F${Math.round(ui.feed)}`, { log: false }).catch((e) => toast(e.message, 'error'));
  }
  async function goZero() {
    const mm = m();
    await send(`G53 G0 Z-1`);
    await send('G90 G0 X0 Y0');
    toast('Au-dessus du zéro pièce : descends en Z avec un petit pas pour vérifier.');
    return mm;
  }
  async function start(f) {
    const d = link();
    const st = d.status && d.status.state;
    if (st && st !== 'Idle') { toast(`La machine n’est pas prête (${STATES[st.split(':')[0]] || st}).`, 'warn'); return; }
    try { d.startStream(f.text); log(`Envoi de ${f.name} (${f.lines} lignes)…`, 'info'); } catch (e) { toast(e.message, 'error'); }
  }
  function stop() { const d = link(); if (d.stream) d.stopStream(); else { d.realtime('hold'); setTimeout(() => d.realtime('reset'), 300); } send('M5').catch(() => {}); }

  function onStream(s) {
    if (!L.prog) return;
    L.prog.innerHTML = '';
    if (s.done) {
      L.prog.append(h('div', { class: 'check-line ' + (s.error ? 'error' : 'ok') }, h('span', { class: 'status-dot ' + (s.error ? 'error' : 'ok') }), s.error ? `Programme interrompu : ${s.error}` : 'Programme envoyé en entier.'));
      renderRight();
      return;
    }
    const pct = s.total ? (s.acked / s.total) * 100 : 0;
    L.prog.append(h('div', { class: 'progress' }, h('i', { style: { width: pct + '%' } })), h('div', { class: 'p-sub' }, `Ligne ${fmt(s.acked, 0)} / ${fmt(s.total, 0)} (${fmt(pct, 0)} %)`));
  }

  function onStatus(s) {
    if (L.state) {
      const k = (s.state || '').split(':')[0];
      L.state.textContent = STATES[k] || s.state || '';
      L.state.className = 'ctl-state ' + k.toLowerCase();
    }
    drawDro(s);
    // Machine 3D
    if (model && s.mpos) model.setPose({ x: s.mpos[0], y: s.mpos[1], z: Math.min(0, s.mpos[2]) });
  }
  function drawDro(s) {
    if (!L.dro) return;
    L.dro.innerHTML = '';
    ['X', 'Y', 'Z'].forEach((a, k) => {
      const w = s && s.wpos ? s.wpos[k] : null, mp = s && s.mpos ? s.mpos[k] : null;
      L.dro.append(h('div', { class: 'dro-axis' }, h('b', {}, a), h('span', {}, w == null ? '—' : fmt3s(w)), h('em', {}, mp == null ? '' : `machine ${fmt3s(mp)}`)));
    });
  }
  function log(text, kind = 'in') {
    const line = h('div', { class: 'll ' + kind }, text);
    logLines.push(line);
    if (logLines.length > 400) logLines.shift();
    if (L.log) { L.log.append(line); while (L.log.childElementCount > 400) L.log.firstChild.remove(); L.log.scrollTop = L.log.scrollHeight; }
  }

  // Clavier : déplacements
  document.addEventListener('keydown', (e) => {
    if (!viewEl.offsetParent || e.target.closest('input, select, textarea') || document.querySelector('.modal-backdrop')) return;
    const map = { ArrowLeft: ['X', -1], ArrowRight: ['X', 1], ArrowUp: ['Y', 1], ArrowDown: ['Y', -1], PageUp: ['Z', 1], PageDown: ['Z', -1] };
    const j = map[e.key];
    if (j) { e.preventDefault(); jog(...j); }
  });

  // ---------------------------------------------------------------- vue 3D
  async function syncScene() {
    const mm = m();
    const st = computeSetup(project, mm);
    scene.update(st.model ? st : null, { stock: true });
    if (!mm) return;
    const sig = JSON.stringify(mm);
    if (modelFor !== sig) {
      if (model) { viewer.scene.remove(model.root); model.dispose(); }
      model = new MachineModel(mm); modelFor = sig;
      viewer.scene.add(model.root);
      await model.ready;
      const t = current.program && current.program.items.find((it) => it.tool);
      model.setTool(t ? t.tool : null);
    }
    if (!fitted) { setView('iso'); fitted = true; }
  }
  function setView(name) { if (model) viewer.setView(name, model.bounds()); }

  async function open() {
    renderLeft();
    await current.ensure().catch(() => {});
    renderRight();
    syncScene();
  }
  machines.addEventListener('change', () => { if (viewEl.offsetParent) { renderLeft(); syncScene(); } });
  current.addEventListener('change', () => { if (viewEl.offsetParent) renderRight(); });

  return { viewer, open, setView };
}

const fmt3 = (v) => (Math.round(v * 1000) / 1000).toString();
const fmt3s = (v) => (v >= 0 ? ' ' : '') + v.toFixed(3);
