import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Plus, Search } from "lucide-react";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import type { PaginatedResponse, TicketListItem } from "../types";

export const TicketsPage: React.FC = () => {
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [page, setPage] = useState(1);

  const params = new URLSearchParams();
  params.set("page", String(page));
  if (search) params.set("search", search);
  if (statusFilter) params.set("status", statusFilter);
  if (priorityFilter) params.set("priority", priorityFilter);

  const { data, isLoading } = useQuery({
    queryKey: ["tickets", search, statusFilter, priorityFilter, page],
    queryFn: () => api.get<PaginatedResponse<TicketListItem>>(`/tickets/?${params.toString()}`),
  });

  const formatSla = (t: TicketListItem) => {
    if (t.status === "RESOLVED" || t.status === "CLOSED") return <span className="text-emerald-500">Completed</span>;
    if (t.sla_paused_at) return <span className="text-amber-500">SLA Paused</span>;
    if (t.resolution_breached || t.response_breached) return <span className="text-rose-500 font-semibold">BREACHED</span>;
    if (t.resolution_remaining_seconds === null) return <span className="text-textc-muted">—</span>;
    const mins = Math.round(t.resolution_remaining_seconds / 60);
    return mins < 60 ? (
      <span className="text-amber-500 font-mono">{mins}m left</span>
    ) : (
      <span className="text-textc-secondary font-mono">{Math.round(mins / 60)}h left</span>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Helpdesk Tickets</h1>
          <p className="text-xs text-textc-muted">Track support requests, automated incident tickets, priorities, and SLAs.</p>
        </div>
        <button
          onClick={() => navigate("/tickets/new")}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold"
        >
          <Plus className="h-4 w-4" /> New Ticket
        </button>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 rounded-xl border border-borderc-subtle bg-surface-panel p-3">
        <div className="sm:col-span-2 relative">
          <Search className="h-4 w-4 text-textc-muted absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search reference, title, device, IP..."
            className="w-full pl-9 pr-3 py-1.5 rounded-lg border text-xs"
          />
        </div>
        <select
          value={priorityFilter}
          onChange={(e) => {
            setPriorityFilter(e.target.value);
            setPage(1);
          }}
          className="px-3 py-1.5 rounded-lg border text-xs"
        >
          <option value="">All Priorities</option>
          <option value="P1">P1 - Critical</option>
          <option value="P2">P2 - High</option>
          <option value="P3">P3 - Medium</option>
          <option value="P4">P4 - Low</option>
        </select>
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="px-3 py-1.5 rounded-lg border text-xs"
        >
          <option value="">All Statuses</option>
          <option value="OPEN">Open</option>
          <option value="ASSIGNED">Assigned</option>
          <option value="ACKNOWLEDGED">Acknowledged</option>
          <option value="IN_PROGRESS">In Progress</option>
          <option value="PENDING_USER">Pending User</option>
          <option value="PENDING_EXTERNAL">Pending External</option>
          <option value="RESOLVED">Resolved</option>
          <option value="CLOSED">Closed</option>
          <option value="REOPENED">Reopened</option>
        </select>
      </div>

      {/* Table */}
      <div className="rounded-xl border border-borderc-subtle bg-surface-panel overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-borderc-subtle bg-surface-elevated text-textc-muted uppercase text-[11px]">
            <tr>
              <th className="p-3">Reference</th>
              <th className="p-3">Subject</th>
              <th className="p-3">Priority</th>
              <th className="p-3">Status</th>
              <th className="p-3">Engineer</th>
              <th className="p-3">SLA</th>
              <th className="p-3">Created</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-borderc-subtle">
            {isLoading && (
              <tr>
                <td colSpan={7} className="p-6 text-center text-textc-muted">
                  Loading tickets...
                </td>
              </tr>
            )}
            {data?.results.map((t) => (
              <tr
                key={t.id}
                onClick={() => navigate(`/tickets/${t.id}`)}
                className="hover:bg-surface-elevated/70 cursor-pointer transition-colors"
              >
                <td className="p-3 font-mono font-semibold text-sky-400 whitespace-nowrap">{t.reference}</td>
                <td className="p-3 max-w-md">
                  <div className="font-medium truncate">{t.title}</div>
                  <div className="text-[11px] text-textc-muted">
                    {t.category_name} {t.device_name ? `• ${t.device_name}` : ""}
                  </div>
                </td>
                <td className="p-3">
                  <StatusBadge value={t.priority} />
                </td>
                <td className="p-3">
                  <StatusBadge value={t.status} />
                </td>
                <td className="p-3">
                  {t.assigned_engineer_name || (
                    <span className="text-amber-500 font-medium">Unassigned</span>
                  )}
                </td>
                <td className="p-3 whitespace-nowrap">{formatSla(t)}</td>
                <td className="p-3 text-textc-muted whitespace-nowrap">
                  {new Date(t.created_at).toLocaleDateString()}
                </td>
              </tr>
            ))}
            {!isLoading && data?.results.length === 0 && (
              <tr>
                <td colSpan={7} className="p-8 text-center text-textc-muted">
                  No tickets match the current filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {data && data.count > 20 && (
        <div className="flex items-center justify-between text-xs text-textc-muted">
          <span>Total: {data.count} tickets</span>
          <div className="flex gap-2">
            <button
              disabled={!data.previous}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-3 py-1 rounded border border-borderc-subtle disabled:opacity-40"
            >
              Previous
            </button>
            <button
              disabled={!data.next}
              onClick={() => setPage((p) => p + 1)}
              className="px-3 py-1 rounded border border-borderc-subtle disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
