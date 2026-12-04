import ipaddress
from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from apps.accounts.models import Department, Skill, User


class DeviceCategory(models.Model):
    name = models.CharField(max_length=80, unique=True)
    slug = models.SlugField(max_length=80, unique=True)
    default_required_skill = models.ForeignKey(
        Skill,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="device_categories",
    )

    class Meta:
        ordering = ["name"]
        verbose_name_plural = "Device categories"

    def __str__(self) -> str:
        return self.name


class NetworkDevice(models.Model):
    class Criticality(models.TextChoices):
        CRITICAL = "CRITICAL", "Critical"
        HIGH = "HIGH", "High"
        MEDIUM = "MEDIUM", "Medium"
        LOW = "LOW", "Low"

    class Status(models.TextChoices):
        ONLINE = "ONLINE", "Online"
        DEGRADED = "DEGRADED", "Degraded"
        OFFLINE = "OFFLINE", "Offline"
        UNKNOWN = "UNKNOWN", "Unknown"
        MAINTENANCE = "MAINTENANCE", "Maintenance"

    name = models.CharField(max_length=120)
    hostname = models.CharField(max_length=255, unique=True)
    ip_address = models.GenericIPAddressField(unique=True, db_index=True)
    category = models.ForeignKey(DeviceCategory, on_delete=models.PROTECT, related_name="devices")
    department = models.ForeignKey(
        Department, on_delete=models.SET_NULL, null=True, blank=True, related_name="devices"
    )
    location = models.CharField(max_length=150, blank=True, default="")
    description = models.TextField(blank=True, default="")
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="owned_devices",
    )
    parent_device = models.ForeignKey(
        "self",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="downstream_devices",
    )
    criticality = models.CharField(
        max_length=20,
        choices=Criticality.choices,
        default=Criticality.MEDIUM,
        db_index=True,
    )
    expected_availability = models.DecimalField(max_digits=5, decimal_places=2, default=99.90)
    status = models.CharField(
        max_length=20,
        choices=Status.choices,
        default=Status.UNKNOWN,
        db_index=True,
    )
    last_checked_at = models.DateTimeField(null=True, blank=True)
    last_online_at = models.DateTimeField(null=True, blank=True)
    consecutive_failures = models.PositiveIntegerField(default=0)
    consecutive_successes = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name"]
        indexes = [
            models.Index(fields=["status", "is_active"]),
            models.Index(fields=["criticality", "status"]),
        ]

    def clean(self) -> None:
        super().clean()
        if self.hostname:
            self.hostname = self.hostname.strip().lower()
        if self.ip_address:
            try:
                self.ip_address = str(ipaddress.ip_address(str(self.ip_address).strip()))
            except ValueError as exc:
                raise ValidationError({"ip_address": f"Invalid IP address: {exc}"})

    def save(self, *args, **kwargs):
        if self.hostname:
            self.hostname = self.hostname.strip().lower()
        if self.ip_address:
            self.ip_address = str(ipaddress.ip_address(str(self.ip_address).strip()))
        super().save(*args, **kwargs)

    def __str__(self) -> str:
        return f"{self.name} ({self.ip_address})"


class DeviceMonitoringConfiguration(models.Model):
    class Method(models.TextChoices):
        SIMULATED = "SIMULATED", "Simulated"
        ICMP = "ICMP", "ICMP Ping"
        TCP = "TCP", "TCP Port Check"
        HTTP = "HTTP", "HTTP Health Check"

    device = models.OneToOneField(
        NetworkDevice,
        on_delete=models.CASCADE,
        related_name="monitoring_config",
    )
    method = models.CharField(max_length=20, choices=Method.choices, default=Method.SIMULATED)
    interval_seconds = models.PositiveIntegerField(
        default=60,
        validators=[MinValueValidator(10), MaxValueValidator(86400)],
    )
    tcp_port = models.PositiveIntegerField(
        null=True,
        blank=True,
        validators=[MinValueValidator(1), MaxValueValidator(65535)],
    )
    http_path = models.CharField(max_length=200, blank=True, default="/health")
    failure_threshold = models.PositiveIntegerField(
        default=3,
        validators=[MinValueValidator(1), MaxValueValidator(20)],
    )
    recovery_threshold = models.PositiveIntegerField(
        default=2,
        validators=[MinValueValidator(1), MaxValueValidator(20)],
    )
    latency_degraded_ms = models.PositiveIntegerField(default=150)
    packet_loss_degraded_pct = models.FloatField(
        default=10.0,
        validators=[MinValueValidator(0.0), MaxValueValidator(100.0)],
    )
    real_monitoring_allowed = models.BooleanField(default=False)

    def clean(self) -> None:
        super().clean()
        if self.method in (self.Method.TCP, self.Method.HTTP) and not self.tcp_port:
            raise ValidationError({"tcp_port": "A valid port (1-65535) is required for TCP/HTTP monitoring."})

    def __str__(self) -> str:
        return f"{self.device.name} config ({self.method})"


class DeviceStatusHistory(models.Model):
    device = models.ForeignKey(NetworkDevice, on_delete=models.CASCADE, related_name="status_history")
    previous_status = models.CharField(max_length=20, choices=NetworkDevice.Status.choices)
    new_status = models.CharField(max_length=20, choices=NetworkDevice.Status.choices)
    reason = models.CharField(max_length=255, blank=True, default="")
    changed_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="device_status_changes",
    )
    changed_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-changed_at", "-id"]

    def __str__(self) -> str:
        return f"{self.device.name}: {self.previous_status} -> {self.new_status}"
