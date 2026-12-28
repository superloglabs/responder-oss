import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProviderGlyph } from "./icons";
import {
  contextProviderMetadata,
  contextProviderSearchText,
} from "./provider-glyphs";

describe("ProviderGlyph", () => {
  it("keeps Supabase discovery metadata with its canonical provider metadata", () => {
    expect(contextProviderMetadata.supabase).toEqual({
      category: "Data & infrastructure",
      searchTerms: "postgres database sql logs",
    });
  });

  it("builds search text only for supported context providers", () => {
    expect(contextProviderSearchText("aws", "AWS", "Cloud accounts")).toContain(
      "Data & infrastructure",
    );
    expect(contextProviderSearchText("unknown", "Unknown", "New provider")).toBeNull();
  });

  it.each([
    ["axiom", "Axiom", "AX"],
    ["betterstack", "Better Stack", "BS"],
    ["clickstack", "ClickStack", "CS"],
    ["cloudflare", "Cloudflare", "CF"],
    ["dash0", "Dash0", "D0"],
    ["datadog", "Datadog", "DD"],
    ["discord", "Discord", "DC"],
    ["github", "GitHub", "GH"],
    ["grafana", "Grafana", "GF"],
    ["honeycomb", "Honeycomb", "HO"],
    ["linear", "Linear", "LI"],
    ["posthog", "PostHog", "PH"],
    ["railway", "Railway", "RW"],
    ["render", "Render", "RE"],
    ["sentry", "Sentry", "SE"],
    ["signoz", "SigNoz", "SZ"],
    ["slack", "Slack", "SL"],
    ["vercel", "Vercel", "▲"],
  ] as const)(
    "renders the %s logo and announces the provider",
    (provider, label, text) => {
      const markup = renderToStaticMarkup(
        createElement(ProviderGlyph, { provider }),
      );

      expect(markup).toContain(`aria-label="${label}"`);
      expect(markup).toContain('role="img"');
      expect(markup).toContain("<svg");
      expect(markup).not.toContain(`>${text}</span>`);
    },
  );

  it("stays decorative when adjacent copy already names the provider", () => {
    const markup = renderToStaticMarkup(
      createElement(ProviderGlyph, {
        decorative: true,
        provider: "google",
      }),
    );

    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain("<svg");
    expect(markup).toContain('fill="#4285f4"');
    expect(markup).not.toContain("aria-label");
    expect(markup).not.toContain("role=");
  });

  it("renders the Upstash brand mark instead of a text abbreviation", () => {
    const markup = renderToStaticMarkup(
      createElement(ProviderGlyph, { provider: "upstash" }),
    );

    expect(markup).toContain('aria-label="Upstash"');
    expect(markup).toContain('class="providerGlyph__logo"');
    expect(markup).toContain("#00E9A3");
    expect(markup).not.toContain(">UP</span>");
  });

  it("renders the official PostHog mark in its brand colors", () => {
    const markup = renderToStaticMarkup(
      createElement(ProviderGlyph, { provider: "posthog" }),
    );

    expect(markup).toContain('class="providerGlyph__logo"');
    expect(markup).toContain("#1d4aff");
    expect(markup).toContain("#f54e00");
    expect(markup).toContain("#f9bd2b");
  });

  it("keeps a text glyph for custom MCP servers", () => {
    const markup = renderToStaticMarkup(
      createElement(ProviderGlyph, { provider: "custom_mcp" }),
    );

    expect(markup).toContain(">MCP</span>");
    expect(markup).not.toContain("<svg");
  });

  it("renders the official Langfuse icon instead of a text abbreviation", () => {
    const markup = renderToStaticMarkup(
      createElement(ProviderGlyph, { provider: "langfuse" }),
    );

    expect(markup).toContain('aria-label="Langfuse"');
    expect(markup).toContain('class="providerGlyph__logo"');
    expect(markup).toContain("#FF5D5F");
    expect(markup).toContain("#4E9CFF");
    expect(markup).not.toContain(">LF</span>");
  });

  it("renders the Braintrust mark instead of a text abbreviation", () => {
    const markup = renderToStaticMarkup(
      createElement(ProviderGlyph, { provider: "braintrust" }),
    );

    expect(markup).toContain('aria-label="Braintrust"');
    expect(markup).toContain("<svg");
  });

  it("renders the official Supabase mark instead of a text abbreviation", () => {
    const markup = renderToStaticMarkup(
      createElement(ProviderGlyph, { provider: "supabase" }),
    );

    expect(markup).toContain('aria-label="Supabase"');
    expect(markup).toContain('class="providerGlyph__logo"');
    expect(markup).toContain("#249361");
    expect(markup).toContain("#3ECF8E");
    expect(markup).not.toContain(">SB</span>");
  });

  it("renders the official AWS mark instead of a text abbreviation", () => {
    const markup = renderToStaticMarkup(
      createElement(ProviderGlyph, { provider: "aws" }),
    );

    expect(markup).toContain('aria-label="AWS"');
    expect(markup).toContain("providerGlyph--aws");
    expect(markup).toContain('class="providerGlyph__asset"');
    expect(markup).not.toContain(">AWS</span>");
  });

  it("renders the Google mark for Google Cloud", () => {
    const markup = renderToStaticMarkup(
      createElement(ProviderGlyph, { provider: "gcp" }),
    );

    expect(markup).toContain('aria-label="Google Cloud"');
    expect(markup).toContain("providerGlyph--gcp");
    expect(markup).toContain("#4285f4");
    expect(markup).not.toContain(">GCP</span>");
  });
});
