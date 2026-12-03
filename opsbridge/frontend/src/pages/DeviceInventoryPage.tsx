import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Plus, Power, Wrench, X } from "lucide-react";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { useAuth } from "../context/AuthContext";
import type { NetworkDevice, PaginatedResponse } from "../types";

export const DeviceInventoryPage: React.FC = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const qc = useQueryClient();
  const isAdmin = user?.role_code === "ADMIN";
  const isManagerOrAdmin = user?.role_code === "ADMIN" || user?.role_code === "IT_MANAGER";

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [showModal, setShowModal] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [hostname, setHostname] = useState("");
  const [ipAddress, setIpAddress] = useState("");
  const [category, setCategory] = useState("");
  const [criticality, setCriticality] = useState("MEDIUM");
  const [location, setLocation] = useState("");
  const [method, setMethod] = useState("SIMULATED");
  const [tcpPort, setTcpPort] = useState("");

  const params = new URLSearchParams({ page_size: "50" });
  if (search) params.set("search", search);
  if (statusFilter) params.set("status", statusFilter);

  const { data } = useQuery({
    queryKey: ["devices", search, statusFilter],
    queryFn: () => api.get<PaginatedResponse<NetworkDevice>>(`/devices/?${params.toString()}`),
  });

  const { data: categories } = useQuery({
    queryKey: ["device-categories"],
    queryFn: () => api.get<Array<{ id: number; name: string }>>("/device-categories/"),
  });

  const createMut = useMutation({
    mutationFn: () =>
      api.post("/devices/", {
        name,
        hostname,
        ip_address: ipAddress,
        category: Number(category),
        criticality,
        location,
        status: "ONLINE",
        monitoring_config: {
          method,
          tcp_port: method === "TCP" && tcpPort ? Number(tcpPort) : null,
          interval_seconds: 60,
          failure_threshold: 3,
          recovery_threshold: 2,
        },
      }),
    onSuccess: () => {
      setShowModal(false);
      setName("");
      setHostname("");
      setIpAddress("");
      setLocation("");
      setFormError(null);
      qc.invalidateQueries({ queryKey: ["devices"] });
    },
    onError: (e: Error) => setFormError(e.message),
  });

  const maintMut = useMutation({
    mutationFn: (id: number) => api.post(`/devices/${id}/toggle_maintenance/`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["devices"] }),
  });

  const deactivateMut = useMutation({
    mutationFn: (id: number) => api.post(`/devices/${id}/deactivate/`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["devices"] }),
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">Network Device Inventory</h1>
          <p className="text-xs text-textc-muted">
            Authorised corporate network assets, monitoring thresholds, and operational status.
          </p>
        </div>
        {isAdmin && (
          <button
            onClick={() => setShowModal(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold"
          >
            <Plus className="h-4 w-4" /> Register Device
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl border border-borderc-subtle bg-surface-panel p-3">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter by name, hostname, IP..."
          className="sm:col-span-2 px-3 py-1.5 rounded-lg border text-xs"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-1.5 rounded-lg border text-xs"
        >
          <option value="">All Statuses</option>
          <option value="ONLINE">Online</option>
          <option value="DEGRADED">Degraded</option>
          <option value="OFFLINE">Offline</option>
          <option value="MAINTENANCE">Maintenance</option>
          <option value="UNKNOWN">Unknown</option>
        </select>
      </div>

      <div className="rounded-xl border border-borderc-subtle bg-surface-panel overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-borderc-subtle bg-surface-elevated text-textc-muted uppercase text-[11px]">
            <tr>
              <th className="p-3">Device</th>
              <th className="p-3">IP Address</th>
              <th className="p-3">Category</th>
              <th className="p-3">Criticality</th>
              <th className="p-3">Monitoring</th>
              <th className="p-3">Status</th>
              <th className="p-3">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-borderc-subtle">
            {data?.results.map((dev) => (
              <tr key={dev.id} className="hover:bg-surface-elevated/60">
                <td className="p-3 cursor-pointer" onClick={() => navigate(`/devices/${dev.id}`)}>
                  <div className="font-semibold text-sky-400 hover:underline">{dev.name}</div>
                  <div className="text-[11px] font-mono text-textc-muted">{dev.hostname}</div>
                </td>
                <td className="p-3 font-mono">{dev.ip_address}</td>
                <td className="p-3">{dev.category_name}</td>
                <td className="p-3"><StatusBadge value={dev.criticality} /></td>
                <td className="p-3 font-mono">
                  {dev.monitoring_config.method} / {dev.monitoring_config.interval_seconds}s
                </td>
                <td className="p-3">
                  <StatusBadge value={dev.status} />
                  {!dev.is_active && <span className="ml-1 text-[10px] text-rose-500">(Inactive)</span>}
                </td>
                <td className="p-3">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => navigate(`/devices/${dev.id}`)}
                      className="px-2 py-1 rounded border border-borderc-subtle hover:bg-surface-muted"
                    >
                      Inspect
                    </button>
                    {isManagerOrAdmin && (
                      <button
                        onClick={() => maintMut.mutate(dev.id)}
                        title="Toggle Maintenance"
                        className="p-1.5 rounded border border-borderc-subtle hover:bg-surface-muted text-indigo-400"
                      >
                        <Wrench className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {isAdmin && (
                      <button
                        onClick={() => deactivateMut.mutate(dev.id)}
                        title={dev.is_active ? "Deactivate" : "Activate"}
                        className="p-1.5 rounded border border-borderc-subtle hover:bg-surface-muted text-amber-500"
                      >
                        <Power className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-xl border border-borderc-subtle bg-surface-panel p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold">Register Network Device</h2>
              <button onClick={() => setShowModal(false)}><X className="h-4 w-4" /></button>
            </div>
            {formError && <div className="p-2 rounded bg-rose-500/10 text-rose-500">{formError}</div>}
            <div className="grid grid-cols-2 gap-3">
              <input placeholder="Device Name *" value={name} onChange={(e) => setName(e.target.value)} className="px-3 py-2 rounded-lg border" />
              <input placeholder="Hostname *" value={hostname} onChange={(e) => setHostname(e.target.value)} className="px-3 py-2 rounded-lg border" />
              <input placeholder="IP Address (e.g. 192.168.10.50) *" value={ipAddress} onChange={(e) => setIpAddress(e.target.value)} className="px-3 py-2 rounded-lg border font-mono" />
              <select value={category} onChange={(e) => setCategory(e.target.value)} className="px-3 py-2 rounded-lg border">
                <option value="">Select category...</option>
                {categories?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <select value={criticality} onChange={(e) => setCriticality(e.target.value)} className="px-3 py-2 rounded-lg border">
                <option value="CRITICAL">Critical</option>
                <option value="HIGH">High</option>
                <option value="MEDIUM">Medium</option>
                <option value="LOW">Low</option>
              </select>
              <input placeholder="Location" value={location} onChange={(e) => setLocation(e.target.value)} className="px-3 py-2 rounded-lg border" />
              <select value={method} onChange={(e) => setMethod(e.target.value)} className="px-3 py-2 rounded-lg border">
                <option value="SIMULATED">Simulated (Default)</option>
                <option value="ICMP">ICMP Ping</option>
                <option value="TCP">TCP Port Check</option>
              </select>
              {method === "TCP" && (
                <input type="number" placeholder="TCP Port (e.g. 443)" value={tcpPort} onChange={(e) => setTcpPort(e.target.value)} className="px-3 py-2 rounded-lg border font-mono" />
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setShowModal(false)} className="px-3 py-1.5 rounded-lg border border-borderc-subtle">Cancel</button>
              <button onClick={() => createMut.mutate()} className="px-4 py-1.5 rounded-lg bg-sky-600 text-white font-semibold">Save Device</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
