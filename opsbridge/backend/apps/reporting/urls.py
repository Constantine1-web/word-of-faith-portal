from django.urls import path
from .views import (
    DashboardOverviewView,
    GlobalSearchView,
    ReportsCSVExportView,
    ReportsPDFExportView,
    ReportsSummaryView,
)

urlpatterns = [
    path("dashboard/overview/", DashboardOverviewView.as_view(), name="dashboard-overview"),
    path("reports/summary/", ReportsSummaryView.as_view(), name="reports-summary"),
    path("reports/export/csv/", ReportsCSVExportView.as_view(), name="reports-export-csv"),
    path("reports/export/pdf/", ReportsPDFExportView.as_view(), name="reports-export-pdf"),
    path("search/", GlobalSearchView.as_view(), name="global-search"),
]
