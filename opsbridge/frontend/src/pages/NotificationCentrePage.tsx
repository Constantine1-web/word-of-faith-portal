import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Bell, CheckCheck } from "lucide-react";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { useAuth } from "../context/AuthContext";
import type { NotificationItem, PaginatedResponse } from "../types";

interface DeliveryLog {
  id: number;
  event_type: string;
  channel: string;
  provider_name: string;
  status: string;
  destination_masked: string;
  payload_summary: string;
  error_message: string;
  delivered_at: string | null;
  created_at: string;
}

export const NotificationCentrePage: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [tab, setTab] = useState<"inbox" | "logs">("inbox");
  const isManagerOrAdmin = user?.role_code === "ADMIN" || user?.role_code === "IT_MANAGER";

  const inboxQuery = useQuery({
    queryKey: ["notifications", "centre"],
    queryFn: () => api.get<PaginatedResponse<NotificationItem> & { unread_count: number }>("/notifications/?page_size=50"),
  });

  const logsQuery = useQuery({
    queryKey: ["notification-delivery-logs"],
    queryFn: () => api.get<PaginatedResponse<DeliveryLog>>("/notifications/delivery-logs/?page_size=50"),
    enabled: !!isManagerOrAdmin && tab === "logs",
  });

  const markAllMut = useMutation({
    mutationFn: () => api.post("/notifications/read-all/"),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["notifications"] }),
  });

  const markOneMut = useMutation({
    mutationFn: (id: number) => api.post(`/notifications/${id}/read/`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["notifications"] }),
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Notification Centre</h1>
          <p className="text-xs text-textc-muted">
            In-app operational alerts and external adapter delivery logs (Slack, WhatsApp, Email, Mock).
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          {isManagerOrAdmin && (
            <div className="flex rounded-lg border border-borderc-subtle overflow-hidden">
              <button
                onClick={() => setTab("inbox")}
                className={`px-3 py-1.5 font-semibold ${tab === "inbox" ? "bg-sky-600 text-white" : "bg-surface-panel"}`}
              >
                My Notifications
              </button>
              <button
                onClick={() => setTab("logs")}
                className={`px-3 py-1.5 font-semibold ${tab === "logs" ? "bg-sky-600 text-white" : "bg-surface-panel"}`}
              >
                Delivery Logs
              </button>
            </div>
          )}
          {tab === "inbox" && (
            <button
              onClick={() => markAllMut.mutate()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-borderc-subtle bg-surface-panel hover:bg-surface-elevated font-semibold"
            >
              <CheckCheck className="h-3.5 w-3.5" /> Mark All Read
            </button>
          )}
        </div>
      </div>

      {tab === "inbox" ? (
        <div className="rounded-xl border border-borderc-subtle bg-surface-panel divide-y divide-borderc-subtle">
          {inboxQuery.data?.results.map((n) => (
            <div key={n.id} className={`p-4 flex items-start justify-between gap-4 text-xs ${!n.is_read ? "bg-sky-500/5" : ""}`}>
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <StatusBadge value={n.severity} />
                  <span className="font-mono text-[11px] text-textc-muted">{n.event_type}</span>
                </div>
                <div className="font-semibold text-sm">{n.title}</div>
                <div className="text-textc-secondary">{n.message}</div>
                <div className="flex gap-3 pt-1">
                  {n.related_ticket && (
                    <button onClick={() => navigate(`/tickets/${n.related_ticket}`)} className="text-sky-400 hover:underline font-mono">
                      Open {n.ticket_reference}
                    </button>
                  )}
                  {n.related_device && (
                    <button onClick={() => navigate(`/devices/${n.related_device}`)} className="text-sky-400 hover:underline">
                      Inspect {n.device_name}
                    </button>
                  )}
                </div>
              </div>
              <div className="text-right shrink-0 space-y-1">
                <div className="text-[11px] text-textc-muted">{new Date(n.created_at).toLocaleString()}</div>
                {!n.is_read && (
                  <button onClick={() => markOneMut.mutate(n.id)} className="text-sky-400 hover:underline">
                    Mark read
                  </button>
                )}
              </div>
            </div>
          ))}
          {inboxQuery.data?.results.length === 0 && (
            <div className="p-8 text-center text-xs text-textc-muted flex flex-col items-center gap-2">
              <Bell className="h-6 w-6 opacity-50" />
              No notifications yet.
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-borderc-subtle bg-surface-panel overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-borderc-subtle bg-surface-elevated text-textc-muted text-[11px] uppercase">
              <tr>
                <th className="p-3">Time</th>
                <th className="p-3">Channel</th>
                <th className="p-3">Provider</th>
                <th className="p-3">Status</th>
                <th className="p-3">Event</th>
                <th className="p-3">Destination</th>
                <th className="p-3">Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-borderc-subtle">
              {logsQuery.data?.results.map((l) => (
                <tr key={l.id}>
                  <td className="p-3 font-mono whitespace-nowrap">{new Date(l.created_at).toLocaleString()}</td>
                  <td className="p-3 font-semibold">{l.channel}</td>
                  <td className="p-3">{l.provider_name}</td>
                  <td className="p-3"><StatusBadge value={l.status} /></td>
                  <td className="p-3 font-mono text-[11px]">{l.event_type}</td>
                  <td className="p-3 font-mono">{l.destination_masked}</td>
                  <td className="p-3 text-textc-muted max-w-xs truncate">{l.error_message || l.payload_summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
