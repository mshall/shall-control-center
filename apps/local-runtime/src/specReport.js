// Print-ready branded Smart Spec report. All content comes from the stored
// specification and is escaped; this is a snapshot, not implementation proof.
import { SPEC_SECTIONS } from '@shall/shall-product';
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const titleCase = (key) => key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
const text = (v) => esc(v).replace(/\n/g, '<br>');

export function renderSpecReportHtml(spec, { brand = {}, generatedAt = new Date().toISOString() } = {}) {
  const accent = /^#[0-9a-fA-F]{3,8}$/.test(brand?.colors?.light?.accent || '') ? brand.colors.light.accent : '#FF6B35';
  const name = esc(brand?.appName || 'Shall Control Center'); const organization = esc(brand?.organizationName || 'Shall');
  const requirements = (spec.requirements || []).map((r) => `<li><span class="badge">${esc(r.classification)}</span> <strong>${esc(r.key)}</strong>${r.section ? ` <span class="muted">(${esc(r.section)})</span>` : ''}: ${text(r.wording)}</li>`).join('') || '<li>No requirements recorded.</li>';
  const counts = (spec.classificationCounts || {});
  const countItems = Object.entries(counts).map(([k, v]) => `<div class="stat"><strong>${esc(v)}</strong><span>${esc(k)}</span></div>`).join('');
  const sections = SPEC_SECTIONS.map((key) => { const value = spec.sections?.[key]; if (!value || (Array.isArray(value) && !value.length)) return ''; const body = Array.isArray(value) ? `<ul>${value.map((item) => `<li>${text(item)}</li>`).join('')}</ul>` : `<p>${text(value)}</p>`; return `<section><h2>${esc(titleCase(key))}</h2>${body}</section>`; }).join('');
  const evidence = spec.evidence ? `<section><h2>Verification evidence</h2><p>${text(spec.evidence)}</p></section>` : '';
  const approval = spec.approvedBy ? `Approved by ${esc(spec.approvedBy)}${spec.approvedAt ? ` at ${esc(spec.approvedAt)}` : ''}` : 'Not recorded as approved';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${name} — ${esc(spec.title)} — specification</title>
<link rel="icon" type="image/png" sizes="32x32" href="/assets/brand/favicon-32.png"><link rel="icon" type="image/png" sizes="192x192" href="/assets/brand/icon-192.png">
<style>
:root{--bg:#faf7f1;--surface:#fffdf8;--ink:#2c241d;--muted:#76695e;--line:#e6dbcb;--accent:${accent};--accentSoft:#fff0e5}
@media (prefers-color-scheme:dark){:root{--bg:#171512;--surface:#211d18;--ink:#f4ede3;--muted:#baa994;--line:#40372d;--accentSoft:#3a2418}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{max-width:900px;margin:0 auto;padding:40px 28px 56px}header{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;border-bottom:2px solid var(--accent);padding-bottom:22px;margin-bottom:24px}
.logo img{display:block;width:238px;height:76px}.logo .dark{display:none}@media (prefers-color-scheme:dark){.logo .light{display:none}.logo .dark{display:block}}
.meta{text-align:right;color:var(--muted);font-size:12px;line-height:1.6}h1{font-family:Georgia,serif;font-size:34px;line-height:1.15;margin:0 0 8px}h2{font-family:Georgia,serif;font-size:22px;margin:26px 0 8px}h3{font-family:Georgia,serif;font-size:18px;margin:18px 0 6px}p{margin:8px 0;color:var(--muted)}
.lead{font-size:17px;color:var(--ink);max-width:720px}.muted{color:var(--muted)}.badge{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:2px 7px;font-size:11px;margin-right:4px;background:var(--surface)}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:18px 0}.stat{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:11px}.stat strong{display:block;font-size:23px;color:var(--accent)}.stat span{color:var(--muted);font-size:11px;overflow-wrap:anywhere}
.callout{background:var(--accentSoft);border:1px solid var(--line);border-radius:12px;padding:13px 15px;margin:14px 0}ul{padding-left:20px}li{margin:6px 0}section{break-inside:avoid}
footer{margin-top:34px;padding-top:14px;border-top:1px solid var(--line);font-size:12px;color:var(--muted)}.print{background:var(--accent);color:white;border:0;border-radius:10px;padding:9px 14px;font:inherit;cursor:pointer}
@page{size:A4;margin:16mm}@media print{body{background:#fff;color:#201a15}.logo .dark{display:none}.logo .light{display:block}.print{display:none}.callout{background:#fff}a{color:inherit;text-decoration:none}}
</style></head><body><main>
<header><div class="logo"><img class="light" src="/assets/brand/logo-light.svg" alt="Shall"><img class="dark" src="/assets/brand/logo-dark.svg" alt="Shall"></div><div class="meta">${organization}<br>Smart Spec Builder report<br>${esc(generatedAt)}</div></header>
<h1>${esc(spec.title)}</h1>
<p class="lead">${text(spec.idea)}</p>
<p><button class="print" onclick="window.print()">Print / save as PDF</button></p>
<div class="callout"><strong>Specification record only.</strong> Status ${esc(spec.status)} · version ${esc(spec.version)} · ${approval}${spec.missionId ? ` · linked mission ${esc(spec.missionId)}` : ''}. This printable report is generated from the stored record; it is not a claim that the specification is implemented or independently verified.</div>
<div class="stats">${countItems}</div>
<h2>Classified requirements</h2><ul>${requirements}</ul>
${sections}${evidence}
<footer>Generated by ${name} · Local Smart Spec Builder report · ${esc(generatedAt)} · Specification ${esc(spec.id)} v${esc(spec.version)}. Suggestions, assumptions and dependencies are labeled and are not silently owner-approved scope.</footer>
</main></body></html>`;
}
