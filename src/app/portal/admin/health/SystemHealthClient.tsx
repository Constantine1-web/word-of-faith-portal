"use client";

import { useState } from "react";
import {
  getIntegrationHealthReport,
  retryFailedIntegrationEventAction,
  retryFailedNotificationAction,
  triggerManualReaperAndDrainAction,
} from "@/app/actions/systemHealth";
import {
  FiActivity,
  FiRefreshCw,
  FiCheckCircle,
  FiAlertTriangle,
  FiMail,
  FiDatabase,
  FiCpu,
  FiPlay,
} from "react-icons/fi";

export default function SystemHealthClient({
  initialReport,
  initialError = "",
}: {
  initialReport: any;
  initialError?: string;
}) {
  const [report, setReport] = useState<any>(initialReport);
  const [error, setError] = useState(initialError);
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);

  const handleRefresh = async () => {
    setBusy(true);
    setError("");
    const res = await getIntegrationHealthReport();
    if (res.success && res.report) {
      setReport(res.report);
    } else {
      setError(res.error || "Failed to refresh telemetry.");
    }
    setBusy(false);
  };

  const handleManualDrain = async () => {
    setBusy(true);
    setError("");
    setSuccess("");
    const res = await triggerManualReaperAndDrainAction();
    if (res.success) {
      await handleRefresh();
      setSuccess(
        `Sweep completed (${res.durationMs}ms): Reaped ${res.reaper?.reapedCount ?? 0} expired CBT attempt(s), processed ${res.outboxDrain?.processedCount ?? 0} outbox event(s), retried ${res.notifyDrain?.sentCount ?? 0} email(s).`
      );
    } else {
      setError(res.error || "Ecosystem sweep failed.");
    }
    setBusy(false);
  };

  const handleRetryOutbox = async (eventId: string) => {
    setBusy(true);
    setError("");
    setSuccess("");
    const res = await retryFailedIntegrationEventAction(eventId);
    if (res.success) {
      setSuccess(`Outbox event ${eventId} processed.`);
      await handleRefresh();
    } else {
      setError(res.error || "Outbox retry failed.");
    }
    setBusy(false);
  };

  const handleRetryNotify = async (deliveryId: string) => {
    setBusy(true);
    setError("");
    setSuccess("");
    const res = await retryFailedNotificationAction(deliveryId);
    if (res.success) {
      setSuccess(`Notification ${deliveryId} dispatched successfully.`);
      await handleRefresh();
    } else {
      setError(res.error || "Notification retry failed.");
    }
    setBusy(false);
  };

  if (!report) {
    return (
      <div className="card" style={{ padding: "2rem" }}>
        <p style={{ color: "var(--status-error-text)", margin: 0 }}>
          {error || "Telemetry unavailable."}
        </p>
      </div>
    );
  }

  const infra = report.infrastructure;
  const anomalies = report.consistencyAnomalies;
  const anomalyTotal =
    (anomalies.approvedApplicationsMissingStudent || 0) +
    (anomalies.approvedPaymentsMissingLedger || 0) +
    (anomalies.staleComputedBroadsheets || 0) +
    (anomalies.expiredActiveCbtAttempts || 0) +
    (anomalies.nonActiveStudentActiveAttempts || 0);

  return (
    <div style={{ display: "grid", gap: "1.5rem" }}>
      {error && (
        <div style={{ background: "var(--status-error-bg)", color: "var(--status-error-text)", border: "1px solid var(--status-error-border)", padding: "0.9rem 1.1rem", borderRadius: "var(--radius-md)", fontWeight: 600 }}>
          {error}
        </div>
      )}
      {success && (
        <div style={{ background: "var(--status-success-bg)", color: "var(--status-success-text)", border: "1px solid var(--status-success-border)", padding: "0.9rem 1.1rem", borderRadius: "var(--radius-md)", fontWeight: 600 }}>
          {success}
        </div>
      )}

      {/* Action Bar */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.75rem" }}>
        <div style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>
          Active Term: <strong>{report.activeTerm?.label || "None"}</strong>
          {report.activeTerm?.isLocked ? " (LOCKED)" : ""} · Refreshed {new Date(report.generatedAt).toLocaleTimeString()}
        </div>
        <div style={{ display: "flex", gap: "0.65rem", flexWrap: "wrap" }}>
          <button type="button" onClick={handleRefresh} disabled={busy} className="btn btn-outline" style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
            <FiRefreshCw /> Refresh Telemetry
          </button>
          <button type="button" onClick={handleManualDrain} disabled={busy} className="btn btn-primary" style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
            <FiPlay /> {busy ? "Running..." : "Run Reaper & Retry Queues"}
          </button>
        </div>
      </div>

      {/* Infrastructure Telemetry Cards */}
      <div className="responsive-grid">
        <div className="card" style={{ padding: "1.2rem" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.85rem", color: "var(--text-muted)" }}>
            <FiDatabase /> PostgreSQL Database
          </div>
          <div style={{ fontSize: "1.25rem", fontWeight: 800, color: "var(--status-success-text)", marginTop: "0.35rem" }}>
            {infra.database.status} ({infra.database.latencyMs} ms)
          </div>
        </div>

        <div className="card" style={{ padding: "1.2rem" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.85rem", color: "var(--text-muted)" }}>
            <FiCpu /> Redis Rate Limit &amp; Session Cache
          </div>
          <div style={{ fontSize: "1.25rem", fontWeight: 800, color: infra.redis.status === "CONNECTED" ? "var(--status-success-text)" : "var(--status-warning-text)", marginTop: "0.35rem" }}>
            {infra.redis.status}{infra.redis.latencyMs !== null ? ` (${infra.redis.latencyMs} ms)` : ""}
          </div>
        </div>

        <div className="card" style={{ padding: "1.2rem" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.85rem", color: "var(--text-muted)" }}>
            <FiMail /> Multi-Channel Notifications &amp; OTP
          </div>
          <div style={{ fontSize: "1.1rem", fontWeight: 800, color: infra.messagingTransport?.anyMessagingConfigured || infra.emailTransport.configured ? "var(--status-success-text)" : "var(--status-warning-text)", marginTop: "0.35rem" }}>
            WA/SMS: {infra.messagingTransport?.anyMessagingConfigured ? "READY" : "UNCONFIGURED"} · Email: {infra.emailTransport.provider}
          </div>
          <div style={{ fontSize: "0.78rem", color: "var(--text-muted)", marginTop: "0.2rem" }}>
            Sent: {report.notifications.stats.SENT} · Failed: {report.notifications.stats.FAILED} · Pending: {report.notifications.stats.PENDING}
            {infra.messagingTransport?.termiiConfigured ? ` · Termii (${infra.messagingTransport.termiiOtpChannel})` : ""}
            {infra.messagingTransport?.metaWhatsAppConfigured ? " · Meta Cloud WA" : ""}
          </div>
        </div>

        <div className="card" style={{ padding: "1.2rem" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.85rem", color: "var(--text-muted)" }}>
            <FiActivity /> Transactional Outbox &amp; Exam Vault
          </div>
          <div style={{ fontSize: "1.15rem", fontWeight: 800, color: "var(--text-heading)", marginTop: "0.35rem" }}>
            {report.outbox.stats.PROCESSED} Processed
          </div>
          <div style={{ fontSize: "0.78rem", color: "var(--text-muted)", marginTop: "0.2rem" }}>
            Pending: {report.outbox.stats.PENDING} · Failed: {report.outbox.stats.FAILED} · Vault: {infra.examVault.configured ? "OK" : "Missing Key"}
          </div>
        </div>
      </div>

      {/* Cross-Module Consistency Matrix */}
      <div className="card" style={{ padding: "1.4rem" }}>
        <h3 style={{ margin: "0 0 0.85rem 0", fontSize: "1.05rem", color: "var(--text-heading)", display: "flex", alignItems: "center", gap: "0.5rem" }}>
          {anomalyTotal === 0 ? <FiCheckCircle color="var(--status-success-text)" /> : <FiAlertTriangle color="var(--status-warning-text)" />}
          Cross-Module Data Integrity Checks
        </h3>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: "0.75rem", fontSize: "0.86rem" }}>
          <div style={{ background: "var(--bg-elevated)", padding: "0.75rem", borderRadius: "var(--radius-sm)", border: "1px solid var(--border-primary)" }}>
            Approved Admissions Missing Student ID: <strong>{anomalies.approvedApplicationsMissingStudent}</strong>
          </div>
          <div style={{ background: "var(--bg-elevated)", padding: "0.75rem", borderRadius: "var(--radius-sm)", border: "1px solid var(--border-primary)" }}>
            Approved Payments Missing Ledger Entry: <strong>{anomalies.approvedPaymentsMissingLedger}</strong>
          </div>
          <div style={{ background: "var(--bg-elevated)", padding: "0.75rem", borderRadius: "var(--radius-sm)", border: "1px solid var(--border-primary)" }}>
            Stale Computed Broadsheets: <strong>{anomalies.staleComputedBroadsheets}</strong>
          </div>
          <div style={{ background: "var(--bg-elevated)", padding: "0.75rem", borderRadius: "var(--radius-sm)", border: "1px solid var(--border-primary)" }}>
            Expired Active CBT Attempts (Awaiting Reaper): <strong>{anomalies.expiredActiveCbtAttempts}</strong>
          </div>
          <div style={{ background: "var(--bg-elevated)", padding: "0.75rem", borderRadius: "var(--radius-sm)", border: "1px solid var(--border-primary)" }}>
            Non-Active Student Active CBT Attempts: <strong>{anomalies.nonActiveStudentActiveAttempts}</strong>
          </div>
          <div style={{ background: "var(--bg-elevated)", padding: "0.75rem", borderRadius: "var(--radius-sm)", border: "1px solid var(--border-primary)" }}>
            Active Pending Staff Invites: <strong>{anomalies.pendingStaffInvitations}</strong>
          </div>
        </div>
      </div>

      {/* Outbox & Notification Retry Queues */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))", gap: "1.25rem" }}>
        <div className="card" style={{ padding: "1.4rem" }}>
          <h3 style={{ margin: "0 0 0.75rem 0", fontSize: "1rem", color: "var(--text-heading)" }}>
            Integration Outbox Attention Queue ({report.outbox.attentionQueue.length})
          </h3>
          {report.outbox.attentionQueue.length === 0 ? (
            <p style={{ color: "var(--text-muted)", fontSize: "0.85rem", margin: 0 }}>
              All integration events have been processed cleanly.
            </p>
          ) : (
            <div style={{ display: "grid", gap: "0.65rem" }}>
              {report.outbox.attentionQueue.map((evt: any) => (
                <div key={evt.id} style={{ border: "1px solid var(--border-primary)", borderRadius: "var(--radius-sm)", padding: "0.75rem", fontSize: "0.82rem" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                    <strong>{evt.eventType}</strong>
                    <span className="badge" style={{ background: "var(--status-warning-bg)", color: "var(--status-warning-text)" }}>{evt.status}</span>
                  </div>
                  <div style={{ color: "var(--text-muted)", marginTop: "0.2rem" }}>
                    {evt.aggregateType}:{evt.aggregateId} · Attempt {evt.attemptCount}
                  </div>
                  {evt.lastError && <div style={{ color: "var(--status-error-text)", marginTop: "0.25rem" }}>{evt.lastError}</div>}
                  <button type="button" onClick={() => handleRetryOutbox(evt.id)} disabled={busy} className="btn btn-outline" style={{ marginTop: "0.45rem", padding: "0.25rem 0.6rem", fontSize: "0.76rem" }}>
                    Retry Event
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card" style={{ padding: "1.4rem" }}>
          <h3 style={{ margin: "0 0 0.75rem 0", fontSize: "1rem", color: "var(--text-heading)" }}>
            Notification Retry Queue ({report.notifications.attentionQueue.length})
          </h3>
          {report.notifications.attentionQueue.length === 0 ? (
            <p style={{ color: "var(--text-muted)", fontSize: "0.85rem", margin: 0 }}>
              Zero failed or queued email deliveries.
            </p>
          ) : (
            <div style={{ display: "grid", gap: "0.65rem" }}>
              {report.notifications.attentionQueue.map((n: any) => (
                <div key={n.id} style={{ border: "1px solid var(--border-primary)", borderRadius: "var(--radius-sm)", padding: "0.75rem", fontSize: "0.82rem" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
                    <strong>[{n.channel || "EMAIL"}] {n.templateKey}</strong>
                    <span className="badge" style={{ background: "var(--status-error-bg)", color: "var(--status-error-text)" }}>{n.status}</span>
                  </div>
                  <div style={{ color: "var(--text-muted)", marginTop: "0.2rem" }}>
                    To: {n.recipient} · Attempts {n.attemptCount}/{n.maxAttempts}
                  </div>
                  {n.lastError && <div style={{ color: "var(--status-error-text)", marginTop: "0.25rem" }}>{n.lastError}</div>}
                  <button type="button" onClick={() => handleRetryNotify(n.id)} disabled={busy} className="btn btn-outline" style={{ marginTop: "0.45rem", padding: "0.25rem 0.6rem", fontSize: "0.76rem" }}>
                    Retry Delivery
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Recent Cron / Worker Runs */}
      <div className="card" style={{ padding: "1.4rem" }}>
        <h3 style={{ margin: "0 0 0.75rem 0", fontSize: "1rem", color: "var(--text-heading)" }}>
          Recent Background Job Executions ({report.cronRuns.length})
        </h3>
        {report.cronRuns.length === 0 ? (
          <p style={{ color: "var(--text-muted)", fontSize: "0.85rem", margin: 0 }}>
            No job execution runs logged yet.
          </p>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.84rem" }}>
              <thead>
                <tr style={{ borderBottom: "1px solid var(--border-primary)", textAlign: "left", color: "var(--text-muted)" }}>
                  <th style={{ padding: "0.5rem" }}>Job Name</th>
                  <th style={{ padding: "0.5rem" }}>Source</th>
                  <th style={{ padding: "0.5rem" }}>Status</th>
                  <th style={{ padding: "0.5rem" }}>Metrics</th>
                  <th style={{ padding: "0.5rem" }}>Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {report.cronRuns.map((run: any) => (
                  <tr key={run.id} style={{ borderBottom: "1px solid var(--border-primary)" }}>
                    <td style={{ padding: "0.55rem", fontFamily: "monospace" }}>{run.jobName}</td>
                    <td style={{ padding: "0.55rem" }}>{run.triggerSource}</td>
                    <td style={{ padding: "0.55rem", fontWeight: 700 }}>{run.status}</td>
                    <td style={{ padding: "0.55rem", fontSize: "0.78rem", color: "var(--text-muted)" }}>
                      {JSON.stringify(run.metrics || {})}
                    </td>
                    <td style={{ padding: "0.55rem", color: "var(--text-muted)" }}>{new Date(run.startedAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
