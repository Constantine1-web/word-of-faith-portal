from rest_framework import generics, status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from apps.accounts.permissions import IsManagerOrAdmin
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
