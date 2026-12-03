import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Download, Paperclip, Send, ShieldAlert } from "lucide-react";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { useAuth } from "../context/AuthContext";
import type { TicketDetail, User } from "../types";

export const TicketDetailsPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const qc = useQueryClient();

  const [commentBody, setCommentBody] = useState("");
  const [isInternal, setIsInternal] = useState(false);
  const [transitionNote, setTransitionNote] = useState("");
  const [selectedEngineer, setSelectedEngineer] = useState("");
  const [overridePrio, setOverridePrio] = useState("");
  const [error, setError] = useState<string | null>(null);

  const isStaff = user && user.role_code !== "EMPLOYEE";
  const isManagerOrAdmin = user && (user.role_code === "ADMIN" || user.role_code === "IT_MANAGER");

  const { data: ticket, isLoading } = useQuery({
    queryKey: ["ticket", id],
    queryFn: () => api.get<TicketDetail>(`/tickets/${id}/`),
  });

  const { data: engineersData } = useQuery({
    queryKey: ["engineers-list"],
    queryFn: () => api.get<{ results: Array<{ user_id: number; full_name: string; specialisation: string; active_workload: number; max_workload: number }> }>("/engineers/"),
    enabled: !!isManagerOrAdmin,
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: ["ticket", id] });

  const transitionMut = useMutation({
    mutationFn: (newStatus: string) =>
      api.post(`/tickets/${id}/transition/`, { status: newStatus, notes: transitionNote }),
    onSuccess: () => {
      setTransitionNote("");
      setError(null);
      invalidate();
    },
    onError: (e: Error) => setError(e.message),
  });

  const commentMut = useMutation({
    mutationFn: () => api.post(`/tickets/${id}/comments/`, { body: commentBody, is_internal: isInternal }),
    onSuccess: () => {
      setCommentBody("");
      setError(null);
      invalidate();
    },
    onError: (e: Error) => setError(e.message),
  });

  const assignMut = useMutation({
    mutationFn: () =>
      api.post(`/tickets/${id}/assign/`, { engineer_id: Number(selectedEngineer), reason: "Manager assignment" }),
    onSuccess: () => {
      setSelectedEngineer("");
      invalidate();
    },
    onError: (e: Error) => setError(e.message),
  });

  const prioMut = useMutation({
    mutationFn: () =>
      api.post(`/tickets/${id}/override_priority/`, { priority: overridePrio, reason: "Manager priority override" }),
    onSuccess: () => {
      setOverridePrio("");
      invalidate();
    },
    onError: (e: Error) => setError(e.message),
  });

  const uploadMut = useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      return api.post(`/tickets/${id}/attachments/`, fd);
    },
    onSuccess: invalidate,
    onError: (e: Error) => setError(e.message),
  });

  if (isLoading || !ticket) {
    return <div className="p-6 text-sm text-textc-muted">Loading ticket details...</div>;
  }

  const staffTransitions: Record<string, string[]> = {
    OPEN: ["ACKNOWLEDGED", "IN_PROGRESS", "RESOLVED"],
    ASSIGNED: ["ACKNOWLEDGED", "IN_PROGRESS", "PENDING_USER", "PENDING_EXTERNAL", "RESOLVED", "OPEN"],
    ACKNOWLEDGED: ["IN_PROGRESS", "PENDING_USER", "PENDING_EXTERNAL", "RESOLVED"],
    IN_PROGRESS: ["PENDING_USER", "PENDING_EXTERNAL", "RESOLVED"],
    PENDING_USER: ["IN_PROGRESS", "RESOLVED"],
    PENDING_EXTERNAL: ["IN_PROGRESS", "RESOLVED"],
    RESOLVED: ["CLOSED", "REOPENED"],
    CLOSED: ["REOPENED"],
    REOPENED: ["IN_PROGRESS", "RESOLVED"],
  };

  const employeeTransitions: Record<string, string[]> = {
    RESOLVED: ["CLOSED", "REOPENED"],
    CLOSED: ["REOPENED"],
  };

  const availableTransitions = isStaff
    ? staffTransitions[ticket.status] || []
    : employeeTransitions[ticket.status] || [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate("/tickets")}
            className="p-2 rounded-lg border border-borderc-subtle bg-surface-panel hover:bg-surface-elevated"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-sm font-bold text-sky-400">{ticket.reference}</span>
              <StatusBadge value={ticket.priority} />
              <StatusBadge value={ticket.status} />
              {ticket.source === "MONITORING_AUTO" && (
                <span className="px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-400 text-[11px] font-semibold">
                  AUTO-MONITORING
                </span>
              )}
            </div>
            <h1 className="text-lg font-bold mt-0.5">{ticket.title}</h1>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-500">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Left 2 Columns */}
        <div className="lg:col-span-2 space-y-5">
          <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-5 space-y-3">
            <h2 className="text-sm font-semibold">Problem Description</h2>
            <p className="text-xs text-textc-secondary whitespace-pre-wrap leading-relaxed">{ticket.description}</p>
            <div className="pt-2 border-t border-borderc-subtle text-[11px] text-textc-muted">
              <strong>Priority Classification Rationale:</strong> {ticket.priority_rationale}
            </div>
          </div>

          {/* Workflow Transitions */}
          {availableTransitions.length > 0 && (
            <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 space-y-3">
              <h2 className="text-sm font-semibold">Workflow Actions</h2>
              <input
                type="text"
                value={transitionNote}
                onChange={(e) => setTransitionNote(e.target.value)}
                placeholder="Optional troubleshooting or status transition note..."
                className="w-full px-3 py-1.5 rounded-lg border text-xs"
              />
              <div className="flex flex-wrap gap-2">
                {availableTransitions.map((st) => (
                  <button
                    key={st}
                    disabled={transitionMut.isPending}
                    onClick={() => transitionMut.mutate(st)}
                    className="px-3 py-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 text-sky-400 text-xs font-semibold"
                  >
                    {st === "OPEN" ? "Decline Assignment (Return to Open)" : `Move to ${st.replace(/_/g, " ")}`}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Comments */}
          <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-5 space-y-4">
            <h2 className="text-sm font-semibold">Communication & Investigation Notes</h2>
            <div className="space-y-3">
              {ticket.comments.map((c) => (
                <div
                  key={c.id}
                  className={`p-3 rounded-lg border text-xs space-y-1 ${
                    c.is_internal
                      ? "border-amber-500/30 bg-amber-500/5"
                      : "border-borderc-subtle bg-surface-elevated"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">
                      {c.author_name}{" "}
                      {c.is_internal && (
                        <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-500 text-[10px]">
                          INTERNAL NOTE
                        </span>
                      )}
                    </span>
                    <span className="text-[11px] text-textc-muted">{new Date(c.created_at).toLocaleString()}</span>
                  </div>
                  <p className="text-textc-secondary whitespace-pre-wrap">{c.body}</p>
                </div>
              ))}
              {ticket.comments.length === 0 && (
                <div className="text-xs text-textc-muted">No comments yet.</div>
              )}
            </div>

            <div className="pt-3 border-t border-borderc-subtle space-y-2">
              <textarea
                rows={3}
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
                placeholder="Write a reply or troubleshooting update..."
                className="w-full p-2.5 rounded-lg border text-xs"
              />
              <div className="flex items-center justify-between">
                {isStaff ? (
                  <label className="flex items-center gap-2 text-xs text-textc-secondary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isInternal}
                      onChange={(e) => setIsInternal(e.target.checked)}
                    />
                    Internal investigation note (hidden from requester)
                  </label>
                ) : (
                  <span />
                )}
                <button
                  disabled={!commentBody.trim() || commentMut.isPending}
                  onClick={() => commentMut.mutate()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-semibold"
                >
                  <Send className="h-3.5 w-3.5" /> Post Update
                </button>
              </div>
            </div>
          </div>

          {/* Attachments */}
          <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Paperclip className="h-4 w-4" /> Supporting Evidence & Attachments
              </h2>
              <label className="cursor-pointer px-3 py-1.5 rounded-lg border border-borderc-subtle bg-surface-elevated hover:bg-surface-muted text-xs font-medium">
                Upload File
                <input
                  type="file"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) uploadMut.mutate(f);
                  }}
                />
              </label>
            </div>
            <div className="divide-y divide-borderc-subtle">
              {ticket.attachments.map((att) => (
                <div key={att.id} className="py-2 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-medium">{att.original_filename}</div>
                    <div className="text-[11px] text-textc-muted">
                      {Math.round(att.file_size / 1024)} KB • Uploaded by {att.uploaded_by_name}
                    </div>
                  </div>
                  <a
                    href={`${api.baseUrl}/tickets/${ticket.id}/attachments/${att.id}/download/`}
                    className="inline-flex items-center gap-1 text-sky-400 hover:underline"
                  >
                    <Download className="h-3.5 w-3.5" /> Download
                  </a>
                </div>
              ))}
              {ticket.attachments.length === 0 && (
                <div className="text-xs text-textc-muted">No attachments uploaded.</div>
              )}
            </div>
          </div>
        </div>

        {/* Right Metadata & History Sidebar */}
        <div className="space-y-5">
          <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 space-y-2.5 text-xs">
            <h2 className="text-sm font-semibold mb-2">Ticket Details</h2>
            <div className="flex justify-between"><span className="text-textc-muted">Category</span><span>{ticket.category_name}</span></div>
            <div className="flex justify-between"><span className="text-textc-muted">Department</span><span>{ticket.department_name || "—"}</span></div>
            <div className="flex justify-between"><span className="text-textc-muted">Requester</span><span>{ticket.requester_name}</span></div>
            <div className="flex justify-between"><span className="text-textc-muted">Assigned Engineer</span><span>{ticket.assigned_engineer_name || "Unassigned"}</span></div>
            <div className="flex justify-between"><span className="text-textc-muted">Affected Device</span><span>{ticket.device_name ? `${ticket.device_name} (${ticket.device_ip})` : "—"}</span></div>
            <div className="flex justify-between"><span className="text-textc-muted">Response SLA Due</span><span className="font-mono">{ticket.response_due_at ? new Date(ticket.response_due_at).toLocaleString() : "—"}</span></div>
            <div className="flex justify-between"><span className="text-textc-muted">Resolution SLA Due</span><span className="font-mono">{ticket.resolution_due_at ? new Date(ticket.resolution_due_at).toLocaleString() : "—"}</span></div>
            {(ticket.response_breached || ticket.resolution_breached) && (
              <div className="mt-2 p-2 rounded bg-rose-500/15 text-rose-500 flex items-center gap-1.5 font-semibold">
                <ShieldAlert className="h-4 w-4" /> SLA Breach Recorded
              </div>
            )}
          </div>

          {isManagerOrAdmin && (
            <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 space-y-3 text-xs">
              <h2 className="text-sm font-semibold">Manager Controls</h2>
              <div className="space-y-1.5">
                <label className="text-textc-muted block">Reassign Engineer</label>
                <div className="flex gap-2">
                  <select
                    value={selectedEngineer}
                    onChange={(e) => setSelectedEngineer(e.target.value)}
                    className="flex-1 px-2 py-1.5 rounded-lg border text-xs"
                  >
                    <option value="">Select engineer...</option>
                    {engineersData?.results.map((eng) => (
                      <option key={eng.user_id} value={eng.user_id}>
                        {eng.full_name} ({eng.active_workload}/{eng.max_workload})
                      </option>
                    ))}
                  </select>
                  <button
                    disabled={!selectedEngineer || assignMut.isPending}
                    onClick={() => assignMut.mutate()}
                    className="px-3 py-1.5 rounded-lg bg-sky-600 text-white font-semibold disabled:opacity-50"
                  >
                    Assign
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-textc-muted block">Override Priority</label>
                <div className="flex gap-2">
                  <select
                    value={overridePrio}
                    onChange={(e) => setOverridePrio(e.target.value)}
                    className="flex-1 px-2 py-1.5 rounded-lg border text-xs"
                  >
                    <option value="">Select priority...</option>
                    <option value="P1">P1 - Critical</option>
                    <option value="P2">P2 - High</option>
                    <option value="P3">P3 - Medium</option>
                    <option value="P4">P4 - Low</option>
                  </select>
                  <button
                    disabled={!overridePrio || prioMut.isPending}
                    onClick={() => prioMut.mutate()}
                    className="px-3 py-1.5 rounded-lg bg-amber-600 text-white font-semibold disabled:opacity-50"
                  >
                    Apply
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Assignment & Status History */}
          <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 space-y-3 text-xs">
            <h2 className="text-sm font-semibold">Audit & Lifecycle History</h2>
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {ticket.status_history.map((h) => (
                <div key={h.id} className="p-2 rounded bg-surface-elevated border border-borderc-subtle">
                  <div className="font-semibold">
                    {h.previous_status ? `${h.previous_status} → ` : ""}
                    {h.new_status}
                  </div>
                  <div className="text-[11px] text-textc-muted">
                    {h.changed_by_name} • {new Date(h.changed_at).toLocaleString()}
                  </div>
                  {h.notes && <div className="text-textc-secondary mt-0.5">{h.notes}</div>}
                </div>
              ))}
            </div>
            {ticket.assignment_history.length > 0 && (
              <>
                <h3 className="text-xs font-semibold pt-2 border-t border-borderc-subtle">Assignment Log</h3>
                <div className="space-y-2">
                  {ticket.assignment_history.map((a) => (
                    <div key={a.id} className="p-2 rounded bg-surface-elevated border border-borderc-subtle text-[11px]">
                      <div className="font-semibold">{a.assigned_engineer_name || "Unassigned"}</div>
                      <div className="text-textc-secondary">{a.assignment_reason}</div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
