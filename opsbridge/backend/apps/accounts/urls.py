from django.urls import include, path
from rest_framework.routers import DefaultRouter
from .views import (
    CSRFTokenView,
    DepartmentViewSet,
    EngineerViewSet,
    LoginView,
    LogoutView,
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
    path("roles/", RoleListView.as_view(), name="role-list"),
    path("", include(router.urls)),
]
