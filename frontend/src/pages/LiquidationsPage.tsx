import ErrorBoundary from "../components/ErrorBoundary";
import Liquidations from "../components/Liquidations";
import { Notice } from "../components/ui";
import { useStore } from "../store";

export default function LiquidationsPage() {
  const { symbol, liqDiag: d } = useStore();
  return (
    <div className="h-full flex flex-col min-h-0">
      <div className="shrink-0 px-3 py-2 border-b border-line bg-panel flex flex-col gap-2">
        <h1 className="text-base font-semibold">Liquidations <span className="text-slate-500 font-normal text-xs">(selected symbol {symbol}; use “All” scope for every symbol)</span></h1>
        <Notice>Observed events only: Binance pushes at most one liquidation per symbol per second, and this terminal keeps a bounded in-memory window ({d ? `${d.stored} stored of max ${d.max_history}` : "stats unavailable"}). These are <b>not exchange-wide totals</b> and are <b>informational context only, never reliable directional evidence</b>. A missing total stays unavailable (—), never 0.</Notice>
      </div>
      <div className="flex-1 min-h-0"><ErrorBoundary label="Liquidations"><Liquidations /></ErrorBoundary></div>
    </div>
  );
}
