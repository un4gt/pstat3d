import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ForceGraph3D, { ForceGraphMethods } from "react-force-graph-3d";
import type { GraphData, GraphEdge, GraphNode, ReplayMode, ReplayStep } from "./types";
import FlameGraph from "./FlameGraph";
import { basename, clamp, colorFromString, downloadBlob, formatSeconds, nowStamp, shortFuncLabel } from "./utils";

type TabKey = "details" | "callers" | "callees" | "flame";

function getQueryDefaults(): { top?: number; min_ct?: number; mode?: ReplayMode } {
  const sp = new URLSearchParams(location.search);
  const top = sp.get("top");
  const minCt = sp.get("min_ct");
  const mode = sp.get("mode") as ReplayMode | null;
  const out: { top?: number; min_ct?: number; mode?: ReplayMode } = {};
  if (top && Number.isFinite(Number(top))) out.top = Number(top);
  if (minCt && Number.isFinite(Number(minCt))) out.min_ct = Number(minCt);
  if (mode === "mainpath" || mode === "topscan") out.mode = mode;
  return out;
}

function pickAutoRoot(graph: GraphData): string | null {
  if (graph.roots?.length) return graph.roots[0];
  if (!graph.nodes.length) return null;
  return graph.nodes.reduce((a, b) => (a.ct >= b.ct ? a : b)).id;
}

function buildIndex(graph: GraphData) {
  const nodesById = new Map<string, GraphNode>();
  for (const n of graph.nodes) nodesById.set(n.id, n);
  const incoming = new Map<string, GraphEdge[]>();
  const outgoing = new Map<string, GraphEdge[]>();
  for (const e of graph.edges) {
    const src = e.source as string;
    const tgt = e.target as string;
    const out = outgoing.get(src) ?? [];
    out.push(e);
    outgoing.set(src, out);
    const inc = incoming.get(tgt) ?? [];
    inc.push(e);
    incoming.set(tgt, inc);
  }
  const sortEdges = (lst: GraphEdge[]) =>
    lst.sort((a, b) => (b.weight ?? b.callcount) - (a.weight ?? a.callcount));
  for (const [k, lst] of incoming) incoming.set(k, sortEdges(lst));
  for (const [k, lst] of outgoing) outgoing.set(k, sortEdges(lst));
  return { nodesById, incoming, outgoing };
}

function buildMainpathReplay(
  graph: GraphData,
  index: ReturnType<typeof buildIndex>,
  startId: string | null,
  baseMs = 12_000
): { steps: ReplayStep[]; start: string | null } {
  const start =
    (startId && index.nodesById.has(startId) && startId) || pickAutoRoot(graph) || null;
  if (!start) return { steps: [], start: null };

  const steps: ReplayStep[] = [];
  const visited = new Set<string>();
  let current = start;
  while (current && index.nodesById.has(current) && !visited.has(current)) {
    visited.add(current);
    const outs = index.outgoing.get(current) ?? [];
    if (!outs.length) {
      steps.push({ nodeId: current, durationMs: baseMs, viaEdge: null });
      break;
    }
    const nxt = outs[0].target as string;
    steps.push({ nodeId: current, durationMs: 0, viaEdge: [current, nxt] });
    current = nxt;
  }

  const ctList = steps.map((s) => Math.max(0, index.nodesById.get(s.nodeId)?.ct ?? 0));
  const total = ctList.reduce((a, b) => a + b, 0) || 1;
  const fixed = steps.map((s, i) => {
    const dur = Math.max(150, Math.floor(baseMs * (ctList[i] / total)));
    return { ...s, durationMs: dur };
  });
  return { steps: fixed, start };
}

function buildTopscanReplay(graph: GraphData, baseMs = 12_000, topN = 50): { steps: ReplayStep[] } {
  const nodes = [...graph.nodes].sort((a, b) => b.ct - a.ct).slice(0, Math.max(1, topN));
  const total = nodes.reduce((acc, n) => acc + Math.max(0, n.ct), 0) || 1;
  const steps = nodes.map((n) => ({
    nodeId: n.id,
    durationMs: Math.max(120, Math.floor(baseMs * (Math.max(0, n.ct) / total))),
    viaEdge: null
  }));
  return { steps };
}

export default function App() {
  const fgRef = useRef<ForceGraphMethods | null>(null);
  const queryDefaults = useMemo(() => getQueryDefaults(), []);

  const [filters, setFilters] = useState<{ top: number; min_ct: number }>({
    top: queryDefaults.top ?? 800,
    min_ct: queryDefaults.min_ct ?? 0.0
  });
  const [draftFilters, setDraftFilters] = useState(filters);
  const [graph, setGraph] = useState<GraphData | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const [tab, setTab] = useState<TabKey>("details");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [history, setHistory] = useState<{ stack: string[]; index: number }>({ stack: [], index: -1 });

  const [search, setSearch] = useState("");
  const [searchHits, setSearchHits] = useState<string[]>([]);
  const [searchIdx, setSearchIdx] = useState(0);

  const [replayMode, setReplayMode] = useState<ReplayMode>(queryDefaults.mode ?? "mainpath");
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [playheadMs, setPlayheadMs] = useState(0);
  const [replaySteps, setReplaySteps] = useState<ReplayStep[]>([]);

  const index = useMemo(() => (graph ? buildIndex(graph) : null), [graph]);
  const selected = useMemo(() => (index && selectedId ? index.nodesById.get(selectedId) : null), [index, selectedId]);

  const totalReplayMs = useMemo(() => replaySteps.reduce((acc, s) => acc + s.durationMs, 0), [replaySteps]);

  const currentReplay = useMemo(() => {
    if (!replaySteps.length) return null;
    let t = clamp(playheadMs, 0, Math.max(0, totalReplayMs - 1));
    for (const s of replaySteps) {
      if (t < s.durationMs) return s;
      t -= s.durationMs;
    }
    return replaySteps[replaySteps.length - 1];
  }, [playheadMs, replaySteps, totalReplayMs]);

  const highlightNodeId = playing ? currentReplay?.nodeId ?? null : null;
  const highlightEdge = playing ? currentReplay?.viaEdge ?? null : null;

  async function fetchGraph(next: { top: number; min_ct: number }) {
    setLoading(true);
    setErr(null);
    try {
      const qs = new URLSearchParams({ top: String(next.top), min_ct: String(next.min_ct) });
      const res = await fetch(`/api/graph?${qs.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as GraphData;
      setGraph(data);
      const auto = pickAutoRoot(data);
      if (auto) {
        setSelectedId(auto);
        setHistory({ stack: [auto], index: 0 });
      }
    } catch (e: any) {
      setErr(String(e?.message ?? e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchGraph(filters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function focusNode(nodeId: string, opts?: { pushHistory?: boolean }) {
    if (!graph || !index) return;
    const n = index.nodesById.get(nodeId);
    if (!n) return;
    setSelectedId(nodeId);

    const fg = fgRef.current as any;
    const nx = (n as any).x;
    const ny = (n as any).y;
    const nz = (n as any).z;
    if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz) && fg?.cameraPosition) {
      const dist = 220;
      fg.cameraPosition({ x: nx + dist, y: ny + dist, z: nz + dist }, { x: nx, y: ny, z: nz }, 800);
    }

    const push = opts?.pushHistory ?? true;
    if (push) {
      setHistory((h) => {
        const cur = h.stack[h.index];
        if (cur === nodeId) return h;
        const nextStack = h.stack.slice(0, h.index + 1);
        nextStack.push(nodeId);
        return { stack: nextStack, index: nextStack.length - 1 };
      });
    }
  }

  function goBack() {
    setHistory((h) => {
      if (h.index <= 0) return h;
      const next = { ...h, index: h.index - 1 };
      const nodeId = next.stack[next.index];
      setSelectedId(nodeId);
      queueMicrotask(() => focusNode(nodeId, { pushHistory: false }));
      return next;
    });
  }
  function goForward() {
    setHistory((h) => {
      if (h.index >= h.stack.length - 1) return h;
      const next = { ...h, index: h.index + 1 };
      const nodeId = next.stack[next.index];
      setSelectedId(nodeId);
      queueMicrotask(() => focusNode(nodeId, { pushHistory: false }));
      return next;
    });
  }

  function jumpHeaviestCaller() {
    if (!index || !selectedId) return;
    const callers = index.incoming.get(selectedId) ?? [];
    if (!callers.length) return;
    focusNode(callers[0].source as string);
  }
  function jumpHeaviestCallee() {
    if (!index || !selectedId) return;
    const callees = index.outgoing.get(selectedId) ?? [];
    if (!callees.length) return;
    focusNode(callees[0].target as string);
  }

  function applyFilters() {
    setPlaying(false);
    setPlayheadMs(0);
    setReplaySteps([]);
    setFilters(draftFilters);
    fetchGraph(draftFilters);
  }

  function runSearch(direction: 1 | -1) {
    if (!index || !graph) return;
    const q = search.trim().toLowerCase();
    if (!q) {
      setSearchHits([]);
      setSearchIdx(0);
      return;
    }
    const computed = graph.nodes
      .filter(
        (n) =>
          n.func.toLowerCase().includes(q) ||
          n.file.toLowerCase().includes(q) ||
          n.module.toLowerCase().includes(q)
      )
      .map((n) => n.id);

    const hits = searchHits.length ? searchHits : computed;
    if (!hits.length) {
      setSearchHits([]);
      setSearchIdx(0);
      return;
    }
    const nextIdx = searchHits.length ? (searchIdx + direction + hits.length) % hits.length : 0;
    setSearchHits(hits);
    setSearchIdx(nextIdx);
    focusNode(hits[nextIdx]);
  }

  useEffect(() => {
    setSearchHits([]);
    setSearchIdx(0);
  }, [search]);

  const buildReplay = useCallback(() => {
    if (!graph || !index) return;
    setPlaying(false);
    const start = selectedId ?? pickAutoRoot(graph);
    if (replayMode === "mainpath") {
      const { steps } = buildMainpathReplay(graph, index, start, 12_000);
      setReplaySteps(steps);
      setPlayheadMs(0);
    } else {
      const { steps } = buildTopscanReplay(graph, 12_000, Math.min(100, graph.nodes.length));
      setReplaySteps(steps);
      setPlayheadMs(0);
    }
  }, [graph, index, replayMode, selectedId]);

  // 默认：图加载完成后自动生成一次回放（避免 Play/Stop 初始不可用）
  useEffect(() => {
    if (!graph || !index) return;
    if (!replaySteps.length) buildReplay();
    // 仅在 graph/index 刚就绪且尚未生成回放时触发；避免用户手动 stop 后被“自动重建”
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, index]);

  // 用户切换回放模式时自动重建回放（更符合直觉）
  useEffect(() => {
    if (!graph || !index) return;
    if (replaySteps.length) buildReplay();
  }, [replayMode]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = now - last;
      last = now;
      setPlayheadMs((t) => {
        const next = t + dt * speed;
        if (next >= totalReplayMs) {
          setPlaying(false);
          return totalReplayMs;
        }
        return next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, totalReplayMs]);

  function stopReplay() {
    setPlaying(false);
    setPlayheadMs(0);
    setReplaySteps([]);
  }

  function togglePlay() {
    if (!graph || !index || !graph.nodes.length) return;
    if (playing) {
      setPlaying(false);
      return;
    }
    if (!replaySteps.length) {
      buildReplay();
      queueMicrotask(() => setPlaying(true));
      return;
    }
    setPlaying(true);
  }

  function exportGraph() {
    if (!graph) return;
    const base = basename(graph.meta.source_file).replaceAll(".pstat", "");
    const fn = `${base}_${nowStamp()}_top${graph.meta.filters.top}_minct${graph.meta.filters.min_ct}.graph.json`;
    downloadBlob(new Blob([JSON.stringify(graph, null, 2)], { type: "application/json" }), fn);
  }

  function exportReplay() {
    if (!graph || !replaySteps.length) return;
    const base = basename(graph.meta.source_file).replaceAll(".pstat", "");
    const payload = {
      meta: {
        mode: replayMode,
        speedDefault: speed,
        start: selectedId ?? pickAutoRoot(graph),
        generatedAt: new Date().toISOString()
      },
      steps: replaySteps
    };
    const fn = `${base}_${nowStamp()}_${replayMode}.replay.json`;
    downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }), fn);
  }

  async function exportScreenshot() {
    const fg = fgRef.current as any;
    const canvas: HTMLCanvasElement | undefined = fg?.renderer?.().domElement;
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (!blob || !graph) return;
      const base = basename(graph.meta.source_file).replaceAll(".pstat", "");
      const fn = `${base}_${nowStamp()}_top${graph.meta.filters.top}_minct${graph.meta.filters.min_ct}.png`;
      downloadBlob(blob, fn);
    }, "image/png");
  }

  const nodeColor = (n: any) => {
    const node = n as GraphNode;
    const id = node.id;
    if (highlightNodeId === id) return "#ffcc00";
    if (selectedId === id) return "#ffffff";
    return colorFromString(node.module || id);
  };

  const linkColor = (l: any) => {
    const e = l as any;
    const src = typeof e.source === "object" ? e.source?.id : e.source;
    const tgt = typeof e.target === "object" ? e.target?.id : e.target;
    if (highlightEdge && src === highlightEdge[0] && tgt === highlightEdge[1]) {
      return "#ffcc00";
    }
    return "rgba(180,180,180,0.35)";
  };

  const linkWidth = (l: any) => {
    const e = l as GraphEdge;
    const c = Math.max(1, e.callcount ?? 1);
    return 0.2 + Math.log2(c + 1) * 0.4;
  };

  const nodeVal = (n: any) => {
    const node = n as GraphNode;
    const ct = Math.max(0, node.ct ?? 0);
    return 2 + Math.sqrt(ct) * 18;
  };

  const label = (n: any) => {
    const node = n as GraphNode;
    return `<div style="max-width:520px">
      <div style="font-weight:700;margin-bottom:6px">${node.func}</div>
      <div style="opacity:0.85">${node.file}:${node.line}</div>
      <div style="margin-top:6px">
        <span>ct: ${formatSeconds(node.ct)}</span>
        <span style="margin-left:10px">tt: ${formatSeconds(node.tt)}</span>
        <span style="margin-left:10px">nc: ${node.nc}</span>
      </div>
    </div>`;
  };

  const callers = useMemo(() => {
    if (!index || !selectedId) return [];
    return (index.incoming.get(selectedId) ?? [])
      .map((e) => ({ edge: e, node: index.nodesById.get(e.source as string) ?? null }))
      .filter((x) => x.node);
  }, [index, selectedId]);

  const callees = useMemo(() => {
    if (!index || !selectedId) return [];
    return (index.outgoing.get(selectedId) ?? [])
      .map((e) => ({ edge: e, node: index.nodesById.get(e.target as string) ?? null }))
      .filter((x) => x.node);
  }, [index, selectedId]);

  const flameRootId = useMemo(() => selectedId ?? (graph ? pickAutoRoot(graph) : null), [selectedId, graph]);

  const replayInfo = useMemo(() => {
    if (!currentReplay || !index) return null;
    const n = index.nodesById.get(currentReplay.nodeId);
    if (!n) return null;
    return n;
  }, [currentReplay, index]);

  return (
    <div className="app">
      <div className="topbar">
        <div className="brand">pstat3d</div>
        <div className="search">
          <input
            value={search}
            placeholder="搜索 func/file/module，回车聚焦"
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") runSearch(1);
              if (e.key === "ArrowUp") runSearch(-1);
              if (e.key === "ArrowDown") runSearch(1);
            }}
          />
          <div className="search-meta">{searchHits.length ? `${searchIdx + 1}/${searchHits.length}` : ""}</div>
        </div>
        <div className="filters">
          <label>
            top
            <input
              type="number"
              value={draftFilters.top}
              min={0}
              onChange={(e) => setDraftFilters((f) => ({ ...f, top: Number(e.target.value || 0) }))}
            />
          </label>
          <label>
            min_ct
            <input
              type="number"
              step="0.001"
              value={draftFilters.min_ct}
              min={0}
              onChange={(e) => setDraftFilters((f) => ({ ...f, min_ct: Number(e.target.value || 0) }))}
            />
          </label>
          <button className="btn" onClick={applyFilters} disabled={loading}>
            应用
          </button>
        </div>
        <div className="actions">
          <button className="btn" onClick={exportGraph} disabled={!graph}>
            Export graph.json
          </button>
          <button className="btn" onClick={exportReplay} disabled={!replaySteps.length}>
            Export replay.json
          </button>
          <button className="btn" onClick={exportScreenshot}>
            Export screenshot.png
          </button>
        </div>
      </div>

      <div className="main">
        <div className="graph">
          {graph ? (
            <ForceGraph3D
              ref={fgRef}
              graphData={{
                nodes: graph.nodes as any,
                links: graph.edges.map((e) => ({ ...e, source: e.source, target: e.target })) as any
              }}
              backgroundColor="#0b1020"
              nodeColor={nodeColor as any}
              nodeVal={nodeVal as any}
              nodeLabel={label as any}
              linkColor={linkColor as any}
              linkWidth={linkWidth as any}
              linkOpacity={0.6}
              cooldownTicks={80}
              rendererConfig={{ antialias: true, preserveDrawingBuffer: true }}
              onNodeClick={(n) => focusNode((n as any).id)}
              onBackgroundClick={() => setSelectedId(null)}
            />
          ) : (
            <div className="empty">{loading ? "加载中…" : err ? `加载失败：${err}` : "等待数据…"}</div>
          )}
        </div>

        <div className="side">
          <div className="side-top">
            <div className="nav">
              <button className="btn" onClick={goBack} disabled={history.index <= 0}>
                ◀
              </button>
              <button className="btn" onClick={goForward} disabled={history.index >= history.stack.length - 1}>
                ▶
              </button>
              <button className="btn" onClick={jumpHeaviestCaller} disabled={!callers.length}>
                最重 caller
              </button>
              <button className="btn" onClick={jumpHeaviestCallee} disabled={!callees.length}>
                最重 callee
              </button>
            </div>
          </div>

          <div className="tabs">
            <button className={tab === "details" ? "tab active" : "tab"} onClick={() => setTab("details")}>
              详情
            </button>
            <button className={tab === "callers" ? "tab active" : "tab"} onClick={() => setTab("callers")}>
              Callers
            </button>
            <button className={tab === "callees" ? "tab active" : "tab"} onClick={() => setTab("callees")}>
              Callees
            </button>
            <button className={tab === "flame" ? "tab active" : "tab"} onClick={() => setTab("flame")}>
              火焰图
            </button>
          </div>

          <div className="panel">
            {tab === "details" ? (
              selected ? (
                <div className="kv">
                  <div className="kv-title">{selected.func}</div>
                  <div className="kv-row">
                    <span className="k">file</span>
                    <span className="v">
                      {selected.file}:{selected.line}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="k">module</span>
                    <span className="v">{selected.module}</span>
                  </div>
                  <div className="kv-row">
                    <span className="k">ct</span>
                    <span className="v">{formatSeconds(selected.ct)}</span>
                  </div>
                  <div className="kv-row">
                    <span className="k">tt</span>
                    <span className="v">{formatSeconds(selected.tt)}</span>
                  </div>
                  <div className="kv-row">
                    <span className="k">nc</span>
                    <span className="v">{selected.nc}</span>
                  </div>
                  <div className="kv-row">
                    <span className="k">cc</span>
                    <span className="v">{selected.cc}</span>
                  </div>
                  <div className="kv-row">
                    <span className="k">percall_ct</span>
                    <span className="v">{formatSeconds(selected.percall_ct)}</span>
                  </div>
                  <div className="kv-row">
                    <span className="k">percall_tt</span>
                    <span className="v">{formatSeconds(selected.percall_tt)}</span>
                  </div>
                </div>
              ) : (
                <div className="empty">点击 3D 节点查看详情</div>
              )
            ) : null}

            {tab === "callers" ? (
              callers.length ? (
                <div className="list">
                  {callers.map(({ edge, node }) => (
                    <button key={`${edge.source}->${edge.target}`} className="list-item" onClick={() => focusNode(node!.id)}>
                      <div className="li-main">{shortFuncLabel(node!.func, node!.file, node!.line)}</div>
                      <div className="li-sub">weight: {edge.weight.toFixed(3)} / calls: {edge.callcount}</div>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="empty">无 callers</div>
              )
            ) : null}

            {tab === "callees" ? (
              callees.length ? (
                <div className="list">
                  {callees.map(({ edge, node }) => (
                    <button key={`${edge.source}->${edge.target}`} className="list-item" onClick={() => focusNode(node!.id)}>
                      <div className="li-main">{shortFuncLabel(node!.func, node!.file, node!.line)}</div>
                      <div className="li-sub">weight: {edge.weight.toFixed(3)} / calls: {edge.callcount}</div>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="empty">无 callees</div>
              )
            ) : null}

            {tab === "flame" ? (
              graph && flameRootId ? (
                <FlameGraph
                  graph={graph}
                  rootId={flameRootId}
                  highlightNodeId={highlightNodeId ?? selectedId}
                  onSelectNode={(id) => {
                    setTab("details");
                    focusNode(id);
                  }}
                />
              ) : (
                <div className="empty">无 flame 数据</div>
              )
            ) : null}
          </div>
        </div>
      </div>

      <div className="replay">
        <div className="replay-left">
          <select value={replayMode} onChange={(e) => setReplayMode(e.target.value as ReplayMode)}>
            <option value="mainpath">mainpath</option>
            <option value="topscan">topscan</option>
          </select>
          <button className="btn" onClick={buildReplay} disabled={!graph || !index}>
            生成回放
          </button>
          <button className="btn" onClick={togglePlay} disabled={!graph || !index || !graph.nodes.length}>
            {playing ? "Pause" : "Play"}
          </button>
          <button className="btn" onClick={stopReplay} disabled={!graph || !index || (!replaySteps.length && !playing)}>
            Stop
          </button>
          <label className="speed">
            倍速
            <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
              <option value={0.25}>0.25x</option>
              <option value={0.5}>0.5x</option>
              <option value={1}>1x</option>
              <option value={2}>2x</option>
              <option value={4}>4x</option>
            </select>
          </label>
        </div>

        <div className="replay-mid">
          <input
            type="range"
            min={0}
            max={Math.max(1, totalReplayMs)}
            value={clamp(playheadMs, 0, totalReplayMs)}
            onChange={(e) => setPlayheadMs(Number(e.target.value))}
            disabled={!replaySteps.length}
          />
        </div>

        <div className="replay-right">
          {replayInfo ? (
            <div className="hud">
              <div className="hud-main">{shortFuncLabel(replayInfo.func, replayInfo.file, replayInfo.line)}</div>
              <div className="hud-sub">
                ct {formatSeconds(replayInfo.ct)} · tt {formatSeconds(replayInfo.tt)} · nc {replayInfo.nc} ·{" "}
                {Math.floor((100 * playheadMs) / Math.max(1, totalReplayMs))}%
              </div>
            </div>
          ) : (
            <div className="hud">
              <div className="hud-main">{replaySteps.length ? "回放中…" : "未生成回放"}</div>
              <div className="hud-sub">playhead {Math.floor(playheadMs)}ms</div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
