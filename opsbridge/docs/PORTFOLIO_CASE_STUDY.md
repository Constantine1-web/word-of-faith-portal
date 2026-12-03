# Portfolio Case Study — OpsBridge

## 1. Problem Statement
Internal IT support teams frequently operate with fragmented tooling: employees file requests in a ticketing portal while network health lives in separate monitoring scripts. This disconnect delays root-cause visibility during infrastructure outages, causes alert fatigue from transient packet drops, and leads to unbalanced manual ticket assignment.

## 2. Engineering Approach & Architecture
OpsBridge unifies **IT Service Management (ITSM)** and **Network Monitoring** in a modular Django 5 + DRF + Celery + PostgreSQL 16 backend paired with a React 19 + TypeScript + Tailwind + Recharts NOC interface.

Key engineering decisions:
- **Separation of Network I/O and Database Locks**: Probes execute outside `transaction.atomic()`, preventing socket/ping timeouts from holding row locks.
- **Database-Enforced Incident Deduplication**: A partial unique constraint (`uniq_active_incident_per_device`) combined with consecutive failure/recovery thresholds eliminates duplicate outage tickets and alert flapping.
- **Deterministic Weighted Engineer Allocation**: Row-locked `EngineerProfile` scoring prevents over-allocation during simultaneous outage bursts.
- **Business-Hours SLA Engine**: Timezone-aware (`zoneinfo`) precomputed due/warning timestamps enable O(1) indexed deadline scans and accurate pause/resume on `Pending User` / `Pending External Support`.

## 3. Networking & Security Concepts Demonstrated
- Layer-3 ICMP reachability, RTT latency measurement, packet loss tracking, and Layer-4 TCP service port checks.
- Strict `ipaddress` CIDR/IP validation, loopback/link-local isolation, `shell=False` command execution, and a Simulation-first safety boundary.
- Defense-in-depth: Argon2 password hashing, HttpOnly Session+CSRF authentication, queryset-level internal-note isolation, XSS-safe file downloads (`Content-Disposition: attachment`, `.svg`/`.html` blocked), SSRF-checked webhooks, CSV formula neutralization, and an immutable append-only `AuditLog`.

## 4. Testing Evidence
Verified via automated `pytest` suites covering authentication/RBAC, ticket lifecycles, simulated monitoring thresholds, incident deduplication/recovery, engineer assignment scoring, business-hours SLA math, and security controls, alongside TypeScript/Vite production builds and live HTTP end-to-end verification.

## 5. Limitations & Future Roadmap
- **Limitations**: Default demonstration runs in Simulation Mode with SQLite WAL fallback on machines lacking PostgreSQL/Docker; external Slack/Twilio/SMTP providers log `SIMULATED` until credentials are supplied via environment variables.
- **Future Extensions**: SNMP/Prometheus telemetry ingestion, WebSocket live event streaming (Django Channels), Active Directory / OIDC SSO integration, and automated dependency topology mapping (switch-to-downstream-host root-cause suppression).
