"use client";

import { useState } from "react";
import { requestPasswordReset } from "@/app/actions/auth";
import { useRouter } from "next/navigation";
import styles from "../login/page.module.css";
import Link from "next/link";

export default function ForgotPassword() {
  const router = useRouter();
  const [identifier, setIdentifier] = useState("");
  const [otpChannel, setOtpChannel] = useState<"AUTO" | "WHATSAPP" | "SMS">("AUTO");
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState("");
  const [error, setError] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError("");
    setSuccess("");

    const result = await requestPasswordReset(identifier, otpChannel);
    if (result.success) {
      setSuccess(result.message || "Reset code dispatched!");
      const targetId = result.identifier || identifier;
      const ch = result.deliveredChannel || otpChannel;
      const masked = result.maskedDestination || "";
      setTimeout(() => {
        router.push(
          `/portal/reset-password?identifier=${encodeURIComponent(targetId)}&channel=${encodeURIComponent(ch)}&masked=${encodeURIComponent(masked)}`
        );
      }, 1500);
    } else {
      setError(result.error || "Failed to process request.");
    }
    setLoading(false);
  };

  return (
    <div className={styles.loginContainer}>
      <div className={styles.loginCard}>
        <h1 className={styles.title}>Reset Password</h1>
        <p style={{ textAlign: "center", marginBottom: "1.5rem", color: "var(--text-secondary)", fontSize: "0.9rem" }}>
          Enter your registered <strong>Phone Number</strong>, <strong>Email Address</strong>, or <strong>WOFS Student ID</strong> (e.g. WOFS-STU-2026-000001) to receive a 6-digit verification code via <strong>WhatsApp / SMS</strong>.
        </p>

        {error && <div className={styles.error}>{error}</div>}
        {success && (
          <div style={{ background: "var(--status-success-bg)", color: "var(--status-success-text)", border: "1px solid var(--status-success-border)", padding: "0.75rem", borderRadius: "var(--radius-sm)", marginBottom: "1.5rem", textAlign: "center", fontWeight: 600 }}>
            {success}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className={styles.formGroup}>
            <label htmlFor="identifier" className={styles.label}>
              Phone Number, Email, or WOFS Student ID
            </label>
            <input
              type="text"
              id="identifier"
              className={styles.input}
              placeholder="e.g. 08031234567 or WOFS-STU-2026-000001"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              required
            />
          </div>

          <div className={styles.formGroup}>
            <label htmlFor="otpChannel" className={styles.label}>
              OTP Delivery Channel
            </label>
            <select
              id="otpChannel"
              className={styles.input}
              value={otpChannel}
              onChange={(e) => setOtpChannel(e.target.value as "AUTO" | "WHATSAPP" | "SMS")}
            >
              <option value="AUTO">WhatsApp First (Auto SMS Failover)</option>
              <option value="WHATSAPP">WhatsApp Priority</option>
              <option value="SMS">Direct SMS Priority (DND Bypass)</option>
            </select>
          </div>

          <button type="submit" className={styles.button} disabled={loading}>
            {loading ? "Dispatching WhatsApp / SMS OTP..." : "Send 6-Digit Verification OTP"}
          </button>
          <div className={styles.footerLinks}>
            <Link href="/portal/login" className={styles.link}>&larr; Back to Login</Link>
          </div>
        </form>
      </div>
    </div>
  );
}
