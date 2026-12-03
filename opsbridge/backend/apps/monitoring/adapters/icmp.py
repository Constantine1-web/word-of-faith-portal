import re
import subprocess
import sys
import time
from django.utils import timezone
from apps.inventory.models import NetworkDevice
from apps.monitoring.models import MonitoringCheck
from .base import CheckOutcome, validate_real_monitoring_target

LATENCY_REGEX = re.compile(r"(?:time|tiempo|zeit)[=<]\s*([\d.]+)\s*ms", re.IGNORECASE)
LOSS_REGEX = re.compile(r"(\d+(?:\.\d+)?)%\s*(?:packet\s*)?loss", re.IGNORECASE)


class ICMPMonitoringAdapter:
    """Safe, allowlist-enforced ICMP ping adapter using shell=False."""

    def execute(self, device: NetworkDevice) -> CheckOutcome:
        now = timezone.now()
        ip_obj = validate_real_monitoring_target(device)
        ip_str = str(ip_obj)
        cfg = device.monitoring_config

        if sys.platform.startswith("win"):
            cmd = ["ping", "-n", "1", "-w", "3000", ip_str]
        else:
            cmd = ["ping", "-c", "1", "-W", "3", "--", ip_str]

        start = time.monotonic()
        try:
            proc = subprocess.run(cmd, shell=False, capture_output=True, text=True, timeout=5)
            elapsed_ms = round((time.monotonic() - start) * 1000.0, 2)
        except subprocess.TimeoutExpired:
            return CheckOutcome(
                result=MonitoringCheck.Result.FAILURE,
                latency_ms=None,
                packet_loss_pct=100.0,
                error_message=f"ICMP ping timed out after 5s for {ip_str}.",
                environment=MonitoringCheck.Environment.REAL,
                check_type=MonitoringCheck.CheckType.ICMP,
                checked_at=now,
            )
        except OSError as exc:
            return CheckOutcome(
                result=MonitoringCheck.Result.FAILURE,
                latency_ms=None,
                packet_loss_pct=100.0,
                error_message=f"ICMP execution error: {exc}",
                environment=MonitoringCheck.Environment.REAL,
                check_type=MonitoringCheck.CheckType.ICMP,
                checked_at=now,
            )

        output = (proc.stdout or "") + "\n" + (proc.stderr or "")
        loss_match = LOSS_REGEX.search(output)
        packet_loss = float(loss_match.group(1)) if loss_match else (0.0 if proc.returncode == 0 else 100.0)
        lat_match = LATENCY_REGEX.search(output)
        latency_ms = float(lat_match.group(1)) if lat_match else (elapsed_ms if proc.returncode == 0 else None)

        if proc.returncode != 0:
            return CheckOutcome(
                result=MonitoringCheck.Result.FAILURE,
                latency_ms=None,
                packet_loss_pct=100.0,
                error_message=f"ICMP unreachable for {ip_str} (exit={proc.returncode}).",
                environment=MonitoringCheck.Environment.REAL,
                check_type=MonitoringCheck.CheckType.ICMP,
                checked_at=now,
            )

        is_degraded = (
            (latency_ms is not None and latency_ms >= cfg.latency_degraded_ms)
            or packet_loss >= cfg.packet_loss_degraded_pct
        )
        return CheckOutcome(
            result=MonitoringCheck.Result.DEGRADED if is_degraded else MonitoringCheck.Result.SUCCESS,
            latency_ms=latency_ms,
            packet_loss_pct=packet_loss,
            error_message="High ICMP latency/loss." if is_degraded else "",
            environment=MonitoringCheck.Environment.REAL,
            check_type=MonitoringCheck.CheckType.ICMP,
            checked_at=now,
        )
