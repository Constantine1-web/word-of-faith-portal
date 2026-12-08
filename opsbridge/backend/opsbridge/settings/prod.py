import os
from .base import *  # noqa: F403
from .base import _env_bool

DEBUG = False
IS_VERCEL = bool(os.environ.get("VERCEL"))

if IS_VERCEL:
    for _host in (
        ".vercel.app",
        os.environ.get("VERCEL_URL", "").strip(),
        os.environ.get("VERCEL_BRANCH_URL", "").strip(),
        os.environ.get("VERCEL_PROJECT_PRODUCTION_URL", "").strip(),
    ):
        if _host and _host not in ALLOWED_HOSTS:  # noqa: F405
            ALLOWED_HOSTS.append(_host)  # noqa: F405

    for _origin_host in (
        os.environ.get("VERCEL_URL", "").strip(),
        os.environ.get("VERCEL_BRANCH_URL", "").strip(),
        os.environ.get("VERCEL_PROJECT_PRODUCTION_URL", "").strip(),
    ):
        if _origin_host:
            _origin = f"https://{_origin_host}"
            if _origin not in CSRF_TRUSTED_ORIGINS:  # noqa: F405
                CSRF_TRUSTED_ORIGINS.append(_origin)  # noqa: F405
            if _origin not in CORS_ALLOWED_ORIGINS:  # noqa: F405
                CORS_ALLOWED_ORIGINS.append(_origin)  # noqa: F405

    if "https://*.vercel.app" not in CSRF_TRUSTED_ORIGINS:  # noqa: F405
        CSRF_TRUSTED_ORIGINS.append("https://*.vercel.app")  # noqa: F405
    CORS_ALLOWED_ORIGIN_REGEXES = [r"^https://.*\.vercel\.app$"]

    if "CELERY_BROKER_URL" not in os.environ:
        CELERY_TASK_ALWAYS_EAGER = True
        CELERY_TASK_EAGER_PROPAGATES = True

SESSION_COOKIE_SECURE = _env_bool("SESSION_COOKIE_SECURE", IS_VERCEL)  # noqa: F405
CSRF_COOKIE_SECURE = _env_bool("CSRF_COOKIE_SECURE", IS_VERCEL)  # noqa: F405
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
SECURE_BROWSER_XSS_FILTER = True
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = "same-origin"
X_FRAME_OPTIONS = "DENY"
