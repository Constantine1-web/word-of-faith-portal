import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Activity, Cpu, Lock, Mail, Moon, ShieldCheck, Sun, Workflow } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useTheme } from "../context/ThemeContext";

const DEMO_ACCOUNTS = [
  { label: "System Admin", email: "admin@opsbridge.local", role: "Full System Access", accent: "text-sky-400" },
  { label: "IT Manager", email: "manager@opsbridge.local", role: "Operations & SLA Oversight", accent: "text-indigo-400" },
  { label: "Network Engineer", email: "net.eng@opsbridge.local", role: "Networking & Incidents", accent: "text-emerald-400" },
  { label: "Employee", email: "alice.employee@opsbridge.local", role: "Submit & Track Tickets", accent: "text-amber-400" },
];

const SHOW_DEMO_ACCOUNTS =
  (import.meta.env.VITE_SHOW_DEMO_ACCOUNTS || "true").trim().toLowerCase() !== "false";

const HIGHLIGHTS = [
  { icon: Activity, title: "Proactive Telemetry", desc: "Scheduled ICMP, TCP, HTTP & Simulation Lab probes with deduplicated alerting." },
  { icon: Workflow, title: "9-State ITSM & SLA", desc: "Automated P1–P4 prioritization, business-hours SLA timers & escalation tiers." },
  { icon: Cpu, title: "Weighted Allocation", desc: "Skill-scored engineer assignment with capacity guards and workload balancing." },
  { icon: ShieldCheck, title: "Auditable Security", desc: "4-role backend RBAC, optional TOTP MFA & SHA-256 hash-chained audit logs." },
];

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
    <div className="min-h-screen flex bg-surface-base text-textc-primary relative overflow-hidden">
      <button
        onClick={toggleTheme}
        className="fixed top-4 right-4 z-20 p-2.5 rounded-xl border border-borderc-subtle noc-glass text-textc-secondary hover:border-sky-500/40 transition-colors"
        title="Toggle theme"
      >
        {theme === "dark" ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4 text-indigo-500" />}
      </button>

      {/* Left NOC Command Showcase (Desktop) */}
      <div className="hidden lg:flex lg:w-[52%] relative flex-col justify-between p-12 border-r border-borderc-subtle noc-dot-grid">
        <div className="absolute inset-0 bg-gradient-to-br from-sky-500/10 via-transparent to-indigo-500/12 pointer-events-none" />

        <div className="relative flex items-center gap-3">
          <div className="h-11 w-11 rounded-2xl bg-gradient-to-br from-sky-500 to-indigo-600 flex items-center justify-center text-white shadow-noc-glow-sky">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <div>
            <div className="font-display font-extrabold text-xl tracking-tight">OpsBridge</div>
            <div className="text-[11px] font-mono uppercase tracking-widest text-sky-500 dark:text-sky-400">
              ITSM &amp; Network Operations Centre
            </div>
          </div>
        </div>

        <div className="relative space-y-6 max-w-lg">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-medium bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30">
            <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
            Unified Infrastructure Visibility &amp; Incident Response
          </div>
          <h1 className="font-display text-4xl font-extrabold leading-tight tracking-tight">
            One command centre for <span className="text-sky-500 dark:text-sky-400">support</span>,{" "}
            <span className="text-indigo-500 dark:text-indigo-400">monitoring</span>, and rapid recovery.
          </h1>
          <p className="text-sm text-textc-secondary leading-relaxed">
            Detect network outages before tickets flood the desk, suppress downstream alert storms automatically, and
            route P1 incidents to the right engineer with full SLA accountability.
          </p>

          <div className="grid grid-cols-2 gap-3 pt-2">
            {HIGHLIGHTS.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.title}
                  className="rounded-xl border border-borderc-subtle noc-glass p-3.5 space-y-1.5"
                >
                  <div className="flex items-center gap-2 text-xs font-semibold text-textc-primary">
                    <Icon className="h-4 w-4 text-sky-500 dark:text-sky-400 shrink-0" />
                    {item.title}
                  </div>
                  <p className="text-[11px] text-textc-muted leading-relaxed">{item.desc}</p>
                </div>
              );
            })}
          </div>
        </div>

        <div className="relative text-[11px] font-mono text-textc-muted flex items-center gap-4">
          <span>Django 5.2 + DRF</span>
          <span>•</span>
          <span>PostgreSQL</span>
          <span>•</span>
          <span>React 19 + TypeScript</span>
        </div>
      </div>

      {/* Right Sign-In Column */}
      <div className="flex-1 flex items-center justify-center p-5 sm:p-10">
        <div className="w-full max-w-md space-y-5 animate-page-in">
          <div className="lg:hidden text-center space-y-2">
            <div className="mx-auto h-12 w-12 rounded-2xl bg-gradient-to-br from-sky-500 to-indigo-600 flex items-center justify-center text-white shadow-noc-glow-sky">
              <ShieldCheck className="h-7 w-7" />
            </div>
            <h1 className="font-display text-2xl font-bold tracking-tight">OpsBridge</h1>
            <p className="text-xs text-textc-muted">
              One platform for IT support, infrastructure visibility, and incident response.
            </p>
          </div>

          <div className="space-y-1">
            <h2 className="font-display text-xl font-bold tracking-tight">Sign in to OpsBridge</h2>
            <p className="text-xs text-textc-muted">Use your corporate credentials or select a demo role below.</p>
          </div>

          <form
            onSubmit={handleSubmit}
            className="rounded-2xl border border-borderc-subtle bg-surface-panel p-6 shadow-noc-card space-y-4"
          >
            {error && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-400 font-medium">
                {error}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-textc-secondary">Corporate Email</label>
              <div className="relative">
                <Mail className="h-4 w-4 text-textc-muted absolute left-3 top-2.5" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@opsbridge.local"
                  className="w-full pl-9 pr-3 py-2 rounded-xl border text-sm"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-textc-secondary">Password</label>
              <div className="relative">
                <Lock className="h-4 w-4 text-textc-muted absolute left-3 top-2.5" />
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  className="w-full pl-9 pr-3 py-2 rounded-xl border text-sm"
                />
              </div>
            </div>

            {showOtp && (
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-textc-secondary">TOTP MFA Code (6 digits)</label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  placeholder="123456"
                  className="w-full px-3 py-2 rounded-xl border text-sm font-mono tracking-widest"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 rounded-xl bg-gradient-to-r from-sky-600 to-indigo-600 hover:from-sky-500 hover:to-indigo-500 disabled:opacity-60 text-white text-sm font-semibold shadow-noc-glow-sky transition-all"
            >
              {submitting ? "Authenticating..." : "Sign In to Command Centre"}
            </button>
          </form>

          {SHOW_DEMO_ACCOUNTS && (
            <div className="rounded-2xl border border-borderc-subtle bg-surface-panel p-4 shadow-noc-card space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-textc-secondary">Development Demo Accounts</span>
                <span className="font-mono text-[11px] px-2 py-0.5 rounded-md bg-amber-500/12 text-amber-700 dark:text-amber-400 border border-amber-500/25">
                  OpsBridge@2026!
                </span>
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
                    className="text-left p-2.5 rounded-xl border border-borderc-subtle bg-surface-elevated hover:border-sky-500/50 hover:bg-sky-500/5 transition-all"
                  >
                    <div className="text-xs font-semibold text-textc-primary">{acc.label}</div>
                    <div className="text-[11px] text-textc-muted truncate">{acc.role}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
