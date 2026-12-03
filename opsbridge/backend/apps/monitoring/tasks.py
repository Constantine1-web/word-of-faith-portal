from celery import shared_task
from django.core.cache import cache
from apps.inventory.models import NetworkDevice
from .services import MonitoringService


@shared_task(name="apps.monitoring.tasks.execute_device_check_task")
def execute_device_check_task(device_id: int):
    return MonitoringService.check_device(device_id)


@shared_task(name="apps.monitoring.tasks.run_scheduled_monitoring_cycle")
def run_scheduled_monitoring_cycle():
    cycle_lock = "opsbridge:mon:cycle_lock"
    if not cache.add(cycle_lock, "1", timeout=15):
        return {"skipped": True, "reason": "cycle_already_running"}
    try:
        from datetime import timedelta
        from django.utils import timezone

        now = timezone.now()
        dispatched = 0
        for dev in NetworkDevice.objects.select_related("monitoring_config").filter(is_active=True).exclude(
            status=NetworkDevice.Status.MAINTENANCE
        ):
            cfg = getattr(dev, "monitoring_config", None)
            interval = cfg.interval_seconds if cfg else 60
            if dev.last_checked_at is None or (dev.last_checked_at + timedelta(seconds=interval) <= now):
                execute_device_check_task.delay(dev.id)
                dispatched += 1
        return {"dispatched": dispatched}
    finally:
        cache.delete(cycle_lock)


@shared_task(name="apps.monitoring.tasks.prune_old_monitoring_checks_task")
def prune_old_monitoring_checks_task():
    deleted = MonitoringService.prune_old_checks()
    return {"deleted_checks": deleted}
