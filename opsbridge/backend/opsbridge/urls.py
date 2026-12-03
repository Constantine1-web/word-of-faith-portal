from django.contrib import admin
from django.urls import include, path

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/v1/", include("apps.accounts.urls")),
    path("api/v1/", include("apps.audit.urls")),
    path("api/v1/", include("apps.inventory.urls")),
    path("api/v1/", include("apps.ticketing.urls")),
    path("api/v1/", include("apps.monitoring.urls")),
    path("api/v1/", include("apps.incidents.urls")),
    path("api/v1/", include("apps.notifications.urls")),
    path("api/v1/", include("apps.reporting.urls")),
]
