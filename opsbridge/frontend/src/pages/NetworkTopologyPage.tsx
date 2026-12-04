import React from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { GitBranch, RefreshCw, ShieldAlert } from "lucide-react";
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

export const NetworkTopologyPage: React.FC = () => {
  const navigate = useNavigate();
  const { data, isLoading, refetch } = useQuery({
    queryKey: ["topology"],
    queryFn: () => api.get<{ nodes: TopoNode[]; edges: TopoEdge[] }>("/devices/topology/"),
    refetchInterval: 15000,
    refetchIntervalInBackground: false,
  });

  if (isLoading || !data) {
    return <div className="p-6 text-xs text-textc-muted">Loading network topology...</div>;
  }

  // Compute hierarchy depth per node for clean layered tree layout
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

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight flex items-center gap-2">
            <GitBranch className="h-5 w-5 text-sky-400" /> Network Topology & Upstream Dependencies
          </h1>
          <p className="text-xs text-textc-muted">
            Hierarchical parent-child device map. Downstream alerts are suppressed automatically when an upstream node goes offline.
          </p>
        </div>
        <button
          onClick={() => refetch()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-borderc-subtle bg-surface-panel text-xs"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh Topology
        </button>
      </div>

      <div className="space-y-6">
        {sortedDepths.map((depth) => {
          const nodes = layers.get(depth) || [];
          return (
            <div key={depth} className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-textc-muted">
                Tier {depth + 1} {depth === 0 ? "(Perimeter / Root)" : depth === 1 ? "(Core Routing)" : depth === 2 ? "(Distribution)" : "(Access / Endpoints)"}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {nodes.map((node) => {
                  const parent = node.parent_device ? nodeMap.get(node.parent_device) : null;
                  const upstreamOffline = node.upstream_offline_id ? nodeMap.get(node.upstream_offline_id) : null;
                  return (
                    <div
                      key={node.id}
                      onClick={() => navigate(`/devices/${node.id}`)}
                      className={`rounded-xl border p-4 cursor-pointer transition-colors space-y-2 text-xs ${
                        node.status === "OFFLINE"
                          ? "border-rose-500/50 bg-rose-500/5"
                          : node.status === "DEGRADED"
                          ? "border-amber-500/50 bg-amber-500/5"
                          : "border-borderc-subtle bg-surface-panel hover:border-sky-500/50"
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
                        <div className="text-[11px] text-textc-secondary pt-1 border-t border-borderc-subtle">
                          Upstream: <span className="font-semibold">{parent.name}</span>
                        </div>
                      )}
                      {upstreamOffline && (
                        <div className="p-1.5 rounded bg-amber-500/15 text-amber-500 flex items-center gap-1 text-[11px] font-medium">
                          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                          Suppressed by {upstreamOffline.name} outage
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
    </div>
  );
};
