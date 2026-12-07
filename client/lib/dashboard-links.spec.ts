import { describe, expect, it } from "vitest";
import {
  dashboardDestinations,
  isEnglishDashboardPath,
} from "./dashboard-links";

describe("dashboard destinations", () => {
  it("keeps the Korean portfolio and trade paths", () => {
    expect(dashboardDestinations("/")).toEqual({
      portfolio: "/portfolio",
      trade: "/trade",
    });
    expect(dashboardDestinations("/trade")).toEqual({
      portfolio: "/portfolio",
      trade: "/trade",
    });
    expect(isEnglishDashboardPath("/")).toBe(false);
  });

  it("uses the English paths on the English dashboard", () => {
    expect(dashboardDestinations("/en")).toEqual({
      portfolio: "/en/portfolio",
      trade: "/en/trade",
    });
    expect(dashboardDestinations("/en/trade")).toEqual({
      portfolio: "/en/portfolio",
      trade: "/en/trade",
    });
    expect(isEnglishDashboardPath("/en/portfolio")).toBe(true);
  });
});
