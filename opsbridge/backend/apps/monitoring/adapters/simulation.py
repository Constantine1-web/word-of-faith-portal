import random
from django.utils import timezone
from apps.inventory.models import NetworkDevice
from apps.monitoring.models import MonitoringCheck, SimulationDeviceState
from .base import CheckOutcome


class SimulationMonitoringAdapter:
    """Isolated deterministic/realistic simulation engine for the OpsBridge lab network."""

    def execute(self, device: NetworkDevice) -> CheckOutcome:
        now = timezone.now()
        sim, _ = SimulationDeviceState.objects.get_or_create(device=device)
        cfg = device.monitoring_config

        if sim.forced_status == SimulationDeviceState.ForcedStatus.OFFLINE:
            return CheckOutcome(
                result=MonitoringCheck.Result.FAILURE,
                latency_ms=None,
                packet_loss_pct=100.0,
                error_message=f"[SIMULATED] Destination host {device.ip_address} unreachable (Request timed out).",
                environment=MonitoringCheck.Environment.SIMULATION,
                check_type=MonitoringCheck.CheckType.SIMULATED,
                checked_at=now,
            )

        if sim.forced_status == SimulationDeviceState.ForcedStatus.DEGRADED:
            latency = sim.simulated_latency_ms if sim.simulated_latency_ms is not None else max(
                float(cfg.latency_degraded_ms) + 80.0, 240.0
            )
            loss = sim.simulated_packet_loss_pct if sim.simulated_packet_loss_pct > 0 else max(
                float(cfg.packet_loss_degraded_pct) + 10.0, 20.0
            )
            return CheckOutcome(
                result=MonitoringCheck.Result.DEGRADED,
                latency_ms=round(latency + random.uniform(-10.0, 15.0), 2),
                packet_loss_pct=round(min(99.0, loss), 1),
                error_message=f"[SIMULATED] High latency ({latency:.0f}ms) / packet loss ({loss:.1f}%) detected.",
                environment=MonitoringCheck.Environment.SIMULATION,
                check_type=MonitoringCheck.CheckType.SIMULATED,
                checked_at=now,
            )

        if sim.forced_status == SimulationDeviceState.ForcedStatus.INTERMITTENT:
            rate = sim.intermittent_failure_rate if sim.intermittent_failure_rate > 0 else 0.5
            if random.random() < rate:
                return CheckOutcome(
                    result=MonitoringCheck.Result.FAILURE,
                    latency_ms=None,
                    packet_loss_pct=100.0,
                    error_message=f"[SIMULATED] Intermittent probe drop on {device.ip_address}.",
                    environment=MonitoringCheck.Environment.SIMULATION,
                    check_type=MonitoringCheck.CheckType.SIMULATED,
                    checked_at=now,
                )
            latency = round(max(5.0, sim.base_latency_ms + random.uniform(20.0, 90.0)), 2)
            result = (
                MonitoringCheck.Result.DEGRADED
                if latency >= cfg.latency_degraded_ms
                else MonitoringCheck.Result.SUCCESS
            )
            return CheckOutcome(
                result=result,
                latency_ms=latency,
                packet_loss_pct=10.0 if result == MonitoringCheck.Result.DEGRADED else 0.0,
                error_message="[SIMULATED] Intermittent jitter observed." if result == MonitoringCheck.Result.DEGRADED else "",
                environment=MonitoringCheck.Environment.SIMULATION,
                check_type=MonitoringCheck.CheckType.SIMULATED,
                checked_at=now,
            )

        # NORMAL healthy state
        latency = round(max(1.0, sim.base_latency_ms + random.uniform(-2.5, 4.5)), 2)
        return CheckOutcome(
            result=MonitoringCheck.Result.SUCCESS,
            latency_ms=latency,
            packet_loss_pct=0.0,
            error_message="",
            environment=MonitoringCheck.Environment.SIMULATION,
            check_type=MonitoringCheck.CheckType.SIMULATED,
            checked_at=now,
        )
