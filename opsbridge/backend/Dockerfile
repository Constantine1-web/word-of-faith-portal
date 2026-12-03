FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

# Install PostgreSQL client libs & iputils-ping for optional allowlisted ICMP checks
RUN apt-get update && apt-get install -y --no-install-recommends \
    iputils-ping \
    libpq5 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

RUN addgroup --system opsbridge && adduser --system --ingroup opsbridge opsbridge \
    && mkdir -p /app/media /app/staticfiles \
    && chown -R opsbridge:opsbridge /app

USER opsbridge

EXPOSE 8000

CMD ["sh", "-c", "python manage.py migrate --noinput && python manage.py collectstatic --noinput && gunicorn opsbridge.wsgi:application --bind 0.0.0.0:8000 --workers 3 --timeout 60 --access-logfile - --error-logfile -"]
