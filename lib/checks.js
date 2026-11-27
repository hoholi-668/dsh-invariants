// 纯函数检查层：不碰 IO，方便单测；CLI 与 DSH 插件共用。
// 每条结果：{ level: 'error'|'warn', code, msg, detail }

export const DEFAULTS = {
  window: 1048576,
  fixedOverhead: 50000,
  retainCapRatio: 0.3,
  rotateWarnRatio: 0.8,
  memoryHeadroomMb: 800,
};

/** 会话是否缺失压缩比例 / retain 是否非法 / 阈值是否低于固定开销 */
export function checkCompaction({ mappings, ratios, retains }, opts = {}) {
  const { window, fixedOverhead, retainCapRatio } = { ...DEFAULTS, ...opts };
  const out = [];
  for (const [chat, sid] of Object.entries(mappings || {})) {
    if (typeof sid !== 'string' || !sid) continue;
    const ratio = Number(ratios?.[sid]);
    if (!Number.isFinite(ratio) || ratio <= 0) {
      out.push({ level: 'error', code: 'MISSING_RATIO', msg: `${chat} 的会话没有压缩比例`, detail: `session=${sid}` });
      continue;
    }
    const threshold = Math.min(ratio * window, window - 8192);
    const retain = Number(retains?.[sid] ?? 0);
    if (retain >= threshold) {
      out.push({ level: 'error', code: 'RETAIN_GE_THRESHOLD', msg: `${chat} 的 retain(${retain}) ≥ 阈值(${Math.round(threshold)})`, detail: `session=${sid}` });
    } else if (retain > threshold * retainCapRatio) {
      out.push({ level: 'warn', code: 'RETAIN_TOO_HIGH', msg: `${chat} 的 retain(${retain}) 超过阈值 ${Math.round(retainCapRatio * 100)}%`, detail: `session=${sid}` });
    }
    if (threshold < fixedOverhead) {
      out.push({ level: 'warn', code: 'THRESHOLD_BELOW_FIXED', msg: `${chat} 的阈值(${Math.round(threshold)}) 低于固定开销估算(${fixedOverhead})，可能每轮压缩`, detail: `session=${sid}` });
    }
  }
  return out;
}

/** workspace 引用了不存在的会话目录 */
export function checkDanglingRefs({ workspaces, sessionExists }) {
  const out = [];
  for (const [wid, w] of Object.entries(workspaces || {})) {
    for (const sid of w?.sessionIds ?? []) {
      if (!sessionExists(sid)) {
        out.push({ level: 'error', code: 'DANGLING_SESSION_REF', msg: `workspace ${w.title ?? wid} 引用了不存在的会话`, detail: `session=${sid}` });
      }
    }
  }
  return out;
}

/** 会话文件接近轮换阈值 */
export function checkSessionSizes({ mappings, sizeMbOf, maxMb }, opts = {}) {
  const { rotateWarnRatio } = { ...DEFAULTS, ...opts };
  if (!(maxMb > 0)) return [];
  const out = [];
  for (const [chat, sid] of Object.entries(mappings || {})) {
    if (typeof sid !== 'string' || !sid) continue;
    const mb = Number(sizeMbOf(sid));
    if (!Number.isFinite(mb)) continue;
    if (mb > maxMb * rotateWarnRatio) {
      out.push({ level: 'warn', code: 'SESSION_NEAR_ROTATE', msg: `${chat} 会话 ${mb.toFixed(1)}MB，接近轮换阈值 ${maxMb}MB`, detail: `session=${sid}` });
    }
  }
  return out;
}

/** systemd MemoryMax 对 V8 堆太紧 */
export function checkMemoryCap({ memoryMaxMb, heapMb }, opts = {}) {
  const { memoryHeadroomMb } = { ...DEFAULTS, ...opts };
  if (!(heapMb > 0) || !(memoryMaxMb > 0)) return [];
  if (memoryMaxMb < heapMb + memoryHeadroomMb) {
    return [{ level: 'warn', code: 'MEMORY_CAP_TOO_TIGHT', msg: `MemoryMax(${Math.round(memoryMaxMb)}MB) 对 V8 堆(${heapMb}MB)太紧` }];
  }
  return [];
}

/** 源文件与生成物漂移（由调用方传入是否通过） */
export function checkPresetDrift({ ok, message }) {
  if (ok) return [];
  return [{ level: 'warn', code: 'PRESET_DRIFT', msg: 'preset 源文件与生成物不一致', detail: String(message ?? '').slice(0, 120) }];
}

/** 汇总 */
export function summarize(results) {
  const errors = results.filter((r) => r.level === 'error');
  const warnings = results.filter((r) => r.level === 'warn');
  return { errors, warnings, ok: errors.length === 0 && warnings.length === 0 };
}

/** 有体积但缺压缩比例的会话（内部/后台会话常见） */
export function checkUncoveredSessions({ sessions, ratios, archived }, opts = {}) {
  const minMb = Number.isFinite(Number(opts.minMb)) ? Number(opts.minMb) : 0.5;
  const out = [];
  const archivedSet = new Set(archived || []);
  for (const s of sessions || []) {
    if (archivedSet.has(s?.id)) continue;
    const sizeMb = Number(s?.sizeMb);
    if (!Number.isFinite(sizeMb) || sizeMb < minMb) continue;
    if (!Number.isFinite(Number(ratios?.[s.id]))) {
      out.push({ level: 'warn', code: 'UNCOVERED_SESSION', msg: `会话 ${sizeMb.toFixed(1)}MB 但没有压缩比例`, detail: `session=${s.id}` });
    }
  }
  return out;
}

