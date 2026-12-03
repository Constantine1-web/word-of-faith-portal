import pytest
from django.core.management import call_command
from apps.accounts.models import Department, EngineerProfile, EngineerSkill, Skill, User, UserRole
from apps.inventory.models import DeviceCategory, DeviceMonitoringConfiguration, NetworkDevice
from apps.monitoring.models import SimulationDeviceState
from apps.ticketing.models import TicketCategory
from apps.ticketing.services import ensure_default_sla_configs
from apps.audit.services import ensure_default_settings


@pytest.fixture
def seeded_env(db):
    ensure_default_settings()
    ensure_default_sla_configs()

    roles = {}
    for code, name in [
        (UserRole.Code.ADMIN, "System Administrator"),
        (UserRole.Code.IT_MANAGER, "IT Manager"),
        (UserRole.Code.ENGINEER, "IT Support Engineer"),
        (UserRole.Code.EMPLOYEE, "Employee"),
    ]:
        roles[code], _ = UserRole.objects.get_or_create(code=code, defaults={"name": name})

    dept_it, _ = Department.objects.get_or_create(code="ITOPS", defaults={"name": "IT Operations"})
    dept_fin, _ = Department.objects.get_or_create(code="FIN", defaults={"name": "Finance"})

    sk_net, _ = Skill.objects.get_or_create(slug="networking", defaults={"name": "Networking"})
    sk_hw, _ = Skill.objects.get_or_create(slug="hardware-diag", defaults={"name": "Hardware"})

    def mk_user(email, full_name, role_code, dept=dept_it):
        u = User.objects.create_user(
            email=email,
            password="TestPassword@123!",
            full_name=full_name,
            role=roles[role_code],
            department=dept,
            is_staff=(role_code == UserRole.Code.ADMIN),
            is_superuser=(role_code == UserRole.Code.ADMIN),
        )
        return u

    admin = mk_user("admin@test.local", "Admin User", UserRole.Code.ADMIN)
    manager = mk_user("manager@test.local", "Manager User", UserRole.Code.IT_MANAGER)
    eng_net = mk_user("net@test.local", "Net Eng", UserRole.Code.ENGINEER)
    eng_hw = mk_user("hw@test.local", "HW Eng", UserRole.Code.ENGINEER)
    emp1 = mk_user("emp1@test.local", "Alice Emp", UserRole.Code.EMPLOYEE, dept_fin)
    emp2 = mk_user("emp2@test.local", "Bob Emp", UserRole.Code.EMPLOYEE, dept_fin)

    prof_net = EngineerProfile.objects.create(
        user=eng_net,
        specialisation=EngineerProfile.Specialisation.NETWORKING,
        availability=EngineerProfile.Availability.AVAILABLE,
        max_workload=4,
    )
    EngineerSkill.objects.create(engineer=prof_net, skill=sk_net, proficiency=5)

    prof_hw = EngineerProfile.objects.create(
        user=eng_hw,
        specialisation=EngineerProfile.Specialisation.HARDWARE,
        availability=EngineerProfile.Availability.AVAILABLE,
        max_workload=4,
    )
    EngineerSkill.objects.create(engineer=prof_hw, skill=sk_hw, proficiency=5)

    tc_net, _ = TicketCategory.objects.get_or_create(
        slug="network-connectivity",
        defaults={"name": "Network Connectivity", "default_required_skill": sk_net, "base_priority_score": 4},
    )
    tc_hw, _ = TicketCategory.objects.get_or_create(
        slug="hardware-failure",
        defaults={"name": "Hardware Failure", "default_required_skill": sk_hw, "base_priority_score": 3},
    )

    dc_rtr, _ = DeviceCategory.objects.get_or_create(
        slug="router", defaults={"name": "Router", "default_required_skill": sk_net}
    )
    router = NetworkDevice.objects.create(
        name="Main Router",
        hostname="rtr-core-01.test.local",
        ip_address="192.168.10.1",
        category=dc_rtr,
        department=dept_it,
        location="MDF",
        criticality=NetworkDevice.Criticality.CRITICAL,
        status=NetworkDevice.Status.ONLINE,
    )
    DeviceMonitoringConfiguration.objects.create(
        device=router,
        method=DeviceMonitoringConfiguration.Method.SIMULATED,
        interval_seconds=30,
        failure_threshold=3,
        recovery_threshold=2,
    )
    SimulationDeviceState.objects.create(device=router, forced_status=SimulationDeviceState.ForcedStatus.NORMAL)

    return {
        "admin": admin,
        "manager": manager,
        "eng_net": eng_net,
        "eng_hw": eng_hw,
        "emp1": emp1,
        "emp2": emp2,
        "prof_net": prof_net,
        "prof_hw": prof_hw,
        "tc_net": tc_net,
        "tc_hw": tc_hw,
        "router": router,
        "dept_fin": dept_fin,
    }
