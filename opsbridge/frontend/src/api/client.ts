const API_BASE = import.meta.env.VITE_API_BASE_URL || "/api/v1";

function getCookie(name: string): string {
  const match = document.cookie.match(new RegExp(`(^|;\\s*)(${name})=([^;]*)`));
  return match ? decodeURIComponent(match[3]) : "";
}

let csrfBootstrapped = false;

export async function ensureCsrfCookie(): Promise<void> {
  if (!csrfBootstrapped || !getCookie("csrftoken")) {
    await fetch(`${API_BASE}/auth/csrf/`, { credentials: "include" });
    csrfBootstrapped = true;
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const method = (options.method || "GET").toUpperCase();
  const isMutation = !["GET", "HEAD", "OPTIONS"].includes(method);
  if (isMutation) {
    await ensureCsrfCookie();
  }

  const headers = new Headers(options.headers || {});
  if (!(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (isMutation) {
    const token = getCookie("csrftoken");
    if (token) {
      headers.set("X-CSRFToken", token);
    }
  }

  const resp = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
    credentials: "include",
  });

  if (!resp.ok) {
    let message = `Request failed (${resp.status})`;
    try {
      const err = await resp.json();
      if (typeof err.detail === "string") {
        message = err.detail;
      } else if (err.non_field_errors?.[0]) {
        message = err.non_field_errors[0];
      } else if (typeof err === "object") {
        const firstVal = Object.values(err)[0];
        if (Array.isArray(firstVal)) message = String(firstVal[0]);
        else if (typeof firstVal === "string") message = firstVal;
      }
    } catch {
      // ignore non-json errors
    }
    throw new Error(message);
  }

  if (resp.status === 204) {
    return {} as T;
  }
  return resp.json() as Promise<T>;
}

export const api = {
  get: <T>(path: string) => apiRequest<T>(path),
  post: <T>(path: string, body?: unknown) =>
    apiRequest<T>(path, {
      method: "POST",
      body: body instanceof FormData ? body : JSON.stringify(body ?? {}),
    }),
  patch: <T>(path: string, body?: unknown) =>
    apiRequest<T>(path, {
      method: "PATCH",
      body: JSON.stringify(body ?? {}),
    }),
  del: <T>(path: string) => apiRequest<T>(path, { method: "DELETE" }),
  baseUrl: API_BASE,
};
