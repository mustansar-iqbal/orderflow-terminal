export interface LabelBox { id: string; x: number; y: number; w: number; h: number; pri: number }

/** Greedy label declutter: highest `pri` first, a label is kept only if its (padded) box overlaps no kept label and fewer than `max` are kept.
 *  Dropped labels are returned so the caller can say "+N hidden" and offer them on hover; the markers/lines themselves are never dropped. */
export function placeLabels(items: readonly LabelBox[], max: number, pad = 2): { shown: Set<string>; hidden: LabelBox[] } {
  const kept: LabelBox[] = [], hidden: LabelBox[] = [];
  const hit = (a: LabelBox, b: LabelBox) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
  for (const it of [...items].sort((a, b) => b.pri - a.pri)) (kept.length < max && !kept.some((k) => hit(it, k)) ? kept : hidden).push(it);
  return { shown: new Set(kept.map((k) => k.id)), hidden };
}
