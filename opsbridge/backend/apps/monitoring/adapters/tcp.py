import socket
import time
from django.utils import timezone
from apps.inventory.models import NetworkDevice
from apps.monitoring.models import MonitoringCheck
from .base import CheckOutcome, validate_real_monitoring_target


class TCPMonitoringAdapter:
    """Safe TCP port connectivity adapter for explicitly configured device services only."""

    def execute(self, device: NetworkDevice) -> CheckOutcome:
        now = timezone.now()
        ip_obj = validate_real_monitoring_target(device)
        cfg = device.monitoring_config
        if not cfg.tcp_port:
            raise ValueError(f"Device '{device.name}' does not have an explicit tcp_port configured.")

        port = int(cfg.tcp_port)
        start = time.monotonic()
        try:
            with socket.create_connection((str(ip_obj), port), timeout=3.0):
                elapsed_ms = round((time.monotonic() - start) * 1000.0, 2)
        except OSError as exc:
            return CheckOutcome(
                result=MonitoringCheck.Result.FAILURE,
                latency_ms=None,
                packet_loss_pct=100.0,
                error_message=f"TCP connection to {ip_obj}:{port} failed: {exc}",
                environment=MonitoringCheck.Environment.REAL,
                check_type=MonitoringCheck.CheckType.TCP,
                checked_at=now,
            )

        is_degraded = elapsed_ms >= cfg.latency_degraded_ms
        return CheckOutcome(
            result=MonitoringCheck.Result.DEGRADED if is_degraded else MonitoringCheck.Result.SUCCESS,
            latency_ms=elapsed_ms,
            packet_loss_pct=0.0,
            error_message=f"High TCP handshake latency ({elapsed_ms}ms)." if is_degraded else "",
            environment=MonitoringCheck.Environment.REAL,
            check_type=MonitoringCheck.CheckType.TCP,
            checked_at=now,
        )
