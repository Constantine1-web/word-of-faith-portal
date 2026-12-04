import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { api } from "../api/client";
import type { PaginatedResponse } from "../types";

interface AuditRow {
  id: number;
  actor_email: string | null;
  actor_name: string;
  action: string;
  resource_type: string;
  resource_id: string;
  summary: string;
  metadata: Record<string, unknown>;
  ip_address: string | null;
  entry_hash?: string;
  created_at: string;
}

export const AuditLogsPage: React.FC = () => {
  const [search, setSearch] = useState("");
  const [resourceFilter, setResourceFilter] = useState("");

  const params = new URLSearchParams({ page_size: "50" });
  if (search) params.set("search", search);
  if (resourceFilter) params.set("resource_type", resourceFilter);

  const { data } = useQuery({
    queryKey: ["audit-logs", search, resourceFilter],
    queryFn: () => api.get<PaginatedResponse<AuditRow>>(`/audit-logs/?${params.toString()}`),
  });

  const chainQuery = useQuery({
    queryKey: ["audit-chain-verify"],
    queryFn: () => api.get<{ valid: boolean; checked: number; head_hash?: string; reason?: string }>("/audit-logs/verify-chain/"),
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Immutable Security & Operational Audit Logs</h1>
          <p className="text-xs text-textc-muted">
            Append-only SHA-256 hash-chained ledger capturing administrative, auth, ticketing, and monitoring events.
          </p>
        </div>
        <button
          onClick={() => chainQuery.refetch()}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold ${
            chainQuery.data?.valid
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-500"
              : "border-borderc-subtle bg-surface-panel"
          }`}
        >
          <ShieldCheck className="h-4 w-4" />
          {chainQuery.data?.valid
            ? `SHA-256 Chain Verified (${chainQuery.data.checked} entries)`
            : "Verify Integrity Chain"}
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl border border-borderc-subtle bg-surface-panel p-3">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search actor, action, summary..."
          className="sm:col-span-2 px-3 py-1.5 rounded-lg border text-xs"
        />
        <select value={resourceFilter} onChange={(e) => setResourceFilter(e.target.value)} className="px-3 py-1.5 rounded-lg border text-xs">
          <option value="">All Resource Types</option>
          <option value="User">User</option>
          <option value="Ticket">Ticket</option>
          <option value="NetworkDevice">NetworkDevice</option>
          <option value="Incident">Incident</option>
          <option value="SystemSetting">SystemSetting</option>
          <option value="Simulation">Simulation</option>
        </select>
      </div>

      <div className="rounded-xl border border-borderc-subtle bg-surface-panel overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-borderc-subtle bg-surface-elevated text-textc-muted text-[11px] uppercase">
            <tr>
              <th className="p-3">Timestamp</th>
              <th className="p-3">Actor</th>
              <th className="p-3">Action</th>
              <th className="p-3">Resource</th>
              <th className="p-3">Summary</th>
              <th className="p-3">Entry Hash</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-borderc-subtle">
            {data?.results.map((log) => (
              <tr key={log.id} className="hover:bg-surface-elevated/50">
                <td className="p-3 font-mono whitespace-nowrap">{new Date(log.created_at).toLocaleString()}</td>
                <td className="p-3">{log.actor_name}</td>
                <td className="p-3 font-mono text-sky-400">{log.action}</td>
                <td className="p-3 font-mono">{log.resource_type}:{log.resource_id}</td>
                <td className="p-3">{log.summary}</td>
                <td className="p-3 font-mono text-[11px] text-textc-muted">
                  {log.entry_hash ? `${log.entry_hash.slice(0, 12)}...` : "legacy"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
