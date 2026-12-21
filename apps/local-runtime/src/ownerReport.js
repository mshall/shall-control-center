// Print-ready, branded owner report. All facts are passed from the live local
// store; this is a snapshot, never a claim of final production readiness.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

export function renderOwnerReportHtml({ brand = {}, counts = {}, generatedAt = new Date().toISOString() } = {}) {
  const accent = /^#[0-9a-fA-F]{3,8}$/.test(brand?.colors?.light?.accent || '') ? brand.colors.light.accent : '#FF6B35';
  const name = esc(brand?.appName || 'Shall Control Center'); const organization = esc(brand?.organizationName || 'Shall');
  const cards = [
    ['Projects', counts.projects], ['Game projects', counts.games], ['Active local models', counts.activeLocalModels],
    ['Detected engines', counts.detectedEngines], ['Queued prompts', counts.queuedPrompts], ['Running prompts', counts.runningPrompts], ['Applied migrations', counts.migrations],
  ].map(([label, value]) => `<div class="stat"><strong>${esc(value ?? '—')}</strong><span>${esc(label)}</span></div>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${name} — owner report</title>
<link rel="icon" type="image/png" sizes="32x32" href="/assets/brand/favicon-32.png"><link rel="icon" type="image/png" sizes="192x192" href="/assets/brand/icon-192.png">
<style>
:root{--bg:#faf7f1;--surface:#fffdf8;--ink:#2c241d;--muted:#76695e;--line:#e6dbcb;--accent:${accent};--accentSoft:#fff0e5}
@media (prefers-color-scheme:dark){:root{--bg:#171512;--surface:#211d18;--ink:#f4ede3;--muted:#baa994;--line:#40372d;--accentSoft:#3a2418}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{max-width:900px;margin:0 auto;padding:40px 28px 56px}header{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;border-bottom:2px solid var(--accent);padding-bottom:22px;margin-bottom:28px}
.logo img{display:block;width:238px;height:76px}.logo .dark{display:none}@media (prefers-color-scheme:dark){.logo .light{display:none}.logo .dark{display:block}}
.meta{text-align:right;color:var(--muted);font-size:12px;line-height:1.6}h1{font-family:Georgia,serif;font-size:34px;line-height:1.15;margin:0 0 8px}h2{font-family:Georgia,serif;font-size:22px;margin:30px 0 10px}p{margin:8px 0;color:var(--muted)}.lead{font-size:17px;color:var(--ink);max-width:680px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:24px 0}.stat{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:16px}.stat strong{display:block;font-size:28px;color:var(--accent)}.stat span{color:var(--muted);font-size:12px}
.callout{background:var(--accentSoft);border:1px solid var(--line);border-radius:14px;padding:16px 18px;margin:16px 0}.callout strong{display:block;margin-bottom:4px}ul{padding-left:20px}li{margin:6px 0}
footer{margin-top:36px;padding-top:16px;border-top:1px solid var(--line);font-size:12px;color:var(--muted)}.print{background:var(--accent);color:white;border:0;border-radius:10px;padding:9px 14px;font:inherit;cursor:pointer}code{background:var(--accentSoft);padding:2px 5px;border-radius:4px}
@page{size:A4;margin:16mm}@media print{body{background:#fff;color:#201a15}.logo .dark{display:none}.logo .light{display:block}.print{display:none}.stats{grid-template-columns:repeat(4,1fr)}.stat,.callout{break-inside:avoid}a{color:inherit;text-decoration:none}}
</style></head><body><main>
<header><div class="logo"><img class="light" src="/assets/brand/logo-light.svg" alt="Shall"><img class="dark" src="/assets/brand/logo-dark.svg" alt="Shall"></div><div class="meta">${organization}<br>Owner report<br>${esc(generatedAt)}</div></header>
<h1>${name} — owner report</h1>
<p class="lead">A branded, print-ready snapshot generated from this local runtime. It summarizes observed state only; it does not fabricate readiness or claim final production completion.</p>
<p><button class="print" onclick="window.print()">Print / save as PDF</button></p>
<div class="stats">${cards}</div>
<h2>What this snapshot means</h2>
<p>Counts come from the canonical local SQLite store at report time. Active local models are Ollama registry rows in active/qualified lifecycle; detected engines are installed engine registry entries other than not_detected. Prompt totals reflect the current queue, not completed work.</p>
<h2>Honest boundaries</h2>
<ul><li>This is a living owner report for a private development build — several production concerns remain partial or owner-dependent.</li><li>No paid provider, real payment, store submission or physical-device release is implied by this snapshot.</li><li>The complete narrative with evidence links, acceptance caveats and owner decisions is <code>docs/implementation/V6_OWNER_REPORT.md</code>.</li></ul>
<h2>Next owner checkpoints</h2>
<ul><li>Release targets, signing keys and store/privacy review.</li><li>Whether paid model/creative capacity should be enabled (default remains $0 and non-charging).</li><li>Engine scope: minimal Godot scaffold vs full reference-game engine parity; desktop/mobile export targets.</li><li>Automation scope: workforce/agent work-item dispatch remains planning-only until authorized.</li></ul>
<footer>Generated by ${name} · Local runtime report · ${esc(generatedAt)} · Approved 53B branding assets are served from /assets/brand/.</footer>
</main></body></html>`;
}
