# 变更记录

## 0.6.8

- **修正 0.6.7 的误发**：0.6.7 的 npm 产物里 `lib/index.js` 是**旧版**（pnpm 的打包缓存导致），冷启动修复并未真正发出去。
  0.6.8 已逐字节核验（`firstPaintBudgetMs` / `timings` 均在包内），并把 0.6.7 标记弃用。
- 内容与 0.6.7 的目标一致：冷启动首屏加速（Windows 首次打开 7~8s → ~1.2s）。

## 0.6.7 — 平台包依赖修复、发布物隐私面

### 修复（重要）

- **宿主平台包不再进 `dependencies`，避免在 profile 里装出第二份 `@deepseek-ai/dsh-*`**：
  `@deepseek-ai/dsh-home-paths`、`@deepseek-ai/schemastery` 从 `dependencies` 移到
  **optional `peerDependencies`**（并留在 `devDependencies` 供本仓库自检）。
  运行时由宿主/DSH 提供，插件不再自带副本。
  此前 `pnpm` 会把 `dependencies` 真装进 profile，而 DSH 的 profile resolution 对「profile 层发出的
  bare import」优先选本层副本 —— 第二份平台包会盖住宿主那份，required 条目跟着激活失败，
  十几个等 services 的插件一起挂，**DSH 桌面版启动失败**（兼容性闸门会 disable 掉宿主自己的
  `tools` / `storage-domain` 行）。
- **`@deepseek-ai/cordis` 等 peer 一并标 optional**：非可选 peer 会被 npm / pnpm 自动装进 profile，
  同样会造出第二份。
- **源码保持函数内动态 `import()` + 降级**：宿主半侧顶层没有静态 bare import，加载期失败不会拖垮插件；
  `schemastery` / `dsh-home-paths` 只在用到时动态取，取不到就走降级路径。

### 工程（新增防线）

- [tools/verify-twin.mjs](tools/verify-twin.mjs) 增加发布清单检查，并带反向自检（改坏清单必须变红）：
  - `dependencies` 里禁止出现任何 `@deepseek-ai/*`；
  - 所有 `@deepseek-ai/*` peer 必须标 `optional`；
  - 宿主半侧（`lib/index.js` + `src/*.mjs`）顶层禁止静态 bare import，
    且运行期动态 import 的平台包集合必须与预期一致。
- [tools/make-twin.mjs](tools/make-twin.mjs) 生成孪生包时删除 `prepublishOnly`：
  `npm publish dist/dsh-token-mb` 会先跑它，在发布目录里再跑一遍全套测试，
  而 `verify-twin` 会递归生成下一层孪生包并按「主力包」身份断言失败，直接卡住发布。
  根目录发布仍保留 `prepublishOnly`，孪生包由根目录的 `npm test` 覆盖。

### 发布物

- **npm 包里不再包含内部审查报告**：`files` 从 `"docs"`（整目录）收窄为 `"docs/*.png"`，
  只发 README 需要展示的截图；`reviews/`、`process/`、`specs/` 等
  内部审查/过程材料不进包。根 `.npmignore` 对 `files` 列出的目录无效（实包验证过），
  所以改的是 `files` 本身。
- 孪生包 `dsh-token-mb` 版本随主包一致，同为 `0.6.7`。

## 0.6.7

- **冷启动首屏加速（Windows 首次打开 7~8 秒 → 约 1.2~1.5 秒）**
  - 冷启动首次扫描改用 `firstPaintBudgetMs`（默认 1200ms），先出数；剩余历史由面板既有重试自动补齐。
  - 官方用量在冷启动最多等 `firstOfficialWaitMs`（默认 2000ms），超时先返回本地数据、后台继续取，
    不再让首屏串行等满 25 秒。
  - 官方取数失败后 15 秒即可重试（原来会粘满 5 分钟）。
  - payload 新增 `timings { cold, budgetMs, scanMs, officialMs }`，便于在 Windows 上定位慢在哪一段。
- 两个新设置项：`firstPaintBudgetMs`、`firstOfficialWaitMs`（面板设置里可改）。

## 0.6.6

- 面板内直接改设置：预算与低余额提醒阈值可在面板上点击修改（写回 DSH 设置）。

## 0.6.5 — 账号余额、余额显示放大、统计口径修正

### 修复

- **账号登录的用户看不到余额**：余额原来只走 API Key（`https://api.deepseek.com/user/balance`），
  而桌面端默认是 DeepSeek 账号登录，本机压根没有 `DEEPSEEK_API_KEY`，于是永远显示「未配置凭据」。
  现在优先调用官方账号服务 `ctx.get('deepseekAccount').getBalance()`（账号 token 走 platform 的
  `/api/v0/users/get_user_summary`），把 `normal_wallets`（充值）/ `bonus_wallets`（赠送）归一成
  `balance_infos`（`total = 充值 + 赠送`，十进制字符串相加，不会出现 `13.999999999`）；
  未登录账号时才回退 API Key 路径。按官方约定通过 `x-client-*` 头上报调用方版本/语言/时区。
- **桌面端账号登录的用户面板恒为 0**：计费 provider 原来只认 `deepseek-official`（API Key 路由），
  而桌面端账号登录走的是 `deepseek-account`，本地日志里这些调用被整体过滤掉。
  现在官方计费口径是这两个路由的集合（`OFFICIAL_PROVIDERS`），本机实测立刻出数。
- **会话日志代际只特判 v3，导致升级后漏算或翻倍**：DSH 持久化会把迁移出的旧代际文件
  逐字节保留在磁盘上，运行时只用最高代际。原实现「存在 v3 就丢弃其他」会让
  `v3 + v4` 永远读过期快照（新增用量看不到），而 `v1 + v4`、裸 `session.jsonl + v4`
  又会把同一批用量算两遍（金额翻倍）。现在按 `workspace/sessionId` 只取版本号最高的那一份。
- **后台自动更新在 macOS 桌面端必然失败**：桌面端进程 PATH 只有 `/usr/bin:/bin:/usr/sbin:/sbin`，
  用户 shell 里的 `dsh` 不在其中。现在优先用桌面端自带 CLI 入口
  （`app.asar/.../dsh-desktop-host/lib/cli.js` + `ELECTRON_RUN_AS_NODE`），找不到才回退 PATH 上的 `dsh`。
- **更新提示里写死 `--profile desktop`**：改为使用当前 profile。
- `officialOnly` 与 `apiKeyEnv` 的设置说明补全（前者关掉后会计入第三方 token 但只有官方路由折算金额；
  后者只在未登录账号时使用）。

### 界面

- **余额单独成块、数字放大到 23px**（原来是 11px 小字里跟在「更新于 …」后面）：
  带边框/底色，`含赠送 ¥x` 作为次要信息，来源（账号 / API Key）用小徽标标注，
  点一下即可余额 + 用量一起重新取数；未登录/查询失败时显示明确原因而不是空白。

### 工程

- **自检脚本不再写死作者机器的个人路径**（Windows 用户目录 / 固定盘符），新增
  [tools/paths.mjs](tools/paths.mjs) 统一解析 `DSH_SESSIONS` → `DSH_HOME/sessions` → `~/.dsh/sessions`；
  没有会话日志时自动跳过而不是崩掉。
- 新增跨平台 [tools/setup-modules.mjs](tools/setup-modules.mjs)（Windows junction / POSIX 符号链接），
  `npm run setup` 不再依赖 PowerShell。
- 新增回归测试 [tools/verify-generations.mjs](tools/verify-generations.mjs)：自造多帧 zstd 会话日志，
  覆盖六个代际组合与 provider 口径（旧代码下这 9 项会失败）。
- [tools/smoke-host.mjs](tools/smoke-host.mjs) 增加余额回归：账号路径必须映射出
  `total = 充值 + 赠送`，并把 `version/locale/timezoneOffsetSeconds` 传给官方服务；
  没有账号、没有凭据时必须明确回退并给出原因。
- 新增 CI [.github/workflows/test.yml](.github/workflows/test.yml)：ubuntu + windows 各跑一遍 `npm test`。
- 去掉 `sliceDays` 里一行无用代码。

### 界面

- **修掉「消费与余额并排」引发的布局塌陷**：卡片一窄，`minmax(0, 1fr) auto` 会把「今日消费」
  压成一字一行（真机预览实测到的）。现在消费卡用 `flex-wrap`（宽了并排、窄了自动换行），
  hero 也从固定三列网格改成 flex：**消费 + 余额独占一整行真正并排**，两张副卡等分下一行
  （`grid auto-fit` 在只有两张卡时会留空槽）。
- 历史表的标题从「历史（官方查询）」改成「历史（按天）」——数据现在也可能来自本地日志。
- 新增 [tools/preview.mjs](tools/preview.mjs)：用真实日志数据 + 真实 `lib/client.js` 在浏览器里
  自渲染一页面板预览（内置极小 React 垫片），改 UI 时不必反复重启 DSH，也可用来重出市场截图。

### 性能

- **增量扫描**：`aggregate()` 支持传入可复用的文件级缓存（宿主跨次保留）。会话日志文件按
  `(mtimeMs, size)` 判定，未变动就直接复用上次算出的贡献，只重新解压/解析变动过的文件；
  缓存键里带「计价口径签名」，所以改了费率或 provider 口径会整体失效（不会读到旧价）。
  结果里新增 `filesReused`。首屏仍是全量扫描，但之后的自动刷新从「全量重扫」变成「只读增量」——
  工作机上曾要 70 秒的场景，现在只受时间预算 `scanBudgetMs` 约束。
- 新增设置项 `scanBudgetMs`（此前代码在读它，但 schema 里没有，等于不可配置）。
- **统计窗口 `historyDays`（默认 30 天）+ 首次安装就能看到**：`aggregate()` 新增 `sinceMs`，
  只统计「最后一次写入在窗口内」的会话文件（结果里给出 `filesOutsideWindow`）——所以
  **刚装好也直接按 30 天出数**，不需要把全部历史解压一遍。
  客户端在 `partialScan` 为真期间会继续快速重试，而宿主对未变动文件走上面的增量缓存，
  因此每一轮只补扫剩下的部分，几轮内就把窗口补齐；官方用量查询本来就是 30 天
  （`OFFICIAL_DAYS`），本地历史表的上限也从 14 天对齐到 30 天。
  页脚相应标出「复用 N 个文件」「窗口外 N」「正在补扫历史…」。

### 双名发布（`dsh-token-mb`）

- 新增 [tools/make-twin.mjs](tools/make-twin.mjs)：从同一份源码生成孪生包 `dist/dsh-token-mb/`
  （`npm run twin`，发布 `npm run publish:twin`）。两个包**代码完全相同**，只有包名与各类标识不同。
- 为了让两个包**同时装也不冲突**，所有会撞车的标识都改成由包名派生：
  - 宿主：插件 `name`、webServer 路由前缀、settings 命名空间、升级 spec（主力包走 GitHub tag，
    孪生包走 npm spec）——`lib/index.js` 里从 `package.json` 的 name 派生；
  - 浏览器：slot id、路由前缀、locale 命名空间 —— 由 `tools/build-client.mjs` 在构建期通过 esbuild
    `define` 注入包名后派生（主力包沿用历史 slot id `tokenmeter`，不动用户已有的侧栏选择）；
  - 插槽行 id 各自写在自己的 `cordis.patch.yml`（`token-meter-panel` / `token-meter-mb`）。
- 新增 [tools/verify-twin.mjs](tools/verify-twin.mjs)：生成孪生包并断言「包名 / 行 id / 宿主插件 id /
  客户端 bundle id / slot id 全都不同」，再在孪生包目录内跑一遍它自己的 smoke-host、
  smoke-client、聚合回归 —— 已挂进 `npm test`（CI 的 ubuntu + windows 都会跑）。

### 悬浮卡片 / 低余额提醒

- **第二栏（量）也套上卡片面板**（`S.panel`），与第一、三栏同一种悬浮质感 —— 之前那栏只有四宫格
  各自带边框，整栏没有卡片面。
- 新增设置 **`lowBalanceAlert`（默认 20 元）**：余额低于该值时，**总余额转淡红**并在下方显示
  `⚠ 余额偏低，低于 ¥20 · 建议充值 ↗`（点击打开官方账单页）；设 0 = 关闭提醒。
- **预算金额**与**低余额阈值**都在 DSH 的插件设置里可改（`dailyBudget` / `lowBalanceAlert`），
  带中文说明；面板上的预算条与低余额提醒都跟着设置走。

### 布局 v3（按设计稿落地）

- **三栏宽度改为 1:1:1**（原来 1.05/1.15/0.9 是随手定的），并按"一件事一张卡"配平内容。
- **① 钱**：官方来源行收成徽标（`账号登录态 · 187 次`，接口地址进 tooltip）；预算条重画
  （标签 + 右侧「已用 / 剩余」+ 干净进度条 + 预警刻度），去掉原来那个看着像黑块的 4% 填充。
- **② 量**：新增**均值三连**（总 token / 调用 / **单次花费**，单位元/次、4 位小数）与
  **总 token 构成**占比条（命中 / 未命中 / 输出 + 图例百分比）。
- **③ 价**：原来分散的「价目表 + 当前档 vs 高峰 + 计价明细推导」**合并成一张表**：
  项目 / 单价（当前·高峰）/ 今日用量 / 小计 + 空闲小计 / 高峰小计 / **今日合计**，下面一行口径脚注。
- 趋势图柱内不再叠命中率标注（柱上已有金额，双标签太吵）；页脚合并成一行小字。
- 设计稿与定稿规格见 [docs/design-v3.md](docs/design-v3.md)（含三版 mockup 的取舍过程）。

### 第一栏四个金额

- 消费卡新增 **今日 / 近 7 天 / 近 30 天 / 本月** 四个金额（2×2 整行，紧跟主数字、余额之上）。
- 口径与主数字一致：官方用量可用时用官方按天数据（账号级），否则回退本地日志聚合；
  两种数据形状（裸金额 / `{cny}`）都兼容，`本月` 按北京日期前缀归集。

### 官方用量：账号会话直连（彻底不用登录，30 天真实数据）

**这是这一版最重要的修复。** 之前「官方用量」只支持浏览器 `userToken`（`authorization: Bearer`），
所以桌面端用户永远显示「未连接」。真相是：DSH 桌面端内嵌的官方用量页根本不用网页登录 ——
`apps/desktop/src/platform-view.ts` 把**账号会话**注入到发往 platform.deepseek.com 的请求里，
并通过 `window.dsh.getAuthToken()` 交给页面；用的就是 `deepseekAccount.getPlatformSession()` 那把 token，
**和插件取余额用的是同一把**。

- 宿主新增**账号会话取数**（首选）：`x-dsh-auth-token: <账号会话 token>` + 官方那 5 个客户端头
  （`x-client-bundle-id`（故意为空）/`x-client-platform: desktop-mac|desktop-win|web`/
  `x-client-version`/`x-client-locale`/`x-client-timezone-offset`），与内嵌页注入的完全一致。
  失败才回退浏览器 `userToken`（Bearer），保留 Web 场景兼容。
- 实测（真机，零登录）：`official.ok=true，auth=account`，30 天按天数据 + 按模型 + 请求数全部返回，
  且与本地日志的今日花费逐分对得上。
- 失败时把账号路径的错误码带进 payload（`accountError`），便于诊断，不再静默。
- `tools/smoke-host.mjs` 新增离线断言：官方用量必须走账号会话、且请求确实带 `x-dsh-auth-token`
  （用独立 ctx + fetch 桩，不打真网络）。

### 官方累计消费（无需任何登录）

- 面板第一栏余额下方新增一行**累计消费**：数据来自 `GET /api/v0/users/get_user_summary` 的
  `total_costs`，用**账号授权**的那把会话 token 直接查（`getPlatformSession()`），
  与 DSH 自己查余额同一条通路 —— **不需要浏览器登录**，也不依赖官方用量接口。
  官方 SDK 的 `getBalance()` 只投影了钱包（`normal_wallets` / `bonus_wallets`），
  所以这一项由宿主自己取；失败/无授权时静默省略，绝不影响余额显示。
- 范围说明：这是**账号开通以来的累计**，不是按天用量；按天 30 天仍然需要网页登录态。

### 官方用量：支持 DSH 内置浏览器

- **读取器新增 DSH 桌面版自己的存储**：以前只扫 Chrome/Edge/Brave/Vivaldi 的 User Data，
  而用户在 **DSH 内置浏览器**里登录 platform.deepseek.com 时，登录态落在
  `~/Library/Application Support/@deepseek-ai/dsh-desktop`（默认 session + `Partitions/*`），
  插件看不到 → 面板永远「未连接」。现在这两种 Electron 布局都会被扫到
  （`findStorageRoots()` 追加 DSH userData；`listProfiles()` 支持根目录直挂与 `Partitions/*`）。
  可用 `DSH_DESKTOP_USER_DATA_DIRS` 覆盖非标准安装位置。
- 文案相应更新：「未连接 · 需登录 platform.deepseek.com」，tooltip 说明
  Chrome/Edge **或 DSH 内置浏览器**均可，Safari/Firefox 读不到（macOS 沙盒限制）。

### 生态

- **会话根目录改走官方规则**：优先用官方库 [`@deepseek-ai/dsh-home-paths`](https://www.npmjs.com/package/@deepseek-ai/dsh-home-paths)
  （显式配置 > `$DSH_HOME` > `~/.dsh`，空白环境变量视为未设置、支持 `~` 展开），
  解析不到时退回等价实现。已加入 `dependencies`，`tools/setup-modules.mjs` 会为本地开发建立链接。
  导出 `resolveSessionsRoot()` 供测试与复用。
- **`inject` 收窄为 `['webServer']`**：按官方《services and dependencies》的约定，可选依赖不写进
  `inject`（`settings` 一直是通过 `ctx.inject` 探测的，写进必需列表会让缺该服务的组合整体加载失败）。
- `/health` 增加 `accountService` 字段，便于确认官方账号服务是否在位。

### 文案

- **「官方用量」提示改成一句话 + tooltip**：原文案「首次会打开官方网页，未登录请先在页面里登录，
  回来即自动生效」既冗长、又只对 Chromium 系浏览器成立（Safari/Firefox 的登录态读不到）。
  现在面板正文只有 `官方用量：未连接（可选） 连接`，把「为什么需要、支持哪些浏览器、余额与本地花费
  不需要它」全部放进 tooltip；状态文案也从「未连接」改为「未连接（可选）」。
- 新增 `no-browser` 失败态：机器上没有任何可读的 Chromium 配置时显示「未检测到 Chrome/Edge（可选）」，
  **不再给出「连接」按钮**（避免让用户白跑一趟网页），原因同样在 tooltip 里。
- `package.json` 的 description / keywords、中英文 README 首屏、`docs/listing.md` 上架文案一并重写：
  把「兼容 DSH 0.2.x / 零外部依赖 / 账号登录也能看余额 / 峰谷计价」提到最前面，
  并附一张与 dsh-token-usage、dsh-token-meter、dsh-usage 的实测对比表（2026-10-10，DSH 0.2.0-rc.2）。

## 0.6.4 — 面板细节打磨（措辞/配色/交互）

### 界面

- **三色配色换为「青绿 / 琥珀 / 靛蓝」**（色相 165°/35°/245°，两两间隔 ≥80°）：
  原先的青/蓝/紫色相太近，9px 图例色块并排时分不出来；绿=命中省钱、琥珀=未命中花钱，语义直觉一致
- **每日消费趋势**：
  - 柱顶**始终显示当天金额**（≤7 天带小数，更多天取整）
  - 堆叠顺序改为**自上而下 输出 → 未命中 → 命中**，命中色带内标出**当日命中率**（如 `99.6%`）
  - 数值很小的日子，柱子收窄成"细柱"，不再是横贯整列的细线
  - **柱子可点击**：点某天 → 下方「成本构成」切换成那一天（含峰/谷分档计价），标题显示日期并给「↩ 今天」
- **今日分时用量**：按北京时间（工作日 9-12、14-18）**峰=琥珀 / 谷=青绿**两色区分；
  标出 **9:00 / 12:00 / 14:00 / 18:00** 分界虚线；横轴改为 **24 小时全部标注并与柱子逐格对齐**（周末不画分界）
- **成本构成**：改为四栏 **名称 | token 量 | 金额 | 彩条+比例**，标题加「按金额占比」口径徽标；
  比例统一贴在**彩条末端右侧**（单一规则）
- **今日消费卡**：金额在最上，下面才是「更新于 · 账户余额 · ⟳ 刷新」
- **点击即用**：面板切走再切回时复用上次结果先渲染、后台再刷新，不再每次都转圈读秒

### 修复

- 成本构成选日期后三行金额为 `NaN`：`costOf()` 取费率时用错字段名（应为 `cacheHit/cacheMiss/output`），
  导致 `数字 × undefined = NaN`，分母又回退成当天官方金额 → 表现为「标题变了、数字没变」
- 成本构成占比的分母跟着选中日期走（原来固定用今天总额）

## 0.6.3 — 无凭据机器不再被「读浏览器登录态」拖慢

### 修复

- **没配 `DEEPSEEK_PLATFORM_TOKEN` 的机器（如工作电脑）每次取官方数据都要重读一次浏览器登录态**：
  读取器要把整个 `Local Storage/leveldb` 复制到临时目录再解析，浏览器用得久的机器可能几十秒 →
  首屏被拖到 70 秒以上。现在两道限制：
  - **token 内存缓存（30 分钟）**：读到一次就不再重拷 leveldb（原来每 5 分钟取数就重来一遍）
  - **读登录态 3 秒预算**：超时先按「未连接」渲染，后台读到后**下一次轮询自动变成官方数据**，
    绝不拖住首屏；同一读取任务并发共用，不会堆叠
- 本机实测（刻意不给凭据、强制走浏览器登录态路径）：
  第 1 次 3008ms（读登录态 3s 与扫描 2.5s **并行**）→ 第 2、3 次 1771/2377ms（不再重读 leveldb）

## 0.6.2 — 面板细节修正

### 修复

- **中栏公式出现 `¥undefined`**：费率字段名是 `cacheHit / cacheMiss / output`，代码里按 `hit / miss / out` 取，
  取不到就渲染成 `undefined`。现在做了字段映射 + 兜底（读不到就退回「当前时段单价」）
- **中栏公式混用 K / M**：改为**一律用 M（百万）**显示（`fmtM`，小数位自适应），
  便于按「M × 单价」对齐阅读三行算式

### 界面

- **今日消费卡顺序调整**：从「今日消费 / 更新时间+余额+刷新 / 金额」改为
  **「今日消费 / 金额 / 更新时间+余额+刷新」** —— 先看到钱

## 0.6.1 — 首屏不再被超大会话日志拖死

### 修复

- **工作电脑首次打开要 70 多秒**：`aggregate()` 全量解压扫描所有会话日志，日志大的机器会把首屏拖到一分钟以上。
  现在加**硬时间预算**（默认 8 秒，`scanBudgetMs` 可调）：超预算立即停手，
  **用已扫到的（最新优先）部分出数**，结果里标 `partialScan`
- 文件按 mtime 倒序扫描，超预算时保住的是"最近/今天"这部分，最影响观感的数据不会缺
- 会话日志特别大的机器可把 `scanBudgetMs` 调小（例如 3000）

## 0.6.0 — 后台静默更新

### 新增

- **发现新版本后自动在后台升级**：无需任何点击/复制粘贴，升级完成后**下次重启 DSH 自动生效**
  - 面板底部显示状态：`有新版本 vX.XX · 后台自动更新中（重启 DSH 生效）` → `已后台更新完成，重启 DSH 生效`
  - 失败时显示 `后台更新失败（缺 pnpm？）`，并保留「复制更新命令」作为手动兜底
- **安全边界（重要）**：
  - 执行的命令是**写死的白名单形式**：`dsh plugin --profile <profile> add github:olimc2016/dsh-token-meter-panel#v<版本>`
    （版本号先做 `^\d+\.\d+\.\d+$` 校验，杜绝命令注入；不接受任何外部输入拼接）
  - **不在启动阶段执行**：只在插件运行满 60 秒后、由「发现新版本」触发，且每个版本只做一次（吸取 0.5.2 启动超时的教训）
  - 可在设置里关闭：**设置 → 插件 → 后台静默更新**（关掉就只提示、不自动升级）
  - 只改你 profile 里的这一个依赖，不碰其它任何东西

## 0.5.4 — 中栏金额改为「峰/谷分开算，再汇总」

### 修复

- **中栏公式原先用「当前时段单价 × 全天 token」一刀切**：跨档的日子（凌晨空闲 + 上午高峰）
  算出来和官方金额对不上。现在聚合层按 `isPeakHour()` **把 token 分成峰/谷两组分别计价**，
  中栏显示三行：
  ```
  峰 ¥0.72 = 命中 13.1M × ¥0.04 + 未命中 12K × ¥2 + 输出 22K × ¥8
  谷 ¥1.74 = 命中 51.6M × ¥0.02 + 未命中 89K × ¥1 + 输出 155K × ¥4
  合计 ¥2.46（官方；峰/谷按本机日志分档）
  ```
- 实测闭合：两档 token 相加 = 全天 token，金额差 **0.000000**
- 官方接口不给「分档」这个维度，所以峰/谷的 token 与金额来自本机日志（面板上已标注），
  **合计仍以官方金额为准**
- 没有分档数据时（当天无本地日志）退回单行展示，并标注「按当前时段单价」

## 0.5.3 — 官方数据真正落到面板上

### 修复

- **面板一直停在「正在获取官方数据…」**：0.4.1 把官方取数改成「后台补齐 + 客户端轮询」，
  客户端每次拿到的都是缓存里的旧响应，时序对不上 —— 宿主日志明明已经
  `official usage: ok in 325ms`，面板却永远 loading。**改为在同一个 `/summary` 响应里直接带回官方数据**
  （实测 325ms，等得起），彻底消除缓存时序问题
- 取数并发去重（`inflight`）：客户端 1.5 秒重试时不再堆叠出多次取数
- 25 秒硬超时护栏 + 起止日志：任何情况都有明确终态，不会再"既不成功也不失败"地挂着

### 界面

- 「更新于 HH:MM:SS · 账户余额 ¥x」和 **⟳ 刷新** 按钮一起挪进 **今日消费**卡（顶部标题行只留标题）

## 0.5.2 — 紧急修复：启动预热导致 DSH 进入恢复模式

### 修复（严重）

- **根因**：0.4.1 加的「启动预热」`setTimeout(() => summary(), 0)`。`summary()` 里的
  `aggregate()` 是**同步 CPU 重活**（解压 + 扫描全部会话日志），在 DSH 启动窗口里触发会堵住事件循环，
  让「启动插件服务」这一步超时 → **DSH 进入恢复模式**（界面提示 `DSH Host call cancelled or timed out`）
- **修法**：**彻底移除启动预热**。首屏速度改由客户端负责：先渲染 + 读秒，再等 `/summary` 返回，
  必要时 1.2 秒快速重试（这是本来就有的机制，不需要宿主在启动阶段抢跑）
- 教训：插件的 `apply()` 里不能启动任何重活（CPU 密集或网络），启动阶段只做注册

## 0.5.1 — 紧急修复：装 0.5.0 会导致 DSH 起不来

### 修复（严重）

- **根因**：`src/chrome-storage.mjs` 顶层写了 `import { zstdDecompressSync } from 'node:zlib'`。
  这个导出只在 Node ≥ 22.15 存在，**老版本 Node 上命名导入会在模块链接期直接抛错** →
  `lib/index.js` 导入失败 → 插件加载失败 → DSH Desktop 启动被带崩
- **修法（两道防线）**：
  1. 改为 `import zlib from 'node:zlib'`，用到时再判断 `typeof zlib.zstdDecompressSync === 'function'`
  2. `lib/index.js` 改成**动态导入**读取器（`await import(...)`），
     读取器即便加载失败也只是降级成「未连接」，**绝不可能再拖垮插件与 DSH 启动**
- 教训：插件里任何「宿主 Node 版本相关」的 API 都不能用顶层命名导入，一律延迟取用 + 能力判断

## 0.5.0 — 版本号、开源协议与更新提示

### 新增

- **首次加载读秒**：首屏显示转圈 + `首次加载，请稍等 Ns`（每秒递增）+ 小字说明
  「要读浏览器登录态并扫描本机会话日志，通常几秒」——用户知道在动，不会以为卡死
- **全程自动，无需用户操作**：官方数据的获取顺序是「凭据 → 浏览器登录态」全自动；官方数据后台补齐
  （不阻塞首屏），客户端每 1.2 秒快速重试至多 8 次。「连接官方」**只在真的读不到时**才出现，是兜底而非必经步骤
- **面板底部显示版本号与开源协议**：`dsh-token-meter-panel v0.5.0 · MIT 开源协议`
  （协议名可点击，直达仓库里的 `LICENSE`）
- **更新提示**：宿主每 6 小时查一次 GitHub Releases（只查，不下载、不安装；失败静默）
  - 有新版本时底部出现：`有新版本 v0.5.1` + **复制更新命令**（一键把升级命令复制到剪贴板，粘进终端即可）
    + **发布说明 ↗**（打开该版本的 Release 页）
  - 为什么不自动安装：升级要改你的 profile（依赖 pnpm）并且**必须重启 DSH 才生效**，
    静默替用户执行命令 + 改 profile 风险太大，所以做成"一键复制命令"，由你确认执行
  - 查询走公开接口 `api.github.com/repos/olimc2016/dsh-token-meter-panel/releases/latest`，
    不发送任何凭据、不采集使用数据

## 0.4.1 — 首屏秒开

### 修复

- **首次打开面板太慢**：首个 `/summary` 原先要同步等「读浏览器登录态 + 3 次官方 HTTP + 扫全部会话日志」才返回。
  现在改成**不阻塞首屏**：
  - 有官方缓存就直接用；没有就先标 `正在获取官方数据…`，后台补齐
  - 客户端在等官方数据时**每 1.2 秒自动重试**（最多 8 次），不用干等到下一个 60 秒轮询
  - 插件**激活时预热**一次（用户点开面板前通常已经算好，直接命中缓存）

## 0.4.0 — 点击即用：零配置连上官方用量

### 新增

- **自动读取浏览器登录态**：宿主侧内置一个**纯 JS（零依赖、无原生模块）**的 Chromium Local Storage 读取器
  （自实现 Snappy 解压 + LevelDB 只读 + WAL），直接取 `platform.deepseek.com` 的 `userToken`。
  **用户不需要复制粘贴、不需要 DevTools、不需要编辑凭据文件** —— 装好打开面板，官方数据自己就来了
- **连不上的兜底**：没有登录态时，面板显示「官方：未连接 **[连接官方]** 首次会打开官方网页，未登录请先在页面里登录，回来即自动生效」；
  点一下打开官方账单页，登录后回到面板即自动生效（凭据名 `DEEPSEEK_PLATFORM_TOKEN` 仍然优先，可手动指定）
- 连接成功后那一行会标注 **· 浏览器登录态**，一眼看出数据是怎么来的

### 实现说明

- 支持 Edge / Chrome / Chromium / Brave / Vivaldi / Yandex（Windows 含 Beta/Dev 通道，macOS/Linux 路径同写）；
  `CHROMIUM_USER_DATA_DIRS` 可追加自定义 User Data 目录
- 只读流程：整目录复制到系统临时目录再解析（浏览器占用原文件），读完即删，**不写用户目录**
- **只取 `platform.deepseek.com` 这一条记录**，不外发、不落盘
- 读不到的情况：站点未登录、浏览器把数据放在非标准 profile、文件被独占、块损坏、超过 20 秒限时、
  或 Chromium 未来改存储格式 —— 这些都会自动退回到「未连接 + 手动连接」提示，不会变成死路

## 0.3.0 — 皮肤框架与液态玻璃

### 新增

- **皮肤（skin）设置项**：`default`（跟随 DSH 主题）/ `glass`（液态玻璃），
  在**设置 → 插件 → dsh-token-meter-panel** 里切换，改完即时生效
- **液态玻璃**：面板与卡片改为半透明 + `backdrop-filter: blur(22px) saturate(170%)`，
  加 1px 内高光边、更大圆角、柔和投影；首页「今日消费」卡叠一层品牌色渐变

### 设计约束（后面加皮肤都照这个来）

- 皮肤 = **一组「表面 token」**（背景/边框/圆角/模糊/投影），几何与信息层级不动
- 颜色一律写成**基于 `--dsw-*` 主题变量的变换**（`color-mix`），不写死 hex →
  深浅主题切换时皮肤自动跟随；DSH 改主题也不会把皮肤弄崩
- **文字与语义色不参与皮肤化**：金额、命中/未命中/输出三色在所有皮肤下保持一致，
  保证金额始终清晰、三色在色盲模拟下仍可区分
- 浏览器不支持 `backdrop-filter` 时自动退化为半透明卡片（不依赖模糊也能看）

## 0.2.0 — 把「省了多少钱」放到台前

### 面板

- **官方口径为主**：能拿到官方用量时，今日消费的**大数字直接用官方数**（带「官方」徽标），
  下面一行给「本地日志 ¥Y · 差 ¥Z · 调用 N（官方 M）」；官方不可用时退回本地日志并标明来源。
  官方口径的环比用「较昨天」（同一接口顺带取昨天的官方数）
- **对账结论（2026-09-20 实测）**：逐小时比对官方 Platform 用量接口与本地日志，
  **同一 API Key 覆盖的时段内完全一致**（命中 token 比值 = 1.00，请求数 123/123、166/157）。
  本地曾比官方多约 45%，根因是当天 13:51 换过 API Key，上午那批调用记在旧 Key 上，当前账户看不到

- **接入官方用量**：向 DeepSeek Platform 的用量端点查询当日消费，面板并列显示
  「官方 ¥X（platform.deepseek.com/api/v0/usage/by_api_key）· 本地推算 ¥Y · 差 ¥Z」；
  官方不可用时显示具体原因（未配置 userToken / 已关闭 / 请求失败）。
  需要网页登录态的 `userToken`（凭据名默认 `DEEPSEEK_PLATFORM_TOKEN`），**未配置则不发任何请求**
- **余额推算**：只用公开 API Key —— 每次刷新记录余额采样，**余额下降记当日消费、上升记为充值不冲抵**；
  面板显示「余额推算 ¥Z（N 次采样）」，跨 >30 分钟空档标「含空档，仅供参考」。
  历史写在 `$DSH_HOME/token-meter-panel/balance-history.json`（只留 60 天）
- **官方账单页 ↗**：面板上直接跳 `platform.deepseek.com/usage` 自己核对

- **修正高峰时段计费**：设置 schema 会把缺失的费率档整个补出来，原先两档共用同一个
  带默认值的 schema，导致 **peak 被填成空闲价（0.02/1/4）→ 高峰时段的费用少算一半**。
  现在两档各有正确的默认值，并加了回归测试 `tools/verify-rates.mjs`（纳入 `npm test`）
- **峰谷价写进面板**：「计费明细 ▾」展开后列出高峰/空闲两档、各模型的单价
- **时间范围选项移到趋势卡上**：近 7 天 / 近 30 天 / **自定义起止日期** 就在「每日消费趋势」标题旁，
  不用再跨屏点击；自定义区间按所选日期逐日画柱
- **左上角新增状态行**：标题下方显示「更新于 HH:MM:SS · 账户余额 ¥x」
  （「未开启」= 设置里关了余额；「查询失败」= 凭据缺失或接口异常）
- **余额查询改为默认开启**（原「默认零出网」策略取消；设置里关掉即完全零出网）
- **新增招牌指标**：今日消费旁边直接显示「缓存今天省下 ¥X」——
  这是本插件最该被看见、也最反直觉的一条（不再显示「若无缓存需 ¥Y」）
- **计费明细改为可折叠**：主区只留两个大数，长公式（三类单价 × 用量）收进「计费明细 ▾」
- **趋势图不再像坏了**：无数据的日子显示灰色日期（原来整行日期是透明的）、加基线，
  有数据天数 < 3 时给一句提示并可一键切到近 30 天
- **分时图加网格线**：50% / 100% 虚线参考线，看得出量级
- **预算条加粗到 8px**，并画出告警线刻度（`alertAtPercent`，默认 80%），带宽度过渡动画
- **环比可读**：`↑32% vs 上次使用` 补上对比日期（如 `· 09-19`）
- **会话明细默认只列 5 行**，超出折叠为「查看全部 (N)」，首屏留给今日/省下/趋势

## 0.1.0 — 首次发布

### 面板

- 侧栏独立视图（`sidebar.panellist` 图标 + `main` keyed 面板，id 同名）
- 今日消费：人民币金额、预算进度条、与上次使用对比、账户余额（可选）
- 四宫格指标：未命中输入 / 缓存命中输入 / 输出 token、缓存命中率 + 调用次数
- 每日趋势：近 7 天 / 近 30 天切换，按三类 token 堆叠，悬浮显示当天明细
- 今日分时：24 小时 token 分布 + 峰值小时
- 成本构成：三类 token 各自花费与占比，并给出「无硬盘缓存时的对照花费」
- 按会话明细：今日每个会话的消费降序表，子代理会话打标
- 本会话实时：来自官方 `tokenUsage` 投影的当前对话用量
- 深色 / 浅色主题自适应（全部使用 DSH 的 `--dsw-*` 主题变量）

### 采集

- 多帧 zstd 逐帧解码（`zstdDecompressSync` 只解第一帧、流式解码报 `Unknown frame descriptor`，
  两者都不可用；按帧边界扫描后逐帧解压）
- 会话日志三层目录扫描，兼容工作区下直接放日志的形态
- 同一会话 v3 与 v0 并存时只认 v3（避免用量翻倍）
- 从 `assistant/attempt` 的流式末块补回重试/中断的用量
- 按北京时间（UTC+8）分桶，与机器时区解耦
- 子代理会话归因到父会话（读 `session.parentSession` 与 `subagent/descriptor.label`）

### 计费

- DeepSeek 官方费率：`deepseek-flash` 与 `deepseek-v4-pro`，各含高峰 / 空闲两档
- 高峰判定：北京时间周一至周五 9:00–12:00、14:00–18:00（法定节假日不识别）
- 未知模型不猜价：只累加 token，不计金额
- 费率、预算、告警阈值、刷新间隔均可在设置里改，改动即时生效

### 设置

- 注册 `token-meter-panel` 设置 namespace（schemastery schema，含中文字段描述）
- 服务缺失时优雅降级：不注册设置项，其余功能照常
- `showBalance` 默认关闭：不开开关时插件零出网

### HTTP 路由（宿主半侧）

- `GET /token-meter-panel/summary` — 聚合结果，`?refresh=1` 强制重算
- `GET /token-meter-panel/balance` — 官方账户余额（可选，需凭据）
- `GET /token-meter-panel/health` — 自检
- 三条路由均复用 DSH `connection.requestRejection` 做 Host/Origin 围栏与浏览器认证
- 聚合结果带 5 秒 TTL 缓存，避免面板轮询触发全量重扫

### 已知限制

- 会话标题生成与联网搜索两次调用不落 usage，无法计入花费
- 活跃会话仍在追加写入，「今日」为下界（面板底部如实标注）
- 法定节假日不识别，节假日会被按高峰价计（偏保守）
