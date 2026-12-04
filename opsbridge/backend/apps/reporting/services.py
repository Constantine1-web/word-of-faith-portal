import csv
import io
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo
from django.db.models import Avg, Count, Q
from django.db.models.functions import TruncDate, TruncHour
from django.utils import timezone
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from apps.accounts.models import EngineerProfile, UserRole
from apps.audit.models import AuditLog
from apps.incidents.models import Incident
from apps.inventory.models import DeviceStatusHistory, NetworkDevice
from apps.monitoring.models import MonitoringCheck
from apps.ticketing.models import Ticket, TicketStatusHistory

FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def sanitize_csv_cell(value) -> str:
    """Neutralize spreadsheet formula injection in CSV exports."""
    if value is None:
        return ""
    text = str(value)
    if text and text[0] in FORMULA_PREFIXES:
        return "'" + text
    return text


def _parse_date_bounds(start_date_str: str | None, end_date_str: str | None):
    now = timezone.now()
    if start_date_str:
        start_d = datetime.strptime(start_date_str, "%Y-%m-%d").date()
        start_dt = datetime.combine(start_d, time.min, tzinfo=ZoneInfo("UTC"))
    else:
        start_dt = now - timedelta(days=30)

    if end_date_str:
        end_d = datetime.strptime(end_date_str, "%Y-%m-%d").date()
        end_dt = datetime.combine(end_d, time.max, tzinfo=ZoneInfo("UTC"))
    else:
        end_dt = now
    return start_dt, end_dt


class ReportingService:
    """Real-database operational metrics, trends, and exports."""

    @staticmethod
    def get_dashboard_overview(user) -> dict:
        from django.core.cache import cache

        now = timezone.now()
        utc = ZoneInfo("UTC")

        # Shared monitoring & device telemetry cached briefly (15s) across concurrent polls
        shared = cache.get("opsbridge:dashboard:shared_monitoring")
        if shared is None:
            devices_qs = NetworkDevice.objects.filter(is_active=True)
            dev_counts = devices_qs.aggregate(
                total=Count("id"),
                online=Count("id", filter=Q(status=NetworkDevice.Status.ONLINE)),
                offline=Count("id", filter=Q(status=NetworkDevice.Status.OFFLINE)),
                degraded=Count("id", filter=Q(status=NetworkDevice.Status.DEGRADED)),
                unknown=Count("id", filter=Q(status=NetworkDevice.Status.UNKNOWN)),
                maintenance=Count("id", filter=Q(status=NetworkDevice.Status.MAINTENANCE)),
            )
            since_24h = now - timedelta(hours=24)
            checks_hourly = (
                MonitoringCheck.objects.filter(checked_at__gte=since_24h)
                .annotate(bucket=TruncHour("checked_at", tzinfo=utc))
                .values("bucket")
                .annotate(
                    total=Count("id"),
                    healthy=Count("id", filter=Q(result__in=["SUCCESS", "DEGRADED"])),
                    failed=Count("id", filter=Q(result="FAILURE")),
                    avg_latency=Avg("latency_ms"),
                )
                .order_by("bucket")
            )
            availability_trend = [
                {
                    "timestamp": row["bucket"].isoformat() if row["bucket"] else "",
                    "label": row["bucket"].strftime("%H:%M") if row["bucket"] else "",
                    "availability_pct": round((row["healthy"] / row["total"]) * 100.0, 1) if row["total"] else 100.0,
                    "failed_checks": row["failed"],
                    "avg_latency_ms": round(row["avg_latency"], 1) if row["avg_latency"] is not None else 0.0,
                }
                for row in checks_hourly
            ]
            shared = {"dev_counts": dev_counts, "availability_trend": availability_trend}
            cache.set("opsbridge:dashboard:shared_monitoring", shared, timeout=15)

        dev_counts = shared["dev_counts"]
        availability_trend = shared["availability_trend"]

        # Ticket queryset scoped by role
        tickets_qs = Ticket.objects.all()
        if user.role_code == UserRole.Code.EMPLOYEE:
            tickets_qs = tickets_qs.filter(requester=user)
        elif user.role_code == UserRole.Code.ENGINEER:
            tickets_qs = tickets_qs.filter(Q(assigned_engineer=user) | Q(assigned_engineer__isnull=True))

        open_statuses = [
            Ticket.Status.OPEN,
            Ticket.Status.ACKNOWLEDGED,
            Ticket.Status.ASSIGNED,
            Ticket.Status.IN_PROGRESS,
            Ticket.Status.PENDING_USER,
            Ticket.Status.PENDING_EXTERNAL,
            Ticket.Status.REOPENED,
        ]
        t_counts = tickets_qs.aggregate(
            total=Count("id"),
            open_tickets=Count("id", filter=Q(status__in=open_statuses)),
            critical_tickets=Count("id", filter=Q(status__in=open_statuses, priority=Ticket.Priority.P1)),
            unassigned_tickets=Count("id", filter=Q(status__in=open_statuses, assigned_engineer__isnull=True)),
            approaching_sla=Count(
                "id",
                filter=Q(
                    status__in=open_statuses,
                    sla_paused_at__isnull=True,
                    resolution_breached=False,
                )
                & (Q(resolution_warning_at__lte=now) | Q(response_warning_at__lte=now, first_response_at__isnull=True)),
            ),
            breached_sla=Count(
                "id",
                filter=Q(status__in=open_statuses) & (Q(response_breached=True) | Q(resolution_breached=True)),
            ),
            resolved_tickets=Count("id", filter=Q(status__in=[Ticket.Status.RESOLVED, Ticket.Status.CLOSED])),
        )

        # Tickets by priority, category, department
        by_priority = list(
            tickets_qs.values("priority").annotate(count=Count("id")).order_by("priority")
        )
        by_category = list(
            tickets_qs.values("category__name").annotate(count=Count("id")).order_by("-count")[:8]
        )
        by_department = list(
            tickets_qs.values("department__name").annotate(count=Count("id")).order_by("-count")[:8]
        )

        # Ticket resolution trend (last 14 days)
        since_14d = now - timedelta(days=14)
        created_daily = {
            row["day"].strftime("%Y-%m-%d"): row["count"]
            for row in tickets_qs.filter(created_at__gte=since_14d)
            .annotate(day=TruncDate("created_at", tzinfo=utc))
            .values("day")
            .annotate(count=Count("id"))
        }
        resolved_daily = {
            row["day"].strftime("%Y-%m-%d"): row["count"]
            for row in tickets_qs.filter(resolved_at__gte=since_14d)
            .annotate(day=TruncDate("resolved_at", tzinfo=utc))
            .values("day")
            .annotate(count=Count("id"))
        }
        all_days = sorted(set(created_daily.keys()) | set(resolved_daily.keys()))
        resolution_trend = [
            {
                "date": d,
                "created": created_daily.get(d, 0),
                "resolved": resolved_daily.get(d, 0),
            }
            for d in all_days
        ]

        # Engineer workload distribution
        engineer_workload = [
            {
                "name": p.user.full_name,
                "specialisation": p.specialisation,
                "availability": p.availability,
                "active": p.active_workload,
                "max": p.max_workload,
            }
            for p in EngineerProfile.objects.select_related("user").filter(user__is_active=True).order_by("user__full_name")
        ]

        # MTTA, MTTR, SLA compliance
        responded = tickets_qs.filter(first_response_at__isnull=False).values_list("created_at", "first_response_at")
        resp_minutes = [(fr - cr).total_seconds() / 60.0 for cr, fr in responded if fr >= cr]
        avg_response_minutes = round(sum(resp_minutes) / len(resp_minutes), 1) if resp_minutes else 0.0

        resolved = tickets_qs.filter(resolved_at__isnull=False).values_list("created_at", "resolved_at")
        res_minutes = [(rs - cr).total_seconds() / 60.0 for cr, rs in resolved if rs >= cr]
        avg_resolution_minutes = round(sum(res_minutes) / len(res_minutes), 1) if res_minutes else 0.0

        total_tickets = t_counts["total"] or 0
        compliant_count = tickets_qs.filter(response_breached=False, resolution_breached=False).count()
        sla_compliance_pct = round((compliant_count / total_tickets) * 100.0, 1) if total_tickets else 100.0

        # Recent incidents
        recent_incidents = [
            {
                "id": inc.id,
                "device_name": inc.device.name,
                "device_ip": inc.device.ip_address,
                "condition_type": inc.condition_type,
                "status": inc.status,
                "failure_count": inc.failure_count,
                "ticket_reference": inc.ticket.reference if inc.ticket else None,
                "detected_at": inc.detected_at.isoformat(),
                "recovered_at": inc.recovered_at.isoformat() if inc.recovered_at else None,
            }
            for inc in Incident.objects.select_related("device", "ticket").order_by("-detected_at")[:8]
        ]

        # Live operational activity feed from real DB records
        feed: list[dict] = []
        for al in AuditLog.objects.select_related("actor").only("id", "action", "summary", "created_at", "actor__full_name").order_by("-created_at")[:12]:
            feed.append(
                {
                    "id": f"audit-{al.id}",
                    "type": al.action,
                    "summary": al.summary,
                    "actor": al.actor.full_name if al.actor else "Automation Engine",
                    "timestamp": al.created_at.isoformat(),
                }
            )
        for dh in DeviceStatusHistory.objects.select_related("device").only("id", "previous_status", "new_status", "changed_at", "device__name").order_by("-changed_at")[:8]:
            feed.append(
                {
                    "id": f"dev-{dh.id}",
                    "type": "DEVICE_STATUS",
                    "summary": f"{dh.device.name} transitioned {dh.previous_status} -> {dh.new_status}",
                    "actor": "Monitoring Engine",
                    "timestamp": dh.changed_at.isoformat(),
                }
            )
        feed.sort(key=lambda x: x["timestamp"], reverse=True)

        return {
            "devices": dev_counts,
            "tickets": t_counts,
            "metrics": {
                "avg_response_minutes": avg_response_minutes,
                "avg_resolution_minutes": avg_resolution_minutes,
                "sla_compliance_pct": sla_compliance_pct,
            },
            "device_status_distribution": [
                {"name": "Online", "value": dev_counts["online"], "color": "#10b981"},
                {"name": "Degraded", "value": dev_counts["degraded"], "color": "#f59e0b"},
                {"name": "Offline", "value": dev_counts["offline"], "color": "#ef4444"},
                {"name": "Maintenance", "value": dev_counts["maintenance"], "color": "#6366f1"},
                {"name": "Unknown", "value": dev_counts["unknown"], "color": "#64748b"},
            ],
            "availability_trend": availability_trend,
            "tickets_by_priority": [{"priority": r["priority"], "count": r["count"]} for r in by_priority],
            "tickets_by_category": [{"category": r["category__name"], "count": r["count"]} for r in by_category],
            "tickets_by_department": [
                {"department": r["department__name"] or "Unassigned", "count": r["count"]} for r in by_department
            ],
            "resolution_trend": resolution_trend,
            "engineer_workload": engineer_workload,
            "recent_incidents": recent_incidents,
            "activity_feed": feed[:15],
        }

    @staticmethod
    def get_reports_summary(start_date_str: str | None = None, end_date_str: str | None = None) -> dict:
        start_dt, end_dt = _parse_date_bounds(start_date_str, end_date_str)

        tickets_qs = Ticket.objects.filter(created_at__gte=start_dt, created_at__lte=end_dt)
        total_tickets = tickets_qs.count()
        resolved_tickets = tickets_qs.filter(status__in=[Ticket.Status.RESOLVED, Ticket.Status.CLOSED]).count()
        breached_tickets = tickets_qs.filter(Q(response_breached=True) | Q(resolution_breached=True)).count()
        sla_compliance_pct = round(((total_tickets - breached_tickets) / total_tickets) * 100.0, 2) if total_tickets else 100.0

        resp_pairs = tickets_qs.filter(first_response_at__isnull=False).values_list("created_at", "first_response_at")
        resp_mins = [(fr - cr).total_seconds() / 60.0 for cr, fr in resp_pairs if fr >= cr]
        mtta_minutes = round(sum(resp_mins) / len(resp_mins), 2) if resp_mins else 0.0

        res_pairs = tickets_qs.filter(resolved_at__isnull=False).values_list("created_at", "resolved_at")
        res_mins = [(rs - cr).total_seconds() / 60.0 for cr, rs in res_pairs if rs >= cr]
        mttr_minutes = round(sum(res_mins) / len(res_mins), 2) if res_mins else 0.0

        by_category = list(
            tickets_qs.values("category__name").annotate(count=Count("id")).order_by("-count")
        )
        by_priority = list(
            tickets_qs.values("priority").annotate(count=Count("id")).order_by("priority")
        )

        # Device availability & downtime (single-pass grouped queries; zero N+1)
        checks_by_device = {
            row["device_id"]: row
            for row in MonitoringCheck.objects.filter(checked_at__gte=start_dt, checked_at__lte=end_dt)
            .values("device_id")
            .annotate(
                total=Count("id"),
                healthy=Count("id", filter=Q(result__in=["SUCCESS", "DEGRADED"])),
                failed=Count("id", filter=Q(result="FAILURE")),
                avg_latency=Avg("latency_ms"),
            )
        }
        now_utc = timezone.now()
        incidents_by_device: dict[int, tuple[int, float]] = {}
        period_incidents = Incident.objects.filter(detected_at__gte=start_dt, detected_at__lte=end_dt).values_list(
            "device_id", "detected_at", "recovered_at", "resolved_at"
        )
        incidents_count = 0
        for dev_id, det_at, rec_at, res_at in period_incidents:
            incidents_count += 1
            cnt, mins = incidents_by_device.get(dev_id, (0, 0.0))
            end_ref = rec_at or res_at or now_utc
            delta = (end_ref - det_at).total_seconds() / 60.0 if end_ref > det_at else 0.0
            incidents_by_device[dev_id] = (cnt + 1, mins + delta)

        device_rows = []
        for dev in NetworkDevice.objects.select_related("category").filter(is_active=True).order_by("name"):
            agg = checks_by_device.get(dev.id, {})
            tot = agg.get("total", 0) or 0
            healthy = agg.get("healthy", 0) or 0
            avail = round((healthy / tot) * 100.0, 2) if tot else 100.0
            inc_cnt, downtime_mins = incidents_by_device.get(dev.id, (0, 0.0))
            avg_lat = agg.get("avg_latency")
            device_rows.append(
                {
                    "device_id": dev.id,
                    "name": dev.name,
                    "ip_address": dev.ip_address,
                    "category": dev.category.name,
                    "current_status": dev.status,
                    "total_checks": tot,
                    "failed_checks": agg.get("failed", 0) or 0,
                    "availability_pct": avail,
                    "avg_latency_ms": round(avg_lat, 2) if avg_lat is not None else None,
                    "incident_count": inc_cnt,
                    "estimated_downtime_minutes": round(downtime_mins, 1),
                }
            )

        # Engineer performance (single-pass grouped queries; zero N+1)
        eng_stats = {
            row["assigned_engineer_id"]: row
            for row in tickets_qs.filter(assigned_engineer__isnull=False)
            .values("assigned_engineer_id")
            .annotate(
                assigned_count=Count("id"),
                resolved_count=Count("id", filter=Q(status__in=[Ticket.Status.RESOLVED, Ticket.Status.CLOSED])),
                breach_count=Count("id", filter=Q(response_breached=True) | Q(resolution_breached=True)),
            )
        }
        eng_res_durations: dict[int, list[float]] = {}
        for eng_id, cr, rs in tickets_qs.filter(
            assigned_engineer__isnull=False,
            status__in=[Ticket.Status.RESOLVED, Ticket.Status.CLOSED],
            resolved_at__isnull=False,
        ).values_list("assigned_engineer_id", "created_at", "resolved_at"):
            if rs >= cr:
                eng_res_durations.setdefault(eng_id, []).append((rs - cr).total_seconds() / 60.0)

        engineer_rows = []
        for prof in EngineerProfile.objects.select_related("user").order_by("user__full_name"):
            st = eng_stats.get(prof.user_id, {})
            cnt = st.get("assigned_count", 0) or 0
            res_cnt = st.get("resolved_count", 0) or 0
            breaches = st.get("breach_count", 0) or 0
            durs = eng_res_durations.get(prof.user_id, [])
            engineer_rows.append(
                {
                    "engineer_id": prof.user_id,
                    "full_name": prof.user.full_name,
                    "specialisation": prof.specialisation,
                    "availability": prof.availability,
                    "assigned_count": cnt,
                    "resolved_count": res_cnt,
                    "active_workload": prof.active_workload,
                    "avg_resolution_minutes": round(sum(durs) / len(durs), 1) if durs else 0.0,
                    "sla_compliance_pct": round(((cnt - breaches) / cnt) * 100.0, 1) if cnt else 100.0,
                }
            )

        return {
            "period": {
                "start_date": start_dt.date().isoformat(),
                "end_date": end_dt.date().isoformat(),
            },
            "summary": {
                "total_tickets": total_tickets,
                "resolved_tickets": resolved_tickets,
                "incidents_detected": incidents_count,
                "sla_compliance_pct": sla_compliance_pct,
                "mtta_minutes": mtta_minutes,
                "mttr_minutes": mttr_minutes,
            },
            "tickets_by_category": [{"category": r["category__name"], "count": r["count"]} for r in by_category],
            "tickets_by_priority": [{"priority": r["priority"], "count": r["count"]} for r in by_priority],
            "device_availability": device_rows,
            "engineer_performance": engineer_rows,
            "methodology": {
                "mtta": "Mean elapsed minutes between ticket creation and first staff response (first_response_at).",
                "mttr": "Mean elapsed minutes between ticket creation and resolution timestamp (resolved_at).",
                "sla_compliance": "Percentage of period tickets with neither response nor resolution SLA breach.",
                "device_availability": "Percentage of non-failure monitoring checks (SUCCESS or DEGRADED) over total checks.",
            },
        }

    @classmethod
    def stream_csv(cls, report_type: str, start_date_str: str | None = None, end_date_str: str | None = None):
        """Generator yielding CSV rows incrementally for StreamingHttpResponse."""
        start_dt, end_dt = _parse_date_bounds(start_date_str, end_date_str)

        def encode_row(row_vals):
            buf = io.StringIO()
            csv.writer(buf).writerow([sanitize_csv_cell(v) for v in row_vals])
            return buf.getvalue()

        if report_type == "devices":
            summary = cls.get_reports_summary(start_date_str, end_date_str)
            yield encode_row(["Device", "IP Address", "Category", "Status", "Total Checks", "Failed Checks", "Availability %", "Avg Latency (ms)", "Incidents", "Downtime (min)"])
            for row in summary["device_availability"]:
                yield encode_row([
                    row["name"], row["ip_address"], row["category"], row["current_status"],
                    row["total_checks"], row["failed_checks"], row["availability_pct"],
                    row["avg_latency_ms"] or "", row["incident_count"], row["estimated_downtime_minutes"],
                ])
        elif report_type == "engineers":
            summary = cls.get_reports_summary(start_date_str, end_date_str)
            yield encode_row(["Engineer", "Specialisation", "Availability", "Assigned", "Resolved", "Active Workload", "Avg Resolution (min)", "SLA Compliance %"])
            for row in summary["engineer_performance"]:
                yield encode_row([
                    row["full_name"], row["specialisation"], row["availability"],
                    row["assigned_count"], row["resolved_count"], row["active_workload"],
                    row["avg_resolution_minutes"], row["sla_compliance_pct"],
                ])
        elif report_type == "incidents":
            yield encode_row(["Incident ID", "Device", "IP", "Condition", "Status", "Failure Count", "Ticket Reference", "Detected At", "Recovered At", "Resolved At"])
            qs = Incident.objects.select_related("device", "ticket").filter(detected_at__gte=start_dt, detected_at__lte=end_dt)
            for inc in qs.iterator(chunk_size=500):
                yield encode_row([
                    inc.id, inc.device.name, inc.device.ip_address, inc.condition_type, inc.status,
                    inc.failure_count, inc.ticket.reference if inc.ticket else "",
                    inc.detected_at.isoformat(), inc.recovered_at.isoformat() if inc.recovered_at else "",
                    inc.resolved_at.isoformat() if inc.resolved_at else "",
                ])
        else:
            yield encode_row(["Reference", "Title", "Category", "Department", "Priority", "Status", "Source", "Assigned Engineer", "Response Breached", "Resolution Breached", "Created At", "Resolved At"])
            qs = Ticket.objects.select_related("category", "department", "assigned_engineer").filter(
                created_at__gte=start_dt, created_at__lte=end_dt
            )
            for t in qs.iterator(chunk_size=500):
                yield encode_row([
                    t.reference, t.title, t.category.name,
                    t.department.name if t.department else "",
                    t.priority, t.status, t.source,
                    t.assigned_engineer.full_name if t.assigned_engineer else "Unassigned",
                    t.response_breached, t.resolution_breached,
                    t.created_at.isoformat(), t.resolved_at.isoformat() if t.resolved_at else "",
                ])

    @classmethod
    def export_csv(cls, report_type: str, start_date_str: str | None = None, end_date_str: str | None = None) -> str:
        return "".join(cls.stream_csv(report_type, start_date_str, end_date_str))

    @classmethod
    def export_pdf(cls, start_date_str: str | None = None, end_date_str: str | None = None) -> bytes:
        summary = cls.get_reports_summary(start_date_str, end_date_str)
        buf = io.BytesIO()
        doc = SimpleDocTemplate(buf, pagesize=A4)
        styles = getSampleStyleSheet()
        elements = [
            Paragraph("OpsBridge Operational Analytics Report", styles["Title"]),
            Paragraph(
                f"Reporting Period: {summary['period']['start_date']} to {summary['period']['end_date']} (UTC)",
                styles["Normal"],
            ),
            Spacer(1, 14),
            Paragraph("Executive Summary", styles["Heading2"]),
        ]

        s = summary["summary"]
        kpi_table = Table(
            [
                ["Metric", "Value"],
                ["Total Tickets", str(s["total_tickets"])],
                ["Resolved Tickets", str(s["resolved_tickets"])],
                ["Network Incidents Detected", str(s["incidents_detected"])],
                ["SLA Compliance", f"{s['sla_compliance_pct']}%"],
                ["Mean Time to Respond (MTTA)", f"{s['mtta_minutes']} min"],
                ["Mean Time to Resolve (MTTR)", f"{s['mttr_minutes']} min"],
            ],
            colWidths=[240, 180],
        )
        kpi_table.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0f172a")),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("GRID", (0, 0), (-1, -1), 0.5, colors.grey),
                    ("PADDING", (0, 0), (-1, -1), 6),
                ]
            )
        )
        elements.extend([kpi_table, Spacer(1, 16), Paragraph("Device Availability Summary", styles["Heading2"])])

        dev_rows = [["Device", "IP", "Status", "Avail %", "Incidents"]]
        for d in summary["device_availability"][:15]:
            dev_rows.append([d["name"], d["ip_address"], d["current_status"], f"{d['availability_pct']}%", str(d["incident_count"])])
        dev_table = Table(dev_rows, colWidths=[150, 95, 80, 65, 65])
        dev_table.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1e293b")),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("GRID", (0, 0), (-1, -1), 0.5, colors.grey),
                    ("PADDING", (0, 0), (-1, -1), 5),
                ]
            )
        )
        elements.append(dev_table)
        doc.build(elements)
        return buf.getvalue()
