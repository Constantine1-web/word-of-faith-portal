import pytest
from apps.incidents.models import Incident, IncidentEvidence
from apps.monitoring.models import SimulationDeviceState
from apps.monitoring.services import MonitoringService
from apps.notifications.models import NotificationDeliveryLog
from apps.ticketing.models import Ticket
from apps.ticketing.services import TicketLifecycleService


@pytest.mark.django_db(transaction=True)
def test_incident_automation_deduplication_and_recovery(seeded_env):
    router = seeded_env["router"]
    eng_net = seeded_env["eng_net"]
    sim = router.simulation_state

    sim.forced_status = SimulationDeviceState.ForcedStatus.OFFLINE
    sim.save()

    # Checks 1 and 2 are below failure_threshold=3 -> NO incident yet
    MonitoringService.check_device(router.id)
    MonitoringService.check_device(router.id)
    assert Incident.objects.filter(device=router).count() == 0

    # Check 3 breaches threshold -> creates 1 Incident + 1 P1 Ticket + auto-assigns Networking Engineer
    MonitoringService.check_device(router.id)
    assert Incident.objects.filter(device=router).count() == 1
    inc = Incident.objects.get(device=router)
    assert inc.status == Incident.Status.OPEN
    assert inc.ticket is not None
    assert inc.ticket.priority == Ticket.Priority.P1
    assert inc.ticket.assigned_engineer_id == eng_net.id

    # Checks 4 and 5 continue failing -> MUST NOT create duplicate incidents or tickets
    MonitoringService.check_device(router.id)
    MonitoringService.check_device(router.id)
    assert Incident.objects.filter(device=router).count() == 1
    assert Ticket.objects.filter(affected_device=router).count() == 1
    inc.refresh_from_db()
    assert inc.failure_count == 5
    assert IncidentEvidence.objects.filter(incident=inc).count() == 3

    # Restore router -> 2 healthy checks mark Incident RECOVERED, but do NOT silently close Ticket
    sim.forced_status = SimulationDeviceState.ForcedStatus.NORMAL
    sim.save()
    MonitoringService.check_device(router.id)
    MonitoringService.check_device(router.id)
    inc.refresh_from_db()
    assert inc.status == Incident.Status.RECOVERED
    assert inc.recovered_at is not None
    inc.ticket.refresh_from_db()
    assert inc.ticket.status not in (Ticket.Status.RESOLVED, Ticket.Status.CLOSED)

    # Notification delivery logs recorded simulated external channels when credentials unset
    assert NotificationDeliveryLog.objects.filter(status=NotificationDeliveryLog.Status.SIMULATED).exists()

    # Engineer resolves correlated ticket -> incident transitions to RESOLVED
    TicketLifecycleService.transition_status(
        ticket=inc.ticket, new_status=Ticket.Status.RESOLVED, actor=eng_net, notes="Verified BGP recovery"
    )
    inc.refresh_from_db()
    assert inc.status == Incident.Status.RESOLVED
