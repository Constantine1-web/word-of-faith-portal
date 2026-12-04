import hmac
from datetime import timedelta
from django.conf import settings as django_settings
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import generics, status, viewsets
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView
from apps.accounts.permissions import IsEngineerOrAbove, IsManagerOrAdmin, IsSystemAdmin
from apps.audit.services import get_setting, log_audit
from apps.incidents.models import Incident
from apps.incidents.serializers import IncidentSerializer
from apps.inventory.models import NetworkDevice
from apps.ticketing.services import SLAEngine
from .models import MonitoringAllowlist, MonitoringCheck, SimulationDeviceState
from .serializers import (
    MonitoringAllowlistSerializer,
    MonitoringCheckSerializer,
    SimulationDeviceStateSerializer,
)
from .services import MonitoringService


class MonitoringCheckListView(generics.ListAPIView):
    permission_classes = [IsEngineerOrAbove]
    serializer_class = MonitoringCheckSerializer
    filterset_fields = ["device", "check_type", "environment", "result"]
    search_fields = ["device__name", "device__ip_address", "error_message"]

    def get_queryset(self):
        qs = MonitoringCheck.objects.select_related("device").all()
        range_key = self.request.query_params.get("range")
        if range_key:
            hours_map = {"1h": 1, "6h": 6, "24h": 24, "7d": 168, "30d": 720}
            hours = hours_map.get(range_key)
            if hours:
                qs = qs.filter(checked_at__gte=timezone.now() - timedelta(hours=hours))
        return qs


class MonitoringAllowlistViewSet(viewsets.ModelViewSet):
    permission_classes = [IsSystemAdmin]
    serializer_class = MonitoringAllowlistSerializer
    queryset = MonitoringAllowlist.objects.select_related("created_by").all()

    def perform_create(self, serializer):
        obj = serializer.save(created_by=self.request.user)
        log_audit(
            actor=self.request.user,
            action="ALLOWLIST_ADDED",
            resource_type="MonitoringAllowlist",
            resource_id=obj.id,
            summary=f"Added {obj.cidr} to real-monitoring allowlist",
            request=self.request,
        )

    def perform_destroy(self, instance):
        cidr = instance.cidr
        oid = instance.id
        instance.delete()
        log_audit(
            actor=self.request.user,
            action="ALLOWLIST_REMOVED",
            resource_type="MonitoringAllowlist",
            resource_id=oid,
            summary=f"Removed {cidr} from real-monitoring allowlist",
            request=self.request,
        )


class SimulationStateView(APIView):
    permission_classes = [IsEngineerOrAbove]

    def get(self, request):
        for dev in NetworkDevice.objects.filter(is_active=True):
            SimulationDeviceState.objects.get_or_create(device=dev)

        states = SimulationDeviceState.objects.select_related(
            "device", "device__category", "device__monitoring_config"
        ).filter(device__is_active=True).order_by("device__ip_address")
        active_incidents = Incident.objects.select_related("device", "ticket", "ticket__assigned_engineer").filter(
            status__in=[Incident.Status.OPEN, Incident.Status.RECOVERED]
        )
        return Response(
            {
                "monitoring_mode": get_setting("monitoring_mode", "SIMULATION"),
                "devices": SimulationDeviceStateSerializer(states, many=True).data,
                "active_incidents": IncidentSerializer(active_incidents, many=True).data,
            }
        )


class SimulationDeviceControlView(APIView):
    permission_classes = [IsManagerOrAdmin]

    def post(self, request, device_id: int):
        device = get_object_or_404(NetworkDevice, pk=device_id)
        sim, _ = SimulationDeviceState.objects.get_or_create(device=device)
        action = request.data.get("action")

        if action == "set_offline":
            sim.forced_status = SimulationDeviceState.ForcedStatus.OFFLINE
            sim.simulated_packet_loss_pct = 100.0
            sim.scenario_name = request.data.get("scenario_name", "Simulated Outage")
        elif action == "restore":
            sim.forced_status = SimulationDeviceState.ForcedStatus.NORMAL
            sim.simulated_latency_ms = None
            sim.simulated_packet_loss_pct = 0.0
            sim.intermittent_failure_rate = 0.0
            sim.scenario_name = ""
        elif action == "set_degraded":
            sim.forced_status = SimulationDeviceState.ForcedStatus.DEGRADED
            sim.simulated_latency_ms = float(request.data.get("latency_ms", 280.0))
            sim.simulated_packet_loss_pct = float(request.data.get("packet_loss_pct", 18.0))
            sim.scenario_name = request.data.get("scenario_name", "High Latency / Packet Loss")
        elif action == "set_packet_loss":
            sim.forced_status = SimulationDeviceState.ForcedStatus.DEGRADED
            sim.simulated_latency_ms = float(request.data.get("latency_ms", 95.0))
            sim.simulated_packet_loss_pct = float(request.data.get("packet_loss_pct", 35.0))
            sim.scenario_name = request.data.get("scenario_name", "Packet Loss Injection")
        elif action == "set_intermittent":
            sim.forced_status = SimulationDeviceState.ForcedStatus.INTERMITTENT
            sim.intermittent_failure_rate = float(request.data.get("failure_rate", 0.55))
            sim.scenario_name = request.data.get("scenario_name", "Intermittent Flapping")
        else:
            return Response({"detail": f"Unsupported simulation action '{action}'."}, status=status.HTTP_400_BAD_REQUEST)

        sim.save()
        log_audit(
            actor=request.user,
            action="SIMULATION_DEVICE_CONTROLLED",
            resource_type="NetworkDevice",
            resource_id=device.id,
            summary=f"Simulation action '{action}' applied to {device.name}",
            metadata={"forced_status": sim.forced_status, "scenario": sim.scenario_name},
            request=request,
        )

        check_result = None
        if request.data.get("run_check_now"):
            check_result = MonitoringService.check_device(device.id, actor=request.user)

        return Response(
            {
                "simulation_state": SimulationDeviceStateSerializer(sim).data,
                "check_result": check_result,
            }
        )


class SimulationMainRouterOutageView(APIView):
    permission_classes = [IsManagerOrAdmin]

    def post(self, request):
        router = NetworkDevice.objects.filter(ip_address="192.168.10.1").first() or NetworkDevice.objects.filter(
            category__slug="router"
        ).first()
        if not router:
            return Response({"detail": "No router device found in inventory."}, status=status.HTTP_404_NOT_FOUND)

        sim, _ = SimulationDeviceState.objects.get_or_create(device=router)
        sim.forced_status = SimulationDeviceState.ForcedStatus.OFFLINE
        sim.simulated_packet_loss_pct = 100.0
        sim.scenario_name = "Main Router Outage Demo"
        sim.save()

        log_audit(
            actor=request.user,
            action="SIMULATION_SCENARIO_TRIGGERED",
            resource_type="NetworkDevice",
            resource_id=router.id,
            summary=f"Triggered Main Router Outage scenario on {router.name} ({router.ip_address})",
            request=request,
        )

        run_threshold = bool(request.data.get("auto_run_threshold", False))
        cycle_results = []
        if run_threshold:
            threshold = router.monitoring_config.failure_threshold
            for _ in range(threshold):
                cycle_results.append(MonitoringService.check_device(router.id, actor=request.user))

        return Response(
            {
                "device": SimulationDeviceStateSerializer(sim).data,
                "cycle_results": cycle_results,
            }
        )


class SimulationRunCycleView(APIView):
    permission_classes = [IsManagerOrAdmin]

    def post(self, request):
        device_id = request.data.get("device_id")
        if device_id:
            results = MonitoringService.run_cycle(force_all=True, device_ids=[int(device_id)], actor=request.user)
        else:
            results = MonitoringService.run_cycle(force_all=True, actor=request.user)
        return Response({"executed": len(results), "results": results})


class SimulationResetView(APIView):
    permission_classes = [IsManagerOrAdmin]

    def post(self, request):
        res = MonitoringService.reset_simulation_lab(actor=request.user, request=request)
        return Response(res)


class CronMonitoringTickView(APIView):
    """Scheduled monitoring & SLA evaluation webhook secured via CRON_SECRET."""

    authentication_classes = []
    permission_classes = [AllowAny]

    def _run_tick(self, request):
        expected = getattr(django_settings, "CRON_SECRET", "")
        auth_header = request.headers.get("Authorization", "")
        if not expected or not auth_header.startswith("Bearer "):
            return Response({"detail": "Unauthorized"}, status=status.HTTP_401_UNAUTHORIZED)
        provided = auth_header[7:]
        if not hmac.compare_digest(provided, expected):
            return Response({"detail": "Unauthorized"}, status=status.HTTP_401_UNAUTHORIZED)

        checks = MonitoringService.run_cycle(force_all=False)
        sla_summary = SLAEngine.evaluate_all_sla_deadlines()
        return Response({"status": "ok", "checks_executed": len(checks), "sla": sla_summary})

    def post(self, request):
        return self._run_tick(request)

    def get(self, request):
        return self._run_tick(request)
