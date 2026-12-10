/** Shared jsdom helpers for component tests (import from a file with a `// @vitest-environment jsdom` docblock). Lives outside src/ so it is not part of the coverage target. */
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi, type Mock } from "vitest";

/** The 2D context with every method typed as a spy (so `.mock` / `.mockClear()` type-check); properties keep their canvas types. */
export type Ctx = { [K in keyof CanvasRenderingContext2D]: CanvasRenderingContext2D[K] extends (...a: infer A) => infer R ? Mock<(...a: A) => R> : CanvasRenderingContext2D[K] };

/** Recording 2D context: any method is a spy, properties are plain assignments. */
export function fakeCtx(): Ctx {
  const store: Record<string, unknown> = {
    measureText: vi.fn((t: string) => ({ width: t.length * 6 })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    getLineDash: vi.fn(() => []),
  };
  return new Proxy(store, {
    get: (t, p: string) => (p in t ? t[p] : (t[p] = vi.fn())),
    set: (t, p: string, v) => { t[p] = v; return true; },
  }) as unknown as Ctx;
}

/** Make every canvas hand out one shared fake context and give jsdom the browser APIs it lacks. Returns the context. */
export function installCanvas(): Ctx {
  const ctx = fakeCtx();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx as unknown as CanvasRenderingContext2D);
  return ctx;
}

export class FakeResizeObserver {
  static all: FakeResizeObserver[] = [];
  observed: Element[] = [];
  constructor(public cb: ResizeObserverCallback) { FakeResizeObserver.all.push(this); }
  observe(el: Element) { this.observed.push(el); }
  unobserve() {}
  disconnect() { this.observed = []; }
  fire() { this.cb([], this as unknown as ResizeObserver); }
  static fireAll() { FakeResizeObserver.all.forEach((r) => r.fire()); }
}

/** Fix element sizes (jsdom lays nothing out). */
export function sizeAll(w: number, h: number): void {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(w);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(h);
}

/** jsdom has no PointerEvent: build one from MouseEvent so pointer handlers receive button/clientX/pointerId. */
export function pointer(type: string, init: MouseEventInit & { pointerId?: number } = {}): MouseEvent {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(e, "pointerId", { value: init.pointerId ?? 1 });
  return e;
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  FakeResizeObserver.all = [];
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
