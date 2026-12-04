from django.urls import include, path
from rest_framework.routers import DefaultRouter
from .views import (
    PriorityPreviewView,
    SLAConfigurationViewSet,
    SimilarTicketsView,
    TicketAttachmentDownloadView,
    TicketCategoryViewSet,
    TicketViewSet,
)

router = DefaultRouter()
router.register("ticket-categories", TicketCategoryViewSet, basename="ticket-category")
router.register("sla-configs", SLAConfigurationViewSet, basename="sla-config")
router.register("tickets", TicketViewSet, basename="ticket")

urlpatterns = [
    path("tickets/preview-priority/", PriorityPreviewView.as_view(), name="ticket-preview-priority"),
    path("tickets/similar/", SimilarTicketsView.as_view(), name="ticket-similar"),
    path(
        "tickets/<int:ticket_id>/attachments/<int:attachment_id>/download/",
        TicketAttachmentDownloadView.as_view(),
        name="ticket-attachment-download",
    ),
    path("", include(router.urls)),
]
