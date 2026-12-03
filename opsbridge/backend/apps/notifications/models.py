from django.conf import settings
from django.db import models
from apps.incidents.models import Incident
from apps.inventory.models import NetworkDevice
from apps.ticketing.models import Ticket


class Notification(models.Model):
    class Severity(models.TextChoices):
        INFO = "INFO", "Info"
        WARNING = "WARNING", "Warning"
        CRITICAL = "CRITICAL", "Critical"
        SUCCESS = "SUCCESS", "Success"

    recipient = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="notifications"
    )
    event_type = models.CharField(max_length=60, db_index=True)
    title = models.CharField(max_length=200)
    message = models.TextField()
    severity = models.CharField(max_length=20, choices=Severity.choices, default=Severity.INFO)
    is_read = models.BooleanField(default=False, db_index=True)
    related_ticket = models.ForeignKey(
        Ticket, on_delete=models.SET_NULL, null=True, blank=True, related_name="notifications"
    )
    related_device = models.ForeignKey(
        NetworkDevice, on_delete=models.SET_NULL, null=True, blank=True, related_name="notifications"
    )
    related_incident = models.ForeignKey(
        Incident, on_delete=models.SET_NULL, null=True, blank=True, related_name="notifications"
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["recipient", "is_read", "-created_at"]),
        ]

    def __str__(self) -> str:
        return f"[{self.severity}] {self.title} -> {self.recipient.email}"


class NotificationDeliveryLog(models.Model):
    class Channel(models.TextChoices):
        IN_APP = "IN_APP", "In-App"
        SLACK = "SLACK", "Slack Webhook"
        WHATSAPP = "WHATSAPP", "Twilio WhatsApp"
        EMAIL = "EMAIL", "SMTP Email"
        MOCK = "MOCK", "Mock Provider"

    class Status(models.TextChoices):
        PENDING = "PENDING", "Pending"
        SENT = "SENT", "Sent"
        SIMULATED = "SIMULATED", "Simulated (No Credentials)"
        FAILED = "FAILED", "Failed"

    notification = models.ForeignKey(
        Notification, on_delete=models.CASCADE, null=True, blank=True, related_name="delivery_logs"
    )
    event_type = models.CharField(max_length=60, db_index=True)
    channel = models.CharField(max_length=20, choices=Channel.choices)
    provider_name = models.CharField(max_length=60)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PENDING, db_index=True)
    destination_masked = models.CharField(max_length=150, blank=True, default="")
    payload_summary = models.CharField(max_length=300, blank=True, default="")
    error_message = models.TextField(blank=True, default="")
    delivered_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-created_at", "-id"]
