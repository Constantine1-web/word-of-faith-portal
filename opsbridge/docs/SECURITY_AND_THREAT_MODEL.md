# Security Architecture & Threat Model — OpsBridge

## 1. Authentication & Session Security
- **Password Hashing**: `Argon2PasswordHasher` primary with `PBKDF2PasswordHasher` fallback; minimum 8-character policy enforced.
- **Optional TOTP MFA**: Users (recommended for Admins & IT Managers) can enroll authenticator-app TOTP codes (`pyotp`) via `/api/v1/auth/mfa/setup/` & `/confirm/`; login requires valid 6-digit OTP when enabled.
- **Session + CSRF**: Django server-side sessions (`HttpOnly`, `SameSite=Lax`, `Secure` configurable for HTTPS production) paired with CSRF token enforcement (`X-CSRFToken`) over same-origin Vite/Nginx proxies. No JWTs in `localStorage`.
- **Rate Limiting**: DRF `LoginRateThrottle` (`15/minute` per IP/client) + `AnonRateThrottle` (`120/minute`) + `UserRateThrottle` (`600/minute`).

## 2. Role-Based Access Control (RBAC) & Data Isolation
Every endpoint enforces server-side DRF permission classes (`IsSystemAdmin`, `IsManagerOrAdmin`, `IsEngineerOrAbove`, `CanAccessTicket`).
- Employees can only query their own tickets (`requester=user`), cannot view internal engineer notes (`TicketComment(is_internal=True)` filtered at the queryset/prefetch layer), and cannot access admin/monitoring/audit endpoints.
- Engineers can only update their own `availability`/`on_call` status, not other engineers' workloads or system settings.
- Managers cannot modify `SystemSetting` or user roles; Admins retain exclusive governance over device registration, allowlists, settings, and user deactivation.

## 3. Network Monitoring Safety Boundaries
- **Simulation Default**: Real monitoring is disabled by default (`monitoring_mode = "SIMULATION"`).
- **Strict Target Allowlist**: Real ICMP/TCP probes refuse to run unless `monitoring_mode == "REAL"`, `device.monitoring_config.real_monitoring_allowed == True`, AND the canonicalized IPv4/IPv6 address matches an active `MonitoringAllowlist` CIDR.
- **No Shell Injection**: `ICMPMonitoringAdapter` executes `subprocess.run(..., shell=False, timeout=5)` using validated `ipaddress.ip_address` strings—never hostnames or user-supplied strings.
- **Anti-Loopback / Anti-SSRF**: Loopback (`127.0.0.0/8`, `::1`), link-local (`169.254.0.0/16`, `fe80::/10`), multicast, and IPv4-mapped IPv6 bypasses are blocked unless explicitly enabled on an allowlist rule. Broad port scanning and subnet discovery are absent by design.

## 4. Secrets, Uploads, Audit Integrity & Exports
- **Secrets Management**: Slack webhooks, Twilio tokens, and SMTP passwords live exclusively in environment variables. `set_setting()` rejects keys matching password/secret/token/api_key patterns.
- **Outbound Webhook SSRF Guard**: `SlackWebhookAdapter` enforces `https://` and blocks private/loopback/link-local/metadata IP resolutions before sending.
- **File Upload Hardening**: 5 MB cap, strict extension allowlist (`.png`, `.jpg`, `.jpeg`, `.pdf`, `.txt`, `.log`, `.csv`, `.docx`, `.xlsx`, `.zip`), explicit rejection of `.svg`/`.html`/`.js`/executables, randomized UUID storage filenames, and authenticated downloads with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'`.
- **Immutable Hash-Chained AuditLog**: `AuditLog` overrides `save()`/`delete()` and uses a custom `QuerySet`/`Manager` blocking `.update()`, `.delete()`, and `.bulk_update()`, redacts sensitive metadata keys automatically, and links entries via a SHA-256 `prev_hash -> entry_hash` cryptographic chain verifiable via `GET /api/v1/audit-logs/verify-chain/`.
- **Signed Slack Actions**: Interactive Slack button callbacks (`POST /api/v1/integrations/slack/actions/`) verify HMAC-SHA256 `X-Slack-Signature` and timestamp replay window (`300s`).
- **CSV Formula Injection Neutralization**: `sanitize_csv_cell()` prefixes values starting with `=`, `+`, `-`, `@`, `\t`, or `\r` with `'`.
