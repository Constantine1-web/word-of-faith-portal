import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { useAuth } from "../context/AuthContext";
import type { PaginatedResponse } from "../types";

export const SystemSettingsPage: React.FC = () => {
  const qc = useQueryClient();
  const { user, refreshSystemStatus, refreshUser } = useAuth();
  const [newCidr, setNewCidr] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [mfaSecret, setMfaSecret] = useState<string | null>(null);
  const [mfaUri, setMfaUri] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  const settingsQuery = useQuery({
    queryKey: ["system-settings"],
    queryFn: () =>
      api.get<{
        settings: Array<{ id: number; key: string; value: unknown; description: string }>;
        integrations: { slack_configured: boolean; whatsapp_configured: boolean; email_configured: boolean };
      }>("/settings/"),
  });

  const slaQuery = useQuery({
    queryKey: ["sla-configs"],
    queryFn: () =>
      api.get<Array<{ id: number; priority: string; name: string; response_target_minutes: number; resolution_target_minutes: number }>>("/sla-configs/"),
  });

  const allowlistQuery = useQuery({
    queryKey: ["monitoring-allowlist"],
    queryFn: () =>
      api.get<PaginatedResponse<{ id: number; cidr: string; description: string; is_active: boolean }>>("/monitoring/allowlist/"),
  });

  const updateSettingMut = useMutation({
    mutationFn: (payload: Record<string, unknown>) => api.patch("/settings/", { settings: payload }),
    onSuccess: async () => {
      setMsg("Operational settings updated.");
      qc.invalidateQueries({ queryKey: ["system-settings"] });
      await refreshSystemStatus();
    },
  });

  const addCidrMut = useMutation({
    mutationFn: () => api.post("/monitoring/allowlist/", { cidr: newCidr, description: newDesc, is_active: true }),
    onSuccess: () => {
      setNewCidr("");
      setNewDesc("");
      qc.invalidateQueries({ queryKey: ["monitoring-allowlist"] });
    },
  });

  const delCidrMut = useMutation({
    mutationFn: (id: number) => api.del(`/monitoring/allowlist/${id}/`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["monitoring-allowlist"] }),
  });

  const settingsMap = Object.fromEntries((settingsQuery.data?.settings || []).map((s) => [s.key, s.value]));
  const mode = String(settingsMap.monitoring_mode || "SIMULATION");
  const autoResolve = Boolean(settingsMap.auto_resolve_on_recovery);

  return (
    <div className="space-y-5 max-w-5xl">
      <div>
        <h1 className="text-xl font-bold tracking-tight">System Settings & Security Boundaries</h1>
        <p className="text-xs text-textc-muted">
          Configure monitoring mode, real-target IP allowlists, SLA targets, business hours, and review integration status.
        </p>
      </div>

      {msg && <div className="p-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-500">{msg}</div>}

      {/* Monitoring Mode & Recovery Policy */}
      <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-5 space-y-4 text-xs">
        <h2 className="text-sm font-semibold">Monitoring Engine Mode</h2>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="font-semibold">Operating Mode: {mode}</div>
            <div className="text-textc-muted">
              Simulation Mode is default and safe. Real Mode restricts ICMP/TCP probes strictly to approved Allowlist IPs.
            </div>
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => updateSettingMut.mutate({ monitoring_mode: "SIMULATION" })}
              className={`px-3 py-1.5 rounded-lg border font-semibold ${mode === "SIMULATION" ? "bg-amber-500 text-slate-950 border-amber-500" : "border-borderc-subtle"}`}
            >
              Simulation Mode (Default)
            </button>
            <button
              onClick={() => updateSettingMut.mutate({ monitoring_mode: "REAL" })}
              className={`px-3 py-1.5 rounded-lg border font-semibold ${mode === "REAL" ? "bg-emerald-600 text-white border-emerald-600" : "border-borderc-subtle"}`}
            >
              Real Monitoring Mode
            </button>
          </div>
        </div>

        <div className="pt-3 border-t border-borderc-subtle flex items-center justify-between">
          <div>
            <div className="font-semibold">Auto-Resolve Incidents on Recovery</div>
            <div className="text-textc-muted">
              When disabled (recommended), recovered incidents wait for engineer verification before closing.
            </div>
          </div>
          <button
            onClick={() => updateSettingMut.mutate({ auto_resolve_on_recovery: !autoResolve })}
            className={`px-3 py-1.5 rounded-lg border font-semibold ${autoResolve ? "bg-sky-600 text-white" : "border-borderc-subtle"}`}
          >
            {autoResolve ? "Enabled" : "Disabled (Manual Verification)"}
          </button>
        </div>
      </div>

      {/* Real Monitoring IP Allowlist */}
      <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-5 space-y-3 text-xs">
        <h2 className="text-sm font-semibold">Authorised Target Allowlist (Real Monitoring Mode)</h2>
        <div className="flex flex-wrap gap-2">
          <input
            value={newCidr}
            onChange={(e) => setNewCidr(e.target.value)}
            placeholder="CIDR or IP (e.g. 192.168.10.0/24)"
            className="px-3 py-1.5 rounded-lg border font-mono"
          />
          <input
            value={newDesc}
            onChange={(e) => setNewDesc(e.target.value)}
            placeholder="Description"
            className="flex-1 min-w-[180px] px-3 py-1.5 rounded-lg border"
          />
          <button
            disabled={!newCidr.trim()}
            onClick={() => addCidrMut.mutate()}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-sky-600 text-white font-semibold disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" /> Add Allowlist
          </button>
        </div>
        <div className="divide-y divide-borderc-subtle">
          {allowlistQuery.data?.results.map((item) => (
            <div key={item.id} className="py-2 flex items-center justify-between">
              <div>
                <span className="font-mono font-semibold">{item.cidr}</span>{" "}
                <span className="text-textc-muted">— {item.description}</span>
              </div>
              <button onClick={() => delCidrMut.mutate(item.id)} className="text-rose-500 hover:underline inline-flex items-center gap-1">
                <Trash2 className="h-3.5 w-3.5" /> Remove
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* SLA Targets */}
      <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-5 space-y-3 text-xs">
        <h2 className="text-sm font-semibold">SLA Target Configuration (Business Minutes)</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {slaQuery.data?.map((s) => (
            <div key={s.id} className="p-3 rounded-lg border border-borderc-subtle bg-surface-elevated space-y-1">
              <StatusBadge value={s.priority} />
              <div className="font-semibold mt-1">{s.name}</div>
              <div className="text-textc-muted font-mono">Response: {s.response_target_minutes} min</div>
              <div className="text-textc-muted font-mono">Resolution: {s.resolution_target_minutes} min</div>
            </div>
          ))}
        </div>
      </div>

      {/* Integration Status (Env-only secrets) */}
      <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-5 space-y-3 text-xs">
        <h2 className="text-sm font-semibold">External Notification Providers (Configured via Environment Variables)</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="p-3 rounded-lg border border-borderc-subtle bg-surface-elevated flex justify-between items-center">
            <span>Slack Webhook</span>
            <StatusBadge value={settingsQuery.data?.integrations.slack_configured ? "ONLINE" : "SIMULATED"} />
          </div>
          <div className="p-3 rounded-lg border border-borderc-subtle bg-surface-elevated flex justify-between items-center">
            <span>Twilio WhatsApp</span>
            <StatusBadge value={settingsQuery.data?.integrations.whatsapp_configured ? "ONLINE" : "SIMULATED"} />
          </div>
          <div className="p-3 rounded-lg border border-borderc-subtle bg-surface-elevated flex justify-between items-center">
            <span>SMTP Email</span>
            <StatusBadge value={settingsQuery.data?.integrations.email_configured ? "ONLINE" : "SIMULATED"} />
          </div>
        </div>
      </div>

      {/* Security: TOTP MFA & OpenAPI Docs */}
      <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-5 space-y-3 text-xs">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold">Two-Factor Authentication (TOTP MFA) & API Contract</h2>
            <p className="text-textc-muted">
              Protect Admin & Manager accounts with authenticator-app TOTP codes, and inspect the live OpenAPI 3 specification.
            </p>
          </div>
          <a
            href={`${api.baseUrl}/docs/`}
            target="_blank"
            rel="noreferrer"
            className="px-3 py-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 text-sky-400 font-semibold"
          >
            OpenAPI Swagger Docs
          </a>
        </div>

        <div className="pt-2 border-t border-borderc-subtle flex flex-wrap items-center justify-between gap-3">
          <div>
            MFA Status:{" "}
            <StatusBadge value={user?.mfa_enabled ? "ONLINE" : "UNKNOWN"} />
          </div>
          <div className="flex flex-wrap gap-2">
            {!user?.mfa_enabled ? (
              <button
                onClick={async () => {
                  const res = await api.post<{ secret: string; provisioning_uri: string }>("/auth/mfa/setup/");
                  setMfaSecret(res.secret);
                  setMfaUri(res.provisioning_uri);
                }}
                className="px-3 py-1.5 rounded-lg bg-sky-600 text-white font-semibold"
              >
                Enable TOTP MFA
              </button>
            ) : (
              <button
                onClick={async () => {
                  await api.post("/auth/mfa/disable/");
                  setMfaSecret(null);
                  setMfaUri(null);
                  await refreshUser();
                  setMsg("TOTP MFA disabled.");
                }}
                className="px-3 py-1.5 rounded-lg bg-rose-600 text-white font-semibold"
              >
                Disable MFA
              </button>
            )}
          </div>
        </div>

        {mfaSecret && (
          <div className="p-3 rounded-lg border border-sky-500/30 bg-sky-500/5 space-y-2">
            <div>
              <strong>Authenticator Secret:</strong> <span className="font-mono">{mfaSecret}</span>
            </div>
            {mfaUri && <div className="text-[11px] font-mono text-textc-muted break-all">{mfaUri}</div>}
            <div className="flex gap-2">
              <input
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value)}
                placeholder="Enter 6-digit code to confirm"
                maxLength={6}
                className="px-3 py-1.5 rounded-lg border font-mono"
              />
              <button
                onClick={async () => {
                  await api.post("/auth/mfa/confirm/", { otp_code: mfaCode });
                  setMfaSecret(null);
                  setMfaUri(null);
                  setMfaCode("");
                  await refreshUser();
                  setMsg("TOTP MFA enabled and verified.");
                }}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold"
              >
                Verify & Activate
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
