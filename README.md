# promptcache

[![npm version](https://img.shields.io/npm/v/@farryq/promptcache.svg)](https://www.npmjs.com/package/@farryq/promptcache)
[![CI](https://github.com/farryq/promptcache/actions/workflows/ci.yml/badge.svg)](https://github.com/farryq/promptcache/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Zero-dependency **LLM Prompt Caching prefix-breakpoint auditor, wasted-spend calculator & auto-optimizer** for Anthropic `cache_control` and OpenAI automatic prompt caching.

## Why promptcache?

One dynamic timestamp (`2026-12-19T21:00:01Z`), UUID, `request_id`, or shuffled `tools[]` array at the top of your system prompt silently busts the KV prefix cache on **every single turn** — turning a 90% Anthropic cache discount into 0% and wasting thousands of dollars per month.

`promptcache` computes exact longest-common-prefix (LCP) reuse across multi-turn request logs, pinpoints the exact character offset & cache-busting token, estimates wasted USD per 10,000 turns, and auto-optimizes payloads by relocating volatile lines and injecting Anthropic `cache_control: { type: "ephemeral" }` breakpoints.

## Quick Start

```bash
# Audit multi-turn LLM request logs in CI and export a dark-mode HTML prefix waterfall report
npx @farryq/promptcache audit requests.jsonl --model claude-sonnet-4 --min-hit-rate 75 --html cache-report.html

# Auto-optimize a request payload (moves timestamps/UUIDs to tail, sorts tools, injects cache_control)
npx @farryq/promptcache optimize request.json --out request.cached.json

# Run built-in before/after demo
npx @farryq/promptcache --demo
```

## Programmatic API

```ts
import { analyzePromptCache, optimizeAnthropicPayload } from "@farryq/promptcache";

const report = analyzePromptCache(requests, { model: "claude-sonnet-4" });
const { payload, extractedVolatileLines, changes } = optimizeAnthropicPayload(requests[0]);
```

## GitHub Actions

```yaml
- uses: farryq/promptcache@v0.4.0
  with:
    target: requests.jsonl
    provider: anthropic
    markdown-summary: "true"
```

## License

MIT © farryq
