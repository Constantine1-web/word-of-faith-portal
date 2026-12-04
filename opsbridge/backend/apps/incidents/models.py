from django.db import models
from django.db.models import Q
from apps.inventory.models import NetworkDevice
from apps.monitoring.models import MonitoringCheck
from apps.ticketing.models import Ticket


class Incident(models.Model):
    class ConditionType(models.TextChoices):
        OFFLINE = "OFFLINE", "Device Offline"
        DEGRADED = "DEGRADED", "Device Degraded"
        TCP_DOWN = "TCP_DOWN", "TCP Service Unavailable"

    class Status(models.TextChoices):
        OPEN = "OPEN", "Open"
        RECOVERED = "RECOVERED", "Recovered (Pending Confirmation)"
        RESOLVED = "RESOLVED", "Resolved"
        CLOSED = "CLOSED", "Closed"

    device = models.ForeignKey(NetworkDevice, on_delete=models.CASCADE, related_name="incidents")
    ticket = models.OneToOneField(
        Ticket,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="incident",
    )
    condition_type = models.CharField(max_length=20, choices=ConditionType.choices, default=ConditionType.OFFLINE)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.OPEN, db_index=True)
    failure_count = models.PositiveIntegerField(default=1)
    reopen_count = models.PositiveIntegerField(default=0)
    suppressed_downstream_count = models.PositiveIntegerField(default=0)
    is_flapping = models.BooleanField(default=False)
    last_notified_at = models.DateTimeField(null=True, blank=True)
    detected_at = models.DateTimeField(db_index=True)
    recovered_at = models.DateTimeField(null=True, blank=True)
    resolved_at = models.DateTimeField(null=True, blank=True)
    auto_generated = models.BooleanField(default=True)
    summary = models.TextField(blank=True, default="")

    class Meta:
        ordering = ["-detected_at", "-id"]
        indexes = [
            models.Index(fields=["device", "-detected_at"], name="incident_dev_detected_idx"),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=["device"],
                condition=Q(status__in=["OPEN", "RECOVERED"]),
                name="uniq_active_incident_per_device",
            )
        ]

    def __str__(self) -> str:
        return f"Incident #{self.id} [{self.status}] {self.device.name} ({self.condition_type})"


class IncidentEvidence(models.Model):
    incident = models.ForeignKey(Incident, on_delete=models.CASCADE, related_name="evidence")
    monitoring_check = models.ForeignKey(
        MonitoringCheck, on_delete=models.CASCADE, related_name="incident_evidence"
    )
    note = models.CharField(max_length=255, blank=True, default="")
    recorded_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-recorded_at", "-id"]
