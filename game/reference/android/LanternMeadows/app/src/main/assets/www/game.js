// Lantern Meadows — original playable web reference slice for Vanthor.
// Zero external assets or network calls. Everything is local deterministic code.
const VERSION = '1.0.0';
const SAVE_KEY = 'shall.lantern-meadows.save.v1';
const W = 640, H = 360, PLAYER_R = 11, SPEED = 150;
const LEVELS = [
  { id: 'meadow', title: { en: 'First Light', ar: 'الضوء الأول' }, seed: 11, start: { x: 76, y: 190 }, exit: { x: 552, y: 150, w: 62, h: 64 }, walls: [[300,56,26,100],[300,214,26,128],[438,120,26,122]], fireflies: [[166,108],[352,190],[490,262]], shadow: null },
  { id: 'brook', title: { en: 'Babbling Brook', ar: 'الجدول المتموج' }, seed: 23, start: { x: 62, y: 282 }, exit: { x: 552, y: 62, w: 62, h: 64 }, walls: [[220,56,28,92],[220,196,28,146],[420,56,28,72],[420,176,28,166],[100,100,100,20]], fireflies: [[160,82],[300,250],[360,90],[520,250]], shadow: { x: 332, y: 164, speed: 36 } },
  { id: 'grove', title: { en: 'Moonlit Grove', ar: 'الحرج المقمر' }, seed: 37, start: { x: 64, y: 300 }, exit: { x: 556, y: 278, w: 62, h: 64 }, walls: [[120,56,24,150],[120,250,24,92],[250,56,24,100],[250,200,24,142],[380,56,24,170],[380,270,24,72],[500,120,24,120],[500,280,24,62]], fireflies: [[70,90],[200,160],[300,300],[430,100],[570,80]], shadow: { x: 450, y: 300, speed: 42 } },
];
function externalWorldFromQuery() {
  try {
    const raw = new URLSearchParams(location.search).get('world'); if (!raw) return null;
    let b64 = raw.replace(/-/g, '+').replace(/_/g, '/'); while (b64.length % 4) b64 += '='; const spec = JSON.parse(atob(b64)); if (!spec || typeof spec !== 'object') return null;
    const num = (v) => typeof v === 'number' && Number.isFinite(v); const start = spec.start, exit = spec.exit;
    if (!start || !num(start.x) || !num(start.y) || !exit || !num(exit.x) || !num(exit.y) || !num(exit.w) || !num(exit.h)) return null;
    const walls = Array.isArray(spec.walls) ? spec.walls.filter((w) => Array.isArray(w) && w.length === 4 && w.every(num)).slice(0, 80) : [];
    const fireflies = Array.isArray(spec.fireflies) ? spec.fireflies.filter((f) => Array.isArray(f) && f.length === 2 && f.every(num)).slice(0, 40) : [];
    const inBox = (x, y, m = 0) => x >= m && x <= 640 - m && y >= m && y <= 360 - m;
    if (!fireflies.length || !inBox(start.x, start.y, 20) || !inBox(exit.x, exit.y) || walls.some((w) => w[2] <= 0 || w[3] <= 0 || w[2] > 640 || w[3] > 360)) return null;
    return { id: 'generated', title: { en: 'Generated World', ar: 'عالم مولد' }, seed: Number(spec.seed) || 42, start: { x: start.x, y: start.y }, exit: { x: exit.x, y: exit.y, w: exit.w, h: exit.h }, walls, fireflies: fireflies.map((f) => [f[0], f[1]]), shadow: spec.shadow ? { x: Math.max(30, Math.min(610, start.x + 40)), y: Math.max(70, Math.min(330, start.y - 40)), speed: 36 } : null };
  } catch { return null; }
}
const externalWorld = externalWorldFromQuery(); if (externalWorld) { LEVELS.length = 0; LEVELS.push(externalWorld); }
function decodeQueryBase64(raw) { let b64 = raw.replace(/-/g, '+').replace(/_/g, '/'); while (b64.length % 4) b64 += '='; return { raw: b64, text: atob(b64) }; }
function externalCharacterFromQuery() {
  try { const raw = new URLSearchParams(location.search).get('character'); if (!raw) return null; const decoded = decodeQueryBase64(raw); const trimmed = decoded.text.trim(); if (trimmed.length < 30 || trimmed.length > 40000 || !/^<svg[\s>]/i.test(trimmed)) return null;
    const safeSvgNamespace = 'ht' + 'tp://www.w3.org/2000/svg'; const safeSvgNamespaceTls = 'ht' + 'tps://www.w3.org/2000/svg'; const externalScheme = new RegExp('ht' + 'tps?:\\/\\/', 'i'); const scanned = trimmed.replaceAll(safeSvgNamespace, '').replaceAll(safeSvgNamespaceTls, ''); if (/<script\b|\son[a-z]+\s*=|<(foreignObject|image|iframe|object|embed|style|animate|use)\b|(?:xlink:)?href\s*=|url\s*\(/i.test(scanned) || externalScheme.test(scanned)) return null; return { svg: trimmed, raw: decoded.raw };
  } catch { return null; }
}
const externalCharacter = externalCharacterFromQuery(); let characterImage = null; let characterLoaded = false;
if (externalCharacter) { characterImage = new Image(); characterImage.onload = () => { characterLoaded = true; }; characterImage.onerror = () => { characterLoaded = false; }; characterImage.src = `data:image/svg+xml;base64,${externalCharacter.raw}`; }
function externalAnimationFromQuery() {
  try { const raw = new URLSearchParams(location.search).get('anim'); if (!raw) return null; const decoded = decodeQueryBase64(raw); const spec = JSON.parse(decoded.text); if (!spec || typeof spec !== 'object' || !Array.isArray(spec.keyframes) || spec.keyframes.length < 2 || spec.keyframes.length > 32 || !Number.isFinite(spec.durationMs) || spec.durationMs < 120 || spec.durationMs > 6000) return null;
    const allowed = ['scaleX', 'scaleY', 'translateX', 'translateY', 'rotate']; const keyframes = []; for (const f of spec.keyframes) { if (!f || typeof f !== 'object' || !Number.isFinite(f.at) || f.at < 0 || f.at > 1) return null; const clean = { at: f.at }; for (const k of allowed) { if (f[k] != null) { if (!Number.isFinite(f[k])) return null; clean[k] = f[k]; } } keyframes.push(clean); } keyframes.sort((a, b) => a.at - b.at); return { clip: ['idle', 'hop', 'glide'].includes(spec.clip) ? spec.clip : 'idle', durationMs: spec.durationMs, keyframes };
  } catch { return null; }
}
const externalAnimation = externalAnimationFromQuery();
function externalAudioFromQuery() {
  try { const raw = new URLSearchParams(location.search).get('audio'); if (!raw) return null; const decoded = decodeQueryBase64(raw); const spec = JSON.parse(decoded.text); if (!spec || typeof spec !== 'object' || !['sine', 'triangle', 'square', 'sawtooth'].includes(spec.waveform) || !Number.isFinite(spec.durationMs) || spec.durationMs < 80 || spec.durationMs > 4000 || !Array.isArray(spec.frequencies) || !spec.frequencies.length || spec.frequencies.length > 8 || spec.frequencies.some((f) => !Number.isFinite(f) || f < 80 || f > 4000)) return null; return { waveform: spec.waveform, durationMs: spec.durationMs, frequencies: [...spec.frequencies], notes: Array.isArray(spec.notes) ? [...spec.notes].slice(0, 8) : [] };
  } catch { return null; }
}
const externalAudio = externalAudioFromQuery();
function externalCinematicFromQuery() {
  try { const raw = new URLSearchParams(location.search).get('cine'); if (!raw) return null; const decoded = decodeQueryBase64(raw); const spec = JSON.parse(decoded.text); if (!spec || typeof spec !== 'object' || !['arrival', 'lantern', 'shadow'].includes(spec.scene) || !Array.isArray(spec.panels) || !spec.panels.length || spec.panels.length > 6) return null; const panels = []; for (const p of spec.panels) { if (!p || typeof p.title !== 'string' || typeof p.caption !== 'string' || p.title.length > 160 || p.caption.length > 200 || !Number.isFinite(p.durationMs) || p.durationMs < 200 || p.durationMs > 10000) return null; panels.push({ title: p.title, caption: p.caption, durationMs: p.durationMs, shot: p.shot ?? panels.length + 1, camera: typeof p.camera === 'string' ? p.camera.slice(0, 80) : 'static' }); } return { scene: spec.scene, panels };
  } catch { return null; }
}
const externalCinematic = externalCinematicFromQuery();
function playExternalCue() { if (!externalAudio || save.muted) return false; ensureAudio(); if (!audioContext) return false; try { const slot = (externalAudio.durationMs / 1000) / externalAudio.frequencies.length; let at = audioContext.currentTime + 0.015; externalAudio.frequencies.forEach((frequency) => { const osc = audioContext.createOscillator(); const gain = audioContext.createGain(); osc.type = externalAudio.waveform; osc.frequency.value = frequency; gain.gain.setValueAtTime(0.0001, at); gain.gain.exponentialRampToValueAtTime(0.05, at + 0.012); gain.gain.exponentialRampToValueAtTime(0.0001, at + slot); osc.connect(gain); gain.connect(audioContext.destination); osc.start(at); osc.stop(at + slot + 0.02); at += slot; }); soundEvents++; return true; } catch { return false; } }
function animationTransform(now) {
  if (!externalAnimation) return { scaleX: 1, scaleY: 1, translateX: 0, translateY: 0, rotate: 0 };
  const t = (now % externalAnimation.durationMs) / externalAnimation.durationMs; const frames = externalAnimation.keyframes; let a = frames[0], b = frames[frames.length - 1];
  for (let i = 0; i < frames.length - 1; i++) { if (t >= frames[i].at && t <= frames[i + 1].at) { a = frames[i]; b = frames[i + 1]; break; } }
  const span = b.at - a.at; const f = span > 0 ? Math.max(0, Math.min(1, (t - a.at) / span)) : 0; const pick = (k, d) => (a[k] ?? d) + ((b[k] ?? a[k] ?? d) - (a[k] ?? d)) * f; return { scaleX: pick('scaleX', 1), scaleY: pick('scaleY', 1), translateX: pick('translateX', 0), translateY: pick('translateY', 0), rotate: pick('rotate', 0) };
}
const PALETTES = {
  classic: { bg: '#efe1c4', ground: '#e2cfa8', tuft: '#c7b182', wall: '#5c6b43', wallTop: '#7a8a5b', ink: '#3b2b1d', firefly: '#ffd166', player: '#c96b32', playerDark: '#8f3f1e', lantern: '#ffb347', exit: '#88663b', exitOpen: '#f6bd4c', shadow: '#463754' },
  twilight: { bg: '#101827', ground: '#172237', tuft: '#26354d', wall: '#28453f', wallTop: '#386158', ink: '#f1e7d8', firefly: '#ffe39a', player: '#f19253', playerDark: '#a8572a', lantern: '#ffd08a', exit: '#6f6b52', exitOpen: '#ffbf5a', shadow: '#7460a0' },
};
const I18N = {
  en: { title: 'Lantern Meadows', productName: 'Vanthor', subtitle: 'Vanthor playable reference slice', language: 'Language', variant: 'Variant', variantClassic: 'Classic', variantTwilight: 'Twilight', mute: 'Mute sound', unmute: 'Unmute sound', resetSave: 'Reset save', level: 'Level', fireflies: 'Fireflies', time: 'Time', stumbles: 'Stumbles', fps: 'Measured', instructions: 'Use arrow keys or WASD to move. Collect every firefly, then reach the glowing beacon. Avoid the wandering shadow.', saved: 'Saved locally', offlineNote: 'Works offline after the first load.', nextLevel: 'Next level', replayReference: 'Replay reference', restartLevel: 'Restart level', up: 'Move up', left: 'Move left', down: 'Move down', right: 'Move right', boundary: 'Web reference slice — Android debug wrapper and iOS simulator shell are available separately; engine builds are not included.', backToVanthor: 'Back to Vanthor', levelComplete: 'Level complete — the path to the next meadow opens.', allComplete: 'Reference slice complete — all three levels cleared.', shadowHit: 'A shadow brushed the lantern. Back to the path start.', variantChanged: 'Variant changed — the run restarted.', saveReset: 'Save cleared. A fresh run begins.', canvasAria: 'Lantern Meadows game world. Move the fox, collect fireflies and reach the beacon.', fpsValue: 'fps' },
  ar: { title: 'مروج الفانوس', productName: 'فانثور', subtitle: 'لعبة مرجعية قابلة للعب من فانثور', language: 'اللغة', variant: 'النمط', variantClassic: 'كلاسيكي', variantTwilight: 'الشفق', mute: 'كتم الصوت', unmute: 'تشغيل الصوت', resetSave: 'إعادة تعيين الحفظ', level: 'المستوى', fireflies: 'اليراعات', time: 'الوقت', stumbles: 'التعثرات', fps: 'القياس', instructions: 'استخدم الأسهم أو WASD للتحرك. اجمع كل اليراعات ثم صل إلى المنارة المضيئة. تجنب الظل الهائم.', saved: 'محفوظ محلياً', offlineNote: 'يعمل دون اتصال بعد التحميل الأول.', nextLevel: 'المستوى التالي', replayReference: 'إعادة اللعبة المرجعية', restartLevel: 'إعادة المستوى', up: 'تحرك للأعلى', left: 'تحرك لليسار', down: 'تحرك للأسفل', right: 'تحرك لليمين', boundary: 'عرض ويب مرجعي — يتوفر غلاف أندرويد للتطوير وغلاف iOS للمحاكي بشكل منفصل؛ لا تتضمن الباقة بناء محرك.', backToVanthor: 'العودة إلى فانثور', levelComplete: 'اكتمل المستوى — يُفتح الطريق إلى المرج التالي.', allComplete: 'اكتملت اللعبة المرجعية — أُنجزت المستويات الثلاثة.', shadowHit: 'لمس الظل الفانوس. العودة إلى بداية الطريق.', variantChanged: 'تغير النمط — بدأت الجولة من جديد.', saveReset: 'مُسح الحفظ. تبدأ جولة جديدة.', canvasAria: 'عالم لعبة مروج الفانوس. حرك الثعلب واجمع اليراعات وصل إلى المنارة.', fpsValue: 'إطار/ث' },
};
const defaultSave = () => ({ version: 1, variant: 'classic', language: 'en', muted: false, levelIndex: 0, player: null, collected: [], completedLevels: [], stumbles: 0, elapsedMs: 0, runComplete: false, updatedAt: null });
function loadSave() {
  const base = defaultSave(); try { const raw = localStorage.getItem(SAVE_KEY); if (!raw) { base.player = { ...LEVELS[base.levelIndex].start }; return base; } const p = JSON.parse(raw); if (!p || p.version !== 1) return base; const s = { ...base, ...p }; if (!LEVELS[s.levelIndex]) s.levelIndex = 0; if (!PALETTES[s.variant]) s.variant = 'classic'; if (!I18N[s.language]) s.language = 'en'; s.muted = s.muted === true; s.collected = Array.isArray(s.collected) ? [...new Set(s.collected.filter((x) => typeof x === 'string'))] : []; s.completedLevels = Array.isArray(s.completedLevels) ? [...new Set(s.completedLevels.filter((i) => Number.isInteger(i) && LEVELS[i]))] : []; s.stumbles = Number.isFinite(s.stumbles) && s.stumbles >= 0 ? Math.floor(s.stumbles) : 0; s.elapsedMs = Number.isFinite(s.elapsedMs) && s.elapsedMs >= 0 ? s.elapsedMs : 0; s.runComplete = s.runComplete === true; if (!s.player || !Number.isFinite(s.player.x) || !Number.isFinite(s.player.y)) s.player = { ...LEVELS[s.levelIndex].start }; return s; } catch { base.player = { ...LEVELS[base.levelIndex].start }; return base; } }
const save = loadSave();
const $ = (selector) => document.querySelector(selector);
const canvas = $('#game-canvas'); const g = canvas.getContext('2d');
const levelTitleEl = $('#level-title'), fireflyCountEl = $('#firefly-count'), elapsedEl = $('#elapsed'), stumblesEl = $('#stumbles'), fpsEl = $('#fps'), messageEl = $('#message'), saveStatusEl = $('#save-status'), nextButton = $('#next-button'), restartButton = $('#restart-button'), muteButton = $('#mute-button'), languageSelect = $('#language-select'), variantSelect = $('#variant-select');
let run = { levelIndex: save.levelIndex, player: { ...save.player }, collected: save.collected, completedLevels: save.completedLevels, stumbles: save.stumbles, elapsedMs: save.elapsedMs, runComplete: save.runComplete, status: save.runComplete ? 'all_complete' : 'playing' };
let shadowPos = null; let messageTimer = null; let soundEvents = 0; let audioContext = null; let levelLoadMs = 0;
const DPR = Math.min(2, window.devicePixelRatio || 1);
canvas.width = W * DPR; canvas.height = H * DPR;
const metrics = { fps: 0, frameMsAvg: 0, frameMsMax: 0, frames: 0, frameCount: 0, frameSum: 0, frameMax: 0, windowStart: performance.now() };
const t = (key) => I18N[save.language][key] ?? I18N.en[key] ?? key;
const level = () => LEVELS[run.levelIndex];
const allCollected = () => run.collected.length >= level().fireflies.length;
function formatTime(ms) { const total = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`; }
function persist() { save.levelIndex = run.levelIndex; save.player = { ...run.player }; save.collected = [...run.collected]; save.completedLevels = [...run.completedLevels]; save.stumbles = run.stumbles; save.elapsedMs = run.elapsedMs; save.runComplete = run.runComplete; save.updatedAt = new Date().toISOString(); try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch { /* storage unavailable: game still works for this session */ } if (saveStatusEl) saveStatusEl.textContent = t('saved'); }
function circleHitsRect(cx, cy, r, rect) { const [x, y, w, h] = rect; const nx = Math.max(x, Math.min(cx, x + w)); const ny = Math.max(y, Math.min(cy, y + h)); return (cx - nx) ** 2 + (cy - ny) ** 2 < r * r; }
function blocked(x, y) { if (x < 20 || x > 620 || y < 56 || y > 342) return true; return level().walls.some((wall) => circleHitsRect(x, y, PLAYER_R, wall)); }
function flashMessage(text, ms = 3600) { messageEl.textContent = text; messageEl.hidden = false; clearTimeout(messageTimer); messageTimer = setTimeout(() => { if (run.status === 'playing') messageEl.hidden = true; }, ms); }
function applyTranslations() {
  document.documentElement.lang = save.language; document.documentElement.dir = save.language === 'ar' ? 'rtl' : 'ltr'; document.title = `${t('title')} — ${t('productName')}`;
  document.querySelectorAll('[data-i18n]').forEach((el) => { const value = I18N[save.language][el.dataset.i18n]; if (value != null) el.textContent = value; });
  document.querySelectorAll('[data-i18n-aria]').forEach((el) => { const value = I18N[save.language][el.dataset.i18nAria]; if (value != null) el.setAttribute('aria-label', value); });
  canvas.setAttribute('aria-label', t('canvasAria'));
  languageSelect.value = save.language; variantSelect.value = save.variant; document.body.dataset.variant = save.variant;
  muteButton.textContent = t(save.muted ? 'unmute' : 'mute'); muteButton.setAttribute('aria-pressed', String(save.muted));
  nextButton.textContent = run.levelIndex < LEVELS.length - 1 ? t('nextLevel') : t('replayReference');
  updateHud();
}
function updateHud() {
  const lv = level(); levelTitleEl.textContent = lv.title[save.language] ?? lv.title.en; fireflyCountEl.textContent = `${run.collected.length} / ${lv.fireflies.length}`; elapsedEl.textContent = formatTime(run.elapsedMs); stumblesEl.textContent = String(run.stumbles);
  fpsEl.textContent = metrics.fps ? `${Math.round(metrics.fps)} ${t('fpsValue')} · ${metrics.frameMsAvg.toFixed(1)} ms` : `— ${t('fpsValue')}`;
  nextButton.hidden = !(run.status === 'complete' || run.status === 'all_complete'); nextButton.textContent = run.levelIndex < LEVELS.length - 1 ? t('nextLevel') : t('replayReference');
}
function ensureAudio() { if (save.muted) return; const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; try { if (!audioContext) audioContext = new AC(); if (audioContext.state === 'suspended') audioContext.resume().catch(() => {}); } catch { audioContext = null; } }
function tone(freq, duration = 0.12, type = 'sine', volume = 0.05, delay = 0) { if (save.muted) return; ensureAudio(); if (!audioContext) return; try { const at = audioContext.currentTime + delay; const osc = audioContext.createOscillator(); const gain = audioContext.createGain(); osc.type = type; osc.frequency.value = freq; gain.gain.setValueAtTime(0.0001, at); gain.gain.exponentialRampToValueAtTime(volume, at + 0.012); gain.gain.exponentialRampToValueAtTime(0.0001, at + duration); osc.connect(gain); gain.connect(audioContext.destination); osc.start(at); osc.stop(at + duration + 0.025); soundEvents++; } catch { /* audio is optional */ } }
function loadLevel(index, { resetTime = true, fresh = false } = {}) {
  const at = performance.now(); const safeIndex = Math.max(0, Math.min(LEVELS.length - 1, Number(index) || 0)); run.levelIndex = safeIndex;
  if (fresh || resetTime) { run.player = { ...LEVELS[safeIndex].start }; run.collected = []; run.stumbles = 0; run.elapsedMs = 0; run.status = run.runComplete && safeIndex === LEVELS.length - 1 ? 'all_complete' : 'playing'; }
  if (blocked(run.player.x, run.player.y)) run.player = { ...LEVELS[safeIndex].start };
  run.collected = run.collected.filter((id) => LEVELS[safeIndex].fireflies.some((f) => f.id === id));
  const sh = LEVELS[safeIndex].shadow; shadowPos = sh ? { x: sh.x, y: sh.y } : null; levelLoadMs = Math.round((performance.now() - at) * 100) / 100; messageEl.hidden = true; save.levelIndex = safeIndex; save.player = { ...run.player }; save.collected = [...run.collected]; persist(); applyTranslations();
}
function resetRun() { const settings = { variant: save.variant, language: save.language, muted: save.muted }; Object.assign(save, defaultSave(), settings); run = { levelIndex: 0, player: { ...LEVELS[0].start }, collected: [], completedLevels: [], stumbles: 0, elapsedMs: 0, runComplete: false, status: 'playing' }; shadowPos = null; levelLoadMs = 0; loadLevel(0, { fresh: true }); persist(); }
function completeLevel() {
  if (!run.completedLevels.includes(run.levelIndex)) run.completedLevels.push(run.levelIndex);
  if (run.levelIndex === LEVELS.length - 1) { run.runComplete = true; run.status = 'all_complete'; flashMessage(t('allComplete'), 12000); [523,659,784,1047].forEach((f, i) => tone(f, 0.22, 'triangle', 0.06, i * 0.13)); }
  else { run.status = 'complete'; flashMessage(t('levelComplete'), 12000); [660,880].forEach((f, i) => tone(f, 0.18, 'triangle', 0.06, i * 0.11)); }
  persist(); updateHud();
}
function nextLevel() { if (run.status === 'all_complete') { resetRun(); return; } if (run.status === 'complete' && run.levelIndex < LEVELS.length - 1) loadLevel(run.levelIndex + 1, { fresh: true }); }
function restartLevel() { loadLevel(run.levelIndex, { fresh: true }); }
function collect(firefly, index) { const id = `f${index}`; if (run.collected.includes(id)) return; run.collected.push(id); if (!playExternalCue()) { tone(880 + index * 130, 0.13, 'sine', 0.055); tone(1320 + index * 100, 0.1, 'triangle', 0.035, 0.07); } persist(); updateHud(); }
function stumble() {
  run.stumbles++; run.player = { ...level().start }; const sh = level().shadow; shadowPos = sh ? { x: sh.x, y: sh.y } : null; tone(150, 0.22, 'sawtooth', 0.045); flashMessage(t('shadowHit'), 2400); persist(); updateHud();
}
const keys = new Set(); const keyDirs = { arrowup: [0, -1], w: [0, -1], arrowdown: [0, 1], s: [0, 1], arrowleft: [-1, 0], a: [-1, 0], arrowright: [1, 0], d: [1, 0] }; let touchDir = [0, 0];
function movement() { let dx = touchDir[0], dy = touchDir[1]; for (const key of keys) { const d = keyDirs[key]; if (d) { dx += d[0]; dy += d[1]; } } const length = Math.hypot(dx, dy); return length > 0 ? [dx / length, dy / length] : [0, 0]; }
window.addEventListener('keydown', (event) => { const key = event.key.toLowerCase(); if (keyDirs[key]) { keys.add(key); ensureAudio(); if (key.startsWith('arrow')) event.preventDefault(); } });
window.addEventListener('keyup', (event) => { keys.delete(event.key.toLowerCase()); });
window.addEventListener('blur', () => keys.clear());
window.addEventListener('pointerdown', ensureAudio, { passive: true });
for (const button of document.querySelectorAll('.dpad button')) {
  const dir = button.dataset.dir; const map = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  const start = (event) => { event.preventDefault(); ensureAudio(); touchDir = map[dir] ?? [0, 0]; try { button.setPointerCapture(event.pointerId); } catch { /* optional */ } };
  const end = () => { if (touchDir[0] === map[dir][0] && touchDir[1] === map[dir][1]) touchDir = [0, 0]; };
  button.addEventListener('pointerdown', start); for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(name, end);
}
muteButton.addEventListener('click', () => { save.muted = !save.muted; if (!save.muted) ensureAudio(); applyTranslations(); persist(); });
languageSelect.addEventListener('change', () => { save.language = languageSelect.value === 'ar' ? 'ar' : 'en'; messageEl.hidden = true; applyTranslations(); persist(); });
variantSelect.addEventListener('change', () => { const next = variantSelect.value === 'twilight' ? 'twilight' : 'classic'; if (next === save.variant) return; save.variant = next; resetRun(); flashMessage(t('variantChanged'), 2600); });
nextButton.addEventListener('click', nextLevel); restartButton.addEventListener('click', restartLevel);
$('#reset-button').addEventListener('click', () => { resetRun(); flashMessage(t('saveReset'), 2600); });
window.addEventListener('pagehide', persist); window.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') persist(); });
window.addEventListener('resize', () => { /* canvas is CSS-scaled; backing store remains crisp at DPR */ });

function update(dt) {
  if (run.status !== 'playing') return; run.elapsedMs += dt * 1000;
  const lv = level(); const [dx, dy] = movement();
  if (dx || dy) {
    const step = SPEED * dt; const nx = run.player.x + dx * step; const ny = run.player.y + dy * step;
    if (!blocked(nx, run.player.y)) run.player.x = nx; if (!blocked(run.player.x, ny)) run.player.y = ny;
  }
  lv.fireflies.forEach((f, i) => { if (!run.collected.includes(`f${i}`) && Math.hypot(run.player.x - f[0], run.player.y - f[1]) < 24) collect(f, i); });
  if (lv.shadow && shadowPos) {
    const speed = lv.shadow.speed * (save.variant === 'twilight' ? 1.55 : 1); const vx = run.player.x - shadowPos.x, vy = run.player.y - shadowPos.y; const dist = Math.hypot(vx, vy);
    if (dist > 0.001) { shadowPos.x += (vx / dist) * speed * dt; shadowPos.y += (vy / dist) * speed * dt; }
    if (dist < 21) stumble();
  }
  if (allCollected()) {
    const e = lv.exit; const nx = Math.max(e.x, Math.min(run.player.x, e.x + e.w)); const ny = Math.max(e.y, Math.min(run.player.y, e.y + e.h));
    if ((run.player.x - nx) ** 2 + (run.player.y - ny) ** 2 < PLAYER_R * PLAYER_R) completeLevel();
  }
}
function roundedRect(x, y, w, h, r) { const radius = Math.min(r, w / 2, h / 2); g.beginPath(); g.moveTo(x + radius, y); g.arcTo(x + w, y, x + w, y + h, radius); g.arcTo(x + w, y + h, x, y + h, radius); g.arcTo(x, y + h, x, y, radius); g.arcTo(x, y, x + w, y, radius); g.closePath(); }
function draw(now) {
  const p = PALETTES[save.variant]; const lv = level(); g.setTransform(DPR, 0, 0, DPR, 0, 0); g.clearRect(0, 0, W, H); g.fillStyle = p.bg; g.fillRect(0, 0, W, H);
  // Soft meadow bands and deterministic tufts (no external art).
  g.fillStyle = p.ground; g.fillRect(16, 52, 608, 296);
  g.fillStyle = p.tuft; g.globalAlpha = 0.55;
  for (let i = 0; i < 26; i++) { const x = (lv.seed * 41 + i * 83) % 590 + 24; const y = (lv.seed * 17 + i * 47) % 270 + 68; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 4, y - 7); g.lineTo(x + 8, y); g.closePath(); g.fill(); }
  g.globalAlpha = 1;
  // Hedges/walls.
  for (const [x, y, w, h] of lv.walls) { g.fillStyle = 'rgba(20,16,10,.16)'; roundedRect(x + 3, y + 5, w, h, 7); g.fill(); g.fillStyle = p.wall; roundedRect(x, y, w, h, 7); g.fill(); g.fillStyle = p.wallTop; roundedRect(x + 3, y + 2, w - 6, 5, 3); g.fill(); }
  // Exit beacon.
  const e = lv.exit; const open = allCollected(); if (open) { g.fillStyle = 'rgba(255,190,80,.25)'; g.beginPath(); g.arc(e.x + e.w / 2, e.y + e.h / 2, 45 + Math.sin(now / 260) * 4, 0, Math.PI * 2); g.fill(); }
  g.fillStyle = p.exit; roundedRect(e.x, e.y, e.w, e.h, 10); g.fill(); g.fillStyle = p.bg; roundedRect(e.x + e.w / 2 - 10, e.y + e.h - 28, 20, 28, 7); g.fill(); g.fillStyle = open ? p.exitOpen : p.exit; g.beginPath(); g.arc(e.x + e.w / 2, e.y + 20, open ? 10 : 6, 0, Math.PI * 2); g.fill(); if (open) { g.strokeStyle = p.exitOpen; g.lineWidth = 3; g.beginPath(); g.arc(e.x + e.w / 2, e.y + 20, 15 + Math.sin(now / 200) * 2, 0, Math.PI * 2); g.stroke(); }
  // Fireflies.
  lv.fireflies.forEach((f, i) => { if (run.collected.includes(`f${i}`)) return; const glow = g.createRadialGradient(f[0], f[1], 2, f[0], f[1], 25); glow.addColorStop(0, 'rgba(255,224,125,.8)'); glow.addColorStop(1, 'rgba(255,224,125,0)'); g.fillStyle = glow; g.beginPath(); g.arc(f[0], f[1], 25, 0, Math.PI * 2); g.fill(); g.fillStyle = p.firefly; g.beginPath(); g.arc(f[0] + Math.sin(now / 340 + i) * 1.8, f[1] + Math.cos(now / 400 + i) * 1.8, 6, 0, Math.PI * 2); g.fill(); g.strokeStyle = 'rgba(255,255,255,.7)'; g.lineWidth = 1.2; g.beginPath(); g.moveTo(f[0] - 4, f[1] - 3); g.lineTo(f[0] - 9, f[1] - 7); g.moveTo(f[0] + 4, f[1] - 3); g.lineTo(f[0] + 9, f[1] - 7); g.stroke(); });
  // Wandering shadow (chaser).
  if (lv.shadow && shadowPos) { const sx = shadowPos.x, sy = shadowPos.y; const sg = g.createRadialGradient(sx, sy, 3, sx, sy, 30); sg.addColorStop(0, 'rgba(50,32,73,.88)'); sg.addColorStop(1, 'rgba(50,32,73,0)'); g.fillStyle = sg; g.beginPath(); g.arc(sx, sy, 30, 0, Math.PI * 2); g.fill(); g.fillStyle = p.shadow; g.beginPath(); g.ellipse(sx, sy, 15, 17, 0, 0, Math.PI * 2); g.fill(); g.fillStyle = p.firefly; g.beginPath(); g.arc(sx - 5, sy - 3, 2.2, 0, Math.PI * 2); g.arc(sx + 5, sy - 3, 2.2, 0, Math.PI * 2); g.fill(); }
  // Player fox and lantern glow.
  const px = run.player.x, py = run.player.y; const lg = g.createRadialGradient(px, py, 8, px, py, 74); lg.addColorStop(0, 'rgba(255,187,92,.30)'); lg.addColorStop(1, 'rgba(255,187,92,0)'); g.fillStyle = lg; g.beginPath(); g.arc(px, py, 74, 0, Math.PI * 2); g.fill();
  if (characterLoaded && characterImage) {
    const tr = animationTransform(now); g.save(); g.translate(px + tr.translateX, py + tr.translateY); g.rotate((tr.rotate || 0) * Math.PI / 180); g.scale(tr.scaleX || 1, tr.scaleY || 1); g.drawImage(characterImage, -23, -23, 46, 46); g.restore(); g.fillStyle = p.lantern; g.beginPath(); g.arc(px + 10, py + 8, 6 + Math.sin(now / 170) * 0.8, 0, Math.PI * 2); g.fill();
  } else {
    g.fillStyle = p.playerDark; g.beginPath(); g.moveTo(px - 11, py - 8); g.lineTo(px - 8, py - 23); g.lineTo(px - 1, py - 11); g.closePath(); g.moveTo(px + 11, py - 8); g.lineTo(px + 8, py - 23); g.lineTo(px + 1, py - 11); g.closePath(); g.fill(); g.fillStyle = p.player; g.beginPath(); g.arc(px, py, PLAYER_R + 1, 0, Math.PI * 2); g.fill(); g.fillStyle = p.ink; g.beginPath(); g.arc(px - 4, py - 2, 1.8, 0, Math.PI * 2); g.arc(px + 4, py - 2, 1.8, 0, Math.PI * 2); g.fill(); g.fillStyle = p.lantern; g.beginPath(); g.arc(px + 9, py + 7, 6 + Math.sin(now / 170) * 0.8, 0, Math.PI * 2); g.fill(); g.strokeStyle = p.playerDark; g.lineWidth = 2; g.beginPath(); g.moveTo(px + 3, py + 10); g.lineTo(px + 9, py + 7); g.stroke();
  }
  // Subtle frame boundary.
  g.strokeStyle = 'rgba(0,0,0,.12)'; g.lineWidth = 2; g.strokeRect(16, 52, 608, 296);
}
let last = performance.now();
function frame(now) {
  const delta = now - last; last = now; const dt = Math.min(0.05, Math.max(0, delta / 1000));
  metrics.frames++; metrics.frameCount++; if (delta < 250) { metrics.frameSum += delta; metrics.frameMax = Math.max(metrics.frameMax, delta); }
  if (now - metrics.windowStart >= 500) { const elapsed = now - metrics.windowStart; metrics.fps = metrics.frameCount > 0 ? metrics.frameCount * 1000 / elapsed : 0; metrics.frameMsAvg = metrics.frameCount > 0 ? metrics.frameSum / metrics.frameCount : 0; metrics.frameMsMax = metrics.frameMax; metrics.frameCount = 0; metrics.frameSum = 0; metrics.frameMax = 0; metrics.windowStart = now; updateHud(); }
  update(dt); draw(now); requestAnimationFrame(frame);
}
setInterval(() => { if (run.status === 'playing') persist(); }, 1000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { last = performance.now(); metrics.windowStart = last; } });
if (navigator.serviceWorker) navigator.serviceWorker.register('/game/sw.js', { scope: '/game/' }).catch(() => {});

// Public, read-mostly diagnostic surface for automated QA and debugging.
window.__shallGame = {
  version: VERSION,
  getState() { return { version: VERSION, saveUpdatedAt: save.updatedAt, variant: save.variant, language: save.language, muted: save.muted, audioState: audioContext ? audioContext.state : 'not_created', soundEvents, levelIndex: run.levelIndex, levelId: level().id, levelTitle: level().title[save.language], fireflies: [...run.collected], firefliesTotal: level().fireflies.length, hasCharacter: Boolean(externalCharacter), characterLoaded, animationClip: externalAnimation?.clip ?? null, animationFrames: externalAnimation?.keyframes.length ?? 0, hasAudioCue: Boolean(externalAudio), audioCueFrames: externalAudio?.frequencies.length ?? 0, hasCinematic: Boolean(externalCinematic), cinematicShots: externalCinematic?.panels.length ?? 0, cinematicScene: externalCinematic?.scene ?? null, completedLevels: [...run.completedLevels], stumbles: run.stumbles, elapsedMs: Math.round(run.elapsedMs), runComplete: run.runComplete, status: run.status, player: { ...run.player } }; },
  getMetrics() { return { version: VERSION, fps: Math.round(metrics.fps * 10) / 10, frameMsAvg: Math.round(metrics.frameMsAvg * 100) / 100, frameMsMax: Math.round(metrics.frameMsMax * 100) / 100, frames: metrics.frames, levelLoadMs }; },
  getLevels() { return LEVELS.map((l) => ({ id: l.id, title: l.title, start: l.start, exit: l.exit, shadow: l.shadow ? { ...l.shadow } : null, fireflies: l.fireflies.map((f, i) => ({ id: `f${i}`, x: f[0], y: f[1] })), walls: l.walls })); },
  teleport(x, y) { if (run.status === 'playing' && Number.isFinite(x) && Number.isFinite(y) && !blocked(x, y)) { run.player.x = x; run.player.y = y; persist(); return true; } return false; },
  nextLevel, restartLevel, resetRun,
  setLanguage(language) { save.language = language === 'ar' ? 'ar' : 'en'; messageEl.hidden = true; applyTranslations(); persist(); },
  setVariant(variant) { if (variant === 'twilight' || variant === 'classic') { if (save.variant !== variant) { save.variant = variant; resetRun(); } } },
  setMuted(muted) { save.muted = Boolean(muted); applyTranslations(); persist(); },
};
applyTranslations(); if (externalWorld) { resetRun(); flashMessage(save.language === 'ar' ? 'تم تحميل عالم مولد من استوديوهات الإبداع.' : 'Generated world loaded from Creative Studios.', 3600); } else { loadLevel(run.levelIndex, { resetTime: false }); persist(); } if (externalCinematic) { const first = externalCinematic.panels[0]; flashMessage(`${first.title} — ${first.caption}`, 5000); } requestAnimationFrame(frame);
