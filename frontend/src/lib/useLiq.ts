import { useMemo } from "react";
import { useStore } from "../store";
import { Cluster, detectClusters, Liq } from "./liq";

/** Selected-symbol events (liqs is a bounded array that only changes on 250 ms batches). */
export function useSymbolLiqs(): Liq[] {
  const liqs = useStore((s) => s.liqs), symbol = useStore((s) => s.symbol);
  return useMemo(() => liqs.filter((x) => x.symbol === symbol), [liqs, symbol]);
}

/** Cluster detection shared by the Clusters tab and chart overlay (memoised: computed once per batch, not per consumer). */
let memo: { liqs: Liq[]; cfg: unknown; symbol: string; out: Cluster[] } | null = null;
export function useLiqClusters(): Cluster[] {
  const liqs = useStore((s) => s.liqs), cfg = useStore((s) => s.liqCluster), symbol = useStore((s) => s.symbol);
  return useMemo(() => {
    if (memo && memo.liqs === liqs && memo.cfg === cfg && memo.symbol === symbol) return memo.out;
    const out = detectClusters(liqs.filter((x) => x.symbol === symbol), cfg);
    memo = { liqs, cfg, symbol, out };
    return out;
  }, [liqs, cfg, symbol]);
}
