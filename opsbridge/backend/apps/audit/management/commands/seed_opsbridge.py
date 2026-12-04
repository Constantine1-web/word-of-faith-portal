import random
from datetime import timedelta
from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone
from apps.accounts.models import Department, EngineerProfile, EngineerSkill, Skill, User, UserRole
from apps.audit.services import ensure_default_settings, log_audit
from apps.incidents.models import Incident, IncidentEvidence
from apps.inventory.models import (
    DeviceCategory,
    DeviceMonitoringConfiguration,
    DeviceStatusHistory,
    NetworkDevice,
)
from apps.monitoring.models import MonitoringAllowlist, MonitoringCheck, SimulationDeviceState
from apps.notifications.models import Notification, NotificationDeliveryLog
from apps.ticketing.models import Ticket, TicketCategory, TicketComment, TicketStatusHistory
from apps.ticketing.services import TicketLifecycleService, ensure_default_sla_configs

DEMO_PASSWORD = "OpsBridge@2026!"


class Command(BaseCommand):
    help = "Seed realistic development-only demonstration data for OpsBridge."

    @transaction.atomic
    def handle(self, *args, **options):
        self.stdout.write("Seeding OpsBridge demonstration environment...")
        ensure_default_settings()
        ensure_default_sla_configs()

        # 1. Roles
        roles = {}
        for code, name, desc in [
            (UserRole.Code.ADMIN, "System Administrator", "Full platform, device, monitoring, and security administration."),
            (UserRole.Code.IT_MANAGER, "IT Manager", "Operations oversight, SLA compliance, engineer allocation, and reporting."),
            (UserRole.Code.ENGINEER, "IT Support Engineer", "Incident triage, investigation, diagnostics, and resolution."),
            (UserRole.Code.EMPLOYEE, "Employee / Requester", "Submit and track technical support requests."),
        ]:
            role, _ = UserRole.objects.get_or_create(code=code, defaults={"name": name, "description": desc})
            roles[code] = role

        # 2. Departments
        depts = {}
        for code, name, desc in [
            ("ITOPS", "IT Operations", "Core infrastructure, networking, and service desk."),
            ("FIN", "Finance", "Accounting, payroll, and ERP operations."),
            ("HR", "Human Resources", "People operations and onboarding."),
            ("ENG", "Engineering", "Software and product engineering."),
            ("SUP", "Customer Support", "Client operations and call centre."),
        ]:
            dept, _ = Department.objects.get_or_create(code=code, defaults={"name": name, "description": desc})
            depts[code] = dept

        # 3. Skills
        skills = {}
        for slug, name, cat in [
            ("networking", "Networking & Routing", "Network"),
            ("server-admin", "Server Administration", "Systems"),
            ("hardware-diag", "Hardware Diagnostics", "Endpoint"),
            ("software-support", "Software & OS Support", "Endpoint"),
            ("printer-maint", "Printer & Peripheral Maintenance", "Peripheral"),
            ("firewall-sec", "Firewall & Network Security", "Security"),
            ("wireless", "Wireless Infrastructure", "Network"),
            ("storage", "Network Storage & Backups", "Systems"),
        ]:
            sk, _ = Skill.objects.get_or_create(slug=slug, defaults={"name": name, "category": cat})
            skills[slug] = sk

        # 4. Users (Development-only demo accounts)
        def ensure_user(email, full_name, role_code, dept_code, job_title, phone="", is_staff=False, is_superuser=False):
            u, created = User.objects.get_or_create(
                email=email,
                defaults={
                    "full_name": full_name,
                    "role": roles[role_code],
                    "department": depts[dept_code],
                    "job_title": job_title,
                    "phone": phone,
                    "is_staff": is_staff,
                    "is_superuser": is_superuser,
                    "is_active": True,
                },
            )
            if created:
                u.set_password(DEMO_PASSWORD)
                u.save()
            return u

        admin_user = ensure_user(
            "admin@opsbridge.local", "Elena Vance", UserRole.Code.ADMIN, "ITOPS", "Principal Systems Administrator", "+15550100", is_staff=True, is_superuser=True
        )
        manager_user = ensure_user(
            "manager@opsbridge.local", "Marcus Sterling", UserRole.Code.IT_MANAGER, "ITOPS", "IT Operations Manager", "+15550101"
        )
        eng_net = ensure_user(
            "net.eng@opsbridge.local", "David Okafor", UserRole.Code.ENGINEER, "ITOPS", "Senior Network Engineer", "+15550102"
        )
        eng_sys = ensure_user(
            "sys.eng@opsbridge.local", "Priya Nair", UserRole.Code.ENGINEER, "ITOPS", "Systems & Server Administrator", "+15550103"
        )
        eng_hw = ensure_user(
            "hw.eng@opsbridge.local", "Carlos Mendez", UserRole.Code.ENGINEER, "ITOPS", "Hardware & Peripheral Specialist", "+15550104"
        )
        eng_app = ensure_user(
            "app.eng@opsbridge.local", "Hannah Kim", UserRole.Code.ENGINEER, "ITOPS", "Software & Access Support Engineer", "+15550105"
        )
        emp_alice = ensure_user(
            "alice.employee@opsbridge.local", "Alice Thornton", UserRole.Code.EMPLOYEE, "FIN", "Senior Financial Analyst", "+15550201"
        )
        emp_bob = ensure_user(
            "bob.employee@opsbridge.local", "Bob Jenkins", UserRole.Code.EMPLOYEE, "HR", "HR Coordinator", "+15550202"
        )

        # Engineer profiles & skills
        eng_configs = [
            (eng_net, EngineerProfile.Specialisation.NETWORKING, 5, True, EngineerProfile.OnCallTier.PRIMARY, [("networking", 5), ("firewall-sec", 4), ("wireless", 4)]),
            (eng_sys, EngineerProfile.Specialisation.SERVER_ADMIN, 5, True, EngineerProfile.OnCallTier.SECONDARY, [("server-admin", 5), ("storage", 5), ("firewall-sec", 3)]),
            (eng_hw, EngineerProfile.Specialisation.HARDWARE, 5, False, EngineerProfile.OnCallTier.NONE, [("hardware-diag", 5), ("printer-maint", 5)]),
            (eng_app, EngineerProfile.Specialisation.SOFTWARE, 5, False, EngineerProfile.OnCallTier.NONE, [("software-support", 5), ("server-admin", 3)]),
        ]
        for u, spec, max_wl, on_call, tier, sk_list in eng_configs:
            prof, _ = EngineerProfile.objects.get_or_create(
                user=u,
                defaults={
                    "specialisation": spec,
                    "availability": EngineerProfile.Availability.AVAILABLE,
                    "max_workload": max_wl,
                    "on_call": on_call,
                    "on_call_tier": tier,
                },
            )
            for sk_slug, level in sk_list:
                EngineerSkill.objects.get_or_create(
                    engineer=prof, skill=skills[sk_slug], defaults={"proficiency": level}
                )

        # 5. Ticket Categories (8 required)
        t_cats = {}
        for slug, name, sk_slug, base_score in [
            ("network-connectivity", "Network Connectivity", "networking", 4),
            ("application-downtime", "Application Downtime", "server-admin", 4),
            ("hardware-failure", "Hardware Failure", "hardware-diag", 3),
            ("printer-and-peripheral-issues", "Printer and Peripheral Issues", "printer-maint", 2),
            ("email-and-communication", "Email and Communication", "software-support", 3),
            ("account-access", "Account Access", "software-support", 2),
            ("software-problems", "Software Problems", "software-support", 2),
            ("other-it-issues", "Other IT Issues", "software-support", 1),
        ]:
            tc, _ = TicketCategory.objects.get_or_create(
                slug=slug,
                defaults={
                    "name": name,
                    "default_required_skill": skills.get(sk_slug),
                    "base_priority_score": base_score,
                },
            )
            t_cats[slug] = tc

        # 6. Device Categories (9 required)
        d_cats = {}
        for slug, name, sk_slug in [
            ("router", "Router", "networking"),
            ("network-switch", "Network Switch", "networking"),
            ("server", "Server", "server-admin"),
            ("wireless-access-point", "Wireless Access Point", "wireless"),
            ("workstation", "Workstation", "hardware-diag"),
            ("printer", "Printer", "printer-maint"),
            ("firewall", "Firewall", "firewall-sec"),
            ("network-storage", "Network Storage", "storage"),
            ("other", "Other", "hardware-diag"),
        ]:
            dc, _ = DeviceCategory.objects.get_or_create(
                slug=slug,
                defaults={"name": name, "default_required_skill": skills.get(sk_slug)},
            )
            d_cats[slug] = dc

        # 7. Allowlist default private lab range
        MonitoringAllowlist.objects.get_or_create(
            cidr="192.168.10.0/24",
            defaults={"description": "Corporate Lab RFC1918 Subnet", "created_by": admin_user},
        )

        # 8. Representative Simulated Corporate Lab Devices
        devices_spec = [
            ("Main Router", "rtr-core-01.corp.local", "192.168.10.1", "router", "ITOPS", "MDF Server Room - Rack A1", "CRITICAL", NetworkDevice.Status.ONLINE, 8.5, 30, None),
            ("Core Switch", "sw-core-01.corp.local", "192.168.10.2", "network-switch", "ITOPS", "MDF Server Room - Rack A1", "CRITICAL", NetworkDevice.Status.ONLINE, 5.2, 30, None),
            ("Application Server", "app-srv-01.corp.local", "192.168.10.10", "server", "ENG", "MDF Server Room - Rack B2", "CRITICAL", NetworkDevice.Status.ONLINE, 14.0, 30, 8080),
            ("File Server", "fs-corp-01.corp.local", "192.168.10.11", "network-storage", "FIN", "MDF Server Room - Rack B3", "HIGH", NetworkDevice.Status.ONLINE, 16.5, 60, 445),
            ("Office Printer", "prn-fin-01.corp.local", "192.168.10.20", "printer", "FIN", "Floor 2 - Finance Wing", "LOW", NetworkDevice.Status.ONLINE, 22.0, 60, 9100),
            ("Access Point 01", "ap-fl2-01.corp.local", "192.168.10.30", "wireless-access-point", "SUP", "Floor 2 - Open Workspace", "HIGH", NetworkDevice.Status.DEGRADED, 19.0, 45, None),
            ("Workstation 01", "ws-fin-101.corp.local", "192.168.10.101", "workstation", "FIN", "Floor 2 - Desk 14", "MEDIUM", NetworkDevice.Status.ONLINE, 11.0, 60, None),
            ("Edge Firewall", "fw-edge-01.corp.local", "192.168.10.254", "firewall", "ITOPS", "DMZ Perimeter Rack", "CRITICAL", NetworkDevice.Status.ONLINE, 6.8, 30, None),
        ]

        devices = {}
        now = timezone.now()
        for name, hostname, ip, cat_slug, dept_code, loc, crit, st, base_lat, interval, tcp_port in devices_spec:
            dev, created = NetworkDevice.objects.get_or_create(
                ip_address=ip,
                defaults={
                    "name": name,
                    "hostname": hostname,
                    "category": d_cats[cat_slug],
                    "department": depts[dept_code],
                    "location": loc,
                    "description": f"Simulated lab asset: {name} ({cat_slug})",
                    "owner": eng_net if cat_slug in ("router", "network-switch", "wireless-access-point", "firewall") else eng_sys,
                    "criticality": crit,
                    "status": st,
                    "last_checked_at": now - timedelta(seconds=15),
                    "last_online_at": now - timedelta(seconds=15),
                    "consecutive_successes": 2 if st == NetworkDevice.Status.ONLINE else 0,
                    "consecutive_failures": 1 if st == NetworkDevice.Status.DEGRADED else 0,
                },
            )
            devices[ip] = dev
            DeviceMonitoringConfiguration.objects.get_or_create(
                device=dev,
                defaults={
                    "method": DeviceMonitoringConfiguration.Method.SIMULATED,
                    "interval_seconds": interval,
                    "tcp_port": tcp_port,
                    "failure_threshold": 3,
                    "recovery_threshold": 2,
                    "latency_degraded_ms": 150,
                    "packet_loss_degraded_pct": 10.0,
                    "real_monitoring_allowed": False,
                },
            )
            SimulationDeviceState.objects.get_or_create(
                device=dev,
                defaults={
                    "forced_status": (
                        SimulationDeviceState.ForcedStatus.DEGRADED
                        if st == NetworkDevice.Status.DEGRADED
                        else SimulationDeviceState.ForcedStatus.NORMAL
                    ),
                    "base_latency_ms": base_lat,
                    "simulated_latency_ms": 235.0 if st == NetworkDevice.Status.DEGRADED else None,
                    "simulated_packet_loss_pct": 14.0 if st == NetworkDevice.Status.DEGRADED else 0.0,
                    "scenario_name": "Floor 2 AP Congestion" if st == NetworkDevice.Status.DEGRADED else "",
                },
            )

        # Wire hierarchical network topology (Edge Firewall -> Main Router -> Core Switch -> Downstream Devices)
        topology_links = [
            ("192.168.10.1", "192.168.10.254"),    # Main Router -> Edge Firewall
            ("192.168.10.2", "192.168.10.1"),      # Core Switch -> Main Router
            ("192.168.10.10", "192.168.10.2"),     # Application Server -> Core Switch
            ("192.168.10.11", "192.168.10.2"),     # File Server -> Core Switch
            ("192.168.10.20", "192.168.10.2"),     # Office Printer -> Core Switch
            ("192.168.10.30", "192.168.10.2"),     # Access Point 01 -> Core Switch
            ("192.168.10.101", "192.168.10.30"),   # Workstation 01 -> Access Point 01
        ]
        for child_ip, parent_ip in topology_links:
            child = devices.get(child_ip)
            parent = devices.get(parent_ip)
            if child and parent and child.parent_device_id != parent.id:
                child.parent_device = parent
                child.save(update_fields=["parent_device"])

        # 9. Historical Monitoring Checks (24h realistic simulation baseline)
        if MonitoringCheck.objects.count() == 0:
            checks_bulk = []
            rng = random.Random(42)
            for ip, dev in devices.items():
                base_lat = dev.simulation_state.base_latency_ms
                for h in range(24, 0, -1):
                    ts = now - timedelta(hours=h)
                    if dev.status == NetworkDevice.Status.DEGRADED and h <= 3:
                        checks_bulk.append(
                            MonitoringCheck(
                                device=dev,
                                check_type=MonitoringCheck.CheckType.SIMULATED,
                                environment=MonitoringCheck.Environment.SIMULATION,
                                result=MonitoringCheck.Result.DEGRADED,
                                latency_ms=round(210 + rng.uniform(5, 45), 2),
                                packet_loss_pct=14.0,
                                error_message="[SIMULATED] Elevated wireless latency observed.",
                                checked_at=ts,
                            )
                        )
                    else:
                        checks_bulk.append(
                            MonitoringCheck(
                                device=dev,
                                check_type=MonitoringCheck.CheckType.SIMULATED,
                                environment=MonitoringCheck.Environment.SIMULATION,
                                result=MonitoringCheck.Result.SUCCESS,
                                latency_ms=round(max(2.0, base_lat + rng.uniform(-2.0, 4.0)), 2),
                                packet_loss_pct=0.0,
                                error_message="",
                                checked_at=ts,
                            )
                        )
            MonitoringCheck.objects.bulk_create(checks_bulk)

        # 10. Sample Tickets & Incidents if DB has no tickets yet
        if Ticket.objects.count() == 0:
            # Open P3 Printer Ticket
            t1 = TicketLifecycleService.create_ticket(
                title="Finance Floor 2 Office Printer paper jam & spooler stall",
                description="Print jobs sent to prn-fin-01 hang in queue with Tray 2 sensor warning.",
                category=t_cats["printer-and-peripheral-issues"],
                requester=emp_alice,
                department=depts["FIN"],
                affected_device=devices["192.168.10.20"],
                location="Floor 2 - Finance Wing",
                perceived_severity=Ticket.PerceivedSeverity.MEDIUM,
                affected_users_count=6,
                business_impact=Ticket.BusinessImpact.TEAM,
            )
            TicketLifecycleService.transition_status(
                ticket=t1, new_status=Ticket.Status.IN_PROGRESS, actor=eng_hw, notes="Inspecting fuser & print spooler."
            )

            # Open P4 Account Access Ticket
            TicketLifecycleService.create_ticket(
                title="New HR onboarding portal permissions for seasonal intern",
                description="Please grant read-only HR scheduling dashboard access for new starter.",
                category=t_cats["account-access"],
                requester=emp_bob,
                department=depts["HR"],
                location="Floor 1 - HR Suite",
                perceived_severity=Ticket.PerceivedSeverity.LOW,
                affected_users_count=1,
                business_impact=Ticket.BusinessImpact.INDIVIDUAL,
            )

            # Resolved P2 Application Server ticket (historical)
            t3 = TicketLifecycleService.create_ticket(
                title="Application Server connection pool exhaustion during morning batch",
                description="ERP worker threads spiked to 100% causing intermittent 503 errors.",
                category=t_cats["application-downtime"],
                requester=emp_alice,
                department=depts["ENG"],
                affected_device=devices["192.168.10.10"],
                location="MDF Server Room",
                perceived_severity=Ticket.PerceivedSeverity.HIGH,
                affected_users_count=35,
                business_impact=Ticket.BusinessImpact.DEPARTMENT,
            )
            TicketLifecycleService.transition_status(
                ticket=t3, new_status=Ticket.Status.IN_PROGRESS, actor=eng_sys, notes="Increased pgpool workers and restarted service."
            )
            TicketLifecycleService.transition_status(
                ticket=t3, new_status=Ticket.Status.RESOLVED, actor=eng_sys, notes="Verified service response times < 20ms."
            )

            # Active Degraded Incident on Access Point 01
            ap_dev = devices["192.168.10.30"]
            t4 = TicketLifecycleService.create_ticket(
                title="[AUTO] Access Point 01 (192.168.10.30) is DEGRADED",
                description="Simulated monitoring detected sustained high latency (235ms) and 14% packet loss on Access Point 01.",
                category=t_cats["network-connectivity"],
                requester=None,
                department=depts["SUP"],
                affected_device=ap_dev,
                location=ap_dev.location,
                perceived_severity=Ticket.PerceivedSeverity.HIGH,
                affected_users_count=22,
                business_impact=Ticket.BusinessImpact.DEPARTMENT,
                source=Ticket.Source.MONITORING_AUTO,
                is_monitoring_incident=True,
                device_condition="DEGRADED",
            )
            ap_check = MonitoringCheck.objects.filter(device=ap_dev, result=MonitoringCheck.Result.DEGRADED).first()
            inc_ap = Incident.objects.create(
                device=ap_dev,
                ticket=t4,
                condition_type=Incident.ConditionType.DEGRADED,
                status=Incident.Status.OPEN,
                failure_count=3,
                detected_at=now - timedelta(hours=2),
                auto_generated=True,
                summary="Access Point 01 experiencing high wireless latency and packet loss.",
            )
            if ap_check:
                IncidentEvidence.objects.create(
                    incident=inc_ap,
                    monitoring_check=ap_check,
                    note="Sustained degraded wireless telemetry.",
                )

            # Historical Resolved Incident on File Server
            fs_dev = devices["192.168.10.11"]
            fs_check = MonitoringCheck.objects.filter(device=fs_dev).first()
            inc_fs = Incident.objects.create(
                device=fs_dev,
                ticket=None,
                condition_type=Incident.ConditionType.TCP_DOWN,
                status=Incident.Status.RESOLVED,
                failure_count=4,
                detected_at=now - timedelta(days=2, hours=3),
                recovered_at=now - timedelta(days=2, hours=2, minutes=42),
                resolved_at=now - timedelta(days=2, hours=2, minutes=30),
                auto_generated=True,
                summary="Scheduled SMB daemon restart recovered cleanly.",
            )
            if fs_check:
                IncidentEvidence.objects.create(incident=inc_fs, monitoring_check=fs_check, note="Historical SMB verification.")

            DeviceStatusHistory.objects.get_or_create(
                device=ap_dev,
                previous_status=NetworkDevice.Status.ONLINE,
                new_status=NetworkDevice.Status.DEGRADED,
                reason="[SIMULATED] High latency (235ms) / packet loss (14.0%) detected.",
            )

            log_audit(
                actor=admin_user,
                action="DEMO_ENVIRONMENT_SEEDED",
                resource_type="System",
                resource_id="opsbridge",
                summary="Initialized OpsBridge demonstration laboratory data",
                metadata={"devices": len(devices), "mode": "SIMULATION"},
            )

        self.stdout.write(self.style.SUCCESS("OpsBridge demo data seeded successfully!"))
        self.stdout.write(f"Demo accounts password (DEV ONLY): {DEMO_PASSWORD}")
        self.stdout.write("  Admin:    admin@opsbridge.local")
        self.stdout.write("  Manager:  manager@opsbridge.local")
        self.stdout.write("  Engineer: net.eng@opsbridge.local (Networking)")
        self.stdout.write("  Employee: alice.employee@opsbridge.local")
