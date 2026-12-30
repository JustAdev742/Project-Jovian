// A question to Nova's server, which sleeps when nobody has played for a while and takes about a minute to wake. What answers for it until
// then isn't Nova: no JSON. Asked again until Nova itself has answered, whatever that is.
const LONG = 150000, BREAK = 2500, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function patient(address, options = {}, waking = () => {}, long = LONG) {
  const began = performance.now(), slow = setTimeout(waking, 4000);
  try {
    for (;;) {
      let r = null; try { r = await fetch(address, { ...options, signal: AbortSignal.timeout(60000) }); } catch (e) { if (navigator.onLine === false) throw e; }
      if (r && (r.ok || /json/.test(r.headers.get('content-type') ?? '') || (r.status < 500 && r.status !== 429))) return r;
      if (performance.now() - began > long) throw new Error('no answer'); waking(); await sleep(BREAK);
    }
  } finally { clearTimeout(slow); }
}
