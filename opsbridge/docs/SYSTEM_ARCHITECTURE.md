# System Architecture — OpsBridge

## 1. High-Level Architecture Diagram

```mermaid
flowchart TB
    subgraph Client["Frontend SPA (React 19 + TypeScript + Vite + Tailwind + Recharts)"]
        UI["17 Role-Aware Pages (Code-Split via React.lazy)\nLight & Dark Theme | Persisted Preferences"]
        TQ["TanStack Query + Session/CSRF API Client"]
    end

    subgraph Edge["Same-Origin Reverse Proxy (Nginx in Prod / Vite Proxy in Dev)"]
        RP["/api/v1/* -> Django\n/static/* -> Collected Static\nSecurity Headers & Gzip"]
    end

    subgraph Backend["Backend Modular Monolith (Django 5.2 + DRF + Gunicorn)"]
        AUTH["accounts: Session+CSRF Auth, RBAC, Engineers, Skills"]
        TKT["ticketing: State Machine, PriorityEngine, SLAEngine"]
        INV["inventory: Devices, MonitoringConfig, StatusHistory"]
        MON["monitoring: Simulation | ICMP | TCP Adapters + Allowlist"]
        INC["incidents: Correlation, Deduplication, Hysteresis, Recovery"]
        ASG["assignment: Weighted Scoring + Select-For-Update Allocation"]
        NTF["notifications: Event Bus + InApp/Slack/WhatsApp/Email/Mock"]
        RPT["reporting: DB Aggregations, CSV (Formula-Safe), PDF"]
        AUD["audit: Immutable AuditLog + Cached SystemSetting"]
    end

    subgraph Async["Celery 5 + Celery Beat + Redis 7"]
        BEAT["Celery Beat (DatabaseScheduler)\n20s Monitoring | 60s SLA | 15m Workload Reconcile | Daily Prune"]
        WORK["Celery Workers\nDevice Probes | External Notification Retries"]
        RED["Redis 7 (AOF)\nTask Broker | Per-Device Atomic Locks | Settings Cache"]
    end

    subgraph Persistence["Relational Database & Storage"]
        PG[("PostgreSQL 16 (Primary)\nSQLite WAL (Local Dev Fallback)")]
        MEDIA["Protected Media Volume (/app/media)\nAuthorized FileResponse Downloads"]
    end

    UI --> TQ --> RP --> Backend
    BEAT --> RED --> WORK --> Backend
    Backend --> PG
    Backend --> RED
    Backend --> MEDIA
    NTF -. env-only optional .-> EXT["Slack Webhook / Twilio WhatsApp / SMTP"]
```

## 2. Module Responsibilities & Unidirectional Dependencies
- **`apps.audit`**: Core operational settings (`SystemSetting`, cached in Redis/LocMem) and immutable `AuditLog`. Has zero upward business-logic dependencies.
- **`apps.accounts`**: Custom email-based `User`, `UserRole`, `Department`, `Skill`, `EngineerProfile`, `EngineerSkill`, Session+CSRF authentication views, and DRF RBAC permissions.
- **`apps.inventory`**: `DeviceCategory`, `NetworkDevice`, `DeviceMonitoringConfiguration`, `DeviceStatusHistory`, and uptime/check analytics endpoints.
- **`apps.ticketing`**: `Ticket`, `TicketSequence`, `SLAConfiguration`, `PriorityEngine`, `SLAEngine`, `TicketLifecycleService`, comments, and secure file attachments.
- **`apps.assignment`**: `AssignmentService` ranking and locking `EngineerProfile` rows to allocate tickets safely.
- **`apps.monitoring`**: Isolated `SimulationMonitoringAdapter`, `ICMPMonitoringAdapter`, and `TCPMonitoringAdapter`, `MonitoringAllowlist`, `MonitoringCheck`, and the Simulation Control Centre API.
- **`apps.incidents`**: `Incident` (nullable `OneToOneField` to `Ticket`) and `IncidentEvidence`, keeping `ticketing` decoupled from `incidents`.
- **`apps.notifications`**: Event-driven `NotificationService` writing in-app notifications in-transaction and dispatching external adapters post-commit via `transaction.on_commit()`.
- **`apps.reporting`**: Real-database dashboard telemetry, date-filtered operational summaries, formula-safe CSV exports, ReportLab PDF exports, and role-scoped global search.

## 3. Concurrency & Reliability Patterns
1. **Network Probes Outside DB Transactions**: ICMP, TCP, and simulated checks execute *outside* `transaction.atomic()`. Database row locks (`select_for_update()`) on `NetworkDevice` are acquired only when recording results and evaluating incident transitions.
2. **Per-Device Redis Locks & Stale Discard**: `cache.add(f"opsbridge:mon:dev:{id}", token, timeout)` prevents overlapping probes for slow hosts, while `outcome.checked_at < device.last_checked_at` discards out-of-order results.
3. **Post-Commit Task Dispatch**: External notifications and async jobs are scheduled inside `transaction.on_commit()` so workers never read uncommitted rows or alert on rolled-back transactions.
4. **Deterministic Row Locking in Assignment**: `EngineerProfile.objects.select_for_update().order_by("id")` prevents deadlocks and over-allocation during concurrent outage alert storms.
