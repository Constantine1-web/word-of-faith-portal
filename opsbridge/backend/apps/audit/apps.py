from django.apps import AppConfig
from django.db.backends.signals import connection_created


def _configure_sqlite_connection(sender, connection, **kwargs):
    if connection.vendor == "sqlite":
        with connection.cursor() as cursor:
            cursor.execute("PRAGMA foreign_keys=ON;")
            if connection.settings_dict.get("NAME") != ":memory:":
                cursor.execute("PRAGMA journal_mode=WAL;")


class AuditConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.audit"

    def ready(self) -> None:
        connection_created.connect(_configure_sqlite_connection, dispatch_uid="opsbridge_sqlite_pragmas")
