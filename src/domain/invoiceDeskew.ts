/** Conservative projection-profile estimate. Zero means do not rotate (not proof of an upright page). */
export function estimateSkew(gray: Float32Array, w: number, h: number): number {
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 2 || h < 2 || w * h !== gray.length) return 0;
  const s = Math.max(1, Math.round(Math.max(w, h) / 1000));
  const sw = Math.floor(w / s), sh = Math.floor(h / s);
  if (sw < 2 || sh < 2) return 0;
  let sum = 0;
  const small = new Float32Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const v = gray[(y * s) * w + x * s]!;
    if (!Number.isFinite(v) || v < 0 || v > 255) return 0;
    small[y * sw + x] = v; sum += v;
  }
  const thr = (sum / small.length) * 0.6;
  const xs: number[] = [], ys: number[] = [];
  let minX = sw, maxX = -1, minY = sh, maxY = -1;
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) if (small[y * sw + x]! < thr) {
    xs.push(x); ys.push(y);
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  // Sparse, flat, or almost fully dark images do not establish a useful text baseline.
  if (xs.length < 64 || xs.length > small.length * 0.6 || maxX - minX < Math.max(20, sw * 0.08) || maxY - minY < 8) return 0;
  const score = (deg: number) => {
    const a = deg * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
    const bins = new Float64Array(sh + 2 * sw);
    for (let i = 0; i < xs.length; i++) {
      const j = Math.round(ys[i]! * c - xs[i]! * sn) + sw;
      bins[j] = (bins[j] ?? 0) + 1;
    }
    let e = 0;
    for (const b of bins) e += b * b;
    return e;
  };
  const upright = score(0);
  let best = 0, bestE = upright;
  const consider = (d: number) => {
    const e = score(d);
    if (e > bestE || (e === bestE && Math.abs(d) < Math.abs(best))) { bestE = e; best = d; }
  };
  for (let i = -40; i <= 40; i++) consider(i / 5);
  const coarse = Math.round(best * 50);
  for (let i = Math.max(-400, coarse - 10); i <= Math.min(400, coarse + 10); i++) consider(i / 50);
  // Require a material improvement over no rotation. A maximum within one coarse step of the search boundary
  // is not evidence that the true angle lies inside the supported range.
  if (Math.abs(best) >= 7.8 || bestE < upright * 1.03 || Math.abs(best) < 0.1) return 0;
  return best;
}
