import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api, ensureCsrfCookie } from "../api/client";
import type { SystemStatus, User } from "../types";

interface AuthContextValue {
  user: User | null;
  systemStatus: SystemStatus | null;
  loading: boolean;
  login: (email: string, password: string, otpCode?: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  refreshSystemStatus: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshSystemStatus = useCallback(async () => {
    try {
      const status = await api.get<SystemStatus>("/system/status/");
      setSystemStatus(status);
    } catch {
      setSystemStatus(null);
    }
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      await ensureCsrfCookie();
      const res = await api.get<{ user: User }>("/auth/me/");
      setUser(res.user);
      await refreshSystemStatus();
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, [refreshSystemStatus]);

  useEffect(() => {
    void refreshUser();
  }, [refreshUser]);

  const login = async (email: string, password: string, otpCode?: string) => {
    const res = await api.post<{ user: User }>("/auth/login/", {
      email,
      password,
      ...(otpCode ? { otp_code: otpCode } : {}),
    });
    setUser(res.user);
    await refreshSystemStatus();
  };

  const logout = async () => {
    try {
      await api.post("/auth/logout/");
    } finally {
      setUser(null);
      setSystemStatus(null);
    }
  };

  return (
    <AuthContext.Provider value={{ user, systemStatus, loading, login, logout, refreshUser, refreshSystemStatus }}>
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
