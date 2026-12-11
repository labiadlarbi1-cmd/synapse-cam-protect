/**
 * Générateur QR Code 100 % autonome hors-ligne (Byte mode, ECC-L, versions 1 à 12).
 * Aucune dépendance externe, rendu SVG net haute précision.
 */
window.SynapseQR = (() => {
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
    return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
  }

  function rsGenPoly(ecLen) {
    let p = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(p.length + 1).fill(0);
      for (let j = 0; j < p.length; j++) {
        next[j] ^= p[j];
        next[j + 1] ^= gfMul(p[j], EXP[i]);
      }
      p = next;
    }
    return p;
  }

  function rsEncode(data, ecLen) {
    const gen = rsGenPoly(ecLen);
    const buf = new Uint8Array(data.length + ecLen);
    buf.set(data);
    for (let i = 0; i < data.length; i++) {
      const coef = buf[i];
      if (coef !== 0) {
        for (let j = 0; j < gen.length; j++) {
          buf[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return buf.slice(data.length);
  }

  // [version, totalCodewords, ecPerBlock, numBlocks, alignCenters]
  const VERSIONS = [
    null,
    [1, 26, 7, 1, []],
    [2, 44, 10, 1, [6, 18]],
    [3, 70, 15, 1, [6, 22]],
    [4, 100, 20, 1, [6, 26]],
    [5, 134, 26, 1, [6, 30]],
    [6, 172, 18, 2, [6, 34]],
    [7, 196, 20, 2, [6, 22, 38]],
    [8, 242, 24, 2, [6, 24, 42]],
    [9, 292, 30, 2, [6, 26, 46]],
    [10, 346, 18, 4, [6, 28, 50]],
    [11, 404, 20, 4, [6, 30, 54]],
    [12, 466, 24, 4, [6, 32, 58]],
  ];

  function encode(text) {
    const bytes = new TextEncoder().encode(String(text || ""));
    let verInfo = null;
    for (let v = 1; v < VERSIONS.length; v++) {
      const info = VERSIONS[v];
      const dataCap = info[1] - info[2] * info[3];
      const headerBytes = v >= 10 ? 3 : 2;
      if (bytes.length + headerBytes <= dataCap) { verInfo = info; break; }
    }
    if (!verInfo) verInfo = VERSIONS[VERSIONS.length - 1];
    const [ver, totalCw, ecPerBlk, numBlks, align] = verInfo;
    const dataCw = totalCw - ecPerBlk * numBlks;

    // Bit buffer
    const bits = [];
    const pushBits = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    pushBits(0b0100, 4); // Byte mode
    const lenBits = ver >= 10 ? 16 : 8;
    const maxBytes = dataCw - (ver >= 10 ? 3 : 2);
    const payload = bytes.slice(0, Math.max(0, maxBytes));
    pushBits(payload.length, lenBits);
    for (const b of payload) pushBits(b, 8);
    pushBits(0, Math.min(4, dataCw * 8 - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);

    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let v = 0;
      for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      codewords.push(v);
    }
    const padBytes = [0xec, 0x11];
    let pIdx = 0;
    while (codewords.length < dataCw) codewords.push(padBytes[pIdx++ & 1]);

    // Split blocks & compute RS ECC
    const shortLen = Math.floor(dataCw / numBlks);
    const numLong = dataCw % numBlks;
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (let b = 0; b < numBlks; b++) {
      const blen = shortLen + (b >= numBlks - numLong ? 1 : 0);
      const blk = Uint8Array.from(codewords.slice(offset, offset + blen));
      offset += blen;
      dataBlocks.push(blk);
      ecBlocks.push(rsEncode(blk, ecPerBlk));
    }

    const interleaved = [];
    const maxDataLen = shortLen + (numLong > 0 ? 1 : 0);
    for (let i = 0; i < maxDataLen; i++) {
      for (let b = 0; b < numBlks; b++) if (i < dataBlocks[b].length) interleaved.push(dataBlocks[b][i]);
    }
    for (let i = 0; i < ecPerBlk; i++) {
      for (let b = 0; b < numBlks; b++) interleaved.push(ecBlocks[b][i]);
    }

    const size = ver * 4 + 17;
    const mat = Array.from({ length: size }, () => new Int8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    const setMod = (r, c, dark, func = true) => {
      if (r < 0 || c < 0 || r >= size || c >= size) return;
      mat[r][c] = dark ? 1 : 0;
      if (func) isFunc[r][c] = 1;
    };

    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || c < 0 || r >= size || c >= size) continue;
          const dark = (dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6) &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setMod(r, c, dark, true);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    for (let i = 8; i < size - 8; i++) {
      setMod(6, i, i % 2 === 0, true);
      setMod(i, 6, i % 2 === 0, true);
    }

    // Alignment patterns
    for (const r of align) {
      for (const c of align) {
        if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setMod(r + dr, c + dc, dark, true);
          }
        }
      }
    }

    // Reserve format & dark module (SANS écraser la ligne de timing à l'index 6 !)
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        setMod(8, i, false, true);
        setMod(i, 8, false, true);
      }
    }
    for (let i = 0; i < 8; i++) { setMod(8, size - 1 - i, false, true); setMod(size - 1 - i, 8, false, true); }
    setMod(size - 8, 8, true, true);

    // Version info for ver >= 7 (BCH 18,6 corrigé ISO-18004)
    if (ver >= 7) {
      let rem = ver << 12;
      for (let i = 5; i >= 0; i--) {
        if ((rem >>> (i + 12)) & 1) rem ^= (0x1f25 << i);
      }
      const vbits = (ver << 12) | (rem & 0xfff);
      for (let i = 0; i < 18; i++) {
        const bit = ((vbits >>> i) & 1) !== 0;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setMod(a, b, bit, true);
        setMod(b, a, bit, true);
      }
    }

    // Place data bits with mask 0 ((r + c) % 2 === 0)
    const allBits = [];
    for (const cw of interleaved) for (let i = 7; i >= 0; i--) allBits.push((cw >>> i) & 1);
    let bitIdx = 0;
    let upward = true;
    for (let col = size - 1; col >= 1; col -= 2) {
      if (col === 6) col = 5;
      for (let step = 0; step < size; step++) {
        const r = upward ? (size - 1 - step) : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = col - dx;
          if (!isFunc[r][c]) {
            const bit = bitIdx < allBits.length ? allBits[bitIdx++] : 0;
            const masked = ((r + c) % 2 === 0) ? (bit ^ 1) : bit;
            mat[r][c] = masked;
          }
        }
      }
      upward = !upward;
    }

    // Format info for ECC-L (01) + Mask 0 (000) -> 0b01000 = 8 -> BCH + mask 0x5412 = 0x77c4
    const fmt = 0x77c4;
    for (let i = 0; i <= 5; i++) setMod(8, i, ((fmt >>> (14 - i)) & 1) !== 0, true);
    setMod(8, 7, ((fmt >>> 8) & 1) !== 0, true);
    setMod(8, 8, ((fmt >>> 7) & 1) !== 0, true);
    setMod(7, 8, ((fmt >>> 6) & 1) !== 0, true);
    for (let i = 0; i < 6; i++) setMod(5 - i, 8, ((fmt >>> (5 - i)) & 1) !== 0, true);
    for (let i = 0; i < 7; i++) setMod(size - 1 - i, 8, ((fmt >>> (14 - i)) & 1) !== 0, true);
    for (let i = 0; i < 8; i++) setMod(8, size - 8 + i, ((fmt >>> (7 - i)) & 1) !== 0, true);

    return { size, mat };
  }

  function toSvg(text, px = 210) {
    const { size, mat } = encode(text);
    const pad = 4;
    const total = size + pad * 2;
    let rects = "";
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (mat[r][c]) rects += `<rect x="${c + pad}" y="${r + pad}" width="1" height="1"/>`;
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${px}" height="${px}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><g fill="#050d14">${rects}</g></svg>`;
  }

  return { toSvg };
})();
