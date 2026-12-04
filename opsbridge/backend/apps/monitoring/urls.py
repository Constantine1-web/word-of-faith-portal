from django.urls import include, path
from rest_framework.routers import DefaultRouter
from .views import (
    CronMonitoringTickView,
    MonitoringAllowlistViewSet,
    MonitoringCheckListView,
    SimulationDeviceControlView,
    SimulationMainRouterOutageView,
    SimulationResetView,
    SimulationRunCycleView,
    SimulationStateView,
)

router = DefaultRouter()
router.register("monitoring/allowlist", MonitoringAllowlistViewSet, basename="monitoring-allowlist")

urlpatterns = [
    path("monitoring/checks/", MonitoringCheckListView.as_view(), name="monitoring-check-list"),
    path("monitoring/cron/tick/", CronMonitoringTickView.as_view(), name="monitoring-cron-tick"),
    path("simulation/state/", SimulationStateView.as_view(), name="simulation-state"),
    path("simulation/devices/<int:device_id>/control/", SimulationDeviceControlView.as_view(), name="simulation-device-control"),
    path("simulation/scenarios/main-router-outage/", SimulationMainRouterOutageView.as_view(), name="simulation-main-router-outage"),
    path("simulation/run-cycle/", SimulationRunCycleView.as_view(), name="simulation-run-cycle"),
    path("simulation/reset/", SimulationResetView.as_view(), name="simulation-reset"),
    path("", include(router.urls)),
]
