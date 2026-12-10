/**
 * Pure TypeScript QR Code (ISO/IEC 18004) Byte-mode encoder with EC Level M.
 * Supports Versions 1..10 (up to 213 UTF-8 bytes) with zero external dependencies.
 */

// Version 1..10 EC Level M parameters: [totalCodewords, ecPerBlock, numBlocksGroup1, dataPerBlockG1, numBlocksGroup2, dataPerBlockG2]
const VERSION_M: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
  [0, 0, 0, 0, 0, 0], // placeholder 0
  [26, 10, 1, 16, 0, 0],   // V1: 16 data bytes
  [44, 16, 1, 28, 0, 0],   // V2: 28 data bytes
  [70, 26, 1, 44, 0, 0],   // V3: 44 data bytes
  [100, 18, 2, 32, 0, 0],  // V4: 64 data bytes
  [134, 24, 2, 43, 0, 0],  // V5: 86 data bytes
  [172, 16, 4, 27, 0, 0],  // V6: 108 data bytes
  [196, 18, 4, 31, 0, 0],  // V7: 124 data bytes
  [242, 22, 2, 38, 2, 39], // V8: 154 data bytes
  [292, 22, 3, 36, 2, 37], // V9: 182 data bytes
  [346, 26, 4, 43, 1, 44], // V10: 216 data bytes
];

const ALIGNMENT_CENTERS: ReadonlyArray<readonly number[]> = [
  [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
];

// Version info bits for V7..V10 (18-bit BCH)
const VERSION_INFO: Record<number, number> = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
};

// Format info bits for EC Level M (00) + mask 0..7, pre-XORed with 0x5412
const FORMAT_INFO_M: readonly number[] = [
  0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
];

// GF(256) with primitive poly x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_EXP[i + 255] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j]! ^= poly[j]!;
      next[j + 1]! ^= gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const res = new Uint8Array(data.length + ecLen);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i]!;
    if (coef === 0) continue;
    for (let j = 0; j < gen.length; j++) {
      res[i + j]! ^= gfMul(gen[j]!, coef);
    }
  }
  return res.slice(data.length);
}

export interface QrMatrix {
  version: number;
  size: number;
  modules: boolean[][];
}

function selectVersion(byteLength: number): number {
  for (let v = 1; v <= 10; v++) {
    const [, , b1, d1, b2, d2] = VERSION_M[v]!;
    const totalDataBytes = b1 * d1 + b2 * d2;
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    const maxBytes = Math.floor((totalDataBytes * 8 - headerBits) / 8);
    if (byteLength <= maxBytes) return v;
  }
  throw new Error(`Texto muito longo para QR Code (${byteLength} bytes).`);
}

function encodeDataCodewords(bytes: Uint8Array, version: number): Uint8Array {
  const [, , b1, d1, b2, d2] = VERSION_M[version]!;
  const totalData = b1 * d1 + b2 * d2;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  const capacityBits = totalData * 8;
  const terminator = Math.min(4, capacityBits - bits.length);
  for (let i = 0; i < terminator; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(totalData);
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j]!;
    out[i >> 3] = v;
  }
  const pads = [0xec, 0x11];
  for (let i = bits.length >> 3, p = 0; i < totalData; i++, p = (p + 1) & 1) {
    out[i] = pads[p]!;
  }
  return out;
}

function interleaveBlocks(data: Uint8Array, version: number): Uint8Array {
  const [totalCw, ecPerBlock, b1, d1, b2, d2] = VERSION_M[version]!;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < b1; i++) {
    const blk = data.slice(offset, offset + d1);
    offset += d1;
    dataBlocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
  }
  for (let i = 0; i < b2; i++) {
    const blk = data.slice(offset, offset + d2);
    offset += d2;
    dataBlocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
  }

  const out = new Uint8Array(totalCw);
  let idx = 0;
  const maxDataLen = Math.max(d1, d2);
  for (let c = 0; c < maxDataLen; c++) {
    for (const blk of dataBlocks) {
      if (c < blk.length) out[idx++] = blk[c]!;
    }
  }
  for (let c = 0; c < ecPerBlock; c++) {
    for (const blk of ecBlocks) out[idx++] = blk[c]!;
  }
  return out;
}

function createBaseMatrix(version: number): {
  size: number;
  modules: boolean[][];
  reserved: boolean[][];
} {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const reserved = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  const setFixed = (r: number, c: number, val: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      modules[r]![c] = val;
      reserved[r]![c] = true;
    }
  };

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inBox &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFixed(top + dr, left + dc, dark);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0;
    setFixed(6, i, dark);
    setFixed(i, 6, dark);
  }

  // Alignment patterns
  const centers = ALIGNMENT_CENTERS[version]!;
  for (const r of centers) {
    for (const c of centers) {
      if (reserved[r]![c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setFixed(r + dr, c + dc, dark);
        }
      }
    }
  }

  // Dark module
  setFixed(4 * version + 9, 8, true);

  // Reserve format info areas
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8]![i] = true;
      reserved[i]![8] = true;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8]![size - 1 - i] = true;
    if (i < 7) reserved[size - 1 - i]![8] = true;
  }

  // Version info (V7+)
  if (version >= 7) {
    const bits = VERSION_INFO[version]!;
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFixed(a, b, dark);
      setFixed(b, a, dark);
    }
  }

  return { size, modules, reserved };
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function placeDataAndMask(
  size: number,
  base: boolean[][],
  reserved: boolean[][],
  codewords: Uint8Array,
  mask: number,
): boolean[][] {
  const m = base.map((row) => row.slice());
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const r = upward ? size - 1 - i : i;
      for (const dc of [0, -1]) {
        const c = col + dc;
        if (reserved[r]![c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = ((codewords[bitIdx >> 3]! >> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx++;
        }
        m[r]![c] = dark !== maskBit(mask, r, c);
      }
    }
    upward = !upward;
  }

  // Write format info
  const fmt = FORMAT_INFO_M[mask]!;
  for (let i = 0; i < 15; i++) {
    const dark = ((fmt >> i) & 1) === 1;
    // Around top-left
    if (i < 6) m[8]![i] = dark;
    else if (i < 8) m[8]![i + 1] = dark;
    else m[14 - i]![8] = dark;
    // Top-right & bottom-left
    if (i < 7) m[size - 1 - i]![8] = dark;
    else m[8]![size - 15 + i] = dark;
  }
  return m;
}

function penaltyScore(m: boolean[][]): number {
  const n = m.length;
  let score = 0;
  // Rule 1: 5+ consecutive same color
  for (let r = 0; r < n; r++) {
    let runH = 1;
    let runV = 1;
    for (let c = 1; c < n; c++) {
      if (m[r]![c] === m[r]![c - 1]) runH++;
      else {
        if (runH >= 5) score += runH - 2;
        runH = 1;
      }
      if (m[c]![r] === m[c - 1]![r]) runV++;
      else {
        if (runV >= 5) score += runV - 2;
        runV = 1;
      }
    }
    if (runH >= 5) score += runH - 2;
    if (runV >= 5) score += runV - 2;
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = m[r]![c];
      if (v === m[r]![c + 1] && v === m[r + 1]![c] && v === m[r + 1]![c + 1]) score += 3;
    }
  }
  return score;
}

export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const version = selectVersion(bytes.length);
  const data = encodeDataCodewords(bytes, version);
  const codewords = interleaveBlocks(data, version);
  const { size, modules, reserved } = createBaseMatrix(version);

  let bestMask = 0;
  let bestScore = Infinity;
  let bestMatrix = modules;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = placeDataAndMask(size, modules, reserved, codewords, mask);
    const s = penaltyScore(candidate);
    if (s < bestScore) {
      bestScore = s;
      bestMask = mask;
      bestMatrix = candidate;
    }
  }
  void bestMask;
  return { version, size, modules: bestMatrix };
}

export function renderQrSvg(text: string, margin = 4): string {
  const { size, modules } = encodeQrMatrix(text);
  const total = size + margin * 2;
  const rects: string[] = [];
  for (let r = 0; r < size; r++) {
    let runStart = -1;
    for (let c = 0; c <= size; c++) {
      const dark = c < size && modules[r]![c] === true;
      if (dark && runStart === -1) {
        runStart = c;
      } else if (!dark && runStart !== -1) {
        rects.push(`M${runStart + margin},${r + margin}h${c - runStart}v1h-${c - runStart}z`);
        runStart = -1;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="QR Code do cardápio" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${rects.join('')}" fill="#111111"/></svg>`;
}
