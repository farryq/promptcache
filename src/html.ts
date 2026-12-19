import type { PromptCacheReport } from "./analyzer.js";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderCacheHtml(report: PromptCacheReport, title = "promptcache Prefix Waterfall Report"): string {
  const gradeColor: Record<PromptCacheReport["grade"], string> = {
    A: "#22c55e",
    B: "#38bdf8",
    C: "#eab308",
    D: "#f97316",
    F: "#ef4444",
  };
  const accent = gradeColor[report.grade];

  const turnBars = report.turns
    .map((t) => {
      const pct = Math.max(0, Math.min(100, t.hitRatePct));
      const color = t.turn === 1 ? "#64748b" : pct >= 85 ? "#22c55e" : pct >= 50 ? "#eab308" : "#ef4444";
      const tag = t.turn === 1 ? "COLD" : t.bustedBy ? escapeHtml(t.bustedBy) : `${pct}%`;
      return `<tr>
        <td><code>Turn ${t.turn}</code></td>
        <td>${t.totalPrefixTokens} tok</td>
        <td>${t.sharedPrefixTokens} tok</td>
        <td style="width:38%;">
          <div class="bar-bg"><div class="bar-fill" style="width:${pct}%;background:${color};"></div></div>
        </td>
        <td><code>${tag}</code></td>
      </tr>`;
    })
    .join("");

  const findingsHtml =
    report.findings.length === 0
      ? `<p class="ok">No prompt-cache busters detected across ${report.turnsAnalyzed} turn(s).</p>`
      : `<table>
          <thead><tr><th>Severity</th><th>Rule</th><th>Turn / Offset</th><th>Issue &amp; Fix</th></tr></thead>
          <tbody>
            ${report.findings
              .map(
                (f) => `<tr>
                  <td><span class="badge sev-${f.severity}">${f.severity.toUpperCase()}</span></td>
                  <td><code>${escapeHtml(f.rule)}</code></td>
                  <td><code>T${f.turnIndex + 1} @${f.offsetChars}</code></td>
                  <td>
                    <div>${escapeHtml(f.message)}</div>
                    <div class="fix">Fix: ${escapeHtml(f.fix)}</div>
                  </td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0b1020; color: #e2e8f0; line-height: 1.5; }
  .wrap { max-width: 980px; margin: 0 auto; padding: 32px 20px 64px; }
  header { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; margin-bottom: 24px; }
  h1 { margin: 0; font-size: 24px; color: #f8fafc; }
  .sub { color: #94a3b8; font-size: 13px; margin-top: 4px; }
  .pill { display: inline-flex; align-items: center; gap: 10px; padding: 10px 16px; border-radius: 12px; background: #111827; border: 1px solid ${accent}; }
  .grade { font-size: 26px; font-weight: 800; color: ${accent}; }
  .card { background: #111827; border: 1px solid #1f2937; border-radius: 14px; padding: 20px; margin-bottom: 20px; }
  h2 { margin: 0 0 14px; font-size: 16px; color: #f1f5f9; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; }
  .metric { background: #0f172a; border: 1px solid #1e293b; border-radius: 10px; padding: 14px; }
  .label { font-size: 12px; color: #94a3b8; }
  .value { font-size: 22px; font-weight: 700; color: #f8fafc; margin-top: 4px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #1f2937; vertical-align: top; }
  th { color: #94a3b8; background: #0f172a; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; background: #1e293b; padding: 2px 6px; border-radius: 5px; color: #93c5fd; }
  .bar-bg { width: 100%; height: 10px; background: #1e293b; border-radius: 999px; overflow: hidden; }
  .bar-fill { height: 100%; border-radius: 999px; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; }
  .sev-high { background: rgba(239,68,68,.18); color: #fca5a5; border: 1px solid rgba(239,68,68,.4); }
  .sev-medium { background: rgba(234,179,8,.18); color: #fde047; border: 1px solid rgba(234,179,8,.4); }
  .fix { color: #94a3b8; font-size: 12px; margin-top: 4px; }
  .ok { color: #86efac; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>${escapeHtml(title)}</h1>
      <div class="sub">Model: ${escapeHtml(report.model)} &middot; Generated offline by @farryq/promptcache</div>
    </div>
    <div class="pill">
      <span class="grade">${report.grade}</span>
      <div>
        <div style="font-weight:700;color:#f8fafc;">${report.avgCacheHitRatePct}%</div>
        <div style="font-size:12px;color:#94a3b8;">Avg Cache Hit</div>
      </div>
    </div>
  </header>

  <section class="card">
    <h2>Cost &amp; Reuse Summary</h2>
    <div class="grid">
      <div class="metric"><div class="label">Turns Analyzed</div><div class="value">${report.turnsAnalyzed}</div></div>
      <div class="metric"><div class="label">Avg Prefix</div><div class="value">${report.avgPrefixTokens} tok</div></div>
      <div class="metric"><div class="label">Wasted / Turn</div><div class="value">${report.wastedTokensPerTurn} tok</div></div>
      <div class="metric"><div class="label">Wasted / 10k Turns</div><div class="value">$${report.estimatedWastedUsdPer10kTurns}</div></div>
    </div>
  </section>

  <section class="card">
    <h2>Turn-by-Turn Prefix Reuse Waterfall</h2>
    <table>
      <thead><tr><th>Turn</th><th>Prefix Size</th><th>Shared Prefix</th><th>Reuse</th><th>Status</th></tr></thead>
      <tbody>${turnBars}</tbody>
    </table>
  </section>

  <section class="card">
    <h2>Cache-Buster Findings (${report.findings.length})</h2>
    ${findingsHtml}
  </section>
</div>
</body>
</html>`;
}
