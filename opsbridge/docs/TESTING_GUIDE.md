# Testing Guide — OpsBridge

## 1. Automated Backend Test Suite (`pytest`)
All core business workflows are covered by automated tests under `backend/tests/`:

| Test File | Coverage |
|---|---|
| `tests/test_auth.py` | Healthcheck, login/logout, invalid credentials, deactivated account denial, 4-role RBAC permission matrix |
| `tests/test_tickets.py` | Priority spoofing prevention, atomic `OPS-YYYY-NNNNN` generation, 9-state lifecycle transitions, reopening, internal comment isolation |
| `tests/test_monitoring.py` | Simulation healthy/degraded/offline probes, consecutive failure & recovery thresholds, historical `MonitoringCheck` persistence |
| `tests/test_incidents.py` | Threshold-triggered auto incident + P1 ticket creation, evidence deduplication across repeated failures, recovery detection without silent ticket closure, notification delivery logs, ticket-incident resolution sync |
| `tests/test_assignment.py` | Skill matching, workload scoring, unavailable & max-capacity exclusions, unassigned queue fallback, manual manager override |
| `tests/test_sla.py` | Weekend/after-hours business-minute clamping, `PENDING_USER` SLA pause/resume, deadline scanner & breach flagging |
| `tests/test_security.py` | `AuditLog` immutability (`save`/`delete`/`update`/`bulk_update` guards) & secret redaction, `SystemSetting` secret rejection, `.svg` XSS upload rejection, real-monitoring allowlist & loopback blocking, CSV formula-injection neutralization |

### Running Backend Tests & Checks
```powershell
cd opsbridge\backend
.\.venv\Scripts\python.exe manage.py check
.\.venv\Scripts\python.exe manage.py makemigrations --check --dry-run
.\.venv\Scripts\python.exe -m pytest -v
```

## 2. Frontend Typecheck & Production Build
```powershell
cd opsbridge\frontend
npm.cmd run typecheck
npm.cmd run build
```
