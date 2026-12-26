// Pure QR Code (Model 2) encoder + deterministic SVG renderer.
//
// Why this exists: the V3 remote-control screen renders pairing QR codes by
// calling the runtime's `/api/v1/remote/qr` endpoint, which pulls in the
// external `qrcode` npm package. V6.2 keeps QR generation dependency-free so
// the pairing bootstrap can be unit-tested, reviewed and reused (relay, runtime
// or browser) without adding supply-chain surface or a second runtime.
//
// Scope: byte mode, error correction level M, QR versions 1–10 (up to 213
// UTF-8 bytes), standard mask selection + ISO penalty scoring. Same input ⇒
// same matrix, mask and SVG bytes. No imports, no Node APIs needed.

const ALIGNMENT_PATTERN_POSITIONS = Object.freeze({
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
});

// Error correction level M block layout per version: [ecCodewordsPerBlock, blockCount].
// Values mirror the ISO/IEC 18004 tables (see e.g. qrcode-generator's RS block table).
const BLOCKS_M = Object.freeze({
  1: [10, 1],
  2: [16, 1],
  3: [26, 1],
  4: [18, 2],
  5: [24, 2],
  6: [16, 4],
  7: [18, 4],
  8: [22, 4],
  9: [22, 5],
  10: [26, 5],
});

// Total number of codewords (data + error correction) per version.
const TOTAL_CODEWORDS = Object.freeze({
  1: 26, 2: 44, 3: 70, 4: 100, 5: 134, 6: 172, 7: 196, 8: 242, 9: 292, 10: 346,
});

export const QR_MAX_VERSION = 10;
export const QR_MAX_BYTES = 213; // version 10-M byte mode capacity

// ---------------------------------------------------------------------------
// GF(256) arithmetic + Reed–Solomon (primitive polynomial 0x11d)
// ---------------------------------------------------------------------------
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCodewords) {
  const gen = rsGeneratorPoly(ecCodewords).slice(1); // drop the leading 1
  const rem = new Uint8Array(ecCodewords);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCodewords - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCodewords; j++) rem[j] ^= gfMul(gen[j], factor);
    }
  }
  return rem;
}

// ---------------------------------------------------------------------------
// Format / version information (BCH codes)
// ---------------------------------------------------------------------------
const bitLength = (value) => {
  let n = 0;
  let v = value;
  while (v > 0) { n++; v >>>= 1; }
  return n;
};

function bchTypeInfo(data) {
  let remainder = data << 10;
  while (bitLength(remainder) - bitLength(0x537) >= 0) {
    remainder ^= 0x537 << (bitLength(remainder) - bitLength(0x537));
  }
  return ((data << 10) | remainder) ^ 0x5412;
}

function bchTypeNumber(version) {
  let remainder = version << 12;
  while (bitLength(remainder) - bitLength(0x1f25) >= 0) {
    remainder ^= 0x1f25 << (bitLength(remainder) - bitLength(0x1f25));
  }
  return (version << 12) | remainder;
}

// ---------------------------------------------------------------------------
// Data encoding
// ---------------------------------------------------------------------------
function blockLayout(version) {
  const [ecCodewords, blockCount] = BLOCKS_M[version];
  const totalCodewords = TOTAL_CODEWORDS[version];
  const dataCodewords = totalCodewords - ecCodewords * blockCount;
  if (dataCodewords <= 0 || dataCodewords % blockCount < 0) throw new Error(`invalid QR block layout for version ${version}`);
  const base = Math.floor(dataCodewords / blockCount);
  const extra = dataCodewords % blockCount;
  const sizes = [];
  for (let i = 0; i < blockCount; i++) sizes.push(base + (i >= blockCount - extra ? 1 : 0));
  return { ecCodewords, blockCount, dataCodewords, sizes };
}

function byteCapacity(version) {
  const { dataCodewords } = blockLayout(version);
  const countBits = version < 10 ? 8 : 16;
  return Math.floor((dataCodewords * 8 - 4 - countBits) / 8);
}

/** Encode UTF-8 text into the interleaved codeword stream for `version` (level M). */
function buildCodewords(text, version) {
  const bytes = new TextEncoder().encode(text);
  const { ecCodewords, sizes, dataCodewords } = blockLayout(version);
  const countBits = version < 10 ? 8 : 16;
  const capacityBits = dataCodewords * 8;
  const bits = [];
  const append = (value, length) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  append(0b0100, 4); // byte mode
  append(bytes.length, countBits);
  if (bits.length + bytes.length * 8 > capacityBits) throw new Error('QR payload is too long for the selected version');
  for (const byte of bytes) append(byte, 8);
  append(0, Math.min(4, capacityBits - bits.length)); // terminator
  while (bits.length % 8 !== 0) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j++) value = (value << 1) | bits[i + j];
    data.push(value);
  }
  for (let pad = 0; data.length < dataCodewords; pad++) data.push(pad % 2 === 0 ? 0xec : 0x11);

  // Split into RS blocks, compute EC codewords, then interleave both streams.
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const size of sizes) {
    const block = data.slice(offset, offset + size);
    offset += size;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, ecCodewords));
  }
  const stream = [];
  const maxData = Math.max(...sizes);
  for (let i = 0; i < maxData; i++) {
    for (const block of dataBlocks) if (i < block.length) stream.push(block[i]);
  }
  for (let i = 0; i < ecCodewords; i++) {
    for (const block of ecBlocks) stream.push(block[i]);
  }
  return stream;
}

// ---------------------------------------------------------------------------
// Matrix setup + module placement
// ---------------------------------------------------------------------------
function createBaseMatrix(version) {
  const size = 17 + 4 * version;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunction = Array.from({ length: size }, () => new Uint8Array(size));
  const setFunction = (row, col, dark) => {
    if (row < 0 || col < 0 || row >= size || col >= size) return;
    modules[row][col] = dark ? 1 : 0;
    isFunction[row][col] = 1;
  };

  const placeFinder = (row, col) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = row + r;
        const cc = col + c;
        if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
        const dark =
          (r >= 0 && r <= 6 && (c === 0 || c === 6)) ||
          (c >= 0 && c <= 6 && (r === 0 || r === 6)) ||
          (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        setFunction(rr, cc, dark);
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Timing patterns (row 6 and column 6), dark on even coordinates.
  for (let i = 8; i < size - 8; i++) {
    setFunction(6, i, i % 2 === 0);
    setFunction(i, 6, i % 2 === 0);
  }

  // Alignment patterns, skipping the three finder corners.
  const centers = ALIGNMENT_PATTERN_POSITIONS[version] ?? [];
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === centers.length - 1) || (i === centers.length - 1 && j === 0)) continue;
      const cr = centers[i];
      const cc = centers[j];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunction(cr + dr, cc + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Reserve the format information area (real bits are written after mask choice).
  for (let i = 0; i < 15; i++) {
    if (i < 6) setFunction(i, 8, false);
    else if (i < 8) setFunction(i + 1, 8, false);
    else setFunction(size - 15 + i, 8, false);
    if (i < 8) setFunction(8, size - 1 - i, false);
    else if (i < 9) setFunction(8, 7, false);
    else setFunction(8, 14 - i, false);
  }
  setFunction(size - 8, 8, true); // fixed dark module

  if (version >= 7) {
    const bits = bchTypeNumber(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >> i) & 1) === 1;
      setFunction(Math.floor(i / 3), (i % 3) + size - 11, dark);
      setFunction((i % 3) + size - 11, Math.floor(i / 3), dark);
    }
  }
  return { size, modules, isFunction };
}

function placeFormatInfo(modules, size, mask) {
  const bits = bchTypeInfo((0b00 << 3) | mask); // level M indicator = 00
  for (let i = 0; i < 15; i++) {
    const dark = ((bits >> i) & 1) === 1 ? 1 : 0;
    if (i < 6) modules[i][8] = dark;
    else if (i < 8) modules[i + 1][8] = dark;
    else modules[size - 15 + i][8] = dark;
    if (i < 8) modules[8][size - 1 - i] = dark;
    else if (i < 9) modules[8][7] = dark;
    else modules[8][14 - i] = dark;
  }
  modules[size - 8][8] = 1;
}

function maskBit(mask, row, col) {
  switch (mask) {
    case 0: return (row + col) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return col % 3 === 0;
    case 3: return (row + col) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default: throw new Error(`invalid QR mask pattern: ${mask}`);
  }
}

function placeData(matrix, codewords, mask) {
  const { size, modules, isFunction } = matrix;
  const totalBits = codewords.length * 8;
  let bitIndex = 0;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--; // skip the vertical timing pattern column
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let c = 0; c < 2; c++) {
        const cc = col - c;
        if (isFunction[row][cc]) continue;
        let dark = 0;
        if (bitIndex < totalBits) {
          dark = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
          bitIndex++;
        }
        if (maskBit(mask, row, cc)) dark ^= 1;
        modules[row][cc] = dark;
      }
    }
    upward = !upward;
  }
}

// ---------------------------------------------------------------------------
// ISO/IEC 18004 mask penalty scoring
// ---------------------------------------------------------------------------
function penaltyScore(modules, size) {
  let score = 0;
  const at = (r, c) => modules[r][c];

  // N1: runs of five or more same-colour modules in a row/column.
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (at(r, c) === at(r, c - 1)) run++;
      else { if (run >= 5) score += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (at(r, c) === at(r - 1, c)) run++;
      else { if (run >= 5) score += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) score += 3 + (run - 5);
  }

  // N2: 2×2 blocks of the same colour.
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = at(r, c);
      if (v === at(r, c + 1) && v === at(r + 1, c) && v === at(r + 1, c + 1)) score += 3;
    }
  }

  // N3: finder-like patterns with four light modules on either side.
  const N3_A = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const N3_B = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const matches = (get, start) => {
    let a = true;
    let b = true;
    for (let k = 0; k < 11; k++) {
      const v = get(start + k);
      if (v !== N3_A[k]) a = false;
      if (v !== N3_B[k]) b = false;
    }
    return (a ? 1 : 0) + (b ? 1 : 0);
  };
  for (let r = 0; r < size; r++) {
    for (let c = 0; c + 10 < size; c++) score += 40 * matches((i) => at(r, i), c);
  }
  for (let c = 0; c < size; c++) {
    for (let r = 0; r + 10 < size; r++) score += 40 * matches((i) => at(i, c), r);
  }

  // N4: deviation of the dark-module ratio from 50%.
  let dark = 0;
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) dark += at(r, c) ? 1 : 0;
  const percent = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(percent - 50) / 5) * 10;
  return score;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
/**
 * Encode `text` as a QR Code matrix (byte mode, error correction level M).
 * Returns { version, size, mask, modules } where modules[row][col] is 0 or 1.
 * `maskPattern` may be 0–7 to force a mask; by default the lowest-penalty mask
 * is chosen deterministically (ties favour the lower mask number).
 */
export function encodeQrMatrix(text, { maskPattern = null } = {}) {
  if (typeof text !== 'string') throw new TypeError('QR content must be a string');
  if (text.length === 0) throw new Error('QR content must not be empty');
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > QR_MAX_BYTES) {
    throw new Error(`QR content is too long: ${bytes.length} bytes (max ${QR_MAX_BYTES} for version 10-M)`);
  }
  if (maskPattern !== null && (!Number.isInteger(maskPattern) || maskPattern < 0 || maskPattern > 7)) {
    throw new Error('maskPattern must be an integer between 0 and 7');
  }

  let version = 1;
  while (version <= QR_MAX_VERSION && byteCapacity(version) < bytes.length) version++;
  if (version > QR_MAX_VERSION) throw new Error('QR content is too long');

  const codewords = buildCodewords(text, version);
  const candidates = maskPattern === null ? [0, 1, 2, 3, 4, 5, 6, 7] : [maskPattern];
  let best = null;
  for (const mask of candidates) {
    const matrix = createBaseMatrix(version);
    placeFormatInfo(matrix.modules, matrix.size, mask);
    placeData(matrix, codewords, mask);
    const score = penaltyScore(matrix.modules, matrix.size);
    if (!best || score < best.score) best = { mask, score, matrix };
  }
  const modules = best.matrix.modules.map((row) => Array.from(row));
  return { version, size: best.matrix.size, mask: best.mask, modules };
}

const escapeXmlAttribute = (value) =>
  String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[ch]));

/**
 * Deterministic, self-contained SVG for a QR matrix. No scripts, no external
 * references; colours are restricted to #rrggbb to keep the attribute safe.
 * Defaults: quiet zone of 4 modules (QR spec), 8 px per module.
 */
export function renderQrSvg(text, {
  margin = 4,
  scale = 8,
  dark = '#111111',
  light = '#ffffff',
  label = 'QR code to pair this device with Vanthor',
} = {}) {
  if (!Number.isInteger(margin) || margin < 0 || margin > 16) throw new Error('margin must be an integer between 0 and 16');
  if (!Number.isInteger(scale) || scale < 1 || scale > 64) throw new Error('scale must be an integer between 1 and 64');
  const hexColour = /^#[0-9a-fA-F]{6}$/;
  if (!hexColour.test(dark) || !hexColour.test(light)) throw new Error('dark/light must be #rrggbb colours');
  if (typeof label !== 'string' || label.length > 200) throw new Error('label must be a string of at most 200 characters');

  const { modules, size } = encodeQrMatrix(text);
  const total = size + margin * 2;
  let path = '';
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      if (!modules[r][c]) { c++; continue; }
      const start = c;
      while (c < size && modules[r][c]) c++;
      const run = c - start;
      path += `M${start + margin} ${r + margin}h${run}v1h-${run}z`;
    }
  }
  const pixels = total * scale;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pixels}" height="${pixels}" viewBox="0 0 ${total} ${total}" role="img" aria-label="${escapeXmlAttribute(label)}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${light}"/><path fill="${dark}" d="${path}"/></svg>`;
}
