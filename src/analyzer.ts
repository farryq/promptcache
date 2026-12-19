import fs from "node:fs";

export interface PromptMessage {
  role: string;
  content: string | Array<Record<string, unknown>>;
}

export interface LlmRequestPayload {
  model?: string;
  system?: string | Array<Record<string, unknown>>;
  tools?: Array<Record<string, unknown>>;
  messages: PromptMessage[];
}

export interface CacheBusterFinding {
  rule: string;
  severity: "high" | "medium";
  turnIndex: number;
  offsetChars: number;
  snippet: string;
  message: string;
  fix: string;
}

export interface TurnCacheStat {
  turn: number;
  totalPrefixTokens: number;
  sharedPrefixTokens: number;
  hitRatePct: number;
  firstDiffOffset: number;
  bustedBy?: string;
}

export interface PromptCacheReport {
  model: string;
  turnsAnalyzed: number;
  avgPrefixTokens: number;
  avgCacheHitRatePct: number;
  potentialHitRatePct: number;
  wastedTokensPerTurn: number;
  estimatedWastedUsdPer10kTurns: number;
  grade: "A" | "B" | "C" | "D" | "F";
  findings: CacheBusterFinding[];
  turns: TurnCacheStat[];
}

interface ModelCachePricing {
  inputPerMillionUsd: number;
  cacheDiscountRate: number; // e.g. 0.90 = 90% off cached input tokens
  minCacheableTokens: number;
}

export const MODEL_CACHE_PRICING: Record<string, ModelCachePricing> = {
  "claude-sonnet-4": { inputPerMillionUsd: 3.0, cacheDiscountRate: 0.9, minCacheableTokens: 1024 },
  "claude-3-7-sonnet": { inputPerMillionUsd: 3.0, cacheDiscountRate: 0.9, minCacheableTokens: 1024 },
  "claude-opus-4": { inputPerMillionUsd: 15.0, cacheDiscountRate: 0.9, minCacheableTokens: 1024 },
  "claude-haiku-3-5": { inputPerMillionUsd: 0.8, cacheDiscountRate: 0.9, minCacheableTokens: 2048 },
  "gpt-4o": { inputPerMillionUsd: 2.5, cacheDiscountRate: 0.5, minCacheableTokens: 1024 },
  "gpt-4.1": { inputPerMillionUsd: 2.0, cacheDiscountRate: 0.75, minCacheableTokens: 1024 },
  "gemini-2.5-pro": { inputPerMillionUsd: 1.25, cacheDiscountRate: 0.75, minCacheableTokens: 1024 },
};

const VOLATILE_PATTERNS: Array<{ id: string; label: string; regex: RegExp; fix: string }> = [
  {
    id: "PC001-VOLATILE-TIMESTAMP",
    label: "ISO / date-time timestamp",
    regex: /\b20\d{2}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\b/,
    fix: "Move current date/time out of the system prompt into the final user message (or round to day-level).",
  },
  {
    id: "PC002-VOLATILE-UUID",
    label: "UUID / random trace ID",
    regex: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
    fix: "Remove per-request UUIDs/session IDs from the static prefix; pass them in the latest user turn.",
  },
  {
    id: "PC003-VOLATILE-REQUEST-ID",
    label: "dynamic request_id / trace_id / nonce",
    regex: /\b(?:request_id|req_id|trace_id|session_id|nonce)\s*[:=]\s*["']?[A-Za-z0-9_-]{6,}["']?/i,
    fix: "Strip per-request identifiers from system instructions so the KV prefix stays byte-identical.",
  },
];

export function estimateTokens(text: string): number {
  return Math.max(0, Math.ceil(text.length / 3.8));
}

function stringifyContent(content: string | Array<Record<string, unknown>> | undefined): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  return content
    .map((block) => (typeof block.text === "string" ? block.text : JSON.stringify(block)))
    .join("\n");
}

function serializePrefix(req: LlmRequestPayload): string {
  const parts: string[] = [];
  if (req.system) {
    parts.push(`[SYSTEM]\n${stringifyContent(req.system)}`);
  }
  if (req.tools && req.tools.length > 0) {
    parts.push(`[TOOLS]\n${JSON.stringify(req.tools)}`);
  }
  for (const m of req.messages) {
    parts.push(`[${m.role.toUpperCase()}]\n${stringifyContent(m.content)}`);
  }
  return parts.join("\n\n");
}

function longestCommonPrefixOffset(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

function classifyDiffWindow(windowText: string): { id: string; label: string; fix: string } | undefined {
  for (const p of VOLATILE_PATTERNS) {
    if (p.regex.test(windowText)) return { id: p.id, label: p.label, fix: p.fix };
  }
  return undefined;
}

function toolOrderChanged(prev?: Array<Record<string, unknown>>, cur?: Array<Record<string, unknown>>): boolean {
  if (!prev || !cur || prev.length !== cur.length || prev.length < 2) return false;
  const pNames = prev.map((t) => String(t.name ?? (t.function as Record<string, unknown> | undefined)?.name ?? ""));
  const cNames = cur.map((t) => String(t.name ?? (t.function as Record<string, unknown> | undefined)?.name ?? ""));
  if (pNames.join("|") === cNames.join("|")) return false;
  return [...pNames].sort().join("|") === [...cNames].sort().join("|");
}

export function normalizeRequestPayload(raw: LlmRequestPayload): LlmRequestPayload {
  // Hoist leading OpenAI role:"system" message(s) into top-level `system` for unified prefix analysis
  if (!raw.system && Array.isArray(raw.messages) && raw.messages.length > 0) {
    const sysParts: string[] = [];
    const restMessages: PromptMessage[] = [];
    let stillLeading = true;
    for (const m of raw.messages) {
      if (stillLeading && m.role === "system") {
        sysParts.push(stringifyContent(m.content));
      } else {
        stillLeading = false;
        restMessages.push(m);
      }
    }
    if (sysParts.length > 0) {
      return {
        ...raw,
        system: sysParts.join("\n\n"),
        messages: restMessages,
      };
    }
  }
  return raw;
}

export function analyzePromptCache(
  requests: LlmRequestPayload[],
  options: { model?: string } = {}
): PromptCacheReport {
  requests = requests.map(normalizeRequestPayload);
  const model = options.model ?? requests[0]?.model ?? "claude-sonnet-4";
  const pricing = MODEL_CACHE_PRICING[model] ?? MODEL_CACHE_PRICING["claude-sonnet-4"];

  const serialized = requests.map(serializePrefix);
  const findings: CacheBusterFinding[] = [];
  const turns: TurnCacheStat[] = [];

  if (requests.length === 0) {
    return {
      model,
      turnsAnalyzed: 0,
      avgPrefixTokens: 0,
      avgCacheHitRatePct: 0,
      potentialHitRatePct: 0,
      wastedTokensPerTurn: 0,
      estimatedWastedUsdPer10kTurns: 0,
      grade: "A",
      findings,
      turns,
    };
  }

  // Static check on turn 0 system prompt for volatile tokens near top
  const firstSys = stringifyContent(requests[0].system);
  if (firstSys) {
    for (const p of VOLATILE_PATTERNS) {
      const m = p.regex.exec(firstSys);
      if (m) {
        findings.push({
          rule: p.id,
          severity: "high",
          turnIndex: 0,
          offsetChars: m.index,
          snippet: m[0],
          message: `Static system prompt contains ${p.label} ("${m[0]}") at char ${m.index}, invalidating prompt cache on every request.`,
          fix: p.fix,
        });
      }
    }
  }

  let sumPrefixTok = 0;
  let sumHitPct = 0;
  let sumWastedTok = 0;
  let cachedTurnCount = 0;

  for (let i = 0; i < requests.length; i++) {
    const curText = serialized[i];
    const curTokens = estimateTokens(curText);
    sumPrefixTok += curTokens;

    if (i === 0) {
      turns.push({
        turn: 1,
        totalPrefixTokens: curTokens,
        sharedPrefixTokens: 0,
        hitRatePct: 0,
        firstDiffOffset: 0,
      });
      continue;
    }

    const prevText = serialized[i - 1];
    const prevTokens = estimateTokens(prevText);
    const diffOffset = longestCommonPrefixOffset(prevText, curText);
    const sharedTokens = estimateTokens(curText.slice(0, diffOffset));
    const cacheableBase = Math.max(1, prevTokens);
    const hitRatePct = Number(Math.min(100, (sharedTokens / cacheableBase) * 100).toFixed(1));
    const wastedTok = Math.max(0, prevTokens - sharedTokens);

    let bustedBy: string | undefined;
    if (toolOrderChanged(requests[i - 1].tools, requests[i].tools)) {
      bustedBy = "PC004-UNSORTED-TOOLS";
      findings.push({
        rule: "PC004-UNSORTED-TOOLS",
        severity: "high",
        turnIndex: i,
        offsetChars: diffOffset,
        snippet: "tools[] order shuffled",
        message: `Turn ${i + 1} reordered identical tool definitions, busting the KV prefix cache.`,
        fix: "Sort tool definitions deterministically by tool name before sending API requests.",
      });
    } else if (hitRatePct < 80) {
      const windowStart = Math.max(0, diffOffset - 40);
      const windowText = curText.slice(windowStart, diffOffset + 100);
      const cause = classifyDiffWindow(windowText);
      if (cause) {
        bustedBy = cause.id;
        findings.push({
          rule: cause.id,
          severity: "high",
          turnIndex: i,
          offsetChars: diffOffset,
          snippet: curText.slice(diffOffset, diffOffset + 48).replace(/\n/g, "\\n"),
          message: `Turn ${i + 1} prefix cache broke at char ${diffOffset} (hit rate dropped to ${hitRatePct}%) due to ${cause.label}.`,
          fix: cause.fix,
        });
      } else if (diffOffset < Math.min(prevText.length, curText.length) * 0.5) {
        bustedBy = "PC005-EARLY-PREFIX-MUTATION";
        findings.push({
          rule: "PC005-EARLY-PREFIX-MUTATION",
          severity: "medium",
          turnIndex: i,
          offsetChars: diffOffset,
          snippet: curText.slice(diffOffset, diffOffset + 48).replace(/\n/g, "\\n"),
          message: `Turn ${i + 1} mutated prefix early at char ${diffOffset} (only ${hitRatePct}% prefix reused).`,
          fix: "Keep system instructions, tool schemas & RAG context strictly immutable at the top; append dynamic state at the end.",
        });
      }
    }

    sumHitPct += hitRatePct;
    sumWastedTok += wastedTok;
    cachedTurnCount++;

    turns.push({
      turn: i + 1,
      totalPrefixTokens: curTokens,
      sharedPrefixTokens: sharedTokens,
      hitRatePct,
      firstDiffOffset: diffOffset,
      ...(bustedBy ? { bustedBy } : {}),
    });
  }

  const avgPrefixTokens = Math.round(sumPrefixTok / requests.length);
  const avgCacheHitRatePct = cachedTurnCount > 0 ? Number((sumHitPct / cachedTurnCount).toFixed(1)) : 0;
  const wastedTokensPerTurn = cachedTurnCount > 0 ? Math.round(sumWastedTok / cachedTurnCount) : 0;
  const estimatedWastedUsdPer10kTurns = Number(
    ((wastedTokensPerTurn * 10_000) / 1_000_000 * pricing.inputPerMillionUsd * pricing.cacheDiscountRate).toFixed(2)
  );
  const potentialHitRatePct = avgPrefixTokens >= pricing.minCacheableTokens ? 92 : 75;

  const grade: PromptCacheReport["grade"] =
    avgCacheHitRatePct >= 85
      ? "A"
      : avgCacheHitRatePct >= 70
        ? "B"
        : avgCacheHitRatePct >= 50
          ? "C"
          : avgCacheHitRatePct >= 25
            ? "D"
            : "F";

  return {
    model,
    turnsAnalyzed: requests.length,
    avgPrefixTokens,
    avgCacheHitRatePct,
    potentialHitRatePct,
    wastedTokensPerTurn,
    estimatedWastedUsdPer10kTurns,
    grade,
    findings,
    turns,
  };
}

export interface OptimizeResult {
  payload: LlmRequestPayload;
  extractedVolatileLines: string[];
  changes: string[];
}

export function optimizeAnthropicPayload(payload: LlmRequestPayload): OptimizeResult {
  const out: LlmRequestPayload = JSON.parse(JSON.stringify(payload)) as LlmRequestPayload;
  const changes: string[] = [];
  const extractedVolatileLines: string[] = [];

  // 1. Move volatile lines (timestamps/UUIDs/request_id) out of system prompt to tail user message
  if (typeof out.system === "string") {
    const lines = out.system.split("\n");
    const staticLines: string[] = [];
    for (const line of lines) {
      if (VOLATILE_PATTERNS.some((p) => p.regex.test(line))) {
        extractedVolatileLines.push(line.trim());
      } else {
        staticLines.push(line);
      }
    }
    const cleanSystem = staticLines.join("\n").trim();
    out.system = [
      {
        type: "text",
        text: cleanSystem,
        cache_control: { type: "ephemeral" },
      },
    ];
    changes.push("Converted system prompt to Anthropic block with cache_control: { type: 'ephemeral' }.");
    if (extractedVolatileLines.length > 0) {
      changes.push(`Moved ${extractedVolatileLines.length} volatile line(s) out of static system prompt to tail user message.`);
      const note = `[Runtime Context]\n${extractedVolatileLines.join("\n")}`;
      if (out.messages.length > 0 && out.messages[out.messages.length - 1].role === "user" && typeof out.messages[out.messages.length - 1].content === "string") {
        out.messages[out.messages.length - 1].content = `${note}\n\n${out.messages[out.messages.length - 1].content as string}`;
      } else {
        out.messages.push({ role: "user", content: note });
      }
    }
  }

  // 2. Deterministically sort tools by name and attach cache_control to the last tool
  if (Array.isArray(out.tools) && out.tools.length > 0) {
    out.tools.sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")));
    const last = out.tools[out.tools.length - 1];
    last.cache_control = { type: "ephemeral" };
    changes.push(`Sorted ${out.tools.length} tool(s) deterministically and placed cache_control breakpoint on last tool.`);
  }

  return { payload: out, extractedVolatileLines, changes };
}

export function optimizeOpenAIPayload(payload: LlmRequestPayload): OptimizeResult {
  const normalized = normalizeRequestPayload(payload);
  const out: LlmRequestPayload = JSON.parse(JSON.stringify(normalized)) as LlmRequestPayload;
  const changes: string[] = [];
  const extractedVolatileLines: string[] = [];

  if (typeof out.system === "string") {
    const lines = out.system.split("\n");
    const staticLines: string[] = [];
    for (const line of lines) {
      if (VOLATILE_PATTERNS.some((p) => p.regex.test(line))) {
        extractedVolatileLines.push(line.trim());
      } else {
        staticLines.push(line);
      }
    }
    const cleanSystem = staticLines.join("\n").trim();
    out.system = cleanSystem;
    if (extractedVolatileLines.length > 0) {
      changes.push(`Moved ${extractedVolatileLines.length} volatile line(s) out of system prompt for OpenAI automatic prefix caching.`);
      const note = `[Runtime Context]\n${extractedVolatileLines.join("\n")}`;
      if (out.messages.length > 0 && out.messages[out.messages.length - 1].role === "user" && typeof out.messages[out.messages.length - 1].content === "string") {
        out.messages[out.messages.length - 1].content = `${note}\n\n${out.messages[out.messages.length - 1].content as string}`;
      } else {
        out.messages.push({ role: "user", content: note });
      }
    }
  }

  if (Array.isArray(out.tools) && out.tools.length > 0) {
    out.tools.sort((a, b) => {
      const na = String(a.name ?? (a.function as Record<string, unknown> | undefined)?.name ?? "");
      const nb = String(b.name ?? (b.function as Record<string, unknown> | undefined)?.name ?? "");
      return na.localeCompare(nb);
    });
    changes.push(`Sorted ${out.tools.length} tool(s) deterministically for byte-identical KV prefix.`);
  }

  return { payload: out, extractedVolatileLines, changes };
}

export function renderCacheMarkdown(report: PromptCacheReport): string {
  const lines = [
    `### ⚡ promptcache Report (\`${report.model}\`) — **Grade ${report.grade} (${report.avgCacheHitRatePct}% Hit Rate)**`,
    "",
    `| Metric | Value |`,
    `| :--- | ---: |`,
    `| **Turns Analyzed** | ${report.turnsAnalyzed} |`,
    `| **Avg Prefix** | ${report.avgPrefixTokens} tok |`,
    `| **Wasted / Turn** | ${report.wastedTokensPerTurn} tok |`,
    `| **Est. Wasted / 10k Turns** | $${report.estimatedWastedUsdPer10kTurns.toFixed(2)} |`,
    `| **Cache Busters** | ${report.findings.length} |`,
  ];
  return lines.join("\n");
}

export function loadRequestsJsonl(filePath: string): LlmRequestPayload[] {
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return [];
  if (raw.startsWith("[")) return JSON.parse(raw) as LlmRequestPayload[];
  return raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as LlmRequestPayload);
}

export function buildDemoRequests(): LlmRequestPayload[] {
  const largeRules = "You are a senior production reliability engineer. Follow strict zero-downtime deployment rules, validate all SQL migrations, check rollback plans, and cite exact file paths. ".repeat(18);
  const toolsA = [
    { name: "query_metrics", description: "Query Prometheus metrics", input_schema: { type: "object", properties: { q: { type: "string" } } } },
    { name: "read_logs", description: "Read service logs", input_schema: { type: "object", properties: { service: { type: "string" } } } },
  ];
  const toolsB = [toolsA[1], toolsA[0]]; // shuffled!
  return [
    {
      model: "claude-sonnet-4",
      system: `Current time: 2026-12-19T21:00:01Z\nrequest_id: req_99182736\n${largeRules}`,
      tools: toolsA,
      messages: [{ role: "user", content: "Check checkout-api latency." }],
    },
    {
      model: "claude-sonnet-4",
      system: `Current time: 2026-12-19T21:00:14Z\nrequest_id: req_99182999\n${largeRules}`,
      tools: toolsB,
      messages: [
        { role: "user", content: "Check checkout-api latency." },
        { role: "assistant", content: "P99 is 420ms on checkout-api." },
        { role: "user", content: "Inspect recent deploys." },
      ],
    },
  ];
}

export function renderReport(report: PromptCacheReport): string {
  const lines = [
    `promptcache (${report.model}) — Grade ${report.grade} | Avg Hit Rate: ${report.avgCacheHitRatePct}% (potential ~${report.potentialHitRatePct}%)`,
    `  Turns: ${report.turnsAnalyzed} | Avg Prefix: ${report.avgPrefixTokens} tok | Wasted: ${report.wastedTokensPerTurn} tok/turn (~$${report.estimatedWastedUsdPer10kTurns} per 10k turns)`,
  ];

  if (report.findings.length === 0) {
    lines.push("", "  ✓ No prompt-cache busters detected.");
  } else {
    lines.push("", `  Cache Busters (${report.findings.length}):`);
    for (const f of report.findings) {
      lines.push(`  [${f.severity.toUpperCase().padEnd(6)}] ${f.rule} (turn ${f.turnIndex + 1}, char ${f.offsetChars}) — ${f.message}`);
      lines.push(`           Fix: ${f.fix}`);
    }
  }
  return lines.join("\n");
}
