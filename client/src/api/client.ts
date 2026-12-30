import { type ErrorCode } from '../ws/protocol/schemas';

export class ApiError extends Error {
  constructor(
    public statusCode: number,
    public code: ErrorCode,
    message: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const NO_REFRESH_PATHS = new Set([
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/refresh",
  "/api/auth/logout",
  "/api/auth/verify-email",
]);

let refreshPromise: Promise<boolean> | null = null;

function shouldRefresh(path: string): boolean {
  return !NO_REFRESH_PATHS.has(path.split("?")[0]);
}

async function withRefreshLock<T>(task: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && "locks" in navigator) {
    return navigator.locks.request("wirechat-auth-refresh", task);
  }
  return task();
}

function refreshSession(): Promise<boolean> {
  if (!refreshPromise) {
    refreshPromise = withRefreshLock(async () => {
      const res = await fetch("/api/auth/refresh", {
        method: "POST",
        credentials: "include",
      });
      return res.ok;
    })
      .catch(() => false)
      .finally(() => {
        refreshPromise = null;
      });
  }

  return refreshPromise;
}

function send(path: string, options: { method?: string; body?: unknown }) {
  const { method = "GET", body } = options;
  return fetch(path, {
    method,
    credentials: "include",
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function parseResponse<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(
      res.status,
      data?.error ?? "unknown_error",
      data?.message ?? res.statusText,
      data?.details,
    );
  }

  return data as T;
}

export async function request<T>(
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  let res = await send(path, options);

  if (res.status === 401 && shouldRefresh(path) && await refreshSession()) {
    res = await send(path, options);
  }

  return parseResponse<T>(res);
}
