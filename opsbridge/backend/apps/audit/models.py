import hashlib
import json
import re
from django.conf import settings
from django.db import models, transaction
from django.utils import timezone

SENSITIVE_KEY_PATTERN = re.compile(
    r"(password|passwd|secret|token|api_key|apikey|auth|credential|private_key)",
    re.IGNORECASE,
)


def redact_sensitive_data(data):
    """Recursively redact sensitive keys before writing metadata into AuditLog."""
    if isinstance(data, dict):
        cleaned = {}
        for k, v in data.items():
            if SENSITIVE_KEY_PATTERN.search(str(k)):
                cleaned[k] = "***REDACTED***"
            else:
                cleaned[k] = redact_sensitive_data(v)
        return cleaned
    if isinstance(data, list):
        return [redact_sensitive_data(item) for item in data]
    return data


class AuditLogQuerySet(models.QuerySet):
    def update(self, **kwargs):
        raise PermissionError("AuditLog records are immutable and cannot be updated.")

    def delete(self):
        raise PermissionError("AuditLog records are immutable and cannot be deleted.")


class AuditLogManager(models.Manager):
    def get_queryset(self):
        return AuditLogQuerySet(self.model, using=self._db)

    def bulk_update(self, objs, fields, batch_size=None):
        raise PermissionError("AuditLog records are immutable and cannot be bulk-updated.")


class AuditLog(models.Model):
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="audit_logs",
    )
    action = models.CharField(max_length=100, db_index=True)
    resource_type = models.CharField(max_length=80, db_index=True)
    resource_id = models.CharField(max_length=80, blank=True, default="")
    summary = models.CharField(max_length=300)
    metadata = models.JSONField(default=dict, blank=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    user_agent = models.CharField(max_length=255, blank=True, default="")
    created_at = models.DateTimeField(default=timezone.now, db_index=True)
    prev_hash = models.CharField(max_length=64, blank=True, default="0" * 64)
    entry_hash = models.CharField(max_length=64, blank=True, default="", db_index=True)

    objects = AuditLogManager()

    class Meta:
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["resource_type", "resource_id"]),
            models.Index(fields=["-created_at"]),
        ]

    @staticmethod
    def compute_entry_hash(
        *,
        prev_hash: str,
        actor_id: int | None,
        action: str,
        resource_type: str,
        resource_id: str,
        summary: str,
        metadata: dict,
        created_at_iso: str,
    ) -> str:
        payload = "|".join(
            [
                prev_hash,
                str(actor_id or ""),
                action,
                resource_type,
                resource_id,
                summary,
                json.dumps(metadata or {}, sort_keys=True, separators=(",", ":")),
                created_at_iso,
            ]
        )
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()

    def save(self, *args, **kwargs):
        if self.pk is not None:
            raise PermissionError("AuditLog records are append-only and cannot be modified.")
        self.metadata = redact_sensitive_data(self.metadata or {})
        if not self.created_at:
            self.created_at = timezone.now()
        with transaction.atomic():
            last_entry = AuditLog.objects.order_by("-id").only("entry_hash").first()
            self.prev_hash = last_entry.entry_hash if (last_entry and last_entry.entry_hash) else ("0" * 64)
            self.entry_hash = self.compute_entry_hash(
                prev_hash=self.prev_hash,
                actor_id=self.actor_id,
                action=self.action,
                resource_type=self.resource_type,
                resource_id=self.resource_id,
                summary=self.summary,
                metadata=self.metadata,
                created_at_iso=self.created_at.isoformat(),
            )
            super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise PermissionError("AuditLog records are immutable and cannot be deleted.")

    def __str__(self) -> str:
        return f"[{self.created_at}] {self.action} on {self.resource_type}:{self.resource_id}"


class SystemSetting(models.Model):
    key = models.CharField(max_length=100, unique=True)
    value = models.JSONField(default=dict)
    description = models.TextField(blank=True, default="")
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_settings",
    )
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["key"]

    def __str__(self) -> str:
        return f"{self.key}={self.value}"
