import { CSRF_HEADER_NAME, CSRF_HEADER_VALUE } from "@shared/api";

export async function openDemoSession(baseUrl: string): Promise<string> {
  const response = await fetch(`${baseUrl}/api/auth/demo`, {
    method: "POST",
    headers: { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE },
  });
  if (!response.ok) {
    throw new Error(
      `demo session failed: ${response.status} ${await response.text()}`,
    );
  }
  return sessionCookie(response);
}

export function sessionCookie(response: Response): string {
  const cookies =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [];
  const raw = cookies[0] ?? response.headers.get("set-cookie") ?? "";
  const pair = raw.split(";")[0]?.trim() ?? "";
  if (!pair.includes("=")) throw new Error(`missing session cookie: ${raw}`);
  return pair;
}

export function withSession(
  cookie: string,
  headers: Record<string, string> = {},
): Record<string, string> {
  return {
    cookie,
    [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
    ...headers,
  };
}
