from django.db import transaction
from django.utils import timezone
from apps.accounts.models import User
from apps.audit.realtime import broadcast_noc_event
from .adapters import EmailAdapter, SlackWebhookAdapter, TwilioWhatsAppAdapter
from .models import Notification, NotificationDeliveryLog

HIGH_PRIORITY_CHANNEL_EVENTS = {
    "CRITICAL_INCIDENT_GENERATED",
    "NETWORK_DEVICE_UNAVAILABLE",
    "DEVICE_RECOVERED",
    "SLA_BREACHED",
    "TICKET_APPROACHING_SLA",
    "TICKET_ASSIGNED",
}


class NotificationService:
    """Event-driven notification dispatcher with post-commit external delivery."""

    @staticmethod
    def notify(
        *,
        event_type: str,
        recipients: list[User],
        title: str,
        message: str,
        severity: str = Notification.Severity.INFO,
        related_ticket=None,
        related_device=None,
        related_incident=None,
    ) -> list[Notification]:
        from .tasks import dispatch_external_notifications_task

        unique_recipients = {u.id: u for u in recipients if u and u.is_active}.values()
        created: list[Notification] = []
        now = timezone.now()

        pending_log_ids: list[int] = []
        first_recipient = None

        for user in unique_recipients:
            if first_recipient is None:
                first_recipient = user
            notif = Notification.objects.create(
                recipient=user,
                event_type=event_type,
                title=title[:200],
                message=message,
                severity=severity,
                related_ticket=related_ticket,
                related_device=related_device,
                related_incident=related_incident,
            )
            created.append(notif)
            NotificationDeliveryLog.objects.create(
                notification=notif,
                event_type=event_type,
                channel=NotificationDeliveryLog.Channel.IN_APP,
                provider_name="OpsBridgeInApp",
                status=NotificationDeliveryLog.Status.SENT,
                destination_masked=user.email,
                payload_summary=title[:300],
                delivered_at=now,
            )

            # Queue email delivery log per recipient
            email_log = NotificationDeliveryLog.objects.create(
                notification=notif,
                event_type=event_type,
                channel=NotificationDeliveryLog.Channel.EMAIL,
                provider_name="DjangoSMTP",
                status=NotificationDeliveryLog.Status.PENDING,
                destination_masked=user.email,
                payload_summary=title[:300],
            )
            pending_log_ids.append(email_log.id)

        if created and event_type in HIGH_PRIORITY_CHANNEL_EVENTS:
            slack_log = NotificationDeliveryLog.objects.create(
                notification=created[0],
                event_type=event_type,
                channel=NotificationDeliveryLog.Channel.SLACK,
                provider_name="SlackWebhook",
                status=NotificationDeliveryLog.Status.PENDING,
                destination_masked="slack-channel",
                payload_summary=title[:300],
            )
            wa_log = NotificationDeliveryLog.objects.create(
                notification=created[0],
                event_type=event_type,
                channel=NotificationDeliveryLog.Channel.WHATSAPP,
                provider_name="TwilioWhatsApp",
                status=NotificationDeliveryLog.Status.PENDING,
                destination_masked=(first_recipient.phone if first_recipient and first_recipient.phone else "default"),
                payload_summary=title[:300],
            )
            pending_log_ids.extend([slack_log.id, wa_log.id])

        if pending_log_ids:
            transaction.on_commit(lambda ids=pending_log_ids: dispatch_external_notifications_task.delay(ids))
        if created:
            broadcast_noc_event(
                "notification_created",
                {"event_type": event_type, "title": title},
                user_ids=[n.recipient_id for n in created],
            )

        return created

    @staticmethod
    def process_delivery_logs(log_ids: list[int]) -> dict:
        slack = SlackWebhookAdapter()
        wa = TwilioWhatsAppAdapter()
        email = EmailAdapter()
        processed = 0

        for log in NotificationDeliveryLog.objects.select_related("notification__recipient").filter(
            id__in=log_ids, status=NotificationDeliveryLog.Status.PENDING
        ):
            notif = log.notification
            title = notif.title if notif else log.payload_summary
            message = notif.message if notif else log.payload_summary
            severity = notif.severity if notif else "INFO"

            if log.channel == NotificationDeliveryLog.Channel.SLACK:
                res = slack.send(title, message, severity)
            elif log.channel == NotificationDeliveryLog.Channel.WHATSAPP:
                phone = notif.recipient.phone if notif and notif.recipient else ""
                res = wa.send(title, message, recipient_phone=phone)
            elif log.channel == NotificationDeliveryLog.Channel.EMAIL:
                addr = notif.recipient.email if notif and notif.recipient else ""
                res = email.send(title, message, recipient_email=addr)
            else:
                continue

            log.provider_name = res.provider_name
            log.status = res.status
            log.destination_masked = res.destination_masked[:150]
            log.error_message = res.error_message
            if res.status in (NotificationDeliveryLog.Status.SENT, NotificationDeliveryLog.Status.SIMULATED):
                log.delivered_at = timezone.now()
            log.save(
                update_fields=["provider_name", "status", "destination_masked", "error_message", "delivered_at"]
            )
            processed += 1

        return {"processed": processed}
