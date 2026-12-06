"""Incremental indicators: each `update(x)` consumes one CLOSED candle value, so a strategy can never see a future bar. Wilder smoothing for RSI/ATR."""
from __future__ import annotations


class EMA:
    def __init__(self, n: int):
        self.n, self.k, self.value, self._seed = n, 2 / (n + 1), None, []

    def update(self, x: float) -> float | None:
        if self.value is None:
            self._seed.append(x)
            if len(self._seed) == self.n:
                self.value = sum(self._seed) / self.n  # SMA seed, standard
        else:
            self.value += self.k * (x - self.value)
        return self.value


class RSI:
    def __init__(self, n: int):
        self.n, self.prev, self.ag, self.al, self._g, self._l, self.value = n, None, None, None, [], [], None

    def update(self, close: float) -> float | None:
        if self.prev is not None:
            d = close - self.prev
            g, l = max(d, 0.0), max(-d, 0.0)
            if self.ag is None:
                self._g.append(g)
                self._l.append(l)
                if len(self._g) == self.n:
                    self.ag, self.al = sum(self._g) / self.n, sum(self._l) / self.n
            else:
                self.ag = (self.ag * (self.n - 1) + g) / self.n
                self.al = (self.al * (self.n - 1) + l) / self.n
            if self.ag is not None:
                self.value = 100.0 if self.al == 0 else 100 - 100 / (1 + self.ag / self.al)
        self.prev = close
        return self.value


class ATR:
    def __init__(self, n: int):
        self.n, self.prev_close, self.value, self._tr = n, None, None, []

    def update(self, h: float, l: float, c: float) -> float | None:
        tr = h - l if self.prev_close is None else max(h - l, abs(h - self.prev_close), abs(l - self.prev_close))
        self.prev_close = c
        if self.value is None:
            self._tr.append(tr)
            if len(self._tr) == self.n:
                self.value = sum(self._tr) / self.n
        else:
            self.value = (self.value * (self.n - 1) + tr) / self.n
        return self.value


class SMA:
    def __init__(self, n: int):
        self.n, self.buf, self.sum, self.value = n, [], 0.0, None

    def update(self, x: float) -> float | None:
        self.buf.append(x)
        self.sum += x
        if len(self.buf) > self.n:
            self.sum -= self.buf.pop(0)
        self.value = self.sum / self.n if len(self.buf) == self.n else None
        return self.value


class MACD:
    """MACD line = EMA(fast) - EMA(slow); signal = EMA(signal) of the line; hist = line - signal. value = (macd, signal, hist) or None until all are defined."""

    def __init__(self, fast: int = 12, slow: int = 26, signal: int = 9):
        self.f, self.s, self.sig, self.value = EMA(fast), EMA(slow), EMA(signal), None

    def update(self, x: float):
        f, s = self.f.update(x), self.s.update(x)
        if f is None or s is None:
            return self.value
        m = f - s
        g = self.sig.update(m)
        self.value = None if g is None else (m, g, m - g)
        return self.value


class Bollinger:
    """value = (middle SMA, upper, lower) with population stdev, the TradingView convention."""

    def __init__(self, n: int = 20, mult: float = 2.0):
        self.n, self.mult, self.buf, self.value = n, mult, [], None

    def update(self, x: float):
        self.buf.append(x)
        if len(self.buf) > self.n:
            self.buf.pop(0)
        if len(self.buf) < self.n:
            return None
        m = sum(self.buf) / self.n
        sd = (sum((v - m) ** 2 for v in self.buf) / self.n) ** 0.5
        self.value = (m, m + self.mult * sd, m - self.mult * sd)
        return self.value
