from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
import pytest
from apps.ticketing.models import Ticket
from apps.ticketing.services import SLAEngine, TicketLifecycleService


@pytest.mark.django_db
def test_business_hours_sla_pause_warning_and_breach(seeded_env):
    utc = ZoneInfo("UTC")
    # Saturday 10:00 UTC -> clamped forward to Monday 08:00 UTC
    sat = datetime(2026, 12, 5, 10, 0, tzinfo=utc)
    due = SLAEngine.add_business_minutes(sat, 30)
    assert due == datetime(2026, 12, 7, 8, 30, tzinfo=utc)

    # Create ticket and verify warning & breach scanning
    t = TicketLifecycleService.create_ticket(
        title="SLA test ticket",
        description="Testing deadlines",
        category=seeded_env["tc_hw"],
        requester=seeded_env["emp1"],
        auto_assign=False,
    )
    assert t.response_due_at is not None
    assert t.resolution_due_at is not None

    # Pause on PENDING_USER
    TicketLifecycleService.transition_status(
        ticket=t, new_status=Ticket.Status.PENDING_USER, actor=seeded_env["manager"], notes="Awaiting screenshot"
    )
    t.refresh_from_db()
    assert t.sla_paused_at is not None

    # While paused, deadline evaluator must NOT flag a breach even at future timestamp
    far_future = t.resolution_due_at + timedelta(days=5)
    res_paused = SLAEngine.evaluate_all_sla_deadlines(now=far_future)
    assert res_paused["breaches_detected"] == 0

    # Resume and verify breach detection fires cleanly
    TicketLifecycleService.transition_status(
        ticket=t, new_status=Ticket.Status.IN_PROGRESS, actor=seeded_env["manager"], notes="Screenshot received"
    )
    t.refresh_from_db()
    assert t.sla_paused_at is None
    res_breach = SLAEngine.evaluate_all_sla_deadlines(now=t.resolution_due_at + timedelta(minutes=10))
    assert res_breach["breaches_detected"] >= 1
    t.refresh_from_db()
    assert t.resolution_breached is True
