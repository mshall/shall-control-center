// Rotating, sanitising log sink for the controller-side remote worker daemon.
//
// The daemon writes its own operational log here (--log-file) so it can rotate
// by size regardless of launchd: `worker.log` plus `worker.log.1..N` (oldest
// dropped). Every line runs through sanitizeDetail before it is written, so a
// worker token or Authorization header can never land in a log. launchd's own
// StandardOut/StandardError files are only for startup / crash diagnostics and
// are NOT written to on every tick.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { sanitizeDetail } from '../../packages/shall-product/src/remoteWorkerState.js';

export const DEFAULT_LOG_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_LOG_KEEP = 3;

export function rotatedLogPaths(filePath, keep = DEFAULT_LOG_KEEP) {
  const out = [];
  for (let i = 1; i <= keep; i += 1) out.push(`${filePath}.${i}`);
  return out;
}

/**
 * Rotate `filePath` when its size is at/over `maxBytes`. Returns true when a
 * rotation happened. `keep` rotated files are retained (keep 0 just clears).
 */
export function rotateLogIfNeeded(filePath, { maxBytes = DEFAULT_LOG_MAX_BYTES, keep = DEFAULT_LOG_KEEP } = {}) {
  if (!path.isAbsolute(filePath)) throw new Error('log file path must be absolute');
  if (!Number.isInteger(maxBytes) || maxBytes < 1) throw new Error('log maxBytes must be a positive integer');
  if (!Number.isInteger(keep) || keep < 0 || keep > 50) throw new Error('log keep must be an integer within 0..50');
  let stat;
  try { stat = fs.statSync(filePath); } catch { return false; }
  if (stat.size < maxBytes) return false;
  if (keep === 0) { fs.rmSync(filePath, { force: true }); return true; }
  for (let i = keep - 1; i >= 1; i -= 1) {
    const from = `${filePath}.${i}`;
    if (fs.existsSync(from)) fs.renameSync(from, `${filePath}.${i + 1}`);
  }
  fs.renameSync(filePath, `${filePath}.1`);
  return true;
}

/**
 * Create a size-rotating log sink. `write(line)` appends one sanitised line.
 * Rotation is checked before every write (cheap stat on a local file).
 */
export function createRotatingLogger({
  filePath,
  maxBytes = DEFAULT_LOG_MAX_BYTES,
  keep = DEFAULT_LOG_KEEP,
  sanitize = true,
} = {}) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) throw new Error('logger needs an absolute filePath');
  if (!Number.isInteger(maxBytes) || maxBytes < 1) throw new Error('log maxBytes must be a positive integer');
  if (!Number.isInteger(keep) || keep < 0 || keep > 50) throw new Error('log keep must be an integer within 0..50');
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  let closed = false;

  const write = (line) => {
    if (closed) throw new Error('logger is closed');
    const clean = sanitize ? sanitizeDetail(String(line ?? ''), 1000) : String(line ?? '').replace(/\s+/gu, ' ').trim();
    if (!clean) return '';
    rotateLogIfNeeded(filePath, { maxBytes, keep });
    const payload = `${clean}\n`;
    fs.appendFileSync(filePath, payload, { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(filePath, 0o600); } catch { /* best effort */ }
    return payload;
  };

  return {
    filePath,
    write,
    rotateNow: () => rotateLogIfNeeded(filePath, { maxBytes, keep }),
    close: () => { closed = true; },
    describe: () => ({ filePath, maxBytes, keep, directory: path.dirname(filePath), host: os.hostname() }),
  };
}
