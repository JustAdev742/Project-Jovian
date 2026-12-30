// The page's side of slim.mjs: makes the saved copy smaller while nobody plays. say: hears { at, of, less } on the way, in bytes, and at the
// end { over, less, wrong }. stop() -> a promise: from then on the copy can be opened. What is done stays, and the next time goes on from there.
export function thin(say = () => {}) {
  let end; const gone = new Promise((yes) => { end = yes; }), w = new Worker(new URL('./slim.mjs', import.meta.url), { type: 'module', name: 'slim' }), over = (m) => { w.terminate(); end(); say(m); };
  w.onmessage = ({ data: m }) => { if (m.over === undefined) say(m); else over(m); }; w.onerror = (e) => over({ over: false, less: 0, wrong: e.message });
  return { stop() { w.postMessage({ stop: true }); return Promise.race([gone, new Promise((yes) => setTimeout(() => { w.terminate(); yes(); }, 4000))]); } }; // after 4 seconds it is closed as it is: the copy can bear that
}
