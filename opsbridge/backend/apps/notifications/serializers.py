from rest_framework import serializers
from .models import Notification, NotificationDeliveryLog


class NotificationSerializer(serializers.ModelSerializer):
    ticket_reference = serializers.CharField(source="related_ticket.reference", read_only=True, default=None)
    device_name = serializers.CharField(source="related_device.name", read_only=True, default=None)

    class Meta:
        model = Notification
        fields = [
            "id",
            "event_type",
            "title",
            "message",
            "severity",
            "is_read",
            "related_ticket",
            "ticket_reference",
            "related_device",
            "device_name",
            "related_incident",
            "created_at",
        ]


class NotificationDeliveryLogSerializer(serializers.ModelSerializer):
    recipient_email = serializers.CharField(source="notification.recipient.email", read_only=True, default=None)

    class Meta:
        model = NotificationDeliveryLog
        fields = [
            "id",
            "event_type",
            "channel",
            "provider_name",
            "status",
            "destination_masked",
            "recipient_email",
            "payload_summary",
            "error_message",
            "delivered_at",
            "created_at",
        ]
