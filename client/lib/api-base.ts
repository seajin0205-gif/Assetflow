/**
 * Origin of a separate API server. Unset keeps the current same-origin `/api` paths.
 * A trailing slash is removed so `/api/...` is not joined as `//api/...`.
 */
export function normalizeApiBase(value: string | undefined | null): string {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\/+$/, "");
}

export function readApiBase(explicit?: string): string {
  if (explicit !== undefined) return normalizeApiBase(explicit);
  return normalizeApiBase(import.meta.env?.VITE_API_BASE_URL);
}

export function apiUrl(path: string, base?: string): string {
  const root = base === undefined ? readApiBase() : normalizeApiBase(base);
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${root}${suffix}`;
}

export function quoteStreamUrl(base?: string): string {
  return apiUrl("/api/quotes/stream", base);
}
