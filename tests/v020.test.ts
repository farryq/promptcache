import { describe, expect, it } from "vitest";
import { analyzePromptCache, normalizeRequestPayload, renderCacheHtml } from "../src/index.js";

describe("promptcache v0.2.0 — OpenAI message normalization & HTML waterfall report", () => {
  it("hoists leading OpenAI system messages and detects cache busters accurately", () => {
    const base = "You are a helpful coding assistant. Follow strict security checks. ".repeat(10);
    const reqs = [
      {
        model: "gpt-4.1",
        messages: [
          { role: "system", content: `Current timestamp: 2026-12-19T21:20:00Z\n${base}` },
          { role: "user", content: "Hello" },
        ],
      },
      {
        model: "gpt-4.1",
        messages: [
          { role: "system", content: `Current timestamp: 2026-12-19T21:20:05Z\n${base}` },
          { role: "user", content: "Hello" },
          { role: "assistant", content: "Hi!" },
          { role: "user", content: "Audit my PR." },
        ],
      },
    ];

    const norm = normalizeRequestPayload(reqs[0]);
    expect(typeof norm.system).toBe("string");
    expect(norm.messages).toHaveLength(1);

    const report = analyzePromptCache(reqs);
    expect(report.findings.some((f) => f.rule === "PC001-VOLATILE-TIMESTAMP")).toBe(true);

    const html = renderCacheHtml(report, "Cache Report <script>x</script>");
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("Turn-by-Turn Prefix Reuse Waterfall");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});
