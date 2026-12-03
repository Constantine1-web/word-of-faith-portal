import pytest
from apps.inventory.models import NetworkDevice
from apps.monitoring.models import MonitoringCheck, SimulationDeviceState
from apps.monitoring.services import MonitoringService


@pytest.mark.django_db
def test_simulated_monitoring_thresholds_and_recovery(seeded_env):
    router = seeded_env["router"]
    sim = router.simulation_state

    # 1. Healthy check
    res = MonitoringService.check_device(router.id)
    assert res["result"] == MonitoringCheck.Result.SUCCESS
    assert res["environment"] == MonitoringCheck.Environment.SIMULATION

    # 2. Degraded check
    sim.forced_status = SimulationDeviceState.ForcedStatus.DEGRADED
    sim.simulated_latency_ms = 260.0
    sim.simulated_packet_loss_pct = 15.0
    sim.save()
    res = MonitoringService.check_device(router.id)
    assert res["result"] == MonitoringCheck.Result.DEGRADED
    assert res["new_status"] == NetworkDevice.Status.DEGRADED

    # 3. Consecutive failures -> must NOT go OFFLINE until threshold=3
    sim.forced_status = SimulationDeviceState.ForcedStatus.OFFLINE
    sim.save()
    MonitoringService.check_device(router.id)  # failure 2 (was 1 from degraded)
    router.refresh_from_db()
    assert router.status == NetworkDevice.Status.DEGRADED

    MonitoringService.check_device(router.id)  # failure 3 == failure_threshold
    router.refresh_from_db()
    assert router.status == NetworkDevice.Status.OFFLINE

    # 4. Recovery requires recovery_threshold=2 consecutive successes
    sim.forced_status = SimulationDeviceState.ForcedStatus.NORMAL
    sim.save()
    MonitoringService.check_device(router.id)
    router.refresh_from_db()
    assert router.status == NetworkDevice.Status.OFFLINE

    MonitoringService.check_device(router.id)
    router.refresh_from_db()
    assert router.status == NetworkDevice.Status.ONLINE
    assert MonitoringCheck.objects.filter(device=router).count() == 6
