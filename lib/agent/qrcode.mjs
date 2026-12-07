// 零依赖二维码编码器（ISO/IEC 18004）：字节模式、纠错级 M、版本 1–10 自动选最小可容纳版本。
// 只服务 agent login 的登录链接（koklam://agent-login?token=<32 位 hex>，59 字节 → 版本 4），
// 因此常量表只列到版本 10。功能图形与版本/格式信息的放置顺序和 Apple CoreImage 一致：
// 对齐图形先画、版本信息后画，两者交界的 2 格以版本信息为准。
import { deflateSync } from 'node:zlib';

/** 版本 1–10、纠错级 M 的 [总码字数, 块数, 每块纠错码字数]（ISO/IEC 18004 表 9）。 */
const VERSION_TABLE = [
  [26, 1, 10], [44, 1, 16], [70, 1, 26], [100, 2, 18], [134, 2, 24],
  [172, 4, 16], [196, 4, 18], [242, 4, 22], [292, 5, 22], [346, 5, 26],
];
/** 对齐图形中心坐标（ISO/IEC 18004 附录 E）；版本 1 没有对齐图形。 */
const ALIGNMENT_POSITIONS = [
  [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
];
/** 格式信息 BCH(15,5)：生成多项式 x^10+x^8+x^5+x^4+x^2+x+1，及固定掩码 101010000010010。 */
const FORMAT_GENERATOR = 0b10100110111;
const FORMAT_MASK = 0b101010000010010;
/** 版本信息 BCH(18,6)：生成多项式 x^12+x^11+x^10+x^9+x^8+x^5+x^2+1。 */
const VERSION_GENERATOR = 0b1111100100101;
/** 纠错级在格式信息里的两位编码（L=01、M=00、Q=11、H=10），本模块固定为 M。 */
const EC_LEVEL_M = 0b00;
const MAX_VERSION = VERSION_TABLE.length;

// GF(256)，本原多项式 x^8+x^4+x^3+x^2+1（0x11D）。EXP 多存一个周期，乘法时免取模。
const EXP = new Uint16Array(510);
const LOG = new Uint8Array(256);
for (let value = 1, i = 0; i < 255; i++) {
  EXP[i] = value;
  LOG[value] = i;
  value <<= 1;
  if (value & 0x100) value ^= 0x11d;
}
for (let i = 255; i < EXP.length; i++) EXP[i] = EXP[i - 255];

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

function versionSpec(version) {
  const [totalCodewords, blocks, ecPerBlock] = VERSION_TABLE[version - 1];
  const dataCodewords = totalCodewords - blocks * ecPerBlock;
  // 字节模式的字符计数指示符：版本 1–9 为 8 位，版本 10 起为 16 位。
  const countBits = version < 10 ? 8 : 16;
  return {
    totalCodewords,
    blocks,
    ecPerBlock,
    dataCodewords,
    countBits,
    capacity: Math.floor((dataCodewords * 8 - 4 - countBits) / 8),
  };
}

/** BCH 系统码：data 左移（生成多项式位宽 − 1）位后做长除，余数接在 data 之后。 */
function bch(data, generator) {
  const width = 32 - Math.clz32(generator);
  let remainder = data << (width - 1);
  for (let shift = 32 - Math.clz32(remainder) - width; shift >= 0; shift = 32 - Math.clz32(remainder) - width) {
    remainder ^= generator << shift;
  }
  return (data << (width - 1)) | remainder;
}

/** 按位写入的小缓冲：高位在前，写入顺序即符号位流顺序。 */
function createBitWriter(byteLength) {
  const bytes = new Uint8Array(byteLength);
  let length = 0;
  return {
    put(value, bits) {
      for (let shift = bits - 1; shift >= 0; shift--, length++) {
        if ((value >>> shift) & 1) bytes[length >> 3] |= 0x80 >> (length & 7);
      }
    },
    get length() {
      return length;
    },
    bytes,
  };
}

/** 字节模式数据码字：模式指示符 + 字符计数 + UTF-8 字节 + 终止符 + 填充码字（0xEC / 0x11 交替）。 */
function encodeData(bytes, spec) {
  const bits = createBitWriter(spec.dataCodewords);
  bits.put(0b0100, 4);
  bits.put(bytes.length, spec.countBits);
  for (const byte of bytes) bits.put(byte, 8);
  bits.put(0, Math.min(4, spec.dataCodewords * 8 - bits.length));
  bits.put(0, (8 - (bits.length & 7)) & 7);
  for (let i = 0; bits.length < spec.dataCodewords * 8; i++) bits.put(i % 2 ? 0x11 : 0xec, 8);
  return bits.bytes;
}

/** 生成多项式 Π(x − α^i)，i = 0…degree−1；系数按最高次在前存放。 */
function rsGenerator(degree) {
  let coefficients = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(coefficients.length + 1).fill(0);
    coefficients.forEach((coefficient, j) => {
      next[j] ^= coefficient;
      next[j + 1] ^= gfMul(coefficient, EXP[i]);
    });
    coefficients = next;
  }
  return coefficients;
}

/** 数据多项式乘 x^degree 后除以生成多项式的余数，即纠错码字。 */
function rsEncode(data, generator) {
  const degree = generator.length - 1;
  const remainder = new Uint8Array(degree);
  for (const byte of data) {
    const factor = byte ^ remainder[0];
    remainder.copyWithin(0, 1);
    remainder[degree - 1] = 0;
    if (factor) {
      for (let i = 0; i < degree; i++) remainder[i] ^= gfMul(generator[i + 1], factor);
    }
  }
  return remainder;
}

/** 分块 + RS 纠错 + 交织，返回符号的全部码字。 */
function interleave(data, spec) {
  // 总码字数除不尽块数时，后面的块各多 1 个数据码字。
  const longBlocks = spec.totalCodewords % spec.blocks;
  const shortLength = Math.floor(spec.dataCodewords / spec.blocks);
  const generator = rsGenerator(spec.ecPerBlock);
  const dataBlocks = [];
  const ecBlocks = [];
  for (let offset = 0, block = 0; block < spec.blocks; block++) {
    const length = block < spec.blocks - longBlocks ? shortLength : shortLength + 1;
    dataBlocks.push(data.subarray(offset, offset + length));
    ecBlocks.push(rsEncode(dataBlocks[block], generator));
    offset += length;
  }
  const result = new Uint8Array(spec.totalCodewords);
  let index = 0;
  // 先按列交织数据码字（短块缺的列跳过），再交织纠错码字。
  for (let i = 0; i < shortLength + 1; i++) {
    for (const block of dataBlocks) if (i < block.length) result[index++] = block[i];
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) result[index++] = block[i];
  }
  return result;
}

/** 掩码图形 0–7：返回该模块是否翻转。 */
function flips(mask, row, col) {
  const product = row * col;
  switch (mask) {
    case 0: return (row + col) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return col % 3 === 0;
    case 3: return (row + col) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5: return product % 2 + product % 3 === 0;
    case 6: return (product % 2 + product % 3) % 2 === 0;
    default: return (product % 3 + (row + col) % 2) % 2 === 0;
  }
}

/** 掩码评估的四条惩罚规则（ISO/IEC 18004 附录 E），分数越低越好。 */
function penaltyScore(modules, size) {
  const at = (row, col) => modules[row * size + col];
  let score = 0;
  // N1：行、列中连续同色 ≥ 5，每段记 3 + (长度 − 5)。
  for (let axis = 0; axis < 2; axis++) {
    for (let line = 0; line < size; line++) {
      const value = (pos) => (axis === 0 ? at(line, pos) : at(pos, line));
      for (let pos = 0; pos < size; ) {
        const color = value(pos);
        let run = 1;
        while (pos + run < size && value(pos + run) === color) run++;
        if (run >= 5) score += 3 + (run - 5);
        pos += run;
      }
    }
  }
  // N2：同色 2×2 块，每个记 3。
  for (let row = 0; row < size - 1; row++) {
    for (let col = 0; col < size - 1; col++) {
      const sum = at(row, col) + at(row, col + 1) + at(row + 1, col) + at(row + 1, col + 1);
      if (sum === 0 || sum === 4) score += 3;
    }
  }
  // N3：行、列中出现 1011101 且一侧跟着 4 个浅色，每处记 40（按 11 位滑动窗口比较）。
  for (let axis = 0; axis < 2; axis++) {
    for (let line = 0; line < size; line++) {
      let window = 0;
      for (let pos = 0; pos < size; pos++) {
        window = ((window << 1) & 0x7ff) | (axis === 0 ? at(line, pos) : at(pos, line));
        if (pos >= 10 && (window === 0x5d0 || window === 0x05d)) score += 40;
      }
    }
  }
  // N4：深色占比偏离 50%，每偏 5% 记 10。
  let dark = 0;
  for (const module of modules) dark += module;
  score += 10 * Math.abs(Math.ceil((dark * 100 / (size * size)) / 5) - 10);
  return score;
}

/**
 * 编码出符号矩阵：{ version, size, mask, modules }，modules 为 size×size 的行优先数组（1 = 深色）。
 * 内容按 UTF-8 以字节模式写入，超过版本 10-M 容量时抛错。
 */
export function buildQr(content) {
  if (typeof content !== 'string' || content.length === 0) throw new Error('二维码内容必须是非空字符串');
  const bytes = Buffer.from(content, 'utf8');
  let version = 1;
  while (version <= MAX_VERSION && bytes.length > versionSpec(version).capacity) version++;
  if (version > MAX_VERSION) {
    throw new Error(
      `二维码内容过长：${bytes.length} 字节，超过版本 ${MAX_VERSION}-M 的容量（${versionSpec(MAX_VERSION).capacity} 字节）`,
    );
  }
  const spec = versionSpec(version);
  const codewords = interleave(encodeData(bytes, spec), spec);
  const size = version * 4 + 17;
  const modules = new Uint8Array(size * size);
  const reserved = new Uint8Array(size * size); // 功能图形：不放数据、不参与掩码
  const set = (row, col, dark) => {
    const index = row * size + col;
    modules[index] = dark ? 1 : 0;
    reserved[index] = 1;
  };

  // 位置探测图形及其 1 模块分隔符（−1…7 的 9×9 区域裁到符号内）。
  for (const [top, left] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const row = top + r;
        const col = left + c;
        if (row < 0 || row >= size || col < 0 || col >= size) continue;
        const inRing = r >= 0 && r <= 6 && c >= 0 && c <= 6 && (r === 0 || r === 6 || c === 0 || c === 6);
        const inCore = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        set(row, col, inRing || inCore);
      }
    }
  }
  // 校正图形：第 6 行、第 6 列深浅交替，从深色开始。
  for (let i = 8; i < size - 8; i++) {
    set(i, 6, i % 2 === 0);
    set(6, i, i % 2 === 0);
  }
  // 对齐图形：跳过与位置探测图形重合的三个角。
  const centers = ALIGNMENT_POSITIONS[version - 1];
  const last = centers.length - 1;
  centers.forEach((centerRow, i) => {
    centers.forEach((centerCol, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
      for (let r = -2; r <= 2; r++) {
        for (let c = -2; c <= 2; c++) {
          set(centerRow + r, centerCol + c, Math.abs(r) === 2 || Math.abs(c) === 2 || (r === 0 && c === 0));
        }
      }
    });
  });
  // 格式信息的 15 位各有两份；先按掩码 0 占位以保留位置，选定掩码后再写真实值。
  const formatCells = [];
  for (let i = 0; i < 15; i++) {
    formatCells.push([i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, 8]);
    formatCells.push([8, i < 8 ? size - i - 1 : i < 9 ? 7 : 14 - i]);
  }
  const writeFormat = (mask) => {
    const bits = bch((EC_LEVEL_M << 3) | mask, FORMAT_GENERATOR) ^ FORMAT_MASK;
    formatCells.forEach(([row, col], i) => set(row, col, Boolean((bits >> (i >> 1)) & 1)));
    set(size - 8, 8, true); // 固定深色模块
  };
  writeFormat(0);
  // 版本信息（版本 ≥ 7）：两份 3×6，分别贴在右上、左下位置探测图形旁。
  if (version >= 7) {
    const bits = bch(version, VERSION_GENERATOR);
    for (let i = 0; i < 18; i++) {
      const row = Math.floor(i / 3);
      const col = (i % 3) + size - 11;
      set(row, col, Boolean((bits >> i) & 1));
      set(col, row, Boolean((bits >> i) & 1));
    }
  }
  // 码字按两列一组、自下而上/自上而下交替蛇形放置，跳过第 6 列与功能图形。
  const totalBits = codewords.length * 8;
  let bitIndex = 0;
  let row = size - 1;
  let step = -1;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (;;) {
      for (const c of [col, col - 1]) {
        const index = row * size + c;
        if (reserved[index]) continue;
        modules[index] = bitIndex < totalBits ? (codewords[bitIndex >> 3] >>> (7 - (bitIndex & 7))) & 1 : 0;
        bitIndex++;
      }
      row += step;
      if (row < 0 || row >= size) {
        row -= step;
        step = -step;
        break;
      }
    }
  }
  // 8 个掩码逐一试算（评估时带上各自的格式信息），取惩罚分最低者。
  const applyMask = (mask) => {
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const index = r * size + c;
        if (!reserved[index] && flips(mask, r, c)) modules[index] ^= 1;
      }
    }
  };
  let bestMask = 0;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    writeFormat(mask);
    applyMask(mask);
    const score = penaltyScore(modules, size);
    applyMask(mask);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
    }
  }
  writeFormat(bestMask);
  applyMask(bestMask);
  return { version, size, mask: bestMask, modules };
}

const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let value = n;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  CRC_TABLE[n] = value;
}

function crc32(...parts) {
  let crc = -1;
  for (const part of parts) {
    for (const byte of part) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBytes.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(typeBytes, data), 8 + data.length);
  return chunk;
}

/** 8 位灰度 PNG：每行一个过滤字节 0 + width 个像素。 */
function encodePng(width, height, raw) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 位深
  header[9] = 0; // 颜色类型：灰度
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * 渲染 PNG（Buffer）：每个模块 scale 个像素（整数，不抗锯齿），四周留 margin 个模块的静区。
 * size 是边长上限，实际边长为 (模块数 + 2×margin)×scale，可小于 size。
 */
export function renderQrPng(content, { size = 480, margin = 2 } = {}) {
  const { size: count, modules } = buildQr(content);
  const scale = Math.max(1, Math.floor(size / (count + margin * 2)));
  const width = (count + margin * 2) * scale;
  const raw = Buffer.alloc((width + 1) * width, 255);
  for (let y = 0; y < width; y++) {
    const row = Math.floor(y / scale) - margin;
    const offset = y * (width + 1);
    raw[offset] = 0;
    for (let x = 0; x < width; x++) {
      const col = Math.floor(x / scale) - margin;
      if (row >= 0 && row < count && col >= 0 && col < count && modules[row * count + col]) raw[offset + 1 + x] = 0;
    }
  }
  return encodePng(width, width, raw);
}

/**
 * 渲染终端二维码：每个字符格表示上下两个模块（█ ▀ ▄ 或空格），白底黑字，四周留 1 模块静区。
 * 每行以 ESC[47m ESC[30m 起始、ESC[0m 结束，与常见终端二维码的输出习惯一致。
 */
export function renderQrTerminal(content) {
  const { size, modules } = buildQr(content);
  const dark = (row, col) => row >= 0 && row < size && col >= 0 && col < size && modules[row * size + col] === 1;
  const lineSetup = '\x1b[47m\x1b[30m';
  const reset = '\x1b[0m';
  let output = lineSetup;
  for (let row = -1; row < size + 1; row += 2) {
    for (let col = -1; col <= size; col++) {
      output += dark(row, col) ? (dark(row + 1, col) ? '█' : '▀') : dark(row + 1, col) ? '▄' : ' ';
    }
    output += reset + '\n' + lineSetup;
  }
  return output + reset;
}
