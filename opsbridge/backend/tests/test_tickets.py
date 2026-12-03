import pytest
from rest_framework.test import APIClient
from apps.ticketing.models import Ticket, TicketComment
from apps.ticketing.services import PriorityEngine, TicketLifecycleService


@pytest.mark.django_db
def test_ticket_reference_priority_lifecycle_and_reopen(seeded_env):
    emp = seeded_env["emp1"]
    eng = seeded_env["eng_net"]
    mgr = seeded_env["manager"]
    tc_net = seeded_env["tc_net"]
    router = seeded_env["router"]

    # Requester cannot spoof P1 for an individual workstation issue
    prio, _ = PriorityEngine.calculate(
        category=seeded_env["tc_hw"],
        device=None,
        perceived_severity=Ticket.PerceivedSeverity.CRITICAL,
        affected_users_count=1,
        business_impact=Ticket.BusinessImpact.INDIVIDUAL,
    )
    assert prio in (Ticket.Priority.P3, Ticket.Priority.P4)

    # Create ticket via service -> generates OPS-YYYY-NNNNN & auto-assigns
    t1 = TicketLifecycleService.create_ticket(
        title="Office network port dead",
        description="Wall jack disconnected",
        category=tc_net,
        requester=emp,
        affected_device=router,
        perceived_severity=Ticket.PerceivedSeverity.HIGH,
        affected_users_count=15,
        business_impact=Ticket.BusinessImpact.DEPARTMENT,
    )
    assert t1.reference.startswith("OPS-")
    assert t1.status == Ticket.Status.ASSIGNED
    assert t1.assigned_engineer_id == eng.id

    # Transitions: ASSIGNED -> IN_PROGRESS -> RESOLVED -> CLOSED -> REOPENED
    t1 = TicketLifecycleService.transition_status(ticket=t1, new_status=Ticket.Status.IN_PROGRESS, actor=eng, notes="Diagnosing")
    t1 = TicketLifecycleService.transition_status(ticket=t1, new_status=Ticket.Status.RESOLVED, actor=eng, notes="Fixed patch cable")
    assert t1.resolved_at is not None

    # Employee confirms closure
    t1 = TicketLifecycleService.transition_status(ticket=t1, new_status=Ticket.Status.CLOSED, actor=emp, notes="Confirmed working")
    assert t1.closed_at is not None

    # Employee reopens
    t1 = TicketLifecycleService.transition_status(ticket=t1, new_status=Ticket.Status.REOPENED, actor=emp, notes="Dropped again")
    assert t1.status == Ticket.Status.REOPENED
    assert t1.status_history.count() >= 5

    # Internal comment is hidden from Employee via API
    TicketComment.objects.create(ticket=t1, author=mgr, body="SECRET_INTERNAL_NOTE", is_internal=True)
    TicketComment.objects.create(ticket=t1, author=mgr, body="PUBLIC_UPDATE", is_internal=False)

    client = APIClient()
    client.force_authenticate(user=emp)
    detail = client.get(f"/api/v1/tickets/{t1.id}/").json()
    bodies = [c["body"] for c in detail["comments"]]
    assert "PUBLIC_UPDATE" in bodies
    assert "SECRET_INTERNAL_NOTE" not in bodies
