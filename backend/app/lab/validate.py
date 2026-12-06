"""Script policy: static validation (AST) + the restricted namespace user code executes in.

This is DEFENCE IN DEPTH inside the isolated worker process, not a proof of containment: a pure-Python sandbox can never be airtight.
Real isolation comes from the worker process (rlimits, wall/CPU/memory watchdog, scrubbed env, temp cwd, no network modules, kill on cancel) - see runner.py.
For untrusted multi-tenant use, additionally run the backend in a container.
"""
from __future__ import annotations

import ast
import builtins
import math
from types import SimpleNamespace

from .sdk import Strategy

ALLOWED_IMPORTS = ("math", "statistics", "collections", "itertools", "functools", "dataclasses", "datetime", "typing", "lab")
BAD_NAMES = {"eval", "exec", "compile", "open", "input", "__import__", "getattr", "setattr", "delattr", "globals", "locals", "vars", "dir", "breakpoint",
             "help", "exit", "quit", "type", "memoryview"}
BAD_ATTRS = {"gi_frame", "gi_code", "gi_yieldfrom", "cr_frame", "cr_code", "cr_await", "ag_frame", "ag_code", "f_globals", "f_locals", "f_builtins",
             "f_back", "f_code", "tb_frame", "tb_next", "func_globals", "mro"}
SAFE_BUILTINS = ("abs all any bool dict divmod enumerate filter float frozenset int isinstance issubclass iter len list map max min next object pow "
                 "range repr reversed round set slice sorted str sum tuple zip property staticmethod classmethod super hasattr callable chr ord hash "
                 "True False None NotImplemented Exception ValueError TypeError KeyError IndexError ZeroDivisionError ArithmeticError AttributeError "
                 "RuntimeError OverflowError AssertionError NotImplementedError StopIteration ImportError").split()


def _diag(node, msg: str, sev: str = "error") -> dict:
    return {"line": getattr(node, "lineno", 1), "col": getattr(node, "col_offset", 0) + 1, "end_line": getattr(node, "end_lineno", None) or getattr(node, "lineno", 1),
            "end_col": (getattr(node, "end_col_offset", None) or getattr(node, "col_offset", 0) + 1) + 1, "message": msg, "severity": sev}


def _is_strategy_base(b) -> bool:
    return (isinstance(b, ast.Name) and b.id == "Strategy") or (isinstance(b, ast.Attribute) and b.attr == "Strategy")


def validate(source: str) -> dict:
    """-> {ok, diagnostics[{line,col,end_line,end_col,message,severity}], class_name, params}. Never executes the script."""
    if len(source) > 200_000:
        return {"ok": False, "diagnostics": [{"line": 1, "col": 1, "end_line": 1, "end_col": 1, "message": "script larger than 200 kB", "severity": "error"}], "class_name": None, "params": {}}
    try:
        tree = ast.parse(source, "<strategy>")
    except SyntaxError as e:
        n = SimpleNamespace(lineno=e.lineno or 1, col_offset=(e.offset or 1) - 1, end_lineno=e.end_lineno, end_col_offset=(e.end_offset or 0) - 1 if e.end_offset else None)
        return {"ok": False, "diagnostics": [_diag(n, f"SyntaxError: {e.msg}")], "class_name": None, "params": {}}
    ds: list[dict] = []
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            for a in n.names:
                if a.name not in ALLOWED_IMPORTS:
                    ds.append(_diag(n, f"import {a.name!r} is not allowed (allowed: {', '.join(ALLOWED_IMPORTS)}; only whole modules, no submodules)"))
        elif isinstance(n, ast.ImportFrom):
            if n.level or n.module not in ALLOWED_IMPORTS or any(a.name == "*" for a in n.names):
                ds.append(_diag(n, f"import from {'.' * n.level}{n.module or ''} is not allowed (allowed: {', '.join(ALLOWED_IMPORTS)}; no star imports)"))
        elif isinstance(n, ast.Attribute) and (n.attr.startswith("__") or n.attr in BAD_ATTRS):
            ds.append(_diag(n, f"access to attribute {n.attr!r} is not allowed"))
        elif isinstance(n, ast.Name) and (n.id in BAD_NAMES or (n.id.startswith("__") and n.id.endswith("__"))):
            ds.append(_diag(n, f"use of {n.id!r} is not allowed in strategy scripts"))
    classes = [c for c in tree.body if isinstance(c, ast.ClassDef) and any(_is_strategy_base(b) for b in c.bases)]
    if not classes:
        ds.append(_diag(tree.body[0] if tree.body else SimpleNamespace(lineno=1, col_offset=0), "define one class that extends Strategy, e.g. `class MyStrategy(Strategy):`"))
    elif len(classes) > 1:
        ds.append(_diag(classes[1], "only one Strategy subclass per script"))
    params: dict = {}
    for c in classes[:1]:
        for st in c.body:
            if isinstance(st, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "params" for t in st.targets):
                try:
                    params = ast.literal_eval(st.value)
                    if not isinstance(params, dict):
                        raise ValueError
                except (ValueError, SyntaxError):
                    ds.append(_diag(st, "`params` must be a literal dict, e.g. params = {'fast': 9}"))
                    params = {}
        if not any(isinstance(st, ast.FunctionDef) and st.name == "on_bar" for st in c.body):
            ds.append(_diag(c, "strategy has no on_bar(self, ctx) method", "warning"))
    return {"ok": not any(d["severity"] == "error" for d in ds), "diagnostics": ds, "class_name": classes[0].name if classes else None, "params": params}


def _proxy(mod, names=None) -> SimpleNamespace:
    return SimpleNamespace(**{n: getattr(mod, n) for n in (names or dir(mod)) if not n.startswith("_")})


def _modules() -> dict:
    import collections, dataclasses, datetime, functools, itertools, statistics, typing  # noqa: E401  (trusted side; scripts only get curated proxies)
    return {
        "math": _proxy(math), "itertools": _proxy(itertools), "lab": SimpleNamespace(Strategy=Strategy),
        "statistics": _proxy(statistics, ["mean", "fmean", "median", "stdev", "pstdev", "variance", "pvariance"]),
        "collections": _proxy(collections, ["deque", "defaultdict", "OrderedDict", "Counter", "namedtuple"]),
        "functools": _proxy(functools, ["partial", "reduce", "lru_cache", "cache"]),
        "dataclasses": _proxy(dataclasses, ["dataclass", "field"]),
        "datetime": _proxy(datetime, ["datetime", "date", "time", "timedelta", "timezone"]),
        "typing": _proxy(typing, ["Any", "Optional", "List", "Dict", "Tuple", "Union", "Callable"]),
    }


def load_strategy(source: str, log=lambda m: None) -> type:
    """Validate, then exec `source` with restricted builtins/imports and return its Strategy subclass. Raises ValueError on policy violations."""
    v = validate(source)
    if not v["ok"]:
        d = next(d for d in v["diagnostics"] if d["severity"] == "error")
        raise ValueError(f"line {d['line']}: {d['message']}")
    mods = _modules()

    def _import(name, globals=None, locals=None, fromlist=(), level=0):
        if level or name not in mods:
            raise ImportError(f"import {name!r} is not allowed")
        return mods[name]

    safe = {k: getattr(builtins, k) for k in SAFE_BUILTINS}
    safe.update(__build_class__=builtins.__build_class__, __import__=_import, print=lambda *a, **k: log(" ".join(str(x) for x in a)))
    ns = {"__builtins__": safe, "__name__": "strategy", "Strategy": Strategy}
    exec(compile(source, "<strategy>", "exec"), ns)  # noqa: S102 - restricted namespace, runs only inside the worker process
    found = [x for x in ns.values() if isinstance(x, type) and issubclass(x, Strategy) and x is not Strategy]
    if len(found) != 1:
        raise ValueError("define exactly one class that extends Strategy")
    return found[0]
