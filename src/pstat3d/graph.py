from __future__ import annotations

import datetime as _dt
import hashlib
import math
import pstats
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

FunctionKey = Tuple[str, int, str]


def _iso_now() -> str:
    return _dt.datetime.now(tz=_dt.timezone.utc).isoformat()


def stable_node_id(file: str, line: int, func: str) -> str:
    raw = f"{file}:{line}:{func}".encode("utf-8", "surrogatepass")
    return hashlib.sha1(raw).hexdigest()[:10]


def _is_builtin(file: str, func: str) -> bool:
    if file in {"~", "<built-in>", "<string>"}:
        return True
    if file.startswith("<") and file.endswith(">"):
        return True
    if func.startswith("{built-in method"):
        return True
    return False


def _guess_module(file: str, func: str) -> str:
    if _is_builtin(file, func):
        return "builtins"
    try:
        stem = Path(file).stem
        if stem:
            return stem
    except Exception:
        pass
    return "unknown"


def _safe_float(value: Any) -> Optional[float]:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
            return None
        return float(value)
    return None


def _safe_int(value: Any) -> Optional[int]:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return int(value)
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return None


def _parse_callinfo(callinfo: Any) -> Tuple[int, Optional[float]]:
    """
    pstats.Stats.stats[func][4] 里的 callers dict 的 value 在不同实现中可能略有差异。
    我们做兼容解析，至少产出 callcount；如果能取到 ct，则作为 weight。
    返回：(callcount, ct_or_none)
    """

    if isinstance(callinfo, (int, float)):
        return max(0, int(callinfo)), None

    if isinstance(callinfo, (tuple, list)):
        callcount = 0
        weight_ct: Optional[float] = None

        if len(callinfo) >= 1:
            callcount = _safe_int(callinfo[0]) or 0

        # 常见形态：(callcount, ncalls, tt, ct)
        if len(callinfo) >= 4:
            weight_ct = _safe_float(callinfo[3])

        return max(0, int(callcount)), weight_ct

    return 0, None


@dataclass(frozen=True)
class FullGraph:
    source_file: str
    generated_at: str
    nodes_by_id: Mapping[str, Dict[str, Any]]
    edges: Sequence[Dict[str, Any]]

    def filtered(self, *, top: int, min_ct: float) -> Dict[str, Any]:
        min_ct = float(min_ct)
        top = int(top)

        # 1) 阈值过滤
        candidates = [
            node for node in self.nodes_by_id.values() if float(node.get("ct", 0.0)) >= min_ct
        ]

        # 2) Top-N
        candidates.sort(key=lambda n: float(n.get("ct", 0.0)), reverse=True)
        if top > 0:
            candidates = candidates[:top]

        keep_ids = {n["id"] for n in candidates}

        # 3) 边裁剪
        kept_edges: List[Dict[str, Any]] = []
        for e in self.edges:
            if e.get("source") in keep_ids and e.get("target") in keep_ids:
                kept_edges.append(e)

        # 4) roots：无 caller 的节点（入度为 0）
        incoming: Dict[str, int] = {node_id: 0 for node_id in keep_ids}
        for e in kept_edges:
            tgt = e.get("target")
            if tgt in incoming:
                incoming[tgt] += 1
        roots = [node_id for node_id, deg in incoming.items() if deg == 0]
        if not roots and candidates:
            roots = [candidates[0]["id"]]

        return {
            "meta": {
                "source_file": self.source_file,
                "generated_at": self.generated_at,
                "filters": {"top": top, "min_ct": min_ct},
                "units": "seconds",
            },
            "nodes": candidates,
            "edges": kept_edges,
            "roots": roots,
        }


def load_pstat(path: str) -> pstats.Stats:
    return pstats.Stats(path)


def build_full_graph(pstat_path: str) -> FullGraph:
    stats = load_pstat(pstat_path)
    nodes_by_id: Dict[str, Dict[str, Any]] = {}
    edges: List[Dict[str, Any]] = []

    # 先建节点（pstats.stats key： (file, line, func)）
    for func_key, row in stats.stats.items():
        file, line, func = func_key
        cc, nc, tt, ct, _callers = row
        node_id = stable_node_id(file, int(line), func)

        percall_tt = float(tt) / float(cc) if cc else 0.0
        percall_ct = float(ct) / float(nc) if nc else 0.0

        nodes_by_id[node_id] = {
            "id": node_id,
            "func": func,
            "file": file,
            "line": int(line),
            "tt": float(tt),
            "ct": float(ct),
            "cc": int(cc),
            "nc": int(nc),
            "percall_tt": float(percall_tt),
            "percall_ct": float(percall_ct),
            "module": _guess_module(file, func),
            "builtin": bool(_is_builtin(file, func)),
        }

    # 再建边：caller -> callee（从 callee 的 callers 反推出 caller）
    for callee_key, row in stats.stats.items():
        callee_file, callee_line, callee_func = callee_key
        callee_id = stable_node_id(callee_file, int(callee_line), callee_func)
        callers = row[4] or {}

        if not isinstance(callers, dict):
            continue

        for caller_key, callinfo in callers.items():
            if not isinstance(caller_key, tuple) or len(caller_key) != 3:
                continue
            caller_file, caller_line, caller_func = caller_key
            caller_id = stable_node_id(caller_file, int(caller_line), caller_func)

            callcount, edge_ct = _parse_callinfo(callinfo)
            weight = edge_ct if edge_ct is not None else float(callcount)

            edges.append(
                {
                    "source": caller_id,
                    "target": callee_id,
                    "callcount": int(callcount),
                    "weight": float(weight),
                }
            )

    generated_at = _iso_now()
    return FullGraph(
        source_file=str(pstat_path),
        generated_at=generated_at,
        nodes_by_id=nodes_by_id,
        edges=edges,
    )

