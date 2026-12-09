import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { ExternalLink, GitBranch, LayoutGrid, Network, RefreshCw, ShieldAlert } from "lucide-react";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";

interface TopoNode {
  id: number;
  name: string;
  hostname: string;
  ip_address: string;
  category: string;
  criticality: string;
  status: string;
  parent_device: number | null;
  upstream_offline_id: number | null;
  location: string;
}

interface TopoEdge {
  source: number;
  target: number;
}

const NODE_W = 196;
const NODE_H = 74;
const COL_GAP = 34;
const ROW_GAP = 128;
const PAD_X = 48;
const PAD_Y = 44;

function statusColors(status: string, suppressed: boolean) {
  if (status === "OFFLINE") return { stroke: "#f43f5e", dot: "#f43f5e", glow: "rgba(244,63,94,0.35)" };
  if (suppressed || status === "DEGRADED") return { stroke: "#f59e0b", dot: "#f59e0b", glow: "rgba(245,158,11,0.30)" };
  if (status === "MAINTENANCE") return { stroke: "#818cf8", dot: "#818cf8", glow: "rgba(129,140,248,0.30)" };
  return { stroke: "#10b981", dot: "#10b981", glow: "rgba(16,185,129,0.28)" };
}

export const NetworkTopologyPage: React.FC = () => {
  const navigate = useNavigate();
  const [viewMode, setViewMode] = useState<"graph" | "cards">("graph");
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ["topology"],
    queryFn: () => api.get<{ nodes: TopoNode[]; edges: TopoEdge[] }>("/devices/topology/"),
    refetchInterval: 15000,
    refetchIntervalInBackground: false,
  });

  const layout = useMemo(() => {
    if (!data) return null;
    const nodeMap = new Map(data.nodes.map((n) => [n.id, n]));
    const depthMap = new Map<number, number>();
    const getDepth = (id: number, seen = new Set<number>()): number => {
      if (depthMap.has(id)) return depthMap.get(id)!;
      const node = nodeMap.get(id);
      if (!node || !node.parent_device || !nodeMap.has(node.parent_device) || seen.has(id)) {
        depthMap.set(id, 0);
        return 0;
      }
      seen.add(id);
      const d = getDepth(node.parent_device, seen) + 1;
      depthMap.set(id, d);
      return d;
    };
    data.nodes.forEach((n) => getDepth(n.id));

    const layers = new Map<number, TopoNode[]>();
    data.nodes.forEach((n) => {
      const d = depthMap.get(n.id) ?? 0;
      const list = layers.get(d) || [];
      list.push(n);
      layers.set(d, list);
    });
    const sortedDepths = Array.from(layers.keys()).sort((a, b) => a - b);

    const maxNodesInLayer = Math.max(...Array.from(layers.values()).map((l) => l.length), 1);
    const width = Math.max(820, maxNodesInLayer * NODE_W + (maxNodesInLayer - 1) * COL_GAP + PAD_X * 2);
    const height = Math.max(360, sortedDepths.length * ROW_GAP + PAD_Y * 2);

    const positions = new Map<number, { x: number; y: number }>();
    sortedDepths.forEach((depth, rowIdx) => {
      const rowNodes = layers.get(depth) || [];
      const rowWidth = rowNodes.length * NODE_W + (rowNodes.length - 1) * COL_GAP;
      const startX = (width - rowWidth) / 2;
      const y = PAD_Y + rowIdx * ROW_GAP;
      rowNodes.forEach((node, colIdx) => {
        positions.set(node.id, { x: startX + colIdx * (NODE_W + COL_GAP), y });
      });
    });

    return { nodeMap, layers, sortedDepths, positions, width, height };
  }, [data]);

  if (isLoading || !data || !layout) {
    return <div className="p-6 text-xs text-textc-muted">Loading network topology graph...</div>;
  }

  const selectedNode =
    (selectedId ? layout.nodeMap.get(selectedId) : undefined) || data.nodes[0] || null;
  const selectedParent =
    selectedNode?.parent_device ? layout.nodeMap.get(selectedNode.parent_device) : null;
  const selectedUpstreamOffline =
    selectedNode?.upstream_offline_id ? layout.nodeMap.get(selectedNode.upstream_offline_id) : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-extrabold tracking-tight flex items-center gap-2.5">
            <GitBranch className="h-5 w-5 text-sky-400" /> Network Topology &amp; Dependencies
          </h1>
          <p className="text-xs text-textc-muted">
            Interactive parent-child infrastructure map. Downstream alerts are suppressed automatically when an upstream node fails.
          </p>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <div className="inline-flex rounded-xl border border-borderc-subtle bg-surface-panel p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("graph")}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-semibold transition-colors ${
                viewMode === "graph" ? "bg-sky-600 text-white" : "text-textc-muted hover:text-textc-primary"
              }`}
            >
              <Network className="h-3.5 w-3.5" /> Graph
            </button>
            <button
              type="button"
              onClick={() => setViewMode("cards")}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg font-semibold transition-colors ${
                viewMode === "cards" ? "bg-sky-600 text-white" : "text-textc-muted hover:text-textc-primary"
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" /> Tiers
            </button>
          </div>
          <button
            onClick={() => refetch()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-borderc-subtle bg-surface-panel hover:border-sky-500/45 font-semibold"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin text-sky-400" : ""}`} /> Refresh
          </button>
        </div>
      </div>

      {viewMode === "graph" ? (
        <div className="grid grid-cols-1 xl:grid-cols-4 gap-4">
          {/* Interactive SVG Canvas */}
          <div className="xl:col-span-3 rounded-2xl noc-card noc-dot-grid overflow-x-auto p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-2 text-[11px] text-textc-muted">
              <span>Click a node to inspect telemetry • Double-click to open Device Details</span>
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-emerald-500" /> Online</span>
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-amber-500" /> Degraded / Suppressed</span>
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-rose-500" /> Offline</span>
              </div>
            </div>

            <svg
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              className="w-full h-auto min-w-[720px]"
              role="img"
              aria-label="OpsBridge Network Topology Graph"
            >
              {/* Curved Dependency Links */}
              {data.edges.map((edge) => {
                const from = layout.positions.get(edge.source);
                const to = layout.positions.get(edge.target);
                const srcNode = layout.nodeMap.get(edge.source);
                const dstNode = layout.nodeMap.get(edge.target);
                if (!from || !to || !srcNode || !dstNode) return null;

                const x1 = from.x + NODE_W / 2;
                const y1 = from.y + NODE_H;
                const x2 = to.x + NODE_W / 2;
                const y2 = to.y;
                const midY = (y1 + y2) / 2;
                const d = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;

                const broken = srcNode.status === "OFFLINE" || dstNode.status === "OFFLINE";
                const degraded = srcNode.status === "DEGRADED" || dstNode.status === "DEGRADED" || Boolean(dstNode.upstream_offline_id);
                const stroke = broken ? "#f43f5e" : degraded ? "#f59e0b" : "#38bdf8";

                return (
                  <g key={`${edge.source}-${edge.target}`}>
                    <path d={d} fill="none" stroke={stroke} strokeOpacity={0.22} strokeWidth={5} />
                    <path
                      d={d}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={2}
                      strokeDasharray={broken ? "5 5" : "6 6"}
                      className={broken ? "" : "animate-flow-dash"}
                    />
                  </g>
                );
              })}

              {/* Device Nodes */}
              {data.nodes.map((node) => {
                const pos = layout.positions.get(node.id);
                if (!pos) return null;
                const suppressed = Boolean(node.upstream_offline_id);
                const colors = statusColors(node.status, suppressed);
                const isSelected = selectedNode?.id === node.id;

                return (
                  <g
                    key={node.id}
                    transform={`translate(${pos.x}, ${pos.y})`}
                    onClick={() => setSelectedId(node.id)}
                    onDoubleClick={() => navigate(`/devices/${node.id}`)}
                    className="cursor-pointer"
                  >
                    <rect
                      x={0}
                      y={0}
                      width={NODE_W}
                      height={NODE_H}
                      rx={14}
                      fill="var(--bg-panel)"
                      stroke={isSelected ? "#38bdf8" : colors.stroke}
                      strokeWidth={isSelected ? 2.4 : 1.4}
                      style={{ filter: `drop-shadow(0 6px 14px ${colors.glow})` }}
                    />
                    {/* Status LED */}
                    <circle cx={18} cy={22} r={5} fill={colors.dot} />
                    {node.status === "OFFLINE" && (
                      <circle cx={18} cy={22} r={9} fill="none" stroke="#f43f5e" strokeWidth={1.5} opacity={0.6}>
                        <animate attributeName="r" from="5" to="13" dur="1.4s" repeatCount="indefinite" />
                        <animate attributeName="opacity" from="0.8" to="0" dur="1.4s" repeatCount="indefinite" />
                      </circle>
                    )}

                    <text
                      x={32}
                      y={26}
                      fill="var(--text-primary)"
                      fontSize="12.5"
                      fontWeight="700"
                      fontFamily="Plus Jakarta Sans, Inter, sans-serif"
                    >
                      {node.name.length > 20 ? `${node.name.slice(0, 19)}…` : node.name}
                    </text>

                    <text
                      x={16}
                      y={46}
                      fill="var(--text-muted)"
                      fontSize="10.5"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {node.ip_address}
                    </text>

                    <text
                      x={16}
                      y={62}
                      fill={suppressed ? "#f59e0b" : "var(--text-secondary)"}
                      fontSize="10"
                      fontWeight="600"
                      fontFamily="Inter, sans-serif"
                    >
                      {suppressed ? "⚠ Suppressed downstream" : `${node.category} • ${node.status}`}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Right Node Inspector Panel */}
          <div className="rounded-2xl noc-card p-5 flex flex-col justify-between gap-4 text-xs">
            {selectedNode ? (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[10px] uppercase tracking-widest text-textc-muted font-semibold">
                      Selected Node
                    </div>
                    <h2 className="font-display text-lg font-bold mt-0.5">{selectedNode.name}</h2>
                    <div className="font-mono text-[11px] text-sky-500 dark:text-sky-400">
                      {selectedNode.ip_address}
                    </div>
                  </div>
                  <StatusBadge value={selectedNode.status} />
                </div>

                <div className="rounded-xl border border-borderc-subtle bg-surface-elevated p-3 space-y-2 text-[11px]">
                  <div className="flex justify-between gap-2">
                    <span className="text-textc-muted">Hostname</span>
                    <span className="font-mono font-medium truncate">{selectedNode.hostname}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-textc-muted">Category</span>
                    <span className="font-semibold">{selectedNode.category}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-textc-muted">Criticality</span>
                    <StatusBadge value={selectedNode.criticality} showDot={false} />
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-textc-muted">Location</span>
                    <span className="font-medium truncate">{selectedNode.location || "—"}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-textc-muted">Upstream Parent</span>
                    <span className="font-semibold">{selectedParent ? selectedParent.name : "Root / Perimeter"}</span>
                  </div>
                </div>

                {selectedUpstreamOffline && (
                  <div className="p-3 rounded-xl border border-amber-500/35 bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-start gap-2 text-[11px] font-medium">
                    <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>
                      Downstream alerts suppressed automatically because upstream{" "}
                      <strong>{selectedUpstreamOffline.name}</strong> is currently offline.
                    </span>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-textc-muted">Select a node on the topology canvas to inspect details.</div>
            )}

            {selectedNode && (
              <button
                type="button"
                onClick={() => navigate(`/devices/${selectedNode.id}`)}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-gradient-to-r from-sky-600 to-indigo-600 hover:from-sky-500 hover:to-indigo-500 text-white font-semibold shadow-noc-glow-sky transition-all"
              >
                <ExternalLink className="h-3.5 w-3.5" /> Open Device Telemetry
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {layout.sortedDepths.map((depth) => {
            const nodes = layout.layers.get(depth) || [];
            return (
              <div key={depth} className="space-y-2.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-textc-muted">
                  Tier {depth + 1}{" "}
                  {depth === 0
                    ? "(Perimeter / Root)"
                    : depth === 1
                    ? "(Core Routing)"
                    : depth === 2
                    ? "(Distribution)"
                    : "(Access / Endpoints)"}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                  {nodes.map((node) => {
                    const parent = node.parent_device ? layout.nodeMap.get(node.parent_device) : null;
                    const upstreamOffline = node.upstream_offline_id
                      ? layout.nodeMap.get(node.upstream_offline_id)
                      : null;
                    return (
                      <div
                        key={node.id}
                        onClick={() => navigate(`/devices/${node.id}`)}
                        className={`rounded-2xl noc-card noc-card-interactive p-4 cursor-pointer space-y-2 text-xs ${
                          node.status === "OFFLINE"
                            ? "!border-rose-500/50 bg-rose-500/5"
                            : node.status === "DEGRADED"
                            ? "!border-amber-500/50 bg-amber-500/5"
                            : ""
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-sm truncate">{node.name}</span>
                          <StatusBadge value={node.status} />
                        </div>
                        <div className="font-mono text-[11px] text-textc-muted">
                          {node.ip_address} • {node.category}
                        </div>
                        {parent && (
                          <div className="text-[11px] text-textc-secondary pt-1.5 border-t border-borderc-subtle">
                            Upstream: <span className="font-semibold">{parent.name}</span>
                          </div>
                        )}
                        {upstreamOffline && (
                          <div className="p-2 rounded-lg bg-amber-500/12 text-amber-600 dark:text-amber-400 flex items-center gap-1.5 text-[11px] font-medium">
                            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                            Suppressed by {upstreamOffline.name}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
