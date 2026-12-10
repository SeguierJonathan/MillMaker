// Page « Simulation & G-code » : enlèvement de matière (avant / lecture / après / écart à la pièce) et fichiers G-code.
import * as THREE from 'three';
import { h, icon, toast, busy, fmt, segmented } from './dom.js';
import { Viewer } from '../viewer/viewer.js';
import { project } from '../core/project.js';
import { current } from '../cam/current.js';
import { createSim } from '../cam/sim.js';
import { machines } from '../machine/machineStore.js';
import { MachineModel, disposeTree } from '../machine/machineModel.js';
import { SimStockMesh, fixturesObject, meshObject, pathsObject, toolObject, opColor, originObject } from '../viewer/camScene.js';
import { downloadBlob } from '../io/files.js';
import { formatDuration } from './camPage.js';
import { stockBounds } from './prepPage.js';
import { originText } from '../cam/gcode.js';

export function createSimPage({ leftEl, sideEl, viewEl, onEdit }) {
  const viewer = new Viewer(viewEl);
  const root = new THREE.Group();
  viewer.world.add(root);
  let model = null, modelFor = null;
  const show = { machine: true, paths: false, model: false };
  const S = { sim: null, prog: null, stockMesh: null, objs: {}, t: 0, playing: false, speed: 20, mode: 'avant', lastK: -1, file: 0, toolId: null };
  let fitted = false;

  const bar = buildBar();
  viewEl.append(bar.el);
  const code = buildCode();

  // ---------------------------------------------------------------- calcul
  async function open() {
    const prog = await busy('Calcul des trajets…', () => current.ensure());
    if (!prog || !prog.ctx) { S.sim = null; S.prog = prog; renderLeft(); renderSide(); clearScene(); return; }
    if (S.prog !== prog || !S.sim) {
      S.prog = prog;
      S.sim = await busy('Simulation de l’enlèvement de matière…', async () => createSim(prog, project.setup.quality));
      S.t = 0; S.playing = false; S.lastK = -1; S.file = 0;
      if (S.mode === 'lecture') S.mode = 'avant';
      buildScene();
    }
    renderLeft();
    renderSide();
    await syncMachine();
    apply();
  }
  current.addEventListener('stale', () => { if (viewEl.offsetParent) { pause(); open(); } });

  function clearScene() {
    for (const c of [...root.children]) { root.remove(c); disposeTree(c); }
    S.stockMesh = null; S.objs = {};
  }

  function buildScene() {
    clearScene();
    const ctx = S.prog.ctx, st = ctx.setup;
    root.position.set(...st.world);
    S.stockMesh = new SimStockMesh(S.sim);
    root.add(S.stockMesh.root);
    root.add(fixturesObject(st.fixtures));
    const ghost = meshObject(st.model, '#7aa2f7', { transparent: true, opacity: 0.35, depthWrite: false });
    ghost.visible = show.model;
    root.add(ghost);
    const idx = new Map(project.ops.map((o, i) => [o.id, i]));
    const paths = pathsObject(S.prog.items, null, { colorOf: (it) => opColor(idx.get(it.op.id) ?? 0) });
    paths.visible = show.paths;
    root.add(paths);
    const origin = originObject(ctx.origin, 15);
    root.add(origin);
    const tool = new THREE.Group();
    root.add(tool);
    S.objs = { ghost, paths, tool };
    if (!fitted) { setView('iso'); fitted = true; }
  }

  async function syncMachine() {
    const m = machines.current;
    if (!show.machine || !m) { if (model) { viewer.scene.remove(model.root); model.dispose(); model = null; modelFor = null; } return; }
    const sig = JSON.stringify(m);
    if (modelFor !== sig) {
      if (model) { viewer.scene.remove(model.root); model.dispose(); }
      model = new MachineModel(m); modelFor = sig; S.toolId = null;
      viewer.scene.add(model.root);
      await model.ready;
    }
  }

  // ---------------------------------------------------------------- affichage d'un instant
  function apply() {
    const sim = S.sim;
    if (!sim || !S.stockMesh) { bar.el.classList.add('hidden'); return; }
    bar.el.classList.toggle('hidden', S.mode !== 'lecture');
    let Z, pose = null;
    if (S.mode === 'avant') Z = sim.init;
    else if (S.mode === 'apres' || S.mode === 'compare') Z = sim.final;
    else {
      pose = sim.pose(S.t);
      Z = pose ? sim.at(pose.k, pose.frac) : sim.init;
    }
    S.stockMesh.setMode(S.mode === 'compare' ? 'compare' : 'stock');
    const key = S.mode === 'lecture' ? `l${pose ? pose.k + ':' + Math.round(pose.frac * 20) : 0}` : S.mode;
    if (key !== S.lastK) {
      S.stockMesh.update(Z, S.mode === 'compare' ? sim.compare(sim.final) : null);
      S.lastK = key;
    }
    // Outil
    const ctx = S.prog.ctx;
    const it = pose ? S.prog.items[pose.item] : null;
    const tool = it ? it.tool : null;
    if (model) {
      if ((tool && tool.id) !== S.toolId) { model.setTool(tool); S.toolId = tool && tool.id; }
      const w = ctx.setup.world;
      if (pose) model.setPose({ x: w[0] + pose.x, y: w[1] + pose.y, z: w[2] + pose.z - (machines.current.noseZ - tool.stickout) });
      else model.setPose({ x: w[0] + ctx.setup.stock.size[0] / 2, y: w[1] + ctx.setup.stock.size[1] / 2, z: 0 });
      S.objs.tool.visible = false;
    } else if (S.objs.tool) {
      if ((tool && tool.id) !== S.toolId) { for (const c of [...S.objs.tool.children]) { S.objs.tool.remove(c); disposeTree(c); } if (tool) S.objs.tool.add(toolObject(tool)); S.toolId = tool && tool.id; }
      S.objs.tool.visible = !!pose;
      if (pose) S.objs.tool.position.set(pose.x, pose.y, pose.z);
    }
    // Barre de lecture et G-code
    bar.slider.value = sim.total ? Math.round((S.t / sim.total) * 1000) : 0;
    bar.time.textContent = `${formatDuration(S.t)} / ${formatDuration(sim.total)}`;
    bar.play.innerHTML = ''; bar.play.append(icon(S.playing ? 'pause' : 'play'));
    bar.readout.textContent = pose && it ? `${it.op.name} · T${tool.number} · X${fmt(pose.x - ctx.origin[0], 2)} Y${fmt(pose.y - ctx.origin[1], 2)} Z${fmt(pose.z - ctx.origin[2], 2)}${pose.t === 'r' ? ' · rapide' : ''}` : '';
    code.highlight(pose ? pose.k : -1);
  }

  // ---------------------------------------------------------------- lecture
  let raf = null, lastTs = 0;
  function loop(ts) {
    if (!S.playing) { raf = null; return; }
    const dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 0;
    lastTs = ts;
    S.t = Math.min(S.sim.total, S.t + dt * S.speed);
    if (S.t >= S.sim.total) S.playing = false;
    apply();
    raf = requestAnimationFrame(loop);
  }
  function play() {
    if (!S.sim) return;
    if (S.mode !== 'lecture') setMode('lecture', false);
    if (S.t >= S.sim.total) S.t = 0;
    S.playing = true; lastTs = 0;
    if (!raf) raf = requestAnimationFrame(loop);
    apply();
  }
  function pause() { S.playing = false; if (S.sim) apply(); }
  function togglePlay() { if (S.playing) pause(); else play(); }
  function setMode(m, rerender = true) {
    S.mode = m;
    if (m !== 'lecture') S.playing = false;
    if (rerender) renderLeft();
    apply();
  }

  function buildBar() {
    const play = h('button', { class: 'icon-btn sim-play', title: 'Lecture / pause (Espace)' });
    const slider = h('input', { type: 'range', min: 0, max: 1000, step: 1, value: 0 });
    const time = h('span', { class: 'sim-time' });
    const speed = h('select', { title: 'Vitesse de lecture' }, ...[1, 5, 20, 50, 100, 300].map((v) => h('option', { value: v, selected: v === 20 }, `× ${v}`)));
    const restart = h('button', { class: 'icon-btn', title: 'Revenir au début' }, icon('undo'));
    const end = h('button', { class: 'icon-btn', title: 'Aller à la fin' }, icon('redo'));
    const prevL = h('button', { class: 'icon-btn', title: 'Mouvement précédent (↑)' }, icon('chevronLeft'));
    const nextL = h('button', { class: 'icon-btn', title: 'Mouvement suivant (↓)' }, icon('chevron'));
    const readout = h('span', { class: 'sim-readout-line' });
    const el = h('div', { class: 'sim-bar hidden' }, restart, prevL, play, nextL, end, slider, time, speed, readout);
    play.addEventListener('click', togglePlay);
    restart.addEventListener('click', () => { S.t = 0; pause(); });
    end.addEventListener('click', () => { if (S.sim) { S.t = S.sim.total; pause(); } });
    prevL.addEventListener('click', () => stepMove(-1));
    nextL.addEventListener('click', () => stepMove(1));
    slider.addEventListener('input', () => { if (!S.sim) return; S.t = (slider.value / 1000) * S.sim.total; apply(); });
    speed.addEventListener('change', () => { S.speed = +speed.value; speed.blur(); });
    return { el, play, slider, time, readout };
  }
  function stepMove(d) {
    if (!S.sim) return;
    pause();
    const p = S.sim.pose(S.t);
    const k = Math.max(0, Math.min(S.sim.moves.length - 1, (p ? p.k : 0) + (d > 0 ? 1 : p && p.frac > 0 ? 0 : -1)));
    S.t = S.sim.times[k];
    if (S.mode !== 'lecture') setMode('lecture');
    apply();
  }
  function goMove(k) { if (!S.sim) return; pause(); S.t = S.sim.times[Math.max(0, Math.min(S.sim.times.length - 1, k + 1))]; if (S.mode !== 'lecture') setMode('lecture'); apply(); }

  // ---------------------------------------------------------------- panneau de gauche
  const fact = (k, v) => h('div', { class: 'fact' }, h('span', {}, k), h('b', {}, v));
  function renderLeft() {
    leftEl.innerHTML = '';
    const prog = S.prog;
    if (!prog || !prog.ctx) {
      leftEl.append(h('section', { class: 'card' }, h('h2', {}, 'Simulation'), h('p', { class: 'hint' }, (prog && prog.checks[0] && prog.checks[0].text) || 'Rien à simuler : importe une pièce et ajoute des opérations.'), h('button', { class: 'btn block', onclick: onEdit }, 'Aller à Usinage')));
      return;
    }
    const sim = S.sim, m = machines.current;
    leftEl.append(h('section', { class: 'card' },
      h('h2', {}, 'Avant / après'),
      segmented([['avant', 'Avant'], ['lecture', 'Lecture'], ['apres', 'Après'], ['compare', 'Écart']], S.mode, (v) => { if (v === 'lecture') play(); else setMode(v); }),
      S.mode === 'compare' ? h('div', { class: 'legend-row' },
        h('span', {}, h('i', { class: 'lg', style: { background: '#5a8cf0' } }), 'matière restante'),
        h('span', {}, h('i', { class: 'lg', style: { background: '#4db34d' } }), 'à la cote (± 0,05)'),
        h('span', {}, h('i', { class: 'lg', style: { background: '#db3340' } }), 'pièce entamée')) : null,
      h('p', { class: 'hint small' }, S.mode === 'avant' ? 'Le brut avant usinage, sur sa fixation.' : S.mode === 'lecture' ? 'L’outil enlève la matière, opération après opération (Espace : lecture / pause).' : S.mode === 'apres' ? 'Le brut à la fin du programme.' : 'Écart entre le brut usiné et la pièce dessinée.')));
    const sum = sim.summary();
    const errs = [...prog.checks, ...prog.items.flatMap((it) => it.notes.map((n) => ({ ...n, text: `${it.op.name} : ${n.text}` })))].filter((c) => c.level !== 'ok');
    const coll = sim.collisions;
    leftEl.append(h('section', { class: 'card' },
      h('h2', {}, 'Programme'),
      h('div', { class: 'sim-facts' },
        fact('Machine', m ? m.name : '—'),
        fact('Opérations', String(prog.items.length)),
        fact('Outils', [...new Set(prog.items.filter((i) => i.tool).map((i) => 'T' + i.tool.number))].join(' ') || '—'),
        fact('Durée estimée', formatDuration(sim.total)),
        fact('Zéro pièce', originText(prog.ctx)),
        fact('Matière restante', `${fmt(sum.left * 100, 1)} % de la surface (max ${fmt(sum.maxLeft, 2)} mm)`),
        fact('Pièce entamée', sum.gouge > 0.0005 ? `${fmt(sum.gouge * 100, 2)} % (max ${fmt(sum.maxGouge, 2)} mm)` : 'non')),
      h('button', { class: 'btn ghost block', onclick: onEdit }, 'Modifier les opérations')));
    const checks = h('section', { class: 'card' }, h('h2', {}, 'Vérifications'));
    if (!errs.length && !coll.length) checks.append(h('div', { class: 'check-line ok' }, h('span', { class: 'status-dot ok' }), 'Aucun problème détecté.'));
    for (const c of coll.slice(0, 8)) checks.append(h('div', { class: 'check-line error clickable', onclick: () => goMove(c.k - 1) }, h('span', { class: 'status-dot error' }), `${c.text} (cliquer pour voir)`));
    if (coll.length > 8) checks.append(h('div', { class: 'p-sub' }, `… et ${coll.length - 8} autre(s).`));
    for (const c of errs) checks.append(h('div', { class: 'check-line ' + c.level }, h('span', { class: 'status-dot ' + c.level }), c.text));
    leftEl.append(checks);
    const ops = h('ul', { class: 'piece-list' });
    let acc = 0;
    prog.items.forEach((it) => {
      const k0 = acc; acc += it.moves.length;
      const i = project.ops.findIndex((o) => o.id === it.op.id);
      ops.append(h('li', { class: 'piece', onclick: () => goMove(k0) },
        h('span', { class: 'swatch', style: { background: opColor(i) } }),
        h('div', { class: 'p-text' }, h('div', { class: 'p-name' }, it.op.name), h('div', { class: 'p-sub' }, `${it.tool ? 'T' + it.tool.number : '—'} · ${formatDuration(it.time)}`))));
    });
    leftEl.append(h('section', { class: 'card grow-card' }, h('h2', {}, 'Opérations'), ops));
  }

  // ---------------------------------------------------------------- G-code (à droite)
  function renderSide() {
    const files = current.files || [];
    code.setFile(files[S.file] || null);
    const head = sideEl.querySelector('.gc-files');
    head.innerHTML = '';
    if (!files.length) { head.append(h('p', { class: 'hint' }, machines.current ? 'Pas de G-code.' : 'Crée d’abord ta machine (page Machine).')); return; }
    const m = machines.current;
    if (files.length > 1) head.append(h('div', { class: 'field' }, h('span', {}, 'Fichiers (un par outil)'),
      segmented(files.map((f, i) => [String(i), `T${f.tools.join(',')}`]), String(S.file), (v) => { S.file = +v; code.setFile(files[S.file]); apply(); })));
    const f = files[S.file];
    head.append(h('div', { class: 'sim-facts' }, fact('Fichier', f.name), fact('Contrôleur', m.controller === 'grbl' ? 'GRBL' : 'FluidNC'), fact('Changement d’outil', { manual: 'pause M0', m6: 'M6', split: 'un fichier par outil' }[m.toolChange]), fact('Lignes', fmt(f.lines, 0))),
      h('div', { class: 'row gc-actions' },
        h('button', { class: 'btn primary', onclick: () => { for (const x of (files.length > 1 ? files : [f])) downloadBlob(new Blob([x.text], { type: 'text/plain' }), x.name); } }, icon('download'), files.length > 1 ? 'Tout télécharger' : 'Télécharger'),
        h('button', { class: 'btn', onclick: async () => { await navigator.clipboard.writeText(f.text); toast('G-code copié.'); } }, icon('copy'), 'Copier')));
  }

  function buildCode() {
    const files = h('section', { class: 'card gc-files-card' }, h('h2', {}, 'Fichier G-code'), h('div', { class: 'gc-files' }));
    const counter = h('span', { class: 'gc-counter' });
    const scroller = h('div', { class: 'gc-lines virtual' });
    const spacer = h('div', { class: 'gc-spacer' });
    const win = h('div', { class: 'gc-window' });
    scroller.append(spacer, win);
    sideEl.append(files, h('section', { class: 'card gc-card' }, h('div', { class: 'gc-head' }, h('h2', {}, 'G-code'), counter), scroller,
      h('div', { class: 'p-sub' }, 'Clique une ligne pour y aller · ↑ ↓ pas à pas · Espace lecture')));
    const RH = 18;
    let file = null, cur = -1;
    const kind = (t) => (t.startsWith('(') ? 'comment' : /^G0|^X|^Y|^Z/.test(t) && !/G1/.test(t) ? 'rapid' : /^(S|M|T|G4)/.test(t) ? 'setup' : 'cut');
    function render() {
      win.innerHTML = '';
      if (!file) return;
      const first = Math.max(0, Math.floor(scroller.scrollTop / RH) - 5);
      const n = Math.ceil(scroller.clientHeight / RH) + 10;
      win.style.transform = `translateY(${first * RH}px)`;
      for (let i = first; i < Math.min(file.rows.length, first + n); i++) {
        const t = file.rows[i];
        const mm = t.match(/^([^(]*)(\(.*\))?$/) || [t, t, ''];
        win.append(h('div', { class: 'gl k-' + kind(t) + (i === cur ? ' cur' : ''), 'data-i': i, style: { height: RH + 'px' } },
          h('span', { class: 'ln' }, String(i + 1)), h('span', { class: 'tx' }, mm[1], mm[2] ? h('span', { class: 'cm' }, mm[2]) : null)));
      }
    }
    scroller.addEventListener('scroll', render);
    new ResizeObserver(render).observe(scroller);
    scroller.addEventListener('click', (e) => {
      const row = e.target.closest('.gl');
      if (!row || !file) return;
      const line = +row.dataset.i;
      // Premier mouvement écrit sur cette ligne (ou après)
      let k = -1;
      for (let q = 0; q < file.moveLine.length; q++) if (file.moveLine[q] >= line) { k = q; break; }
      if (k >= 0) goMove(k - 1);
    });
    return {
      setFile(f) { file = f; cur = -1; spacer.style.height = f ? f.rows.length * RH + 'px' : '0'; scroller.scrollTop = 0; render(); counter.textContent = f ? `${fmt(f.rows.length, 0)} lignes` : ''; },
      highlight(k) {
        if (!file) return;
        const line = k >= 0 && k + 1 < file.moveLine.length ? file.moveLine[k + 1] : -1;
        if (line === cur) return;
        cur = line;
        counter.textContent = line >= 0 ? `ligne ${fmt(line + 1, 0)} / ${fmt(file.rows.length, 0)}` : `${fmt(file.rows.length, 0)} lignes`;
        if (line >= 0) {
          const top = line * RH, hgt = scroller.clientHeight;
          if (top < scroller.scrollTop + RH || top > scroller.scrollTop + hgt - 2 * RH) scroller.scrollTop = top - hgt / 3;
        }
        render();
      },
    };
  }

  // ---------------------------------------------------------------- vues
  function setView(name) {
    if (!S.prog || !S.prog.ctx) return;
    const b = stockBounds(S.prog.ctx.setup);
    const pad = 20;
    const target = { min: b.min.map((v) => v - pad), max: b.max.map((v, k) => v + (k === 2 ? 3 * pad : pad)) };
    target.size = target.max.map((v, k) => v - target.min[k]); target.center = target.max.map((v, k) => (v + target.min[k]) / 2);
    if (name === 'brut') { viewer.setView('iso', target, model ? model.bounds() : target); return; }
    const all = model ? model.bounds() : target;
    viewer.setView(name, name === 'iso' ? target : all, all);
  }
  async function setShow(key, on) {
    show[key] = on;
    if (key === 'machine') { await syncMachine(); S.toolId = null; apply(); }
    if (key === 'paths' && S.objs.paths) S.objs.paths.visible = on;
    if (key === 'model' && S.objs.ghost) S.objs.ghost.visible = on;
  }

  document.addEventListener('keydown', (e) => {
    if (!viewEl.offsetParent || e.target.closest('input, select, textarea') || document.querySelector('.modal-backdrop')) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.code === 'ArrowDown' || e.code === 'ArrowRight') { e.preventDefault(); stepMove(1); }
    else if (e.code === 'ArrowUp' || e.code === 'ArrowLeft') { e.preventDefault(); stepMove(-1); }
  });

  return { viewer, open, pause, setView, setShow };
}
