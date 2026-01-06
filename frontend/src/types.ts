export type GraphMeta = {
  source_file: string;
  generated_at: string;
  filters: { top: number; min_ct: number };
  units: "seconds";
};

export type GraphNode = {
  id: string;
  func: string;
  file: string;
  line: number;
  tt: number;
  ct: number;
  cc: number;
  nc: number;
  percall_tt: number;
  percall_ct: number;
  module: string;
  builtin?: boolean;
};

export type GraphEdge = {
  source: string;
  target: string;
  callcount: number;
  weight: number;
};

export type GraphData = {
  meta: GraphMeta;
  nodes: GraphNode[];
  edges: GraphEdge[];
  roots: string[];
};

export type ReplayMode = "mainpath" | "topscan";

export type ReplayStep = {
  nodeId: string;
  durationMs: number;
  viaEdge: [string, string] | null;
};

