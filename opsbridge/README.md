# OpsBridge — Automated IT Helpdesk Ticketing & Network Monitoring Platform

> **"One platform for IT support, infrastructure visibility and incident response."**

OpsBridge is a full-stack internal IT Operations and Service Management (ITSM) platform built to demonstrate how an enterprise IT support and infrastructure team operates: combining an employee helpdesk, rule-based ticket priority and business-hours SLA tracking, weighted engineer auto-allocation, scheduled network monitoring (with safe-by-default Simulation Mode + optional allowlisted ICMP/TCP probes), automated incident correlation & deduplication, multi-channel notifications, operational reporting (CSV/PDF), and immutable audit logging.

---

## Tech Stack

- **Backend:** Python 3.12, Django 5.2, Django REST Framework, `drf-spectacular` (OpenAPI 3), Django Channels + Daphne (WebSockets), Celery 5 + Celery Beat (`django-celery-beat`), Redis 7, `pyotp` (TOTP MFA)
- **Database:** PostgreSQL 16 (with cross-compatible SQLite WAL local development fallback)
- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS, TanStack Query, Recharts, Lucide Icons, Nginx
- **Deployment & Observability:** Docker & Docker Compose, Vercel Services + Neon Postgres (`vercel.json`), Prometheus `/metrics`, GitHub Actions CI

---

## Quick Start (Windows Local Development)

### 1. Backend
```powershell
cd backend
.\.venv\Scripts\python.exe manage.py migrate
.\.venv\Scripts\python.exe manage.py seed_opsbridge
.\.venv\Scripts\python.exe manage.py runserver 127.0.0.1:8000
```

### 2. Frontend
```powershell
cd frontend
npm.cmd install
npm.cmd run dev
```
Open `http://localhost:5173`.

### 3. Docker Compose (PostgreSQL 16 + Redis + Celery + Beat + Gunicorn + Nginx)
```bash
cp .env.example .env
# Edit .env: set DJANGO_SETTINGS_MODULE=opsbridge.settings.prod, DJANGO_DEBUG=False, USE_SQLITE_FALLBACK=false
docker compose up --build -d
docker compose exec backend python manage.py seed_opsbridge
```
Open `http://localhost:8080`.

### 4. Vercel + Neon Postgres (Serverless Demo Deployment)
`vercel.json` defines a Vercel Services configuration combining the React SPA (`frontend`) and Django WSGI backend (`backend`) under one origin, with Neon Postgres (`DATABASE_URL`) and a 15-minute Vercel Schedule (`POST /api/v1/monitoring/cron/tick/` secured by `CRON_SECRET`).
See [Installation & Deployment](docs/INSTALLATION_AND_DEPLOYMENT.md) for setup details.

---

## Development-Only Demo Credentials

> **Security Notice:** These accounts are created by `seed_opsbridge` solely for local demonstration and portfolio evaluation. Never deploy default credentials to production.

| Role | Email | Password |
|---|---|---|
| System Administrator | `admin@opsbridge.local` | `OpsBridge@2026!` |
| IT Manager | `manager@opsbridge.local` | `OpsBridge@2026!` |
| Network Support Engineer | `net.eng@opsbridge.local` | `OpsBridge@2026!` |
| Systems Support Engineer | `sys.eng@opsbridge.local` | `OpsBridge@2026!` |
| Hardware Support Engineer | `hw.eng@opsbridge.local` | `OpsBridge@2026!` |
| Software Support Engineer | `app.eng@opsbridge.local` | `OpsBridge@2026!` |
| Employee / Requester | `alice.employee@opsbridge.local` | `OpsBridge@2026!` |

---

## Portfolio Documentation (`/docs`)

1. [Project Overview](docs/PROJECT_OVERVIEW.md)
2. [System Architecture](docs/SYSTEM_ARCHITECTURE.md)
3. [Database Design & ERD](docs/DATABASE_DESIGN.md)
4. [Network Monitoring Guide](docs/NETWORK_MONITORING_GUIDE.md)
5. [Incident & Ticketing Workflow](docs/INCIDENT_AND_TICKETING_WORKFLOW.md)
6. [Security & Threat Model](docs/SECURITY_AND_THREAT_MODEL.md)
7. [Installation & Deployment](docs/INSTALLATION_AND_DEPLOYMENT.md)
8. [Testing Guide](docs/TESTING_GUIDE.md)
9. [Demonstration Guide (Main Router Outage)](docs/DEMONSTRATION_GUIDE.md)
10. [Portfolio Case Study](docs/PORTFOLIO_CASE_STUDY.md)
