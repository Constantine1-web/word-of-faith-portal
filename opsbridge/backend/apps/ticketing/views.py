from django.core.exceptions import PermissionDenied, ValidationError as DjangoValidationError
from django.db.models import Prefetch, Q
from django.http import FileResponse
from django.shortcuts import get_object_or_404
from rest_framework import generics, status, viewsets
from rest_framework.decorators import action
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from apps.accounts.models import Department, User, UserRole
from apps.accounts.permissions import CanAccessTicket, IsEngineerOrAbove, IsManagerOrAdmin, IsSystemAdmin
from apps.assignment.services import AssignmentService
from apps.audit.services import log_audit
from apps.inventory.models import NetworkDevice
from apps.notifications.services import NotificationService
from .models import (
    SLAConfiguration,
    Ticket,
    TicketAttachment,
    TicketCategory,
    TicketComment,
)
from .serializers import (
    SLAConfigurationSerializer,
    TicketAttachmentSerializer,
    TicketCategorySerializer,
    TicketCommentSerializer,
    TicketCreateSerializer,
    TicketDetailSerializer,
    TicketListSerializer,
)
from .services import PriorityEngine, SLAEngine, TicketLifecycleService, ensure_default_sla_configs


class TicketCategoryViewSet(viewsets.ModelViewSet):
    serializer_class = TicketCategorySerializer
    queryset = TicketCategory.objects.select_related("default_required_skill").all()
    pagination_class = None

    def get_permissions(self):
        if self.action in ("list", "retrieve"):
            return [IsAuthenticated()]
        return [IsSystemAdmin()]


class SLAConfigurationViewSet(viewsets.ModelViewSet):
    serializer_class = SLAConfigurationSerializer
    queryset = SLAConfiguration.objects.all()
    pagination_class = None

    def get_queryset(self):
        ensure_default_sla_configs()
        return super().get_queryset()

    def get_permissions(self):
        if self.action in ("list", "retrieve"):
            return [IsAuthenticated()]
        return [IsSystemAdmin()]

    def perform_update(self, serializer):
        obj = serializer.save()
        log_audit(
            actor=self.request.user,
            action="SLA_CONFIG_UPDATED",
            resource_type="SLAConfiguration",
            resource_id=obj.priority,
            summary=f"Updated SLA targets for {obj.priority}",
            metadata={
                "response_target_minutes": obj.response_target_minutes,
                "resolution_target_minutes": obj.resolution_target_minutes,
            },
            request=self.request,
        )


class PriorityPreviewView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        category = TicketCategory.objects.filter(pk=request.data.get("category")).first()
        device = NetworkDevice.objects.filter(pk=request.data.get("affected_device")).first()
        perceived_severity = request.data.get("perceived_severity", Ticket.PerceivedSeverity.MEDIUM)
        business_impact = request.data.get("business_impact", Ticket.BusinessImpact.INDIVIDUAL)
        affected_users_count = int(request.data.get("affected_users_count", 1) or 1)

        priority, rationale = PriorityEngine.calculate(
            category=category,
            device=device,
            perceived_severity=perceived_severity,
            affected_users_count=affected_users_count,
            business_impact=business_impact,
        )
        return Response({"suggested_priority": priority, "rationale": rationale})


class SimilarTicketsView(APIView):
    """Knowledge-base ticket deflection: surfaces past resolved tickets matching keywords/category/device."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        q = (request.query_params.get("q") or "").strip()
        category_id = request.query_params.get("category")
        device_id = request.query_params.get("device")

        qs = Ticket.objects.select_related("category", "affected_device").filter(
            status__in=[Ticket.Status.RESOLVED, Ticket.Status.CLOSED]
        )
        if category_id:
            qs = qs.filter(category_id=category_id)
        if device_id:
            qs = qs.filter(affected_device_id=device_id)
        if q and len(q) >= 3:
            words = [w for w in q.split() if len(w) >= 3][:4]
            if words:
                cond = Q()
                for w in words:
                    cond |= Q(title__icontains=w) | Q(description__icontains=w)
                qs = qs.filter(cond)

        results = []
        for t in qs.order_by("-resolved_at")[:5]:
            last_note = (
                t.status_history.filter(new_status__in=[Ticket.Status.RESOLVED, Ticket.Status.CLOSED])
                .values_list("notes", flat=True)
                .first()
                or ""
            )
            results.append(
                {
                    "id": t.id,
                    "reference": t.reference,
                    "title": t.title,
                    "category_name": t.category.name,
                    "resolution_notes": last_note,
                    "resolved_at": t.resolved_at,
                }
            )
        return Response({"results": results})


class TicketViewSet(viewsets.ModelViewSet):
    filterset_fields = ["status", "priority", "category", "department", "assigned_engineer", "source", "response_breached", "resolution_breached"]
    search_fields = ["reference", "title", "description", "location", "affected_device__name", "affected_device__ip_address"]
    ordering_fields = ["created_at", "updated_at", "priority", "resolution_due_at"]

    def _with_detail_relations(self, qs):
        user = self.request.user
        comments_qs = TicketComment.objects.select_related("author", "author__role")
        if user.role_code == UserRole.Code.EMPLOYEE:
            comments_qs = comments_qs.filter(is_internal=False)
        return qs.prefetch_related(
            Prefetch("comments", queryset=comments_qs),
            "attachments__uploaded_by",
            "status_history__changed_by",
            "assignment_history__previous_engineer",
            "assignment_history__assigned_engineer",
            "assignment_history__assigned_by",
        )

    def _serialize_detail(self, ticket):
        fresh = self._with_detail_relations(
            Ticket.objects.select_related(
                "category", "department", "affected_device", "requester", "assigned_engineer", "incident"
            )
        ).get(pk=ticket.pk)
        return TicketDetailSerializer(fresh, context={"request": self.request}).data

    def get_queryset(self):
        user = self.request.user
        base_qs = Ticket.objects.select_related(
            "category",
            "department",
            "affected_device",
            "requester",
            "assigned_engineer",
            "incident",
        )
        if user.is_admin or user.role_code == UserRole.Code.IT_MANAGER:
            qs = base_qs
        elif user.role_code == UserRole.Code.ENGINEER:
            qs = base_qs.filter(Q(assigned_engineer=user) | Q(assigned_engineer__isnull=True))
        else:
            qs = base_qs.filter(requester=user)

        if self.action == "retrieve":
            qs = self._with_detail_relations(qs)
        return qs

    def get_serializer_class(self):
        if self.action == "create":
            return TicketCreateSerializer
        if self.action == "retrieve":
            return TicketDetailSerializer
        return TicketListSerializer

    def get_permissions(self):
        if self.action in ("create", "list", "retrieve", "comments", "attachments"):
            return [IsAuthenticated(), CanAccessTicket()]
        if self.action in ("transition",):
            return [IsAuthenticated(), CanAccessTicket()]
        if self.action in ("assign", "override_priority", "escalate", "auto_assign"):
            return [IsManagerOrAdmin()]
        return [IsManagerOrAdmin()]

    def create(self, request, *args, **kwargs):
        serializer = TicketCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        category = get_object_or_404(TicketCategory, pk=data["category"])
        department = Department.objects.filter(pk=data.get("department")).first() if data.get("department") else None
        device = NetworkDevice.objects.filter(pk=data.get("affected_device")).first() if data.get("affected_device") else None

        ticket = TicketLifecycleService.create_ticket(
            title=data["title"],
            description=data["description"],
            category=category,
            requester=request.user,
            department=department,
            affected_device=device,
            location=data.get("location", ""),
            contact_info=data.get("contact_info", ""),
            perceived_severity=data["perceived_severity"],
            affected_users_count=data["affected_users_count"],
            business_impact=data["business_impact"],
            source=Ticket.Source.USER_PORTAL,
            auto_assign=True,
            request=request,
        )
        return Response(self._serialize_detail(ticket), status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"])
    def transition(self, request, pk=None):
        ticket = self.get_object()
        new_status = request.data.get("status")
        notes = request.data.get("notes", "")
        if not new_status:
            return Response({"detail": "status is required."}, status=status.HTTP_400_BAD_REQUEST)

        updated = TicketLifecycleService.transition_status(
            ticket=ticket,
            new_status=new_status,
            actor=request.user,
            notes=notes,
            request=request,
        )
        return Response(self._serialize_detail(updated))

    @action(detail=True, methods=["post"])
    def assign(self, request, pk=None):
        ticket = self.get_object()
        engineer_id = request.data.get("engineer_id")
        reason = request.data.get("reason", "Manual manager assignment")
        if not engineer_id:
            return Response({"detail": "engineer_id is required."}, status=status.HTTP_400_BAD_REQUEST)
        engineer = get_object_or_404(User, pk=engineer_id, role__code=UserRole.Code.ENGINEER, is_active=True)
        updated = AssignmentService.manual_assign_ticket(
            ticket=ticket,
            engineer_user=engineer,
            assigned_by=request.user,
            reason=reason,
            request=request,
        )
        return Response(self._serialize_detail(updated))

    @action(detail=True, methods=["post"])
    def auto_assign(self, request, pk=None):
        ticket = self.get_object()
        AssignmentService.auto_assign_ticket(ticket, actor=request.user)
        return Response(self._serialize_detail(ticket))

    @action(detail=True, methods=["post"])
    def override_priority(self, request, pk=None):
        ticket = self.get_object()
        new_priority = request.data.get("priority")
        reason = request.data.get("reason", "").strip()
        if new_priority not in dict(Ticket.Priority.choices):
            return Response({"detail": "Invalid priority."}, status=status.HTTP_400_BAD_REQUEST)

        old_priority = ticket.priority
        ticket.priority = new_priority
        ticket.priority_overridden = True
        if reason:
            ticket.priority_rationale = f"Overridden {old_priority} -> {new_priority} by {request.user.full_name}: {reason}"
        SLAEngine.recalculate_on_priority_change(ticket)
        ticket.save()

        log_audit(
            actor=request.user,
            action="TICKET_PRIORITY_OVERRIDDEN",
            resource_type="Ticket",
            resource_id=ticket.reference,
            summary=f"Priority changed {old_priority} -> {new_priority} on {ticket.reference}",
            metadata={"old_priority": old_priority, "new_priority": new_priority, "reason": reason},
            request=request,
        )
        if ticket.assigned_engineer and ticket.assigned_engineer.is_active:
            NotificationService.notify(
                event_type="TICKET_PRIORITY_CHANGED",
                recipients=[ticket.assigned_engineer],
                title=f"Priority Changed on {ticket.reference}",
                message=f"Ticket {ticket.reference} priority updated from {old_priority} to {new_priority}.",
                severity="WARNING" if new_priority == "P1" else "INFO",
                related_ticket=ticket,
            )
        return Response(self._serialize_detail(ticket))

    @action(detail=True, methods=["post"])
    def escalate(self, request, pk=None):
        ticket = self.get_object()
        reason = request.data.get("reason", "Escalated by IT Manager")
        old_priority = ticket.priority
        if ticket.priority != Ticket.Priority.P1:
            ticket.priority = Ticket.Priority.P1
            ticket.priority_overridden = True
            SLAEngine.recalculate_on_priority_change(ticket)
            ticket.save()
        TicketComment.objects.create(
            ticket=ticket,
            author=request.user,
            body=f"[ESCALATED] {reason}",
            is_internal=True,
        )
        log_audit(
            actor=request.user,
            action="TICKET_ESCALATED",
            resource_type="Ticket",
            resource_id=ticket.reference,
            summary=f"Escalated {ticket.reference} ({old_priority} -> {ticket.priority})",
            metadata={"reason": reason},
            request=request,
        )
        recipients = list(
            User.objects.filter(role__code__in=[UserRole.Code.IT_MANAGER, UserRole.Code.ADMIN], is_active=True)
        )
        if ticket.assigned_engineer:
            recipients.append(ticket.assigned_engineer)
        NotificationService.notify(
            event_type="TICKET_PRIORITY_CHANGED",
            recipients=list(set(recipients)),
            title=f"Ticket Escalated: {ticket.reference}",
            message=f"{ticket.reference} escalated to {ticket.priority}: {reason}",
            severity="CRITICAL",
            related_ticket=ticket,
        )
        return Response(self._serialize_detail(ticket))

    @action(detail=True, methods=["post"])
    def comments(self, request, pk=None):
        ticket = self.get_object()
        body = (request.data.get("body") or "").strip()
        if not body:
            return Response({"detail": "Comment body cannot be empty."}, status=status.HTTP_400_BAD_REQUEST)

        is_internal = bool(request.data.get("is_internal", False))
        if is_internal and request.user.role_code == UserRole.Code.EMPLOYEE:
            raise PermissionDenied("Employees cannot post internal notes.")

        comment = TicketComment.objects.create(
            ticket=ticket,
            author=request.user,
            body=body,
            is_internal=is_internal,
        )

        # Record first response when support staff leaves a public comment
        if not is_internal and (request.user.is_engineer or request.user.is_manager or request.user.is_admin):
            if ticket.first_response_at is None:
                from django.utils import timezone
                now = timezone.now()
                ticket.first_response_at = now
                if ticket.response_due_at and now > ticket.response_due_at:
                    ticket.response_breached = True
                ticket.save(update_fields=["first_response_at", "response_breached", "updated_at"])

            if ticket.requester and ticket.requester_id != request.user.id:
                NotificationService.notify(
                    event_type="NEW_ENGINEER_COMMENT",
                    recipients=[ticket.requester],
                    title=f"New Update on {ticket.reference}",
                    message=f"{request.user.full_name} commented on {ticket.reference}.",
                    severity="INFO",
                    related_ticket=ticket,
                )
        elif request.user.role_code == UserRole.Code.EMPLOYEE and ticket.assigned_engineer:
            NotificationService.notify(
                event_type="NEW_ENGINEER_COMMENT",
                recipients=[ticket.assigned_engineer],
                title=f"Requester Replied on {ticket.reference}",
                message=f"{request.user.full_name} replied on {ticket.reference}.",
                severity="INFO",
                related_ticket=ticket,
            )

        return Response(TicketCommentSerializer(comment).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"], parser_classes=[MultiPartParser, FormParser, JSONParser])
    def attachments(self, request, pk=None):
        ticket = self.get_object()
        uploaded = request.FILES.get("file")
        if not uploaded:
            return Response({"detail": "No file provided."}, status=status.HTTP_400_BAD_REQUEST)
        att = TicketLifecycleService.validate_and_save_attachment(ticket, uploaded, request.user)
        return Response(TicketAttachmentSerializer(att).data, status=status.HTTP_201_CREATED)


class TicketAttachmentDownloadView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, ticket_id: int, attachment_id: int):
        ticket = get_object_or_404(Ticket, pk=ticket_id)
        perm = CanAccessTicket()
        if not perm.has_object_permission(request, self, ticket):
            raise PermissionDenied("You do not have permission to download this attachment.")

        att = get_object_or_404(TicketAttachment, pk=attachment_id, ticket=ticket)
        try:
            file_handle = att.file.open("rb")
        except FileNotFoundError:
            return Response({"detail": "Attachment file not found in storage."}, status=status.HTTP_404_NOT_FOUND)
        response = FileResponse(file_handle, as_attachment=True, filename=att.original_filename)
        response["X-Content-Type-Options"] = "nosniff"
        response["Content-Security-Policy"] = "default-src 'none'"
        return response
