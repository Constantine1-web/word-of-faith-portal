from django.utils import timezone
from rest_framework import serializers
from apps.accounts.models import UserRole
from .models import (
    SLAConfiguration,
    Ticket,
    TicketAssignmentHistory,
    TicketAttachment,
    TicketCategory,
    TicketComment,
    TicketStatusHistory,
)


class TicketCategorySerializer(serializers.ModelSerializer):
    required_skill_name = serializers.CharField(source="default_required_skill.name", read_only=True, default=None)

    class Meta:
        model = TicketCategory
        fields = ["id", "name", "slug", "default_required_skill", "required_skill_name", "base_priority_score"]


class SLAConfigurationSerializer(serializers.ModelSerializer):
    class Meta:
        model = SLAConfiguration
        fields = ["id", "priority", "name", "response_target_minutes", "resolution_target_minutes", "warning_threshold_pct", "updated_at"]


class TicketCommentSerializer(serializers.ModelSerializer):
    author_name = serializers.CharField(source="author.full_name", read_only=True, default="System")
    author_role = serializers.CharField(source="author.role.code", read_only=True, default="")

    class Meta:
        model = TicketComment
        fields = ["id", "author", "author_name", "author_role", "body", "is_internal", "created_at"]
        read_only_fields = ["author"]


class TicketAttachmentSerializer(serializers.ModelSerializer):
    uploaded_by_name = serializers.CharField(source="uploaded_by.full_name", read_only=True, default=None)

    class Meta:
        model = TicketAttachment
        fields = ["id", "original_filename", "content_type", "file_size", "uploaded_by_name", "uploaded_at"]


class TicketStatusHistorySerializer(serializers.ModelSerializer):
    changed_by_name = serializers.CharField(source="changed_by.full_name", read_only=True, default="System")

    class Meta:
        model = TicketStatusHistory
        fields = ["id", "previous_status", "new_status", "notes", "changed_by_name", "changed_at"]


class TicketAssignmentHistorySerializer(serializers.ModelSerializer):
    previous_engineer_name = serializers.CharField(source="previous_engineer.full_name", read_only=True, default=None)
    assigned_engineer_name = serializers.CharField(source="assigned_engineer.full_name", read_only=True, default=None)
    assigned_by_name = serializers.CharField(source="assigned_by.full_name", read_only=True, default="Automation Engine")

    class Meta:
        model = TicketAssignmentHistory
        fields = [
            "id",
            "previous_engineer_name",
            "assigned_engineer_name",
            "assigned_by_name",
            "is_automatic",
            "assignment_reason",
            "score_breakdown",
            "assigned_at",
        ]


def _sla_remaining_seconds(due_at, resolved_at):
    if not due_at or resolved_at:
        return None
    return int((due_at - timezone.now()).total_seconds())


class TicketListSerializer(serializers.ModelSerializer):
    category_name = serializers.CharField(source="category.name", read_only=True)
    department_name = serializers.CharField(source="department.name", read_only=True, default=None)
    device_name = serializers.CharField(source="affected_device.name", read_only=True, default=None)
    device_ip = serializers.CharField(source="affected_device.ip_address", read_only=True, default=None)
    requester_name = serializers.CharField(source="requester.full_name", read_only=True, default="Monitoring Engine")
    assigned_engineer_name = serializers.CharField(source="assigned_engineer.full_name", read_only=True, default=None)
    resolution_remaining_seconds = serializers.SerializerMethodField()

    class Meta:
        model = Ticket
        fields = [
            "id",
            "reference",
            "title",
            "category",
            "category_name",
            "department",
            "department_name",
            "affected_device",
            "device_name",
            "device_ip",
            "requester",
            "requester_name",
            "assigned_engineer",
            "assigned_engineer_name",
            "priority",
            "suggested_priority",
            "priority_overridden",
            "status",
            "source",
            "assignment_attention_required",
            "escalation_level",
            "response_due_at",
            "resolution_due_at",
            "response_breached",
            "resolution_breached",
            "sla_paused_at",
            "resolution_remaining_seconds",
            "created_at",
            "updated_at",
        ]

    def get_resolution_remaining_seconds(self, obj):
        return _sla_remaining_seconds(obj.resolution_due_at, obj.resolved_at)


class TicketDetailSerializer(TicketListSerializer):
    comments = serializers.SerializerMethodField()
    attachments = TicketAttachmentSerializer(many=True, read_only=True)
    status_history = TicketStatusHistorySerializer(many=True, read_only=True)
    assignment_history = TicketAssignmentHistorySerializer(many=True, read_only=True)
    correlated_incident_id = serializers.IntegerField(source="incident.id", read_only=True, default=None)
    correlated_incident_status = serializers.CharField(source="incident.status", read_only=True, default=None)

    class Meta(TicketListSerializer.Meta):
        fields = TicketListSerializer.Meta.fields + [
            "description",
            "location",
            "contact_info",
            "perceived_severity",
            "affected_users_count",
            "business_impact",
            "priority_rationale",
            "first_response_at",
            "response_warning_sent",
            "resolution_warning_sent",
            "resolved_at",
            "closed_at",
            "paused_business_minutes",
            "correlated_incident_id",
            "correlated_incident_status",
            "comments",
            "attachments",
            "status_history",
            "assignment_history",
        ]

    def get_comments(self, obj):
        request = self.context.get("request")
        is_employee = bool(request and request.user.is_authenticated and request.user.role_code == UserRole.Code.EMPLOYEE)
        prefetched = getattr(obj, "_prefetched_objects_cache", {}).get("comments")
        if prefetched is not None:
            items = [c for c in prefetched if not (is_employee and c.is_internal)]
            return TicketCommentSerializer(items, many=True).data
        qs = obj.comments.select_related("author", "author__role").all()
        if is_employee:
            qs = qs.filter(is_internal=False)
        return TicketCommentSerializer(qs, many=True).data


class TicketCreateSerializer(serializers.Serializer):
    title = serializers.CharField(max_length=200)
    description = serializers.CharField()
    category = serializers.IntegerField()
    department = serializers.IntegerField(required=False, allow_null=True)
    affected_device = serializers.IntegerField(required=False, allow_null=True)
    location = serializers.CharField(max_length=150, required=False, allow_blank=True, default="")
    contact_info = serializers.CharField(max_length=150, required=False, allow_blank=True, default="")
    perceived_severity = serializers.ChoiceField(
        choices=Ticket.PerceivedSeverity.choices, default=Ticket.PerceivedSeverity.MEDIUM
    )
    affected_users_count = serializers.IntegerField(min_value=1, max_value=10000, default=1)
    business_impact = serializers.ChoiceField(
        choices=Ticket.BusinessImpact.choices, default=Ticket.BusinessImpact.INDIVIDUAL
    )
