"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import Link from "next/link";
import {
  validateStaffInvitationToken,
  acceptStaffInvitation,
} from "@/app/actions/admin";
import { FiCheckCircle, FiLock, FiMail, FiShield, FiAlertTriangle } from "react-icons/fi";

function StaffInviteInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const token = (searchParams.get("token") || "").trim();

  const [checking, setChecking] = useState(true);
  const [inviteInfo, setInviteInfo] = useState<{
    email: string;
    fullName?: string | null;
    role: string;
    expiresAt: string;
  } | null>(null);
  const [inviteError, setInviteError] = useState("");

  const [emailInput, setEmailInput] = useState("");
  const [phoneInput, setPhoneInput] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [doneMsg, setDoneMsg] = useState("");

  useEffect(() => {
    let active = true;
    (async () => {
      if (!token) {
        if (active) {
          setInviteError("Missing invitation token. Open the exact single-use link sent by school administration.");
          setChecking(false);
        }
        return;
      }
      const res = await validateStaffInvitationToken(token);
      if (!active) return;
      if (res.success && res.email && res.role) {
        setInviteInfo({
          email: res.email,
          fullName: res.fullName,
          role: res.role,
          expiresAt: res.expiresAt || "",
        });
        setEmailInput(res.email);
      } else {
        setInviteError(res.error || "Invalid or expired staff invitation.");
      }
      setChecking(false);
    })();
    return () => {
      active = false;
    };
  }, [token]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError("");
    if (password !== confirmPassword) {
      setSubmitError("Passwords do not match.");
      return;
    }

    setSubmitting(true);
    const res = await acceptStaffInvitation({
      token,
      email: emailInput,
      phone: phoneInput,
      password,
    });
    setSubmitting(false);

    if (res.success) {
      setDoneMsg(res.message || "Staff account activated!");
    } else {
      setSubmitError(res.error || "Failed to activate staff account.");
    }
  };

  return (
    <div style={{ minHeight: "82vh", display: "flex", alignItems: "center", justifyContent: "center", padding: "2rem 1rem" }}>
      <div
        style={{
          width: "100%",
          maxWidth: "500px",
          background: "var(--bg-card)",
          border: "1px solid var(--border-primary)",
          borderRadius: "16px",
          boxShadow: "var(--shadow-lg)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            background: "linear-gradient(135deg, #0A2540 0%, #14532D 100%)",
            color: "#ffffff",
            padding: "1.75rem",
            borderBottom: "4px solid #D4AF37",
          }}
        >
          <div style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem", fontSize: "0.75rem", fontWeight: 700, textTransform: "uppercase", color: "#fde68a", letterSpacing: "0.06em" }}>
            <FiShield /> Official Staff Invitation
          </div>
          <h1 style={{ margin: "0.4rem 0 0 0", fontSize: "1.45rem", color: "#ffffff" }}>
            Word of Faith Schools Portal
          </h1>
        </div>

        <div style={{ padding: "1.75rem" }}>
          {checking ? (
            <p style={{ color: "var(--text-muted)", textAlign: "center", padding: "1.5rem 0" }}>
              Verifying single-use staff invitation link...
            </p>
          ) : doneMsg ? (
            <div style={{ textAlign: "center" }}>
              <FiCheckCircle size={44} style={{ color: "var(--status-success-text)", marginBottom: "0.75rem" }} />
              <h2 style={{ color: "var(--text-heading)", margin: "0 0 0.5rem 0" }}>Staff Account Activated</h2>
              <p style={{ color: "var(--text-secondary)", fontSize: "0.92rem", marginBottom: "1.5rem" }}>{doneMsg}</p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => router.push("/portal/login")}
                style={{ width: "100%", padding: "0.85rem" }}
              >
                Proceed to Portal Sign In
              </button>
            </div>
          ) : inviteError ? (
            <div style={{ textAlign: "center" }}>
              <FiAlertTriangle size={40} style={{ color: "var(--status-error-text)", marginBottom: "0.75rem" }} />
              <h2 style={{ color: "var(--text-heading)", margin: "0 0 0.5rem 0", fontSize: "1.2rem" }}>
                Invitation Unavailable
              </h2>
              <p style={{ color: "var(--status-error-text)", fontSize: "0.9rem", marginBottom: "1.25rem" }}>
                {inviteError}
              </p>
              <Link href="/portal/login" className="btn btn-outline" style={{ display: "inline-block" }}>
                Return to Portal Login
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSubmit} style={{ display: "grid", gap: "1rem" }}>
              <div
                style={{
                  background: "var(--status-success-bg)",
                  border: "1px solid var(--status-success-border)",
                  color: "var(--status-success-text)",
                  padding: "0.85rem 1rem",
                  borderRadius: "10px",
                  fontSize: "0.86rem",
                }}
              >
                <div>
                  <strong>Invited Staff:</strong> {inviteInfo?.fullName || inviteInfo?.email}
                </div>
                <div>
                  <strong>Authorized Role:</strong> {inviteInfo?.role}
                </div>
              </div>

              {submitError && (
                <div
                  style={{
                    background: "var(--status-error-bg)",
                    border: "1px solid var(--status-error-border)",
                    color: "var(--status-error-text)",
                    padding: "0.75rem 1rem",
                    borderRadius: "8px",
                    fontSize: "0.85rem",
                    fontWeight: 600,
                  }}
                >
                  {submitError}
                </div>
              )}

              <div>
                <label className="form-label" style={{ display: "flex", alignItems: "center", gap: "0.35rem" }}>
                  <FiMail /> Confirm Invited Email *
                </label>
                <input
                  type="email"
                  className="form-input"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  required
                />
              </div>

              <div>
                <label className="form-label" style={{ display: "flex", alignItems: "center", gap: "0.35rem" }}>
                  WhatsApp / SMS Phone (Recommended for Password Reset OTPs)
                </label>
                <input
                  type="tel"
                  className="form-input"
                  placeholder="e.g. 08031234567"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                />
              </div>

              <div>
                <label className="form-label" style={{ display: "flex", alignItems: "center", gap: "0.35rem" }}>
                  <FiLock /> Choose Strong Password *
                </label>
                <input
                  type="password"
                  className="form-input"
                  placeholder="Min 8 chars, letters, numbers & symbol"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  minLength={8}
                  required
                />
              </div>

              <div>
                <label className="form-label">Confirm Password *</label>
                <input
                  type="password"
                  className="form-input"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  minLength={8}
                  required
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="btn btn-primary"
                style={{ padding: "0.9rem", fontWeight: 700 }}
              >
                {submitting ? "Activating Account..." : "Verify Email & Activate Staff Account"}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

export default function StaffInvitePage() {
  return (
    <Suspense fallback={<div style={{ padding: "3rem", textAlign: "center" }}>Loading invitation...</div>}>
      <StaffInviteInner />
    </Suspense>
  );
}
