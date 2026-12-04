from django.urls import path
from .views import (
    AuditLogChainVerifyView,
    AuditLogListView,
    HealthCheckView,
    SystemSettingsView,
    SystemStatusView,
)

urlpatterns = [
    path("health/", HealthCheckView.as_view(), name="health-check"),
    path("audit-logs/", AuditLogListView.as_view(), name="audit-log-list"),
    path("audit-logs/verify-chain/", AuditLogChainVerifyView.as_view(), name="audit-log-verify-chain"),
    path("settings/", SystemSettingsView.as_view(), name="system-settings"),
    path("system/status/", SystemStatusView.as_view(), name="system-status"),
]
