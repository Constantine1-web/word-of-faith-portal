import logging
from typing import Any
from django.core.cache import cache
from django.core.exceptions import ValidationError
from .models import AuditLog, SENSITIVE_KEY_PATTERN, SystemSetting

logger = logging.getLogger("opsbridge.audit")

SETTINGS_CACHE_PREFIX = "opsbridge:setting:"
SETTINGS_CACHE_TTL = 300

DEFAULT_SETTINGS: dict[str, tuple[Any, str]] = {
    "monitoring_mode": ("SIMULATION", "Active monitoring engine mode: SIMULATION or REAL."),
    "business_timezone": ("UTC", "IANA timezone used for business-hours SLA calculations."),
    "business_hours_start": ("08:00", "Daily business hours start (HH:MM)."),
    "business_hours_end": ("17:00", "Daily business hours end (HH:MM)."),
    "working_days": ([0, 1, 2, 3, 4], "Working weekdays (0=Mon .. 6=Sun)."),
    "auto_resolve_on_recovery": (False, "Whether recovered incidents auto-resolve after soak window."),
    "recovery_soak_minutes": (3, "Healthy soak minutes before optional auto-resolution."),
    "assignment_weights": (
        {"skill": 0.5, "availability": 0.25, "workload": 0.25},
        "Weighted scoring coefficients for automated engineer assignment.",
    ),
    "monitoring_retention_days": (30, "Days to retain raw monitoring checks not tied to incident evidence."),
}


def get_client_ip(request) -> str | None:
    if request is None:
        return None
    forwarded = request.META.get("HTTP_X_FORWARDED_FOR")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.META.get("REMOTE_ADDR")


def log_audit(
    actor,
    action: str,
    resource_type: str,
    resource_id: str | int,
    summary: str,
    metadata: dict | None = None,
    request=None,
) -> AuditLog:
    user_agent = ""
    if request is not None:
        user_agent = (request.META.get("HTTP_USER_AGENT") or "")[:255]
    return AuditLog.objects.create(
        actor=actor if (actor and getattr(actor, "is_authenticated", False)) else None,
        action=action,
        resource_type=resource_type,
        resource_id=str(resource_id or ""),
        summary=summary[:300],
        metadata=metadata or {},
        ip_address=get_client_ip(request),
        user_agent=user_agent,
    )


def get_setting(key: str, default: Any = None) -> Any:
    cache_key = f"{SETTINGS_CACHE_PREFIX}{key}"
    cached = cache.get(cache_key)
    if cached is not None:
        return cached.get("value")

    obj = SystemSetting.objects.filter(key=key).first()
    if obj is not None:
        cache.set(cache_key, {"value": obj.value}, timeout=SETTINGS_CACHE_TTL)
        return obj.value

    if key in DEFAULT_SETTINGS:
        return DEFAULT_SETTINGS[key][0]
    return default


def set_setting(key: str, value: Any, actor=None, description: str = "", request=None) -> SystemSetting:
    if SENSITIVE_KEY_PATTERN.search(key):
        raise ValidationError("Secrets and credentials must be configured via environment variables, not SystemSetting.")

    if key == "monitoring_mode" and value not in ("SIMULATION", "REAL"):
        raise ValidationError("monitoring_mode must be 'SIMULATION' or 'REAL'.")

    if key == "assignment_weights":
        if not isinstance(value, dict) or not {"skill", "availability", "workload"}.issubset(value.keys()):
            raise ValidationError("assignment_weights must include skill, availability, and workload keys.")

    default_desc = DEFAULT_SETTINGS.get(key, (None, ""))[1]
    existing = SystemSetting.objects.filter(key=key).first()
    old_val = existing.value if existing else DEFAULT_SETTINGS.get(key, (None, ""))[0]

    obj, _ = SystemSetting.objects.update_or_create(
        key=key,
        defaults={
            "value": value,
            "description": description or (existing.description if existing else default_desc),
            "updated_by": actor if (actor and getattr(actor, "is_authenticated", False)) else None,
        },
    )
    cache.delete(f"{SETTINGS_CACHE_PREFIX}{key}")

    log_audit(
        actor=actor,
        action="SYSTEM_SETTING_UPDATED",
        resource_type="SystemSetting",
        resource_id=key,
        summary=f"Updated setting '{key}'",
        metadata={"key": key, "old_value": old_val, "new_value": value},
        request=request,
    )
    return obj


def ensure_default_settings() -> None:
    for key, (val, desc) in DEFAULT_SETTINGS.items():
        SystemSetting.objects.get_or_create(
            key=key,
            defaults={"value": val, "description": desc},
        )


def verify_audit_chain() -> dict:
    """Verify cryptographic SHA-256 continuity across AuditLog entries."""
    prev = "0" * 64
    verified = 0
    for entry in AuditLog.objects.order_by("id").iterator(chunk_size=500):
        # Legacy pre-chain rows seeded before hash upgrade may have empty entry_hash
        if not entry.entry_hash:
            continue
        if entry.prev_hash != prev:
            return {"valid": False, "checked": verified, "broken_at_id": entry.id, "reason": "prev_hash mismatch"}
        expected = AuditLog.compute_entry_hash(
            prev_hash=entry.prev_hash,
            actor_id=entry.actor_id,
            action=entry.action,
            resource_type=entry.resource_type,
            resource_id=entry.resource_id,
            summary=entry.summary,
            metadata=entry.metadata,
            created_at_iso=entry.created_at.isoformat(),
        )
        if entry.entry_hash != expected:
            return {"valid": False, "checked": verified, "broken_at_id": entry.id, "reason": "entry_hash mismatch"}
        prev = entry.entry_hash
        verified += 1
    return {"valid": True, "checked": verified, "head_hash": prev}
