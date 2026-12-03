from django.db import transaction
from django.db.models import F
from apps.accounts.models import EngineerProfile, EngineerSkill, User, UserRole
from apps.audit.services import get_setting, log_audit
from apps.ticketing.models import Ticket, TicketAssignmentHistory, TicketStatusHistory

SPECIALISATION_BY_CATEGORY_SLUG = {
    "network-connectivity": EngineerProfile.Specialisation.NETWORKING,
    "router": EngineerProfile.Specialisation.NETWORKING,
    "network-switch": EngineerProfile.Specialisation.NETWORKING,
    "wireless-access-point": EngineerProfile.Specialisation.NETWORKING,
    "firewall": EngineerProfile.Specialisation.INFRASTRUCTURE,
    "hardware-failure": EngineerProfile.Specialisation.HARDWARE,
    "workstation": EngineerProfile.Specialisation.HARDWARE,
    "software-problems": EngineerProfile.Specialisation.SOFTWARE,
    "email-and-communication": EngineerProfile.Specialisation.SOFTWARE,
    "account-access": EngineerProfile.Specialisation.SOFTWARE,
    "printer-and-peripheral-issues": EngineerProfile.Specialisation.PRINTER,
    "printer": EngineerProfile.Specialisation.PRINTER,
    "application-downtime": EngineerProfile.Specialisation.SERVER_ADMIN,
    "server": EngineerProfile.Specialisation.SERVER_ADMIN,
    "network-storage": EngineerProfile.Specialisation.SERVER_ADMIN,
}


class AssignmentService:
    """Weighted, row-locked engineer allocation engine."""

    @staticmethod
    def _determine_required_skill_and_spec(ticket: Ticket):
        required_skill = None
        preferred_spec = None

        if ticket.affected_device and ticket.affected_device.category:
            required_skill = ticket.affected_device.category.default_required_skill
            preferred_spec = SPECIALISATION_BY_CATEGORY_SLUG.get(ticket.affected_device.category.slug)

        if required_skill is None and ticket.category:
            required_skill = ticket.category.default_required_skill
        if preferred_spec is None and ticket.category:
            preferred_spec = SPECIALISATION_BY_CATEGORY_SLUG.get(ticket.category.slug)

        return required_skill, preferred_spec

    @classmethod
    def auto_assign_ticket(cls, ticket: Ticket, actor: User | None = None) -> User | None:
        from apps.notifications.services import NotificationService

        weights = get_setting("assignment_weights", {"skill": 0.5, "availability": 0.25, "workload": 0.25})
        w_skill = float(weights.get("skill", 0.5))
        w_avail = float(weights.get("availability", 0.25))
        w_work = float(weights.get("workload", 0.25))

        required_skill, preferred_spec = cls._determine_required_skill_and_spec(ticket)

        with transaction.atomic():
            # Deterministic PK ordering prevents deadlocks during alert storms
            candidates = list(
                EngineerProfile.objects.select_for_update()
                .select_related("user")
                .filter(
                    user__is_active=True,
                    user__role__code=UserRole.Code.ENGINEER,
                    availability__in=[
                        EngineerProfile.Availability.AVAILABLE,
                        EngineerProfile.Availability.BUSY,
                    ],
                    active_workload__lt=F("max_workload"),
                )
                .order_by("id")
            )

            if not candidates:
                ticket.assignment_attention_required = True
                ticket.save(update_fields=["assignment_attention_required", "updated_at"])
                TicketAssignmentHistory.objects.create(
                    ticket=ticket,
                    previous_engineer=ticket.assigned_engineer,
                    assigned_engineer=None,
                    assigned_by=actor,
                    is_automatic=True,
                    assignment_reason="No eligible engineers available within capacity limits; placed in unassigned queue.",
                    score_breakdown={"eligible_candidates": 0},
                )
                managers = list(
                    User.objects.filter(role__code__in=[UserRole.Code.IT_MANAGER, UserRole.Code.ADMIN], is_active=True)
                )
                if managers:
                    NotificationService.notify(
                        event_type="TICKET_UNASSIGNED_ESCALATION",
                        recipients=managers,
                        title=f"Unassigned Ticket Requires Attention: {ticket.reference}",
                        message=f"No engineer with capacity was available for {ticket.reference} ({ticket.priority}).",
                        severity="WARNING",
                        related_ticket=ticket,
                        related_device=ticket.affected_device,
                    )
                return None

            skill_map: dict[int, int] = {}
            if required_skill is not None:
                for es in EngineerSkill.objects.filter(
                    engineer_id__in=[c.id for c in candidates],
                    skill=required_skill,
                ):
                    skill_map[es.engineer_id] = es.proficiency

            scored: list[tuple[float, int, int, EngineerProfile, dict]] = []
            for prof in candidates:
                if prof.id in skill_map:
                    skill_score = 0.6 + 0.08 * skill_map[prof.id]  # 0.68 .. 1.00
                elif preferred_spec and prof.specialisation == preferred_spec:
                    skill_score = 0.55
                else:
                    skill_score = 0.10

                avail_score = 1.0 if prof.availability == EngineerProfile.Availability.AVAILABLE else 0.4
                workload_score = max(0.0, (prof.max_workload - prof.active_workload) / max(1, prof.max_workload))

                total_score = round((w_skill * skill_score) + (w_avail * avail_score) + (w_work * workload_score), 4)
                breakdown = {
                    "required_skill": required_skill.name if required_skill else None,
                    "preferred_specialisation": preferred_spec,
                    "skill_score": round(skill_score, 3),
                    "availability_score": round(avail_score, 3),
                    "workload_score": round(workload_score, 3),
                    "total_score": total_score,
                    "active_workload": prof.active_workload,
                    "max_workload": prof.max_workload,
                }
                # Highest total_score, then lowest active_workload, then lowest profile id
                scored.append((-total_score, prof.active_workload, prof.id, prof, breakdown))

            scored.sort(key=lambda item: (item[0], item[1], item[2]))
            _, _, _, winner_prof, winner_breakdown = scored[0]

            prev_engineer = ticket.assigned_engineer
            winner_prof.active_workload += 1
            winner_prof.save(update_fields=["active_workload", "updated_at"])

            prev_status = ticket.status
            ticket.assigned_engineer = winner_prof.user
            ticket.assignment_attention_required = False
            if ticket.status == Ticket.Status.OPEN:
                ticket.status = Ticket.Status.ASSIGNED
            ticket.save(update_fields=["assigned_engineer", "assignment_attention_required", "status", "updated_at"])

            if prev_status != ticket.status:
                TicketStatusHistory.objects.create(
                    ticket=ticket,
                    changed_by=actor,
                    previous_status=prev_status,
                    new_status=ticket.status,
                    notes=f"Auto-assigned to {winner_prof.user.full_name}",
                )

            reason = (
                f"Auto-selected {winner_prof.user.full_name} (score={winner_breakdown['total_score']}, "
                f"skill={winner_breakdown['skill_score']}, avail={winner_breakdown['availability_score']}, "
                f"workload={winner_prof.active_workload - 1}/{winner_prof.max_workload})"
            )
            TicketAssignmentHistory.objects.create(
                ticket=ticket,
                previous_engineer=prev_engineer,
                assigned_engineer=winner_prof.user,
                assigned_by=actor,
                is_automatic=True,
                assignment_reason=reason,
                score_breakdown=winner_breakdown,
            )

            log_audit(
                actor=actor,
                action="TICKET_AUTO_ASSIGNED",
                resource_type="Ticket",
                resource_id=ticket.reference,
                summary=f"Auto-assigned {ticket.reference} to {winner_prof.user.email}",
                metadata=winner_breakdown,
            )

            NotificationService.notify(
                event_type="TICKET_ASSIGNED",
                recipients=[winner_prof.user],
                title=f"Ticket Assigned: {ticket.reference} [{ticket.priority}]",
                message=f"You have been assigned {ticket.reference}: {ticket.title}. {reason}",
                severity="CRITICAL" if ticket.priority == Ticket.Priority.P1 else "INFO",
                related_ticket=ticket,
                related_device=ticket.affected_device,
            )

            return winner_prof.user

    @staticmethod
    def manual_assign_ticket(
        *,
        ticket: Ticket,
        engineer_user: User,
        assigned_by: User,
        reason: str = "",
        request=None,
    ) -> Ticket:
        from apps.notifications.services import NotificationService

        with transaction.atomic():
            ticket = Ticket.objects.select_for_update().get(pk=ticket.pk)
            prev_engineer = ticket.assigned_engineer
            is_reassignment = prev_engineer is not None and prev_engineer.id != engineer_user.id

            if prev_engineer and prev_engineer.id != engineer_user.id:
                old_prof = EngineerProfile.objects.select_for_update().filter(user=prev_engineer).first()
                if old_prof and old_prof.active_workload > 0 and ticket.status not in (
                    Ticket.Status.RESOLVED,
                    Ticket.Status.CLOSED,
                ):
                    old_prof.active_workload -= 1
                    old_prof.save(update_fields=["active_workload", "updated_at"])

            if not prev_engineer or prev_engineer.id != engineer_user.id:
                new_prof = EngineerProfile.objects.select_for_update().filter(user=engineer_user).first()
                if new_prof and ticket.status not in (Ticket.Status.RESOLVED, Ticket.Status.CLOSED):
                    new_prof.active_workload += 1
                    new_prof.save(update_fields=["active_workload", "updated_at"])

            prev_status = ticket.status
            ticket.assigned_engineer = engineer_user
            ticket.assignment_attention_required = False
            if ticket.status == Ticket.Status.OPEN:
                ticket.status = Ticket.Status.ASSIGNED
            ticket.save(update_fields=["assigned_engineer", "assignment_attention_required", "status", "updated_at"])

            if prev_status != ticket.status:
                TicketStatusHistory.objects.create(
                    ticket=ticket,
                    changed_by=assigned_by,
                    previous_status=prev_status,
                    new_status=ticket.status,
                    notes=f"Assigned to {engineer_user.full_name}",
                )

            TicketAssignmentHistory.objects.create(
                ticket=ticket,
                previous_engineer=prev_engineer,
                assigned_engineer=engineer_user,
                assigned_by=assigned_by,
                is_automatic=False,
                assignment_reason=reason or f"Manually assigned by {assigned_by.full_name}",
                score_breakdown={"manual_override": True},
            )

            log_audit(
                actor=assigned_by,
                action="TICKET_REASSIGNED" if is_reassignment else "TICKET_MANUALLY_ASSIGNED",
                resource_type="Ticket",
                resource_id=ticket.reference,
                summary=f"Assigned {ticket.reference} to {engineer_user.email}",
                metadata={"previous_engineer": prev_engineer.email if prev_engineer else None, "reason": reason},
                request=request,
            )

            NotificationService.notify(
                event_type="TICKET_REASSIGNED" if is_reassignment else "TICKET_ASSIGNED",
                recipients=[engineer_user],
                title=f"Ticket {'Reassigned' if is_reassignment else 'Assigned'}: {ticket.reference}",
                message=f"{assigned_by.full_name} assigned {ticket.reference} ({ticket.title}) to you.",
                severity="WARNING" if ticket.priority in ("P1", "P2") else "INFO",
                related_ticket=ticket,
                related_device=ticket.affected_device,
            )

        return ticket

    @staticmethod
    def reconcile_all_workloads() -> dict:
        updated = 0
        with transaction.atomic():
            for prof in EngineerProfile.objects.select_for_update().select_related("user").order_by("id"):
                actual = Ticket.objects.filter(
                    assigned_engineer=prof.user,
                ).exclude(status__in=[Ticket.Status.RESOLVED, Ticket.Status.CLOSED]).count()
                if prof.active_workload != actual:
                    prof.active_workload = actual
                    prof.save(update_fields=["active_workload", "updated_at"])
                    updated += 1
        return {"profiles_reconciled": updated}
