import { Badge, Card, Empty, Notice, num, Stat } from "../components/ui";
import OrderBook from "../components/OrderBook";
import ErrorBoundary from "../components/ErrorBoundary";
import { cumulativeDepth, depthPath } from "../lib/depth";
import { useNow } from "../lib/feedStatus";
import { useStore } from "../store";

const W = 640, H = 260, PAD = 8;

function Depth() {
  const book = useStore((s) => s.book);
  if (!book) return <Empty>No live book yet.</Empty>;
  const bids = cumulativeDepth(book.bids), asks = cumulativeDepth(book.asks);
  if (!bids.length || !asks.length) return <Empty>One side of the book is empty: depth cannot be drawn.</Empty>;
  const lo = bids[bids.length - 1].price, hi = asks[asks.length - 1].price, max = Math.max(bids[bids.length - 1].cum, asks[asks.length - 1].cum);
  const x = (p: number) => PAD + ((p - lo) / (hi - lo || 1)) * (W - 2 * PAD), y = (c: number) => H - PAD - (c / max) * (H - 2 * PAD);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-64" role="img" aria-label={`Cumulative depth: ${bids.length} bid and ${asks.length} ask levels`}>
      <path d={`${depthPath(bids, x, y)}L${x(lo)},${y(0)}Z`} fill="rgba(14,203,129,.25)" stroke="#0ecb81" /><path d={`${depthPath(asks, x, y)}L${x(hi)},${y(0)}Z`} fill="rgba(246,70,93,.25)" stroke="#f6465d" />
      <line x1={x((bids[0].price + asks[0].price) / 2)} x2={x((bids[0].price + asks[0].price) / 2)} y1={PAD} y2={H - PAD} stroke="#848e9c" strokeDasharray="3 3" />
      <text x={PAD} y={H - 1} fill="#848e9c" fontSize="10">{lo}</text><text x={W - PAD} y={H - 1} fill="#848e9c" fontSize="10" textAnchor="end">{hi}</text>
    </svg>);
}

export default function OrderBookPage() {
  const { symbol, book, ws } = useStore(), state = useStore((s) => s.status?.book_state), now = useNow(1000);
  const age = book ? now - book.ts : null, bq = book?.bids.reduce((a, r) => a + r[1], 0) ?? 0, aq = book?.asks.reduce((a, r) => a + r[1], 0) ?? 0;
  return (
    <div className="h-full flex flex-col md:flex-row min-h-0">
      <aside className="md:w-[420px] shrink-0 h-96 md:h-auto border-b md:border-b-0 md:border-r border-line bg-panel min-h-0"><ErrorBoundary label="Order Book"><OrderBook /></ErrorBoundary></aside>
      <div className="flex-1 min-w-0 overflow-auto p-3 flex flex-col gap-3">
        <div className="flex items-center gap-2"><h1 className="text-lg font-semibold">Order Book · {symbol}</h1><Badge tone="info" title="The terminal keeps only the current ladder; there is no order-book history anywhere in this system.">live only · no history</Badge></div>
        {ws !== "open" && <Notice tone="bad">Backend WebSocket is {ws}: the numbers below are the last received book, not current.</Notice>}
        <Card title="Summary"><div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Stat label="Spread" value={book ? book.spread : "—"} /><Stat label="Imbalance (top 10)" value={book?.imbalance == null ? "—" : `${(book.imbalance * 100).toFixed(0)}%`} sub="bid share of top-10 size" />
          <Stat label="Σ bid qty / Σ ask qty" value={book ? `${num(bq, 2)} / ${num(aq, 2)}` : "—"} sub="levels in the message only" />
          <Stat label="Freshness" value={age === null ? "—" : `${(age / 1000).toFixed(1)}s`} tone={age !== null && age > 5000 ? "text-amber-400" : undefined} sub={state ? `book state: ${state}` : undefined} />
        </div></Card>
        <Card title="Cumulative depth (live snapshot of the ladder)"><Depth /><p className="text-[11px] text-slate-500">Each step is the running total of resting size outward from the best price (aggregate per price level, not individual orders).</p></Card>
      </div>
    </div>
  );
}
