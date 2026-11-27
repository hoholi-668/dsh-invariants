#!/usr/bin/env node
// dsh-doctor CLI —— 只读体检，不修改任何文件。
// 退出码：0=全绿，1=有警告，2=有错误。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import {
  checkCompaction, checkDanglingRefs, checkSessionSizes,
  checkMemoryCap, checkPresetDrift, checkUncoveredSessions, summarize, DEFAULTS,
} from '../lib/checks.js';

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const HOME = opt('home', process.env.DSH_HOME || path.join(os.homedir(), '.dsh'));
const SESSIONS_JSON = opt('sessions-json', '');
const WINDOW = Number(opt('window', DEFAULTS.window));
const FIXED = Number(opt('fixed-overhead', DEFAULTS.fixedOverhead));
const SERVICE = opt('service', '');
const JSON_OUT = args.includes('--json');
const SESSIONS_DIR = path.join(HOME, 'sessions');

function readJson(p, fallback = null) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}
function walk(dirs, fn) {
  for (const d of dirs) fn(d);
}
function sessionExists(sid) {
  if (!fs.existsSync(SESSIONS_DIR)) return true; // 无法判断时不误报
  return fs.readdirSync(SESSIONS_DIR, { withFileTypes: true })
    .some((d) => d.isDirectory() && fs.existsSync(path.join(SESSIONS_DIR, d.name, sid)));
}
function sizeMbOf(sid) {
  if (!fs.existsSync(SESSIONS_DIR)) return NaN;
  for (const d of fs.readdirSync(SESSIONS_DIR, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const f = path.join(SESSIONS_DIR, d.name, sid, 'session.v4.jsonl.zstd');
    if (fs.existsSync(f)) return fs.statSync(f).size / 1048576;
  }
  return NaN;
}


function collectSessions() {
  if (!fs.existsSync(SESSIONS_DIR)) return [];
  const out = [];
  for (const d of fs.readdirSync(SESSIONS_DIR, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const wsDir = path.join(SESSIONS_DIR, d.name);
    for (const s of fs.readdirSync(wsDir, { withFileTypes: true })) {
      if (!s.isDirectory()) continue;
      const f2 = path.join(wsDir, s.name, 'session.v4.jsonl.zstd');
      if (!fs.existsSync(f2)) continue;
      out.push({ id: s.name, sizeMb: fs.statSync(f2).size / 1048576, mtimeMs: fs.statSync(f2).mtimeMs });
    }
  }
  return out;
}
const mappings = SESSIONS_JSON ? (readJson(SESSIONS_JSON, {})?.sessions ?? {}) : {};
const cr = readJson(path.join(HOME, 'storages', 'compact-ratio.json'), { ratios: {}, retains: {} });
const ws = readJson(path.join(HOME, 'storages', 'workspace.json'), null);
const bridgeCfg = readJson('/opt/qq-bridge/config.json', null);
const maxMb = Number(bridgeCfg?.socialV2?.sessionRotate?.maxMb) || 0;

const results = [
  ...checkCompaction({ mappings, ratios: cr.ratios, retains: cr.retains }, { window: WINDOW, fixedOverhead: FIXED }),
  ...checkDanglingRefs({ workspaces: ws?.tables?.workspaces, sessionExists }),
  ...checkSessionSizes({ mappings, sizeMbOf, maxMb }),
  ...checkUncoveredSessions({ sessions: collectSessions(), ratios: cr.ratios, archived: ws?.global?.archivedSessionIds }),
];

if (SERVICE) {
  try {
    const memMax = execSync(`systemctl show -p MemoryMax --value ${SERVICE}`, { encoding: 'utf8' }).trim();
    const env = execSync(`systemctl show -p Environment --value ${SERVICE}`, { encoding: 'utf8' }).trim();
    const heapMb = Number(/max-old-space-size=(\d+)/.exec(env)?.[1] ?? 0);
    const memoryMaxMb = memMax === 'infinity' ? 0 : Number(memMax) / 1048576;
    results.push(...checkMemoryCap({ memoryMaxMb, heapMb }));
  } catch { /* 无 systemd 时跳过 */ }
}

try {
  const build = '/opt/qq-bridge/scripts/build-agent-preset-patches.mjs';
  if (fs.existsSync(build)) {
    execSync(`node ${build} --check`, { cwd: '/opt/qq-bridge', stdio: 'pipe' });
    results.push(...checkPresetDrift({ ok: true }));
  }
} catch (e) {
  results.push(...checkPresetDrift({ ok: false, message: e?.message ?? e }));
}

const { errors, warnings, ok } = summarize(results);
if (JSON_OUT) {
  console.log(JSON.stringify({ ok, errors, warnings }, null, 2));
} else {
  console.log(`dsh-doctor：${errors.length} 错误 / ${warnings.length} 警告`);
  for (const r of [...errors, ...warnings]) console.log(`  [${r.level}] ${r.code}: ${r.msg}${r.detail ? ` (${r.detail})` : ''}`);
  if (ok) console.log('  ✓ 全部检查通过');
}
process.exit(errors.length ? 2 : warnings.length ? 1 : 0);


