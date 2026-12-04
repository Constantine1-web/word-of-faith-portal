from django.db.models import Count, Q
from django.http import HttpResponse, StreamingHttpResponse
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from apps.accounts.models import User, UserRole
from apps.accounts.permissions import IsManagerOrAdmin
from apps.incidents.models import Incident
from apps.inventory.models import NetworkDevice
from apps.ticketing.models import Ticket
from .services import ReportingService


class DashboardOverviewView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(ReportingService.get_dashboard_overview(request.user))


class ReportsSummaryView(APIView):
    permission_classes = [IsManagerOrAdmin]

    def get(self, request):
        start_date = request.query_params.get("start_date")
        end_date = request.query_params.get("end_date")
        return Response(ReportingService.get_reports_summary(start_date, end_date))


class ReportsCSVExportView(APIView):
    permission_classes = [IsManagerOrAdmin]

    def get(self, request):
        report_type = request.query_params.get("report_type", "tickets")
        start_date = request.query_params.get("start_date")
        end_date = request.query_params.get("end_date")
        resp = StreamingHttpResponse(
            ReportingService.stream_csv(report_type, start_date, end_date),
            content_type="text/csv; charset=utf-8",
        )
        resp["Content-Disposition"] = f'attachment; filename="opsbridge-{report_type}-report.csv"'
        resp["X-Content-Type-Options"] = "nosniff"
        return resp


class PrometheusMetricsView(APIView):
    """Lightweight Prometheus exposition endpoint for infrastructure & ITSM gauges."""
    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request):
        dev_total = NetworkDevice.objects.filter(is_active=True).count()
        dev_by_status = NetworkDevice.objects.filter(is_active=True).values("status").annotate(c=Count("id"))
        tkt_open = Ticket.objects.exclude(status__in=[Ticket.Status.RESOLVED, Ticket.Status.CLOSED]).values("priority").annotate(c=Count("id"))
        inc_active = Incident.objects.filter(status__in=[Incident.Status.OPEN, Incident.Status.RECOVERED]).count()
        sla_breached = Ticket.objects.filter(Q(response_breached=True) | Q(resolution_breached=True)).count()

        lines = [
            "# HELP opsbridge_devices_total Total active registered network devices",
            "# TYPE opsbridge_devices_total gauge",
            f"opsbridge_devices_total {dev_total}",
            "# HELP opsbridge_devices_status Active devices by operational status",
            "# TYPE opsbridge_devices_status gauge",
        ]
        for row in dev_by_status:
            lines.append(f'opsbridge_devices_status{{status="{row["status"]}"}} {row["c"]}')
        lines.extend([
            "# HELP opsbridge_open_tickets_priority Open tickets by priority",
            "# TYPE opsbridge_open_tickets_priority gauge",
        ])
        for row in tkt_open:
            lines.append(f'opsbridge_open_tickets_priority{{priority="{row["priority"]}"}} {row["c"]}')
        lines.extend([
            "# HELP opsbridge_active_incidents Active unclosed infrastructure incidents",
            "# TYPE opsbridge_active_incidents gauge",
            f"opsbridge_active_incidents {inc_active}",
            "# HELP opsbridge_sla_breaches_total Total tickets with SLA breach",
            "# TYPE opsbridge_sla_breaches_total gauge",
            f"opsbridge_sla_breaches_total {sla_breached}",
        ])
        return HttpResponse("\n".join(lines) + "\n", content_type="text/plain; version=0.0.4")


class ReportsPDFExportView(APIView):
    permission_classes = [IsManagerOrAdmin]

    def get(self, request):
        start_date = request.query_params.get("start_date")
        end_date = request.query_params.get("end_date")
        pdf_bytes = ReportingService.export_pdf(start_date, end_date)
        resp = HttpResponse(pdf_bytes, content_type="application/pdf")
        resp["Content-Disposition"] = 'attachment; filename="opsbridge-operational-report.pdf"'
        resp["X-Content-Type-Options"] = "nosniff"
        return resp


class GlobalSearchView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        q = (request.query_params.get("q") or "").strip()
        if len(q) < 2:
            return Response({"tickets": [], "devices": [], "incidents": [], "users": []})

        user = request.user
        ticket_qs = Ticket.objects.filter(
            Q(reference__icontains=q) | Q(title__icontains=q) | Q(description__icontains=q)
        )
        if user.role_code == UserRole.Code.EMPLOYEE:
            ticket_qs = ticket_qs.filter(requester=user)
        elif user.role_code == UserRole.Code.ENGINEER:
            ticket_qs = ticket_qs.filter(Q(assigned_engineer=user) | Q(assigned_engineer__isnull=True))

        tickets = [
            {"id": t.id, "reference": t.reference, "title": t.title, "priority": t.priority, "status": t.status}
            for t in ticket_qs[:8]
        ]

        devices = []
        incidents = []
        users = []
        if user.is_admin or user.role_code in (UserRole.Code.IT_MANAGER, UserRole.Code.ENGINEER):
            devices = [
                {"id": d.id, "name": d.name, "ip_address": d.ip_address, "status": d.status}
                for d in NetworkDevice.objects.filter(
                    Q(name__icontains=q) | Q(hostname__icontains=q) | Q(ip_address__icontains=q)
                )[:6]
            ]
            incidents = [
                {"id": i.id, "device_name": i.device.name, "condition_type": i.condition_type, "status": i.status}
                for i in Incident.objects.select_related("device").filter(
                    Q(device__name__icontains=q) | Q(summary__icontains=q) | Q(ticket__reference__icontains=q)
                )[:6]
            ]
        if user.is_admin or user.role_code == UserRole.Code.IT_MANAGER:
            users = [
                {"id": u.id, "full_name": u.full_name, "email": u.email, "role_code": u.role_code}
                for u in User.objects.select_related("role").filter(
                    Q(full_name__icontains=q) | Q(email__icontains=q)
                )[:6]
            ]

        return Response({"tickets": tickets, "devices": devices, "incidents": incidents, "users": users})
