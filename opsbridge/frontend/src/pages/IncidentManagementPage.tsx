import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { CheckCircle2, ChevronDown, ChevronUp } from "lucide-react";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import type { IncidentItem, PaginatedResponse } from "../types";

interface IncidentDetail extends IncidentItem {
  evidence: Array<{
    id: number;
    note: string;
    recorded_at: string;
    check: { result: string; environment: string; latency_ms: number | null; checked_at: string; error_message: string };
  }>;
}

export const IncidentManagementPage: React.FC = () => {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("");
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const params = new URLSearchParams({ page_size: "50" });
  if (statusFilter) params.set("status", statusFilter);

  const { data } = useQuery({
    queryKey: ["incidents", statusFilter],
    queryFn: () => api.get<PaginatedResponse<IncidentItem>>(`/incidents/?${params.toString()}`),
    refetchInterval: 15000,
    refetchIntervalInBackground: false,
  });

  const detailQuery = useQuery({
    queryKey: ["incident-detail", expandedId],
    queryFn: () => api.get<IncidentDetail>(`/incidents/${expandedId}/`),
    enabled: expandedId !== null,
  });

  const resolveMut = useMutation({
    mutationFn: (id: number) => api.post(`/incidents/${id}/resolve/`, { notes: "Verified recovery and resolved incident." }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["incidents"] });
      qc.invalidateQueries({ queryKey: ["incident-detail", expandedId] });
    },
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Network Incident Management</h1>
          <p className="text-xs text-textc-muted">
            Deduplicated infrastructure incidents, correlated helpdesk tickets, recovery events, and monitoring evidence.
          </p>
        </div>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="px-3 py-1.5 rounded-lg border text-xs">
          <option value="">All Incident States</option>
          <option value="OPEN">Open</option>
          <option value="RECOVERED">Recovered (Awaiting Verification)</option>
          <option value="RESOLVED">Resolved</option>
          <option value="CLOSED">Closed</option>
        </select>
      </div>

      <div className="space-y-3">
        {data?.results.map((inc) => {
          const isOpen = expandedId === inc.id;
          return (
            <div key={inc.id} className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono font-bold">INC-{inc.id}</span>
                    <StatusBadge value={inc.status} />
                    <StatusBadge value={inc.condition_type} />
                    {inc.is_flapping && <StatusBadge value="WARNING" />}
                    {inc.ticket_reference && (
                      <button
                        onClick={() => navigate(`/tickets/${inc.ticket_id}`)}
                        className="font-mono text-sky-400 hover:underline font-semibold"
                      >
                        {inc.ticket_reference} ({inc.ticket_priority})
                      </button>
                    )}
                  </div>
                  <div className="font-semibold text-sm">
                    {inc.device_name} <span className="font-mono text-textc-muted">({inc.device_ip})</span>
                  </div>
                  <div className="text-textc-secondary">{inc.summary}</div>
                  <div className="text-[11px] text-textc-muted">
                    Detected: {new Date(inc.detected_at).toLocaleString()} • Failures: {inc.failure_count}
                    {inc.recovered_at && ` • Recovered: ${new Date(inc.recovered_at).toLocaleString()}`}
                    {inc.assigned_engineer_name && ` • Engineer: ${inc.assigned_engineer_name}`}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {(inc.status === "OPEN" || inc.status === "RECOVERED") && (
                    <button
                      onClick={() => resolveMut.mutate(inc.id)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> Resolve
                    </button>
                  )}
                  <button
                    onClick={() => setExpandedId(isOpen ? null : inc.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-borderc-subtle"
                  >
                    Evidence {isOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>

              {isOpen && detailQuery.data && (
                <div className="pt-3 border-t border-borderc-subtle space-y-2">
                  <div className="font-semibold text-[11px] uppercase text-textc-muted">Correlated Monitoring Evidence</div>
                  {detailQuery.data.evidence.map((ev) => (
                    <div key={ev.id} className="p-2 rounded bg-surface-elevated border border-borderc-subtle flex justify-between gap-2">
                      <div>
                        <span className="font-medium">{ev.note}</span>
                        <div className="text-[11px] text-textc-muted">{ev.check.error_message || "Healthy check"}</div>
                      </div>
                      <div className="text-right shrink-0">
                        <StatusBadge value={ev.check.result} />
                        <div className="text-[11px] font-mono text-textc-muted mt-0.5">
                          {new Date(ev.check.checked_at).toLocaleTimeString()}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {data?.results.length === 0 && (
          <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-8 text-center text-xs text-textc-muted">
            No network incidents match the selected filter.
          </div>
        )}
      </div>
    </div>
  );
};
