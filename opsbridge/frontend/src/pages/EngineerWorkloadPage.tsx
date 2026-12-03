import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { useAuth } from "../context/AuthContext";
import type { PaginatedResponse, TicketListItem } from "../types";

interface WorkloadRow {
  id: number;
  user_id: number;
  full_name: string;
  specialisation: string;
  availability: string;
  active_workload: number;
  max_workload: number;
  utilization_pct: number;
  open_ticket_breakdown: { total: number; p1: number; p2: number; p3: number; p4: number };
}

export const EngineerWorkloadPage: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const qc = useQueryClient();
  const isManagerOrAdmin = user?.role_code === "ADMIN" || user?.role_code === "IT_MANAGER";

  const { data: workload } = useQuery({
    queryKey: ["engineers-workload"],
    queryFn: () => api.get<{ engineers: WorkloadRow[] }>("/engineers/workload/"),
  });

  const { data: unassigned } = useQuery({
    queryKey: ["unassigned-tickets"],
    queryFn: () => api.get<PaginatedResponse<TicketListItem>>("/tickets/?status=OPEN&page_size=20"),
  });

  const autoAssignMut = useMutation({
    mutationFn: (ticketId: number) => api.post(`/tickets/${ticketId}/auto_assign/`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["engineers-workload"] });
      qc.invalidateQueries({ queryKey: ["unassigned-tickets"] });
    },
  });

  const engineers = workload?.engineers || [];
  const unassignedQueue = (unassigned?.results || []).filter((t) => !t.assigned_engineer);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Engineer Workload & Allocation</h1>
        <p className="text-xs text-textc-muted">
          Live ticket capacity utilization, priority mix per engineer, and unassigned queue dispatch.
        </p>
      </div>

      <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
        <h2 className="text-sm font-semibold mb-3">Active Workload vs Max Capacity</h2>
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={engineers}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
              <XAxis dataKey="full_name" stroke="var(--chart-axis)" tick={{ fontSize: 11 }} />
              <YAxis allowDecimals={false} stroke="var(--chart-axis)" tick={{ fontSize: 11 }} />
              <Tooltip contentStyle={{ backgroundColor: "var(--chart-tooltip-bg)", borderColor: "var(--chart-tooltip-border)", fontSize: 12 }} />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Bar dataKey="active_workload" name="Active Tickets" fill="#0ea5e9" radius={[4, 4, 0, 0]} />
              <Bar dataKey="max_workload" name="Max Workload" fill="#475569" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
        {engineers.map((e) => (
          <div key={e.id} className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-bold">{e.full_name}</span>
              <StatusBadge value={e.availability} />
            </div>
            <div className="text-[11px] text-textc-muted">{e.specialisation}</div>
            <div className="w-full h-2 rounded-full bg-surface-muted overflow-hidden">
              <div
                className={`h-full ${e.utilization_pct >= 90 ? "bg-rose-500" : e.utilization_pct >= 65 ? "bg-amber-500" : "bg-emerald-500"}`}
                style={{ width: `${e.utilization_pct}%` }}
              />
            </div>
            <div className="flex justify-between font-mono text-[11px]">
              <span>{e.active_workload}/{e.max_workload} active</span>
              <span>{e.utilization_pct}%</span>
            </div>
            <div className="text-[11px] text-textc-muted pt-1 border-t border-borderc-subtle">
              P1: {e.open_ticket_breakdown.p1} • P2: {e.open_ticket_breakdown.p2} • P3: {e.open_ticket_breakdown.p3} • P4: {e.open_ticket_breakdown.p4}
            </div>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 space-y-3">
        <h2 className="text-sm font-semibold">Unassigned Queue ({unassignedQueue.length})</h2>
        {unassignedQueue.length === 0 ? (
          <div className="text-xs text-textc-muted">All open tickets are currently assigned.</div>
        ) : (
          <div className="divide-y divide-borderc-subtle text-xs">
            {unassignedQueue.map((t) => (
              <div key={t.id} className="py-2.5 flex items-center justify-between gap-3">
                <div className="cursor-pointer" onClick={() => navigate(`/tickets/${t.id}`)}>
                  <span className="font-mono text-sky-400 mr-2">{t.reference}</span>
                  <span className="font-medium">{t.title}</span>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge value={t.priority} />
                  {isManagerOrAdmin && (
                    <button
                      onClick={() => autoAssignMut.mutate(t.id)}
                      className="px-2.5 py-1 rounded bg-sky-600 text-white font-semibold"
                    >
                      Auto-Assign
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
