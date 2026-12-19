import fs from "node:fs";
import path from "node:path";
import {
  analyzePromptCache,
  buildDemoRequests,
  loadRequestsJsonl,
  optimizeAnthropicPayload,
  optimizeOpenAIPayload,
  renderCacheMarkdown,
  renderReport,
  type LlmRequestPayload,
} from "./analyzer.js";
import { renderCacheHtml } from "./html.js";

function argVal(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("-h") || args.includes("--help")) {
    console.log(`promptcache v0.3.0 — LLM Prompt Caching prefix-breakpoint auditor, wasted-spend calculator & auto-optimizer

Usage:
  promptcache audit <requests.jsonl> [--model claude-sonnet-4] [--min-hit-rate 70] [--markdown] [--html <report.html>] [--json]
  promptcache optimize <request.json> [--provider anthropic|openai] [--out optimized.json]
  promptcache --demo [--markdown] [--html <report.html>] [--json]`);
    return;
  }

  const isMarkdown = args.includes("--markdown");
  const isJson = args.includes("--json");
  const model = argVal(args, "--model");
  const htmlPath = argVal(args, "--html");
  const outPath = argVal(args, "--out") ?? argVal(args, "--output");

  if (args.includes("--demo")) {
    const demo = buildDemoRequests();
    const before = analyzePromptCache(demo, { model });
    const opt0 = optimizeAnthropicPayload(demo[0]);
    const opt1 = optimizeAnthropicPayload(demo[1]);
    const after = analyzePromptCache([opt0.payload, opt1.payload], { model });

    if (htmlPath) {
      const dest = path.resolve(htmlPath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, renderCacheHtml(before, "promptcache Demo — Before Optimization"), "utf8");
      console.log(`Wrote HTML cache waterfall report to ${htmlPath}`);
    } else if (isMarkdown) {
      console.log(renderCacheMarkdown(before));
    } else if (isJson) {
      console.log(JSON.stringify({ before, after, changes: opt0.changes }, null, 2));
    } else {
      console.log("=== BEFORE OPTIMIZATION ===");
      console.log(renderReport(before));
      console.log("\n=== AFTER AUTO-OPTIMIZE (Anthropic cache_control + volatile line relocation + tool sort) ===");
      console.log(renderReport(after));
    }
    return;
  }

  const cmd = args[0];
  const rest = args.slice(1);
  const flagsWithValues = new Set(["--model", "--min-hit-rate", "--out", "--output", "--html", "--provider"]);
  const fileArg = rest.find((a, i) => !a.startsWith("-") && !flagsWithValues.has(rest[i - 1] ?? ""));

  if (!fileArg) {
    console.error(`Error: provide an input file for \`promptcache ${cmd}\``);
    process.exitCode = 2;
    return;
  }

  if (cmd === "audit") {
    const reqs = loadRequestsJsonl(path.resolve(fileArg));
    const report = analyzePromptCache(reqs, { model });
    if (htmlPath) {
      const dest = path.resolve(htmlPath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, renderCacheHtml(report), "utf8");
      console.log(`Wrote HTML cache waterfall report to ${htmlPath}`);
    } else {
      console.log(isJson ? JSON.stringify(report, null, 2) : isMarkdown ? renderCacheMarkdown(report) : renderReport(report));
    }
    const minHitRaw = argVal(rest, "--min-hit-rate");
    if (minHitRaw && Number.isFinite(Number(minHitRaw)) && report.avgCacheHitRatePct < Number(minHitRaw)) {
      process.exitCode = 1;
    }
    return;
  }

  if (cmd === "optimize") {
    const provider = (argVal(rest, "--provider") ?? "anthropic").toLowerCase();
    const payload = JSON.parse(fs.readFileSync(path.resolve(fileArg), "utf8")) as LlmRequestPayload;
    const res = provider === "openai" ? optimizeOpenAIPayload(payload) : optimizeAnthropicPayload(payload);
    const serialized = JSON.stringify(res.payload, null, 2);
    if (outPath) {
      const dest = path.resolve(outPath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, serialized + "\n", "utf8");
      console.log(`Optimized payload written to ${outPath} (${res.changes.length} change(s)).`);
    } else {
      console.log(serialized);
    }
    return;
  }

  console.error(`Unknown command: ${cmd}. Run \`promptcache --help\` for usage.`);
  process.exitCode = 2;
}

main();
