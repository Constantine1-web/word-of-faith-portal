from django.urls import include, path
from rest_framework.routers import DefaultRouter
from .views import DeviceCategoryViewSet, DeviceOptionListView, NetworkDeviceViewSet

router = DefaultRouter()
router.register("device-categories", DeviceCategoryViewSet, basename="device-category")
router.register("devices", NetworkDeviceViewSet, basename="device")

urlpatterns = [
    path("devices/options/", DeviceOptionListView.as_view(), name="device-options"),
    path("", include(router.urls)),
]
