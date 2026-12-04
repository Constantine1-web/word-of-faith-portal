import json
from channels.generic.websocket import AsyncWebsocketConsumer


class NocWebSocketConsumer(AsyncWebsocketConsumer):
    """Authenticated live NOC telemetry & operational event stream."""

    async def connect(self):
        user = self.scope.get("user")
        if not user or not user.is_authenticated or not user.is_active:
            await self.close(code=4401)
            return

        self.groups_joined = [f"user_{user.id}"]
        if getattr(user, "role_code", "") in ("ADMIN", "IT_MANAGER", "ENGINEER") or user.is_superuser:
            self.groups_joined.append("opsbridge_noc")

        for grp in self.groups_joined:
            await self.channel_layer.group_add(grp, self.channel_name)

        await self.accept()
        await self.send(text_data=json.dumps({"event": "connected", "role": getattr(user, "role_code", "")}))

    async def disconnect(self, close_code):
        for grp in getattr(self, "groups_joined", []):
            await self.channel_layer.group_discard(grp, self.channel_name)

    async def noc_event(self, event):
        await self.send(text_data=json.dumps({"event": event["event_type"], "payload": event.get("payload", {})}))
