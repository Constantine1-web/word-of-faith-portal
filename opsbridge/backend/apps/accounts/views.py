from django.contrib.auth import login, logout
from django.db.models import Count, Q
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import ensure_csrf_cookie
from rest_framework import generics, status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView
from apps.audit.services import log_audit
from .models import Department, EngineerProfile, Skill, User, UserRole
from .permissions import IsEngineerOrAbove, IsManagerOrAdmin, IsSystemAdmin
from .serializers import (
    DepartmentSerializer,
    EngineerDetailSerializer,
    LoginSerializer,
    SkillSerializer,
    UserCreateUpdateSerializer,
    UserRoleSerializer,
    UserSerializer,
)


class LoginRateThrottle(ScopedRateThrottle):
    scope = "login"


class CSRFTokenView(APIView):
    permission_classes = [AllowAny]

    @method_decorator(ensure_csrf_cookie)
    def get(self, request):
        return Response({"detail": "CSRF cookie set."})


class LoginView(APIView):
    permission_classes = [AllowAny]
    throttle_classes = [LoginRateThrottle]

    def post(self, request):
        serializer = LoginSerializer(data=request.data, context={"request": request})
        if not serializer.is_valid():
            log_audit(
                actor=None,
                action="AUTH_LOGIN_FAILED",
                resource_type="User",
                resource_id=request.data.get("email", ""),
                summary=f"Failed login attempt for {request.data.get('email', 'unknown')}",
                metadata={"email": str(request.data.get("email", "")).lower()},
                request=request,
            )
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        user = serializer.validated_data["user"]
        login(request, user)
        log_audit(
            actor=user,
            action="AUTH_LOGIN_SUCCESS",
            resource_type="User",
            resource_id=user.id,
            summary=f"User {user.email} logged in ({user.role_code})",
            metadata={"role": user.role_code},
            request=request,
        )
        return Response({"user": UserSerializer(user).data})


class LogoutView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        user = request.user
        log_audit(
            actor=user,
            action="AUTH_LOGOUT",
            resource_type="User",
            resource_id=user.id,
            summary=f"User {user.email} logged out",
            request=request,
        )
        logout(request)
        return Response({"detail": "Logged out successfully."})


class MeView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response({"user": UserSerializer(request.user).data})


class MFASetupView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        import pyotp

        user = request.user
        secret = pyotp.random_base32()
        user.mfa_secret = secret
        user.mfa_enabled = False
        user.save(update_fields=["mfa_secret", "mfa_enabled"])
        uri = pyotp.TOTP(secret).provisioning_uri(name=user.email, issuer_name="OpsBridge")
        log_audit(
            actor=user,
            action="MFA_SETUP_INITIATED",
            resource_type="User",
            resource_id=user.id,
            summary=f"Initiated TOTP MFA setup for {user.email}",
            request=request,
        )
        return Response({"secret": secret, "provisioning_uri": uri})


class MFAConfirmView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        import pyotp

        user = request.user
        code = (request.data.get("otp_code") or "").strip()
        if not user.mfa_secret:
            return Response({"detail": "Run MFA setup first."}, status=status.HTTP_400_BAD_REQUEST)
        if not pyotp.TOTP(user.mfa_secret).verify(code, valid_window=1):
            return Response({"detail": "Invalid verification code."}, status=status.HTTP_400_BAD_REQUEST)
        user.mfa_enabled = True
        user.save(update_fields=["mfa_enabled"])
        log_audit(
            actor=user,
            action="MFA_ENABLED",
            resource_type="User",
            resource_id=user.id,
            summary=f"Enabled TOTP MFA for {user.email}",
            request=request,
        )
        return Response({"mfa_enabled": True})


class MFADisableView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        user = request.user
        user.mfa_enabled = False
        user.mfa_secret = ""
        user.save(update_fields=["mfa_enabled", "mfa_secret"])
        log_audit(
            actor=user,
            action="MFA_DISABLED",
            resource_type="User",
            resource_id=user.id,
            summary=f"Disabled TOTP MFA for {user.email}",
            request=request,
        )
        return Response({"mfa_enabled": False})


class RoleListView(generics.ListAPIView):
    permission_classes = [IsAuthenticated]
    serializer_class = UserRoleSerializer
    queryset = UserRole.objects.all()
    pagination_class = None


class DepartmentViewSet(viewsets.ModelViewSet):
    serializer_class = DepartmentSerializer
    queryset = Department.objects.all()
    filterset_fields = ["is_active"]
    search_fields = ["name", "code"]

    def get_permissions(self):
        if self.action in ("list", "retrieve"):
            return [IsAuthenticated()]
        return [IsSystemAdmin()]

    def perform_create(self, serializer):
        dept = serializer.save()
        log_audit(
            actor=self.request.user,
            action="DEPARTMENT_CREATED",
            resource_type="Department",
            resource_id=dept.id,
            summary=f"Created department {dept.name} ({dept.code})",
            request=self.request,
        )

    def perform_update(self, serializer):
        dept = serializer.save()
        log_audit(
            actor=self.request.user,
            action="DEPARTMENT_UPDATED",
            resource_type="Department",
            resource_id=dept.id,
            summary=f"Updated department {dept.name}",
            request=self.request,
        )


class SkillViewSet(viewsets.ModelViewSet):
    serializer_class = SkillSerializer
    queryset = Skill.objects.all()
    search_fields = ["name", "category"]

    def get_permissions(self):
        if self.action in ("list", "retrieve"):
            return [IsAuthenticated()]
        return [IsManagerOrAdmin()]


class UserViewSet(viewsets.ModelViewSet):
    filterset_fields = ["role__code", "department", "is_active"]
    search_fields = ["email", "full_name", "job_title"]
    ordering_fields = ["full_name", "date_joined", "email"]

    def get_queryset(self):
        return User.objects.select_related("role", "department", "engineer_profile").all()

    def get_serializer_class(self):
        if self.action in ("create", "update", "partial_update"):
            return UserCreateUpdateSerializer
        return UserSerializer

    def get_permissions(self):
        if self.action in ("list", "retrieve"):
            return [IsManagerOrAdmin()]
        return [IsSystemAdmin()]

    def perform_create(self, serializer):
        user = serializer.save()
        log_audit(
            actor=self.request.user,
            action="USER_CREATED",
            resource_type="User",
            resource_id=user.id,
            summary=f"Created user {user.email} with role {user.role_code}",
            metadata={"email": user.email, "role": user.role_code},
            request=self.request,
        )

    def perform_update(self, serializer):
        user = serializer.save()
        log_audit(
            actor=self.request.user,
            action="USER_UPDATED",
            resource_type="User",
            resource_id=user.id,
            summary=f"Updated user {user.email}",
            metadata={"email": user.email, "role": user.role_code, "is_active": user.is_active},
            request=self.request,
        )

    @action(detail=True, methods=["post"], permission_classes=[IsSystemAdmin])
    def toggle_active(self, request, pk=None):
        user = self.get_object()
        if user.id == request.user.id:
            return Response({"detail": "You cannot deactivate your own account."}, status=status.HTTP_400_BAD_REQUEST)
        user.is_active = not user.is_active
        user.save(update_fields=["is_active"])
        log_audit(
            actor=request.user,
            action="USER_STATUS_CHANGED",
            resource_type="User",
            resource_id=user.id,
            summary=f"{'Activated' if user.is_active else 'Deactivated'} user {user.email}",
            metadata={"is_active": user.is_active},
            request=request,
        )
        return Response(UserSerializer(user).data)


class EngineerViewSet(viewsets.ModelViewSet):
    serializer_class = EngineerDetailSerializer
    http_method_names = ["get", "patch", "head", "options"]
    filterset_fields = ["specialisation", "availability", "on_call"]
    search_fields = ["user__full_name", "user__email", "specialisation"]

    def get_queryset(self):
        return (
            EngineerProfile.objects.select_related("user", "user__department")
            .prefetch_related("engineer_skills__skill")
            .all()
        )

    def get_permissions(self):
        if self.action in ("list", "retrieve", "workload"):
            return [IsEngineerOrAbove()]
        if self.action in ("partial_update", "update"):
            return [IsEngineerOrAbove()]
        return [IsManagerOrAdmin()]

    def partial_update(self, request, *args, **kwargs):
        profile = self.get_object()
        # Engineers can only update their own availability/on_call status; managers/admins can edit all fields
        if request.user.is_engineer and not (request.user.is_admin or request.user.is_manager):
            if profile.user_id != request.user.id:
                return Response({"detail": "Cannot modify another engineer's profile."}, status=status.HTTP_403_FORBIDDEN)
            allowed = {"availability", "on_call"}
            if not set(request.data.keys()).issubset(allowed):
                return Response(
                    {"detail": "Engineers may only update their own availability or on-call status."},
                    status=status.HTTP_403_FORBIDDEN,
                )

        response = super().partial_update(request, *args, **kwargs)
        log_audit(
            actor=request.user,
            action="ENGINEER_PROFILE_UPDATED",
            resource_type="EngineerProfile",
            resource_id=profile.id,
            summary=f"Updated engineer profile for {profile.user.full_name}",
            metadata=dict(request.data),
            request=request,
        )
        return response

    @action(detail=False, methods=["get"], permission_classes=[IsEngineerOrAbove])
    def workload(self, request):
        profiles = self.get_queryset().filter(user__is_active=True)
        data = []
        for p in profiles:
            assigned_tickets = p.user.assigned_tickets.exclude(status__in=["RESOLVED", "CLOSED"])
            counts = assigned_tickets.aggregate(
                total=Count("id"),
                p1=Count("id", filter=Q(priority="P1")),
                p2=Count("id", filter=Q(priority="P2")),
                p3=Count("id", filter=Q(priority="P3")),
                p4=Count("id", filter=Q(priority="P4")),
            )
            data.append(
                {
                    **EngineerDetailSerializer(p).data,
                    "open_ticket_breakdown": counts,
                }
            )
        return Response({"engineers": data})
