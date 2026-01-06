from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple


@dataclass(frozen=True)
class ReplayStep:
    node_id: str
    duration_ms: int
    via_edge: Optional[Tuple[str, str]] = None  # (source, target)


def build_mainpath_replay(
    graph: Mapping[str, Any],
    *,
    start: Optional[str],
    base_duration_ms: int = 12_000,
) -> Dict[str, Any]:
    nodes_by_id = {n["id"]: n for n in graph.get("nodes", [])}
    edges = list(graph.get("edges", []))
    roots = list(graph.get("roots", []))

    if start and start in nodes_by_id:
        start_id = start
    elif roots:
        start_id = roots[0]
    else:
        # 退化：选 ct 最大的
        start_id = max(nodes_by_id.values(), key=lambda n: float(n.get("ct", 0.0)))["id"]

    outgoing: Dict[str, List[Dict[str, Any]]] = {}
    for e in edges:
        outgoing.setdefault(e["source"], []).append(e)
    for src, lst in outgoing.items():
        lst.sort(key=lambda e: float(e.get("weight", 0.0)), reverse=True)

    path: List[str] = []
    steps: List[ReplayStep] = []
    visited = set()
    current = start_id

    while current in nodes_by_id and current not in visited:
        visited.add(current)
        path.append(current)

        candidates = outgoing.get(current, [])
        if not candidates:
            break

        nxt = candidates[0]["target"]
        steps.append(ReplayStep(node_id=current, duration_ms=0, via_edge=(current, nxt)))
        current = nxt

    if not steps and path:
        steps = [ReplayStep(node_id=path[0], duration_ms=base_duration_ms)]

    # 时长按 ct 比例分配到“节点停留”
    ct_list = [max(0.0, float(nodes_by_id[s.node_id].get("ct", 0.0))) for s in steps]
    total_ct = sum(ct_list) or 1.0
    for idx, s in enumerate(steps):
        ct = ct_list[idx]
        duration = int(base_duration_ms * (ct / total_ct))
        duration = max(150, duration)
        steps[idx] = ReplayStep(node_id=s.node_id, duration_ms=duration, via_edge=s.via_edge)

    return {
        "meta": {"mode": "mainpath", "start": start_id, "base_duration_ms": base_duration_ms},
        "steps": [
            {"nodeId": s.node_id, "durationMs": s.duration_ms, "viaEdge": s.via_edge}
            for s in steps
        ],
    }


def build_topscan_replay(
    graph: Mapping[str, Any],
    *,
    top_n: int = 50,
    base_duration_ms: int = 12_000,
) -> Dict[str, Any]:
    nodes = list(graph.get("nodes", []))
    nodes.sort(key=lambda n: float(n.get("ct", 0.0)), reverse=True)
    if top_n > 0:
        nodes = nodes[: int(top_n)]

    if not nodes:
        return {"meta": {"mode": "topscan", "top_n": top_n}, "steps": []}

    total_ct = sum(max(0.0, float(n.get("ct", 0.0))) for n in nodes) or 1.0
    steps = []
    for n in nodes:
        ct = max(0.0, float(n.get("ct", 0.0)))
        duration = int(base_duration_ms * (ct / total_ct))
        duration = max(120, duration)
        steps.append({"nodeId": n["id"], "durationMs": duration, "viaEdge": None})

    return {"meta": {"mode": "topscan", "top_n": top_n}, "steps": steps}

