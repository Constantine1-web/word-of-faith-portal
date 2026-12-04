import time
import requests
from django.utils import timezone
from apps.inventory.models import NetworkDevice
from apps.monitoring.models import MonitoringCheck
from .base import CheckOutcome, validate_real_monitoring_target


class HTTPHealthAdapter:
    """Allowlist-enforced HTTP endpoint health check against explicitly configured IP, port, and path."""

    def execute(self, device: NetworkDevice) -> CheckOutcome:
        now = timezone.now()
        ip_obj = validate_real_monitoring_target(device)
        cfg = device.monitoring_config
        if not cfg.tcp_port:
            raise ValueError(f"Device '{device.name}' requires tcp_port for HTTP health monitoring.")

        port = int(cfg.tcp_port)
        scheme = "https" if port == 443 else "http"
        path = cfg.http_path if (cfg.http_path or "").startswith("/") else f"/{cfg.http_path or ''}"
        url = f"{scheme}://{ip_obj}:{port}{path}"

        start = time.monotonic()
        try:
            resp = requests.get(url, timeout=3.0, allow_redirects=False)
            elapsed_ms = round((time.monotonic() - start) * 1000.0, 2)
        except requests.RequestException as exc:
            return CheckOutcome(
                result=MonitoringCheck.Result.FAILURE,
                latency_ms=None,
                packet_loss_pct=100.0,
                error_message=f"HTTP health check to {url} failed: {exc}",
                environment=MonitoringCheck.Environment.REAL,
                check_type=MonitoringCheck.CheckType.HTTP,
                checked_at=now,
            )

        if resp.status_code >= 500:
            return CheckOutcome(
                result=MonitoringCheck.Result.FAILURE,
                latency_ms=elapsed_ms,
                packet_loss_pct=0.0,
                error_message=f"HTTP {resp.status_code} from {url}.",
                environment=MonitoringCheck.Environment.REAL,
                check_type=MonitoringCheck.CheckType.HTTP,
                checked_at=now,
            )

        is_degraded = elapsed_ms >= cfg.latency_degraded_ms or resp.status_code >= 400
        return CheckOutcome(
            result=MonitoringCheck.Result.DEGRADED if is_degraded else MonitoringCheck.Result.SUCCESS,
            latency_ms=elapsed_ms,
            packet_loss_pct=0.0,
            error_message=f"HTTP {resp.status_code} ({elapsed_ms}ms)" if is_degraded else "",
            environment=MonitoringCheck.Environment.REAL,
            check_type=MonitoringCheck.CheckType.HTTP,
            checked_at=now,
        )
