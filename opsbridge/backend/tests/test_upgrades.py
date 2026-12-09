import hashlib
import hmac
import json
import time
from datetime import timedelta
import pyotp
import pytest
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APIClient
from apps.accounts.models import EngineerProfile
from apps.audit.models import AuditLog
from apps.audit.services import log_audit, verify_audit_chain
from apps.incidents.models import Incident
from apps.inventory.models import DeviceMonitoringConfiguration, NetworkDevice
from apps.monitoring.models import MonitoringCheck, MonitoringHourlyRollup, SimulationDeviceState
from apps.monitoring.services import MonitoringService
from apps.ticketing.models import Ticket
from apps.ticketing.services import SLAEngine, TicketLifecycleService


@pytest.mark.django_db
def test_topology_upstream_suppression_and_p95_metrics(seeded_env):
    router = seeded_env["router"]
    core_sw = NetworkDevice.objects.create(
        name="Core Switch",
        hostname="sw-core-01.test.local",
        ip_address="192.168.10.2",
        category=router.category,
        parent_device=router,
        criticality=NetworkDevice.Criticality.CRITICAL,
        status=NetworkDevice.Status.ONLINE,
    )
    DeviceMonitoringConfiguration.objects.create(
        device=core_sw, method=DeviceMonitoringConfiguration.Method.SIMULATED, failure_threshold=2
    )
    SimulationDeviceState.objects.create(device=core_sw, forced_status=SimulationDeviceState.ForcedStatus.OFFLINE)

    # Take Main Router OFFLINE first
    sim_r = router.simulation_state
    sim_r.forced_status = SimulationDeviceState.ForcedStatus.OFFLINE
    sim_r.save()
    for _ in range(3):
        MonitoringService.check_device(router.id)
    router.refresh_from_db()
    assert router.status == NetworkDevice.Status.OFFLINE
    assert Incident.objects.filter(device=router, status=Incident.Status.OPEN).count() == 1

    # Downstream Core Switch fails threshold -> MUST be suppressed by upstream Main Router outage!
    MonitoringService.check_device(core_sw.id)
    res = MonitoringService.check_device(core_sw.id)
    assert res["incident"]["action"] == "suppressed_by_upstream"
    assert Incident.objects.filter(device=core_sw).count() == 0

    parent_inc = Incident.objects.get(device=router, status=Incident.Status.OPEN)
    assert parent_inc.suppressed_downstream_count == 1

    # Verify topology & p95/jitter uptime API
    client = APIClient()
    client.force_authenticate(user=seeded_env["manager"])
    topo = client.get("/api/v1/devices/topology/")
    assert topo.status_code == 200
    sw_node = next(n for n in topo.json()["nodes"] if n["id"] == core_sw.id)
    assert sw_node["upstream_offline_id"] == router.id

    uptime = client.get(f"/api/v1/devices/{router.id}/uptime/?range=24h")
    assert uptime.status_code == 200
    assert "p95_latency_ms" in uptime.json()
    assert "jitter_ms" in uptime.json()


@pytest.mark.django_db
def test_audit_hash_chain_and_totp_mfa(seeded_env):
    admin = seeded_env["admin"]
    log_audit(actor=admin, action="CHAIN_TEST_1", resource_type="System", resource_id="1", summary="First")
    log_audit(actor=admin, action="CHAIN_TEST_2", resource_type="System", resource_id="2", summary="Second")

    res = verify_audit_chain()
    assert res["valid"] is True
    assert res["checked"] >= 2

    # Enroll TOTP MFA for admin and verify login requires valid OTP
    client = APIClient()
    client.force_authenticate(user=admin)
    setup = client.post("/api/v1/auth/mfa/setup/")
    assert setup.status_code == 200
    secret = setup.json()["secret"]

    code = pyotp.TOTP(secret).now()
    confirm = client.post("/api/v1/auth/mfa/confirm/", {"otp_code": code}, format="json")
    assert confirm.status_code == 200 and confirm.json()["mfa_enabled"] is True

    # New login without OTP fails
    anon = APIClient()
    no_otp = anon.post(
        "/api/v1/auth/login/",
        {"email": admin.email, "password": "TestPassword@123!"},
        format="json",
    )
    assert no_otp.status_code == 400

    # Login with valid OTP succeeds
    with_otp = anon.post(
        "/api/v1/auth/login/",
        {"email": admin.email, "password": "TestPassword@123!", "otp_code": pyotp.TOTP(secret).now()},
        format="json",
    )
    assert with_otp.status_code == 200


@pytest.mark.django_db
def test_rollup_prune_kb_deflection_escalation_slack_and_metrics(seeded_env):
    router = seeded_env["router"]
    eng_hw = seeded_env["eng_hw"]
    prof_hw = seeded_env["prof_hw"]
    prof_hw.on_call_tier = EngineerProfile.OnCallTier.SECONDARY
    prof_hw.save()

    # 1. Hourly rollup before pruning old monitoring checks
    old_ts = timezone.now() - timedelta(days=45)
    MonitoringCheck.objects.create(
        device=router,
        check_type=MonitoringCheck.CheckType.SIMULATED,
        environment=MonitoringCheck.Environment.SIMULATION,
        result=MonitoringCheck.Result.SUCCESS,
        latency_ms=11.5,
        checked_at=old_ts,
    )
    deleted = MonitoringService.prune_old_checks()
    assert deleted >= 1
    assert MonitoringHourlyRollup.objects.filter(device=router).exists()

    # 2. P1 unacknowledged >10m tiered escalation + Similar resolved tickets KB deflection
    t = TicketLifecycleService.create_ticket(
        title="Router BGP session flap",
        description="Core BGP timeout",
        category=seeded_env["tc_net"],
        requester=seeded_env["emp1"],
        affected_device=router,
        business_impact=Ticket.BusinessImpact.ORGANIZATION,
        affected_users_count=100,
    )
    assert t.priority == Ticket.Priority.P1
    SLAEngine.evaluate_all_sla_deadlines(now=t.created_at + timedelta(minutes=12))
    t.refresh_from_db()
    assert t.escalation_level == 1

    # Resolve ticket then query KB similar tickets endpoint
    TicketLifecycleService.transition_status(
        ticket=t, new_status=Ticket.Status.RESOLVED, actor=seeded_env["eng_net"], notes="Reset BGP peer"
    )
    client = APIClient()
    client.force_authenticate(user=seeded_env["emp1"])
    sim_res = client.get("/api/v1/tickets/similar/?q=Router%20BGP")
    assert sim_res.status_code == 200
    assert len(sim_res.json()["results"]) >= 1

    # 3. Signed Slack interactive action transitions ticket
    t2 = TicketLifecycleService.create_ticket(
        title="Switch port issue",
        description="Link down",
        category=seeded_env["tc_net"],
        requester=seeded_env["emp1"],
    )
    slack_secret = "test-slack-signing-secret"
    payload_body = json.dumps({"actions": [{"action_id": "acknowledge_ticket", "value": t2.reference}]}).encode("utf-8")
    ts = str(int(time.time()))
    sig = "v0=" + hmac.new(slack_secret.encode("utf-8"), f"v0:{ts}:".encode("utf-8") + payload_body, hashlib.sha256).hexdigest()
    with override_settings(SLACK_SIGNING_SECRET=slack_secret):
        anon = APIClient()
        ack = anon.post(
            "/api/v1/integrations/slack/actions/",
            data=payload_body,
            content_type="application/json",
            HTTP_X_SLACK_REQUEST_TIMESTAMP=ts,
            HTTP_X_SLACK_SIGNATURE=sig,
        )
        assert ack.status_code == 200
    t2.refresh_from_db()
    assert t2.status == Ticket.Status.ACKNOWLEDGED

    # 4. OpenAPI schema & Prometheus /metrics
    client.force_authenticate(user=seeded_env["admin"])
    assert client.get("/api/v1/schema/").status_code == 200
    metrics = client.get("/metrics")
    assert metrics.status_code == 200
    assert b"opsbridge_devices_total" in metrics.content


@pytest.mark.django_db
def test_vercel_database_url_and_cron_tick(seeded_env):
    from opsbridge.settings.base import _database_config_from_url

    parsed = _database_config_from_url(
        "postgresql://opsuser:p%40ss%231@ep-demo.us-east-1.aws.neon.tech:5433/opsdb?sslmode=require"
    )
    assert parsed["ENGINE"] == "django.db.backends.postgresql"
    assert parsed["USER"] == "opsuser"
    assert parsed["PASSWORD"] == "p@ss#1"
    assert parsed["HOST"] == "ep-demo.us-east-1.aws.neon.tech"
    assert parsed["PORT"] == "5433"
    assert parsed["NAME"] == "opsdb"
    assert parsed["OPTIONS"] == {"sslmode": "require"}

    anon = APIClient()
    with override_settings(CRON_SECRET="cron-secret-123456"):
        assert anon.post("/api/v1/monitoring/cron/tick/").status_code == 401
        assert (
            anon.post("/api/v1/monitoring/cron/tick/", HTTP_AUTHORIZATION="Bearer wrong").status_code
            == 401
        )
        ok = anon.post(
            "/api/v1/monitoring/cron/tick/",
            HTTP_AUTHORIZATION="Bearer cron-secret-123456",
        )
        assert ok.status_code == 200
        body = ok.json()
        assert body["status"] == "ok"
        assert "checks_executed" in body
        assert "sla" in body


def test_vercel_blob_storage_roundtrip(monkeypatch):
    from unittest.mock import MagicMock
    from django.core.files.base import ContentFile
    from opsbridge.storage import VercelBlobStorage

    storage = VercelBlobStorage(
        token="vercel_blob_rw_abc123store_secretpart",
        access="private",
        api_url="https://vercel.com/api/blob",
    )

    put_resp = MagicMock(status_code=200)
    put_resp.json.return_value = {
        "url": "https://abc123store.private.blob.vercel-storage.com/attachments/sample.txt",
        "pathname": "attachments/sample.txt",
    }
    put_mock = MagicMock(return_value=put_resp)
    monkeypatch.setattr("opsbridge.storage.requests.put", put_mock)

    saved_name = storage._save("attachments/sample.txt", ContentFile(b"hello-opsbridge", name="sample.txt"))
    assert saved_name == "attachments/sample.txt"
    put_kwargs = put_mock.call_args.kwargs
    assert put_kwargs["headers"]["x-vercel-blob-store-id"] == "abc123store"
    assert put_kwargs["headers"]["x-vercel-blob-access"] == "private"
    assert put_kwargs["headers"]["x-api-version"] == "13"

    get_resp = MagicMock(status_code=200, content=b"hello-opsbridge")
    get_mock = MagicMock(return_value=get_resp)
    monkeypatch.setattr("opsbridge.storage.requests.get", get_mock)
    opened = storage._open("attachments/sample.txt")
    assert opened.read() == b"hello-opsbridge"
    assert "abc123store.private.blob.vercel-storage.com/attachments/sample.txt" in get_mock.call_args.args[0]

    del_resp = MagicMock(status_code=200)
    post_mock = MagicMock(return_value=del_resp)
    monkeypatch.setattr("opsbridge.storage.requests.post", post_mock)
    storage.delete("attachments/sample.txt")
    assert post_mock.call_args.kwargs["json"]["urls"][0].endswith("/attachments/sample.txt")
