// Opens the graphics card for a program, on a canvas of its own: in the worker that draws, or in the one that runs the program.
import { Card } from '../gpu.mjs';
import { box, shelf } from './shelf.mjs';

// How the card is used: a device with little memory leaves out the largest sizes of the world's pictures and keeps less at hand.
export const frugal = (memory, phone) => ({ finest: memory >= 8 ? Infinity : memory >= 4 ? 1024 : 512, light: memory < 4, phone });
// 3D pictures go from the card straight to the canvas. say: tells the page something.
export async function open({ canvas, name, size, memory, phone, say }) {
  let sent = 0; const card = canvas && await Card.open(canvas, { log: (s) => say({ note: s }), shown: (width, height) => { sent = (sent + 1) | 0; if (width) say({ drawn: sent, width, height }); }, lost: (why) => say({ stopped: why, where: '' }), ...frugal(memory, phone) }).catch((e) => { say({ note: e.message }); return null; });
  const file = card && await shelf(name, size, 'pictures', ['shaders', 'gpu', 'formats']); if (file) card.remember(box(file)); // the graphics programs of earlier visits
  if (card) setInterval(() => say({ pace: card.pace() }), 1000);
  return { card: card ?? null, drawn: file };
}
