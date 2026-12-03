import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Power, X } from "lucide-react";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import type { PaginatedResponse, User } from "../types";

export const UserManagementPage: React.FC = () => {
  const qc = useQueryClient();
  const [showUserModal, setShowUserModal] = useState(false);
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [roleCode, setRoleCode] = useState("EMPLOYEE");
  const [department, setDepartment] = useState("");
  const [specialisation, setSpecialisation] = useState("INFRASTRUCTURE");
  const [error, setError] = useState<string | null>(null);

  const usersQuery = useQuery({
    queryKey: ["users"],
    queryFn: () => api.get<PaginatedResponse<User>>("/users/?page_size=50"),
  });

  const deptsQuery = useQuery({
    queryKey: ["departments"],
    queryFn: () => api.get<PaginatedResponse<{ id: number; name: string; code: string; member_count: number }>>("/departments/?page_size=50"),
  });

  const createUserMut = useMutation({
    mutationFn: () =>
      api.post("/users/", {
        email,
        full_name: fullName,
        password,
        role_code: roleCode,
        department: department ? Number(department) : null,
        specialisation,
      }),
    onSuccess: () => {
      setShowUserModal(false);
      setEmail("");
      setFullName("");
      setPassword("");
      setError(null);
      qc.invalidateQueries({ queryKey: ["users"] });
    },
    onError: (e: Error) => setError(e.message),
  });

  const toggleActiveMut = useMutation({
    mutationFn: (id: number) => api.post(`/users/${id}/toggle_active/`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["users"] }),
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">User & Department Management</h1>
          <p className="text-xs text-textc-muted">Role-based accounts, departments, and account activation controls.</p>
        </div>
        <button
          onClick={() => setShowUserModal(true)}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold"
        >
          <Plus className="h-4 w-4" /> Create User
        </button>
      </div>

      <div className="rounded-xl border border-borderc-subtle bg-surface-panel overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-borderc-subtle bg-surface-elevated text-textc-muted text-[11px] uppercase">
            <tr>
              <th className="p-3">Full Name</th>
              <th className="p-3">Email</th>
              <th className="p-3">Role</th>
              <th className="p-3">Department</th>
              <th className="p-3">Status</th>
              <th className="p-3">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-borderc-subtle">
            {usersQuery.data?.results.map((u) => (
              <tr key={u.id}>
                <td className="p-3 font-semibold">{u.full_name}</td>
                <td className="p-3 font-mono">{u.email}</td>
                <td className="p-3"><StatusBadge value={u.role_code === "ADMIN" ? "CRITICAL" : u.role_code === "IT_MANAGER" ? "HIGH" : "INFO"} /> <span className="ml-1">{u.role_name}</span></td>
                <td className="p-3">{u.department_name || "—"}</td>
                <td className="p-3"><StatusBadge value={u.is_active ? "ONLINE" : "OFFLINE"} /></td>
                <td className="p-3">
                  <button
                    onClick={() => toggleActiveMut.mutate(u.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-borderc-subtle hover:bg-surface-muted"
                  >
                    <Power className="h-3.5 w-3.5" /> {u.is_active ? "Deactivate" : "Activate"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4">
        <h2 className="text-sm font-semibold mb-3">Departments</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs">
          {deptsQuery.data?.results.map((d) => (
            <div key={d.id} className="p-3 rounded-lg border border-borderc-subtle bg-surface-elevated">
              <div className="font-bold">{d.name}</div>
              <div className="font-mono text-[11px] text-textc-muted">{d.code} • {d.member_count} members</div>
            </div>
          ))}
        </div>
      </div>

      {showUserModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-borderc-subtle bg-surface-panel p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold">Create OpsBridge Account</h2>
              <button onClick={() => setShowUserModal(false)}><X className="h-4 w-4" /></button>
            </div>
            {error && <div className="p-2 rounded bg-rose-500/10 text-rose-500">{error}</div>}
            <div className="space-y-3">
              <input placeholder="Full Name *" value={fullName} onChange={(e) => setFullName(e.target.value)} className="w-full px-3 py-2 rounded-lg border" />
              <input placeholder="Email *" type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="w-full px-3 py-2 rounded-lg border" />
              <input placeholder="Initial Password (min 8 chars) *" type="password" value={password} onChange={(e) => setPassword(e.target.value)} className="w-full px-3 py-2 rounded-lg border" />
              <select value={roleCode} onChange={(e) => setRoleCode(e.target.value)} className="w-full px-3 py-2 rounded-lg border">
                <option value="EMPLOYEE">Employee / Requester</option>
                <option value="ENGINEER">IT Support Engineer</option>
                <option value="IT_MANAGER">IT Manager</option>
                <option value="ADMIN">System Administrator</option>
              </select>
              {roleCode === "ENGINEER" && (
                <select value={specialisation} onChange={(e) => setSpecialisation(e.target.value)} className="w-full px-3 py-2 rounded-lg border">
                  <option value="NETWORKING">Networking</option>
                  <option value="SERVER_ADMIN">Server Administration</option>
                  <option value="HARDWARE">Hardware Support</option>
                  <option value="SOFTWARE">Software Support</option>
                  <option value="PRINTER">Printer Support</option>
                  <option value="INFRASTRUCTURE">Infrastructure Support</option>
                </select>
              )}
              <select value={department} onChange={(e) => setDepartment(e.target.value)} className="w-full px-3 py-2 rounded-lg border">
                <option value="">Select department...</option>
                {deptsQuery.data?.results.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setShowUserModal(false)} className="px-3 py-1.5 rounded-lg border border-borderc-subtle">Cancel</button>
              <button onClick={() => createUserMut.mutate()} className="px-4 py-1.5 rounded-lg bg-sky-600 text-white font-semibold">Create</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
