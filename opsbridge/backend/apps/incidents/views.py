from django.utils import timezone
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from apps.accounts.permissions import IsEngineerOrAbove
from apps.audit.services import log_audit
from apps.ticketing.models import Ticket
from apps.ticketing.services import TicketLifecycleService
from .models import Incident
from .serializers import IncidentDetailSerializer, IncidentSerializer


class IncidentViewSet(viewsets.ReadOnlyModelViewSet):
    permission_classes = [IsEngineerOrAbove]
    filterset_fields = ["status", "condition_type", "device", "is_flapping", "auto_generated"]
    search_fields = ["device__name", "device__ip_address", "ticket__reference", "summary"]

    def get_queryset(self):
        qs = Incident.objects.select_related(
            "device", "ticket", "ticket__assigned_engineer"
        ).all()
        if self.action == "retrieve":
            qs = qs.prefetch_related("evidence__monitoring_check__device")
        return qs

    def get_serializer_class(self):
        if self.action == "retrieve":
            return IncidentDetailSerializer
        return IncidentSerializer

    @action(detail=True, methods=["post"])
    def resolve(self, request, pk=None):
        incident = self.get_object()
        notes = request.data.get("notes", "Incident verified and resolved.")
        if incident.status in (Incident.Status.RESOLVED, Incident.Status.CLOSED):
            return Response({"detail": "Incident is already resolved/closed."}, status=status.HTTP_400_BAD_REQUEST)

        if incident.ticket and incident.ticket.status not in (Ticket.Status.RESOLVED, Ticket.Status.CLOSED):
            TicketLifecycleService.transition_status(
                ticket=incident.ticket,
                new_status=Ticket.Status.RESOLVED,
                actor=request.user,
                notes=notes,
                request=request,
            )
            incident.refresh_from_db()
        else:
            incident.status = Incident.Status.RESOLVED
            incident.resolved_at = timezone.now()
            incident.save(update_fields=["status", "resolved_at"])
            log_audit(
                actor=request.user,
                action="INCIDENT_RESOLVED",
                resource_type="Incident",
                resource_id=incident.id,
                summary=f"Resolved Incident #{incident.id} for {incident.device.name}",
                metadata={"notes": notes},
                request=request,
            )
        return Response(IncidentDetailSerializer(incident).data)
