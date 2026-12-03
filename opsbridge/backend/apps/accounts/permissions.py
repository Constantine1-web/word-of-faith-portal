from rest_framework.permissions import BasePermission, SAFE_METHODS
from apps.accounts.models import UserRole


class IsSystemAdmin(BasePermission):
    message = "System Administrator access is required."

    def has_permission(self, request, view) -> bool:
        user = request.user
        return bool(user and user.is_authenticated and user.is_active and user.is_admin)


class IsManagerOrAdmin(BasePermission):
    message = "IT Manager or System Administrator access is required."

    def has_permission(self, request, view) -> bool:
        user = request.user
        return bool(
            user
            and user.is_authenticated
            and user.is_active
            and (user.is_admin or user.role_code == UserRole.Code.IT_MANAGER)
        )


class IsEngineerOrAbove(BasePermission):
    message = "IT Support Staff access is required."

    def has_permission(self, request, view) -> bool:
        user = request.user
        return bool(
            user
            and user.is_authenticated
            and user.is_active
            and (
                user.is_admin
                or user.role_code in (UserRole.Code.IT_MANAGER, UserRole.Code.ENGINEER)
            )
        )


class IsAdminOrReadOnlyForOps(BasePermission):
    def has_permission(self, request, view) -> bool:
        user = request.user
        if not (user and user.is_authenticated and user.is_active):
            return False
        if request.method in SAFE_METHODS:
            return user.is_admin or user.role_code in (UserRole.Code.IT_MANAGER, UserRole.Code.ENGINEER)
        return user.is_admin


class CanAccessTicket(BasePermission):
    message = "You do not have permission to access this ticket."

    def has_object_permission(self, request, view, obj) -> bool:
        user = request.user
        if not (user and user.is_authenticated and user.is_active):
            return False
        if user.is_admin or user.role_code == UserRole.Code.IT_MANAGER:
            return True
        if user.role_code == UserRole.Code.ENGINEER:
            return obj.assigned_engineer_id == user.id or obj.assigned_engineer_id is None
        return obj.requester_id == user.id
