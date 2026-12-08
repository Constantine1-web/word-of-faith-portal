# Installation & Deployment Guide — OpsBridge

## 1. Prerequisites
- **Local Windows Development**: Python 3.12+, Node.js 20+, npm
- **Full Containerized Stack**: Docker & Docker Compose v2

---

## 2. Windows Local Development Setup

### Backend (Django + SQLite WAL + Eager Celery Fallback)
```powershell
cd opsbridge\backend
python -m venv .venv
.\.venv\Scripts\pip.exe install -r requirements.txt
.\.venv\Scripts\python.exe manage.py migrate
.\.venv\Scripts\python.exe manage.py seed_opsbridge
.\.venv\Scripts\python.exe manage.py runserver 127.0.0.1:8000
```

### Frontend (React 19 + TypeScript + Vite)
```powershell
cd opsbridge\frontend
npm.cmd install
npm.cmd run dev
```
Access the UI at `http://localhost:5173`. Vite proxies `/api/*` directly to `http://127.0.0.1:8000` so session cookies and CSRF tokens work seamlessly same-origin.

---

## 3. Docker Compose Setup (PostgreSQL 16 + Redis 7 + Celery + Beat + Gunicorn + Nginx)
1. Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```
2. Update `.env` for Docker/production:
   - Set a strong `DJANGO_SECRET_KEY`
   - Set `DJANGO_SETTINGS_MODULE=opsbridge.settings.prod`
   - Set `DJANGO_DEBUG=False`
   - Set `USE_SQLITE_FALLBACK=false`
   - Set a strong `POSTGRES_PASSWORD`
   - Optional: add `SLACK_WEBHOOK_URL`, `TWILIO_*`, or `EMAIL_HOST` credentials.
3. Build and start all 6 services (`postgres`, `redis`, `backend`, `celery-worker`, `celery-beat`, `frontend`):
   ```bash
   docker compose up --build -d
   ```
4. Seed demonstration data (optional, dev/demo environments only):
   ```bash
   docker compose exec backend python manage.py seed_opsbridge
   ```
5. Open `http://localhost:8080`.

### Enabling Optional Real ICMP Monitoring in Docker
By default OpsBridge runs in `SIMULATION` mode. If deploying into an authorized lab where non-root containers should run `ping`, add `cap_add: [NET_RAW]` or `sysctls: net.ipv4.ping_group_range: "0 2147483647"` to the `celery-worker` and `backend` services in `docker-compose.yml`.

---

## 4. Vercel Services + Neon Postgres Deployment

OpsBridge supports single-origin deployment on Vercel using **Vercel Services** (`opsbridge/vercel.json`) and **Neon Postgres** (`DATABASE_URL`):

1. Link the `opsbridge/` directory as its own Vercel project (`vercel link --project opsbridge`) and provision Neon Postgres (`vercel integration add neon --billing-plan free_v3`).
2. Configure production environment variables on Vercel:
   - `DJANGO_SECRET_KEY` (random 48+ byte secret)
   - `CRON_SECRET` (random 32+ byte secret for `/api/v1/monitoring/cron/tick/`)
   - `DJANGO_SETTINGS_MODULE=opsbridge.settings.prod`
   - `VITE_API_BASE_URL=/api/v1`
3. Run migrations and optionally seed demo data against Neon (`DATABASE_URL_UNPOOLED`):
   ```bash
   python manage.py migrate --noinput
   python manage.py seed_opsbridge
   ```
4. Deploy with `vercel deploy --prod`.

> **Serverless Runtime Notes:** On Vercel Hobby Python WSGI, `CELERY_TASK_ALWAYS_EAGER` defaults to `True` when `CELERY_BROKER_URL` is unset, `monitoring-sla-tick` runs on a `*/15 * * * *` schedule (subject to Vercel Hobby 15-minute jitter), WebSockets (`ws/noc/`) automatically fall back to TanStack Query polling (`SYNC`), and local `MEDIA_ROOT` uploads are ephemeral without external object storage.

---

## 5. Troubleshooting
- **Windows `tzdata` error**: Ensure `tzdata` is installed in `.venv` (`pip install tzdata`) so `zoneinfo.ZoneInfo` resolves business-hours timezones.
- **PowerShell script execution policy**: Always use `npm.cmd` and `.\.venv\Scripts\python.exe` instead of `.ps1` wrapper scripts.
- **CSRF 403 behind reverse proxy**: Ensure `CSRF_TRUSTED_ORIGINS` includes the exact browser origin (e.g. `http://localhost:8080`).
