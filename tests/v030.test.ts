import { describe, expect, it } from "vitest";
import { analyzePromptCache, buildDemoRequests, optimizeOpenAIPayload, renderCacheMarkdown } from "../src/index.js";

describe("promptcache v0.3.0 — OpenAI optimizer & Markdown report", () => {
  it("optimizes OpenAI payloads without Anthropic cache_control blocks and renders Markdown", () => {
    const demo = buildDemoRequests();
    const o0 = optimizeOpenAIPayload(demo[0]);
    const o1 = optimizeOpenAIPayload(demo[1]);
    expect(typeof o0.payload.system).toBe("string");
    expect(o0.extractedVolatileLines.length).toBe(2);

    const after = analyzePromptCache([o0.payload, o1.payload], { model: "gpt-4.1" });
    expect(after.avgCacheHitRatePct).toBeGreaterThan(95);
    expect(renderCacheMarkdown(after)).toContain("### ⚡ promptcache Report");
  });
});
