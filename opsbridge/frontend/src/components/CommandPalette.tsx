import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Command, Search, Server, Ticket, X } from "lucide-react";
import { api } from "../api/client";
import { StatusBadge } from "./StatusBadge";

export interface PaletteNavItem {
  to: string;
  label: string;
  section: string;
  icon: React.FC<{ className?: string }>;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  navItems: PaletteNavItem[];
}

interface PaletteEntry {
  key: string;
  group: "Pages" | "Tickets" | "Devices" | "Incidents";
  label: string;
  sublabel?: string;
  badge?: string;
  to: string;
  icon: React.FC<{ className?: string }>;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ open, onClose, navItems }) => {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);

  const trimmed = query.trim();

  const searchQuery = useQuery({
    queryKey: ["command-palette-search", trimmed],
    queryFn: () =>
      api.get<{
        tickets: Array<{ id: number; reference: string; title: string; priority: string; status: string }>;
        devices: Array<{ id: number; name: string; ip_address: string; status: string }>;
        incidents: Array<{ id: number; device_name: string; condition_type: string; status: string }>;
      }>(`/search/?q=${encodeURIComponent(trimmed)}`),
    enabled: open && trimmed.length >= 2,
    staleTime: 10000,
  });

  const entries = useMemo<PaletteEntry[]>(() => {
    const q = trimmed.toLowerCase();
    const list: PaletteEntry[] = [];

    navItems
      .filter((item) => !q || item.label.toLowerCase().includes(q) || item.section.toLowerCase().includes(q))
      .slice(0, 8)
      .forEach((item) => {
        list.push({
          key: `nav-${item.to}`,
          group: "Pages",
          label: item.label,
          sublabel: item.section,
          to: item.to,
          icon: item.icon,
        });
      });

    if (trimmed.length >= 2 && searchQuery.data) {
      searchQuery.data.tickets.slice(0, 5).forEach((t) => {
        list.push({
          key: `t-${t.id}`,
          group: "Tickets",
          label: `${t.reference} — ${t.title}`,
          sublabel: t.status.replace(/_/g, " "),
          badge: t.priority,
          to: `/tickets/${t.id}`,
          icon: Ticket,
        });
      });
      searchQuery.data.devices.slice(0, 5).forEach((d) => {
        list.push({
          key: `d-${d.id}`,
          group: "Devices",
          label: d.name,
          sublabel: d.ip_address,
          badge: d.status,
          to: `/devices/${d.id}`,
          icon: Server,
        });
      });
      searchQuery.data.incidents.slice(0, 4).forEach((inc) => {
        list.push({
          key: `i-${inc.id}`,
          group: "Incidents",
          label: `${inc.device_name} — ${inc.condition_type.replace(/_/g, " ")}`,
          badge: inc.status,
          to: "/incidents",
          icon: AlertTriangle,
        });
      });
    }

    return list;
  }, [navItems, searchQuery.data, trimmed]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [trimmed, entries.length]);

  if (!open) return null;

  const activate = (entry: PaletteEntry | undefined) => {
    if (!entry) return;
    onClose();
    navigate(entry.to);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((i) => (entries.length ? (i + 1) % entries.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((i) => (entries.length ? (i - 1 + entries.length) % entries.length : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      activate(entries[selectedIndex]);
    }
  };

  let lastGroup: string | null = null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center pt-[11vh] px-4 bg-slate-950/65 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl border border-borderc-strong bg-surface-panel shadow-2xl overflow-hidden animate-modal-in"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-borderc-subtle">
          <Search className="h-4 w-4 text-sky-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to page or search tickets, devices, IPs, incidents..."
            className="w-full bg-transparent text-sm border-0 p-0 focus:ring-0 focus:shadow-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-textc-muted hover:text-textc-primary hover:bg-surface-muted"
            aria-label="Close command palette"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[58vh] overflow-y-auto p-2 space-y-1">
          {entries.length === 0 ? (
            <div className="py-10 text-center text-xs text-textc-muted">
              {searchQuery.isFetching ? "Searching OpsBridge telemetry..." : "No matching pages or records found."}
            </div>
          ) : (
            entries.map((entry, idx) => {
              const Icon = entry.icon;
              const showHeader = entry.group !== lastGroup;
              lastGroup = entry.group;
              const isSelected = idx === selectedIndex;
              return (
                <React.Fragment key={entry.key}>
                  {showHeader && (
                    <div className="px-2.5 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-textc-muted">
                      {entry.group}
                    </div>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => activate(entry)}
                    className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-left text-xs transition-colors ${
                      isSelected
                        ? "bg-sky-500/15 text-textc-primary border border-sky-500/35"
                        : "border border-transparent hover:bg-surface-elevated text-textc-secondary"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Icon className={`h-4 w-4 shrink-0 ${isSelected ? "text-sky-400" : "text-textc-muted"}`} />
                      <div className="min-w-0">
                        <div className="font-medium truncate">{entry.label}</div>
                        {entry.sublabel && (
                          <div className="text-[11px] font-mono text-textc-muted truncate">{entry.sublabel}</div>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {entry.badge && <StatusBadge value={entry.badge} />}
                      <ArrowRight className={`h-3.5 w-3.5 ${isSelected ? "text-sky-400" : "text-textc-muted/40"}`} />
                    </div>
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-borderc-subtle bg-surface-elevated/70 flex items-center justify-between text-[11px] text-textc-muted">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="px-1.5 py-0.5 rounded bg-surface-muted font-mono text-[10px]">↑↓</kbd> navigate
            </span>
            <span>
              <kbd className="px-1.5 py-0.5 rounded bg-surface-muted font-mono text-[10px]">↵</kbd> open
            </span>
            <span>
              <kbd className="px-1.5 py-0.5 rounded bg-surface-muted font-mono text-[10px]">Esc</kbd> close
            </span>
          </div>
          <span className="inline-flex items-center gap-1 font-mono text-[10px]">
            <Command className="h-3 w-3" />K
          </span>
        </div>
      </div>
    </div>
  );
};
