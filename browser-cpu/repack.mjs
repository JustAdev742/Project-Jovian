// Pictures for graphics chips of phones. A Windows game brings its pictures packed the way PC cards read them (BC), 4 x 4 dots
// at a time. Two out of three phones cannot read that: every Mali chip, and the older Adreno ones. Unpacked, the same
// pictures take four to eight times the memory. So the phone's own graphics chip packs them anew, in the way all phones read
// (ETC2 and EAC), at the same size. The processor, which has the game to run, only hands the bytes over.
//
// Each kind has a small program for the card: read a block, get its 16 dots, look for the best block of the new kind.
// What it looks through: for colours, both ways to split a block in two and all 8 steps of brightness for each half, a
// smooth ramp over the whole block, and where that is still far off, two separate colours; for single values, all 16 tables.

const LINE = 256, IN = 2 << 20, up = (n, to) => Math.ceil(n / to) * to;

// kind of picture -> what it becomes. words: of a new block; dots: it is unpacked, with so many bytes for each dot.
const PACKED = {
  'bc1-rgba-unorm': ['etc2-rgb8unorm', 'bc1', 'color', 2], 'bc2-rgba-unorm': ['etc2-rgba8unorm', 'bc2', 'both', 4], 'bc3-rgba-unorm': ['etc2-rgba8unorm', 'bc3', 'both', 4], 'bc7-rgba-unorm': ['etc2-rgba8unorm', 'bc7', 'both', 4],
  'bc4-r-unorm': ['eac-r11unorm', 'bc4', 'one', 2], 'bc4-r-snorm': ['eac-r11snorm', 'bc4s', 'ones', 2], 'bc5-rg-unorm': ['eac-rg11unorm', 'bc5', 'two', 4], 'bc5-rg-snorm': ['eac-rg11snorm', 'bc5s', 'twos', 4],
}, PLAIN = {
  'bc1-rgba-unorm': ['rgba8unorm', 'bc1', 4], 'bc2-rgba-unorm': ['rgba8unorm', 'bc2', 4], 'bc3-rgba-unorm': ['rgba8unorm', 'bc3', 4], 'bc7-rgba-unorm': ['rgba8unorm', 'bc7', 4],
  'bc4-r-unorm': ['r8unorm', 'bc4', 1], 'bc4-r-snorm': ['r8snorm', 'bc4s', 1], 'bc5-rg-unorm': ['rg8unorm', 'bc5', 2], 'bc5-rg-snorm': ['rg8snorm', 'bc5s', 2],
  'bc6h-rgb-ufloat': ['rgb9e5ufloat', 'bc6u', 4], 'bc6h-rgb-float': ['rgb9e5ufloat', 'bc6s', 4],
};
// What a picture of this kind becomes on a card with these features: null when the card reads it as it is.
export function instead(name, features) {
  if (!name.startsWith('bc') || features.has('texture-compression-bc')) return null; const plain = name.replace('-srgb', ''), srgb = plain === name ? '' : '-srgb';
  const p = features.has('texture-compression-etc2') ? PACKED[plain] : null; if (p) return { name: p[0] + srgb, from: p[1], to: p[2], words: p[3], block: 4, bytes: p[3] * 4 };
  const q = PLAIN[plain]; return q ? { name: q[0] + srgb, from: q[1], to: `dots${q[2]}`, words: q[2] * 4, block: 1, bytes: q[2] } : null;
}

// ---- reading blocks. Each fills `dots`, row by row, with 0 to 255 (or -127 to 127), and is given where its words begin.
const READ = {
  color: /* wgsl */`
fn five(c: u32) -> vec3<f32> { let r = (c >> 11u) & 31u; let g = (c >> 5u) & 63u; let b = c & 31u; return vec3<f32>(vec3<u32>((r << 3u) | (r >> 2u), (g << 2u) | (g >> 4u), (b << 3u) | (b >> 2u))); }
fn colors(at: u32, always: bool) {
  let ends = src[at]; let picks = src[at + 1u]; let c0 = ends & 0xffffu; let c1 = ends >> 16u; let a = five(c0); let b = five(c1);
  var p = array<vec4<f32>, 4>(vec4<f32>(a, 255.0), vec4<f32>(b, 255.0), vec4<f32>((2.0 * a + b) / 3.0, 255.0), vec4<f32>((a + 2.0 * b) / 3.0, 255.0));
  if (!always && c0 <= c1) { p[2] = vec4<f32>((a + b) * 0.5, 255.0); p[3] = vec4<f32>(0.0); }
  for (var k = 0u; k < 16u; k++) { dots[k] = p[(picks >> (k * 2u)) & 3u]; }
}`,
  value: /* wgsl */`
fn values(at: u32, part: u32, signed_: bool) {
  let low = src[at]; let high = src[at + 1u]; var a = f32(low & 255u); var b = f32((low >> 8u) & 255u);
  if (signed_) { a = f32(max(-127, bitcast<i32>(low << 24u) >> 24u)); b = f32(max(-127, bitcast<i32>(low << 16u) >> 24u)); }
  var p: array<f32, 8>; p[0] = a; p[1] = b;
  if (a > b) { for (var k = 1u; k < 7u; k++) { p[k + 1u] = (f32(7u - k) * a + f32(k) * b) / 7.0; } }
  else { for (var k = 1u; k < 5u; k++) { p[k + 1u] = (f32(5u - k) * a + f32(k) * b) / 5.0; } p[6] = select(0.0, -127.0, signed_); p[7] = select(255.0, 127.0, signed_); }
  for (var k = 0u; k < 16u; k++) { // 48 bits of picks, from bit 16 on
    let bit = 16u + k * 3u; var x = 0u; if (bit < 32u) { x = low >> bit; if (bit > 29u) { x |= high << (32u - bit); } } else { x = high >> (bit - 32u); }
    dots[k][part] = p[x & 7u];
  }
}`,
};
const BLOCKS = {
  bc1: { words: 2, needs: ['color'], code: 'colors(at, false);' },
  bc2: { words: 4, needs: ['color'], code: 'colors(at + 2u, true); for (var k = 0u; k < 16u; k++) { dots[k].w = f32((src[at + (k >> 3u)] >> ((k & 7u) * 4u)) & 15u) * 17.0; }' },
  bc3: { words: 4, needs: ['color', 'value'], code: 'colors(at + 2u, true); values(at, 3u, false);' },
  bc4: { words: 2, needs: ['value'], code: 'values(at, 0u, false);' }, bc4s: { words: 2, needs: ['value'], code: 'values(at, 0u, true);' },
  bc5: { words: 4, needs: ['value'], code: 'values(at, 0u, false); values(at + 2u, 1u, false);' }, bc5s: { words: 4, needs: ['value'], code: 'values(at, 0u, true); values(at + 2u, 1u, true);' },
};

// ---- writing blocks. ETC2 counts its dots column by column, and its bytes from the highest.
const WRITE = {
  color: /* wgsl */`
const STEPS = array<vec2<f32>, 8>(vec2<f32>(2.0, 8.0), vec2<f32>(5.0, 17.0), vec2<f32>(9.0, 29.0), vec2<f32>(13.0, 42.0), vec2<f32>(18.0, 60.0), vec2<f32>(24.0, 80.0), vec2<f32>(33.0, 106.0), vec2<f32>(47.0, 183.0));
fn turned(x: u32) -> u32 { return ((x & 0xffu) << 24u) | ((x & 0xff00u) << 8u) | ((x >> 8u) & 0xff00u) | (x >> 24u); }
fn half_(k: u32, flip: u32) -> u32 { return select((k & 3u) >> 1u, k >> 3u, flip == 1u); } // which half the dot is in: k counts row by row
struct Half { step: u32, wrong: f32, high: u32, low: u32 };
fn fit(base: vec3<f32>, which: u32, flip: u32) -> Half { // the step of brightness that comes closest, and each dot's pick
  var rest = 0.0; var away: array<f32, 8>; var place: array<u32, 8>; var n = 0u;
  for (var k = 0u; k < 16u; k++) { if (half_(k, flip) != which) { continue; } let e = dots[k].rgb - base; let d = (e.r + e.g + e.b) / 3.0; rest += dot(e, e) - 3.0 * d * d; away[n] = d; place[n] = (k & 3u) * 4u + (k >> 2u); n++; }
  var best = Half(0u, 1e20, 0u, 0u);
  for (var t = 0u; t < 8u; t++) { let s = STEPS[t]; var sum = 0.0; for (var k = 0u; k < 8u; k++) { let a = abs(away[k]); let q = min(abs(a - s.x), abs(a - s.y)); sum += q * q; } if (sum < best.wrong) { best.step = t; best.wrong = sum; } }
  let s = STEPS[best.step]; for (var k = 0u; k < 8u; k++) { let a = abs(away[k]); if (abs(a - s.y) < abs(a - s.x)) { best.low |= 1u << place[k]; } if (away[k] < 0.0) { best.high |= 1u << place[k]; } }
  best.wrong = best.wrong * 3.0 + rest; return best;
}
fn wide5(q: vec3<f32>) -> vec3<f32> { let v = vec3<u32>(q); return vec3<f32>((v << vec3<u32>(3u)) | (v >> vec3<u32>(2u))); }
fn color() -> vec2<u32> {
  var best = 1e20; var out = vec2<u32>(0u); var all = vec3<f32>(0.0);
  for (var flip = 0u; flip < 2u; flip++) {
    var mean = array<vec3<f32>, 2>(vec3<f32>(0.0), vec3<f32>(0.0)); for (var k = 0u; k < 16u; k++) { mean[half_(k, flip)] += dots[k].rgb * 0.125; }
    if (flip == 0u) { all = (mean[0] + mean[1]) * 0.5; }
    let a = round(mean[0] * 31.0 / 255.0); let b = round(mean[1] * 31.0 / 255.0); let d = b - a; var h0: Half; var h1: Half; var head: u32;
    if (all_(d >= vec3<f32>(-4.0)) && all_(d <= vec3<f32>(3.0))) { // the second colour as a small step from the first
      h0 = fit(wide5(a), 0u, flip); h1 = fit(wide5(b), 1u, flip); let p = vec3<u32>(a); let q = bitcast<vec3<u32>>(vec3<i32>(d)) & vec3<u32>(7u);
      head = (p.r << 27u) | (q.r << 24u) | (p.g << 19u) | (q.g << 16u) | (p.b << 11u) | (q.b << 8u) | 2u;
    } else { let p = vec3<u32>(round(mean[0] / 17.0)); let q = vec3<u32>(round(mean[1] / 17.0)); h0 = fit(vec3<f32>(p) * 17.0, 0u, flip); h1 = fit(vec3<f32>(q) * 17.0, 1u, flip); head = (p.r << 28u) | (q.r << 24u) | (p.g << 20u) | (q.g << 16u) | (p.b << 12u) | (q.b << 8u); }
    let wrong = h0.wrong + h1.wrong; if (wrong < best) { best = wrong; out = vec2<u32>(head | (h0.step << 5u) | (h1.step << 2u) | flip, ((h0.high | h1.high) << 16u) | h0.low | h1.low); }
  }
  // A smooth ramp: three corners, and everything between them.
  var sx = vec3<f32>(0.0); var sy = vec3<f32>(0.0); for (var k = 0u; k < 16u; k++) { sx += dots[k].rgb * (f32(k & 3u) - 1.5) / 20.0; sy += dots[k].rgb * (f32(k >> 2u) - 1.5) / 20.0; }
  let most = vec3<f32>(63.0, 127.0, 63.0); let o = all - 1.5 * (sx + sy); let O = vec3<u32>(round(clamp(o, vec3<f32>(0.0), vec3<f32>(255.0)) * most / 255.0)); let H = vec3<u32>(round(clamp(o + 4.0 * sx, vec3<f32>(0.0), vec3<f32>(255.0)) * most / 255.0)); let V = vec3<u32>(round(clamp(o + 4.0 * sy, vec3<f32>(0.0), vec3<f32>(255.0)) * most / 255.0));
  let o8 = ramp(O); let h8 = ramp(H); let v8 = ramp(V); var wrong = 0.0;
  for (var k = 0u; k < 16u; k++) { let e = clamp(o8 + (f32(k & 3u) * (h8 - o8) + f32(k >> 2u) * (v8 - o8)) * 0.25, vec3<f32>(0.0), vec3<f32>(255.0)) - dots[k].rgb; wrong += dot(e, e); }
  if (wrong < best) {
    let far = ((O.b >> 3u) & 3u) + ((O.b >> 1u) & 3u) >= 4u; // the bits that say "a ramp": blue has to run over, red and green must not
    out.x = (((O.r >> 5u) ^ 1u) << 31u) | (O.r << 25u) | ((O.g >> 6u) << 24u) | ((((O.g >> 5u) & 1u) ^ 1u) << 23u) | ((O.g & 63u) << 17u) | ((O.b >> 5u) << 16u) | select(1u << 10u, 7u << 13u, far) | (((O.b >> 3u) & 3u) << 11u) | ((O.b & 7u) << 7u) | ((H.r >> 1u) << 2u) | 2u | (H.r & 1u);
    out.y = (H.g << 25u) | (H.b << 19u) | (V.r << 13u) | (V.g << 6u) | V.b; best = wrong;
  }
  if (best > 1500.0) { let v = pair(all, best); if (v.z == 1u) { out = v.xy; } } // two colours that have little to do with each other
  return vec2<u32>(turned(out.x), turned(out.y));
}
const APART = array<f32, 8>(3.0, 6.0, 11.0, 16.0, 23.0, 32.0, 41.0, 64.0);
// Two colours, each for any of the dots, and shades of one of them (three to one) or of both (two and two).
struct Paint { wrong: f32, picks: u32 };
fn paint(p: array<vec3<f32>, 4>, most: f32) -> Paint {
  var c = p; var r = Paint(0.0, 0u);
  for (var k = 0u; k < 16u; k++) { var near = 1e20; var pick = 0u; for (var j = 0u; j < 4u; j++) { let e = clamp(c[j], vec3<f32>(0.0), vec3<f32>(255.0)) - dots[k].rgb; let d = dot(e, e); if (d < near) { near = d; pick = j; } }
    r.wrong += near; if (r.wrong >= most) { break; } let at = (k & 3u) * 4u + (k >> 2u); r.picks |= ((pick & 1u) << at) | ((pick >> 1u) << (16u + at)); }
  return r;
}
fn over_(low: u32, more: u32) -> bool { return low + more >= 4u; }
fn pair(middle: vec3<f32>, most: f32) -> vec3<u32> {
  var a = middle; var far = -1.0; for (var k = 0u; k < 16u; k++) { let e = dots[k].rgb - middle; let d = dot(e, e); if (d > far) { far = d; a = dots[k].rgb; } }
  var b = a; far = -1.0; for (var k = 0u; k < 16u; k++) { let e = dots[k].rgb - a; let d = dot(e, e); if (d > far) { far = d; b = dots[k].rgb; } }
  for (var n = 0u; n < 3u; n++) { var sa = vec4<f32>(0.0); var sb = vec4<f32>(0.0); for (var k = 0u; k < 16u; k++) { let c = dots[k].rgb; let x = c - a; let y = c - b; if (dot(x, x) < dot(y, y)) { sa += vec4<f32>(c, 1.0); } else { sb += vec4<f32>(c, 1.0); } } if (sa.w > 0.0) { a = sa.xyz / sa.w; } if (sb.w > 0.0) { b = sb.xyz / sb.w; } }
  let qa = vec3<u32>(round(a / 17.0)); let qb = vec3<u32>(round(b / 17.0)); let wa = vec3<f32>(qa) * 17.0; let wb = vec3<f32>(qb) * 17.0;
  var best = most; var out = vec3<u32>(0u); var kind = 3u; var step = 0u;
  for (var t = 0u; t < 8u; t++) { let d = vec3<f32>(APART[t]);
    let one = paint(array<vec3<f32>, 4>(wa, wb + d, wb, wb - d), best); if (one.wrong < best) { best = one.wrong; kind = 0u; step = t; out.y = one.picks; }
    let two = paint(array<vec3<f32>, 4>(wb, wa + d, wa, wa - d), best); if (two.wrong < best) { best = two.wrong; kind = 1u; step = t; out.y = two.picks; }
    let both = paint(array<vec3<f32>, 4>(wa + d, wa - d, wb + d, wb - d), best); if (both.wrong < best) { best = both.wrong; kind = 2u; step = t; out.y = both.picks; }
  }
  if (kind == 3u) { return out; } out.z = 1u;
  if (kind < 2u) { // the bits that say so: red has to run over
    let p = select(qa, qb, kind == 1u); let q = select(qb, qa, kind == 1u); let hi = p.r >> 2u; let lo = p.r & 3u;
    out.x = select(1u << 26u, 7u << 29u, over_(hi, lo)) | (hi << 27u) | (lo << 24u) | (p.g << 20u) | (p.b << 16u) | (q.r << 12u) | (q.g << 8u) | (q.b << 4u) | ((step >> 1u) << 2u) | 2u | (step & 1u); return out;
  }
  // Both: green has to run over and red must not. The last bit of the step is told by which colour comes first.
  var p = qa; var q = qb; let first = (p.r << 8u) | (p.g << 4u) | p.b; let second = (q.r << 8u) | (q.g << 4u) | q.b;
  if ((first >= second) != ((step & 1u) == 1u)) { if (first == second) { out.z = 0u; return out; } p = qb; q = qa; out.y ^= 0xffff0000u; }
  let g = p.g >> 1u; let low = ((p.g & 1u) << 1u) | (p.b >> 3u); let more = (p.b >> 1u) & 3u; let down = i32(p.r) + select(i32(g), i32(g) - 8, g > 3u) < 0;
  out.x = select(0u, 1u << 31u, down) | (p.r << 27u) | (g << 24u) | select(1u << 18u, 7u << 21u, over_(low, more)) | (low << 19u) | ((p.b & 7u) << 15u) | (q.r << 11u) | (q.g << 7u) | (q.b << 3u) | ((step >> 2u) << 2u) | 2u | ((step >> 1u) & 1u);
  return out;
}
fn ramp(q: vec3<u32>) -> vec3<f32> { return vec3<f32>(vec3<u32>((q.r << 2u) | (q.r >> 4u), (q.g << 1u) | (q.g >> 6u), (q.b << 2u) | (q.b >> 4u))); }
fn all_(v: vec3<bool>) -> bool { return v.x && v.y && v.z; }`,
  // One value for each dot: a base, a factor, and one of 16 tables of 8 steps. eleven: the kind with 11 bits, whose steps are finer.
  value: /* wgsl */`
const TABLES = array<vec4<f32>, 32>(${[[-3, -6, -9, -15, 2, 5, 8, 14], [-3, -7, -10, -13, 2, 6, 9, 12], [-2, -5, -8, -13, 1, 4, 7, 12], [-2, -4, -6, -13, 1, 3, 5, 12], [-3, -6, -8, -12, 2, 5, 7, 11], [-3, -7, -9, -11, 2, 6, 8, 10], [-4, -7, -8, -11, 3, 6, 7, 10], [-3, -5, -8, -11, 2, 4, 7, 10], [-2, -6, -8, -10, 1, 5, 7, 9], [-2, -5, -8, -10, 1, 4, 7, 9], [-2, -4, -8, -10, 1, 3, 7, 9], [-2, -5, -7, -10, 1, 4, 6, 9], [-3, -4, -7, -10, 2, 3, 6, 9], [-1, -2, -3, -10, 0, 1, 2, 9], [-4, -6, -8, -9, 3, 5, 7, 8], [-3, -5, -7, -9, 2, 4, 6, 8]].map((t) => `vec4<f32>(${t.slice(0, 4).map((x) => x.toFixed(1)).join(', ')}), vec4<f32>(${t.slice(4).map((x) => x.toFixed(1)).join(', ')})`).join(', ')});
fn over(x: u32) -> u32 { return ((x & 0xffu) << 24u) | ((x & 0xff00u) << 8u) | ((x >> 8u) & 0xff00u) | (x >> 24u); }
fn value(part: u32, eleven: bool, signed_: bool) -> vec2<u32> {
  let bottom = select(0.0, -127.0, signed_); let top = select(255.0, 127.0, signed_); let shift = select(0.0, 0.5, eleven && !signed_); // the kind with 11 bits puts an unsigned base half a step higher
  var low = 1e9; var high = -1e9; for (var k = 0u; k < 16u; k++) { low = min(low, dots[k][part]); high = max(high, dots[k][part]); }
  var best = 1e20; var set_ = vec3<f32>(0.0, 1.0, 13.0); // base, factor, table
  if (high - low < 0.5) { set_.x = round(low - shift); }
  else {
    for (var t = 0u; t < 16u; t++) { let a = TABLES[t * 2u]; let b = TABLES[t * 2u + 1u]; let least = clamp(floor((high - low) / (b.w - a.w)), 1.0, 15.0);
      for (var more = 0u; more < 2u; more++) { let f = min(least + f32(more), 15.0); let base = clamp(round((low + high - (a.w + b.w) * f) * 0.5 - shift), bottom, top); var sum = 0.0;
        for (var k = 0u; k < 16u; k++) { let x = dots[k][part]; let p = abs(clamp(base + shift + a * f, vec4<f32>(bottom), vec4<f32>(top)) - x); let q = abs(clamp(base + shift + b * f, vec4<f32>(bottom), vec4<f32>(top)) - x); let m = min(p, q); let d = min(min(m.x, m.y), min(m.z, m.w)); sum += d * d; if (sum >= best) { break; } }
        if (sum < best) { best = sum; set_ = vec3<f32>(base, f, f32(t)); } } }
  }
  let t = u32(set_.z); var out = vec2<u32>(((bitcast<u32>(i32(set_.x)) & 255u) << 24u) | (u32(set_.y) << 20u) | (t << 16u), 0u);
  for (var k = 0u; k < 16u; k++) { // 48 bits of picks, the first dot highest
    let x = dots[(k & 3u) * 4u + (k >> 2u)][part]; var pick = 4u; var near = 1e9;
    for (var j = 0u; j < 8u; j++) { let d = abs(clamp(set_.x + shift + TABLES[t * 2u + (j >> 2u)][j & 3u] * set_.y, bottom, top) - x); if (d < near) { near = d; pick = j; } }
    let bit = 45u - k * 3u; if (bit >= 32u) { out.x |= pick << (bit - 32u); } else { out.y |= pick << bit; if (bit > 29u) { out.x |= pick >> (32u - bit); } }
  }
  return vec2<u32>(over(out.x), over(out.y));
}`,
};
const pair = (at, call) => `{ let v = ${call}; dst[to + ${at}u] = v.x; dst[to + ${at + 1}u] = v.y; }`;
const ENDS = {
  color: { needs: ['color'], code: pair(0, 'color()') }, both: { needs: ['color', 'value'], code: pair(0, 'value(3u, false, false)') + pair(2, 'color()') },
  one: { needs: ['value'], code: pair(0, 'value(0u, true, false)') }, ones: { needs: ['value'], code: pair(0, 'value(0u, true, true)') },
  two: { needs: ['value'], code: pair(0, 'value(0u, true, false)') + pair(2, 'value(1u, true, false)') }, twos: { needs: ['value'], code: pair(0, 'value(0u, true, true)') + pair(2, 'value(1u, true, true)') },
  // Unpacked: a row of the picture is a row of bytes. job.words: how many words four dots beside each other take.
  dots4: { flat: true, code: 'for (var y = 0u; y < 4u; y++) { for (var x = 0u; x < 4u; x++) { dst[to + y * job.wide + x] = byte_(dots[y * 4u + x].x) | (byte_(dots[y * 4u + x].y) << 8u) | (byte_(dots[y * 4u + x].z) << 16u) | (byte_(dots[y * 4u + x].w) << 24u); } }' },
  dots2: { flat: true, code: 'for (var y = 0u; y < 4u; y++) { for (var x = 0u; x < 2u; x++) { let a = dots[y * 4u + x * 2u]; let b = dots[y * 4u + x * 2u + 1u]; dst[to + y * job.wide + x] = byte_(a.x) | (byte_(a.y) << 8u) | (byte_(b.x) << 16u) | (byte_(b.y) << 24u); } }' },
  dots1: { flat: true, code: 'for (var y = 0u; y < 4u; y++) { let k = y * 4u; dst[to + y * job.wide] = byte_(dots[k].x) | (byte_(dots[k + 1u].x) << 8u) | (byte_(dots[k + 2u].x) << 16u) | (byte_(dots[k + 3u].x) << 24u); }' },
};

export function program(from, to) { // the card's program for one kind: its text
  const b = BLOCKS[from], e = ENDS[to]; if (!b || !e) return null;
  return `struct Job { at: u32, line: u32, to: u32, wide: u32, across: u32, rows: u32, words: u32, none: u32 };
@group(0) @binding(0) var<uniform> job: Job; @group(0) @binding(1) var<storage, read> src: array<u32>; @group(0) @binding(2) var<storage, read_write> dst: array<u32>;
var<private> dots: array<vec4<f32>, 16>;
fn byte_(x: f32) -> u32 { return bitcast<u32>(i32(round(x))) & 255u; }
${b.needs.map((n) => READ[n]).join('')}${(e.needs ?? []).map((n) => WRITE[n]).join('')}
@compute @workgroup_size(8, 4) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= job.across || id.y >= job.rows) { return; }
  let at = job.at + id.y * job.line + id.x * ${b.words}u; let to = job.to + id.y * job.wide${e.flat ? ' * 4u' : ''} + id.x * job.words;
  ${b.code} ${e.code}
}`;
}
export const has = (from) => from in BLOCKS;

// Does it for a card. What has to be packed is collected, and goes to the card in one piece: before the drawing that uses it.
export class Repack {
  constructor(device) {
    Object.assign(this, { device, q: device.queue, kinds: new Map(), jobs: [], used: 0, room: 0, blocks: 0 });
    this.in = device.createBuffer({ size: IN, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); this.about = device.createBuffer({ size: LINE * 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); this.words = new Uint32Array(LINE * 64);
    this.layout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 4, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 32 } }, { binding: 1, visibility: 4, buffer: { type: 'read-only-storage' } }, { binding: 2, visibility: 4, buffer: { type: 'storage' } }] });
  }
  kind(from, to) {
    const id = from + to; if (!this.kinds.has(id)) this.kinds.set(id, this.device.createComputePipeline({ layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.layout] }), compute: { module: this.device.createShaderModule({ code: program(from, to) }) } })); return this.kinds.get(id);
  }
  // bytes from `at`: rows of old blocks, `line` bytes from one to the next. target: { texture, mipLevel, origin } in dots.
  add(how, target, bytes, at, line, across, rows, width = across * 4, height = rows * 4) { // width, height: in dots. A small level has less than its blocks
    const old = BLOCKS[how.from].words * 4, row = across * old, wide = up(across * (how.block === 4 ? how.bytes : how.bytes * 4), LINE), lines = how.block === 4 ? 1 : 4; let y = 0;
    while (y < rows) {
      let fits = Math.floor((IN - this.used) / row); if (fits < 1 || this.jobs.length === 256) { if (!this.used) throw new Error('a picture too wide to pack anew'); this.run(); fits = Math.floor(IN / row); }
      const n = Math.min(rows - y, fits), size = n * row;
      if (line === row) this.q.writeBuffer(this.in, this.used, bytes, at + y * line, size); else for (let k = 0; k < n; k++) this.q.writeBuffer(this.in, this.used + k * row, bytes, at + (y + k) * line, row);
      this.jobs.push({ how, target: { ...target, origin: [target.origin[0], target.origin[1] + y * 4, target.origin[2]] }, from: this.used, row, to: this.room, wide, across, rows: n, lines, size: how.block === 4 ? [across * 4, n * 4, 1] : [Math.min(width, across * 4), Math.min(height - y * 4, n * 4), 1] }); this.used += size; this.room += wide * n * lines; this.blocks += across * n; y += n;
    }
  }
  run() {
    const { jobs } = this; if (!jobs.length) return; if (!this.out || this.out.size < this.room) { this.out?.destroy(); this.out = this.device.createBuffer({ size: up(Math.max(this.room, IN), 1 << 20), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC }); this.group = null; }
    this.group ??= this.device.createBindGroup({ layout: this.layout, entries: [{ binding: 0, resource: { buffer: this.about, size: 32 } }, { binding: 1, resource: { buffer: this.in } }, { binding: 2, resource: { buffer: this.out } }] });
    jobs.forEach((j, k) => this.words.set([j.from / 4, j.row / 4, j.to / 4, j.wide / 4, j.across, j.rows, j.how.words / (j.how.block === 4 ? 1 : 4), 0], k * 64)); this.q.writeBuffer(this.about, 0, this.words, 0, jobs.length * 64);
    const e = this.device.createCommandEncoder(), p = e.beginComputePass(); let now = null;
    jobs.forEach((j, k) => { const l = this.kind(j.how.from, j.how.to); if (l !== now) p.setPipeline(now = l); p.setBindGroup(0, this.group, [k * LINE]); p.dispatchWorkgroups(Math.ceil(j.across / 8), Math.ceil(j.rows / 4)); }); p.end();
    for (const j of jobs) e.copyBufferToTexture({ buffer: this.out, offset: j.to, bytesPerRow: j.wide, rowsPerImage: j.rows * j.lines }, j.target, j.size);
    this.q.submit([e.finish()]); this.jobs = []; this.used = this.room = 0;
  }
}
