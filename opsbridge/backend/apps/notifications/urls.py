from django.urls import path
from .views import (
    NotificationDeliveryLogListView,
    NotificationListView,
    NotificationMarkAllReadView,
    NotificationMarkReadView,
    SlackInteractiveActionView,
)

urlpatterns = [
    path("notifications/", NotificationListView.as_view(), name="notification-list"),
    path("notifications/<int:pk>/read/", NotificationMarkReadView.as_view(), name="notification-read"),
    path("notifications/read-all/", NotificationMarkAllReadView.as_view(), name="notification-read-all"),
    path("notifications/delivery-logs/", NotificationDeliveryLogListView.as_view(), name="notification-delivery-logs"),
    path("integrations/slack/actions/", SlackInteractiveActionView.as_view(), name="slack-interactive-actions"),
]
