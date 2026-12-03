# Spec: 冷启动首屏加速（Windows 首次打开 7~8 秒）

- 日期：2026-12-04 / 状态：done

## 1. 背景与目标
Windows 上**首次点开面板要转圈 7~8 秒**。根因是首屏串行等待两件事：
① `aggregate` 的扫描预算 `scanBudgetMs = 8000`（冷进程无缓存，扫满才返回）；
② `officialForSummary` 的官方取数最长等 `OFFICIAL_FETCH_TIMEOUT_MS = 25000`。
**目标**：冷启动首屏 ≤ 1.5s 出第一版数据（本地聚合），官方数据与剩余历史通过客户端既有重试补齐。

## 2. 非目标
- 不改 UI 结构；不引入常驻进程；不做并行 IO 重构（后续可做）

## 3. 验收标准
| # | 场景 | 期望 |
|---|---|---|
| AC1 | 冷启动首次 `/summary` | 扫描预算用 `firstPaintBudgetMs`（默认 1200ms），不是 8000ms |
| AC2 | 冷启动等官方数据 | 最多等 `firstOfficialWaitMs`（默认 2000ms）；超时返回 `reason:'loading'`，**不写缓存**，inflight 继续 |
| AC3 | 首屏可诊断 | payload 带 `timings { cold, budgetMs, scanMs, officialMs }` |
| AC4 | 失败不再粘 5 分钟 | 官方取数失败后 15s 即可重试（成功仍缓存 5 分钟） |
| AC5 | 不回归 | `npm test` 全绿（9 项） |

## 4. 数据口径
不变。首屏拿到的是"部分扫描"数据，`partialScan=true`，客户端已有 40×1.5s 重试补齐逻辑。

## 5. 技术要点与风险
- `mergeBucket` 是纯加法（顺序无关），为将来并行读文件留好前提。
- 风险：首屏数据可能少于最终值 → 已在 UI 标注"正在补扫历史"。
- 回滚：逻辑集中在 `summary()` 与 `officialForSummary()`，revert 即可。

## 6. 任务
- [x] T1 DEFAULTS/Schema 增加 `firstPaintBudgetMs`、`firstOfficialWaitMs`
- [x] T2 `summary()` 冷启动用首屏预算 + `timings`
- [x] T3 `officialForSummary({ waitMs })` 支持短等待 + 失败 15s 重试
- [x] T4 全套自检

## 7. 验证记录
- 本机（macOS）冷启动：`timings` 通过 smoke-host 断言存在；真实 Windows 端由用户复测。
- 自检：9/9（见提交记录）。
