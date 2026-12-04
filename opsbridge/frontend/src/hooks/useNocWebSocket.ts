import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

export function useNocWebSocket(enabled: boolean) {
  const qc = useQueryClient();
  const [wsConnected, setWsConnected] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setWsConnected(false);
      return;
    }

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/ws/noc/`;
    let socket: WebSocket | null = null;
    let closedByUser = false;

    try {
      socket = new WebSocket(url);
      socket.onopen = () => setWsConnected(true);
      socket.onclose = () => setWsConnected(false);
      socket.onerror = () => setWsConnected(false);
      socket.onmessage = (msg) => {
        try {
          const data = JSON.parse(msg.data) as { event?: string };
          if (data.event === "device_status_changed" || data.event === "simulation_reset") {
            qc.invalidateQueries({ queryKey: ["dashboard"] });
            qc.invalidateQueries({ queryKey: ["devices"] });
            qc.invalidateQueries({ queryKey: ["topology"] });
            qc.invalidateQueries({ queryKey: ["simulation-state"] });
            qc.invalidateQueries({ queryKey: ["monitoring-checks"] });
          } else if (data.event === "incident_updated") {
            qc.invalidateQueries({ queryKey: ["incidents"] });
            qc.invalidateQueries({ queryKey: ["dashboard"] });
          } else if (data.event === "ticket_updated") {
            qc.invalidateQueries({ queryKey: ["tickets"] });
            qc.invalidateQueries({ queryKey: ["dashboard"] });
          } else if (data.event === "notification_created") {
            qc.invalidateQueries({ queryKey: ["notifications"] });
          }
        } catch {
          // ignore malformed messages
        }
      };
    } catch {
      setWsConnected(false);
    }

    return () => {
      closedByUser = true;
      if (socket && !closedByUser) socket.close();
      socket?.close();
    };
  }, [enabled, qc]);

  return wsConnected;
}
