from datetime import timedelta
from django.db.models import Avg, Count, Q
from django.utils import timezone
from rest_framework import generics, status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from apps.accounts.permissions import IsAdminOrReadOnlyForOps, IsEngineerOrAbove, IsManagerOrAdmin, IsSystemAdmin
from apps.audit.services import log_audit
from .models import DeviceCategory, DeviceStatusHistory, NetworkDevice
from .serializers import (
    DeviceCategorySerializer,
    DeviceStatusHistorySerializer,
    LightweightDeviceOptionSerializer,
    NetworkDeviceSerializer,
)


class DeviceCategoryViewSet(viewsets.ModelViewSet):
    serializer_class = DeviceCategorySerializer
    queryset = DeviceCategory.objects.select_related("default_required_skill").all()
    pagination_class = None

    def get_permissions(self):
        if self.action in ("list", "retrieve"):
            return [IsAuthenticated()]
        return [IsSystemAdmin()]


class DeviceOptionListView(generics.ListAPIView):
    """Lightweight active device list so Employees can link an affected device on ticket submission."""
    permission_classes = [IsAuthenticated]
    serializer_class = LightweightDeviceOptionSerializer
    pagination_class = None

    def get_queryset(self):
        return NetworkDevice.objects.select_related("category").filter(is_active=True).order_by("name")


class NetworkDeviceViewSet(viewsets.ModelViewSet):
    serializer_class = NetworkDeviceSerializer
    filterset_fields = ["category", "department", "criticality", "status", "is_active"]
    search_fields = ["name", "hostname", "ip_address", "location"]
    ordering_fields = ["name", "criticality", "status", "last_checked_at"]

    def get_queryset(self):
        return NetworkDevice.objects.select_related(
            "category", "department", "owner", "parent_device", "monitoring_config"
        ).all()

    def get_permissions(self):
        if self.action in ("toggle_maintenance",):
            return [IsManagerOrAdmin()]
        return [IsAdminOrReadOnlyForOps()]

    def perform_create(self, serializer):
        device = serializer.save()
        log_audit(
            actor=self.request.user,
            action="DEVICE_REGISTERED",
            resource_type="NetworkDevice",
            resource_id=device.id,
            summary=f"Registered network device {device.name} ({device.ip_address})",
            metadata={"hostname": device.hostname, "ip_address": device.ip_address, "criticality": device.criticality},
            request=self.request,
        )

    def perform_update(self, serializer):
        device = serializer.save()
        log_audit(
            actor=self.request.user,
            action="DEVICE_UPDATED",
            resource_type="NetworkDevice",
            resource_id=device.id,
            summary=f"Updated network device {device.name}",
            metadata={"ip_address": device.ip_address, "status": device.status},
            request=self.request,
        )

    @action(detail=True, methods=["post"], permission_classes=[IsSystemAdmin])
    def deactivate(self, request, pk=None):
        device = self.get_object()
        device.is_active = not device.is_active
        device.save(update_fields=["is_active", "updated_at"])
        log_audit(
            actor=request.user,
            action="DEVICE_ACTIVATION_TOGGLED",
            resource_type="NetworkDevice",
            resource_id=device.id,
            summary=f"{'Activated' if device.is_active else 'Deactivated'} device {device.name}",
            metadata={"is_active": device.is_active},
            request=request,
        )
        return Response(NetworkDeviceSerializer(device).data)

    @action(detail=True, methods=["post"], permission_classes=[IsManagerOrAdmin])
    def toggle_maintenance(self, request, pk=None):
        device = self.get_object()
        old_status = device.status
        if device.status == NetworkDevice.Status.MAINTENANCE:
            device.status = NetworkDevice.Status.UNKNOWN
            reason = "Exited scheduled maintenance"
        else:
            device.status = NetworkDevice.Status.MAINTENANCE
            reason = request.data.get("reason") or "Placed into scheduled maintenance"
        device.save(update_fields=["status", "updated_at"])
        DeviceStatusHistory.objects.create(
            device=device,
            previous_status=old_status,
            new_status=device.status,
            reason=reason,
            changed_by=request.user,
        )
        log_audit(
            actor=request.user,
            action="DEVICE_MAINTENANCE_TOGGLED",
            resource_type="NetworkDevice",
            resource_id=device.id,
            summary=f"Device {device.name} status {old_status} -> {device.status}",
            metadata={"reason": reason},
            request=request,
        )
        return Response(NetworkDeviceSerializer(device).data)

    @action(detail=True, methods=["get"], permission_classes=[IsEngineerOrAbove])
    def history(self, request, pk=None):
        device = self.get_object()
        qs = device.status_history.select_related("changed_by").all()[:100]
        return Response({"results": DeviceStatusHistorySerializer(qs, many=True).data})

    @action(detail=True, methods=["get"], permission_classes=[IsEngineerOrAbove])
    def checks(self, request, pk=None):
        from apps.monitoring.models import MonitoringCheck
        from apps.monitoring.serializers import MonitoringCheckSerializer

        device = self.get_object()
        limit = min(int(request.query_params.get("limit", 50)), 200)
        qs = MonitoringCheck.objects.filter(device=device).order_by("-checked_at")[:limit]
        return Response({"results": MonitoringCheckSerializer(qs, many=True).data})

    @action(detail=True, methods=["get"], permission_classes=[IsEngineerOrAbove])
    def uptime(self, request, pk=None):
        from apps.monitoring.models import MonitoringCheck

        device = self.get_object()
        range_key = request.query_params.get("range", "24h")
        hours_map = {"1h": 1, "6h": 6, "24h": 24, "7d": 168, "30d": 720}
        hours = hours_map.get(range_key, 24)
        since = timezone.now() - timedelta(hours=hours)

        qs = MonitoringCheck.objects.filter(device=device, checked_at__gte=since)
        stats = qs.aggregate(
            total=Count("id"),
            success=Count("id", filter=Q(result="SUCCESS")),
            degraded=Count("id", filter=Q(result="DEGRADED")),
            failure=Count("id", filter=Q(result="FAILURE")),
            avg_latency_ms=Avg("latency_ms"),
            avg_packet_loss_pct=Avg("packet_loss_pct"),
        )
        total = stats["total"] or 0
        healthy = (stats["success"] or 0) + (stats["degraded"] or 0)
        uptime_pct = round((healthy / total) * 100.0, 2) if total > 0 else 100.0

        recent_series = list(
            qs.order_by("checked_at").values("checked_at", "result", "latency_ms", "packet_loss_pct", "environment")[:200]
        )
        latencies = sorted(p["latency_ms"] for p in recent_series if p["latency_ms"] is not None)
        p95_latency_ms = None
        if latencies:
            idx = min(len(latencies) - 1, int(0.95 * (len(latencies) - 1)))
            p95_latency_ms = round(latencies[idx], 2)

        ordered_lats = [p["latency_ms"] for p in recent_series if p["latency_ms"] is not None]
        jitter_ms = None
        if len(ordered_lats) >= 2:
            diffs = [abs(ordered_lats[i] - ordered_lats[i - 1]) for i in range(1, len(ordered_lats))]
            jitter_ms = round(sum(diffs) / len(diffs), 2)

        return Response(
            {
                "range": range_key,
                "total_checks": total,
                "success_count": stats["success"] or 0,
                "degraded_count": stats["degraded"] or 0,
                "failure_count": stats["failure"] or 0,
                "uptime_pct": uptime_pct,
                "avg_latency_ms": round(stats["avg_latency_ms"], 2) if stats["avg_latency_ms"] is not None else None,
                "p95_latency_ms": p95_latency_ms,
                "jitter_ms": jitter_ms,
                "avg_packet_loss_pct": round(stats["avg_packet_loss_pct"], 2) if stats["avg_packet_loss_pct"] is not None else 0.0,
                "series": recent_series,
            }
        )

    @action(detail=False, methods=["get"], permission_classes=[IsEngineerOrAbove])
    def topology(self, request):
        devices = list(
            NetworkDevice.objects.select_related("category", "parent_device")
            .filter(is_active=True)
            .order_by("id")
        )
        status_map = {d.id: d.status for d in devices}
        parent_map = {d.id: d.parent_device_id for d in devices}

        def find_offline_ancestor(dev_id: int) -> int | None:
            visited = {dev_id}
            cur = parent_map.get(dev_id)
            while cur and cur not in visited:
                visited.add(cur)
                if status_map.get(cur) == NetworkDevice.Status.OFFLINE:
                    return cur
                cur = parent_map.get(cur)
            return None

        nodes = []
        edges = []
        for d in devices:
            offline_anc = find_offline_ancestor(d.id)
            nodes.append(
                {
                    "id": d.id,
                    "name": d.name,
                    "hostname": d.hostname,
                    "ip_address": d.ip_address,
                    "category": d.category.name,
                    "criticality": d.criticality,
                    "status": d.status,
                    "parent_device": d.parent_device_id,
                    "upstream_offline_id": offline_anc,
                    "location": d.location,
                }
            )
            if d.parent_device_id and d.parent_device_id in status_map:
                edges.append({"source": d.parent_device_id, "target": d.id})
        return Response({"nodes": nodes, "edges": edges})

    @action(detail=True, methods=["get"], permission_classes=[IsEngineerOrAbove])
    def incidents(self, request, pk=None):
        from apps.incidents.models import Incident
        from apps.incidents.serializers import IncidentSerializer

        device = self.get_object()
        qs = Incident.objects.filter(device=device).select_related("device", "ticket").order_by("-detected_at")[:50]
        return Response({"results": IncidentSerializer(qs, many=True).data})

    @action(detail=True, methods=["get"], permission_classes=[IsEngineerOrAbove])
    def tickets(self, request, pk=None):
        from apps.ticketing.models import Ticket
        from apps.ticketing.serializers import TicketListSerializer

        device = self.get_object()
        qs = (
            Ticket.objects.filter(affected_device=device)
            .select_related("category", "department", "requester", "assigned_engineer")
            .order_by("-created_at")[:50]
        )
        return Response({"results": TicketListSerializer(qs, many=True).data})
