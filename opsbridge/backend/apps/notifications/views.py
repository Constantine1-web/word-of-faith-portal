import hashlib
import hmac
import json
import time
from django.conf import settings as django_settings
from rest_framework import generics, status
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from apps.accounts.models import User, UserRole
from apps.accounts.permissions import IsManagerOrAdmin
from apps.ticketing.models import Ticket
from apps.ticketing.services import TicketLifecycleService
from .models import Notification, NotificationDeliveryLog
from .serializers import NotificationDeliveryLogSerializer, NotificationSerializer


class NotificationListView(generics.ListAPIView):
    permission_classes = [IsAuthenticated]
    serializer_class = NotificationSerializer
    filterset_fields = ["is_read", "severity", "event_type"]

    def get_queryset(self):
        return Notification.objects.select_related("related_ticket", "related_device").filter(
            recipient=self.request.user
        )

    def list(self, request, *args, **kwargs):
        resp = super().list(request, *args, **kwargs)
        resp.data["unread_count"] = Notification.objects.filter(recipient=request.user, is_read=False).count()
        return resp


class NotificationMarkReadView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, pk: int):
        notif = Notification.objects.filter(pk=pk, recipient=request.user).first()
        if not notif:
            return Response({"detail": "Notification not found."}, status=status.HTTP_404_NOT_FOUND)
        notif.is_read = True
        notif.save(update_fields=["is_read"])
        return Response(NotificationSerializer(notif).data)


class NotificationMarkAllReadView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        updated = Notification.objects.filter(recipient=request.user, is_read=False).update(is_read=True)
        return Response({"marked_read": updated})


class NotificationDeliveryLogListView(generics.ListAPIView):
    permission_classes = [IsManagerOrAdmin]
    serializer_class = NotificationDeliveryLogSerializer
    filterset_fields = ["channel", "status", "event_type"]
    search_fields = ["payload_summary", "destination_masked", "provider_name"]

    def get_queryset(self):
        return NotificationDeliveryLog.objects.select_related("notification__recipient").all()


class SlackInteractiveActionView(APIView):
    """Signed Slack interactive button handler (acknowledge / resolve ticket)."""
    authentication_classes = []
    permission_classes = [AllowAny]

    @staticmethod
    def _verify_signature(request) -> bool:
        secret = getattr(django_settings, "SLACK_SIGNING_SECRET", "")
        if not secret:
            return False
        ts = request.META.get("HTTP_X_SLACK_REQUEST_TIMESTAMP", "")
        sig = request.META.get("HTTP_X_SLACK_SIGNATURE", "")
        if not ts or not sig:
            return False
        try:
            if abs(time.time() - int(ts)) > 300:
                return False
        except ValueError:
            return False
        basestring = f"v0:{ts}:".encode("utf-8") + request.body
        expected = "v0=" + hmac.new(secret.encode("utf-8"), basestring, hashlib.sha256).hexdigest()
        return hmac.compare_digest(expected, sig)

    def post(self, request):
        if not self._verify_signature(request):
            return Response({"detail": "Invalid or missing Slack request signature."}, status=status.HTTP_403_FORBIDDEN)

        raw_payload = request.data.get("payload")
        payload = json.loads(raw_payload) if isinstance(raw_payload, str) else request.data
        actions = payload.get("actions") or []
        if not actions:
            return Response({"text": "No action provided."})

        act = actions[0]
        action_id = act.get("action_id", "")
        ticket_ref = act.get("value", "")
        ticket = Ticket.objects.filter(reference=ticket_ref).first()
        if not ticket:
            return Response({"text": f"Ticket {ticket_ref} not found."})

        actor = ticket.assigned_engineer or User.objects.filter(role__code=UserRole.Code.IT_MANAGER, is_active=True).first()
        if not actor:
            return Response({"text": "No active staff actor available."})

        if action_id == "acknowledge_ticket":
            TicketLifecycleService.transition_status(
                ticket=ticket, new_status=Ticket.Status.ACKNOWLEDGED, actor=actor, notes="Acknowledged via Slack interactive action", request=request
            )
            return Response({"text": f"Ticket {ticket.reference} acknowledged by {actor.full_name}."})
        if action_id == "resolve_ticket":
            TicketLifecycleService.transition_status(
                ticket=ticket, new_status=Ticket.Status.RESOLVED, actor=actor, notes="Resolved via Slack interactive action", request=request
            )
            return Response({"text": f"Ticket {ticket.reference} marked as Resolved."})

        return Response({"text": f"Unsupported action '{action_id}'."})
