// Deterministic query fixtures for the Godot reference external creative
// pipeline. Used by Node tests and QA scripts; never sent over the network.

export const GODOT_REFERENCE_EXTERNAL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="8" fill="#c96b32"/><circle cx="32" cy="30" r="18" fill="#ffd166"/><circle cx="24" cy="26" r="3" fill="#3b2b1d"/><circle cx="40" cy="26" r="3" fill="#3b2b1d"/></svg>';

export function validExternalAudio(overrides = {}) {
  return { waveform: 'square', durationMs: 240, frequencies: [440, 660, 880], ...overrides };
}

export function validExternalAnimation(overrides = {}) {
  return {
    clip: 'hop',
    durationMs: 1000,
    keyframes: [
      { at: 0, translateY: 0, scaleX: 1, scaleY: 1, rotate: 0 },
      { at: 0.5, translateY: -6, scaleX: 1.2, scaleY: 0.9, rotate: 10 },
      { at: 1, translateY: 0, scaleX: 1, scaleY: 1, rotate: 0 },
    ],
    ...overrides,
  };
}

export function validExternalCinematic(overrides = {}) {
  return {
    scene: 'arrival',
    panels: [
      { title: 'Opening', caption: 'A lantern wakes in the meadow.', durationMs: 200, shot: 2, camera: 'slow push' },
      { title: 'The path', caption: 'The path opens under the fireflies.', durationMs: 300 },
    ],
    ...overrides,
  };
}

export function encodeQueryValue(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return Buffer.from(text, 'utf8').toString('base64url');
}

/**
 * Build the page-query string consumed by external_query.gd.
 * Each value is base64url (unpadded) encoded JSON, except `character` which is
 * base64url encoded SVG markup. `extra` entries are appended verbatim.
 */
export function buildGodotReferenceQuery({ audio, anim, cine, character, extra } = {}) {
  const pairs = [];
  for (const [key, value] of Object.entries({ audio, anim, cine, character })) {
    if (value !== undefined) pairs.push([key, encodeQueryValue(value)]);
  }
  if (extra && typeof extra === 'object') {
    for (const [key, value] of Object.entries(extra)) pairs.push([key, String(value)]);
  }
  return pairs.length ? `?${pairs.map(([key, value]) => `${encodeURIComponent(key)}=${value}`).join('&')}` : '';
}
