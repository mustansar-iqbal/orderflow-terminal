/** Pure moving-average primitives. Output arrays align 1:1 with input; warm-up slots are NaN. */

export const sma = (v: number[], n: number): number[] => {
  const out = new Array<number>(v.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < v.length; i++) {
    sum += v[i];
    if (i >= n) sum -= v[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
};

export const ema = (v: number[], n: number): number[] => {
  const out = new Array<number>(v.length).fill(NaN);
  const k = 2 / (n + 1);
  let prev = NaN;
  for (let i = 0; i < v.length; i++) {
    if (i === n - 1) prev = v.slice(0, n).reduce((a, b) => a + b, 0) / n;
    else if (i >= n) prev = v[i] * k + prev * (1 - k);
    else continue;
    out[i] = prev;
  }
  return out;
};

export const wma = (v: number[], n: number): number[] => {
  const out = new Array<number>(v.length).fill(NaN);
  const denom = (n * (n + 1)) / 2;
  for (let i = n - 1; i < v.length; i++) {
    let s = 0;
    for (let j = 0; j < n; j++) s += v[i - n + 1 + j] * (j + 1);
    out[i] = s / denom;
  }
  return out;
};
