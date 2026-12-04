import logging
from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.db import transaction

logger = logging.getLogger("opsbridge.realtime")


def broadcast_noc_event(event_type: str, payload: dict | None = None, user_ids: list[int] | None = None) -> None:
    """Broadcast real-time NOC/service-desk updates post-commit without blocking transactions."""

    def _emit():
        try:
            channel_layer = get_channel_layer()
            if channel_layer is None:
                return
            msg = {"type": "noc.event", "event_type": event_type, "payload": payload or {}}
            if user_ids:
                for uid in set(user_ids):
                    async_to_sync(channel_layer.group_send)(f"user_{uid}", msg)
            else:
                async_to_sync(channel_layer.group_send)("opsbridge_noc", msg)
        except Exception as exc:
            logger.debug("WebSocket broadcast skipped: %s", exc)

    transaction.on_commit(_emit)
