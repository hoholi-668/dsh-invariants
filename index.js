// dsh-doctor — DSH host 插件：启动时 + 定时做只读体检，发现问题只告警，不修改任何文件。
// 配置（cordis.patch.yml 里可覆盖）：
//   intervalMin: 10       检查间隔（分钟），0=只跑一次
//   window: 1048576       模型窗口（用于算压缩阈值）
//   fixedOverhead: 50000  固定开销估算（tools+persona+memory）
//   service: ''           systemd 服务名（可选，检查 MemoryMax）
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import {
  checkCompaction, checkDanglingRefs, checkSessionSizes,
  checkMemoryCap, checkPresetDrift, checkUncoveredSessions, summarize, DEFAULTS,
} from './lib/checks.js';

const log = (ctx, level, msg) => {
  const line = `[dsh-doctor] ${msg}`;
  try { ctx?.logger?.[level]?.(line); } catch { /* ignore */ }
  // 同时写 stdout：DSH 的 logger 可能落到文件而不是 journal，排障时 journal 里也要能看到
  console.log(line);
};

function runChecks(config = {}) {
  const HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const SESSIONS_DIR = path.join(HOME, 'sessions');
  const window = Number(config.window) || DEFAULTS.window;
  const fixedOverhead = Number(config.fixedOverhead) || DEFAULTS.fixedOverhead;
  const readJson = (p, fb = null) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fb; } };

  const mappingsPath = config.sessionsJson || '/opt/qq-bridge/state/sessions.json';
  const mappings = readJson(mappingsPath, {})?.sessions ?? {};
  const cr = readJson(path.join(HOME, 'storages', 'compact-ratio.json'), { ratios: {}, retains: {} });
  const ws = readJson(path.join(HOME, 'storages', 'workspace.json'), null);
  const bridgeCfg = readJson('/opt/qq-bridge/config.json', null);
  const maxMb = Number(bridgeCfg?.socialV2?.sessionRotate?.maxMb) || 0;

  const sessionExists = (sid) => {
    if (!fs.existsSync(SESSIONS_DIR)) return true;
    return fs.readdirSync(SESSIONS_DIR, { withFileTypes: true })
      .some((d) => d.isDirectory() && fs.existsSync(path.join(SESSIONS_DIR, d.name, sid)));
  };
  const sizeMbOf = (sid) => {
    if (!fs.existsSync(SESSIONS_DIR)) return NaN;
    for (const d of fs.readdirSync(SESSIONS_DIR, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const f = path.join(SESSIONS_DIR, d.name, sid, 'session.v4.jsonl.zstd');
      if (fs.existsSync(f)) return fs.statSync(f).size / 1048576;
    }
    return NaN;
  };


  const collectSessions = () => {
    if (!fs.existsSync(SESSIONS_DIR)) return [];
    const out = [];
    for (const d of fs.readdirSync(SESSIONS_DIR, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const wsDir = path.join(SESSIONS_DIR, d.name);
      for (const s of fs.readdirSync(wsDir, { withFileTypes: true })) {
        if (!s.isDirectory()) continue;
        const f2 = path.join(wsDir, s.name, 'session.v4.jsonl.zstd');
        if (!fs.existsSync(f2)) continue;
        out.push({ id: s.name, sizeMb: fs.statSync(f2).size / 1048576 });
      }
    }
    return out;
  };
  const results = [
    ...checkCompaction({ mappings, ratios: cr.ratios, retains: cr.retains }, { window, fixedOverhead }),
    ...checkDanglingRefs({ workspaces: ws?.tables?.workspaces, sessionExists }),
    ...checkSessionSizes({ mappings, sizeMbOf, maxMb }),
    ...checkUncoveredSessions({ sessions: collectSessions(), ratios: cr.ratios, archived: ws?.global?.archivedSessionIds }),
  ];

  if (config.service) {
    try {
      const memMax = execSync(`systemctl show -p MemoryMax --value ${config.service}`, { encoding: 'utf8' }).trim();
      const env = execSync(`systemctl show -p Environment --value ${config.service}`, { encoding: 'utf8' }).trim();
      const heapMb = Number(/max-old-space-size=(\d+)/.exec(env)?.[1] ?? 0);
      const memoryMaxMb = memMax === 'infinity' ? 0 : Number(memMax) / 1048576;
      results.push(...checkMemoryCap({ memoryMaxMb, heapMb }));
    } catch { /* ignore */ }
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

  return summarize(results);
}

export const name = 'dsh-doctor';

export function apply(ctx, config = {}) {
  let timer;
  const tick = () => {
    try {
      const { ok, errors, warnings } = runChecks(config);
      if (ok) log(ctx, 'info', '体检通过');
      else {
        log(ctx, errors.length ? 'warn' : 'info', `体检：${errors.length} 错误 / ${warnings.length} 警告`);
        for (const r of [...errors, ...warnings]) log(ctx, r.level === 'error' ? 'warn' : 'info', `${r.code}: ${r.msg}${r.detail ? ` (${r.detail})` : ''}`);
      }
    } catch (e) {
      log(ctx, 'warn', `体检异常：${e?.message ?? e}`);
    }
  };
  ctx?.on?.('ready', tick);
  tick();
  const min = Number(config.intervalMin);
  const intervalMin = Number.isFinite(min) ? min : 10;
  if (intervalMin > 0) {
    timer = setInterval(tick, intervalMin * 60000);
    timer.unref?.();
  }
  return () => { if (timer) clearInterval(timer); };
}



