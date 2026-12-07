import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { DashboardHeader } from "./dashboard-header";

function header(entry: string) {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: [entry] },
      createElement(DashboardHeader),
    ),
  );
}

function hrefs(html: string) {
  return [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
}

describe("DashboardHeader links", () => {
  it("keeps Korean destinations and the embed behavior", () => {
    const korean = header("/");
    expect(hrefs(korean)).toEqual(expect.arrayContaining(["/portfolio", "/trade"]));
    expect(korean).toContain("New trade");
    expect(korean).toContain("Portfolio");

    const embedded = header("/?embed=1");
    expect(embedded).not.toContain("Portfolio");
    expect(hrefs(embedded)).toContain("/trade");
    expect(hrefs(embedded)).not.toContain("/portfolio");
  });

  it("sends the English dashboard to the English routes", () => {
    const english = header("/en");
    expect(hrefs(english)).toEqual(
      expect.arrayContaining(["/en/portfolio", "/en/trade"]),
    );
    expect(hrefs(english)).not.toContain("/trade");

    const embedded = header("/en?embed=1");
    expect(embedded).not.toContain("Portfolio");
    expect(hrefs(embedded)).toContain("/en/trade");
    expect(hrefs(embedded)).not.toContain("/en/portfolio");
  });
});
