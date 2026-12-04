import logging
import uuid
from datetime import timedelta
from django.core.cache import cache
from django.db import transaction
from django.utils import timezone
from apps.audit.realtime import broadcast_noc_event
from apps.audit.services import get_setting, log_audit
from apps.inventory.models import DeviceMonitoringConfiguration, DeviceStatusHistory, NetworkDevice
from apps.monitoring.adapters.base import CheckOutcome
from apps.monitoring.adapters.http_health import HTTPHealthAdapter
from apps.monitoring.adapters.icmp import ICMPMonitoringAdapter
from apps.monitoring.adapters.simulation import SimulationMonitoringAdapter
from apps.monitoring.adapters.tcp import TCPMonitoringAdapter
from apps.monitoring.models import MonitoringCheck, MonitoringHourlyRollup, SimulationDeviceState

logger = logging.getLogger("opsbridge.monitoring")


class MonitoringService:
    """Executes isolated device checks outside DB locks and evaluates state atomically."""

    @staticmethod
    def _select_adapter(device: NetworkDevice):
        mode = get_setting("monitoring_mode", "SIMULATION")
        cfg = getattr(device, "monitoring_config", None)
        if mode == "REAL" and cfg and cfg.real_monitoring_allowed:
            if cfg.method == DeviceMonitoringConfiguration.Method.ICMP:
                return ICMPMonitoringAdapter()
            if cfg.method == DeviceMonitoringConfiguration.Method.TCP:
                return TCPMonitoringAdapter()
            if cfg.method == DeviceMonitoringConfiguration.Method.HTTP:
                return HTTPHealthAdapter()
        return SimulationMonitoringAdapter()

    @classmethod
    def check_device(cls, device_id: int, actor=None) -> dict:
        from apps.incidents.services import IncidentService

        device_snapshot = (
            NetworkDevice.objects.select_related("monitoring_config", "category", "department")
            .filter(pk=device_id)
            .first()
        )
        if not device_snapshot or not device_snapshot.is_active:
            return {"status": "skipped", "reason": "inactive_or_missing"}
        if device_snapshot.status == NetworkDevice.Status.MAINTENANCE:
            return {"status": "skipped", "reason": "maintenance"}

        cfg = getattr(device_snapshot, "monitoring_config", None)
        if cfg is None:
            cfg = DeviceMonitoringConfiguration.objects.create(device=device_snapshot)
            device_snapshot.monitoring_config = cfg

        lock_key = f"opsbridge:mon:dev:{device_id}"
        lock_token = uuid.uuid4().hex
        lock_ttl = max(int(cfg.interval_seconds), 30)
        if not cache.add(lock_key, lock_token, timeout=lock_ttl):
            return {"status": "skipped", "reason": "locked"}

        try:
            adapter = cls._select_adapter(device_snapshot)
            try:
                outcome: CheckOutcome = adapter.execute(device_snapshot)
            except PermissionError as exc:
                outcome = CheckOutcome(
                    result=MonitoringCheck.Result.FAILURE,
                    latency_ms=None,
                    packet_loss_pct=100.0,
                    error_message=str(exc),
                    environment=MonitoringCheck.Environment.REAL,
                    check_type=cfg.method,
                    checked_at=timezone.now(),
                )

            with transaction.atomic():
                device = (
                    NetworkDevice.objects.select_for_update()
                    .select_related("monitoring_config", "category", "department")
                    .get(pk=device_id)
                )
                if not device.is_active or device.status == NetworkDevice.Status.MAINTENANCE:
                    return {"status": "skipped", "reason": "inactive_or_maintenance"}

                # Discard stale out-of-order check outcomes
                if device.last_checked_at and outcome.checked_at < device.last_checked_at:
                    return {"status": "discarded", "reason": "stale_timestamp"}

                check = MonitoringCheck.objects.create(
                    device=device,
                    check_type=outcome.check_type,
                    environment=outcome.environment,
                    result=outcome.result,
                    latency_ms=outcome.latency_ms,
                    packet_loss_pct=outcome.packet_loss_pct,
                    error_message=outcome.error_message,
                    checked_at=outcome.checked_at,
                )

                prev_status = device.status
                new_status = prev_status

                if outcome.result == MonitoringCheck.Result.SUCCESS:
                    device.consecutive_failures = 0
                    device.consecutive_successes += 1
                    device.last_online_at = outcome.checked_at
                    if prev_status in (NetworkDevice.Status.UNKNOWN, NetworkDevice.Status.DEGRADED):
                        new_status = NetworkDevice.Status.ONLINE
                    elif prev_status == NetworkDevice.Status.OFFLINE:
                        if device.consecutive_successes >= cfg.recovery_threshold:
                            new_status = NetworkDevice.Status.ONLINE
                elif outcome.result == MonitoringCheck.Result.DEGRADED:
                    device.consecutive_successes = 0
                    device.consecutive_failures += 1
                    if prev_status != NetworkDevice.Status.OFFLINE:
                        if prev_status == NetworkDevice.Status.UNKNOWN or device.consecutive_failures >= 1:
                            new_status = NetworkDevice.Status.DEGRADED
                else:  # FAILURE
                    device.consecutive_successes = 0
                    device.consecutive_failures += 1
                    if device.consecutive_failures >= cfg.failure_threshold:
                        new_status = NetworkDevice.Status.OFFLINE
                    elif prev_status == NetworkDevice.Status.UNKNOWN:
                        new_status = NetworkDevice.Status.DEGRADED

                device.last_checked_at = outcome.checked_at
                device.status = new_status
                device.save(
                    update_fields=[
                        "status",
                        "last_checked_at",
                        "last_online_at",
                        "consecutive_failures",
                        "consecutive_successes",
                        "updated_at",
                    ]
                )

                if prev_status != new_status:
                    DeviceStatusHistory.objects.create(
                        device=device,
                        previous_status=prev_status,
                        new_status=new_status,
                        reason=outcome.error_message or f"{outcome.environment} check returned {outcome.result}",
                        changed_by=actor if (actor and getattr(actor, "is_authenticated", False)) else None,
                    )

                incident_result = IncidentService.handle_check_result(
                    device=device,
                    check=check,
                    previous_status=prev_status,
                    new_status=new_status,
                )

                cache.delete("opsbridge:dashboard:shared_monitoring")
                if prev_status != new_status or (incident_result and incident_result.get("action") == "incident_created"):
                    broadcast_noc_event(
                        "device_status_changed",
                        {
                            "device_id": device.id,
                            "device_name": device.name,
                            "previous_status": prev_status,
                            "new_status": new_status,
                            "result": check.result,
                        },
                    )

                return {
                    "device_id": device.id,
                    "device_name": device.name,
                    "check_id": check.id,
                    "result": check.result,
                    "environment": check.environment,
                    "latency_ms": check.latency_ms,
                    "packet_loss_pct": check.packet_loss_pct,
                    "previous_status": prev_status,
                    "new_status": new_status,
                    "consecutive_failures": device.consecutive_failures,
                    "consecutive_successes": device.consecutive_successes,
                    "incident": incident_result,
                }
        finally:
            if cache.get(lock_key) == lock_token:
                cache.delete(lock_key)

    @classmethod
    def run_cycle(cls, *, force_all: bool = False, device_ids: list[int] | None = None, actor=None) -> list[dict]:
        now = timezone.now()
        qs = NetworkDevice.objects.select_related("monitoring_config").filter(is_active=True).exclude(
            status=NetworkDevice.Status.MAINTENANCE
        )
        if device_ids:
            qs = qs.filter(id__in=device_ids)

        results = []
        for device in qs.order_by("id"):
            cfg = getattr(device, "monitoring_config", None)
            interval = cfg.interval_seconds if cfg else 60
            is_due = (
                force_all
                or device.last_checked_at is None
                or (device.last_checked_at + timedelta(seconds=interval) <= now)
            )
            if is_due:
                results.append(cls.check_device(device.id, actor=actor))
        return results

    @staticmethod
    def prune_old_checks() -> int:
        from zoneinfo import ZoneInfo
        from django.db.models import Avg, Count, Max, Min, Q
        from django.db.models.functions import TruncHour

        retention_days = int(get_setting("monitoring_retention_days", 30) or 30)
        cutoff = timezone.now() - timedelta(days=retention_days)
        with transaction.atomic():
            # Roll up into MonitoringHourlyRollup before deleting raw rows
            buckets = (
                MonitoringCheck.objects.filter(checked_at__lt=cutoff)
                .annotate(hour=TruncHour("checked_at", tzinfo=ZoneInfo("UTC")))
                .values("device_id", "hour")
                .annotate(
                    total=Count("id"),
                    succ=Count("id", filter=Q(result=MonitoringCheck.Result.SUCCESS)),
                    deg=Count("id", filter=Q(result=MonitoringCheck.Result.DEGRADED)),
                    fail=Count("id", filter=Q(result=MonitoringCheck.Result.FAILURE)),
                    avg_lat=Avg("latency_ms"),
                    min_lat=Min("latency_ms"),
                    max_lat=Max("latency_ms"),
                )
            )
            for b in buckets:
                if b["hour"] is not None:
                    MonitoringHourlyRollup.objects.update_or_create(
                        device_id=b["device_id"],
                        bucket_hour=b["hour"],
                        defaults={
                            "total_checks": b["total"],
                            "success_count": b["succ"],
                            "degraded_count": b["deg"],
                            "failure_count": b["fail"],
                            "avg_latency_ms": round(b["avg_lat"], 2) if b["avg_lat"] is not None else None,
                            "min_latency_ms": b["min_lat"],
                            "max_latency_ms": b["max_lat"],
                        },
                    )

            deleted_count, _ = (
                MonitoringCheck.objects.filter(checked_at__lt=cutoff, incident_evidence__isnull=True).delete()
            )
            return deleted_count

    @staticmethod
    def reset_simulation_lab(actor=None, request=None) -> dict:
        with transaction.atomic():
            SimulationDeviceState.objects.all().update(
                forced_status=SimulationDeviceState.ForcedStatus.NORMAL,
                simulated_latency_ms=None,
                simulated_packet_loss_pct=0.0,
                intermittent_failure_rate=0.0,
                scenario_name="",
            )
            to_online = list(
                NetworkDevice.objects.filter(is_active=True)
                .exclude(status=NetworkDevice.Status.MAINTENANCE)
                .exclude(status=NetworkDevice.Status.ONLINE)
            )
            history_rows = [
                DeviceStatusHistory(
                    device=dev,
                    previous_status=dev.status,
                    new_status=NetworkDevice.Status.ONLINE,
                    reason="Simulation lab environment reset",
                    changed_by=actor,
                )
                for dev in to_online
            ]
            if history_rows:
                DeviceStatusHistory.objects.bulk_create(history_rows)

            NetworkDevice.objects.filter(is_active=True).exclude(
                status=NetworkDevice.Status.MAINTENANCE
            ).update(
                status=NetworkDevice.Status.ONLINE,
                consecutive_failures=0,
                consecutive_successes=2,
            )
            log_audit(
                actor=actor,
                action="SIMULATION_LAB_RESET",
                resource_type="Simulation",
                resource_id="lab",
                summary="Reset all simulated devices to healthy NORMAL/ONLINE state",
                request=request,
            )
            cache.delete("opsbridge:dashboard:shared_monitoring")
            broadcast_noc_event("simulation_reset", {})
        return {"reset": True}
