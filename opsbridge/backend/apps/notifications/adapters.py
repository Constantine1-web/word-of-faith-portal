import ipaddress
import socket
from dataclasses import dataclass
from urllib.parse import urlparse
import requests
from django.conf import settings
from django.core.mail import send_mail


@dataclass
class DeliveryResult:
    channel: str
    provider_name: str
    status: str  # SENT | SIMULATED | FAILED
    destination_masked: str
    error_message: str = ""


def _validate_public_https_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise ValueError("Outbound webhook URL must use HTTPS with a valid hostname.")
    try:
        addr_info = socket.getaddrinfo(parsed.hostname, None)
    except OSError as exc:
        raise ValueError(f"Could not resolve webhook host: {exc}")
    for _, _, _, _, sockaddr in addr_info:
        ip = ipaddress.ip_address(sockaddr[0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved:
            raise ValueError("Outbound webhook URL resolves to a blocked internal/metadata IP address.")


class SlackWebhookAdapter:
    def send(self, title: str, message: str, severity: str) -> DeliveryResult:
        url = settings.SLACK_WEBHOOK_URL
        if not url:
            return DeliveryResult(
                channel="SLACK",
                provider_name="MockSlackAdapter",
                status="SIMULATED",
                destination_masked="slack://unconfigured-webhook",
                error_message="SLACK_WEBHOOK_URL not configured; recorded as simulated.",
            )
        try:
            _validate_public_https_url(url)
            resp = requests.post(
                url,
                json={"text": f"*[{severity}] {title}*\n{message}"},
                timeout=5,
            )
            resp.raise_for_status()
            parsed = urlparse(url)
            return DeliveryResult(
                channel="SLACK",
                provider_name="SlackWebhook",
                status="SENT",
                destination_masked=f"https://{parsed.hostname}/services/***",
            )
        except Exception as exc:
            return DeliveryResult(
                channel="SLACK",
                provider_name="SlackWebhook",
                status="FAILED",
                destination_masked="https://hooks.slack.com/***",
                error_message=str(exc),
            )


class TwilioWhatsAppAdapter:
    def send(self, title: str, message: str, recipient_phone: str = "") -> DeliveryResult:
        sid = settings.TWILIO_ACCOUNT_SID
        token = settings.TWILIO_AUTH_TOKEN
        from_num = settings.TWILIO_WHATSAPP_FROM
        to_num = recipient_phone or settings.TWILIO_WHATSAPP_TO_DEFAULT

        if not (sid and token and from_num and to_num):
            return DeliveryResult(
                channel="WHATSAPP",
                provider_name="MockWhatsAppAdapter",
                status="SIMULATED",
                destination_masked="whatsapp://unconfigured",
                error_message="Twilio WhatsApp credentials/recipient not configured; recorded as simulated.",
            )
        try:
            endpoint = f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json"
            resp = requests.post(
                endpoint,
                data={"From": from_num, "To": to_num, "Body": f"[{title}] {message}"},
                auth=(sid, token),
                timeout=5,
            )
            resp.raise_for_status()
            masked = f"***{to_num[-4:]}" if len(to_num) >= 4 else "***"
            return DeliveryResult(
                channel="WHATSAPP",
                provider_name="TwilioWhatsApp",
                status="SENT",
                destination_masked=masked,
            )
        except Exception as exc:
            return DeliveryResult(
                channel="WHATSAPP",
                provider_name="TwilioWhatsApp",
                status="FAILED",
                destination_masked="whatsapp:***",
                error_message=str(exc),
            )


class EmailAdapter:
    def send(self, title: str, message: str, recipient_email: str) -> DeliveryResult:
        if not settings.EMAIL_HOST or not recipient_email:
            return DeliveryResult(
                channel="EMAIL",
                provider_name="MockEmailAdapter",
                status="SIMULATED",
                destination_masked=recipient_email or "email://unconfigured",
                error_message="EMAIL_HOST not configured; recorded as simulated.",
            )
        try:
            send_mail(
                subject=f"[OpsBridge] {title}",
                message=message,
                from_email=settings.DEFAULT_FROM_EMAIL,
                recipient_list=[recipient_email],
                fail_silently=False,
            )
            return DeliveryResult(
                channel="EMAIL",
                provider_name="DjangoSMTP",
                status="SENT",
                destination_masked=recipient_email,
            )
        except Exception as exc:
            return DeliveryResult(
                channel="EMAIL",
                provider_name="DjangoSMTP",
                status="FAILED",
                destination_masked=recipient_email,
                error_message=str(exc),
            )
