from django.urls import include, path
from rest_framework.routers import DefaultRouter
from .views import (
    CSRFTokenView,
    DepartmentViewSet,
    EngineerViewSet,
    LoginView,
    LogoutView,
    MFAConfirmView,
    MFADisableView,
    MFASetupView,
    MeView,
    RoleListView,
    SkillViewSet,
    UserViewSet,
)

router = DefaultRouter()
router.register("users", UserViewSet, basename="user")
router.register("departments", DepartmentViewSet, basename="department")
router.register("skills", SkillViewSet, basename="skill")
router.register("engineers", EngineerViewSet, basename="engineer")

urlpatterns = [
    path("auth/csrf/", CSRFTokenView.as_view(), name="auth-csrf"),
    path("auth/login/", LoginView.as_view(), name="auth-login"),
    path("auth/logout/", LogoutView.as_view(), name="auth-logout"),
    path("auth/me/", MeView.as_view(), name="auth-me"),
    path("auth/mfa/setup/", MFASetupView.as_view(), name="auth-mfa-setup"),
    path("auth/mfa/confirm/", MFAConfirmView.as_view(), name="auth-mfa-confirm"),
    path("auth/mfa/disable/", MFADisableView.as_view(), name="auth-mfa-disable"),
    path("roles/", RoleListView.as_view(), name="role-list"),
    path("", include(router.urls)),
]
