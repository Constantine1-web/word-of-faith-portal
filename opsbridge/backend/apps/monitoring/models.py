import ipaddress
from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.utils import timezone
from apps.inventory.models import NetworkDevice


class SimulationDeviceState(models.Model):
    class ForcedStatus(models.TextChoices):
        NORMAL = "NORMAL", "Normal (Healthy)"
        OFFLINE = "OFFLINE", "Offline (Unreachable)"
        DEGRADED = "DEGRADED", "Degraded (High Latency / Loss)"
        INTERMITTENT = "INTERMITTENT", "Intermittent Connectivity"

    device = models.OneToOneField(
        NetworkDevice,
        on_delete=models.CASCADE,
        related_name="simulation_state",
    )
    forced_status = models.CharField(
        max_length=20,
        choices=ForcedStatus.choices,
        default=ForcedStatus.NORMAL,
    )
    base_latency_ms = models.FloatField(default=12.0, validators=[MinValueValidator(0.5)])
    simulated_latency_ms = models.FloatField(null=True, blank=True, validators=[MinValueValidator(0.5)])
    simulated_packet_loss_pct = models.FloatField(
        default=0.0, validators=[MinValueValidator(0.0), MaxValueValidator(100.0)]
    )
    intermittent_failure_rate = models.FloatField(
        default=0.0, validators=[MinValueValidator(0.0), MaxValueValidator(1.0)]
    )
    scenario_name = models.CharField(max_length=120, blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self) -> str:
        return f"SimState({self.device.name}: {self.forced_status})"


class MonitoringAllowlist(models.Model):
    cidr = models.CharField(max_length=64, unique=True)
    description = models.CharField(max_length=200, blank=True, default="")
    allow_loopback_or_link_local = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["cidr"]

    def clean(self) -> None:
        super().clean()
        try:
            net = ipaddress.ip_network(self.cidr.strip(), strict=False)
            self.cidr = str(net)
        except ValueError as exc:
            raise ValidationError({"cidr": f"Invalid CIDR/IP specification: {exc}"})

    def save(self, *args, **kwargs):
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self) -> str:
        return self.cidr


class MonitoringCheck(models.Model):
    class CheckType(models.TextChoices):
        SIMULATED = "SIMULATED", "Simulated"
        ICMP = "ICMP", "ICMP Ping"
        TCP = "TCP", "TCP Port"
        HTTP = "HTTP", "HTTP Health"

    class Environment(models.TextChoices):
        SIMULATION = "SIMULATION", "Simulation"
        REAL = "REAL", "Real Network"

    class Result(models.TextChoices):
        SUCCESS = "SUCCESS", "Success"
        DEGRADED = "DEGRADED", "Degraded"
        FAILURE = "FAILURE", "Failure"

    device = models.ForeignKey(NetworkDevice, on_delete=models.CASCADE, related_name="monitoring_checks")
    check_type = models.CharField(max_length=20, choices=CheckType.choices, default=CheckType.SIMULATED)
    environment = models.CharField(max_length=20, choices=Environment.choices, default=Environment.SIMULATION)
    result = models.CharField(max_length=20, choices=Result.choices, db_index=True)
    latency_ms = models.FloatField(null=True, blank=True)
    packet_loss_pct = models.FloatField(default=0.0)
    error_message = models.TextField(blank=True, default="")
    checked_at = models.DateTimeField(default=timezone.now, db_index=True)

    class Meta:
        ordering = ["-checked_at", "-id"]
        indexes = [
            models.Index(fields=["device", "-checked_at"]),
        ]

    def __str__(self) -> str:
        return f"{self.device.name} [{self.environment}] {self.result} @ {self.checked_at}"


class MonitoringHourlyRollup(models.Model):
    device = models.ForeignKey(NetworkDevice, on_delete=models.CASCADE, related_name="hourly_rollups")
    bucket_hour = models.DateTimeField(db_index=True)
    total_checks = models.PositiveIntegerField(default=0)
    success_count = models.PositiveIntegerField(default=0)
    degraded_count = models.PositiveIntegerField(default=0)
    failure_count = models.PositiveIntegerField(default=0)
    avg_latency_ms = models.FloatField(null=True, blank=True)
    min_latency_ms = models.FloatField(null=True, blank=True)
    max_latency_ms = models.FloatField(null=True, blank=True)

    class Meta:
        ordering = ["-bucket_hour"]
        constraints = [
            models.UniqueConstraint(fields=["device", "bucket_hour"], name="uniq_device_rollup_hour")
        ]
