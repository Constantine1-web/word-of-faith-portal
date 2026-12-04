import React, { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";

export const SubmitTicketPage: React.FC = () => {
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [department, setDepartment] = useState("");
  const [affectedDevice, setAffectedDevice] = useState("");
  const [location, setLocation] = useState("");
  const [contactInfo, setContactInfo] = useState("");
  const [perceivedSeverity, setPerceivedSeverity] = useState("MEDIUM");
  const [businessImpact, setBusinessImpact] = useState("INDIVIDUAL");
  const [affectedUsersCount, setAffectedUsersCount] = useState(1);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<{ suggested_priority: string; rationale: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data: categories } = useQuery({
    queryKey: ["ticket-categories"],
    queryFn: () => api.get<Array<{ id: number; name: string }>>("/ticket-categories/"),
  });
  const { data: departments } = useQuery({
    queryKey: ["departments"],
    queryFn: () => api.get<{ results: Array<{ id: number; name: string }> }>("/departments/"),
  });
  const { data: devices } = useQuery({
    queryKey: ["device-options"],
    queryFn: () => api.get<Array<{ id: number; name: string; ip_address: string; category_name: string }>>("/devices/options/"),
  });

  const similarQuery = useQuery({
    queryKey: ["similar-tickets", title, category, affectedDevice],
    queryFn: () => {
      const p = new URLSearchParams();
      if (title.trim().length >= 3) p.set("q", title.trim());
      if (category) p.set("category", category);
      if (affectedDevice) p.set("device", affectedDevice);
      return api.get<{ results: Array<{ id: number; reference: string; title: string; resolution_notes: string }> }>(
        `/tickets/similar/?${p.toString()}`
      );
    },
    enabled: title.trim().length >= 4 || Boolean(category),
  });

  useEffect(() => {
    if (!category) return;
    api
      .post<{ suggested_priority: string; rationale: string }>("/tickets/preview-priority/", {
        category: Number(category),
        affected_device: affectedDevice ? Number(affectedDevice) : null,
        perceived_severity: perceivedSeverity,
        business_impact: businessImpact,
        affected_users_count: affectedUsersCount,
      })
      .then(setPreview)
      .catch(() => {});
  }, [category, affectedDevice, perceivedSeverity, businessImpact, affectedUsersCount]);

  const submitMut = useMutation({
    mutationFn: async () => {
      const created = await api.post<{ id: number }>("/tickets/", {
        title,
        description,
        category: Number(category),
        department: department ? Number(department) : null,
        affected_device: affectedDevice ? Number(affectedDevice) : null,
        location,
        contact_info: contactInfo,
        perceived_severity: perceivedSeverity,
        business_impact: businessImpact,
        affected_users_count: affectedUsersCount,
      });
      if (file) {
        const fd = new FormData();
        fd.append("file", file);
        await api.post(`/tickets/${created.id}/attachments/`, fd);
      }
      return created;
    },
    onSuccess: (created) => navigate(`/tickets/${created.id}`),
    onError: (e: Error) => setError(e.message),
  });

  return (
    <div className="max-w-3xl space-y-5">
      <div>
        <h1 className="text-xl font-bold tracking-tight">Submit IT Support Request</h1>
        <p className="text-xs text-textc-muted">
          Report a technical issue. OpsBridge automatically calculates suggested priority and routes to the best-fit engineer.
        </p>
      </div>

      {error && <div className="p-3 rounded-lg border border-rose-500/40 bg-rose-500/10 text-xs text-rose-500">{error}</div>}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitMut.mutate();
        }}
        className="rounded-xl border border-borderc-subtle bg-surface-panel p-6 space-y-4 text-xs"
      >
        <div className="space-y-1.5">
          <label className="font-semibold block">Ticket Title *</label>
          <input
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Brief summary of the issue"
            className="w-full px-3 py-2 rounded-lg border"
          />
        </div>

        {similarQuery.data && similarQuery.data.results.length > 0 && (
          <div className="p-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 space-y-1.5">
            <div className="font-semibold text-emerald-500">Possible Existing Solutions (Knowledge Base)</div>
            {similarQuery.data.results.map((s) => (
              <div key={s.id} className="text-[11px] text-textc-secondary">
                <span className="font-mono text-sky-400 mr-1.5">{s.reference}</span>
                <span className="font-medium">{s.title}</span>
                {s.resolution_notes && <span className="text-textc-muted"> — {s.resolution_notes}</span>}
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="font-semibold block">Issue Category *</label>
            <select
              required
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border"
            >
              <option value="">Select category...</option>
              {categories?.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <label className="font-semibold block">Affected Department</label>
            <select
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border"
            >
              <option value="">Use my department</option>
              {departments?.results.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="font-semibold block">Affected Device (Optional)</label>
            <select
              value={affectedDevice}
              onChange={(e) => setAffectedDevice(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border"
            >
              <option value="">None / General software</option>
              {devices?.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.ip_address}) - {d.category_name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <label className="font-semibold block">Location</label>
            <input
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="e.g. Floor 2 - Finance Wing"
              className="w-full px-3 py-2 rounded-lg border"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <label className="font-semibold block">Perceived Severity</label>
            <select
              value={perceivedSeverity}
              onChange={(e) => setPerceivedSeverity(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border"
            >
              <option value="LOW">Low</option>
              <option value="MEDIUM">Medium</option>
              <option value="HIGH">High</option>
              <option value="CRITICAL">Critical</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <label className="font-semibold block">Business Impact</label>
            <select
              value={businessImpact}
              onChange={(e) => setBusinessImpact(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border"
            >
              <option value="INDIVIDUAL">Individual User</option>
              <option value="TEAM">Small Team</option>
              <option value="DEPARTMENT">Entire Department</option>
              <option value="ORGANIZATION">Organization-Wide</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <label className="font-semibold block">Affected Users</label>
            <input
              type="number"
              min={1}
              max={10000}
              value={affectedUsersCount}
              onChange={(e) => setAffectedUsersCount(Number(e.target.value) || 1)}
              className="w-full px-3 py-2 rounded-lg border"
            />
          </div>
        </div>

        {preview && (
          <div className="p-3 rounded-lg border border-sky-500/30 bg-sky-500/5 flex items-center justify-between gap-3">
            <div>
              <div className="font-semibold text-sky-400">Rule-Based Priority Preview</div>
              <div className="text-[11px] text-textc-muted">{preview.rationale}</div>
            </div>
            <StatusBadge value={preview.suggested_priority} />
          </div>
        )}

        <div className="space-y-1.5">
          <label className="font-semibold block">Detailed Problem Description *</label>
          <textarea
            required
            rows={4}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe symptoms, error messages, and when the issue started..."
            className="w-full p-3 rounded-lg border"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="font-semibold block">Contact Information</label>
            <input
              value={contactInfo}
              onChange={(e) => setContactInfo(e.target.value)}
              placeholder="Extension or phone number"
              className="w-full px-3 py-2 rounded-lg border"
            />
          </div>
          <div className="space-y-1.5">
            <label className="font-semibold block">Supporting Attachment (Max 5MB)</label>
            <input
              type="file"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
              className="w-full px-3 py-1.5 rounded-lg border text-xs"
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => navigate("/tickets")}
            className="px-4 py-2 rounded-lg border border-borderc-subtle"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitMut.isPending}
            className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-semibold"
          >
            {submitMut.isPending ? "Submitting..." : "Submit Support Ticket"}
          </button>
        </div>
      </form>
    </div>
  );
};
