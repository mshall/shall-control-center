#!/usr/bin/env node
// V6.4 - reproducible Windows x64 portable ZIP builder for Vanthor.
//
// Cross-platform on purpose: the archive writer, ZIP reader, Node win-x64
// extraction and PE32+ check are implemented with Node built-ins only, so the
// Windows ZIP can be produced (and statically verified) on macOS/Linux too.
//
// What the package is:
//   <root>/
//     <App Name>.cmd / Stop <App Name>.cmd      cmd -> Windows PowerShell 5.1 launcher
//     README.md, windows-channel.json, <App Name>.ico
//     packaging/windows/launch.ps1, stop.ps1, launcher-host.mjs
//     runtime/node/node.exe, runtime/node/LICENSE   official Node.js win-x64 runtime
//     app/                                            the unchanged runtime JS payload
//       apps/, packages/, brand/, game/, assets/, scripts/, package.json, ...
//       node_modules/                                 production deps, workspace links materialised
//     package-manifest.json, SHA256SUMS.txt
//
// Honest limit: Windows execution is NOT verified by this script. It checks the
// archive, PE headers, templates and hashes; a real Windows x64 host must still
// run the manual matrix recorded in docs/implementation/workstreams/v64-windows.md.
//
// Staging only: nothing is installed, no registry/Start-menu/system state is
// written, the owner's existing runtime profiles and ports are never touched.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  closeSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { channelPlan, copyRuntimePayload, runtimeSourceVersion } from './v64-package-helpers.mjs';
import { buildHelpPayloadInto, verifyHelpPayloadDirectory, verifyHelpPayloadFiles } from './build-help-bundle.mjs';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const WINDOWS_CHANNEL_PORTS = Object.freeze({ stable: 3997, development: 3998 });
export const NODE_TARGET = 'win-x64';
export const DEFAULT_NODE_VERSION = 'v24.24.0';
// sha256 of node-v24.24.0-win-x64.zip, as published in
// https://nodejs.org/dist/v24.24.0/SHASUMS256.txt (fetched 2026-12-22).
export const NODE_CHECKSUMS = Object.freeze({
  'v24.24.0': Object.freeze({ 'win-x64': '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc' }),
});
export const NODE_DIST_BASE = 'https://nodejs.org/dist';
export const ZIP_EPOCH = new Date('2026-01-01T00:00:00Z');
export const STATE_ROOT_PREFIX = 'ShallControlCenter';
export const ICON_SOURCE_RELATIVE = 'brand/vanthor/app-icons/windows/Vanthor.ico';
// Transitional fallback only while the approved w702 icon master is not present.
export const LEGACY_ICON_SOURCE_RELATIVE = 'brand/shall-53B/derivatives/windows/Shall.ico';
export const WINDOWS_ICON_SIZES = Object.freeze([16, 24, 32, 48, 64, 128, 256]);
const TEMPLATE_DIR_RELATIVE = 'packaging/windows';
const MANIFEST_NAME = 'package-manifest.json';
const SUMS_NAME = 'SHA256SUMS.txt';
const REQUIRED_MODULES = [
  'hono/package.json',
  '@hono/node-server/package.json',
  '@shall/shall-store/package.json',
  '@shall/local-runtime/package.json',
];
const WINDOWS_LIMITS = [
  'Runtime execution on real Windows x64 is UNVERIFIED: no Windows VM, Wine or Windows container was available in the build environment.',
  'The .cmd/.ps1 launchers were not executed on Windows; the Node launcher-host was exercised on macOS with the local Node.js only. PowerShell 7.7.1 parsed the scripts and macOS smoke-tested selected pure helper functions; Windows PowerShell 5.1 and the Windows-only cmdlets remain unverified.',
  'The archive is not code-signed: Windows SmartScreen may warn on first launch. No installer, auto-update, file association, URL scheme or Start-menu registration is included.',
  'portable ZIP only: runtime config/data/logs go under %LOCALAPPDATA%\\ShallControlCenter\\<profile>, never the install directory.',
  'Windows requires 64-bit Windows 10/11 with Windows PowerShell 5.1, Microsoft Edge or Google Chrome for the app-window mode (an installed WebView2 runtime alone does not provide an app window), or the documented default-browser fallback.',
  'The bundled shortcut icon is the Vanthor app icon (PNG-in-ICO at 16/24/32/48/64/128/256 px). The .cmd launchers cannot show a custom Explorer icon; the .ico is for shortcuts the user creates.',
  'The runtime stays browser-hosted (Edge/Chrome --app window). No WinUI/WebView2 native shell is included.',
];

class BuildError extends Error {}

function fail(message) {
  throw new BuildError(message);
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

export function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function sha256File(filePath) {
  return sha256Buffer(readFileSync(filePath));
}

function repoVersion() {
  // Same source of truth as the macOS packager: package.json, the CLI VERSION
  // and the runtime health literal must agree, otherwise throw instead of
  // writing a manifest whose version differs from the bundled runtime.
  return runtimeVersionAt(REPO_ROOT);
}

function runtimeVersionAt(repoRoot) {
  try {
    return runtimeSourceVersion(repoRoot);
  } catch (error) {
    fail(error?.message || String(error));
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    cwd: options.cwd,
    env: options.env ?? process.env,
    shell: options.shell === true,
    timeout: options.timeout ?? 15 * 60 * 1000,
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ? result.error.message : null,
  };
}

function gitInfo() {
  const head = run('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT });
  if (head.status !== 0) return { commit: null, branch: null, dirty: null };
  const branch = run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: REPO_ROOT });
  const status = run('git', ['status', '--porcelain'], { cwd: REPO_ROOT });
  return {
    commit: head.stdout.trim(),
    branch: branch.status === 0 ? branch.stdout.trim() : null,
    dirty: status.status === 0 ? status.stdout.trim().length > 0 : null,
  };
}

function toPosix(path) {
  return path.split(sep).join('/');
}

export function walkFiles(root) {
  const files = [];
  const symlinks = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const absolute = join(dir, entry.name);
      const stats = lstatSync(absolute);
      if (stats.isSymbolicLink()) {
        symlinks.push(toPosix(relative(root, absolute)));
      } else if (stats.isDirectory()) {
        visit(absolute);
      } else if (stats.isFile()) {
        files.push(toPosix(relative(root, absolute)));
      } else {
        fail(`unsupported file type in package: ${absolute}`);
      }
    }
  };
  visit(root);
  return { files: files.sort(), symlinks: symlinks.sort() };
}

/**
 * Inspect a Windows ICO container: ICONDIR + 32-bit ICONDIRENTRY per image,
 * PNG-in-ICO payloads whose embedded PNG dimensions match their entries. The
 * bundled shortcut icon must carry the seven standard sizes of the Vanthor
 * app icon (16/24/32/48/64/128/256 px).
 */
export function inspectIco(buffer) {
  const sizes = [];
  const problems = [];
  if (!Buffer.isBuffer(buffer) || buffer.length < 6) return { ok: false, reason: 'file is smaller than an ICO header', count: 0, sizes, problems: ['file is smaller than an ICO header'] };
  if (buffer.readUInt16LE(0) !== 0 || buffer.readUInt16LE(2) !== 1) {
    return { ok: false, reason: 'not an ICO image (reserved or type field mismatch)', count: 0, sizes, problems: ['not an ICO image (reserved or type field mismatch)'] };
  }
  const count = buffer.readUInt16LE(4);
  if (count < 1 || 6 + count * 16 > buffer.length) return { ok: false, reason: 'invalid ICO directory', count, sizes, problems: ['invalid ICO directory'] };
  const directoryEnd = 6 + count * 16;
  for (let i = 0; i < count; i += 1) {
    const o = 6 + i * 16;
    const width = buffer.readUInt8(o) === 0 ? 256 : buffer.readUInt8(o);
    const height = buffer.readUInt8(o + 1) === 0 ? 256 : buffer.readUInt8(o + 1);
    const bytes = buffer.readUInt32LE(o + 8);
    const offset = buffer.readUInt32LE(o + 12);
    sizes.push(width);
    if (width !== height) problems.push(`entry ${i} is not square`);
    if (buffer.readUInt8(o + 2) !== 0 || buffer.readUInt8(o + 3) !== 0) problems.push(`entry ${i} has non-zero reserved fields`);
    if (buffer.readUInt16LE(o + 4) !== 1 || buffer.readUInt16LE(o + 6) !== 32) problems.push(`entry ${i} is not 32-bit RGBA`);
    if (offset < directoryEnd || bytes < 24 || offset + bytes > buffer.length) { problems.push(`entry ${i} payload is out of bounds`); continue; }
    const payload = buffer.subarray(offset, offset + bytes);
    if (payload.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') problems.push(`entry ${i} is not PNG-in-ICO`);
    else if (payload.readUInt32BE(16) !== width || payload.readUInt32BE(20) !== height) problems.push(`entry ${i} PNG dimensions do not match its ICO directory entry`);
  }
  const unique = [...new Set(sizes)].sort((a, b) => a - b);
  if (JSON.stringify(unique) !== JSON.stringify([...WINDOWS_ICON_SIZES])) problems.push(`ICO sizes [${unique.join(', ')}] do not match the expected [${WINDOWS_ICON_SIZES.join(', ')}]`);
  return { ok: problems.length === 0, reason: problems[0] ?? null, count, sizes: unique, problems };
}

// ---------------------------------------------------------------------------
// Channel plan
// ---------------------------------------------------------------------------

export function windowsChannelPlan(channel, { version = repoVersion(), port } = {}) {
  if (!(channel in WINDOWS_CHANNEL_PORTS)) fail(`unknown channel "${channel}" (expected stable or development)`);
  const resolvedPort = port === undefined || port === null || port === '' ? WINDOWS_CHANNEL_PORTS[channel] : port;
  const plan = channelPlan(channel, { version, port: String(resolvedPort) });
  const artifactBase = `${plan.appName.replaceAll(' ', '-')}-${plan.version}-windows-x64-portable`;
  return {
    channel: plan.channel,
    appName: plan.appName,
    profileName: plan.profileName,
    developmentBrand: plan.developmentBrand,
    version: plan.version,
    port: plan.port,
    artifactBase,
    rootDirectory: artifactBase,
    zipFileName: `${artifactBase}.zip`,
    externalManifestFileName: `${artifactBase}.manifest.json`,
    checksumFileName: `${artifactBase}.zip.sha256`,
    launcherFile: `${plan.appName}.cmd`,
    stopLauncherFile: `Stop ${plan.appName}.cmd`,
    iconFile: `${plan.appName}.ico`,
    mutexName: `Local\\ShallControlCenter-${plan.channel}`,
  };
}

export function renderWindowsTemplate(text, plan) {
  const replacements = {
    '__APP_NAME__': plan.appName,
    '__CHANNEL__': plan.channel,
    '__PROFILE_NAME__': plan.profileName,
    '__PORT__': String(plan.port),
    '__VERSION__': plan.version,
  };
  let output = String(text);
  for (const [key, value] of Object.entries(replacements)) output = output.split(key).join(value);
  const leftover = output.match(/__[A-Z0-9_]+__/);
  if (leftover) fail(`unreplaced template placeholder: ${leftover[0]}`);
  return output;
}

export function toCrlf(text) {
  return String(text).replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
}

// ---------------------------------------------------------------------------
// PE32+ (x64) inspection - tiny, dependency-free, enough to reject mistakes
// ---------------------------------------------------------------------------

export function inspectPeX64(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 0x100) return { ok: false, reason: 'file is smaller than a DOS/PE header' };
  if (buffer[0] !== 0x4d || buffer[1] !== 0x5a) return { ok: false, reason: 'missing MZ header' };
  const peOffset = buffer.readUInt32LE(0x3c);
  if (peOffset < 0x40 || peOffset + 24 > buffer.length - 4) return { ok: false, reason: 'e_lfanew points outside the file' };
  if (buffer.subarray(peOffset, peOffset + 4).toString('latin1') !== 'PE\u0000\u0000') {
    return { ok: false, reason: 'missing PE signature' };
  }
  const machine = buffer.readUInt16LE(peOffset + 4);
  const optionalMagic = buffer.readUInt16LE(peOffset + 24);
  const ok = machine === 0x8664 && optionalMagic === 0x20b;
  let reason = null;
  if (!ok) {
    if (machine !== 0x8664) reason = `machine 0x${machine.toString(16)} is not AMD64 (0x8664)`;
    else reason = `optional header magic 0x${optionalMagic.toString(16)} is not PE32+ (0x20b)`;
  }
  return { ok, reason, peOffset, machine, optionalMagic, machineHex: `0x${machine.toString(16)}`, optionalMagicHex: `0x${optionalMagic.toString(16)}` };
}

// ---------------------------------------------------------------------------
// ZIP writer/reader (built-ins only)
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    table[index] = value >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) {
    crc = CRC_TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date) {
  const year = Math.max(1980, date.getUTCFullYear());
  const dosTime = ((date.getUTCHours() & 0x1f) << 11) | ((date.getUTCMinutes() & 0x3f) << 5) | (Math.floor(date.getUTCSeconds() / 2) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | (((date.getUTCMonth() + 1) & 0x0f) << 5) | (date.getUTCDate() & 0x1f);
  return { dosTime, dosDate };
}

export function validateArchivePath(path) {
  if (typeof path !== 'string' || path === '') fail('archive entry path must be a non-empty string');
  if (path.includes('\\')) fail(`archive entry path must use forward slashes: ${path}`);
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) fail(`archive entry path must be relative: ${path}`);
  if (/[\u0000-\u001f\u007f]/.test(path)) fail(`archive entry path contains control characters: ${JSON.stringify(path)}`);
  const parts = path.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) fail(`archive entry path has an empty or dot segment: ${path}`);
  return path;
}

/**
 * Create a deterministic (fixed-timestamp) standard ZIP archive without ZIP64.
 * @param {{path: string, data: Buffer}[]} entries
 */
export function createZip(entries, { timestamp = ZIP_EPOCH, level = 9 } = {}) {
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const seen = new Set();
  const { dosTime, dosDate } = toDosDateTime(timestamp instanceof Date ? timestamp : ZIP_EPOCH);
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of sorted) {
    validateArchivePath(entry.path);
    if (seen.has(entry.path)) fail(`duplicate archive entry: ${entry.path}`);
    seen.add(entry.path);
    const name = Buffer.from(entry.path, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const crc = crc32(data);
    let method = 8;
    let compressed = deflateRawSync(data, { level });
    if (compressed.length >= data.length) {
      method = 0;
      compressed = data;
    }
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, compressed);
    central.push({ name, method, crc, compressedLength: compressed.length, size: data.length, offset });
    offset += 30 + name.length + compressed.length;
  }
  const centralStart = offset;
  for (const item of central) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(0x031e, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(item.method, 10);
    header.writeUInt16LE(dosTime, 12);
    header.writeUInt16LE(dosDate, 14);
    header.writeUInt32LE(item.crc, 16);
    header.writeUInt32LE(item.compressedLength, 20);
    header.writeUInt32LE(item.size, 24);
    header.writeUInt16LE(item.name.length, 28);
    header.writeUInt16LE(0, 30);
    header.writeUInt16LE(0, 32);
    header.writeUInt16LE(0, 34);
    header.writeUInt16LE(0, 36);
    header.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    header.writeUInt32LE(item.offset, 42);
    chunks.push(header, item.name);
    offset += 46 + item.name.length;
  }
  const centralSize = offset - centralStart;
  if (central.length > 0xffff || offset + 22 > 0xffffffff) fail('archive needs ZIP64, which this builder does not write');
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(central.length, 8);
  eocd.writeUInt16LE(central.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralStart, 16);
  eocd.writeUInt16LE(0, 20);
  chunks.push(eocd);
  return Buffer.concat(chunks, offset + 22);
}

export function readZipDirectory(input) {
  const buffer = Buffer.isBuffer(input) ? input : readFileSync(input);
  if (buffer.length < 22) fail('zip file is too small');
  let eocd = -1;
  const lowest = Math.max(0, buffer.length - 22 - 0xffff);
  for (let index = buffer.length - 22; index >= lowest; index -= 1) {
    if (buffer.readUInt32LE(index) === 0x06054b50) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) fail('zip end-of-central-directory record not found');
  if (buffer.readUInt16LE(eocd + 4) !== 0 || buffer.readUInt16LE(eocd + 6) !== 0) fail('multi-disk zip archives are not supported');
  const total = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  if (total === 0xffff || centralOffset === 0xffffffff || centralSize === 0xffffffff) fail('ZIP64 archives are not supported');
  if (centralOffset + centralSize > buffer.length) fail('zip central directory points outside the file');
  const entries = [];
  let pointer = centralOffset;
  for (let index = 0; index < total; index += 1) {
    if (pointer + 46 > buffer.length || buffer.readUInt32LE(pointer) !== 0x02014b50) fail('invalid zip central directory header');
    const flags = buffer.readUInt16LE(pointer + 8);
    const method = buffer.readUInt16LE(pointer + 10);
    const crc = buffer.readUInt32LE(pointer + 16);
    const compressedSize = buffer.readUInt32LE(pointer + 20);
    const size = buffer.readUInt32LE(pointer + 24);
    const nameLength = buffer.readUInt16LE(pointer + 28);
    const extraLength = buffer.readUInt16LE(pointer + 30);
    const commentLength = buffer.readUInt16LE(pointer + 32);
    const externalAttrs = buffer.readUInt32LE(pointer + 38);
    const localOffset = buffer.readUInt32LE(pointer + 42);
    const name = buffer.subarray(pointer + 46, pointer + 46 + nameLength).toString('utf8');
    entries.push({ path: name, method, flags, crc32: crc, compressedSize, size, externalAttrs, localOffset });
    pointer += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export function extractZipEntry(buffer, entry) {
  const localOffset = entry.localOffset;
  if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
    fail(`invalid local header for zip entry ${entry.path}`);
  }
  const nameLength = buffer.readUInt16LE(localOffset + 26);
  const extraLength = buffer.readUInt16LE(localOffset + 28);
  const dataStart = localOffset + 30 + nameLength + extraLength;
  if (dataStart + entry.compressedSize > buffer.length) fail(`zip entry ${entry.path} is truncated`);
  const compressed = buffer.subarray(dataStart, dataStart + entry.compressedSize);
  let output;
  if (entry.method === 0) output = Buffer.from(compressed);
  else if (entry.method === 8) output = inflateRawSync(compressed);
  else fail(`unsupported zip compression method ${entry.method} for ${entry.path}`);
  if (output.length !== entry.size) fail(`zip entry ${entry.path} size mismatch (${output.length} != ${entry.size})`);
  if (crc32(output) !== entry.crc32) fail(`zip entry ${entry.path} CRC mismatch`);
  return output;
}

export function extractZipEntries(buffer) {
  const map = new Map();
  for (const entry of readZipDirectory(buffer)) {
    if (map.has(entry.path)) fail(`duplicate zip entry: ${entry.path}`);
    map.set(entry.path, extractZipEntry(buffer, entry));
  }
  return map;
}

// ---------------------------------------------------------------------------
// Node.js win-x64 runtime acquisition
// ---------------------------------------------------------------------------

export function defaultNodeCacheDir() {
  return join(homedir(), '.cache', 'shall-windows-node');
}

async function downloadToBuffer(url) {
  let response;
  try {
    response = await fetch(url, { redirect: 'follow' });
  } catch (error) {
    fail(`could not download ${url}: ${error?.cause?.code || error?.message || error}`);
  }
  if (!response.ok) fail(`could not download ${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Resolve an official Node win-x64 zip (local file, cache or download), verify
 * its sha256, and extract the PE32+ node.exe plus its LICENSE.
 */
export async function obtainWindowsNode({
  nodeZipPath = null, nodeVersion = DEFAULT_NODE_VERSION, nodeSha256 = null,
  cacheDir = defaultNodeCacheDir(), allowDownload = true, log = () => {},
} = {}) {
  const version = String(nodeVersion);
  if (!/^v\d+\.\d+\.\d+$/.test(version)) fail(`--node-version must look like v24.24.0 (got ${version})`);
  const pinned = NODE_CHECKSUMS[version]?.[NODE_TARGET] ?? null;
  if (nodeSha256 && pinned && nodeSha256.toLowerCase() !== pinned) {
    fail(`--node-sha256 does not match the pinned checksum for Node ${version} ${NODE_TARGET}`);
  }
  const expected = pinned ?? (nodeSha256 ? nodeSha256.toLowerCase() : null);
  if (!expected) fail(`no pinned checksum for Node ${version} ${NODE_TARGET}; pass --node-sha256 <sha256> from SHASUMS256.txt`);
  const zipFileName = `node-${version}-${NODE_TARGET}.zip`;
  const sourceUrl = `${NODE_DIST_BASE}/${version}/${zipFileName}`;
  let zipBuffer;
  let source;
  if (nodeZipPath) {
    const absolute = resolve(nodeZipPath);
    if (!existsSync(absolute)) fail(`--node-zip not found: ${absolute}`);
    zipBuffer = readFileSync(absolute);
    source = 'local-zip';
  } else {
    const cachePath = join(resolve(cacheDir), zipFileName);
    if (existsSync(cachePath)) {
      zipBuffer = readFileSync(cachePath);
      source = 'cache';
    } else {
      if (!allowDownload) fail(`Node zip is not cached at ${cachePath} and downloads are disabled`);
      log(`downloading ${sourceUrl} (${version} ${NODE_TARGET})`);
      mkdirSync(dirname(cachePath), { recursive: true });
      zipBuffer = await downloadToBuffer(sourceUrl);
      writeFileSync(cachePath, zipBuffer);
      source = 'download';
    }
  }
  const zipSha256 = sha256Buffer(zipBuffer);
  if (zipSha256 !== expected) {
    if (source === 'cache' && !nodeZipPath) {
      try {
        rmSync(join(resolve(cacheDir), zipFileName), { force: true });
      } catch { /* best effort */ }
    }
    fail(`Node zip checksum mismatch for ${zipFileName}: got ${zipSha256}, expected ${expected} (refusing to use it)`);
  }
  const entries = readZipDirectory(zipBuffer);
  const prefix = `node-${version}-${NODE_TARGET}/`;
  const exeEntry = entries.find((entry) => entry.path === `${prefix}node.exe`);
  const licenseEntry = entries.find((entry) => entry.path === `${prefix}LICENSE`);
  if (!exeEntry) fail(`node.exe was not found in ${zipFileName}`);
  if (!licenseEntry) fail(`LICENSE was not found in ${zipFileName}`);
  const nodeExe = extractZipEntry(zipBuffer, exeEntry);
  const license = extractZipEntry(zipBuffer, licenseEntry);
  const pe = inspectPeX64(nodeExe);
  if (!pe.ok) fail(`node.exe from ${zipFileName} is not a PE32+ x64 binary: ${pe.reason}`);
  if (!nodeExe.includes(Buffer.from(version)) && !nodeExe.includes(Buffer.from(version.slice(1)))) {
    log(`note: Node version string ${version} was not found verbatim in node.exe (checksum still pins the archive)`);
  }
  const info = {
    version,
    target: NODE_TARGET,
    source,
    sourceUrl,
    zipFileName,
    zipSha256,
    exeSha256: sha256Buffer(nodeExe),
    exeBytes: nodeExe.length,
    licenseSha256: sha256Buffer(license),
    licenseBytes: license.length,
    pe,
  };
  return { info, nodeExe, license };
}

// ---------------------------------------------------------------------------
// Staging
// ---------------------------------------------------------------------------

function writeText(filePath, text) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, text, { encoding: 'utf8', mode: 0o644 });
}

function assertDirectory(path, label) {
  if (!existsSync(path) || !statSync(path).isDirectory()) fail(`${label} is missing: ${path}`);
}

function copyTemplate(templateDir, relativePath, destination) {
  const source = join(templateDir, relativePath);
  if (!existsSync(source)) fail(`packaging template is missing: ${relativePath}`);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);
  return sha256File(destination);
}

/**
 * Create the staging directory (without node_modules) from the repo payload and
 * the packaging/windows templates. Returns paths and input hashes for the manifest.
 */
export function stageWindowsPackage({ plan, stagingRoot, node, repoRoot = REPO_ROOT, log = () => {} }) {
  const runtimeVersion = runtimeVersionAt(repoRoot);
  if (plan.version !== runtimeVersion) {
    fail(`Windows package version "${plan.version}" does not match runtime source version "${runtimeVersion}" (refusing mismatched package metadata)`);
  }
  const templateDir = join(repoRoot, TEMPLATE_DIR_RELATIVE);
  for (const name of ['launch.ps1', 'stop.ps1', 'launcher-host.mjs', 'launch.cmd', 'stop.cmd', 'README.md']) {
    if (!existsSync(join(templateDir, name))) fail(`packaging template is missing: ${TEMPLATE_DIR_RELATIVE}/${name}`);
  }
  rmSync(stagingRoot, { recursive: true, force: true });
  const root = join(stagingRoot, plan.rootDirectory);
  mkdirSync(root, { recursive: true });
  const runtimeRoot = join(root, 'app');
  copyRuntimePayload(repoRoot, runtimeRoot);
  // The shared payload carries the macOS .icns derivative; a Windows package
  // must not ship macOS-only assets (validated again by verifyPackageContents).
  rmSync(join(runtimeRoot, 'brand', 'shall-53B', 'derivatives', 'macos'), { recursive: true, force: true });
  // Vanthor brand masters add a second macOS-only icon tree; exclude it from Windows too.
  rmSync(join(runtimeRoot, 'brand', 'vanthor', 'app-icons', 'macos'), { recursive: true, force: true });
  let helpMetadata;
  try {
    helpMetadata = buildHelpPayloadInto(runtimeRoot, { repoRoot });
  } catch (error) {
    fail(`help bundle build failed: ${error?.message || error}`);
  }
  log(`built validated offline help bundle ${helpMetadata.bundle.exportDigest} from help source ${helpMetadata.source.version}`);
  log(`staged runtime payload (${plan.channel})`);

  const templateHashes = {};
  for (const name of ['launch.ps1', 'stop.ps1', 'launcher-host.mjs']) {
    templateHashes[name] = copyTemplate(templateDir, name, join(root, 'packaging', 'windows', name));
  }
  for (const [templateName, outputName] of [['launch.cmd', plan.launcherFile], ['stop.cmd', plan.stopLauncherFile]]) {
    const rendered = toCrlf(renderWindowsTemplate(readFileSync(join(templateDir, templateName), 'utf8'), plan));
    writeText(join(root, outputName), rendered);
    templateHashes[outputName] = sha256Buffer(Buffer.from(rendered, 'utf8'));
  }
  copyTemplate(templateDir, 'README.md', join(root, 'README.md'));

  const channelInfo = {
    schema: 1,
    channel: plan.channel,
    appName: plan.appName,
    profileName: plan.profileName,
    stateRootPrefix: STATE_ROOT_PREFIX,
    defaultPort: plan.port,
    version: plan.version,
    nodeVersion: node.version,
    startLauncher: plan.launcherFile,
    stopLauncher: plan.stopLauncherFile,
    icon: plan.iconFile,
  };
  writeText(join(root, 'windows-channel.json'), `${JSON.stringify(channelInfo, null, 2)}\n`);

  const iconSourceRelative = existsSync(join(repoRoot, ICON_SOURCE_RELATIVE))
    ? ICON_SOURCE_RELATIVE
    : LEGACY_ICON_SOURCE_RELATIVE;
  const iconSource = join(repoRoot, iconSourceRelative);
  if (!existsSync(iconSource)) fail(`brand icon is missing: ${iconSourceRelative}`);
  copyFileSync(iconSource, join(root, plan.iconFile));
  const icon = { file: plan.iconFile, source: iconSourceRelative, sha256: sha256File(iconSource), bytes: statSync(iconSource).size };

  const nodeDir = join(root, 'runtime', 'node');
  mkdirSync(nodeDir, { recursive: true });
  writeFileSync(join(nodeDir, 'node.exe'), node.nodeExe);
  writeFileSync(join(nodeDir, 'LICENSE'), node.license);

  return { root, runtimeRoot, templateDir, templateHashes, icon, help: helpMetadata };
}

function materializeNodeModules(runtimeRoot, log) {
  const modulesRoot = join(runtimeRoot, 'node_modules');
  if (!existsSync(modulesRoot)) fail('dependency install did not create node_modules');
  const links = [];
  const collect = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = join(dir, entry.name);
      if (entry.isSymbolicLink()) links.push(absolute);
      else if (entry.isDirectory()) collect(absolute);
    }
  };
  collect(modulesRoot);
  const runtimeReal = realpathSync(runtimeRoot);
  let materialized = 0;
  for (const link of links) {
    const relativeLink = toPosix(relative(modulesRoot, link));
    if (relativeLink === '.bin' || relativeLink.startsWith('.bin/')) continue;
    const target = realpathSync(link);
    const within = relative(runtimeReal, target);
    if (within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) {
      fail(`node_modules symlink points outside the runtime payload: ${relativeLink}`);
    }
    if (!statSync(target).isDirectory()) fail(`unsupported node_modules symlink target (not a directory): ${relativeLink}`);
    rmSync(link, { recursive: true, force: true });
    cpSync(target, link, { recursive: true, dereference: true });
    materialized += 1;
  }
  rmSync(join(modulesRoot, '.bin'), { recursive: true, force: true });
  rmSync(join(modulesRoot, '.package-lock.json'), { force: true });
  const leftover = walkFiles(modulesRoot).symlinks;
  if (leftover.length > 0) fail(`node_modules still contains symlinks after materialisation: ${leftover.slice(0, 10).join(', ')}`);
  log(`materialised ${materialized} workspace links into real node_modules directories`);
}

/**
 * Install/copy production dependencies in app/ and make the tree ZIP-safe:
 * workspace symlinks become real directories, no .bin/shims or native addons.
 */
export function installProductionDependencies(runtimeRoot, { modulesFrom = null, log = () => {} } = {}) {
  const modulesRoot = join(runtimeRoot, 'node_modules');
  if (modulesFrom) {
    const source = resolve(modulesFrom);
    assertDirectory(source, '--modules-from directory');
    rmSync(modulesRoot, { recursive: true, force: true });
    cpSync(source, modulesRoot, { recursive: true, dereference: true });
    log(`copied production node_modules from ${source}`);
  } else {
    rmSync(modulesRoot, { recursive: true, force: true });
    const npmArgs = ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'];
    const env = { ...process.env, npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false' };
    log('running npm ci --omit=dev --ignore-scripts inside the staged runtime payload');
    let result;
    if (process.env.npm_execpath) {
      result = run(process.execPath, [process.env.npm_execpath, ...npmArgs], { cwd: runtimeRoot, env });
    } else if (process.platform === 'win32') {
      result = run('npm.cmd', npmArgs, { cwd: runtimeRoot, env, shell: true });
    } else {
      result = run('npm', npmArgs, { cwd: runtimeRoot, env });
    }
    if (result.status !== 0) {
      const detail = `${result.stderr || result.stdout || result.error || ''}`.trim().slice(-4000);
      fail(`npm ci failed in the staged runtime payload (status ${result.status}${result.error ? `, ${result.error}` : ''}):\n${detail}`);
    }
  }
  materializeNodeModules(runtimeRoot, log);
  for (const requiredModule of REQUIRED_MODULES) {
    const target = join(modulesRoot, requiredModule);
    if (!existsSync(target)) fail(`production dependency is missing from the staged runtime: node_modules/${requiredModule}`);
    const stats = lstatSync(target);
    if (stats.isSymbolicLink() || !stats.isFile()) fail(`production dependency is not a real file after materialisation: node_modules/${requiredModule}`);
  }
  const native = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) walk(absolute);
      else if (/\.(node|dll|exe|so|dylib)$/i.test(entry.name)) native.push(toPosix(relative(runtimeRoot, absolute)));
    }
  };
  walk(modulesRoot);
  if (native.length > 0) fail(`production node_modules contains native binaries that need per-platform validation: ${native.slice(0, 10).join(', ')}`);
  return { modulesRoot };
}

// ---------------------------------------------------------------------------
// Manifest + checksums
// ---------------------------------------------------------------------------

function fileTable(root) {
  const { files, symlinks } = walkFiles(root);
  if (symlinks.length > 0) fail(`package still contains symlinks: ${symlinks.slice(0, 10).join(', ')}`);
  const listed = [];
  for (const path of files) {
    if (path === MANIFEST_NAME || path === SUMS_NAME) continue;
    const data = readFileSync(join(root, path));
    listed.push({ path, size: data.length, sha256: sha256Buffer(data) });
  }
  return listed;
}

/**
 * Write package-manifest.json and SHA256SUMS.txt at the staging root.
 * The manifest does not hash itself or SHA256SUMS.txt; SHA256SUMS.txt hashes
 * everything else including package-manifest.json.
 */
export function writePackageManifest(root, { plan, node, icon, templateHashes = null, repoRoot = REPO_ROOT }) {
  const files = fileTable(root);
  const runtimeVersion = runtimeVersionAt(repoRoot);
  if (plan.version !== runtimeVersion) {
    fail(`package manifest version "${plan.version}" does not match runtime source version "${runtimeVersion}" (refusing mismatched package metadata)`);
  }
  const stagedPackagePath = join(root, 'app', 'package.json');
  if (existsSync(stagedPackagePath)) {
    let stagedVersion = null;
    try {
      stagedVersion = JSON.parse(readFileSync(stagedPackagePath, 'utf8')).version;
    } catch (error) {
      fail(`staged runtime app/package.json is not valid JSON: ${error?.message || error}`);
    }
    if (stagedVersion !== plan.version) {
      fail(`staged runtime app/package.json version "${stagedVersion}" does not match the packaging version "${plan.version}"`);
    }
  }
  const helpVerification = verifyHelpPayloadDirectory(join(root, 'app'));
  if (!helpVerification.ok) {
    fail(`help payload verification failed while writing the manifest:\n- ${helpVerification.problems.slice(0, 30).join('\n- ')}`);
  }
  const helpMetadata = helpVerification.metadata;
  const generatedAt = process.env.SOURCE_DATE_EPOCH
    ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString()
    : new Date().toISOString();
  const manifest = {
    schema: 1,
    generator: 'scripts/build-windows-portable.mjs',
    generatedAt,
    channel: plan.channel,
    appName: plan.appName,
    profileName: plan.profileName,
    version: plan.version,
    port: plan.port,
    stateRootPrefix: STATE_ROOT_PREFIX,
    executable: { launcher: plan.launcherFile, stopLauncher: plan.stopLauncherFile, icon: plan.iconFile },
    artifact: {
      fileName: plan.zipFileName,
      rootDirectory: plan.rootDirectory,
      size: null,
      sha256: null,
    },
    sources: {
      git: gitInfo(),
      builderSha256: sha256File(fileURLToPath(import.meta.url)),
      helpersSha256: sha256File(join(repoRoot, 'scripts/v64-package-helpers.mjs')),
      helpBuilderSha256: sha256File(join(repoRoot, 'scripts/build-help-bundle.mjs')),
      packageJsonSha256: sha256File(join(repoRoot, 'package.json')),
      packageLockSha256: sha256File(join(repoRoot, 'package-lock.json')),
      templateHashes,
    },
    node: {
      version: node.version,
      target: node.target,
      sourceUrl: node.sourceUrl,
      zipSha256: node.zipSha256,
      exePath: 'runtime/node/node.exe',
      exeSha256: node.exeSha256,
      exeBytes: node.exeBytes,
      licensePath: 'runtime/node/LICENSE',
      licenseSha256: node.licenseSha256,
      pe: {
        machine: node.pe.machineHex,
        optionalMagic: node.pe.optionalMagicHex,
        peOffset: node.pe.peOffset,
      },
      expectedVersionOutput: node.version,
    },
    icon: {
      file: icon.file,
      source: icon.source,
      sha256: icon.sha256,
      bytes: icon.bytes,
      format: 'ico',
      sizes: [...WINDOWS_ICON_SIZES],
      background: '#FFFFFF',
      note: 'Vanthor app icon, PNG-in-ICO at 16/24/32/48/64/128/256 px. Provided for shortcuts the user creates; the .cmd launchers cannot show a custom Explorer icon.',
    },
    help: helpMetadata,
    files,
    fileCount: files.length,
    totalBytes: files.reduce((total, entry) => total + entry.size, 0),
    limits: [...WINDOWS_LIMITS, ...(helpMetadata.limits || [])],
  };
  writeText(join(root, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`);
  const manifestSha = sha256File(join(root, MANIFEST_NAME));
  const sumLines = [...files.map((entry) => `${entry.sha256}  ${entry.path}`), `${manifestSha}  ${MANIFEST_NAME}`].sort();
  writeText(join(root, SUMS_NAME), `${sumLines.join('\n')}\n`);
  return manifest;
}

// ---------------------------------------------------------------------------
// Static verification (ZIP + staging)
// ---------------------------------------------------------------------------

function parseSums(text) {
  const map = new Map();
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (match) map.set(match[2], match[1]);
  }
  return map;
}

function asciiOnly(buffer) {
  for (let index = 0; index < buffer.length; index += 1) {
    if (buffer[index] > 0x7f) return false;
  }
  return true;
}

function hasLoneLf(buffer) {
  for (let index = 0; index < buffer.length; index += 1) {
    if (buffer[index] === 0x0a && (index === 0 || buffer[index - 1] !== 0x0d)) return true;
  }
  return false;
}

/**
 * Verify the content of a staged/extracted package against its own manifest.
 * `files` is a Map of path (relative to the package root) -> Buffer.
 */
export function verifyPackageContents({ files, manifest }) {
  const problems = [];
  const text = (path) => {
    const buffer = files.get(path);
    return buffer ? buffer.toString('utf8') : null;
  };
  if (!manifest || typeof manifest !== 'object') return ['package-manifest.json is missing or invalid'];
  if (manifest.schema !== 1) problems.push(`unsupported manifest schema: ${manifest.schema}`);
  if (!manifest.artifact || typeof manifest.artifact.rootDirectory !== 'string') problems.push('manifest artifact metadata is incomplete');
  const plan = {
    channel: manifest.channel,
    appName: manifest.appName,
    version: manifest.version,
    port: manifest.port,
    rootDirectory: manifest.artifact?.rootDirectory,
    launcherFile: manifest.executable?.launcher,
    stopLauncherFile: manifest.executable?.stopLauncher,
    iconFile: manifest.executable?.icon,
  };
  if (!['stable', 'development'].includes(plan.channel)) problems.push(`unexpected channel: ${plan.channel}`);
  if (!Number.isInteger(plan.port) || plan.port < 1 || plan.port > 65535) problems.push(`unexpected port: ${plan.port}`);
  if (plan.channel === 'stable' && plan.port !== WINDOWS_CHANNEL_PORTS.stable) problems.push(`stable port ${plan.port} is not ${WINDOWS_CHANNEL_PORTS.stable}`);
  if (plan.channel === 'development' && plan.port !== WINDOWS_CHANNEL_PORTS.development) problems.push(`development port ${plan.port} is not ${WINDOWS_CHANNEL_PORTS.development}`);

  // Manifest file table vs. actual files.
  const actual = new Map();
  for (const [path, buffer] of files) {
    if (path === MANIFEST_NAME || path === SUMS_NAME) continue;
    actual.set(path, { size: buffer.length, sha256: sha256Buffer(buffer) });
  }
  const listed = new Map((manifest.files || []).map((entry) => [entry.path, entry]));
  if (actual.size !== listed.size) problems.push(`file count mismatch: manifest ${listed.size}, package ${actual.size}`);
  for (const [path, facts] of actual) {
    const entry = listed.get(path);
    if (!entry) { problems.push(`file not listed in manifest: ${path}`); continue; }
    if (entry.size !== facts.size) problems.push(`size mismatch: ${path}`);
    if (entry.sha256 !== facts.sha256) problems.push(`sha256 mismatch: ${path}`);
  }
  for (const path of listed.keys()) if (!actual.has(path)) problems.push(`file listed in manifest is missing: ${path}`);
  const sum = [...actual.values()].reduce((total, facts) => total + facts.size, 0);
  if (manifest.fileCount !== listed.size) problems.push(`manifest fileCount ${manifest.fileCount} != ${listed.size}`);
  if (manifest.totalBytes !== sum) problems.push(`manifest totalBytes ${manifest.totalBytes} != ${sum}`);

  // SHA256SUMS.txt must cover every other file and the manifest itself.
  const sumsText = text(SUMS_NAME);
  if (sumsText === null) problems.push('SHA256SUMS.txt is missing');
  else {
    const sums = parseSums(sumsText);
    for (const [path, facts] of actual) {
      if (sums.get(path) !== facts.sha256) problems.push(`SHA256SUMS.txt hash mismatch/missing: ${path}`);
    }
    const manifestFacts = actual.get(MANIFEST_NAME);
    const manifestSha = manifestFacts ? manifestFacts.sha256 : null;
    const manifestBuffer = files.get(MANIFEST_NAME);
    const realManifestSha = manifestBuffer ? sha256Buffer(manifestBuffer) : null;
    if (sums.get(MANIFEST_NAME) !== realManifestSha) problems.push('SHA256SUMS.txt does not match package-manifest.json');
    if (sums.size !== actual.size + 1) problems.push(`SHA256SUMS.txt has ${sums.size} entries, expected ${actual.size + 1}`);
    if (manifestSha && manifestSha !== realManifestSha) problems.push('package-manifest.json hash changed while verifying');
  }

  // Offline help payload: hashes, pure bundle validation, static export
  // verification, source/hash linkage, review honesty and metadata agreement.
  if (!manifest.help || typeof manifest.help !== 'object') problems.push('manifest help metadata is missing');
  const helpCheck = verifyHelpPayloadFiles(files, {
    prefix: 'app/',
    expected: manifest.help && typeof manifest.help === 'object' ? manifest.help : null,
  });
  for (const problem of helpCheck.problems) problems.push(`help: ${problem}`);

  // Required layout.
  const required = [
    plan.launcherFile, plan.stopLauncherFile, 'README.md', 'windows-channel.json', 'package-manifest.json', SUMS_NAME,
    'packaging/windows/launch.ps1', 'packaging/windows/stop.ps1', 'packaging/windows/launcher-host.mjs',
    'runtime/node/node.exe', 'runtime/node/LICENSE',
    plan.iconFile,
    'app/package.json', 'app/package-lock.json', 'app/apps/local-runtime/src/server.js',
    ...REQUIRED_MODULES.map((name) => `app/node_modules/${name}`),
    'app/node_modules/@shall/shall-store/src/index.js',
    'app/help/help-package.json', 'app/help/help-bundle.json', 'app/help/static/manifest.json',
    'app/docs/help/shall-help.v1.json',
  ];
  for (const path of required) {
    if (typeof path !== 'string' || path.startsWith('undefined')) { problems.push(`manifest executable metadata is incomplete: ${path}`); continue; }
    if (!files.has(path)) problems.push(`required file missing: ${path}`);
  }

  // Channel metadata.
  if (files.has('windows-channel.json')) {
    try {
      const channelInfo = JSON.parse(text('windows-channel.json'));
      if (channelInfo.channel !== plan.channel) problems.push('windows-channel.json channel mismatch');
      if (channelInfo.appName !== plan.appName) problems.push('windows-channel.json appName mismatch');
      if (channelInfo.defaultPort !== plan.port) problems.push('windows-channel.json defaultPort mismatch');
      if (channelInfo.version !== plan.version) problems.push('windows-channel.json version mismatch');
      if (channelInfo.icon !== plan.iconFile) problems.push('windows-channel.json icon mismatch');
    } catch (error) {
      problems.push(`windows-channel.json is not valid JSON: ${error.message}`);
    }
  }
  if (files.has('app/package.json')) {
    try {
      const runtimePackage = JSON.parse(text('app/package.json'));
      if (runtimePackage.version !== plan.version) problems.push(`app/package.json version ${runtimePackage.version} does not match manifest version ${plan.version}`);
    } catch (error) {
      problems.push(`app/package.json is not valid JSON: ${error.message}`);
    }
  }

  // PE headers: the only executable binary is runtime/node/node.exe, and it is PE32+ x64.
  const nodePath = 'runtime/node/node.exe';
  if (files.has(nodePath)) {
    const pe = inspectPeX64(files.get(nodePath));
    if (!pe.ok) problems.push(`runtime/node/node.exe is not a PE32+ x64 binary: ${pe.reason}`);
    else {
      if (manifest.node?.pe?.machine !== pe.machineHex) problems.push('manifest node.pe.machine does not match node.exe');
      if (manifest.node?.exeSha256 !== sha256Buffer(files.get(nodePath))) problems.push('manifest node.exe sha256 mismatch');
    }
    if (manifest.node?.version !== undefined && !String(manifest.node.version).startsWith('v')) problems.push('manifest node.version is not v-prefixed');
  }

  // Bundled shortcut icon: Vanthor PNG-in-ICO at the seven standard sizes,
  // byte-identical to the manifest's recorded approved source.
  const iconBuffer = files.get(plan.iconFile);
  if (!manifest.icon || typeof manifest.icon !== 'object') problems.push('manifest icon metadata is missing');
  if (iconBuffer) {
    const ico = inspectIco(iconBuffer);
    if (!ico.ok) problems.push(`bundled icon is not a valid 7-size PNG-in-ICO: ${ico.problems.slice(0, 4).join('; ')}`);
    if (manifest.icon?.file !== plan.iconFile) problems.push('manifest icon.file does not match executable.icon');
    if (manifest.icon?.source !== ICON_SOURCE_RELATIVE && manifest.icon?.source !== LEGACY_ICON_SOURCE_RELATIVE) {
      problems.push(`manifest icon.source is not ${ICON_SOURCE_RELATIVE}`);
    }
    if (manifest.icon?.sha256 !== sha256Buffer(iconBuffer)) problems.push('manifest icon.sha256 does not match the bundled icon');
    if (manifest.icon?.bytes !== undefined && manifest.icon.bytes !== iconBuffer.length) problems.push('manifest icon.bytes does not match the bundled icon');
  }

  // Launchers: ASCII, CRLF .cmd files that call the bundled PowerShell scripts.
  const startCmd = text(plan.launcherFile);
  const stopCmd = text(plan.stopLauncherFile);
  for (const [name, content, script] of [[plan.launcherFile, startCmd, 'launch.ps1'], [plan.stopLauncherFile, stopCmd, 'stop.ps1']]) {
    if (content === null) continue;
    const buffer = files.get(name);
    if (!asciiOnly(buffer)) problems.push(`${name} must be ASCII-only`);
    if (hasLoneLf(buffer)) problems.push(`${name} must use CRLF line endings`);
    if (!content.startsWith('@echo off')) problems.push(`${name} must start with @echo off`);
    if (!content.includes(`-Channel ${plan.channel}`)) problems.push(`${name} does not pass -Channel ${plan.channel}`);
    if (!content.includes(`packaging\\windows\\${script}`)) problems.push(`${name} does not reference packaging\\windows\\${script}`);
    if (!content.includes('powershell.exe')) problems.push(`${name} does not invoke Windows PowerShell`);
    if (!content.includes('-ExecutionPolicy Bypass')) problems.push(`${name} does not pass -ExecutionPolicy Bypass`);
    if (/__[A-Z0-9_]+__/.test(content)) problems.push(`${name} still contains a template placeholder`);
  }
  const ps1Checks = [
    ['packaging/windows/launch.ps1', ['$env:LOCALAPPDATA', 'LocalApplicationData', '/api/v1/health', '--app=', 'msedge.exe', 'chrome.exe', '--user-data-dir', 'System.Threading.Mutex', 'launcher-host.mjs', '-WindowStyle Hidden', 'Start-Process']],
    ['packaging/windows/stop.ps1', ['/shutdown', 'Win32_Process', 'launcher-host.mjs', 'Stop-Process', 'Bearer', 'runtime.json']],
  ];
  for (const [name, needles] of ps1Checks) {
    const buffer = files.get(name);
    if (!buffer) continue;
    if (!asciiOnly(buffer)) problems.push(`${name} must be ASCII-only for Windows PowerShell 5.1`);
    if (buffer.length < 500) problems.push(`${name} is unexpectedly small`);
    const content = buffer.toString('utf8');
    for (const needle of needles) if (!content.includes(needle)) problems.push(`${name} is missing expected content: ${needle}`);
    if (/(Invoke-Expression|\biex\b|cmd\.exe\s+\/c)/i.test(content)) problems.push(`${name} contains a shell evaluation pattern`);
  }
  const hostText = text('packaging/windows/launcher-host.mjs');
  if (hostText !== null) {
    for (const needle of ['127.0.0.1', '/api/v1/health', "process.emit('SIGINT')", 'timingSafeEqual', 'SHALL_DATA_DIR', 'SHALL_COCKPIT_AUTOSTART', 'runtime.json']) {
      if (!hostText.includes(needle)) problems.push(`launcher-host.mjs is missing expected content: ${needle}`);
    }
  }

  // No macOS-only or native binaries, no symlinks, no test payload, no secrets.
  let exeCount = 0;
  let nodeExeCount = 0;
  for (const [path, buffer] of files) {
    if (path.includes('Contents/MacOS') || /\.(dmg|icns|dylib)$/i.test(path) || path.includes('.app/') || path.endsWith('/ShallHost')) {
      problems.push(`macOS-only artifact in Windows package: ${path}`);
    }
    if (/\.exe$/i.test(path)) {
      exeCount += 1;
      if (path === nodePath) nodeExeCount += 1;
      else problems.push(`unexpected Windows executable: ${path}`);
    }
    if (/\.(dll|node)$/i.test(path)) problems.push(`unexpected native binary: ${path}`);
    if (path !== nodePath) {
      if (buffer.length >= 4) {
        const magic = buffer.subarray(0, 4).toString('hex');
        if (magic === '7f454c46') problems.push(`ELF binary in Windows package: ${path}`);
        if (['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe'].includes(magic)) problems.push(`Mach-O binary in Windows package: ${path}`);
      }
    }
    if (path.startsWith('app/') && !path.startsWith('app/node_modules/')) {
      const segments = path.split('/');
      if (segments.includes('test') || segments.includes('tests')) problems.push(`test directory leaked into runtime payload: ${path}`);
      if (/\.test\.(m?js|cjs|ts)$/i.test(path)) problems.push(`test file leaked into runtime payload: ${path}`);
    }
    if (path.includes('/.bin/') || path.startsWith('.bin/')) problems.push(`package-manager shim leaked into package: ${path}`);
    const base = basename(path);
    if (base === '.DS_Store' || /^\.env(\..*)?$/.test(base) || /\.(pem|key|p12)$/i.test(base) || /^id_(rsa|ed25519|ecdsa)(\.pub)?$/.test(base)) {
      problems.push(`sensitive/local-only file leaked into package: ${path}`);
    }
    if (path.startsWith('app/apps/') || path.startsWith('app/packages/') || path.startsWith('app/scripts/')) {
      if (path.includes('/node_modules/')) problems.push(`source payload unexpectedly contains node_modules: ${path}`);
    }
  }
  if (exeCount !== 1 || nodeExeCount !== 1) problems.push(`expected exactly one .exe (runtime/node/node.exe), found ${exeCount} (.exe) / ${nodeExeCount} (node.exe)`);

  // The workspace @shall packages must be real directories (ZIP has no symlinks).
  for (const moduleName of ['@shall/shall-store', '@shall/local-runtime']) {
    if (!files.has(`app/node_modules/${moduleName}/package.json`)) problems.push(`materialised workspace module missing: ${moduleName}`);
  }

  return problems;
}

/**
 * Verify a built Windows portable ZIP: integrity, manifest hashes, layout,
 * PE32+ header for node.exe, Windows launcher text checks, no mac-only bits.
 */
export function verifyWindowsZip(zipPath) {
  const absoluteZip = resolve(zipPath);
  const result = {
    ok: false, zipPath: absoluteZip, zipSha256: null, zipSize: null, rootDirectory: null,
    channel: null, appName: null, version: null, port: null, entryCount: 0, manifestFileCount: 0,
    totalBytes: 0, node: null, problems: [],
  };
  let buffer;
  try {
    buffer = readFileSync(absoluteZip);
  } catch (error) {
    result.problems.push(`cannot read zip: ${error.message}`);
    return result;
  }
  result.zipSha256 = sha256Buffer(buffer);
  result.zipSize = buffer.length;
  let entries;
  let extracted;
  try {
    entries = readZipDirectory(buffer);
    extracted = extractZipEntries(buffer);
  } catch (error) {
    result.problems.push(`invalid zip archive: ${error.message}`);
    return result;
  }
  result.entryCount = entries.length;
  // ZIP symlink entries are rejected: a Windows extractor would not create them as links.
  for (const entry of entries) {
    const mode = (entry.externalAttrs >>> 16) & 0o170000;
    if (mode === 0o120000) result.problems.push(`symlink entry in archive: ${entry.path}`);
    if (!entry.path.includes('/')) result.problems.push(`archive entry outside the single root directory: ${entry.path}`);
  }
  const roots = new Set(entries.map((entry) => entry.path.split('/')[0]));
  if (roots.size !== 1) {
    result.problems.push(`archive must have exactly one top-level directory, found: ${[...roots].slice(0, 5).join(', ')}`);
    return result;
  }
  const rootName = [...roots][0];
  result.rootDirectory = rootName;
  const prefix = `${rootName}/`;
  const files = new Map();
  for (const [path, data] of extracted) {
    if (!path.startsWith(prefix)) {
      result.problems.push(`archive entry outside the single root: ${path}`);
      continue;
    }
    files.set(path.slice(prefix.length), data);
  }
  const manifestBuffer = files.get(MANIFEST_NAME);
  let manifest = null;
  if (!manifestBuffer) {
    result.problems.push('package-manifest.json is missing from the archive root');
    return result;
  }
  try {
    manifest = JSON.parse(manifestBuffer.toString('utf8'));
    if (manifest.artifact.rootDirectory !== rootName) result.problems.push('manifest rootDirectory does not match the archive root');
    result.channel = manifest.channel;
    result.appName = manifest.appName;
    result.version = manifest.version;
    result.port = manifest.port;
    result.manifestFileCount = Array.isArray(manifest.files) ? manifest.files.length : 0;
    result.node = manifest.node ? { version: manifest.node.version, target: manifest.node.target, exeSha256: manifest.node.exeSha256, zipSha256: manifest.node.zipSha256, sourceUrl: manifest.node.sourceUrl } : null;
    result.help = manifest.help ? {
      bundleVersion: manifest.help.bundle?.version ?? null,
      exportDigest: manifest.help.bundle?.exportDigest ?? null,
      sourceVersion: manifest.help.source?.version ?? null,
      reviewed: manifest.help.review?.reviewed ?? null,
      pendingReview: manifest.help.review?.pendingReview ?? null,
      staticPages: Array.isArray(manifest.help.static?.pages) ? manifest.help.static.pages.length : 0,
    } : null;
    result.totalBytes = [...files.values()].reduce((total, data) => total + data.length, 0);
    result.problems.push(...verifyPackageContents({ files, manifest }));
  } catch (error) {
    result.problems.push(`package-manifest.json is not valid JSON: ${error.message}`);
  }

  // Optional sidecar checks next to the ZIP.
  try {
    const checksumPath = absoluteZip.replace(/\.zip$/i, '.zip.sha256');
    if (existsSync(checksumPath)) {
      const line = readFileSync(checksumPath, 'utf8').trim().split(/\r?\n/)[0] || '';
      const expected = line.split(/\s+/)[0];
      if (expected !== result.zipSha256) result.problems.push('sidecar .zip.sha256 does not match the archive');
    }
    const sidecarManifestPath = absoluteZip.replace(/\.zip$/i, '.manifest.json');
    if (existsSync(sidecarManifestPath)) {
      const sidecar = JSON.parse(readFileSync(sidecarManifestPath, 'utf8'));
      if (sidecar.artifact?.sha256 !== result.zipSha256) result.problems.push('sidecar manifest artifact.sha256 does not match the archive');
      if (sidecar.artifact?.size !== result.zipSize) result.problems.push('sidecar manifest artifact.size does not match the archive');
    }
  } catch (error) {
    result.problems.push(`sidecar verification failed: ${error.message}`);
  }
  result.ok = result.problems.length === 0;
  return result;
}

/**
 * Verify a staging directory (used by --no-zip) with the same content checks.
 */
export function verifyWindowsStagingDirectory(rootDir) {
  const absoluteRoot = resolve(rootDir);
  const result = { ok: false, rootDirectory: absoluteRoot, channel: null, appName: null, version: null, port: null, manifestFileCount: 0, problems: [] };
  let files;
  try {
    const walked = walkFiles(absoluteRoot);
    if (walked.symlinks.length > 0) result.problems.push(`staging still contains symlinks: ${walked.symlinks.slice(0, 10).join(', ')}`);
    files = new Map(walked.files.map((path) => [path, readFileSync(join(absoluteRoot, path))]));
  } catch (error) {
    result.problems.push(`cannot read staging directory: ${error.message}`);
    return result;
  }
  const manifestBuffer = files.get(MANIFEST_NAME);
  if (!manifestBuffer) {
    result.problems.push('package-manifest.json is missing from the staging root');
    return result;
  }
  try {
    const manifest = JSON.parse(manifestBuffer.toString('utf8'));
    result.channel = manifest.channel;
    result.appName = manifest.appName;
    result.version = manifest.version;
    result.port = manifest.port;
    result.manifestFileCount = Array.isArray(manifest.files) ? manifest.files.length : 0;
    result.problems.push(...verifyPackageContents({ files, manifest }));
  } catch (error) {
    result.problems.push(`package-manifest.json is not valid JSON: ${error.message}`);
  }
  result.ok = result.problems.length === 0;
  return result;
}

// ---------------------------------------------------------------------------
// Build orchestration
// ---------------------------------------------------------------------------

function prepareOutputDirectory(outputDir) {
  mkdirSync(outputDir, { recursive: true, mode: 0o755 });
  return outputDir;
}

async function buildChannel({ channel, options, node, outputDir, workDir, log }) {
  const plan = windowsChannelPlan(channel, { version: options.version, port: options.port });
  const stagingParent = join(workDir, `stage-${channel}`);
  const staged = stageWindowsPackage({ plan, stagingRoot: stagingParent, node, log });
  installProductionDependencies(staged.runtimeRoot, { modulesFrom: options.modulesFrom, log });
  // strip extraneous template hashes that are not content hashes of repo files we want? (keep as provenance)
  const manifest = writePackageManifest(staged.root, {
    plan, node: node.info, icon: staged.icon, templateHashes: staged.templateHashes,
  });
  if (options.noZip) {
    const verification = verifyWindowsStagingDirectory(staged.root);
    if (!verification.ok) fail(`staged package failed verification:\n- ${verification.problems.slice(0, 30).join('\n- ')}`);
    return {
      channel, appName: plan.appName, version: plan.version, port: plan.port, stagingRoot: staged.root, manifest, verification,
      help: { bundleVersion: manifest.help.bundle.version, exportDigest: manifest.help.bundle.exportDigest, reviewed: manifest.help.review.reviewed, pendingReview: manifest.help.review.pendingReview },
    };
  }
  const zipPath = join(outputDir, plan.zipFileName);
  const zipEntries = [];
  for (const path of walkFiles(staged.root).files) {
    zipEntries.push({ path: `${plan.rootDirectory}/${path}`, data: readFileSync(join(staged.root, path)) });
  }
  log(`writing ${plan.zipFileName} (${zipEntries.length} entries)`);
  const zipBuffer = createZip(zipEntries);
  writeFileSync(zipPath, zipBuffer);
  const zipSha256 = sha256Buffer(zipBuffer);
  const externalManifest = {
    ...manifest,
    artifact: { ...manifest.artifact, size: zipBuffer.length, sha256: zipSha256 },
  };
  writeText(join(outputDir, plan.externalManifestFileName), `${JSON.stringify(externalManifest, null, 2)}\n`);
  writeText(join(outputDir, plan.checksumFileName), `${zipSha256}  ${plan.zipFileName}\n`);
  const verification = verifyWindowsZip(zipPath);
  if (!verification.ok) {
    rmSync(zipPath, { force: true });
    fail(`built ZIP failed verification:\n- ${verification.problems.slice(0, 30).join('\n- ')}`);
  }
  return {
    channel,
    appName: plan.appName,
    version: plan.version,
    port: plan.port,
    zipPath,
    zipFileName: plan.zipFileName,
    zipSize: zipBuffer.length,
    zipSha256,
    manifestPath: join(outputDir, plan.externalManifestFileName),
    checksumPath: join(outputDir, plan.checksumFileName),
    entryCount: verification.entryCount,
    manifestFileCount: verification.manifestFileCount,
    node: verification.node,
    help: verification.help,
    verificationOk: verification.ok,
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const USAGE = [
  'usage: node scripts/build-windows-portable.mjs [options]',
  '',
  'Builds a portable Windows x64 ZIP for one channel (staging only; nothing is installed).',
  '',
  'options:',
  '  --channel <stable|development|all>  Channel to build (default: stable).',
  '  --output <dir>                       Artifact directory (default: artifacts/windows).',
  '  --work <dir>                         Staging parent directory (default: new temp dir).',
  '  --keep-work                          Keep the staging directory after the build.',
  '  --version <x.y.z>                    App version (default: package.json version).',
  '  --port <1..65535>                    Override the channel loopback port (single channel only).',
  '  --node-version <vX.Y.Z>              Bundled Node runtime version (default: v24.24.0).',
  '  --node-zip <path>                    Use a local official node-<version>-win-x64.zip.',
  '  --node-sha256 <hex>                  Required checksum for a non-pinned Node version.',
  '  --node-cache <dir>                   Download cache (default: ~/.cache/shall-windows-node).',
  '  --modules-from <dir>                 Copy an existing production node_modules instead of npm ci.',
  '  --no-zip                             Build + verify the staging directory only.',
  '  --verify <zip>                       Verify an existing ZIP (hashes, layout, PE, launchers).',
  '  --print-plan                         Print the channel plan JSON and exit.',
  '  -h, --help                           Show this help.',
  '',
  'Node >= 22.5 is required. npm ci needs network access unless --node-zip/--node-cache and --modules-from are supplied.',
].join('\n');

function parseCli(args) {
  const options = { channel: 'stable', output: null, work: null, keepWork: false, version: null, port: null, nodeVersion: DEFAULT_NODE_VERSION, nodeZip: null, nodeSha256: null, nodeCache: null, modulesFrom: null, noZip: false, verify: null, printPlan: false, help: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '-h' || arg === '--help') { options.help = true; continue; }
    if (arg === '--keep-work') { options.keepWork = true; continue; }
    if (arg === '--no-zip') { options.noZip = true; continue; }
    if (arg === '--print-plan') { options.printPlan = true; continue; }
    const equals = arg.indexOf('=');
    const rawKey = arg.startsWith('--') ? (equals === -1 ? arg.slice(2) : arg.slice(2, equals)) : null;
    const known = { channel: 'channel', output: 'output', work: 'work', version: 'version', port: 'port', 'node-version': 'nodeVersion', 'node-zip': 'nodeZip', 'node-sha256': 'nodeSha256', 'node-cache': 'nodeCache', 'modules-from': 'modulesFrom', verify: 'verify' };
    if (rawKey && rawKey in known) {
      let value;
      if (equals !== -1) value = arg.slice(equals + 1);
      else {
        if (index + 1 >= args.length) fail(`--${rawKey} requires a value`);
        value = args[index + 1];
        index += 1;
      }
      options[known[rawKey]] = value;
      continue;
    }
    fail(`unknown argument: ${arg}`);
  }
  return options;
}

async function main(argv) {
  const options = parseCli(argv);
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (options.verify) {
    const result = verifyWindowsZip(resolve(options.verify));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!result.ok) {
      process.stderr.write(`build-windows-portable: ZIP verification failed:\n- ${result.problems.slice(0, 40).join('\n- ')}\n`);
      return 1;
    }
    return 0;
  }
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 5)) fail(`this builder needs Node.js >= 22.5 (running ${process.versions.node})`);
  const version = options.version ?? repoVersion();
  const channels = options.channel === 'all' ? ['stable', 'development'] : [options.channel];
  for (const channel of channels) {
    if (!(channel in WINDOWS_CHANNEL_PORTS)) fail(`unknown channel "${channel}" (expected stable, development or all)`);
  }
  if (options.channel === 'all' && options.port !== null) fail('--port can only be used with a single channel');
  if (options.port !== null) {
    if (!/^\d{1,5}$/.test(String(options.port)) || Number(options.port) < 1 || Number(options.port) > 65535) fail(`--port must be an integer from 1 to 65535 (got ${options.port})`);
  }
  if (options.printPlan) {
    process.stdout.write(`${JSON.stringify(channels.map((channel) => windowsChannelPlan(channel, { version, port: options.port === null ? undefined : Number(options.port) })), null, 2)}\n`);
    return 0;
  }
  const log = (message) => process.stderr.write(`[build-windows-portable] ${message}\n`);
  const outputDir = prepareOutputDirectory(resolve(options.output ?? join(REPO_ROOT, 'artifacts', 'windows')));
  const workDir = options.work ? resolve(options.work) : mkdtempSync(join(tmpdir(), 'shall-windows-build-'));
  mkdirSync(workDir, { recursive: true });
  log(`work directory: ${workDir}`);
  try {
    const node = await obtainWindowsNode({
      nodeZipPath: options.nodeZip,
      nodeVersion: options.nodeVersion,
      nodeSha256: options.nodeSha256,
      cacheDir: options.nodeCache ?? defaultNodeCacheDir(),
      log,
    });
    log(`Node runtime: ${node.info.version} ${node.info.target} (${node.info.source}), zip sha256 ${node.info.zipSha256}, node.exe sha256 ${node.info.exeSha256}`);
    const results = [];
    for (const channel of channels) {
      const result = await buildChannel({
        channel,
        options: { version, port: options.port === null ? undefined : Number(options.port), modulesFrom: options.modulesFrom, noZip: options.noZip },
        node,
        outputDir,
        workDir,
        log,
      });
      results.push(result);
    }
    process.stdout.write(`${JSON.stringify({ ok: true, node: node.info, artifacts: results }, null, 2)}\n`);
    return 0;
  } finally {
    if (!options.keepWork) {
      for (const channel of channels) rmSync(join(workDir, `stage-${channel}`), { recursive: true, force: true });
      if (!options.work) {
        try { rmSync(workDir, { recursive: true, force: true }); } catch { /* temp dir cleanup is best effort */ }
      }
    }
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      if (error instanceof BuildError) process.stderr.write(`build-windows-portable: ${error.message}\n`);
      else process.stderr.write(`build-windows-portable: ${error && error.stack ? error.stack : error}\n`);
      process.exitCode = 1;
    });
}
