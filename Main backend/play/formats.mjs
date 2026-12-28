// Picture and vertex formats: Direct3D's numbers, and what the browser's graphics (WebGPU) calls the same thing.
// kind: float, uint, sint or depth. bytes: of one dot, or of one 4x4 block (block = 4). swizzle: where a shader finds the parts.
const T = {}, add = (code, name, bytes, kind = 'float', more = {}) => { T[code] = { code, name, bytes, kind, block: 1, ...more }; };
// Formats without a type ("typeless") get the one their views use most.
add(1, 'rgba32float', 16); add(2, 'rgba32float', 16); add(3, 'rgba32uint', 16, 'uint'); add(4, 'rgba32sint', 16, 'sint');
add(5, null, 12); add(6, null, 12); add(7, null, 12, 'uint'); add(8, null, 12, 'sint');
add(9, 'rgba16float', 8); add(10, 'rgba16float', 8); add(11, 'rgba16unorm', 8); add(12, 'rgba16uint', 8, 'uint'); add(13, 'rgba16snorm', 8); add(14, 'rgba16sint', 8, 'sint');
add(15, 'rg32float', 8); add(16, 'rg32float', 8); add(17, 'rg32uint', 8, 'uint'); add(18, 'rg32sint', 8, 'sint');
add(19, 'depth32float-stencil8', 8, 'depth'); add(20, 'depth32float-stencil8', 8, 'depth'); add(21, 'depth32float-stencil8', 8, 'depth', { aspect: 'depth-only' }); add(22, 'depth32float-stencil8', 8, 'uint', { aspect: 'stencil-only', swizzle: '0r00' });
add(23, 'rgb10a2unorm', 4); add(24, 'rgb10a2unorm', 4); add(25, 'rgb10a2uint', 4, 'uint'); add(26, 'rg11b10ufloat', 4);
add(27, 'rgba8unorm', 4); add(28, 'rgba8unorm', 4); add(29, 'rgba8unorm-srgb', 4); add(30, 'rgba8uint', 4, 'uint'); add(31, 'rgba8snorm', 4); add(32, 'rgba8sint', 4, 'sint');
add(33, 'rg16float', 4); add(34, 'rg16float', 4); add(35, 'rg16unorm', 4); add(36, 'rg16uint', 4, 'uint'); add(37, 'rg16snorm', 4); add(38, 'rg16sint', 4, 'sint');
add(39, 'r32float', 4); add(40, 'depth32float', 4, 'depth'); add(41, 'r32float', 4); add(42, 'r32uint', 4, 'uint'); add(43, 'r32sint', 4, 'sint');
add(44, 'depth24plus-stencil8', 4, 'depth'); add(45, 'depth24plus-stencil8', 4, 'depth'); add(46, 'depth24plus-stencil8', 4, 'depth', { aspect: 'depth-only' }); add(47, 'depth24plus-stencil8', 4, 'uint', { aspect: 'stencil-only', swizzle: '0r00' });
add(48, 'rg8unorm', 2); add(49, 'rg8unorm', 2); add(50, 'rg8uint', 2, 'uint'); add(51, 'rg8snorm', 2); add(52, 'rg8sint', 2, 'sint');
add(53, 'r16unorm', 2); add(54, 'r16float', 2); add(55, 'depth16unorm', 2, 'depth'); add(56, 'r16unorm', 2); add(57, 'r16uint', 2, 'uint'); add(58, 'r16snorm', 2); add(59, 'r16sint', 2, 'sint');
add(60, 'r8unorm', 1); add(61, 'r8unorm', 1); add(62, 'r8uint', 1, 'uint'); add(63, 'r8snorm', 1); add(64, 'r8sint', 1, 'sint'); add(65, 'r8unorm', 1, 'float', { swizzle: '000r' });
add(67, 'rgb9e5ufloat', 4);
for (const [from, name, bytes] of [[70, 'bc1-rgba-unorm', 8], [73, 'bc2-rgba-unorm', 16], [76, 'bc3-rgba-unorm', 16], [97, 'bc7-rgba-unorm', 16]]) { add(from, name, bytes, 'float', { block: 4 }); add(from + 1, name, bytes, 'float', { block: 4 }); add(from + 2, name + '-srgb', bytes, 'float', { block: 4 }); }
add(79, 'bc4-r-unorm', 8, 'float', { block: 4 }); add(80, 'bc4-r-unorm', 8, 'float', { block: 4 }); add(81, 'bc4-r-snorm', 8, 'float', { block: 4 });
add(82, 'bc5-rg-unorm', 16, 'float', { block: 4 }); add(83, 'bc5-rg-unorm', 16, 'float', { block: 4 }); add(84, 'bc5-rg-snorm', 16, 'float', { block: 4 });
add(87, 'bgra8unorm', 4); add(88, 'bgra8unorm', 4, 'float', { swizzle: 'rgb1' }); add(90, 'bgra8unorm', 4); add(91, 'bgra8unorm-srgb', 4); add(92, 'bgra8unorm', 4, 'float', { swizzle: 'rgb1' }); add(93, 'bgra8unorm-srgb', 4, 'float', { swizzle: 'rgb1' });
add(94, 'bc6h-rgb-ufloat', 16, 'float', { block: 4 }); add(95, 'bc6h-rgb-ufloat', 16, 'float', { block: 4 }); add(96, 'bc6h-rgb-float', 16, 'float', { block: 4 });
for (const f of Object.values(T)) if (/16[us]norm$/.test(f.name) && f.kind === 'float') f.rough = true; // WebGPU cannot smooth between the dots of these
export const format = (code) => T[code];

// A texture that will hold depth is made with a depth format, whatever typeless one the program names.
const DEPTH = { 39: 40, 41: 40, 53: 55, 56: 55, 44: 45, 19: 20 };
export const depthOf = (code) => T[DEPTH[code] ?? code];

// What a vertex holds. The browser's name, and how many bytes.
export const VERTEX = { 2: ['float32x4', 16], 3: ['uint32x4', 16], 4: ['sint32x4', 16], 6: ['float32x3', 12], 7: ['uint32x3', 12], 8: ['sint32x3', 12], 10: ['float16x4', 8], 11: ['unorm16x4', 8], 12: ['uint16x4', 8], 13: ['snorm16x4', 8], 14: ['sint16x4', 8],
  16: ['float32x2', 8], 17: ['uint32x2', 8], 18: ['sint32x2', 8], 24: ['unorm10-10-10-2', 4], 28: ['unorm8x4', 4], 30: ['uint8x4', 4], 31: ['snorm8x4', 4], 32: ['sint8x4', 4], 34: ['float16x2', 4], 35: ['unorm16x2', 4], 36: ['uint16x2', 4], 37: ['snorm16x2', 4], 38: ['sint16x2', 4],
  41: ['float32', 4], 42: ['uint32', 4], 43: ['sint32', 4], 49: ['unorm8x2', 2], 50: ['uint8x2', 2], 51: ['snorm8x2', 2], 52: ['sint8x2', 2], 54: ['float16', 2], 56: ['unorm16', 2], 57: ['uint16', 2], 58: ['snorm16', 2], 59: ['sint16', 2], 61: ['unorm8', 1], 62: ['uint8', 1], 63: ['snorm8', 1], 64: ['sint8', 1], 87: ['unorm8x4-bgra', 4] };

// How many of its largest sizes a picture of the world leaves out on a device that keeps none larger than `finest`.
export function skipped(r, finest) { let n = 0; if (r.format.block > 1 && r.dimension !== '3d') while (n < r.mips - 1 && Math.max(r.width, r.height) >> n > finest) n++; return n; }

// Rows and layers of one level of a picture, as Direct3D lays them out without gaps.
export function level(t, mip) {
  const width = Math.max(1, t.width >> mip), height = Math.max(1, t.height >> mip), depth = Math.max(1, (t.depth ?? 1) >> mip), { block, bytes } = t.format;
  const across = Math.ceil(width / block), rows = Math.ceil(height / block), line = across * bytes; return { width, height, depth, across, rows, line, size: line * rows };
}
