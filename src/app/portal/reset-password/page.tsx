"use client";

import { useState, useEffect, Suspense } from "react";
import { resetPassword, requestPasswordReset } from "@/app/actions/auth";
import { useRouter, useSearchParams } from "next/navigation";
import { FiEye, FiEyeOff, FiRefreshCw, FiInfo } from "react-icons/fi";
import styles from "../login/page.module.css";
import Link from "next/link";

function ResetPasswordContent() {
  const searchParams = useSearchParams();
  const initialIdentifier =
    searchParams.get("identifier") || searchParams.get("email") || "";
  const initialChannel =
    (searchParams.get("channel") as "AUTO" | "WHATSAPP" | "SMS") || "AUTO";
  const initialMasked = searchParams.get("masked") || "";
  return (
    <ResetPasswordForm
      key={initialIdentifier}
      initialIdentifier={initialIdentifier}
      initialChannel={initialChannel}
      initialMasked={initialMasked}
    />
  );
}

function ResetPasswordForm({
  initialIdentifier,
  initialChannel,
  initialMasked,
}: {
  initialIdentifier: string;
  initialChannel: string;
  initialMasked: string;
}) {
  const router = useRouter();

  const [identifier, setIdentifier] = useState(initialIdentifier);
  const [channelDisplay, setChannelDisplay] = useState(initialChannel || "WhatsApp / SMS");
  const [maskedDisplay, setMaskedDisplay] = useState(initialMasked);
  const [otp, setOtp] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState("");
  const [error, setError] = useState("");

  const [resendCooldown, setResendCooldown] = useState(30);
  const [resending, setResending] = useState(false);
  const [resendChannel, setResendChannel] = useState<"AUTO" | "WHATSAPP" | "SMS">(
    initialChannel === "SMS" ? "SMS" : initialChannel === "WHATSAPP" ? "WHATSAPP" : "AUTO"
  );
  const [resendMsg, setResendMsg] = useState("");

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => prev - 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  const handleResendCode = async (overrideChannel?: "AUTO" | "WHATSAPP" | "SMS") => {
    if (!identifier || resendCooldown > 0 || resending) return;
    setResending(true);
    setResendMsg("");
    setError("");

    const chosen = overrideChannel || resendChannel;
    try {
      const res = await requestPasswordReset(identifier, chosen);
      if (res.success) {
        if (res.deliveredChannel) setChannelDisplay(res.deliveredChannel);
        if (res.maskedDestination) setMaskedDisplay(res.maskedDestination);
        setResendMsg(res.message || "A fresh 6-digit code has been sent via WhatsApp / SMS!");
        setResendCooldown(45);
      } else {
        setError(res.error || "Failed to resend code. Please try again.");
      }
    } catch {
      setError("Network error while requesting new code.");
    } finally {
      setResending(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    setSuccess("");

    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      setLoading(false);
      return;
    }

    const result = await resetPassword(identifier, otp, password);
    if (result.success) {
      setSuccess(result.message || "Password reset successfully!");
      setTimeout(() => {
        router.push("/portal/login");
      }, 2000);
    } else {
      setError(result.error || "Failed to reset password.");
    }
    setLoading(false);
  };

  return (
    <div className={styles.loginContainer}>
      <div className={styles.loginCard}>
        <h1 className={styles.title}>Set New Password</h1>
        <p style={{ textAlign: "center", marginBottom: "1.25rem", color: "var(--text-secondary)", fontSize: "0.9rem" }}>
          Enter the 6-digit OTP sent via <strong>{channelDisplay}</strong> to{" "}
          <strong>{maskedDisplay || identifier || "your registered contact"}</strong> and choose a new password.
        </p>

        {error && <div className={styles.error}>{error}</div>}
        {success && (
          <div style={{ background: "var(--status-success-bg)", color: "var(--status-success-text)", border: "1px solid var(--status-success-border)", padding: "0.75rem", borderRadius: "var(--radius-sm)", marginBottom: "1.25rem", textAlign: "center", fontWeight: 600 }}>
            {success}
          </div>
        )}
        {resendMsg && (
          <div style={{ background: "var(--status-success-bg)", border: "1px solid var(--status-success-border)", color: "var(--status-success-text)", padding: "0.6rem 0.8rem", borderRadius: "var(--radius-sm)", marginBottom: "1.25rem", fontSize: "0.85rem", textAlign: "center" }}>
            {resendMsg}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          {!initialIdentifier && (
            <div className={styles.formGroup}>
              <label htmlFor="identifier" className={styles.label}>
                Registered Phone Number or Email
              </label>
              <input
                type="text"
                id="identifier"
                className={styles.input}
                placeholder="e.g. 08031234567 or name@gmail.com"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                required
              />
            </div>
          )}

          <div className={styles.formGroup}>
            <label htmlFor="otp" className={styles.label}>6-Digit WhatsApp / SMS Reset Code</label>
            <input
              type="text"
              id="otp"
              className={styles.input}
              placeholder="123456"
              value={otp}
              onChange={(e) => setOtp(e.target.value)}
              maxLength={6}
              style={{ textAlign: "center", fontSize: "1.5rem", letterSpacing: "6px", fontFamily: "monospace" }}
              required
            />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "0.45rem", flexWrap: "wrap", gap: "0.4rem" }}>
              <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>Code expires in 15 minutes</span>
              <div style={{ display: "flex", gap: "0.6rem", alignItems: "center" }}>
                <button
                  type="button"
                  onClick={() => {
                    setResendChannel("WHATSAPP");
                    handleResendCode("WHATSAPP");
                  }}
                  disabled={resendCooldown > 0 || resending}
                  style={{
                    background: "none",
                    border: "none",
                    color: resendCooldown > 0 ? "var(--text-disabled)" : "var(--brand-accent)",
                    fontSize: "0.78rem",
                    fontWeight: 600,
                    cursor: resendCooldown > 0 ? "default" : "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.25rem",
                    padding: 0,
                  }}
                >
                  <FiRefreshCw size={12} className={resending ? "animate-spin" : ""} />
                  {resendCooldown > 0 ? `Resend (${resendCooldown}s)` : "Resend WhatsApp"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setResendChannel("SMS");
                    handleResendCode("SMS");
                  }}
                  disabled={resendCooldown > 0 || resending}
                  style={{
                    background: "none",
                    border: "none",
                    color: resendCooldown > 0 ? "var(--text-disabled)" : "var(--brand-primary)",
                    fontSize: "0.78rem",
                    fontWeight: 600,
                    cursor: resendCooldown > 0 ? "default" : "pointer",
                    padding: 0,
                  }}
                >
                  {resendCooldown > 0 ? "" : "Try SMS Instead"}
                </button>
              </div>
            </div>
          </div>

          <div className={styles.formGroup}>
            <label htmlFor="password" className={styles.label}>New Password</label>
            <div className={styles.passwordWrapper}>
              <input type={showPassword ? "text" : "password"} id="password" className={styles.input} placeholder="••••••••" value={password} onChange={(e) => setPassword(e.target.value)} required />
              <button type="button" className={styles.passwordToggle} onClick={() => setShowPassword(!showPassword)} title={showPassword ? "Hide password" : "Show password"}>
                {showPassword ? <FiEyeOff size={18} /> : <FiEye size={18} />}
              </button>
            </div>
            <small style={{ color: "var(--text-muted)", fontSize: "0.8rem", marginTop: "0.25rem", display: "block" }}>Must contain letters, numbers, and special characters (min 8 chars).</small>
          </div>

          <div className={styles.formGroup}>
            <label htmlFor="confirmPassword" className={styles.label}>Confirm New Password</label>
            <div className={styles.passwordWrapper}>
              <input type={showConfirmPassword ? "text" : "password"} id="confirmPassword" className={styles.input} placeholder="••••••••" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required />
              <button type="button" className={styles.passwordToggle} onClick={() => setShowConfirmPassword(!showConfirmPassword)} title={showConfirmPassword ? "Hide password" : "Show password"}>
                {showConfirmPassword ? <FiEyeOff size={18} /> : <FiEye size={18} />}
              </button>
            </div>
          </div>

          <button type="submit" className={styles.button} disabled={loading}>
            {loading ? "Resetting Password..." : "Reset Password"}
          </button>

          <div style={{ marginTop: "1rem", padding: "0.75rem", background: "var(--bg-secondary)", border: "1px solid var(--border-subtle)", borderRadius: "8px", fontSize: "0.8rem", color: "var(--text-secondary)", lineHeight: 1.5 }}>
            <div style={{ display: "flex", gap: "0.4rem", alignItems: "center", fontWeight: "600", color: "var(--text-primary)", marginBottom: "0.2rem" }}>
              <FiInfo /> Need immediate assistance?
            </div>
            If you no longer have access to the registered WhatsApp or SMS phone number, contact your <strong>Class Teacher</strong> or the <strong>School ICT Administrator</strong> for a manual reset.
          </div>

          <div className={styles.footerLinks} style={{ marginTop: "1rem" }}>
            <Link href="/portal/login" className={styles.link}>&larr; Back to Login</Link>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function ResetPassword() {
  return (
    <Suspense fallback={<div style={{ textAlign: "center", marginTop: "2rem" }}>Loading...</div>}>
      <ResetPasswordContent />
    </Suspense>
  );
}
