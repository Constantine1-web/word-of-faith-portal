import os
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo
from django.conf import settings
from django.core.exceptions import PermissionDenied, ValidationError
from django.db import IntegrityError, OperationalError, transaction
from django.utils import timezone
from apps.accounts.models import EngineerProfile, User, UserRole
from apps.audit.realtime import broadcast_noc_event
from apps.audit.services import get_setting, log_audit
from apps.inventory.models import NetworkDevice
from .models import (
    SLAConfiguration,
    Ticket,
    TicketAttachment,
    TicketComment,
    TicketSequence,
    TicketStatusHistory,
)

DEFAULT_SLA_TARGETS = {
    "P1": ("P1 - Critical", 15, 240, 75),
    "P2": ("P2 - High", 30, 480, 75),
    "P3": ("P3 - Medium", 240, 1080, 75),
    "P4": ("P4 - Low", 540, 2700, 75),
}

PAUSED_STATUSES = {Ticket.Status.PENDING_USER, Ticket.Status.PENDING_EXTERNAL}
TERMINAL_STATUSES = {Ticket.Status.RESOLVED, Ticket.Status.CLOSED}

ALLOWED_TRANSITIONS: dict[str, set[str]] = {
    Ticket.Status.OPEN: {
        Ticket.Status.ACKNOWLEDGED,
        Ticket.Status.ASSIGNED,
        Ticket.Status.IN_PROGRESS,
        Ticket.Status.PENDING_USER,
        Ticket.Status.PENDING_EXTERNAL,
        Ticket.Status.RESOLVED,
    },
    Ticket.Status.ASSIGNED: {
        Ticket.Status.OPEN,
        Ticket.Status.ACKNOWLEDGED,
        Ticket.Status.IN_PROGRESS,
        Ticket.Status.PENDING_USER,
        Ticket.Status.PENDING_EXTERNAL,
        Ticket.Status.RESOLVED,
    },
    Ticket.Status.ACKNOWLEDGED: {
        Ticket.Status.ASSIGNED,
        Ticket.Status.IN_PROGRESS,
        Ticket.Status.PENDING_USER,
        Ticket.Status.PENDING_EXTERNAL,
        Ticket.Status.RESOLVED,
    },
    Ticket.Status.IN_PROGRESS: {
        Ticket.Status.PENDING_USER,
        Ticket.Status.PENDING_EXTERNAL,
        Ticket.Status.RESOLVED,
    },
    Ticket.Status.PENDING_USER: {
        Ticket.Status.IN_PROGRESS,
        Ticket.Status.RESOLVED,
    },
    Ticket.Status.PENDING_EXTERNAL: {
        Ticket.Status.IN_PROGRESS,
        Ticket.Status.RESOLVED,
    },
    Ticket.Status.RESOLVED: {
        Ticket.Status.CLOSED,
        Ticket.Status.REOPENED,
    },
    Ticket.Status.CLOSED: {
        Ticket.Status.REOPENED,
    },
    Ticket.Status.REOPENED: {
        Ticket.Status.ASSIGNED,
        Ticket.Status.IN_PROGRESS,
        Ticket.Status.RESOLVED,
    },
}


def ensure_default_sla_configs() -> None:
    for prio, (name, resp_m, res_m, warn_pct) in DEFAULT_SLA_TARGETS.items():
        SLAConfiguration.objects.get_or_create(
            priority=prio,
            defaults={
                "name": name,
                "response_target_minutes": resp_m,
                "resolution_target_minutes": res_m,
                "warning_threshold_pct": warn_pct,
            },
        )


def generate_ticket_reference() -> str:
    year = timezone.now().year
    for attempt in range(5):
        try:
            with transaction.atomic():
                seq, _ = TicketSequence.objects.get_or_create(year=year, defaults={"last_value": 0})
                seq = TicketSequence.objects.select_for_update().get(year=year)
                seq.last_value += 1
                seq.save(update_fields=["last_value"])
                return f"OPS-{year}-{seq.last_value:05d}"
        except (IntegrityError, OperationalError):
            if attempt == 4:
                raise
    raise RuntimeError("Failed to generate ticket reference.")


class PriorityEngine:
    """Rule-based priority classifier that prevents blind trust of user-submitted severity."""

    @staticmethod
    def calculate(
        *,
        category=None,
        device: NetworkDevice | None = None,
        perceived_severity: str = Ticket.PerceivedSeverity.MEDIUM,
        affected_users_count: int = 1,
        business_impact: str = Ticket.BusinessImpact.INDIVIDUAL,
        is_monitoring_incident: bool = False,
        device_condition: str | None = None,
    ) -> tuple[str, str]:
        reasons: list[str] = []
        score = 0

        # 1. Business impact & affected users
        impact_scores = {
            Ticket.BusinessImpact.ORGANIZATION: 45,
            Ticket.BusinessImpact.DEPARTMENT: 28,
            Ticket.BusinessImpact.TEAM: 14,
            Ticket.BusinessImpact.INDIVIDUAL: 4,
        }
        score += impact_scores.get(business_impact, 4)
        reasons.append(f"impact={business_impact}")

        if affected_users_count >= 50:
            score += 30
            reasons.append(f"affected_users={affected_users_count}(+30)")
        elif affected_users_count >= 10:
            score += 18
            reasons.append(f"affected_users={affected_users_count}(+18)")
        elif affected_users_count >= 3:
            score += 8
            reasons.append(f"affected_users={affected_users_count}(+8)")

        # 2. Device criticality & monitoring state
        if device is not None:
            crit_scores = {
                NetworkDevice.Criticality.CRITICAL: 35,
                NetworkDevice.Criticality.HIGH: 22,
                NetworkDevice.Criticality.MEDIUM: 10,
                NetworkDevice.Criticality.LOW: 3,
            }
            score += crit_scores.get(device.criticality, 10)
            reasons.append(f"device={device.name}[{device.criticality}]")

            if device.status == NetworkDevice.Status.OFFLINE or device_condition == "OFFLINE":
                score += 20
                reasons.append("device_offline(+20)")
            elif device.status == NetworkDevice.Status.DEGRADED or device_condition == "DEGRADED":
                score += 10
                reasons.append("device_degraded(+10)")

        # 3. Category weight
        if category is not None:
            score += int(category.base_priority_score) * 4
            reasons.append(f"category={category.name}")

        # 4. Monitoring evidence bonus
        if is_monitoring_incident:
            score += 15
            reasons.append("monitoring_confirmed(+15)")

        # 5. User-perceived severity (bounded influence so requester cannot spoof P1 alone)
        sev_scores = {
            Ticket.PerceivedSeverity.CRITICAL: 10,
            Ticket.PerceivedSeverity.HIGH: 7,
            Ticket.PerceivedSeverity.MEDIUM: 4,
            Ticket.PerceivedSeverity.LOW: 0,
        }
        score += sev_scores.get(perceived_severity, 4)
        reasons.append(f"requester_severity={perceived_severity}")

        # Hard infrastructure overrides for critical core outages
        if (
            is_monitoring_incident
            and device is not None
            and device.criticality == NetworkDevice.Criticality.CRITICAL
            and device_condition in ("OFFLINE", "TCP_DOWN")
        ):
            priority = Ticket.Priority.P1
        elif score >= 75:
            priority = Ticket.Priority.P1
        elif score >= 48:
            priority = Ticket.Priority.P2
        elif score >= 22:
            priority = Ticket.Priority.P3
        else:
            priority = Ticket.Priority.P4

        return priority, f"Suggested {priority} (score={score}; " + ", ".join(reasons) + ")"


class SLAEngine:
    """Business-hours-aware SLA calculation, pause/resume, and deadline scanning."""

    @staticmethod
    def get_schedule() -> dict:
        tz_name = get_setting("business_timezone", "UTC") or "UTC"
        try:
            tz = ZoneInfo(tz_name)
        except Exception:
            tz = ZoneInfo("UTC")

        start_str = get_setting("business_hours_start", "08:00") or "08:00"
        end_str = get_setting("business_hours_end", "17:00") or "17:00"
        sh, sm = [int(x) for x in start_str.split(":")]
        eh, em = [int(x) for x in end_str.split(":")]
        working_days = set(get_setting("working_days", [0, 1, 2, 3, 4]) or [0, 1, 2, 3, 4])

        return {
            "tz": tz,
            "open_time": time(sh, sm),
            "close_time": time(eh, em),
            "working_days": working_days,
        }

    @classmethod
    def add_business_minutes(cls, start_utc: datetime, minutes: int, schedule: dict | None = None) -> datetime:
        if minutes <= 0:
            return start_utc
        sched = schedule or cls.get_schedule()
        tz = sched["tz"]
        open_t = sched["open_time"]
        close_t = sched["close_time"]
        working_days = sched["working_days"]
        if not working_days:
            working_days = {0, 1, 2, 3, 4}

        current = start_utc.astimezone(tz)
        remaining = int(minutes)
        safety_days = 0

        while remaining > 0 and safety_days < 365:
            safety_days += 1
            if current.weekday() not in working_days:
                next_day = current.date() + timedelta(days=1)
                current = datetime.combine(next_day, open_t, tzinfo=tz)
                continue

            day_open = datetime.combine(current.date(), open_t, tzinfo=tz)
            day_close = datetime.combine(current.date(), close_t, tzinfo=tz)
            if day_close <= day_open:
                day_close = day_open + timedelta(hours=9)

            if current < day_open:
                current = day_open
            if current >= day_close:
                next_day = current.date() + timedelta(days=1)
                current = datetime.combine(next_day, open_t, tzinfo=tz)
                continue

            avail_minutes = int((day_close - current).total_seconds() // 60)
            if remaining <= avail_minutes:
                current = current + timedelta(minutes=remaining)
                remaining = 0
            else:
                remaining -= avail_minutes
                next_day = current.date() + timedelta(days=1)
                current = datetime.combine(next_day, open_t, tzinfo=tz)

        return current.astimezone(ZoneInfo("UTC"))

    @classmethod
    def business_minutes_between(cls, start_utc: datetime, end_utc: datetime, schedule: dict | None = None) -> int:
        if end_utc <= start_utc:
            return 0
        sched = schedule or cls.get_schedule()
        tz = sched["tz"]
        open_t = sched["open_time"]
        close_t = sched["close_time"]
        working_days = sched["working_days"] or {0, 1, 2, 3, 4}

        cur = start_utc.astimezone(tz)
        end_local = end_utc.astimezone(tz)
        total = 0
        day_date = cur.date()
        end_date = end_local.date()

        while day_date <= end_date:
            if day_date.weekday() in working_days:
                win_start = datetime.combine(day_date, open_t, tzinfo=tz)
                win_end = datetime.combine(day_date, close_t, tzinfo=tz)
                if win_end > win_start:
                    seg_start = max(cur, win_start)
                    seg_end = min(end_local, win_end)
                    if seg_end > seg_start:
                        total += int((seg_end - seg_start).total_seconds() // 60)
            day_date += timedelta(days=1)
        return total

    @classmethod
    def get_sla_config(cls, priority: str) -> SLAConfiguration:
        ensure_default_sla_configs()
        return SLAConfiguration.objects.get(priority=priority)

    @classmethod
    def initialize_sla(cls, ticket: Ticket, base_time: datetime | None = None) -> None:
        cfg = cls.get_sla_config(ticket.priority)
        sched = cls.get_schedule()
        start = base_time or ticket.created_at or timezone.now()

        resp_mins = cfg.response_target_minutes
        res_mins = cfg.resolution_target_minutes
        warn_ratio = max(1, min(99, cfg.warning_threshold_pct)) / 100.0

        ticket.response_due_at = cls.add_business_minutes(start, resp_mins, sched)
        ticket.response_warning_at = cls.add_business_minutes(start, max(1, int(resp_mins * warn_ratio)), sched)
        ticket.resolution_due_at = cls.add_business_minutes(start, res_mins, sched)
        ticket.resolution_warning_at = cls.add_business_minutes(start, max(1, int(res_mins * warn_ratio)), sched)

    @classmethod
    def pause_sla(cls, ticket: Ticket, now: datetime | None = None) -> None:
        if ticket.sla_paused_at is not None:
            return
        now = now or timezone.now()
        ticket.sla_paused_at = now
        if ticket.first_response_at is None and ticket.response_due_at is not None:
            ticket.remaining_response_minutes = cls.business_minutes_between(now, ticket.response_due_at)
        if ticket.resolved_at is None and ticket.resolution_due_at is not None:
            ticket.remaining_resolution_minutes = cls.business_minutes_between(now, ticket.resolution_due_at)

    @classmethod
    def resume_sla(cls, ticket: Ticket, now: datetime | None = None) -> None:
        if ticket.sla_paused_at is None:
            return
        now = now or timezone.now()
        sched = cls.get_schedule()
        paused_biz = cls.business_minutes_between(ticket.sla_paused_at, now, sched)
        ticket.paused_business_minutes += paused_biz
        cfg = cls.get_sla_config(ticket.priority)
        warn_ratio = max(1, min(99, cfg.warning_threshold_pct)) / 100.0

        if ticket.first_response_at is None and ticket.remaining_response_minutes is not None:
            rem = max(0, ticket.remaining_response_minutes)
            ticket.response_due_at = cls.add_business_minutes(now, rem, sched)
            ticket.response_warning_at = cls.add_business_minutes(now, max(0, int(rem * warn_ratio)), sched)

        if ticket.resolved_at is None and ticket.remaining_resolution_minutes is not None:
            rem = max(0, ticket.remaining_resolution_minutes)
            ticket.resolution_due_at = cls.add_business_minutes(now, rem, sched)
            ticket.resolution_warning_at = cls.add_business_minutes(now, max(0, int(rem * warn_ratio)), sched)

        ticket.sla_paused_at = None
        ticket.remaining_response_minutes = None
        ticket.remaining_resolution_minutes = None

    @classmethod
    def recalculate_on_priority_change(cls, ticket: Ticket) -> None:
        cfg = cls.get_sla_config(ticket.priority)
        sched = cls.get_schedule()
        warn_ratio = max(1, min(99, cfg.warning_threshold_pct)) / 100.0
        extra_pause = ticket.paused_business_minutes

        if ticket.first_response_at is None:
            ticket.response_due_at = cls.add_business_minutes(
                ticket.created_at, cfg.response_target_minutes + extra_pause, sched
            )
            ticket.response_warning_at = cls.add_business_minutes(
                ticket.created_at, max(1, int(cfg.response_target_minutes * warn_ratio)) + extra_pause, sched
            )
        if ticket.resolved_at is None:
            ticket.resolution_due_at = cls.add_business_minutes(
                ticket.created_at, cfg.resolution_target_minutes + extra_pause, sched
            )
            ticket.resolution_warning_at = cls.add_business_minutes(
                ticket.created_at, max(1, int(cfg.resolution_target_minutes * warn_ratio)) + extra_pause, sched
            )

    @classmethod
    def evaluate_all_sla_deadlines(cls, now: datetime | None = None) -> dict:
        from apps.notifications.services import NotificationService

        now = now or timezone.now()
        warnings_sent = 0
        breaches_detected = 0

        active_qs = Ticket.objects.select_related("assigned_engineer", "requester").filter(
            sla_paused_at__isnull=True,
        ).exclude(status__in=[Ticket.Status.RESOLVED, Ticket.Status.CLOSED])

        for ticket in active_qs:
            changed_fields: list[str] = []
            recipients = [u for u in [ticket.assigned_engineer] if u and u.is_active]
            managers = list(User.objects.filter(role__code__in=[UserRole.Code.IT_MANAGER, UserRole.Code.ADMIN], is_active=True))

            # Response SLA checks
            if ticket.first_response_at is None:
                if not ticket.response_breached and ticket.response_due_at and now > ticket.response_due_at:
                    ticket.response_breached = True
                    changed_fields.append("response_breached")
                    breaches_detected += 1
                    NotificationService.notify(
                        event_type="SLA_BREACHED",
                        recipients=list({*recipients, *managers}),
                        title=f"Response SLA Breached: {ticket.reference}",
                        message=f"Ticket {ticket.reference} ({ticket.title}) breached its response SLA deadline.",
                        severity="CRITICAL",
                        related_ticket=ticket,
                    )
                elif (
                    not ticket.response_breached
                    and not ticket.response_warning_sent
                    and ticket.response_warning_at
                    and now >= ticket.response_warning_at
                ):
                    ticket.response_warning_sent = True
                    changed_fields.append("response_warning_sent")
                    warnings_sent += 1
                    NotificationService.notify(
                        event_type="TICKET_APPROACHING_SLA",
                        recipients=list({*recipients, *managers}),
                        title=f"Response SLA Approaching: {ticket.reference}",
                        message=f"Ticket {ticket.reference} is approaching its initial response deadline.",
                        severity="WARNING",
                        related_ticket=ticket,
                    )

            # Resolution SLA checks
            if ticket.resolved_at is None:
                if not ticket.resolution_breached and ticket.resolution_due_at and now > ticket.resolution_due_at:
                    ticket.resolution_breached = True
                    changed_fields.append("resolution_breached")
                    breaches_detected += 1
                    NotificationService.notify(
                        event_type="SLA_BREACHED",
                        recipients=list({*recipients, *managers}),
                        title=f"Resolution SLA Breached: {ticket.reference}",
                        message=f"Ticket {ticket.reference} ({ticket.title}) breached its resolution SLA deadline.",
                        severity="CRITICAL",
                        related_ticket=ticket,
                    )
                elif (
                    not ticket.resolution_breached
                    and not ticket.resolution_warning_sent
                    and ticket.resolution_warning_at
                    and now >= ticket.resolution_warning_at
                ):
                    ticket.resolution_warning_sent = True
                    changed_fields.append("resolution_warning_sent")
                    warnings_sent += 1
                    NotificationService.notify(
                        event_type="TICKET_APPROACHING_SLA",
                        recipients=list({*recipients, *managers}),
                        title=f"Resolution SLA Approaching: {ticket.reference}",
                        message=f"Ticket {ticket.reference} is approaching its resolution SLA deadline.",
                        severity="WARNING",
                        related_ticket=ticket,
                    )

            # Tiered P1 unacknowledged escalation (>10 min without first response)
            if (
                ticket.priority == Ticket.Priority.P1
                and ticket.first_response_at is None
                and ticket.escalation_level == 0
                and (now - ticket.created_at) >= timedelta(minutes=10)
            ):
                ticket.escalation_level = 1
                changed_fields.append("escalation_level")
                secondary_oncall = list(
                    User.objects.filter(
                        engineer_profile__on_call_tier=EngineerProfile.OnCallTier.SECONDARY,
                        is_active=True,
                    )
                )
                NotificationService.notify(
                    event_type="P1_UNACKNOWLEDGED_ESCALATION",
                    recipients=list({*managers, *secondary_oncall, *recipients}),
                    title=f"P1 Escalation Tier-1: {ticket.reference}",
                    message=f"Critical ticket {ticket.reference} remained unacknowledged >10m; escalated to Secondary On-Call & IT Management.",
                    severity="CRITICAL",
                    related_ticket=ticket,
                )

            if changed_fields:
                ticket.save(update_fields=[*changed_fields, "updated_at"])

        return {"warnings_sent": warnings_sent, "breaches_detected": breaches_detected}


class TicketLifecycleService:
    """Enforces ticket creation, state machine transitions, attachments, and incident sync."""

    @staticmethod
    def create_ticket(
        *,
        title: str,
        description: str,
        category,
        requester: User | None = None,
        department=None,
        affected_device: NetworkDevice | None = None,
        location: str = "",
        contact_info: str = "",
        perceived_severity: str = Ticket.PerceivedSeverity.MEDIUM,
        affected_users_count: int = 1,
        business_impact: str = Ticket.BusinessImpact.INDIVIDUAL,
        source: str = Ticket.Source.USER_PORTAL,
        is_monitoring_incident: bool = False,
        device_condition: str | None = None,
        auto_assign: bool = True,
        request=None,
    ) -> Ticket:
        from apps.assignment.services import AssignmentService
        from apps.notifications.services import NotificationService

        suggested_priority, rationale = PriorityEngine.calculate(
            category=category,
            device=affected_device,
            perceived_severity=perceived_severity,
            affected_users_count=affected_users_count,
            business_impact=business_impact,
            is_monitoring_incident=is_monitoring_incident,
            device_condition=device_condition,
        )

        with transaction.atomic():
            reference = generate_ticket_reference()
            now = timezone.now()
            ticket = Ticket(
                reference=reference,
                title=title,
                description=description,
                category=category,
                department=department or (requester.department if requester else None) or (affected_device.department if affected_device else None),
                affected_device=affected_device,
                location=location or (affected_device.location if affected_device else ""),
                contact_info=contact_info or (requester.phone or requester.email if requester else ""),
                requester=requester,
                perceived_severity=perceived_severity,
                affected_users_count=affected_users_count,
                business_impact=business_impact,
                suggested_priority=suggested_priority,
                priority=suggested_priority,
                priority_rationale=rationale,
                status=Ticket.Status.OPEN,
                source=source,
                created_at=now,
            )
            SLAEngine.initialize_sla(ticket, base_time=now)
            ticket.save()

            TicketStatusHistory.objects.create(
                ticket=ticket,
                changed_by=requester,
                previous_status="",
                new_status=Ticket.Status.OPEN,
                notes="Ticket created",
            )

            log_audit(
                actor=requester,
                action="TICKET_CREATED",
                resource_type="Ticket",
                resource_id=ticket.reference,
                summary=f"Created ticket {ticket.reference} ({ticket.priority}): {ticket.title}",
                metadata={"priority": ticket.priority, "source": source, "category": category.name},
                request=request,
            )

            managers = list(
                User.objects.filter(role__code__in=[UserRole.Code.IT_MANAGER, UserRole.Code.ADMIN], is_active=True)
            )
            NotificationService.notify(
                event_type="NEW_TICKET_SUBMITTED",
                recipients=managers,
                title=f"New Ticket {ticket.reference} [{ticket.priority}]",
                message=f"{ticket.title} (Category: {category.name})",
                severity="CRITICAL" if ticket.priority == Ticket.Priority.P1 else "INFO",
                related_ticket=ticket,
                related_device=affected_device,
            )

            if auto_assign:
                AssignmentService.auto_assign_ticket(ticket, actor=requester)

            broadcast_noc_event("ticket_updated", {"ticket_id": ticket.id, "reference": ticket.reference, "status": ticket.status})

        return ticket

    @staticmethod
    def transition_status(
        *,
        ticket: Ticket,
        new_status: str,
        actor: User,
        notes: str = "",
        request=None,
    ) -> Ticket:
        from apps.notifications.services import NotificationService

        old_status = ticket.status
        if old_status == new_status:
            return ticket

        allowed = ALLOWED_TRANSITIONS.get(old_status, set())
        if new_status not in allowed:
            raise ValidationError(f"Invalid status transition from {old_status} to {new_status}.")

        # Role enforcement for transitions
        if actor.is_employee and not (actor.is_admin or actor.is_manager or actor.is_engineer):
            if ticket.requester_id != actor.id:
                raise PermissionDenied("Employees can only update their own tickets.")
            if not (
                (old_status == Ticket.Status.RESOLVED and new_status == Ticket.Status.CLOSED)
                or (old_status in (Ticket.Status.RESOLVED, Ticket.Status.CLOSED) and new_status == Ticket.Status.REOPENED)
            ):
                raise PermissionDenied("Employees can only confirm closure or reopen resolved/closed tickets.")

        now = timezone.now()
        with transaction.atomic():
            ticket = Ticket.objects.select_for_update().get(pk=ticket.pk)
            old_status = ticket.status
            if new_status not in ALLOWED_TRANSITIONS.get(old_status, set()):
                raise ValidationError(f"Invalid status transition from {old_status} to {new_status}.")

            # Handle Engineer declining assignment (ASSIGNED -> OPEN)
            if old_status == Ticket.Status.ASSIGNED and new_status == Ticket.Status.OPEN:
                if ticket.assigned_engineer_id:
                    prof = EngineerProfile.objects.select_for_update().filter(user_id=ticket.assigned_engineer_id).first()
                    if prof and prof.active_workload > 0:
                        prof.active_workload -= 1
                        prof.save(update_fields=["active_workload", "updated_at"])
                    ticket.assigned_engineer = None
                    ticket.assignment_attention_required = True

            # Pause / Resume SLA
            if new_status in PAUSED_STATUSES and old_status not in PAUSED_STATUSES:
                SLAEngine.pause_sla(ticket, now=now)
            elif old_status in PAUSED_STATUSES and new_status not in PAUSED_STATUSES:
                SLAEngine.resume_sla(ticket, now=now)

            # First response tracking (by support staff)
            if (actor.is_engineer or actor.is_manager or actor.is_admin) and ticket.first_response_at is None:
                if new_status in (
                    Ticket.Status.ACKNOWLEDGED,
                    Ticket.Status.IN_PROGRESS,
                    Ticket.Status.PENDING_USER,
                    Ticket.Status.PENDING_EXTERNAL,
                    Ticket.Status.RESOLVED,
                ):
                    ticket.first_response_at = now
                    if ticket.response_due_at and now > ticket.response_due_at:
                        ticket.response_breached = True

            # Terminal timestamps & workload decrement
            if new_status == Ticket.Status.RESOLVED:
                ticket.resolved_at = now
                if ticket.resolution_due_at and now > ticket.resolution_due_at:
                    ticket.resolution_breached = True
                if old_status not in TERMINAL_STATUSES and ticket.assigned_engineer_id:
                    prof = EngineerProfile.objects.select_for_update().filter(user_id=ticket.assigned_engineer_id).first()
                    if prof and prof.active_workload > 0:
                        prof.active_workload -= 1
                        prof.save(update_fields=["active_workload", "updated_at"])

            elif new_status == Ticket.Status.CLOSED:
                ticket.closed_at = now
                if ticket.resolved_at is None:
                    ticket.resolved_at = now
                if old_status not in TERMINAL_STATUSES and ticket.assigned_engineer_id:
                    prof = EngineerProfile.objects.select_for_update().filter(user_id=ticket.assigned_engineer_id).first()
                    if prof and prof.active_workload > 0:
                        prof.active_workload -= 1
                        prof.save(update_fields=["active_workload", "updated_at"])

            elif new_status == Ticket.Status.REOPENED:
                ticket.resolved_at = None
                ticket.closed_at = None
                if old_status in TERMINAL_STATUSES and ticket.assigned_engineer_id:
                    prof = EngineerProfile.objects.select_for_update().filter(user_id=ticket.assigned_engineer_id).first()
                    if prof:
                        prof.active_workload += 1
                        prof.save(update_fields=["active_workload", "updated_at"])

            ticket.status = new_status
            ticket.save()

            TicketStatusHistory.objects.create(
                ticket=ticket,
                changed_by=actor,
                previous_status=old_status,
                new_status=new_status,
                notes=notes,
            )

            # Sync correlated incident if present
            if hasattr(ticket, "incident") and ticket.incident is not None:
                incident = ticket.incident
                if new_status == Ticket.Status.RESOLVED:
                    incident.status = "RESOLVED"
                    incident.resolved_at = now
                    incident.save(update_fields=["status", "resolved_at"])
                elif new_status == Ticket.Status.CLOSED:
                    incident.status = "CLOSED"
                    incident.resolved_at = incident.resolved_at or now
                    incident.save(update_fields=["status", "resolved_at"])
                elif new_status == Ticket.Status.REOPENED:
                    incident.status = "OPEN"
                    incident.resolved_at = None
                    incident.save(update_fields=["status", "resolved_at"])

            log_audit(
                actor=actor,
                action="TICKET_STATUS_CHANGED",
                resource_type="Ticket",
                resource_id=ticket.reference,
                summary=f"Ticket {ticket.reference} transitioned {old_status} -> {new_status}",
                metadata={"previous_status": old_status, "new_status": new_status, "notes": notes},
                request=request,
            )

            if new_status == Ticket.Status.RESOLVED:
                recipients = [u for u in [ticket.requester, ticket.assigned_engineer] if u and u.is_active]
                if recipients:
                    NotificationService.notify(
                        event_type="TICKET_RESOLVED",
                        recipients=recipients,
                        title=f"Ticket Resolved: {ticket.reference}",
                        message=f"Ticket {ticket.reference} ({ticket.title}) has been marked as Resolved.",
                        severity="SUCCESS",
                        related_ticket=ticket,
                        related_device=ticket.affected_device,
                    )

        return ticket

    @staticmethod
    def validate_and_save_attachment(ticket: Ticket, uploaded_file, actor: User) -> TicketAttachment:
        filename = os.path.basename(uploaded_file.name or "")
        ext = os.path.splitext(filename)[1].lower()
        blocked_exts = {".svg", ".html", ".htm", ".js", ".mjs", ".exe", ".bat", ".cmd", ".ps1", ".sh", ".php"}

        if ext in blocked_exts or ext not in settings.ALLOWED_ATTACHMENT_EXTENSIONS:
            raise ValidationError(f"Unsupported or unsafe file extension '{ext}'.")

        if uploaded_file.size > settings.MAX_ATTACHMENT_SIZE_BYTES:
            raise ValidationError("Attachment exceeds maximum allowed size of 5 MB.")

        content_type = (getattr(uploaded_file, "content_type", "") or "").lower()
        if "svg" in content_type or "html" in content_type or "javascript" in content_type:
            raise ValidationError("Unsupported or potentially unsafe MIME type.")

        att = TicketAttachment.objects.create(
            ticket=ticket,
            uploaded_by=actor,
            file=uploaded_file,
            original_filename=filename[:255],
            content_type=content_type or "application/octet-stream",
            file_size=uploaded_file.size,
        )
        log_audit(
            actor=actor,
            action="TICKET_ATTACHMENT_UPLOADED",
            resource_type="Ticket",
            resource_id=ticket.reference,
            summary=f"Uploaded attachment '{att.original_filename}' to {ticket.reference}",
            metadata={"attachment_id": att.id, "size": att.file_size, "content_type": att.content_type},
        )
        return att
