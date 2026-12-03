import pytest
from django.core.exceptions import ValidationError
from django.core.files.uploadedfile import SimpleUploadedFile
from apps.audit.models import AuditLog
from apps.audit.services import log_audit, set_setting
from apps.inventory.models import NetworkDevice
from apps.monitoring.adapters.base import validate_real_monitoring_target
from apps.monitoring.models import MonitoringAllowlist
from apps.reporting.services import sanitize_csv_cell
from apps.ticketing.services import TicketLifecycleService


@pytest.mark.django_db
def test_security_controls_audit_attachments_and_monitoring_safety(seeded_env):
    admin = seeded_env["admin"]
    emp = seeded_env["emp1"]
    router = seeded_env["router"]

    # 1. AuditLog immutability & secret redaction
    entry = log_audit(
        actor=admin,
        action="TEST_EVENT",
        resource_type="System",
        resource_id="1",
        summary="Secret test",
        metadata={"api_key": "super-secret-value", "normal": "ok"},
    )
    assert entry.metadata["api_key"] == "***REDACTED***"
    assert entry.metadata["normal"] == "ok"

    with pytest.raises(PermissionError):
        entry.summary = "Tampered"
        entry.save()

    with pytest.raises(PermissionError):
        entry.delete()

    with pytest.raises(PermissionError):
        AuditLog.objects.filter(id=entry.id).update(summary="Bulk tamper")

    with pytest.raises(PermissionError):
        AuditLog.objects.filter(id=entry.id).delete()

    # 2. SystemSetting rejects secret keys
    with pytest.raises(ValidationError):
        set_setting("slack_webhook_secret", "https://hooks.slack.com/x", actor=admin)

    # 3. Attachment validation blocks .svg and .html XSS vectors
    t = TicketLifecycleService.create_ticket(
        title="Attachment security test",
        description="Test upload",
        category=seeded_env["tc_hw"],
        requester=emp,
        auto_assign=False,
    )
    svg_file = SimpleUploadedFile("xss.svg", b"<svg onload=alert(1)></svg>", content_type="image/svg+xml")
    with pytest.raises(ValidationError):
        TicketLifecycleService.validate_and_save_attachment(t, svg_file, emp)

    safe_file = SimpleUploadedFile("diag.txt", b"ping ok", content_type="text/plain")
    att = TicketLifecycleService.validate_and_save_attachment(t, safe_file, emp)
    assert att.original_filename == "diag.txt"

    # 4. Real monitoring safety boundaries (Simulation default + Allowlist + Loopback rejection)
    with pytest.raises(PermissionError):
        validate_real_monitoring_target(router)  # mode is SIMULATION

    set_setting("monitoring_mode", "REAL", actor=admin)
    with pytest.raises(PermissionError):
        validate_real_monitoring_target(router)  # device real_monitoring_allowed is False

    router.monitoring_config.real_monitoring_allowed = True
    router.monitoring_config.save()
    with pytest.raises(PermissionError):
        validate_real_monitoring_target(router)  # IP not in allowlist yet

    MonitoringAllowlist.objects.create(cidr="192.168.10.0/24", description="Lab")
    validated_ip = validate_real_monitoring_target(router)
    assert str(validated_ip) == "192.168.10.1"

    # Loopback rejected even if in allowlist without allow_loopback_or_link_local=True
    MonitoringAllowlist.objects.create(cidr="127.0.0.0/8", description="Loopback")
    loopback_dev = NetworkDevice.objects.create(
        name="Loopback Test",
        hostname="lo.test.local",
        ip_address="127.0.0.1",
        category=router.category,
    )
    from apps.inventory.models import DeviceMonitoringConfiguration
    DeviceMonitoringConfiguration.objects.create(device=loopback_dev, real_monitoring_allowed=True)
    with pytest.raises(PermissionError):
        validate_real_monitoring_target(loopback_dev)

    # 5. CSV formula injection neutralization
    assert sanitize_csv_cell("=CMD|'/C calc'!A0").startswith("'")
    assert sanitize_csv_cell("+SUM(1,2)").startswith("'")
    assert sanitize_csv_cell("Normal text") == "Normal text"
