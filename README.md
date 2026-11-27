# dsh-invariants

[![npm](https://img.shields.io/npm/v/dsh-invariants.svg)](https://www.npmjs.com/package/dsh-invariants)
[![license](https://img.shields.io/badge/license-MIT-263146?style=flat-square)](./LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D20-4b6fff?style=flat-square)](https://nodejs.org)
[![dsh](https://img.shields.io/badge/dsh-0.2.x-8a2be2?style=flat-square)](https://github.com/deepseek-ai)

**Read-only deployment doctor for DeepSeek Harness.** It checks the invariants that
break long-running DSH setups — and only warns, never edits your files.

**English** · [中文文档](#中文文档)

> Long-running DSH deployments drift. A session gets rotated and its per-session
> compaction override is left behind; `retainTokens` ends up above the threshold;
> a workspace points at a session directory that no longer exists. None of these
> show up until the context window explodes or the service starts crash-looping.

## What it checks

| Check | Code | Level | Why it matters |
|---|---|---|---|
| Missing compaction ratio for a mapped session | `MISSING_RATIO` | error | After a session rotation/recreate, DSH falls back to a high default ratio and every turn gets 3× more expensive |
| `retainTokens ≥ threshold` | `RETAIN_GE_THRESHOLD` | error | DSH rejects the override and silently falls back to defaults |
| `retainTokens > 30% of threshold` | `RETAIN_TOO_HIGH` | warn | Leaves no room for new turns between compactions |
| Threshold below fixed overhead | `THRESHOLD_BELOW_FIXED` | warn | Compaction fires every turn (thrash) — cost goes up, replies get slower |
| Session file near rotation limit | `SESSION_NEAR_ROTATE` | warn | Rotation can happen mid-conversation |
| Session with size but no compaction ratio | `UNCOVERED_SESSION` | warn | Internal/background sessions silently use the high default ratio |
| Workspace references a missing session dir | `DANGLING_SESSION_REF` | error | DSH reports a corrupt session log and `sessionController` may fail to start |
| `MemoryMax` too tight for the V8 heap | `MEMORY_CAP_TOO_TIGHT` | warn | Node aborts with `JavaScript heap out of memory` in a restart loop |
| Preset source ≠ generated patch | `PRESET_DRIFT` | warn | You edited the generated file instead of the source |

## Install

```bash
# as a plugin in your DSH profile
dsh plugin --profile <name> add dsh-invariants

# or just run the CLI (no install needed for a one-off check)
npx dsh-doctor --home ~/.dsh --sessions-json /path/to/state/sessions.json
```

## CLI

```bash
dsh-doctor \
  --home ~/.dsh \
  --sessions-json /opt/qq-bridge/state/sessions.json \
  --window 1048576 \
  --fixed-overhead 50000 \
  --service dsh-web
```

| Flag | Default | Meaning |
|---|---|---|
| `--home` | `$DSH_HOME` or `~/.dsh` | DSH home |
| `--sessions-json` | — | optional `sessions.json` (`{"sessions":{chatId:sessionId}}`) |
| `--window` | `1048576` | model context window, used to compute thresholds |
| `--fixed-overhead` | `50000` | estimated tokens always present (tools + persona + memory) |
| `--service` | — | systemd service to inspect for `MemoryMax` |
| `--json` | off | machine-readable output |

Exit codes: `0` all green, `1` warnings only, `2` at least one error.

## Plugin config

```yaml
# cordis.patch.yml
- insert:
    - id: dsh-doctor
      name: 'dsh-doctor'
      config:
        intervalMin: 10      # 0 = run once at startup
        window: 1048576
        fixedOverhead: 50000
        service: dsh-web     # optional
        sessionsJson: /opt/qq-bridge/state/sessions.json  # optional
```

The plugin runs at startup and then every `intervalMin` minutes. It only writes logs.

## What it does NOT do

- It never edits config, never deletes sessions, never restarts services.
- It cannot fix business-specific invariants (e.g. "rotation must inherit compaction ratio") — that belongs in your own code/tests.
- It does not check plugin install health (use `dsh-plugin-health`) or context composition (use `dsh-context`).

## Compatibility

- DSH `>= 0.2.1-rc.3 < 0.3.0`
- Node `>= 20`
- Linux (systemd checks are optional; the rest is portable)

## License

MIT © 2026 HOHOLI

---

## 中文文档

**DSH 只读部署体检插件。** 只检查、只告警，绝不修改你的文件。

### 解决什么问题

长期运行的 DSH 部署会「漂移」，而且这些问题平时完全不报错：

| 问题 | 现象 | 后果 |
|---|---|---|
| 换会话后压缩比例丢失 | 新会话没有 `compact-ratio` 条目 | 每轮上下文涨到默认阈值（约 300k），token ×3 |
| `retainTokens ≥ threshold` | DSH 拒绝覆盖配置 | 静默回退默认值，又变贵 |
| 阈值低于固定开销 | 工具/人格/记忆本身就有 5~8 万 tokens | 每轮都压缩，空转、变慢、反而更贵 |
| 会话文件接近轮换阈值 | 30MB 上限快到了 | 聊天中途被轮换 |
| workspace 引用已删除的会话 | `corrupt session log` | `sessionController` 起不来，服务不可用 |
| `MemoryMax` 压得太低 | Node 堆上限被压到 ~900MB | 崩溃循环（`heap out of memory`） |
| preset 源文件与生成物不一致 | 改了生成物、没改源 | 下次重建被覆盖 |

### 检查项

| 检查 | 代码 | 级别 |
|---|---|---|
| 会话缺压缩比例 | `MISSING_RATIO` | 错误 |
| retain ≥ 阈值 | `RETAIN_GE_THRESHOLD` | 错误 |
| retain 超过阈值 30% | `RETAIN_TOO_HIGH` | 警告 |
| 阈值低于固定开销（每轮压缩） | `THRESHOLD_BELOW_FIXED` | 警告 |
| 会话接近轮换阈值 | `SESSION_NEAR_ROTATE` | 警告 |
| workspace 悬空引用 | `DANGLING_SESSION_REF` | 错误 |
| MemoryMax 对堆太紧 | `MEMORY_CAP_TOO_TIGHT` | 警告 |
| preset 源/产物漂移 | `PRESET_DRIFT` | 警告 |

### 安装

```bash
dsh plugin --profile <name> add dsh-invariants
# 或临时跑一次
npx dsh-doctor --home ~/.dsh
```

### CLI

```bash
dsh-doctor --home ~/.dsh \
  --sessions-json /opt/qq-bridge/state/sessions.json \
  --window 1048576 --fixed-overhead 50000 --service dsh-web
```

退出码：`0` 全绿 / `1` 有警告 / `2` 有错误。

### 插件配置

```yaml
- insert:
    - id: dsh-doctor
      name: 'dsh-doctor'
      config:
        intervalMin: 10
        window: 1048576
        fixedOverhead: 50000
        service: dsh-web
```

### 边界

- **只读**：不改配置、不删会话、不重启服务
- 不检查插件安装健康（用 `dsh-plugin-health`）
- 不分析上下文构成（用 `dsh-context`）
- 不覆盖业务专属不变量（例如「轮换必须继承比例」要写进你自己的测试）

### 兼容

- DSH `>= 0.2.1-rc.3 < 0.3.0`
- Node `>= 20`
- Linux（systemd 检查项可选，其余跨平台）

### 许可

MIT © 2026 HOHOLI


