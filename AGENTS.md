# AGENTS.md — dsh-token-meter-panel

> 给编码 agent 的**路由层**：只写「权威文档在哪」和「容易做错的动作」。
> 规则细节看 `docs/process/development-standard.md`（共享正文，两仓同步）+ `docs/process/repo-annex.md`（本仓事实）。本文件保持 ≤100 行：超了先裁剪，再加新内容。

## 这个项目是什么
DSH（DeepSeek Harness）的 Token 用量 / 花费 / 余额面板插件。同一份源码发布两个包名：
- 主力包名 `dsh-token-meter-panel`：npm 上**冻结在 0.6.4**（包名所属账号不可访问，发版步骤是 `continue-on-error` 的 best-effort）。
- 发行名 `dsh-token-mb`：由 `npm run twin` 从主包生成；发版记录见 `docs/releasing-0.6.7.md`（该文记录 npm 上仍是 0.6.6，之后有没有发出去以 registry 实查为准）。

## 文件地图（改之前先看这里，别整读大文件）
| 文件 | 职责 |
|---|---|
| `lib/index.js` | 宿主半侧：settings schema、webServer 路由（summary/balance/health/settings）、官方用量与余额取数、更新检查 |
| `src/client/index.js` | 浏览器半侧源码（`React.createElement`，无 JSX）；面板 UI 全在这里 |
| `src/core.mjs` | 共享纯逻辑：会话日志聚合、计价、日期键 |
| `src/chrome-storage.mjs` | 从浏览器 / DSH 内嵌存储读 platform 登录态 |
| `tools/*.mjs` | 构建、模块链接、10 项自检、孪生包生成、预览 |
| `lib/client.js` | **构建产物，必须入库**（用户安装时不会现场构建） |

定位技巧：`grep -n "<关键字>" src/client/index.js`，然后只读 ±20 行；禁止「再通读一遍确认」。

## 常用命令
```bash
npm run setup    # 链接 @deepseek-ai/*（来自 DSH 本体）+ esbuild；pnpm add 之后必须重跑
npm run build    # 构建 lib/client.js（改了 src/client/** 必须跑）
npm test         # 10 项自检：verify-generations/core/zstd/rates/storage + smoke-host/client/render + verify-twin + verify-docs
npm run twin     # 生成 dist/dsh-token-mb
node tools/preview.mjs --open   # 真数据 + 真 bundle 的页面预览（截图 / 看版式）
```
`node` / `npm` 不在 PATH 时（DSH 桌面端常态）：`NODE=~/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node`，
用 `"$NODE" tools/<脚本>.mjs` 跑单项；`npm` 不可用时按 `package.json` 的 `scripts.test` 顺序串跑 10 个脚本，逐个看退出码。
`"$NODE" tools/verify-docs.mjs   # 文档引用 + 跨仓共享段校验（改文档 / 共享正文后必跑）

## 守卫（这些做错会真的坏）
1. **构建失败必须硬失败**：esbuild 曾装在 `/tmp` 被清理 → build 失败但烟测仍测旧产物（假绿）。改完先确认 build 真的产出了新文件。
2. **改了判定逻辑必须反向验证**：故意破坏一次，确认测试变红，再恢复；没验证过的测试不入库。
3. **产物与源码同一次提交**：`lib/client.js` + `.map` 必须与 `src/` 同 commit。
4. **宿主改动必须重启 DSH 才生效**；只改客户端也要重新 build。
5. **公开仓库禁止出现**：账号 / 邮箱 / token / 账号找回材料 / 未脱敏的内部调研笔记。`docs/marketplace-research.md` 已脱敏入库（2026-10-21 抽查无账号 / 邮箱 / token / 本机路径；后续修改仍须注意脱敏）；新增调研笔记先脱敏再入库。
6. **同一张表不许混口径**：官方金额与本地推算分开呈现；估算值必须标注「允许几分差异」。
7. **webServer 路由写在数组里**：每项结尾是 `}),` 不是 `});`（写错整文件语法错误）。
8. **官方接口鉴权别混**：账号会话用 `x-dsh-auth-token`，网页 token 用 `Authorization: Bearer`；用量窗口必须按北京零点对齐。
9. **依赖别装 `/tmp`**：esbuild 走 `~/.dsh/tools/esb`（`npm run setup` 负责）；pnpm registry 可能是镜像，装包加 `--registry=https://registry.npmjs.org/`。
10. **发版走暂存、批准才上线**：`npm stage publish` 只是暂存，必须维护者在 npm 网页 **Approve**（2FA）才真正发布；批准前可 reject，批准后撤销受限（72h 内可 `unpublish`，之后只能 `deprecate` + 发补丁版）。发版前先 `npm pack --dry-run` 看白名单。不要用 `npm run publish:twin` / 直接 `pnpm publish` 绕过暂存。详见 `docs/runbook-release.md`。

## token 预算（单次任务）
一个功能点或一个 bug；**代码改动 ≤200 行**（测试、文档、构建产物不计）；构建 + 全套自检 **1 次**；真机验证 **1 次**（攒批做）；设计稿 ≤2 轮；外部调研 0~1 次。

## 权威文档
- 工程规范（共享正文，两仓逐字节一致）：`docs/process/development-standard.md`
- 本仓 annex（目录 / 套件 / 命令 / CI / 领域规则 / 缺口 / 事故索引）：`docs/process/repo-annex.md`
- 需求规格模板：`docs/specs/_template.md`（新功能先写一页 spec，验收标准必须可执行）
- 发版手册：`docs/runbook-release.md`
- 变更记录：`CHANGELOG.md`；设计定稿：`docs/design-v3.md`；发版记录：`docs/releasing-*.md`

> 改共享正文（`<!-- shared:begin -->` ~ `<!-- shared:end -->`）必须与 `dsh-worktodo` 同改；否则跨仓文档门禁会红。
