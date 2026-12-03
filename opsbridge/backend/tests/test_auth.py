import pytest
from rest_framework.test import APIClient


@pytest.mark.django_db
def test_login_logout_and_invalid_credentials(seeded_env):
    client = APIClient()

    # Unauthenticated healthcheck succeeds
    health = client.get("/api/v1/health/")
    assert health.status_code == 200
    assert health.data["status"] == "ok"

    # Unauthenticated request denied
    assert client.get("/api/v1/tickets/").status_code == 403

    # Invalid login rejected
    bad = client.post("/api/v1/auth/login/", {"email": "admin@test.local", "password": "wrong"}, format="json")
    assert bad.status_code == 400

    # Valid login succeeds
    ok = client.post(
        "/api/v1/auth/login/",
        {"email": "admin@test.local", "password": "TestPassword@123!"},
        format="json",
    )
    assert ok.status_code == 200
    assert ok.data["user"]["role_code"] == "ADMIN"

    # Me endpoint works
    me = client.get("/api/v1/auth/me/")
    assert me.status_code == 200
    assert me.data["user"]["email"] == "admin@test.local"

    # Logout clears session
    assert client.post("/api/v1/auth/logout/").status_code == 200
    assert client.get("/api/v1/auth/me/").status_code == 403


@pytest.mark.django_db
def test_role_restrictions_and_deactivated_user(seeded_env):
    emp = seeded_env["emp1"]
    eng = seeded_env["eng_net"]
    mgr = seeded_env["manager"]

    client = APIClient()
    client.force_authenticate(user=emp)
    assert client.get("/api/v1/users/").status_code == 403
    assert client.get("/api/v1/settings/").status_code == 403
    assert client.get("/api/v1/audit-logs/").status_code == 403
    assert client.post("/api/v1/simulation/reset/").status_code == 403

    client.force_authenticate(user=eng)
    assert client.get("/api/v1/settings/").status_code == 403
    assert client.get("/api/v1/devices/").status_code == 200

    client.force_authenticate(user=mgr)
    assert client.get("/api/v1/audit-logs/").status_code == 200
    assert client.get("/api/v1/settings/").status_code == 403  # Admin only

    # Deactivated account cannot log in
    emp.is_active = False
    emp.save()
    anon = APIClient()
    res = anon.post("/api/v1/auth/login/", {"email": emp.email, "password": "TestPassword@123!"}, format="json")
    assert res.status_code == 400
