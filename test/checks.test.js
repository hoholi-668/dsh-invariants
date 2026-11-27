import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkCompaction, checkDanglingRefs, checkSessionSizes,
  checkMemoryCap, checkPresetDrift, checkUncoveredSessions, summarize,
} from '../lib/checks.js';

const mappings = { 'group:1': 'session-a', 'private:2': 'session-b' };

test('比例缺失 → error', () => {
  const r = checkCompaction({ mappings, ratios: { 'session-a': 0.1 }, retains: {} }, { window: 100000, fixedOverhead: 1000 });
  assert.equal(r.length, 1);
  assert.equal(r[0].code, 'MISSING_RATIO');
  assert.equal(r[0].level, 'error');
});

test('retain ≥ 阈值 → error', () => {
  const r = checkCompaction(
    { mappings: { g: 's1' }, ratios: { s1: 0.05 }, retains: { s1: 9000 } },
    { window: 100000, fixedOverhead: 1000 },
  );
  assert.equal(r[0].code, 'RETAIN_GE_THRESHOLD');
});

test('retain 超阈值 30% → warn', () => {
  const r = checkCompaction(
    { mappings: { g: 's1' }, ratios: { s1: 0.5 }, retains: { s1: 20000 } },
    { window: 100000, fixedOverhead: 1000 },
  );
  assert.equal(r[0].code, 'RETAIN_TOO_HIGH');
});

test('阈值低于固定开销 → warn（每轮压缩风险）', () => {
  const r = checkCompaction(
    { mappings: { g: 's1' }, ratios: { s1: 0.05 }, retains: { s1: 1000 } },
    { window: 1000000, fixedOverhead: 80000 },
  );
  assert.equal(r[0].code, 'THRESHOLD_BELOW_FIXED');
});

test('悬空会话引用 → error', () => {
  const r = checkDanglingRefs({
    workspaces: { w1: { title: 'QQ', sessionIds: ['exists', 'missing'] } },
    sessionExists: (sid) => sid === 'exists',
  });
  assert.equal(r.length, 1);
  assert.equal(r[0].code, 'DANGLING_SESSION_REF');
});

test('会话接近轮换阈值 → warn', () => {
  const r = checkSessionSizes(
    { mappings: { g: 's1' }, sizeMbOf: () => 46, maxMb: 50 },
  );
  assert.equal(r[0].code, 'SESSION_NEAR_ROTATE');
});

test('MemoryMax 对堆太紧 → warn', () => {
  const r = checkMemoryCap({ memoryMaxMb: 2000, heapMb: 1536 });
  assert.equal(r[0].code, 'MEMORY_CAP_TOO_TIGHT');
});

test('MemoryMax 足够 → 无告警', () => {
  assert.equal(checkMemoryCap({ memoryMaxMb: 3200, heapMb: 1536 }).length, 0);
});

test('preset 漂移', () => {
  assert.equal(checkPresetDrift({ ok: true }).length, 0);
  assert.equal(checkPresetDrift({ ok: false, message: 'diff' })[0].code, 'PRESET_DRIFT');
});

test('summarize 汇总', () => {
  const s = summarize([{ level: 'error' }, { level: 'warn' }, { level: 'warn' }]);
  assert.equal(s.errors.length, 1);
  assert.equal(s.warnings.length, 2);
  assert.equal(s.ok, false);
});

test('有体积但缺比例的会话 → warn', () => {
  const r = checkUncoveredSessions({
    sessions: [{ id: 'big', sizeMb: 5.2 }, { id: 'small', sizeMb: 0.1 }, { id: 'covered', sizeMb: 3 }, { id: 'archived-one', sizeMb: 30 }],
    ratios: { covered: 0.15 },
    archived: ['archived-one'],
  });
  assert.equal(r.length, 1);
  assert.equal(r[0].code, 'UNCOVERED_SESSION');
  assert.match(r[0].detail, /big/);
});

