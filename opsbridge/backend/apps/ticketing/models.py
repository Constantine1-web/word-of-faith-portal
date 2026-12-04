import os
import uuid
from django.conf import settings
from django.db import models
from apps.accounts.models import Department, Skill, User
from apps.inventory.models import NetworkDevice


def attachment_upload_path(instance, filename: str) -> str:
    ext = os.path.splitext(filename)[1].lower()
    return f"attachments/{uuid.uuid4().hex}{ext}"


class TicketSequence(models.Model):
    year = models.PositiveSmallIntegerField(primary_key=True)
    last_value = models.PositiveIntegerField(default=0)

    def __str__(self) -> str:
        return f"{self.year}: {self.last_value}"


class TicketCategory(models.Model):
    name = models.CharField(max_length=100, unique=True)
    slug = models.SlugField(max_length=100, unique=True)
    default_required_skill = models.ForeignKey(
        Skill,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="ticket_categories",
    )
    base_priority_score = models.PositiveSmallIntegerField(default=1)

    class Meta:
        ordering = ["name"]
        verbose_name_plural = "Ticket categories"

    def __str__(self) -> str:
        return self.name


class SLAConfiguration(models.Model):
    class Priority(models.TextChoices):
        P1 = "P1", "P1 - Critical"
        P2 = "P2", "P2 - High"
        P3 = "P3", "P3 - Medium"
        P4 = "P4", "P4 - Low"

    priority = models.CharField(max_length=4, unique=True, choices=Priority.choices)
    name = models.CharField(max_length=80)
    response_target_minutes = models.PositiveIntegerField()
    resolution_target_minutes = models.PositiveIntegerField()
    warning_threshold_pct = models.PositiveSmallIntegerField(default=75)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["priority"]

    def __str__(self) -> str:
        return f"{self.priority} (Resp: {self.response_target_minutes}m, Res: {self.resolution_target_minutes}m)"


class Ticket(models.Model):
    class Priority(models.TextChoices):
        P1 = "P1", "P1 - Critical"
        P2 = "P2", "P2 - High"
        P3 = "P3", "P3 - Medium"
        P4 = "P4", "P4 - Low"

    class Status(models.TextChoices):
        OPEN = "OPEN", "Open"
        ACKNOWLEDGED = "ACKNOWLEDGED", "Acknowledged"
        ASSIGNED = "ASSIGNED", "Assigned"
        IN_PROGRESS = "IN_PROGRESS", "In Progress"
        PENDING_USER = "PENDING_USER", "Pending User"
        PENDING_EXTERNAL = "PENDING_EXTERNAL", "Pending External Support"
        RESOLVED = "RESOLVED", "Resolved"
        CLOSED = "CLOSED", "Closed"
        REOPENED = "REOPENED", "Reopened"

    class PerceivedSeverity(models.TextChoices):
        LOW = "LOW", "Low"
        MEDIUM = "MEDIUM", "Medium"
        HIGH = "HIGH", "High"
        CRITICAL = "CRITICAL", "Critical"

    class BusinessImpact(models.TextChoices):
        INDIVIDUAL = "INDIVIDUAL", "Individual User"
        TEAM = "TEAM", "Small Team"
        DEPARTMENT = "DEPARTMENT", "Entire Department"
        ORGANIZATION = "ORGANIZATION", "Organization-Wide"

    class Source(models.TextChoices):
        USER_PORTAL = "USER_PORTAL", "Employee Portal"
        MONITORING_AUTO = "MONITORING_AUTO", "Automated Monitoring"

    reference = models.CharField(max_length=24, unique=True, db_index=True)
    title = models.CharField(max_length=200)
    description = models.TextField()
    category = models.ForeignKey(TicketCategory, on_delete=models.PROTECT, related_name="tickets")
    department = models.ForeignKey(
        Department, on_delete=models.SET_NULL, null=True, blank=True, related_name="tickets"
    )
    affected_device = models.ForeignKey(
        NetworkDevice, on_delete=models.SET_NULL, null=True, blank=True, related_name="tickets"
    )
    location = models.CharField(max_length=150, blank=True, default="")
    contact_info = models.CharField(max_length=150, blank=True, default="")

    requester = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="submitted_tickets",
    )
    assigned_engineer = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="assigned_tickets",
    )

    perceived_severity = models.CharField(
        max_length=20, choices=PerceivedSeverity.choices, default=PerceivedSeverity.MEDIUM
    )
    affected_users_count = models.PositiveIntegerField(default=1)
    business_impact = models.CharField(
        max_length=20, choices=BusinessImpact.choices, default=BusinessImpact.INDIVIDUAL
    )

    suggested_priority = models.CharField(max_length=4, choices=Priority.choices, default=Priority.P3)
    priority = models.CharField(max_length=4, choices=Priority.choices, default=Priority.P3, db_index=True)
    priority_overridden = models.BooleanField(default=False)
    priority_rationale = models.TextField(blank=True, default="")

    status = models.CharField(max_length=24, choices=Status.choices, default=Status.OPEN, db_index=True)
    source = models.CharField(max_length=24, choices=Source.choices, default=Source.USER_PORTAL)
    assignment_attention_required = models.BooleanField(default=False)
    escalation_level = models.PositiveSmallIntegerField(default=0)

    # SLA tracking fields
    first_response_at = models.DateTimeField(null=True, blank=True)
    response_due_at = models.DateTimeField(null=True, blank=True, db_index=True)
    response_warning_at = models.DateTimeField(null=True, blank=True, db_index=True)
    response_warning_sent = models.BooleanField(default=False)
    response_breached = models.BooleanField(default=False, db_index=True)

    resolved_at = models.DateTimeField(null=True, blank=True)
    closed_at = models.DateTimeField(null=True, blank=True)
    resolution_due_at = models.DateTimeField(null=True, blank=True, db_index=True)
    resolution_warning_at = models.DateTimeField(null=True, blank=True, db_index=True)
    resolution_warning_sent = models.BooleanField(default=False)
    resolution_breached = models.BooleanField(default=False, db_index=True)

    sla_paused_at = models.DateTimeField(null=True, blank=True)
    paused_business_minutes = models.PositiveIntegerField(default=0)
    remaining_response_minutes = models.IntegerField(null=True, blank=True)
    remaining_resolution_minutes = models.IntegerField(null=True, blank=True)

    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["status", "priority"]),
            models.Index(fields=["assigned_engineer", "status"]),
            models.Index(fields=["sla_paused_at", "status"]),
            models.Index(fields=["requester", "-created_at"], name="ticket_req_created_idx"),
            models.Index(fields=["resolved_at"], name="ticket_resolved_at_idx"),
        ]

    def __str__(self) -> str:
        return f"{self.reference} [{self.priority}] {self.title}"


class TicketComment(models.Model):
    ticket = models.ForeignKey(Ticket, on_delete=models.CASCADE, related_name="comments")
    author = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="ticket_comments")
    body = models.TextField()
    is_internal = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at", "id"]


class TicketAttachment(models.Model):
    ticket = models.ForeignKey(Ticket, on_delete=models.CASCADE, related_name="attachments")
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True)
    file = models.FileField(upload_to=attachment_upload_path)
    original_filename = models.CharField(max_length=255)
    content_type = models.CharField(max_length=120, blank=True, default="application/octet-stream")
    file_size = models.PositiveIntegerField(default=0)
    uploaded_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-uploaded_at"]


class TicketStatusHistory(models.Model):
    ticket = models.ForeignKey(Ticket, on_delete=models.CASCADE, related_name="status_history")
    changed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True)
    previous_status = models.CharField(max_length=24, blank=True, default="")
    new_status = models.CharField(max_length=24)
    notes = models.TextField(blank=True, default="")
    changed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-changed_at", "-id"]


class TicketAssignmentHistory(models.Model):
    ticket = models.ForeignKey(Ticket, on_delete=models.CASCADE, related_name="assignment_history")
    previous_engineer = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    assigned_engineer = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    assigned_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="+"
    )
    is_automatic = models.BooleanField(default=False)
    assignment_reason = models.TextField(blank=True, default="")
    score_breakdown = models.JSONField(default=dict, blank=True)
    assigned_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-assigned_at", "-id"]
