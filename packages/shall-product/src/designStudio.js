// V5 Shall Design Studio — design systems, tokens, component inventory and
// visual annotations with explicit review checks (no auto code changes).
import { randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
export const DESIGN_TOKEN_TYPES = ['color','typography','spacing','radius','motion','shadow','other'];
export const DESIGN_COMPONENT_STATUSES = ['planned','implemented','reviewed'];
export const DESIGN_ANNOTATION_STATUSES = ['open','accepted','resolved','rejected'];
const text = (value, name, max = 4000, required = false) => {
  if (value == null && !required) return null;
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) throw new Error(`${name} must be text of at most ${max} characters`);
  return value.trim();
};

export class DesignStudioService {
  constructor(db) { this.db = db; }
  #systemRow(id) { return this.db.prepare('SELECT * FROM design_systems WHERE id = ?').get(id) ?? null; }
  #tokens(systemId) {
    return this.db.prepare('SELECT * FROM design_tokens WHERE system_id = ? ORDER BY token_type, name').all(systemId).map((t) => ({
      id: t.id, systemId: t.system_id, tokenType: t.token_type, name: t.name, value: t.value ?? null,
      lightValue: t.light_value ?? null, darkValue: t.dark_value ?? null, description: t.description ?? null, createdAt: t.created_at, updatedAt: t.updated_at,
    }));
  }
  #components(systemId) {
    return this.db.prepare('SELECT * FROM design_components WHERE system_id = ? ORDER BY name').all(systemId).map((c) => ({
      id: c.id, systemId: c.system_id, name: c.name, purpose: c.purpose ?? null, status: c.status,
      accessibilityNotes: c.accessibility_notes ?? null, rtlNotes: c.rtl_notes ?? null, sourceRef: c.source_ref ?? null, createdAt: c.created_at, updatedAt: c.updated_at,
    }));
  }
  #annotations(systemId) {
    return this.db.prepare('SELECT * FROM design_annotations WHERE system_id = ? ORDER BY created_at DESC, rowid DESC').all(systemId).map((a) => ({
      id: a.id, systemId: a.system_id, projectId: a.project_id, pageUrl: a.page_url ?? null, componentName: a.component_name ?? null,
      selector: a.selector ?? null, viewport: a.viewport ?? null, theme: a.theme, language: a.language, comment: a.comment,
      status: a.status, evidence: a.evidence ?? null, createdBy: a.created_by, createdAt: a.created_at, updatedAt: a.updated_at,
    }));
  }
  #checks(row) {
    const tokens = this.#tokens(row.id); const components = this.#components(row.id); const annotations = this.#annotations(row.id);
    const checks = [];
    checks.push(tokens.length ? { id: 'tokens_present', status: 'ok', detail: `${tokens.length} design token(s).` } : { id: 'tokens_present', status: 'warning', detail: 'No design tokens recorded.' });
    const colorMissing = tokens.filter((t) => t.tokenType === 'color' && (!t.lightValue || !t.darkValue));
    checks.push(colorMissing.length ? { id: 'color_light_dark', status: 'warning', detail: `${colorMissing.length} color token(s) need both light and dark values.` } : { id: 'color_light_dark', status: 'ok', detail: 'All recorded color tokens have light and dark values.' });
    checks.push(components.length ? { id: 'components_present', status: 'ok', detail: `${components.length} component(s).` } : { id: 'components_present', status: 'warning', detail: 'No components inventoried.' });
    const missingA11y = components.filter((c) => !c.accessibilityNotes);
    checks.push(missingA11y.length ? { id: 'component_accessibility', status: 'warning', detail: `${missingA11y.length} component(s) lack accessibility notes.` } : { id: 'component_accessibility', status: 'ok', detail: 'Every component has accessibility notes.' });
    const missingRtl = components.filter((c) => !c.rtlNotes);
    checks.push(missingRtl.length ? { id: 'component_rtl', status: 'info', detail: `${missingRtl.length} component(s) lack RTL notes.` } : { id: 'component_rtl', status: 'ok', detail: 'Every component has RTL notes.' });
    const open = annotations.filter((a) => ['open','accepted'].includes(a.status));
    checks.push(open.length ? { id: 'annotation_followups', status: 'info', detail: `${open.length} annotation(s) still open/accepted.` } : { id: 'annotation_followups', status: 'ok', detail: 'No open annotations.' });
    const readyForReview = tokens.length > 0 && components.length > 0 && colorMissing.length === 0 && missingA11y.length === 0 && open.length === 0;
    return { checks, readyForReview, policy: 'Checklist of explicit facts only; no arbitrary design score. Approval never edits source code or publishes assets.' };
  }
  #view(row) {
    if (!row) return null;
    return { id: row.id, projectId: row.project_id, name: row.name, description: row.description ?? null, direction: row.direction ?? null, status: row.status, createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at, tokens: this.#tokens(row.id), components: this.#components(row.id), annotations: this.#annotations(row.id), review: this.#checks(row) };
  }
  createSystem({ projectId, name, description = null, direction = null } = {}) {
    if (!projectId || !this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)) throw new Error('project not found');
    const id = `ds_${randomUUID().slice(0, 12)}`; const at = now();
    try { this.db.prepare('INSERT INTO design_systems (id,project_id,name,description,direction,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').run(id, projectId, text(name, 'name', 160, true), text(description, 'description', 4000), text(direction, 'direction', 4000), 'draft', at, at); }
    catch (error) { if (/UNIQUE/i.test(error.message)) throw new Error('design system name already exists in this project'); throw error; }
    return this.getSystem(id);
  }
  getSystem(id) { return this.#view(this.#systemRow(id)); }
  listSystems({ projectId } = {}) {
    if (!projectId) throw new Error('projectId is required');
    return this.db.prepare('SELECT * FROM design_systems WHERE project_id = ? ORDER BY updated_at DESC LIMIT 200').all(projectId).map((r) => this.#view(r));
  }
  approveSystem(id, { actor = 'owner', notes = null } = {}) {
    const row = this.#systemRow(id); if (!row) throw new Error('design system not found');
    if (row.status === 'archived') throw new Error('archived design system cannot be approved');
    const at = now(); this.db.prepare("UPDATE design_systems SET status='approved', updated_at=? WHERE id=?").run(at, id);
    return this.getSystem(id);
  }
  addToken(systemId, { tokenType, name, value = null, lightValue = null, darkValue = null, description = null } = {}) {
    const row = this.#systemRow(systemId); if (!row) throw new Error('design system not found');
    if (!DESIGN_TOKEN_TYPES.includes(tokenType)) throw new Error('invalid token type');
    const key = text(name, 'name', 120, true);
    const v = text(value, 'value', 500), lv = text(lightValue, 'lightValue', 500), dv = text(darkValue, 'darkValue', 500);
    if (!v && !lv && !dv) throw new Error('token value, lightValue or darkValue is required');
    const existing = this.db.prepare('SELECT id FROM design_tokens WHERE system_id = ? AND token_type = ? AND name = ?').get(systemId, tokenType, key);
    const at = now();
    if (existing) this.db.prepare('UPDATE design_tokens SET value=?, light_value=?, dark_value=?, description=?, updated_at=? WHERE id=?').run(v, lv, dv, text(description, 'description', 2000), at, existing.id);
    else this.db.prepare('INSERT INTO design_tokens (id,system_id,token_type,name,value,light_value,dark_value,description,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(`dt_${randomUUID().slice(0, 12)}`, systemId, tokenType, key, v, lv, dv, text(description, 'description', 2000), at, at);
    this.db.prepare('UPDATE design_systems SET updated_at=? WHERE id=?').run(at, systemId);
    return this.getSystem(systemId);
  }
  addComponent(systemId, { name, purpose = null, status = 'planned', accessibilityNotes = null, rtlNotes = null, sourceRef = null } = {}) {
    const row = this.#systemRow(systemId); if (!row) throw new Error('design system not found');
    if (!DESIGN_COMPONENT_STATUSES.includes(status)) throw new Error('invalid component status');
    const at = now();
    try { this.db.prepare('INSERT INTO design_components (id,system_id,name,purpose,status,accessibility_notes,rtl_notes,source_ref,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(`dc_${randomUUID().slice(0, 12)}`, systemId, text(name, 'name', 160, true), text(purpose, 'purpose', 2000), status, text(accessibilityNotes, 'accessibilityNotes', 3000), text(rtlNotes, 'rtlNotes', 3000), text(sourceRef, 'sourceRef', 1000), at, at); }
    catch (error) { if (/UNIQUE/i.test(error.message)) throw new Error('component name already exists in this design system'); throw error; }
    this.db.prepare('UPDATE design_systems SET updated_at=? WHERE id=?').run(at, systemId);
    return this.getSystem(systemId);
  }
  updateComponent(componentId, { status, accessibilityNotes, rtlNotes } = {}) {
    const row = this.db.prepare('SELECT * FROM design_components WHERE id = ?').get(componentId); if (!row) throw new Error('component not found');
    if (status !== undefined && !DESIGN_COMPONENT_STATUSES.includes(status)) throw new Error('invalid component status');
    this.db.prepare('UPDATE design_components SET status=COALESCE(?,status), accessibility_notes=COALESCE(?,accessibility_notes), rtl_notes=COALESCE(?,rtl_notes), updated_at=? WHERE id=?').run(status ?? null, text(accessibilityNotes, 'accessibilityNotes', 3000), text(rtlNotes, 'rtlNotes', 3000), now(), componentId);
    return this.getSystem(row.system_id);
  }
  addAnnotation(systemId, { pageUrl = null, componentName = null, selector = null, viewport = null, theme = 'light', language = 'en', comment, evidence = null } = {}) {
    const row = this.#systemRow(systemId); if (!row) throw new Error('design system not found');
    if (!['light','dark','system','other'].includes(theme)) throw new Error('invalid annotation theme');
    const id = `da_${randomUUID().slice(0, 12)}`; const at = now();
    this.db.prepare('INSERT INTO design_annotations (id,system_id,project_id,page_url,component_name,selector,viewport,theme,language,comment,status,evidence,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, systemId, row.project_id, text(pageUrl, 'pageUrl', 2000), text(componentName, 'componentName', 160), text(selector, 'selector', 500), text(viewport, 'viewport', 80), theme, text(language, 'language', 30, true), text(comment, 'comment', 6000, true), 'open', text(evidence, 'evidence', 4000), 'owner', at, at);
    this.db.prepare('UPDATE design_systems SET updated_at=? WHERE id=?').run(at, systemId);
    return this.getSystem(systemId);
  }
  updateAnnotation(annotationId, { status } = {}) {
    const row = this.db.prepare('SELECT * FROM design_annotations WHERE id = ?').get(annotationId); if (!row) throw new Error('annotation not found');
    if (!DESIGN_ANNOTATION_STATUSES.includes(status)) throw new Error('invalid annotation status');
    this.db.prepare('UPDATE design_annotations SET status=?, updated_at=? WHERE id=?').run(status, now(), annotationId);
    return this.getSystem(row.system_id);
  }
  exportTokens(systemId) {
    const s = this.getSystem(systemId); if (!s) throw new Error('design system not found');
    return { systemId, name: s.name, tokens: s.tokens, format: 'shall-design-tokens-v1', policy: 'Export contains recorded token values only; no licensed assets or proprietary files are included.' };
  }
}
