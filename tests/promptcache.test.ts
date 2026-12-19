import { describe, expect, it } from "vitest";
import { analyzePromptCache, buildDemoRequests, optimizeAnthropicPayload } from "../src/index.js";

describe("promptcache v0.1.0", () => {
  it("detects timestamp/request_id cache busters and shuffled tools, then boosts hit rate to ~100% after optimize", () => {
    const demo = buildDemoRequests();
    const before = analyzePromptCache(demo, { model: "claude-sonnet-4" });

    expect(before.avgCacheHitRatePct).toBeLessThan(15);
    expect(before.findings.some((f) => f.rule === "PC001-VOLATILE-TIMESTAMP")).toBe(true);
    expect(before.findings.some((f) => f.rule === "PC003-VOLATILE-REQUEST-ID")).toBe(true);
    expect(before.findings.some((f) => f.rule === "PC004-UNSORTED-TOOLS")).toBe(true);
    expect(before.estimatedWastedUsdPer10kTurns).toBeGreaterThan(0);

    const opt0 = optimizeAnthropicPayload(demo[0]);
    const opt1 = optimizeAnthropicPayload(demo[1]);
    expect(opt0.extractedVolatileLines.length).toBe(2);

    const after = analyzePromptCache([opt0.payload, opt1.payload], { model: "claude-sonnet-4" });
    expect(after.avgCacheHitRatePct).toBeGreaterThan(95);
    expect(after.grade).toBe("A");
    expect(after.findings).toHaveLength(0);
  });
});
