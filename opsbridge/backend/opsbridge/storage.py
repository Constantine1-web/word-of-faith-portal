import mimetypes
import os
from urllib.parse import quote, urlencode
import requests
from django.core.files.base import ContentFile
from django.core.files.storage import Storage
from django.utils.deconstruct import deconstructible

DEFAULT_BLOB_API_URL = "https://vercel.com/api/blob"
BLOB_API_VERSION = "13"


def _normalize_store_id(store_id: str) -> str:
    cleaned = (store_id or "").strip()
    return cleaned[len("store_") :] if cleaned.startswith("store_") else cleaned


def _parse_store_id_from_token(token: str) -> str:
    parts = (token or "").strip().split("_")
    return parts[3] if len(parts) >= 4 else ""


@deconstructible
class VercelBlobStorage(Storage):
    """Django Storage backend for Vercel Blob (private or public stores).

    Supports both BLOB_READ_WRITE_TOKEN and Vercel OIDC (VERCEL_OIDC_TOKEN + BLOB_STORE_ID).
    """

    def __init__(
        self,
        token: str | None = None,
        store_id: str | None = None,
        access: str | None = None,
        api_url: str | None = None,
        timeout: int = 20,
    ):
        self._explicit_token = token
        self._explicit_store_id = store_id
        self.access = (access or os.environ.get("VERCEL_BLOB_ACCESS", "private")).strip().lower()
        if self.access not in ("private", "public"):
            self.access = "private"
        self.api_url = (api_url or os.environ.get("VERCEL_BLOB_API_URL") or DEFAULT_BLOB_API_URL).rstrip("/")
        self.timeout = timeout

    def _resolve_auth(self) -> tuple[str, str]:
        rw_token = (self._explicit_token or os.environ.get("BLOB_READ_WRITE_TOKEN", "")).strip()
        if rw_token:
            store_id = _normalize_store_id(self._explicit_store_id or _parse_store_id_from_token(rw_token))
            if not store_id:
                raise ValueError("Unable to extract Vercel Blob store ID from BLOB_READ_WRITE_TOKEN.")
            return rw_token, store_id

        oidc_token = os.environ.get("VERCEL_OIDC_TOKEN", "").strip()
        blob_store_id = _normalize_store_id(self._explicit_store_id or os.environ.get("BLOB_STORE_ID", ""))
        if oidc_token and blob_store_id:
            return oidc_token, blob_store_id

        raise RuntimeError(
            "Vercel Blob credentials not configured. Set BLOB_READ_WRITE_TOKEN or BLOB_STORE_ID + VERCEL_OIDC_TOKEN."
        )

    def _api_headers(self, token: str, store_id: str, extra: dict[str, str] | None = None) -> dict[str, str]:
        headers = {
            "authorization": f"Bearer {token}",
            "x-api-version": BLOB_API_VERSION,
            "x-vercel-blob-store-id": store_id,
        }
        if extra:
            headers.update(extra)
        return headers

    def _blob_url(self, name: str, store_id: str) -> str:
        if name.startswith("https://") or name.startswith("http://"):
            return name
        clean_path = quote(name.lstrip("/"), safe="/")
        return f"https://{store_id}.{self.access}.blob.vercel-storage.com/{clean_path}"

    def _save(self, name: str, content) -> str:
        token, store_id = self._resolve_auth()
        clean_name = name.replace("\\", "/").lstrip("/")
        if hasattr(content, "seek"):
            content.seek(0)
        raw_bytes = content.read()
        if isinstance(raw_bytes, str):
            raw_bytes = raw_bytes.encode("utf-8")

        guessed_type, _ = mimetypes.guess_type(clean_name)
        content_type = getattr(content, "content_type", None) or guessed_type or "application/octet-stream"

        params = urlencode({"pathname": clean_name})
        resp = requests.put(
            f"{self.api_url}/?{params}",
            data=raw_bytes,
            headers=self._api_headers(
                token,
                store_id,
                {
                    "x-vercel-blob-access": self.access,
                    "x-add-random-suffix": "0",
                    "x-allow-overwrite": "1",
                    "x-content-type": content_type,
                },
            ),
            timeout=self.timeout,
        )
        resp.raise_for_status()
        payload = resp.json()
        return payload.get("pathname") or clean_name

    def _open(self, name: str, mode: str = "rb"):
        token, store_id = self._resolve_auth()
        blob_url = self._blob_url(name, store_id)
        resp = requests.get(
            blob_url,
            headers={"authorization": f"Bearer {token}"},
            timeout=self.timeout,
        )
        if resp.status_code == 404:
            raise FileNotFoundError(f"Blob '{name}' not found in Vercel Blob store.")
        resp.raise_for_status()
        return ContentFile(resp.content, name=os.path.basename(name))

    def exists(self, name: str) -> bool:
        token, store_id = self._resolve_auth()
        blob_url = self._blob_url(name, store_id)
        params = urlencode({"url": blob_url})
        resp = requests.get(
            f"{self.api_url}?{params}",
            headers=self._api_headers(token, store_id),
            timeout=self.timeout,
        )
        if resp.status_code == 404:
            return False
        resp.raise_for_status()
        return True

    def delete(self, name: str) -> None:
        token, store_id = self._resolve_auth()
        blob_url = self._blob_url(name, store_id)
        resp = requests.post(
            f"{self.api_url}/delete",
            json={"urls": [blob_url]},
            headers=self._api_headers(token, store_id, {"content-type": "application/json"}),
            timeout=self.timeout,
        )
        if resp.status_code != 404:
            resp.raise_for_status()

    def size(self, name: str) -> int:
        token, store_id = self._resolve_auth()
        blob_url = self._blob_url(name, store_id)
        params = urlencode({"url": blob_url})
        resp = requests.get(
            f"{self.api_url}?{params}",
            headers=self._api_headers(token, store_id),
            timeout=self.timeout,
        )
        if resp.status_code == 404:
            raise FileNotFoundError(f"Blob '{name}' not found.")
        resp.raise_for_status()
        return int(resp.json().get("size", 0))

    def url(self, name: str) -> str:
        _, store_id = self._resolve_auth()
        return self._blob_url(name, store_id)
