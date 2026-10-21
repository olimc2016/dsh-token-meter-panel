# 仓库 annex — dsh-token-meter-panel

> 对应共享正文：`docs/process/development-standard.md`（v1.3，与 `dsh-worktodo` 逐字节一致，由文档门禁跨仓校验）。
> 本文件只放**本仓特有的事实**：目录、套件、命令、CI 现状、领域规则、已知缺口、事故索引。与正文冲突时以正文规则为准；本文件描述现状与差异，**不把缺口写成已符合**。
> 维护：目录 / 套件 / 命令 / CI / 领域规则变化时同步改这里。文档门禁 = `tools/verify-docs.mjs`（**已落地**，并入 `npm test`；含引用存在性 + 跨仓共享段逐字节校验）。
> 写域提醒：改共享正文必须两仓同改；仓库特有内容只进本文件，不要往共享段里塞。

## 1. 这个仓库是什么

DSH（DeepSeek Harness）的 **Token 用量 / 花费 / 余额面板**插件：官方用量与余额、峰谷分档计价、成本构成、按会话明细、预算告警。

- 同一份源码发布**两个包名**：
  - 主力包名 `dsh-token-meter-panel`：npm 上**冻结在 0.6.4**（包名所属账号不可访问；发布 CI 里是 `continue-on-error` 的 best-effort 步骤）。
  - 发行名 `dsh-token-mb`：`npm run twin` 从主包生成；npm 上最新记录见 `docs/releasing-0.6.7.md`（该文记录仍是 0.6.6；0.6.7 是否已发出以 registry 实查为准）。
- 仓库：GitHub `olimc2016/dsh-token-meter-panel`（remote `origin`）；另有 remote `new` = `olimc2016/dsh-token-mb`，`package.json.repository` 已指向后者 —— **实际用哪个仓库发版 / Trusted Publisher 绑在哪个仓库，需人工确认**。
- 多包名仓库 → 正文 §2.2 适用；双包名守护 = `tools/verify-twin.mjs`。
- 版本与记录：`CHANGELOG.md`、`docs/releasing-*.md`、`docs/runbook-release.md`。

## 2. 目录与文件地图

| 文件 | 职责 |
|---|---|
| `lib/index.js` | 宿主半侧：settings schema、webServer 路由（summary / balance / health / settings）、官方用量与余额取数、更新检查与后台静默更新 |
| `lib/client.js` / `lib/client.js.map` | **构建产物，必须入库**；改 `src/client/**` 必须重新构建 |
| `src/client/index.js` | 浏览器半侧源码（`React.createElement`，无 JSX）；面板 UI 全在这里 |
| `src/core.mjs` | 共享纯逻辑：会话日志聚合、计价、日期键 |
| `src/zstd.mjs` | zstd 解压（零外部依赖，不依赖 zstdcat / Homebrew） |
| `src/chrome-storage.mjs` | 从浏览器 / DSH 内嵌存储读 platform 登录态 |
| `cordis.patch.yml` | 插槽行 id：`token-meter-panel`（孪生包生成时改为 `token-meter-mb`） |
| `tools/build-client.mjs` | esbuild 打包 `lib/client.js`（构建期注入包名 → 派生 slot id / 路由前缀） |
| `tools/setup-modules.mjs` | 链接 `@deepseek-ai/*`（来自 DSH 本体）+ esbuild |
| `tools/make-twin.mjs` | 生成孪生包 `dist/dsh-token-mb/` |
| `tools/verify-*.mjs` | 纯逻辑回归 / 孪生包守护（清单见 §3） |
| `tools/verify-docs.mjs` | 文档门禁：文档引用存在性 + 两仓共享段逐字节比对（跨仓；单仓时跳过） |
| `tools/smoke-*.mjs` | 宿主 / 客户端 / 渲染烟测 |
| `tools/preview.mjs` | 真数据 + 真 bundle 的页面预览（`--open` / `--out` / `--width`） |
| `tools/diag-*.mjs`、`tools/official-usage.mjs`、`tools/recount-today.mjs`、`tools/save-platform-token.mjs` | 一次性诊断 / 取数辅助脚本（不进发布包） |
| `docs/process/development-standard.md` | 共享正文（与 `dsh-worktodo` 逐字节一致） |
| `docs/process/repo-annex.md` | 本文件 |
| `docs/runbook-release.md` | 发版手册（与 `.github/workflows/publish.yml` 对齐） |
| `docs/releasing-0.6.7.md` | 0.6.7 发版记录（发布物隐私面、平台包修复、CI 失败与剩余动作） |
| `docs/specs/_template.md`、`docs/specs/001-render-gate.md` | 需求规格模板 / 白屏闸门 spec（done） |
| `docs/reviews/duplicate-platform-packages-fix.md` | 平台包事故评审记录 |
| `docs/marketplace-research.md` | 已脱敏的市场 / 收录调研（可公开） |
| `docs/*.png` | README 截图（9 张，**唯一进 npm 包的 docs 内容**） |

定位技巧：`grep -n "<关键字>" <文件>`，只读 ±20 行；不要整读 `lib/index.js`、`src/client/index.js`、`tools/smoke-*.mjs`。

## 3. 命令表

`node` / `npm` 不在 PATH 时（DSH 桌面端常态）：

```bash
NODE=~/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node
```

本机 Node 运行时**不带 npm**（`dependencies/node/bin/` 只有 `node`），`npm test` 不可用时按 `package.json` 的 `scripts.test` 顺序串跑 10 个脚本。

| 目的 | 命令 |
|---|---|
| 全量自检（**10 项**，不含构建） | `npm test; echo "exit=$?"`，或按 `scripts.test` 顺序串跑 10 个脚本 |
| 只构建客户端 bundle | `npm run build; echo "exit=$?"` |
| 链接 DSH 本体依赖 + esbuild（`pnpm add` 之后必须重跑） | `npm run setup` |
| 生成孪生包 | `npm run twin` |
| 真数据页面预览 | `node tools/preview.mjs --open`（`--out <html>` / `--width <px>`） |
| 打包白名单 | `npm pack --dry-run`（逐条看清单，不要接 `tail` 管道） |
| 文档门禁（改文档 / 共享正文后必跑） | `"$NODE" tools/verify-docs.mjs; echo "exit=$?"`，或 `npm run verify:docs` |
| 打真实 tarball（§4.1 用） | `"$NODE" ~/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/pnpm/bin/pnpm.cjs pack --pack-destination /tmp/pack-final`（本机 npm 不可用时的替代） |

suite 顺序（`package.json` 的 `scripts.test`）：

`verify-generations` → `verify-core` → `verify-zstd` → `verify-rates` → `verify-storage` → `smoke-host` → `smoke-client` → `smoke-render` → `verify-twin` → `verify-docs`。

干净环境复跑（10 项逐个看退出码）：

```bash
env -i HOME=/tmp/cihome PATH="$(dirname "$NODE"):/usr/bin:/bin:/usr/sbin:/sbin" CI=true \
  "$NODE" tools/verify-generations.mjs; echo "exit=$?"
# 其余 9 个同理：verify-core / verify-zstd / verify-rates / verify-storage / smoke-host /
# smoke-client / smoke-render / verify-twin / verify-docs（跨仓兄弟仓不在时跳过）
```

> 本仓**没有**全量入口、发布面独立脚本、版本元测试、发版 preflight（verify-all / verify-submission / verify-meta / preflight 均不存在）。正文提到「全量自检 / 发布面断言脚本」时，本仓对应物是 `npm test`（10 项）与 `tools/verify-twin.mjs`（含发布面检查）；正文 §5.3 示例里的发布面断言命令在本仓不存在，按本表 10 项 + `tools/verify-twin.mjs` 执行。

## 4. 领域规则（正文 §2.3 / §2.5 的本仓落地）

### 4.1 数据源与口径

- 优先级：**官方账号会话 → 官方网页登录态 → 本地会话日志兜底**；降级必须能回答「为什么降级、少了什么、怎么恢复」。
- 官方用量走 `platform.deepseek.com/api/v0/usage/by_api_key`（按天）；余额 / 累计消费走 `/api/v0/users/*`。
- 时间窗口按**北京零点**对齐；窗口跨度决定桶粒度（长窗口按天、当天按小时）。
- 同一张表只放同一口径的数字；估算值标注「估算 / 允许几分差异」；金额用十进制字符串相加，小额至少 4 位小数。
- 四个窗口（今日 / 7 天 / 30 天 / 本月）必须互相自洽；分档合计 = 明细行相加。

### 4.2 鉴权矩阵（不可混用，实测）

| 接口族 | 账号会话 token | 网页 userToken |
|---|---|---|
| `/api/v0/users/*`（余额、累计消费） | ✅ `x-dsh-auth-token` | ✅ `Authorization: Bearer` |
| `/api/v0/usage/by_api_key/*`（按天用量） | ✅ `x-dsh-auth-token` | ✅ `Authorization: Bearer` |
| 同一接口换另一种头 | ❌ `Authorization Failed` / `INVALID_PARAM` | ❌ |

账号会话路径还要带官方 5 个客户端头：`x-client-bundle-id`（故意为空）、`x-client-platform`、`x-client-version`、`x-client-locale`、`x-client-timezone-offset`。

### 4.3 多包名 / 孪生包

所有会撞车的标识由包名派生：

| 标识 | 主力包 | 孪生包 | 派生方式 |
|---|---|---|---|
| 插件 `name` | `token-meter-panel` | `token-mb` | 包名去 `dsh-` 前缀（`lib/index.js`） |
| webServer 路由前缀 | `/token-meter-panel` | `/token-mb` | `/${短名}` |
| settings 命名空间 | 同源短名 | 同源短名 | 由包名派生 |
| 浏览器 slot id / locale 命名空间 | 主包值 | `token-mb` | `tools/build-client.mjs` 构建期 define 注入 |
| cordis 插槽行 id | `token-meter-panel` | `token-meter-mb` | 各自 `cordis.patch.yml` 写死 |

- `tools/verify-twin.mjs` 的断言：孪生包名 / 版本 / 依赖与主包一致；插槽行 id、宿主 id、bundle 包 id 互不相同；**发布面四条**（`dependencies` 无 `@deepseek-ai/*`、所有 `@deepseek-ai/*` peer 标 optional、宿主半侧顶层无静态 bare import、运行期动态 import 集合 = peer 声明）；**反向自检**（把平台包塞回 `dependencies` / 从 peer 移走必须报错）；孪生包不带 `prepublishOnly`；并在孪生包内重跑 `smoke-host` / `smoke-client` / `verify-generations`。
- 孪生包复制 `src` / `lib` / `tools` / README* / CHANGELOG / LICENSE / THIRD-PARTY-NOTICES，**不复制 `docs/`** → npm 页面 README 截图缺图是已知遗留。

### 4.4 UI / 配置 / 凭据

- 同一排卡片同一 surface（圆角 / 阴影 / 底色一致）；窄栏用 `flex-wrap` + `minmax(180px, 1fr)`。
- 数字用 `tabular-nums` + `nowrap`；`colSpan` 表格不要 `tableLayout: fixed`；x 轴标签过密要抽稀。
- 设置走 schemastery schema，默认值单点定义在 `DEFAULTS`；凭据只存引用（`role('credential-ref')`），不写日志、不回显。
- webServer 路由写在数组里：每项结尾是 `}),` 不是 `});`。
- 文案中英双语（`README.md` / `README.en.md` 同步）。

## 5. CI 现状

- `.github/workflows/test.yml`：push（任意分支）+ PR + 手动；matrix **ubuntu-latest + windows-latest**、Node 22。
  步骤 = `npm install --ignore-scripts` → `npm test`（10 项，含 `verify-docs`）→ **从源码重建 bundle 并只跑 `smoke-client`**。
  注意：`npm test` **不构建**（测试直接加载入库的 `lib/client.js`）；CI 的「重建 + smoke-client」只覆盖客户端烟测，不等于全套跑新产物。发版前必须本地 `npm run build` 后确认 `git status`。
- `.github/workflows/publish.yml`：push tag `v*` + `workflow_dispatch`；`permissions: contents: read` + `id-token: write`。
  步骤 = `npm install -g npm@latest`（必须在 `setup-node` 之后）→ `npm test` → `node tools/make-twin.mjs` → `cd dist/dsh-token-mb` → `npm stage publish --provenance --access public`；主力包 `dsh-token-meter-panel` 为 `continue-on-error: true` 的 best-effort。
  **暂存发布需在 npm 网页 Approve（2FA）才上线**；详见 `docs/runbook-release.md`。
- 本仓**没有** workflow 契约测试（无 `verify-workflows`）：上面这些顺序 / 参数靠人核对。
- **发布包文件数**：主包 0.6.7 实测 23 个条目（见 `docs/releasing-0.6.7.md` §1.3）；孪生包不含 `docs/`，条目数**需人工核对**后再登记区间（正文 §5.8 要求「本仓区间见 annex」）。
- **没有运行时安装器**：`tools/` 全部不进发布包（`files` 白名单不含 `tools`）；正文 §5.8 的「运行时安装器唯一例外」在本仓**不适用**。

## 6. 本仓已知缺口（补充正文 §3.3；不许写成「已拦住」）

1. **更新机制 ≠ 正文 §2.12–§2.14（最高优先级缺口）**：`lib/index.js` 的 `DEFAULTS.autoUpdate = true`；发现新版本后（`fetchLatestRelease`，6 小时 TTL）在插件运行满 60 秒后**后台 spawn** `dsh plugin --profile <profile> add <spec>`（桌面端 CLI 或 PATH 上的 `dsh`），成功只提示重启。即：**仍在运行态里跑会写 profile 的 CLI**；没有 `off` / `manual` / `auto` 三档（只有 boolean），没有 detached 安装器 / 逐字节快照回滚 / 跨进程锁。
   - 改造验收（缺一不算完成）：`autoUpdate` 默认 `manual`（只提示）；安装路径零包管理器、detached、只原子替换本插件目录、失败逐字节回滚（正文 §4.4 五项）。
   - **改造前不发布带自动安装的版本 —— 需人工确认**（本仓没有自动闸门拦这条）。
2. **没有全量入口 / 发布面独立脚本 / preflight**（verify-all、verify-submission、preflight 均不存在）：全量自检 = `npm test` 的 10 个脚本；发布面断言散落在 `tools/verify-twin.mjs`。
3. **没有版本字面量元测试（verify-meta）**：正文 §3.2.7 / §3.2.12 要求的「版本字面量扫描 + 边界自测 + 反向自测」本仓未落地；文档门禁已由 `tools/verify-docs.mjs` 覆盖（并入 `npm test`）。
4. **`npm test` 不构建**：正文 §3.2.1 要求测试跑「刚构建的产物」，本仓靠发版手册里的 `npm run build` + `git status` 人工保证。
5. **profile 模拟 / 宿主升级模拟仍是手工**（正文 §4.1 / §4.2）：本仓没有对应脚本，按共享正文 checklist 做。
6. **无真 React + DOM**：`smoke-render` 是「不落 DOM」的迷你渲染器（bundle 求值前注入 ready `useState`、遍历函数组件树 >200 节点），覆盖渲染期异常，但不覆盖 `setState` 重渲染；真挂载仍是缺口。**渲染闸门本身已存在，不是缺口**（spec 001 done，反向验证：去掉轴标签 `map` 的 `index` 必须非零退出）。
7. **无真机 Windows**：改名 / 权限 / 杀进程等只有模拟与 CI matrix；不能写「Windows 已验证」。
8. **历史材料旧数字**：`docs/specs/001-render-gate.md` 的 8/8 已改 9/9；其它 `docs/` 历史材料未做全仓数字排查。
9. **主包名 npm 冻结在 0.6.4**：账号不可访问，属发布侧事实；用户实际安装的发行名是 `dsh-token-mb`。
10. **双 remote / Trusted Publisher 绑定目标**：`origin` 与 `new` 指向不同仓库，绑定页 Allowed actions 只能在 npm 网页核对 —— **需人工确认**。

## 7. 事故索引（本仓相关）

> 事故总账（全文：症状 / 根因 / 影响面 / 怎么发现 / 修复 / 防线 / 报告链接）在**兄弟仓** `dsh-worktodo` 的 `../dsh-worktodo/docs/postmortems/incident-ledger.md`（跨仓，不是本仓路径）。本仓自己的记录散在 `docs/releasing-0.6.7.md`、`docs/reviews/duplicate-platform-packages-fix.md`、`CHANGELOG.md`。

| # | 事故（症状） | 根因 | 本仓防线 / 现状 |
|---|---|---|---|
| 1 | 装了插件**宿主起不来**：多个插件 waiting、`1 required plugin did not activate` | `dependencies` 带出第二份平台包 → hoisted 摊平 → 旧副本抢先解析 → 兼容性闸门 disable 关键行（0.6.7 / commit `1be7965`） | `tools/verify-twin.mjs` 发布面四条 + 反向自检；profile 模拟仍是手工（§6.5） |
| 2 | 发布流水线两次失败（0.6.7 未发出） | 孪生包 `prepublishOnly` 递归自检；以及 npm 侧 Trusted Publisher 未绑定 | 已从孪生包删除 `prepublishOnly`（`make-twin` + `verify-twin` 断言）；发布改暂存 + 网页 Approve（`docs/runbook-release.md`） |
| 3 | 面板**白屏** | 趋势轴标签 `map` 未声明 `index` → 渲染期 `ReferenceError`，旧烟测只渲染加载态到不了该分支 | `tools/smoke-render.mjs`（spec 001，反向验证 AC2）；无真 React + DOM 仍缺（§6.6） |
| 4 | 自检「全绿」但改了代码没生效 | esbuild 装在 `/tmp` 被清理 → 构建静默失败 → 烟测加载旧 `lib/client.js` | 构建失败须硬失败；发版前 `npm run build` + `git status`；CI 重建 bundle 只跑 `smoke-client`（§6.4 仍缺自动新鲜度断言） |
| 5 | 表里金额「加不上」 | 官方金额与本地推算混在同一张表 | 正文 §2.3 口径纪律 + §4.1 数据对账；本仓无自动断言，靠发版前真机对账 |
| 6 | 内部审查报告被打进 npm 包 | `files` 列了整个 `docs` 目录（根 `.npmignore` 对 `files` 内目录无效） | `files` 收窄为 `docs/*.png`（0.6.7 实测，包内 23 个条目）；发版前 `npm pack --dry-run` 逐条看 |
| 7 | 本机无 npm → `npm test` 跑不起来 | DSH 捆绑 node 不带 npm | 用 `"$NODE" tools/<脚本>.mjs` 串跑 10 项（§3） |
