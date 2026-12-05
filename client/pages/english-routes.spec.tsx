import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import Portfolio from "./Portfolio";
import Trade from "./Trade";

describe("english page routes", () => {
  const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");

  it("keeps the Korean and English trade and portfolio routes", () => {
    expect(app).toContain(
      '<Route path="/trade" element={<Trade locale="ko" />} />',
    );
    expect(app).toContain(
      '<Route path="/en/trade" element={<Trade locale="en" />} />',
    );
    expect(app).toContain('<Route path="/portfolio" element={<Portfolio />} />');
    expect(app).toContain(
      '<Route path="/en/portfolio" element={<Portfolio />} />',
    );
  });

  it("renders the English trade ticket and the Korean trade ticket", () => {
    const english = renderToStaticMarkup(
      createElement(MemoryRouter, null, createElement(Trade, { locale: "en" })),
    );
    const korean = renderToStaticMarkup(
      createElement(MemoryRouter, null, createElement(Trade, { locale: "ko" })),
    );

    expect(english).toContain("Place buy order");
    expect(english).not.toContain("매수 주문하기");
    expect(korean).toContain("매수 주문하기");
  });

  it("renders the English portfolio case study", () => {
    const html = renderToStaticMarkup(
      createElement(MemoryRouter, null, createElement(Portfolio)),
    );
    expect(html).toContain("Assetflow");
  });
});
