from django.urls import re_path
from apps.audit.consumers import NocWebSocketConsumer

websocket_urlpatterns = [
    re_path(r"^ws/noc/$", NocWebSocketConsumer.as_asgi()),
]
