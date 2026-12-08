from django.conf import settings as django_settings
from django.db import connection
from rest_framework import generics, status
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from apps.accounts.permissions import IsManagerOrAdmin, IsSystemAdmin
from .models import AuditLog, SystemSetting
from .serializers import AuditLogSerializer, SystemSettingSerializer
from .services import ensure_default_settings, get_setting, set_setting, verify_audit_chain


class HealthCheckView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def get(self, request):
        try:
            with connection.cursor() as cursor:
                cursor.execute("SELECT 1")
                cursor.fetchone()
            return Response({"status": "ok", "database": "ok"})
        except Exception:
            return Response({"status": "error", "database": "unavailable"}, status=status.HTTP_503_SERVICE_UNAVAILABLE)


class AuditLogListView(generics.ListAPIView):
    permission_classes = [IsManagerOrAdmin]
    serializer_class = AuditLogSerializer
    filterset_fields = ["action", "resource_type", "actor"]
    search_fields = ["summary", "action", "resource_type", "resource_id", "actor__email", "actor__full_name"]
    ordering_fields = ["created_at", "id"]

    def get_queryset(self):
        qs = AuditLog.objects.select_related("actor").all()
        start_date = self.request.query_params.get("start_date")
        end_date = self.request.query_params.get("end_date")
        if start_date:
            qs = qs.filter(created_at__date__gte=start_date)
        if end_date:
            qs = qs.filter(created_at__date__lte=end_date)
        return qs


class AuditLogChainVerifyView(APIView):
    permission_classes = [IsManagerOrAdmin]

    def get(self, request):
        return Response(verify_audit_chain())


class SystemSettingsView(APIView):
    permission_classes = [IsSystemAdmin]

    def get(self, request):
        ensure_default_settings()
        settings_qs = SystemSetting.objects.select_related("updated_by").all()
        return Response(
            {
                "settings": SystemSettingSerializer(settings_qs, many=True).data,
                "integrations": {
                    "slack_configured": bool(django_settings.SLACK_WEBHOOK_URL),
                    "whatsapp_configured": bool(
                        django_settings.TWILIO_ACCOUNT_SID
                        and django_settings.TWILIO_AUTH_TOKEN
                        and django_settings.TWILIO_WHATSAPP_FROM
                    ),
                    "email_configured": bool(django_settings.EMAIL_HOST),
                },
            }
        )

    def patch(self, request):
        ensure_default_settings()
        updates = request.data.get("settings")
        if not isinstance(updates, dict):
            return Response({"detail": "Provide a 'settings' object mapping keys to values."}, status=status.HTTP_400_BAD_REQUEST)

        updated = []
        for key, value in updates.items():
            obj = set_setting(key=key, value=value, actor=request.user, request=request)
            updated.append(SystemSettingSerializer(obj).data)

        return Response({"updated": updated})


class SystemStatusView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(
            {
                "monitoring_mode": get_setting("monitoring_mode", "SIMULATION"),
                "auto_resolve_on_recovery": bool(get_setting("auto_resolve_on_recovery", False)),
                "business_timezone": get_setting("business_timezone", "UTC"),
                "integrations_configured": {
                    "slack": bool(django_settings.SLACK_WEBHOOK_URL),
                    "whatsapp": bool(
                        django_settings.TWILIO_ACCOUNT_SID
                        and django_settings.TWILIO_AUTH_TOKEN
                        and django_settings.TWILIO_WHATSAPP_FROM
                    ),
                    "email": bool(django_settings.EMAIL_HOST),
                },
                "version": "2.0.0",
            }
        )
