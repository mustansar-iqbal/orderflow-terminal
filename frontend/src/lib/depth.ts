/** Cumulative depth from one live book message (`[price, qty]` rows, best level first). Pure; no data is added or smoothed. */
export interface DepthPoint { price: number; cum: number }
export const cumulativeDepth = (rows: readonly number[][]): DepthPoint[] => {
  let cum = 0;
  return rows.filter((r) => Number.isFinite(r[0]) && Number.isFinite(r[1]) && r[1] > 0).map(([price, qty]) => ({ price, cum: (cum += qty) }));
};

/** SVG step-path for one side: x = price, y = cumulative qty. Returns null when there is nothing to draw. */
export function depthPath(pts: DepthPoint[], x: (p: number) => number, y: (c: number) => number): string | null {
  if (!pts.length) return null;
  let d = `M${x(pts[0].price)},${y(0)}`;
  pts.forEach((p, i) => { d += `L${x(p.price)},${y(i ? pts[i - 1].cum : 0)}L${x(p.price)},${y(p.cum)}`; });
  return d;
}
