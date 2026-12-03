from celery import shared_task
from .services import NotificationService


@shared_task(
    name="apps.notifications.tasks.dispatch_external_notifications_task",
    autoretry_for=(Exception,),
    retry_backoff=True,
    max_retries=3,
)
def dispatch_external_notifications_task(log_ids: list[int]):
    return NotificationService.process_delivery_logs(log_ids)
