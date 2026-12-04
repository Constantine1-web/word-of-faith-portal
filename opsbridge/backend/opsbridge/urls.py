from django.contrib import admin
from django.urls import include, path
from drf_spectacular.views import SpectacularAPIView, SpectacularSwaggerView
from apps.reporting.views import PrometheusMetricsView

urlpatterns = [
    path("admin/", admin.site.urls),
    path("metrics", PrometheusMetricsView.as_view(), name="prometheus-metrics"),
    path("api/v1/schema/", SpectacularAPIView.as_view(), name="openapi-schema"),
    path("api/v1/docs/", SpectacularSwaggerView.as_view(url_name="openapi-schema"), name="swagger-ui"),
    path("api/v1/", include("apps.accounts.urls")),
    path("api/v1/", include("apps.audit.urls")),
    path("api/v1/", include("apps.inventory.urls")),
    path("api/v1/", include("apps.ticketing.urls")),
    path("api/v1/", include("apps.monitoring.urls")),
    path("api/v1/", include("apps.incidents.urls")),
    path("api/v1/", include("apps.notifications.urls")),
    path("api/v1/", include("apps.reporting.urls")),
]
