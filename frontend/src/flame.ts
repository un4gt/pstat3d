import type { GraphData, GraphNode } from "./types";

export type FlameNode = {
  key: string; // 路径 key，保证唯一
  nodeId: string;
  label: string;
  value: number;
  depth: number;
  cycle?: boolean;
  children: FlameNode[];
};

export type FlameRect = {
  key: string;
  nodeId: string;
  label: string;
  value: number;
  depth: number;
  x: number;
  w: number;
  cycle?: boolean;
};

function nodeById(graph: GraphData): Map<string, GraphNode> {
  return new Map(graph.nodes.map((n) => [n.id, n]));
}

export function buildFlameTree(
  graph: GraphData,
  rootId: string,
  opts: { topK: number; maxDepth: number }
): FlameNode {
  const nodes = nodeById(graph);
  const outgoing = new Map<string, { target: string; weight: number }[]>();
  for (const e of graph.edges) {
    const src = e.source;
    const lst = outgoing.get(src) ?? [];
    lst.push({ target: e.target, weight: e.weight ?? e.callcount ?? 0 });
    outgoing.set(src, lst);
  }
  for (const [src, lst] of outgoing) {
    lst.sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0));
    outgoing.set(src, lst);
  }

  const makeNode = (
    nodeId: string,
    depth: number,
    path: string[],
    pathSet: Set<string>
  ): FlameNode => {
    const n = nodes.get(nodeId);
    const label = n ? `${n.func} (${n.file}:${n.line})` : nodeId;
    const value = n ? Math.max(0, n.ct ?? 0) : 0;
    const key = path.concat([nodeId]).join(">");

    const out = outgoing.get(nodeId) ?? [];
    const children: FlameNode[] = [];

    if (depth < opts.maxDepth) {
      for (const child of out.slice(0, Math.max(0, opts.topK))) {
        const childId = child.target;
        if (pathSet.has(childId)) {
          const cn = nodes.get(childId);
          children.push({
            key: `${key}>${childId}>(cycle)`,
            nodeId: childId,
            label: cn ? `${cn.func} (环)` : `${childId} (环)`,
            value: cn ? Math.max(0, cn.ct ?? 0) : 0,
            depth: depth + 1,
            cycle: true,
            children: []
          });
          continue;
        }
        const nextSet = new Set(pathSet);
        nextSet.add(childId);
        children.push(makeNode(childId, depth + 1, path.concat([nodeId]), nextSet));
      }
    }

    return { key, nodeId, label, value, depth, children };
  };

  const rootSet = new Set<string>([rootId]);
  return makeNode(rootId, 0, [], rootSet);
}

export function layoutFlameRects(
  root: FlameNode,
  width: number
): { rects: FlameRect[]; maxDepth: number } {
  const rects: FlameRect[] = [];
  let maxDepth = 0;

  const walk = (node: FlameNode, x: number, w: number) => {
    rects.push({
      key: node.key,
      nodeId: node.nodeId,
      label: node.label,
      value: node.value,
      depth: node.depth,
      x,
      w,
      cycle: node.cycle
    });
    maxDepth = Math.max(maxDepth, node.depth);

    if (!node.children.length) return;
    const sum = node.children.reduce((acc, c) => acc + Math.max(0, c.value), 0);
    const denom = sum > 0 ? sum : node.children.length;
    let cursor = x;
    for (const c of node.children) {
      const frac = sum > 0 ? Math.max(0, c.value) / denom : 1 / denom;
      const cw = w * frac;
      walk(c, cursor, cw);
      cursor += cw;
    }
  };

  walk(root, 0, Math.max(1, width));
  return { rects, maxDepth };
}

