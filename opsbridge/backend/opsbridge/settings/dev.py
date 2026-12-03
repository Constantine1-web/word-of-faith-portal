import os
from .base import *  # noqa: F403

DEBUG = True
CELERY_TASK_ALWAYS_EAGER = os.environ.get("CELERY_TASK_ALWAYS_EAGER", "true").lower() in ("1", "true", "yes")
CELERY_TASK_EAGER_PROPAGATES = True

if os.environ.get("USE_SQLITE_FALLBACK", "true").lower() in ("1", "true", "yes") or not os.environ.get("POSTGRES_DB"):
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.sqlite3",
            "NAME": BASE_DIR / "db.sqlite3",  # noqa: F405
            "OPTIONS": {"timeout": 20},
        }
    }
