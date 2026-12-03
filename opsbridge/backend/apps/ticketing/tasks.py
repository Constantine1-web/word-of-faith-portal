from celery import shared_task
from .services import SLAEngine


@shared_task(name="apps.ticketing.tasks.evaluate_sla_deadlines_task")
def evaluate_sla_deadlines_task():
    return SLAEngine.evaluate_all_sla_deadlines()
