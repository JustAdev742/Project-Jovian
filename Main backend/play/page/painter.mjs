// The worker that draws (../painter.mjs). What it has to say goes straight to the page.
import { HEAD } from '../brush.mjs';
import { Painter } from '../painter.mjs';
import { open } from './easel.mjs';
import { BELL } from './ring.mjs';

const door = new MessageChannel(), through = []; door.port1.onmessage = () => through.shift()(); const breathe = () => new Promise((r) => { through.push(r); door.port2.postMessage(0); });

// brush: the memory with the list. shared: what the first core sleeps at; with several cores another one draws. watch: tells
// every few seconds what there was to do.
self.onmessage = async ({ data: { canvas, brush, shared, several, watch, name, size, memory = navigator.deviceMemory ?? 4, phone, noted } }) => {
  const I = new Int32Array(brush), bell = several ? [I, HEAD.BELL] : [new Int32Array(shared), BELL]; let failed = false;
  const state = (n) => { Atomics.store(I, HEAD.STATE, n); Atomics.notify(I, HEAD.STATE); }, gone = () => { state(3); Atomics.notify(I, HEAD.READ); Atomics.add(...bell, 1); Atomics.notify(...bell); };
  try {
    const { card, drawn } = await open({ canvas, name, size, memory, phone, say: (m) => { if (m.stopped) gone(); if (!failed) postMessage(m); } });
    if (!card) { state(2); return; } const painter = new Painter(card, brush, bell, breathe); state(1);
    if (noted) setInterval(() => { const w = card.weight; postMessage({ step: `drawn ${card.stats.frames ?? 0}, the card holds ${Math.round(Object.entries(w).reduce((n, [k, v]) => n + (k === 'count' ? 0 : v), 0) / 2 ** 20)} MB` }); }, 3000);
    if (drawn) setInterval(() => drawn.flush(), 15000);
    if (watch) watching(card, painter);
    await painter.run();
  } catch (e) { failed = true; gone(); postMessage({ stopped: `drawing went wrong: ${e.message}`, where: `the painter: ${e.stack}` }); }
};

function watching(card, painter) { // for finding waste
  let was = null; setInterval(() => {
    const now = { at: performance.now(), idle: painter.idled, waited: painter.waited, ...card.stats }, mb = (n) => Math.round(n / 2 ** 20), before = was ?? now; was = now; if (before === now) return;
    const by = Object.fromEntries(Object.entries(now).map(([k, v]) => [k, v - before[k]])), each = Math.max(1, by.frames), passes = [...(card.tally ?? [])].map(([k, v]) => [k, ...v.map((x) => +(x / each).toFixed(1))]).sort((x, y) => y[2] - x[2]).slice(0, 40); card.tally = new Map(); card.now_ = [0, 0, 0];
    postMessage({ painted: { ...Object.fromEntries(Object.entries(by).map(([k, v]) => [k, Math.round(v)])), weight: Object.fromEntries(Object.entries(card.weight).map(([k, v]) => [k, k === 'count' ? v : mb(v)])), forms: Object.fromEntries([...card.forms].filter((x) => x[1][0]).map(([k, [n, b]]) => [k, [n, mb(b)]])), packed: card.repack?.blocks, passes } });
  }, 5000);
}
