from celery import shared_task
from .services import AssignmentService


@shared_task(name="apps.assignment.tasks.reconcile_engineer_workloads_task")
def reconcile_engineer_workloads_task():
    return AssignmentService.reconcile_all_workloads()
