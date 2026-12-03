import pytest
from apps.accounts.models import EngineerProfile
from apps.assignment.services import AssignmentService
from apps.ticketing.models import Ticket
from apps.ticketing.services import TicketLifecycleService


@pytest.mark.django_db
def test_engineer_assignment_scoring_capacity_and_fallback(seeded_env):
    emp = seeded_env["emp1"]
    mgr = seeded_env["manager"]
    eng_net = seeded_env["eng_net"]
    eng_hw = seeded_env["eng_hw"]
    prof_net = seeded_env["prof_net"]
    prof_hw = seeded_env["prof_hw"]
    tc_net = seeded_env["tc_net"]
    tc_hw = seeded_env["tc_hw"]

    # 1. Skill matching selects Network Engineer for Network Connectivity ticket
    t_net = TicketLifecycleService.create_ticket(
        title="VLAN routing flap",
        description="Core VLAN packet drops",
        category=tc_net,
        requester=emp,
    )
    assert t_net.assigned_engineer_id == eng_net.id
    prof_net.refresh_from_db()
    assert prof_net.active_workload == 1

    # 2. Skill matching selects Hardware Engineer for Hardware Failure ticket
    t_hw = TicketLifecycleService.create_ticket(
        title="Workstation PSU failure",
        description="No power",
        category=tc_hw,
        requester=emp,
    )
    assert t_hw.assigned_engineer_id == eng_hw.id

    # 3. Unavailable & maxed-out engineers cause unassigned fallback
    prof_net.availability = EngineerProfile.Availability.ON_LEAVE
    prof_net.save()
    prof_hw.active_workload = prof_hw.max_workload
    prof_hw.save()

    t_unassigned = TicketLifecycleService.create_ticket(
        title="Switch uplink issue",
        description="Uplink down",
        category=tc_net,
        requester=emp,
    )
    assert t_unassigned.assigned_engineer is None
    assert t_unassigned.status == Ticket.Status.OPEN
    assert t_unassigned.assignment_attention_required is True

    # 4. Manual manager reassignment works cleanly
    prof_net.availability = EngineerProfile.Availability.AVAILABLE
    prof_net.save()
    AssignmentService.manual_assign_ticket(
        ticket=t_unassigned, engineer_user=eng_net, assigned_by=mgr, reason="Urgent coverage"
    )
    t_unassigned.refresh_from_db()
    assert t_unassigned.assigned_engineer_id == eng_net.id
