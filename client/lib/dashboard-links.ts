/** Paths that keep the Korean dashboard on its existing destinations. */
export const KOREAN_DASHBOARD_LINKS = {
  portfolio: "/portfolio",
  trade: "/trade",
} as const;

/** Paths used when the current route is the English dashboard. */
export const ENGLISH_DASHBOARD_LINKS = {
  portfolio: "/en/portfolio",
  trade: "/en/trade",
} as const;

export function isEnglishDashboardPath(pathname: string): boolean {
  return pathname === "/en" || pathname.startsWith("/en/");
}

export function dashboardDestinations(pathname: string) {
  return isEnglishDashboardPath(pathname)
    ? ENGLISH_DASHBOARD_LINKS
    : KOREAN_DASHBOARD_LINKS;
}
