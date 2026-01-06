from __future__ import annotations

import cProfile
from pathlib import Path

import pytest

from pstat3d.graph import build_full_graph


def _make_pstat(tmp_path: Path, name: str, func) -> Path:
    out = tmp_path / name
    prof = cProfile.Profile()
    prof.runcall(func)
    prof.dump_stats(str(out))
    return out


def test_build_graph_basic(tmp_path: Path) -> None:
    def workload():
        def c():
            return sum(range(10))

        def b():
            return c()

        def a():
            b()
            b()

        a()

    pstat_path = _make_pstat(tmp_path, "basic.pstat", workload)
    full = build_full_graph(str(pstat_path))
    graph = full.filtered(top=0, min_ct=0.0)

    assert graph["meta"]["units"] == "seconds"
    assert graph["nodes"]
    assert all("id" in n and "ct" in n and "tt" in n and "func" in n for n in graph["nodes"])
    assert "edges" in graph
    assert "roots" in graph
    assert graph["roots"]


def test_filter_top_and_min_ct(tmp_path: Path) -> None:
    def workload():
        def hot():
            for _ in range(2000):
                pass

        def cold():
            for _ in range(10):
                pass

        hot()
        cold()

    pstat_path = _make_pstat(tmp_path, "filter.pstat", workload)
    full = build_full_graph(str(pstat_path))

    g_all = full.filtered(top=0, min_ct=0.0)
    g_top1 = full.filtered(top=1, min_ct=0.0)
    assert len(g_top1["nodes"]) == 1
    assert len(g_top1["nodes"]) <= len(g_all["nodes"])

    g_min = full.filtered(top=0, min_ct=1e9)
    assert g_min["nodes"] == []
    assert g_min["edges"] == []
    assert g_min["roots"] == []


def test_cycle_handling_does_not_crash(tmp_path: Path) -> None:
    def workload():
        def a(n: int):
            if n <= 0:
                return 0
            return b(n - 1)

        def b(n: int):
            if n <= 0:
                return 0
            return a(n - 1)

        a(10)

    pstat_path = _make_pstat(tmp_path, "cycle.pstat", workload)
    full = build_full_graph(str(pstat_path))
    graph = full.filtered(top=0, min_ct=0.0)

    # 只要能成功产出 nodes/edges 即可；环存在与否取决于 profile 细节
    assert "nodes" in graph and "edges" in graph

