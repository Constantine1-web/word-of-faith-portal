import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Lock, Mail, Moon, ShieldCheck, Sun } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useTheme } from "../context/ThemeContext";

const DEMO_ACCOUNTS = [
  { label: "System Admin", email: "admin@opsbridge.local", role: "Full System Access" },
  { label: "IT Manager", email: "manager@opsbridge.local", role: "Operations & SLA Oversight" },
  { label: "Network Engineer", email: "net.eng@opsbridge.local", role: "Networking & Incidents" },
  { label: "Employee", email: "alice.employee@opsbridge.local", role: "Submit & Track Tickets" },
];

const SHOW_DEMO_ACCOUNTS =
  (import.meta.env.VITE_SHOW_DEMO_ACCOUNTS || "true").trim().toLowerCase() !== "false";

export const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [showOtp, setShowOtp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(email, password, otpCode || undefined);
      navigate("/");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Authentication failed";
      if (msg.toLowerCase().includes("mfa")) setShowOtp(true);
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-surface-base text-textc-primary p-4">
      <button
        onClick={toggleTheme}
        className="fixed top-4 right-4 p-2 rounded-lg border border-borderc-subtle bg-surface-panel text-textc-secondary hover:bg-surface-elevated"
        title="Toggle theme"
      >
        {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
      </button>

      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <div className="mx-auto h-12 w-12 rounded-xl bg-sky-600 flex items-center justify-center text-white shadow-lg">
            <ShieldCheck className="h-7 w-7" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight">OpsBridge</h1>
          <p className="text-xs text-textc-muted">
            One platform for IT support, infrastructure visibility, and incident response.
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="rounded-xl border border-borderc-subtle bg-surface-panel p-6 shadow-xl space-y-4"
        >
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-500">
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-textc-secondary">Corporate Email</label>
            <div className="relative">
              <Mail className="h-4 w-4 text-textc-muted absolute left-3 top-2.5" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@opsbridge.local"
                className="w-full pl-9 pr-3 py-2 rounded-lg border text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-textc-secondary">Password</label>
            <div className="relative">
              <Lock className="h-4 w-4 text-textc-muted absolute left-3 top-2.5" />
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full pl-9 pr-3 py-2 rounded-lg border text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>
          </div>

          {showOtp && (
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-textc-secondary">TOTP MFA Code (6 digits)</label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value)}
                placeholder="123456"
                className="w-full px-3 py-2 rounded-lg border text-sm font-mono focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white text-sm font-semibold transition-colors"
          >
            {submitting ? "Signing in..." : "Sign In to OpsBridge"}
          </button>
        </form>

        {SHOW_DEMO_ACCOUNTS && (
          <div className="rounded-xl border border-borderc-subtle bg-surface-panel p-4 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-textc-secondary">Development Demo Accounts</span>
              <span className="font-mono text-[11px] text-amber-500">Pass: OpsBridge@2026!</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {DEMO_ACCOUNTS.map((acc) => (
                <button
                  key={acc.email}
                  type="button"
                  onClick={() => {
                    setEmail(acc.email);
                    setPassword("OpsBridge@2026!");
                  }}
                  className="text-left p-2 rounded-lg border border-borderc-subtle bg-surface-elevated hover:border-sky-500/50 transition-colors"
                >
                  <div className="text-xs font-semibold">{acc.label}</div>
                  <div className="text-[11px] text-textc-muted truncate">{acc.role}</div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
