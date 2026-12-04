from datetime import timedelta
from django.utils import timezone
from apps.accounts.models import User, UserRole
from apps.audit.realtime import broadcast_noc_event
from apps.audit.services import get_setting, log_audit
from apps.inventory.models import DeviceMonitoringConfiguration, NetworkDevice
from apps.monitoring.models import MonitoringCheck
from apps.ticketing.models import Ticket, TicketCategory, TicketComment
from apps.ticketing.services import PriorityEngine, SLAEngine, TicketLifecycleService
from .models import Incident, IncidentEvidence


class IncidentService:
    """Correlates monitoring results to deduplicated incidents and automated tickets."""

    @staticmethod
    def _find_upstream_offline_incident(device: NetworkDevice) -> tuple[NetworkDevice | None, Incident | None]:
        visited = {device.id}
        cur = device.parent_device
        while cur is not None and cur.id not in visited:
            visited.add(cur.id)
            if cur.status == NetworkDevice.Status.OFFLINE:
                parent_inc = Incident.objects.filter(
                    device=cur, status=Incident.Status.OPEN
                ).first()
                return cur, parent_inc
            cur = cur.parent_device
        return None, None

    @staticmethod
    def _pick_ticket_category(device: NetworkDevice, check: MonitoringCheck) -> TicketCategory:
        if check.check_type == MonitoringCheck.CheckType.TCP or device.category.slug in ("server", "network-storage"):
            cat = TicketCategory.objects.filter(slug="application-downtime").first()
            if cat:
                return cat
        cat = TicketCategory.objects.filter(slug="network-connectivity").first()
        if cat:
            return cat
        return TicketCategory.objects.first() or TicketCategory.objects.create(
            name="Network Connectivity", slug="network-connectivity", base_priority_score=4
        )

    @classmethod
    def handle_check_result(
        cls,
        *,
        device: NetworkDevice,
        check: MonitoringCheck,
        previous_status: str,
        new_status: str,
    ) -> dict | None:
        from apps.notifications.services import NotificationService

        cfg = device.monitoring_config
        now = check.checked_at or timezone.now()

        active_incident = (
            Incident.objects.select_for_update()
            .select_related("ticket")
            .filter(device=device, status__in=[Incident.Status.OPEN, Incident.Status.RECOVERED])
            .first()
        )

        # Case 1: Failure or Degraded check
        if check.result in (MonitoringCheck.Result.FAILURE, MonitoringCheck.Result.DEGRADED):
            condition = (
                Incident.ConditionType.TCP_DOWN
                if (check.check_type == MonitoringCheck.CheckType.TCP and check.result == MonitoringCheck.Result.FAILURE)
                else (
                    Incident.ConditionType.OFFLINE
                    if check.result == MonitoringCheck.Result.FAILURE
                    else Incident.ConditionType.DEGRADED
                )
            )

            # Only open a new incident once failure_threshold is reached (or degraded on critical/high)
            threshold_met = (
                device.consecutive_failures >= cfg.failure_threshold
                if check.result == MonitoringCheck.Result.FAILURE
                else device.consecutive_failures >= max(2, cfg.failure_threshold - 1)
            )

            if active_incident is not None:
                active_incident.failure_count += 1
                note = f"Correlated {check.result} check ({check.environment}): {check.error_message or 'Threshold breach'}"
                changed_fields = ["failure_count"]

                # Re-open if device flapped back from RECOVERED
                if active_incident.status == Incident.Status.RECOVERED:
                    active_incident.status = Incident.Status.OPEN
                    active_incident.reopen_count += 1
                    changed_fields.extend(["status", "reopen_count"])
                    if active_incident.reopen_count >= 2 and (now - active_incident.detected_at) <= timedelta(minutes=30):
                        active_incident.is_flapping = True
                        changed_fields.append("is_flapping")

                # In-place escalation: DEGRADED -> OFFLINE / TCP_DOWN without creating a duplicate ticket
                if active_incident.condition_type == Incident.ConditionType.DEGRADED and condition in (
                    Incident.ConditionType.OFFLINE,
                    Incident.ConditionType.TCP_DOWN,
                ):
                    active_incident.condition_type = condition
                    active_incident.summary = f"{device.name} ({device.ip_address}) escalated from DEGRADED to {condition}."
                    changed_fields.extend(["condition_type", "summary"])
                    if active_incident.ticket:
                        t = active_incident.ticket
                        new_prio, new_rationale = PriorityEngine.calculate(
                            category=t.category,
                            device=device,
                            perceived_severity=Ticket.PerceivedSeverity.CRITICAL,
                            affected_users_count=t.affected_users_count,
                            business_impact=t.business_impact,
                            is_monitoring_incident=True,
                            device_condition=condition,
                        )
                        if new_prio < t.priority:  # P1 < P2 lexicographically
                            t.priority = new_prio
                            t.suggested_priority = new_prio
                            t.priority_rationale = new_rationale
                            SLAEngine.recalculate_on_priority_change(t)
                            t.save()

                active_incident.save(update_fields=changed_fields)
                IncidentEvidence.objects.create(incident=active_incident, monitoring_check=check, note=note[:255])
                return {"action": "evidence_appended", "incident_id": active_incident.id, "ticket_ref": active_incident.ticket.reference if active_incident.ticket else None}

            if not threshold_met:
                return {"action": "below_threshold", "consecutive_failures": device.consecutive_failures, "threshold": cfg.failure_threshold}

            # Topology-aware root-cause alert suppression
            upstream_dev, upstream_inc = cls._find_upstream_offline_incident(device)
            if upstream_dev is not None:
                if upstream_inc is not None:
                    upstream_inc.suppressed_downstream_count += 1
                    upstream_inc.save(update_fields=["suppressed_downstream_count"])
                    IncidentEvidence.objects.create(
                        incident=upstream_inc,
                        monitoring_check=check,
                        note=f"Suppressed downstream alert on {device.name} ({device.ip_address}) due to upstream outage on {upstream_dev.name}."[:255],
                    )
                log_audit(
                    actor=None,
                    action="INCIDENT_SUPPRESSED_UPSTREAM",
                    resource_type="NetworkDevice",
                    resource_id=device.id,
                    summary=f"Suppressed downstream ticket for {device.name}; upstream {upstream_dev.name} is OFFLINE",
                    metadata={"upstream_device": upstream_dev.name, "upstream_incident_id": upstream_inc.id if upstream_inc else None},
                )
                return {
                    "action": "suppressed_by_upstream",
                    "upstream_device": upstream_dev.name,
                    "upstream_incident_id": upstream_inc.id if upstream_inc else None,
                }

            # Create new deduplicated Incident + correlated Ticket
            category = cls._pick_ticket_category(device, check)
            impact = (
                Ticket.BusinessImpact.ORGANIZATION
                if device.criticality == NetworkDevice.Criticality.CRITICAL
                else (
                    Ticket.BusinessImpact.DEPARTMENT
                    if device.criticality == NetworkDevice.Criticality.HIGH
                    else Ticket.BusinessImpact.TEAM
                )
            )
            affected_users = 120 if impact == Ticket.BusinessImpact.ORGANIZATION else (25 if impact == Ticket.BusinessImpact.DEPARTMENT else 5)
            title = f"[AUTO] {device.name} ({device.ip_address}) is {condition}"
            desc = (
                f"Automated monitoring ({check.environment} / {check.check_type}) detected {condition} on "
                f"{device.name} ({device.hostname}, {device.ip_address}) in {device.location or 'Infrastructure'}.\n"
                f"Consecutive failures: {device.consecutive_failures} (threshold: {cfg.failure_threshold}).\n"
                f"Latest diagnostic: {check.error_message or 'No response'}"
            )

            ticket = TicketLifecycleService.create_ticket(
                title=title[:200],
                description=desc,
                category=category,
                requester=None,
                department=device.department,
                affected_device=device,
                location=device.location,
                contact_info="Automated Monitoring Engine",
                perceived_severity=Ticket.PerceivedSeverity.CRITICAL if condition != Incident.ConditionType.DEGRADED else Ticket.PerceivedSeverity.HIGH,
                affected_users_count=affected_users,
                business_impact=impact,
                source=Ticket.Source.MONITORING_AUTO,
                is_monitoring_incident=True,
                device_condition=condition,
                auto_assign=True,
            )

            incident = Incident.objects.create(
                device=device,
                ticket=ticket,
                condition_type=condition,
                status=Incident.Status.OPEN,
                failure_count=device.consecutive_failures,
                last_notified_at=now,
                detected_at=now,
                auto_generated=True,
                summary=f"{device.name} ({device.ip_address}) failed {device.consecutive_failures} consecutive {check.environment} checks.",
            )
            IncidentEvidence.objects.create(
                incident=incident,
                monitoring_check=check,
                note=f"Initial threshold breach check ({check.environment}): {check.error_message}"[:255],
            )

            log_audit(
                actor=None,
                action="INCIDENT_AUTO_GENERATED",
                resource_type="Incident",
                resource_id=incident.id,
                summary=f"Auto-generated Incident #{incident.id} & Ticket {ticket.reference} for {device.name}",
                metadata={"device_id": device.id, "ticket_reference": ticket.reference, "condition": condition},
            )

            managers = list(
                User.objects.filter(role__code__in=[UserRole.Code.IT_MANAGER, UserRole.Code.ADMIN], is_active=True)
            )
            recipients = list({*managers, *([ticket.assigned_engineer] if ticket.assigned_engineer else [])})
            NotificationService.notify(
                event_type="NETWORK_DEVICE_UNAVAILABLE",
                recipients=recipients,
                title=f"Device Unavailable: {device.name} ({device.ip_address})",
                message=f"Incident #{incident.id} & {ticket.priority} ticket {ticket.reference} generated.",
                severity="CRITICAL",
                related_ticket=ticket,
                related_device=device,
                related_incident=incident,
            )
            if ticket.priority in (Ticket.Priority.P1, Ticket.Priority.P2):
                NotificationService.notify(
                    event_type="CRITICAL_INCIDENT_GENERATED",
                    recipients=recipients,
                    title=f"Critical Network Incident: {ticket.reference}",
                    message=f"{device.name} ({device.criticality}) triggered {ticket.priority} incident {ticket.reference}.",
                    severity="CRITICAL",
                    related_ticket=ticket,
                    related_device=device,
                    related_incident=incident,
                )

            broadcast_noc_event("incident_updated", {"incident_id": incident.id, "status": incident.status, "ticket_ref": ticket.reference})
            return {"action": "incident_created", "incident_id": incident.id, "ticket_ref": ticket.reference}

        # Case 2: Successful check -> Recovery evaluation
        if check.result == MonitoringCheck.Result.SUCCESS and active_incident is not None:
            if active_incident.status == Incident.Status.OPEN and device.consecutive_successes >= cfg.recovery_threshold:
                active_incident.status = Incident.Status.RECOVERED
                active_incident.recovered_at = now
                active_incident.save(update_fields=["status", "recovered_at"])
                IncidentEvidence.objects.create(
                    incident=active_incident,
                    monitoring_check=check,
                    note=f"Device recovered after {device.consecutive_successes} consecutive healthy checks ({check.latency_ms}ms).",
                )

                ticket = active_incident.ticket
                if ticket:
                    TicketComment.objects.create(
                        ticket=ticket,
                        author=None,
                        body=(
                            f"[MONITORING RECOVERY] {device.name} ({device.ip_address}) passed "
                            f"{device.consecutive_successes} consecutive healthy checks (latency {check.latency_ms}ms). "
                            "Incident remains open for engineer verification."
                        ),
                        is_internal=False,
                    )

                log_audit(
                    actor=None,
                    action="DEVICE_RECOVERED",
                    resource_type="Incident",
                    resource_id=active_incident.id,
                    summary=f"Device {device.name} recovered for Incident #{active_incident.id}",
                    metadata={"device_id": device.id, "ticket_reference": ticket.reference if ticket else None},
                )

                managers = list(
                    User.objects.filter(role__code__in=[UserRole.Code.IT_MANAGER, UserRole.Code.ADMIN], is_active=True)
                )
                recipients = list({*managers, *([ticket.assigned_engineer] if ticket and ticket.assigned_engineer else [])})
                in_cooldown = (
                    active_incident.is_flapping
                    and active_incident.last_notified_at is not None
                    and (now - active_incident.last_notified_at) < timedelta(minutes=10)
                )
                if not in_cooldown:
                    active_incident.last_notified_at = now
                    active_incident.save(update_fields=["last_notified_at"])
                    NotificationService.notify(
                        event_type="DEVICE_RECOVERED",
                        recipients=recipients,
                        title=f"Device Recovered: {device.name}",
                        message=f"{device.name} ({device.ip_address}) is responding again. Review and resolve {ticket.reference if ticket else 'incident'}.",
                        severity="SUCCESS",
                        related_ticket=ticket,
                        related_device=device,
                        related_incident=active_incident,
                    )

                broadcast_noc_event("incident_updated", {"incident_id": active_incident.id, "status": active_incident.status})
                return {"action": "incident_recovered", "incident_id": active_incident.id}

            # Optional policy: auto-resolve after soak window ONLY if explicitly enabled by admin
            if (
                active_incident.status == Incident.Status.RECOVERED
                and bool(get_setting("auto_resolve_on_recovery", False))
                and active_incident.recovered_at is not None
            ):
                soak_mins = int(get_setting("recovery_soak_minutes", 3) or 3)
                if now - active_incident.recovered_at >= timedelta(minutes=soak_mins):
                    system_actor = User.objects.filter(role__code=UserRole.Code.ADMIN, is_active=True).first()
                    if active_incident.ticket and system_actor:
                        TicketLifecycleService.transition_status(
                            ticket=active_incident.ticket,
                            new_status=Ticket.Status.RESOLVED,
                            actor=system_actor,
                            notes="Auto-resolved by enabled recovery policy after healthy soak period.",
                        )
                    else:
                        active_incident.status = Incident.Status.RESOLVED
                        active_incident.resolved_at = now
                        active_incident.save(update_fields=["status", "resolved_at"])
                    return {"action": "incident_auto_resolved", "incident_id": active_incident.id}

        return None
