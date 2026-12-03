import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { useAuth } from "../context/AuthContext";
import type { PaginatedResponse } from "../types";

interface EngineerRow {
  id: number;
  user_id: number;
  email: string;
  full_name: string;
  department_name: string | null;
  specialisation: string;
  availability: string;
  active_workload: number;
  max_workload: number;
  utilization_pct: number;
  on_call: boolean;
  engineer_skills: Array<{ id: number; proficiency: number; skill: { id: number; name: string } }>;
}

export const EngineerManagementPage: React.FC = () => {
  const { user } = useAuth();
  const qc = useQueryClient();
  const isManagerOrAdmin = user?.role_code === "ADMIN" || user?.role_code === "IT_MANAGER";

  const { data } = useQuery({
    queryKey: ["engineers"],
    queryFn: () => api.get<PaginatedResponse<EngineerRow>>("/engineers/?page_size=50"),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: Record<string, unknown> }) =>
      api.patch(`/engineers/${id}/`, payload),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["engineers"] }),
  });

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold tracking-tight">IT Support Engineers</h1>
        <p className="text-xs text-textc-muted">
          Specialisations, technical skill proficiencies, availability status, and capacity limits.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {data?.results.map((eng) => {
          const canEditAvail = isManagerOrAdmin || eng.user_id === user?.id;
          return (
            <div key={eng.id} className="rounded-xl border border-borderc-subtle bg-surface-panel p-5 space-y-3 text-xs">
              <div className="flex items-start justify-between">
                <div>
                  <div className="text-sm font-bold">{eng.full_name}</div>
                  <div className="text-textc-muted">{eng.email} • {eng.specialisation.replace(/_/g, " ")}</div>
                </div>
                <StatusBadge value={eng.availability} />
              </div>

              <div className="flex flex-wrap gap-1.5">
                {eng.engineer_skills.map((es) => (
                  <span key={es.id} className="px-2 py-0.5 rounded bg-surface-elevated border border-borderc-subtle text-[11px]">
                    {es.skill.name} • L{es.proficiency}
                  </span>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-3 pt-2 border-t border-borderc-subtle">
                <div>
                  <label className="text-[11px] text-textc-muted block mb-1">Availability</label>
                  <select
                    disabled={!canEditAvail}
                    value={eng.availability}
                    onChange={(e) => updateMut.mutate({ id: eng.id, payload: { availability: e.target.value } })}
                    className="w-full px-2 py-1.5 rounded-lg border text-xs disabled:opacity-60"
                  >
                    <option value="AVAILABLE">Available</option>
                    <option value="BUSY">Busy</option>
                    <option value="ON_LEAVE">On Leave</option>
                    <option value="OFFLINE">Offline</option>
                  </select>
                </div>
                <div>
                  <label className="text-[11px] text-textc-muted block mb-1">
                    Capacity ({eng.active_workload} / {eng.max_workload})
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    disabled={!isManagerOrAdmin}
                    defaultValue={eng.max_workload}
                    onBlur={(e) => {
                      const val = Number(e.target.value);
                      if (val >= 1 && val !== eng.max_workload) {
                        updateMut.mutate({ id: eng.id, payload: { max_workload: val } });
                      }
                    }}
                    className="w-full px-2 py-1.5 rounded-lg border text-xs font-mono disabled:opacity-60"
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
