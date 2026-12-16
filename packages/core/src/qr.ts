/**
 * Zero-dependency ISO/IEC 18004 QR code matrix, SVG, and terminal renderer.
 * Supports Byte mode (UTF-8) at Error Correction Level M across Versions 1–10.
 */

interface QrVersionSpec {
  version: number;
  size: number;
  alignmentCenters: readonly number[];
  ecPerBlock: number;
  blocks: ReadonlyArray<{ count: number; dataCodewords: number }>;
  totalDataCodewords: number;
}

const QR_VERSIONS_M: readonly QrVersionSpec[] = [
  {
    version: 1,
    size: 21,
    alignmentCenters: [],
    ecPerBlock: 10,
    blocks: [{ count: 1, dataCodewords: 16 }],
    totalDataCodewords: 16,
  },
  {
    version: 2,
    size: 25,
    alignmentCenters: [6, 18],
    ecPerBlock: 16,
    blocks: [{ count: 1, dataCodewords: 28 }],
    totalDataCodewords: 28,
  },
  {
    version: 3,
    size: 29,
    alignmentCenters: [6, 22],
    ecPerBlock: 26,
    blocks: [{ count: 1, dataCodewords: 44 }],
    totalDataCodewords: 44,
  },
  {
    version: 4,
    size: 33,
    alignmentCenters: [6, 26],
    ecPerBlock: 18,
    blocks: [{ count: 2, dataCodewords: 32 }],
    totalDataCodewords: 64,
  },
  {
    version: 5,
    size: 37,
    alignmentCenters: [6, 30],
    ecPerBlock: 24,
    blocks: [{ count: 2, dataCodewords: 43 }],
    totalDataCodewords: 86,
  },
  {
    version: 6,
    size: 41,
    alignmentCenters: [6, 34],
    ecPerBlock: 16,
    blocks: [{ count: 4, dataCodewords: 27 }],
    totalDataCodewords: 108,
  },
  {
    version: 7,
    size: 45,
    alignmentCenters: [6, 22, 38],
    ecPerBlock: 18,
    blocks: [{ count: 4, dataCodewords: 31 }],
    totalDataCodewords: 124,
  },
  {
    version: 8,
    size: 49,
    alignmentCenters: [6, 24, 42],
    ecPerBlock: 22,
    blocks: [
      { count: 2, dataCodewords: 38 },
      { count: 2, dataCodewords: 39 },
    ],
    totalDataCodewords: 154,
  },
  {
    version: 9,
    size: 53,
    alignmentCenters: [6, 26, 46],
    ecPerBlock: 22,
    blocks: [
      { count: 3, dataCodewords: 36 },
      { count: 2, dataCodewords: 37 },
    ],
    totalDataCodewords: 182,
  },
  {
    version: 10,
    size: 57,
    alignmentCenters: [6, 28, 50],
    ecPerBlock: 26,
    blocks: [
      { count: 4, dataCodewords: 43 },
      { count: 1, dataCodewords: 44 },
    ],
    totalDataCodewords: 216,
  },
];

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(ecLength: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < ecLength; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j += 1) {
      next[j] = (next[j] ?? 0) ^ poly[j]!;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data: Uint8Array, ecLength: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLength);
  const work = new Uint8Array(data.length + ecLength);
  work.set(data, 0);
  for (let i = 0; i < data.length; i += 1) {
    const coef = work[i]!;
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j += 1) {
        work[i + j] = work[i + j]! ^ gfMul(gen[j]!, coef);
      }
    }
  }
  return work.subarray(data.length);
}

function encodeDataCodewords(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const totalBits = spec.totalDataCodewords * 8;
  const bits: number[] = [];
  const pushBits = (value: number, width: number) => {
    for (let i = width - 1; i >= 0; i -= 1) {
      bits.push((value >>> i) & 1);
    }
  };

  // Byte mode indicator (0100) + char count (8 bits for V1-9, 16 bits for V10+)
  pushBits(0b0100, 4);
  pushBits(bytes.length, spec.version >= 10 ? 16 : 8);
  for (const byte of bytes) {
    pushBits(byte, 8);
  }

  // Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, totalBits - bits.length);
  for (let i = 0; i < terminatorLen; i += 1) {
    bits.push(0);
  }
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const codewords = new Uint8Array(spec.totalDataCodewords);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) {
      val = (val << 1) | (bits[i + b] ?? 0);
    }
    codewords[byteIdx++] = val;
  }

  let padToggle = 0;
  while (byteIdx < spec.totalDataCodewords) {
    codewords[byteIdx++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }
  return codewords;
}

function interleaveBlocks(dataCodewords: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (const group of spec.blocks) {
    for (let c = 0; c < group.count; c += 1) {
      const slice = dataCodewords.subarray(offset, offset + group.dataCodewords);
      offset += group.dataCodewords;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeEc(slice, spec.ecPerBlock));
    }
  }

  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  const out: number[] = [];
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) {
        out.push(block[i]!);
      }
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const block of ecBlocks) {
      out.push(block[i]!);
    }
  }
  return new Uint8Array(out);
}

function computeFormatBits(maskPattern: number): number {
  // Error correction level M = 00 (2 bits), mask = 3 bits
  const data = (0b00 << 3) | (maskPattern & 0b111);
  let rem = data << 10;
  const gen = 0b10100110111;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if ((rem >>> bit) & 1) {
      rem ^= gen << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  const gen = 0b1111100100101;
  for (let bit = 17; bit >= 12; bit -= 1) {
    if ((rem >>> bit) & 1) {
      rem ^= gen << (bit - 12);
    }
  }
  return (version << 12) | rem;
}

function shouldMask(maskPattern: number, row: number, col: number): boolean {
  switch (maskPattern) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function scorePenalty(modules: boolean[][]): number {
  const n = modules.length;
  let penalty = 0;

  // Rule 1: 5+ consecutive same-color modules in row or column
  for (let r = 0; r < n; r += 1) {
    let rowRun = 1;
    let colRun = 1;
    for (let c = 1; c < n; c += 1) {
      if (modules[r]![c] === modules[r]![c - 1]) {
        rowRun += 1;
      } else {
        if (rowRun >= 5) penalty += 3 + (rowRun - 5);
        rowRun = 1;
      }
      if (modules[c]![r] === modules[c - 1]![r]) {
        colRun += 1;
      } else {
        if (colRun >= 5) penalty += 3 + (colRun - 5);
        colRun = 1;
      }
    }
    if (rowRun >= 5) penalty += 3 + (rowRun - 5);
    if (colRun >= 5) penalty += 3 + (colRun - 5);
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const color = modules[r]![c]!;
      if (
        modules[r]![c + 1] === color &&
        modules[r + 1]![c] === color &&
        modules[r + 1]![c + 1] === color
      ) {
        penalty += 3;
      }
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 patterns with 4 light modules on either side
  const hasPattern = (arr: boolean[]): number => {
    let count = 0;
    for (let i = 0; i <= arr.length - 11; i += 1) {
      const p1 =
        arr[i] &&
        !arr[i + 1] &&
        arr[i + 2] &&
        arr[i + 3] &&
        arr[i + 4] &&
        !arr[i + 5] &&
        arr[i + 6] &&
        !arr[i + 7] &&
        !arr[i + 8] &&
        !arr[i + 9] &&
        !arr[i + 10];
      const p2 =
        !arr[i] &&
        !arr[i + 1] &&
        !arr[i + 2] &&
        !arr[i + 3] &&
        arr[i + 4] &&
        !arr[i + 5] &&
        arr[i + 6] &&
        arr[i + 7] &&
        arr[i + 8] &&
        !arr[i + 9] &&
        arr[i + 10];
      if (p1 || p2) count += 40;
    }
    return count;
  };
  for (let r = 0; r < n; r += 1) {
    penalty += hasPattern(modules[r]!);
    const colArr: boolean[] = [];
    for (let c = 0; c < n; c += 1) colArr.push(modules[c]![r]!);
    penalty += hasPattern(colArr);
  }

  // Rule 4: dark module ratio deviation from 50%
  let darkCount = 0;
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (modules[r]![c]) darkCount += 1;
    }
  }
  const percent = (darkCount * 100) / (n * n);
  const k = Math.floor(Math.abs(percent - 50) / 5);
  penalty += k * 10;

  return penalty;
}

function buildBaseMatrix(spec: QrVersionSpec): {
  modules: boolean[][];
  reserved: boolean[][];
} {
  const n = spec.size;
  const modules: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const reserved: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false));

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && r < n && c >= 0 && c < n) {
      modules[r]![c] = dark;
      reserved[r]![c] = true;
    }
  };

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        const inBorder = dr === -1 || dr === 7 || dc === -1 || dc === 7;
        const isDark =
          !inBorder &&
          (dr === 0 ||
            dr === 6 ||
            dc === 0 ||
            dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFn(r, c, isDark);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Alignment patterns
  const centers = spec.alignmentCenters;
  for (const cr of centers) {
    for (const cc of centers) {
      const overlapsFinder =
        (cr <= 8 && cc <= 8) ||
        (cr <= 8 && cc >= n - 9) ||
        (cr >= n - 9 && cc <= 8);
      if (overlapsFinder) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const isDark =
            Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setFn(cr + dr, cc + dc, isDark);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < n - 8; i += 1) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Dark module
  setFn(n - 8, 8, true);

  // Reserve format info slots
  for (let i = 0; i < 9; i += 1) {
    if (i !== 6) {
      reserved[8]![i] = true;
      reserved[i]![8] = true;
    }
  }
  for (let i = 0; i < 8; i += 1) {
    reserved[8]![n - 1 - i] = true;
  }
  for (let i = 0; i < 7; i += 1) {
    reserved[n - 1 - i]![8] = true;
  }

  // Version info for V >= 7
  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i += 1) {
      const bit = ((vBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = (i % 3) + n - 11;
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  return { modules, reserved };
}

function writeFormatInfo(modules: boolean[][], maskPattern: number): void {
  const n = modules.length;
  const fBits = computeFormatBits(maskPattern);
  for (let i = 0; i < 15; i += 1) {
    const dark = ((fBits >>> i) & 1) === 1;
    if (i < 6) {
      modules[i]![8] = dark;
    } else if (i < 8) {
      modules[i + 1]![8] = dark;
    } else {
      modules[n - 15 + i]![8] = dark;
    }

    if (i < 8) {
      modules[8]![n - 1 - i] = dark;
    } else if (i < 9) {
      modules[8]![15 - i] = dark;
    } else {
      modules[8]![14 - i] = dark;
    }
  }
}

/**
 * Encodes a UTF-8 string into a square QR matrix (`true` = dark module).
 */
export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const spec = QR_VERSIONS_M.find((v) => {
    const headerBits = 4 + (v.version >= 10 ? 16 : 8);
    const availableBytes = Math.floor((v.totalDataCodewords * 8 - headerBits) / 8);
    return bytes.length <= availableBytes;
  });
  if (!spec) {
    throw new Error(
      `QR payload length (${String(bytes.length)} bytes) exceeds maximum supported capacity (213 bytes)`,
    );
  }

  const dataCw = encodeDataCodewords(bytes, spec);
  const stream = interleaveBlocks(dataCw, spec);
  const { modules: base, reserved } = buildBaseMatrix(spec);
  const n = spec.size;

  // Place data bits in zig-zag upward/downward column pairs
  let bitIndex = 0;
  const totalStreamBits = stream.length * 8;
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) {
      right = 5;
    }
    for (let step = 0; step < n; step += 1) {
      const row = upward ? n - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const col = right - dx;
        if (reserved[row]![col]) continue;
        let bit = false;
        if (bitIndex < totalStreamBits) {
          const byteVal = stream[bitIndex >>> 3]!;
          bit = ((byteVal >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex += 1;
        }
        base[row]![col] = bit;
      }
    }
    upward = !upward;
  }

  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestMatrix: boolean[][] | null = null;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = base.map((row, r) =>
      row.map((val, c) => (reserved[r]![c] ? val : shouldMask(mask, r, c) ? !val : val)),
    );
    writeFormatInfo(candidate, mask);
    const score = scorePenalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestMatrix = candidate;
    }
  }

  void bestMask;
  return bestMatrix!;
}

export interface RenderQrSvgOptions {
  quietZone?: number | undefined;
  moduleSize?: number | undefined;
  darkColor?: string | undefined;
  lightColor?: string | undefined;
}

/**
 * Renders a deterministic inline `<svg>` QR code with crisp integer module coordinates.
 */
export function renderQrSvg(text: string, options: RenderQrSvgOptions = {}): string {
  const matrix = encodeQrMatrix(text);
  const quietZone = Math.max(0, Math.floor(options.quietZone ?? 4));
  const moduleSize = Math.max(1, Math.floor(options.moduleSize ?? 6));
  const darkColor = options.darkColor ?? '#111318';
  const lightColor = options.lightColor ?? '#ffffff';
  const totalModules = matrix.length + quietZone * 2;
  const viewSize = totalModules * moduleSize;

  const rects: string[] = [];
  for (let r = 0; r < matrix.length; r += 1) {
    for (let c = 0; c < matrix.length; c += 1) {
      if (matrix[r]![c]) {
        const x = (c + quietZone) * moduleSize;
        const y = (r + quietZone) * moduleSize;
        rects.push(`M${String(x)},${String(y)}h${String(moduleSize)}v${String(moduleSize)}h-${String(moduleSize)}z`);
      }
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(viewSize)} ${String(viewSize)}" width="${String(viewSize)}" height="${String(viewSize)}" shape-rendering="crispEdges" role="img" aria-label="QR Code">`,
    `<rect width="${String(viewSize)}" height="${String(viewSize)}" fill="${lightColor}"/>`,
    `<path d="${rects.join('')}" fill="${darkColor}"/>`,
    '</svg>',
  ].join('');
}

/**
 * Renders a compact Unicode half-block QR code for terminal output.
 */
export function renderQrTerminalText(
  text: string,
  options: { quietZone?: number | undefined } = {},
): string {
  const matrix = encodeQrMatrix(text);
  const q = Math.max(1, Math.floor(options.quietZone ?? 2));
  const n = matrix.length;
  const total = n + q * 2;
  const isDark = (r: number, c: number): boolean => {
    const mr = r - q;
    const mc = c - q;
    if (mr < 0 || mr >= n || mc < 0 || mc >= n) {
      return false;
    }
    return matrix[mr]![mc] === true;
  };

  const lines: string[] = [];
  for (let r = 0; r < total; r += 2) {
    let line = '';
    for (let c = 0; c < total; c += 1) {
      const top = isDark(r, c);
      const bottom = r + 1 < total ? isDark(r + 1, c) : false;
      if (top && bottom) {
        line += '█';
      } else if (top) {
        line += '▀';
      } else if (bottom) {
        line += '▄';
      } else {
        line += ' ';
      }
    }
    lines.push(line);
  }
  return lines.join('\n');
}
