// A worker that runs lanterns.exe --check in the browser and compares its pictures and numbers with what Windows printed.
// Open the page, then: new Worker('../test/graphics.mjs', { type: 'module' }) and post it {}. It says what it prints on the
// way, and at the end (done) what differs.

const get = async (f) => { const r = await fetch(f); if (!r.ok) throw new Error('not found: ' + f); return r; };
self.onmessage = async ({ data: { program = 'lanterns', args = '--check', near = 3, watch = 0, wide, phone = false, beside } }) => { // beside: { brush, shared } of a painter that the page has started (page/painter.mjs)
  // Loaded only now: the layer waits for the browser once while it loads (jumps.mjs), and what was posted before that is lost to a worker that doesn't listen yet.
  const [{ Machine }, { Disk, Windows }, { Card }, { Brush, HEAD }, { doze }, { BELL }] = await Promise.all(['../machine.mjs', '../windows.mjs', '../gpu.mjs', '../brush.mjs', '../common.mjs', '../page/ring.mjs'].map((f) => import(f)));
  const complaints = [], idle = new Int32Array(new SharedArrayBuffer(4)); let text = '', error, card;
  try {
    const [bytes, wanted] = await Promise.all([get(`../programs/${program}.exe`).then((r) => r.arrayBuffer()), get(`../programs/${program}-windows.txt`).then((r) => r.text())]);
    if (beside) { const I = new Int32Array(beside.brush), r = Atomics.waitAsync(I, HEAD.STATE, 0); if (r.async) await r.value; card = new Brush(beside.brush); } else card = await Card.open(null, { log: (s) => { complaints.push(s.slice(0, 1500)); postMessage({ complaint: s.slice(0, 1500) }); }, phone, light: phone }); const checks = []; if (wide !== undefined) card.wideFrom = wide; // sizes from which only the used part of a buffer is sent: 1 tests that with every buffer
   
    if (!beside) { // something that the open batch uses is released, and the batch is sent a good while later: it still has to arrive
      const { format } = await import('../formats.mjs'), pic = (id) => { const t = { id, type: 3, width: 16, height: 16, depth: 1, mips: 1, layers: 1, code: 28, samples: 1, usage: 0, bind: 8, misc: 0, dimension: '2d', format: format(28) }; card.texture(t); return t; }, from = pic(-1), to = pic(-2), out = card.device.createBuffer({ size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      card.fill(from, 0, { x: 0, y: 0, z: 0, width: 16, height: 16, depth: 1 }, new Uint8Array(1024).fill(200), 0, 64, 1024); card.flush(); card.copy(to, 0, [0, 0, 0], from, 0, null); card.drop(from); await new Promise((r) => setTimeout(r, 200)); card.e.copyTextureToBuffer({ texture: to.gpu }, { buffer: out, bytesPerRow: 256 }, [16, 1]); card.flush();
      await out.mapAsync(GPUMapMode.READ); const got = new Uint8Array(out.getMappedRange())[0]; out.destroy(); card.drop(to); if (got !== 200) throw new Error(`a batch with something in it that was released: ${got} instead of 200`);
    }
    if (!beside && phone) { // one batch that writes more than the card keeps room for: all of it has to arrive, and the room is given back afterwards
      const each = 1 << 21, n = 8, out = card.device.createBuffer({ size: n * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }); for (let k = 0; k < n; k++) { const s = card.slice(each); s.bytes[s.at] = k + 1; card.e.copyBufferToBuffer(s.gpu, s.at, out, k * 4, 4); }
      const most = card.chunks.length; card.flush(); await out.mapAsync(GPUMapMode.READ); const got = [...new Uint8Array(out.getMappedRange())].filter((x, k) => k % 4 === 0); out.destroy(); if (got.some((x, k) => x !== k + 1) || card.chunks.length >= most) throw new Error(`a large batch: ${got}, and ${card.chunks.length} of ${most} rings are kept`);
    }
    card.check = (m, code, o) => checks.push(m.getCompilationInfo().then((i) => { const bad = i.messages.filter((x) => x.type === 'error'); if (bad.length) complaints.push(`${o.stage}: ${bad.slice(0, 3).map((x) => `${x.message} | ${code.split('\n')[x.lineNum - 1]?.slice(0, 300)}`).join('\n')}`); }));
    if (watch) for (const k of ['begin_', 'buffer', 'texture', 'shader', 'write', 'written', 'fill', 'read', 'clear', 'clearDepth', 'smaller', 'copyAll', 'copy', 'draw', 'compute', 'begin', 'end', 'answer', 'flush']) { // for finding faults: which calls came last
      const f = card[k]; let n = 0; card[k] = function (...a) { if (n++ < watch) postMessage({ call: k }); const r = f.apply(this, a); if (r instanceof Promise) { postMessage({ call: k + ' waits' }); r.then(() => postMessage({ call: k + ' has it' }), (e) => postMessage({ call: k + ' failed: ' + e.message })); } return r; };
    }
    const ring = beside && new Int32Array(beside.shared), w = new Windows(new Machine({ megabytes: 64 }), { disk: new Disk(), gpu: card, print: (s) => { text += s; postMessage({ said: s }); }, ...(beside ? { heard: () => Atomics.load(ring, BELL), wait: (ms, bell) => doze(ring, BELL, bell ?? Atomics.load(ring, BELL), ms) } : { wait: (ms) => { Atomics.wait(idle, 0, 0, ms); } }) }), t = performance.now();
    let code; try { code = await w.run(new Uint8Array(bytes), { name: program + '.exe', args }); } catch (e) { error = String(e.stack).slice(0, 1500); } await Promise.all(checks);
    const a = wanted.replace(/\r/g, '').split('\n'), b = text.replace(/\r/g, '').split('\n'), parts = {}; let part = 'start', worst = 0, colors = false;
    a.forEach((line, k) => {
      if (/^(picture|numbers|seen)/.test(line)) { part = line; colors = line.startsWith('picture'); } const p = (parts[part] ??= { lines: 0, wrong: 0, worst: 0, first: null }), other = b[k] ?? ''; p.lines++; if (line === other) return; let bad = true;
      if (colors && line.length === other.length && /^[ 0-9a-f]+$/.test(other)) { const n = (s) => s.replace(/ /g, '').match(/../g).map((x) => parseInt(x, 16)), x = n(line), y = n(other), d = Math.max(...x.map((q, i) => Math.abs(q - y[i]))); p.worst = Math.max(p.worst, d); bad = d > near; }
      if (bad) { p.wrong++; p.first ??= { windows: line.slice(0, 120), here: other.slice(0, 120) }; }
    });
    postMessage({ done: true, code, error, ms: Math.round(performance.now() - t), wrong: Object.values(parts).reduce((n, p) => n + p.wrong, 0), parts, complaints, stats: card.stats });
  } catch (e) { postMessage({ done: true, error: String(e.stack), complaints }); }
};
