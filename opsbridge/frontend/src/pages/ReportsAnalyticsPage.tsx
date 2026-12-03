import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, FileText } from "lucide-react";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";

interface ReportSummary {
  period: { start_date: string; end_date: string };
  summary: {
    total_tickets: number;
    resolved_tickets: number;
    incidents_detected: number;
    sla_compliance_pct: number;
    mtta_minutes: number;
    mttr_minutes: number;
  };
  device_availability: Array<{
    device_id: number;
    name: string;
    ip_address: string;
    category: string;
    current_status: string;
    total_checks: number;
    failed_checks: number;
    availability_pct: number;
    avg_latency_ms: number | null;
    incident_count: number;
    estimated_downtime_minutes: number;
  }>;
  engineer_performance: Array<{
    engineer_id: number;
    full_name: string;
    specialisation: string;
    assigned_count: number;
    resolved_count: number;
    avg_resolution_minutes: number;
    sla_compliance_pct: number;
  }>;
  methodology: Record<string, string>;
}

export const ReportsAnalyticsPage: React.FC = () => {
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");

  const params = new URLSearchParams();
  if (startDate) params.set("start_date", startDate);
  if (endDate) params.set("end_date", endDate);

  const { data } = useQuery({
    queryKey: ["reports-summary", startDate, endDate],
    queryFn: () => api.get<ReportSummary>(`/reports/summary/?${params.toString()}`),
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Operational Reports & Analytics</h1>
          <p className="text-xs text-textc-muted">
            Auditable metrics calculated directly from database ticket, SLA, and monitoring records.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="px-2.5 py-1.5 rounded-lg border" />
          <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="px-2.5 py-1.5 rounded-lg border" />
          <a
            href={`${api.baseUrl}/reports/export/csv/?report_type=tickets&${params.toString()}`}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-borderc-subtle bg-surface-panel hover:bg-surface-elevated font-semibold"
          >
            <Download className="h-3.5 w-3.5" /> Tickets CSV
          </a>
          <a
            href={`${api.baseUrl}/reports/export/csv/?report_type=devices&${params.toString()}`}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-borderc-subtle bg-surface-panel hover:bg-surface-elevated font-semibold"
          >
            <Download className="h-3.5 w-3.5" /> Devices CSV
          </a>
          <a
            href={`${api.baseUrl}/reports/export/pdf/?${params.toString()}`}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-sky-600 text-white font-semibold"
          >
            <FileText className="h-3.5 w-3.5" /> Export PDF
          </a>
        </div>
      </div>

      {data && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
              <div className="text-[11px] text-textc-muted">Total Tickets</div>
              <div className="text-xl font-bold font-mono">{data.summary.total_tickets}</div>
            </div>
            <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
              <div className="text-[11px] text-textc-muted">Resolved</div>
              <div className="text-xl font-bold font-mono text-emerald-500">{data.summary.resolved_tickets}</div>
            </div>
            <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
              <div className="text-[11px] text-textc-muted">Incidents</div>
              <div className="text-xl font-bold font-mono text-amber-500">{data.summary.incidents_detected}</div>
            </div>
            <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
              <div className="text-[11px] text-textc-muted">SLA Compliance</div>
              <div className="text-xl font-bold font-mono">{data.summary.sla_compliance_pct}%</div>
            </div>
            <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
              <div className="text-[11px] text-textc-muted">MTTA (Response)</div>
              <div className="text-xl font-bold font-mono">{data.summary.mtta_minutes}m</div>
            </div>
            <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
              <div className="text-[11px] text-textc-muted">MTTR (Resolve)</div>
              <div className="text-xl font-bold font-mono">{data.summary.mttr_minutes}m</div>
            </div>
          </div>

          <div className="rounded-xl border border-borderc-subtle bg-surface-panel overflow-x-auto">
            <div className="p-3 border-b border-borderc-subtle font-semibold text-sm">Device Availability & Downtime</div>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-borderc-subtle bg-surface-elevated text-textc-muted text-[11px] uppercase">
                <tr>
                  <th className="p-3">Device</th>
                  <th className="p-3">IP</th>
                  <th className="p-3">Status</th>
                  <th className="p-3">Checks</th>
                  <th className="p-3">Availability</th>
                  <th className="p-3">Avg Latency</th>
                  <th className="p-3">Incidents</th>
                  <th className="p-3">Downtime</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-borderc-subtle">
                {data.device_availability.map((d) => (
                  <tr key={d.device_id}>
                    <td className="p-3 font-semibold">{d.name}</td>
                    <td className="p-3 font-mono">{d.ip_address}</td>
                    <td className="p-3"><StatusBadge value={d.current_status} /></td>
                    <td className="p-3 font-mono">{d.total_checks} ({d.failed_checks} fail)</td>
                    <td className="p-3 font-mono">{d.availability_pct}%</td>
                    <td className="p-3 font-mono">{d.avg_latency_ms ?? "—"} ms</td>
                    <td className="p-3 font-mono">{d.incident_count}</td>
                    <td className="p-3 font-mono">{d.estimated_downtime_minutes}m</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="rounded-xl border border-borderc-subtle bg-surface-panel overflow-x-auto">
            <div className="p-3 border-b border-borderc-subtle font-semibold text-sm">Engineer Performance</div>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-borderc-subtle bg-surface-elevated text-textc-muted text-[11px] uppercase">
                <tr>
                  <th className="p-3">Engineer</th>
                  <th className="p-3">Specialisation</th>
                  <th className="p-3">Assigned</th>
                  <th className="p-3">Resolved</th>
                  <th className="p-3">Avg Resolution</th>
                  <th className="p-3">SLA Compliance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-borderc-subtle">
                {data.engineer_performance.map((e) => (
                  <tr key={e.engineer_id}>
                    <td className="p-3 font-semibold">{e.full_name}</td>
                    <td className="p-3">{e.specialisation}</td>
                    <td className="p-3 font-mono">{e.assigned_count}</td>
                    <td className="p-3 font-mono">{e.resolved_count}</td>
                    <td className="p-3 font-mono">{e.avg_resolution_minutes}m</td>
                    <td className="p-3 font-mono">{e.sla_compliance_pct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 text-xs space-y-1">
            <div className="font-semibold">Calculation Methodology</div>
            {Object.entries(data.methodology).map(([k, v]) => (
              <div key={k} className="text-textc-muted">
                <strong className="uppercase text-textc-secondary">{k}:</strong> {v}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
};
