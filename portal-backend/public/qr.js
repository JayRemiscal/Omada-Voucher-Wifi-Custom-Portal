// Zero-dependency ISO/IEC 18004 QR Code SVG generator (Byte mode, EC Level M, Versions 1-5)
(function (root) {
  // GF(256) exp/log tables with primitive polynomial 0x11D
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const buf = new Uint8Array(data.length + ecCount);
    buf.set(data);
    for (let i = 0; i < data.length; i++) {
      const coef = buf[i];
      if (coef !== 0) {
        for (let j = 0; j < gen.length; j++) {
          buf[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return Array.from(buf.slice(data.length));
  }

  // ISO/IEC 18004 Table 9 specs for Error Correction Level M (00)
  const VERSIONS = [
    { v: 1, size: 21, totalData: 16, blocks: 1, dataPerBlock: 16, ecPerBlock: 10, align: [] },
    { v: 2, size: 25, totalData: 28, blocks: 1, dataPerBlock: 28, ecPerBlock: 16, align: [6, 18] },
    { v: 3, size: 29, totalData: 44, blocks: 1, dataPerBlock: 44, ecPerBlock: 26, align: [6, 22] },
    { v: 4, size: 33, totalData: 64, blocks: 2, dataPerBlock: 32, ecPerBlock: 18, align: [6, 26] },
    { v: 5, size: 37, totalData: 86, blocks: 2, dataPerBlock: 43, ecPerBlock: 24, align: [6, 30] }
  ];

  function encodeBytesToCodewords(text) {
    const bytes = new TextEncoder().encode(text);
    const spec = VERSIONS.find((s) => bytes.length <= s.totalData - 2);
    if (!spec) throw new Error('QR text exceeds max supported length (84 bytes)');

    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };

    // Byte mode indicator (0100) + 8-bit character count + payload bytes
    pushBits(0b0100, 4);
    pushBits(bytes.length, 8);
    for (const b of bytes) pushBits(b, 8);

    const maxBits = spec.totalData * 8;
    const term = Math.min(4, maxBits - bits.length);
    pushBits(0, term);
    while (bits.length % 8 !== 0) bits.push(0);

    const data = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
      data.push(byte);
    }

    const padBytes = [0xec, 0x11];
    let p = 0;
    while (data.length < spec.totalData) {
      data.push(padBytes[p % 2]);
      p++;
    }

    // Split into RS blocks & interleave
    const dataBlocks = [];
    const ecBlocks = [];
    for (let b = 0; b < spec.blocks; b++) {
      const slice = data.slice(b * spec.dataPerBlock, (b + 1) * spec.dataPerBlock);
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
    }

    const codewords = [];
    for (let i = 0; i < spec.dataPerBlock; i++) {
      for (let b = 0; b < spec.blocks; b++) codewords.push(dataBlocks[b][i]);
    }
    for (let i = 0; i < spec.ecPerBlock; i++) {
      for (let b = 0; b < spec.blocks; b++) codewords.push(ecBlocks[b][i]);
    }

    return { spec, codewords };
  }

  function formatBits(mask) {
    // EC Level M = 00
    const data = (0b00 << 3) | (mask & 7);
    let rem = data << 10;
    for (let i = 14; i >= 10; i--) {
      if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function maskFn(mask, r, c) {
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

  function buildMatrix(text) {
    const { spec, codewords } = encodeBytesToCodewords(text);
    const n = spec.size;
    const mat = Array.from({ length: n }, () => new Uint8Array(n));
    const reserved = Array.from({ length: n }, () => new Uint8Array(n));

    const setFunc = (r, c, val) => {
      if (r < 0 || c < 0 || r >= n || c >= n) return;
      mat[r][c] = val ? 1 : 0;
      reserved[r][c] = 1;
    };

    const drawFinder = (top, left) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = top + dr;
          const c = left + dc;
          if (r < 0 || c < 0 || r >= n || c >= n) continue;
          const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const dark =
            inOuter &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setFunc(r, c, dark);
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, n - 7);
    drawFinder(n - 7, 0);

    // Alignment patterns
    for (const r of spec.align) {
      for (const c of spec.align) {
        if (reserved[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setFunc(r + dr, c + dc, dark);
          }
        }
      }
    }

    // Timing patterns
    for (let i = 8; i < n - 8; i++) {
      if (!reserved[6][i]) setFunc(6, i, i % 2 === 0);
      if (!reserved[i][6]) setFunc(i, 6, i % 2 === 0);
    }

    // Reserve format information cells + dark module
    for (let i = 0; i <= 8; i++) {
      if (!reserved[8][i]) setFunc(8, i, 0);
      if (!reserved[i][8]) setFunc(i, 8, 0);
    }
    for (let i = n - 8; i < n; i++) {
      if (!reserved[8][i]) setFunc(8, i, 0);
      if (!reserved[i][8]) setFunc(i, 8, 0);
    }
    setFunc(n - 8, 8, 1);

    // Place data + EC bits in standard upward/downward zigzag columns
    const stream = [];
    for (const cw of codewords) {
      for (let b = 7; b >= 0; b--) stream.push((cw >> b) & 1);
    }
    let bitIdx = 0;
    let upward = true;
    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5; // skip vertical timing column
      for (let step = 0; step < n; step++) {
        const r = upward ? n - 1 - step : step;
        for (let k = 0; k < 2; k++) {
          const c = right - k;
          if (!reserved[r][c]) {
            mat[r][c] = bitIdx < stream.length ? stream[bitIdx++] : 0;
          }
        }
      }
      upward = !upward;
    }

    const applyFormat = (grid, mask) => {
      const f = formatBits(mask);
      const bit = (i) => (f >> i) & 1;
      // Top-left horizontal & vertical
      const coords1 = [
        [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
        [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
      ];
      // Split between bottom-left vertical & top-right horizontal
      const coords2 = [
        [n - 1, 8], [n - 2, 8], [n - 3, 8], [n - 4, 8], [n - 5, 8], [n - 6, 8], [n - 7, 8],
        [8, n - 8], [8, n - 7], [8, n - 6], [8, n - 5], [8, n - 4], [8, n - 3], [8, n - 2], [8, n - 1]
      ];
      for (let i = 0; i < 15; i++) {
        const v = bit(14 - i);
        grid[coords1[i][0]][coords1[i][1]] = v;
        grid[coords2[i][0]][coords2[i][1]] = v;
      }
    };

    const penalty = (grid) => {
      let score = 0;
      for (let r = 0; r < n; r++) {
        let run = 1;
        for (let c = 1; c < n; c++) {
          if (grid[r][c] === grid[r][c - 1]) run++;
          else { if (run >= 5) score += 3 + (run - 5); run = 1; }
        }
        if (run >= 5) score += 3 + (run - 5);
      }
      for (let c = 0; c < n; c++) {
        let run = 1;
        for (let r = 1; r < n; r++) {
          if (grid[r][c] === grid[r - 1][c]) run++;
          else { if (run >= 5) score += 3 + (run - 5); run = 1; }
        }
        if (run >= 5) score += 3 + (run - 5);
      }
      for (let r = 0; r < n - 1; r++) {
        for (let c = 0; c < n - 1; c++) {
          const v = grid[r][c];
          if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
        }
      }
      return score;
    };

    let bestGrid = null;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const g = mat.map((row) => Uint8Array.from(row));
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (!reserved[r][c] && maskFn(mask, r, c)) g[r][c] ^= 1;
        }
      }
      applyFormat(g, mask);
      const sc = penalty(g);
      if (sc < bestScore) {
        bestScore = sc;
        bestGrid = g;
      }
    }

    return { size: n, grid: bestGrid };
  }

  function toSvg(text, { pixelSize = 240, quietZone = 4, fg = '#0f172a', bg = '#ffffff' } = {}) {
    const { size, grid } = buildMatrix(text);
    const total = size + quietZone * 2;
    const parts = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (grid[r][c]) {
          parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${pixelSize}" height="${pixelSize}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${bg}"/><path d="${parts.join('')}" fill="${fg}"/></svg>`;
  }

  const api = { buildMatrix, toSvg };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KendraQR = api;
})(typeof window !== 'undefined' ? window : globalThis);
