import React, { useEffect, useMemo, useRef, useState } from "react";
import type { GraphData } from "./types";
import { buildFlameTree, layoutFlameRects } from "./flame";
import { basename, colorFromString } from "./utils";

type Props = {
  graph: GraphData;
  rootId: string;
  highlightNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  topK?: number;
  maxDepth?: number;
};

export default function FlameGraph({
  graph,
  rootId,
  highlightNodeId,
  onSelectNode,
  topK = 10,
  maxDepth = 30
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number>(800);
  const rowH = 18;

  useEffect(() => {
    if (!containerRef.current) return;
    const el = containerRef.current;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth || 800));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { rects, maxDepth: actualMaxDepth } = useMemo(() => {
    const root = buildFlameTree(graph, rootId, { topK, maxDepth });
    return layoutFlameRects(root, width);
  }, [graph, rootId, topK, maxDepth, width]);

  // 选中时滚动到可见（仅纵向）
  useEffect(() => {
    if (!highlightNodeId) return;
    const box = containerRef.current;
    if (!box) return;
    const target = box.querySelector<SVGRectElement>(`rect[data-nodeid="${highlightNodeId}"]`);
    if (!target) return;
    const y = Number(target.getAttribute("data-y") || "0");
    const top = Math.max(0, y - rowH * 2);
    box.scrollTo({ top, behavior: "smooth" });
  }, [highlightNodeId]);

  const height = (actualMaxDepth + 1) * rowH;

  return (
    <div className="flame" ref={containerRef}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        {rects.map((r) => {
          const y = r.depth * rowH;
          const isHi = highlightNodeId === r.nodeId;
          const fill = r.cycle ? "#666" : colorFromString(r.nodeId);
          const stroke = isHi ? "#fff" : "rgba(0,0,0,0.25)";
          const opacity = r.cycle ? 0.5 : 0.95;
          const showText = r.w >= 55;
          return (
            <g
              key={r.key}
              onClick={() => onSelectNode(r.nodeId)}
              style={{ cursor: "pointer" }}
            >
              <rect
                x={r.x}
                y={y}
                width={Math.max(0, r.w - 0.5)}
                height={rowH - 1}
                fill={fill}
                opacity={opacity}
                stroke={stroke}
                strokeWidth={isHi ? 2 : 1}
                data-nodeid={r.nodeId}
                data-y={y}
              >
                <title>{r.label}</title>
              </rect>
              {showText ? (
                <text
                  x={r.x + 6}
                  y={y + rowH - 5}
                  fontSize={11}
                  fill="rgba(255,255,255,0.92)"
                  pointerEvents="none"
                >
                  {r.label.length > 42 ? r.label.slice(0, 39) + "…" : r.label}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      <div className="flame-hint">
        root：<code>{basename(graph.meta.source_file)}</code>（点击块以聚焦 3D）
      </div>
    </div>
  );
}

