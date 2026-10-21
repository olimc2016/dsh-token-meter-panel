# 发版手册（dsh-token-meter-panel / dsh-token-mb）

> 与 `.github/workflows/publish.yml` 对齐：**推 tag → CI（OIDC）`npm stage publish` → 维护者在 npm 网页 Approve 才上线**。
> 直接 `pnpm publish` / `npm publish` / `npm run publish:twin` 都是错的：绕过暂存批准，本机也没有 npm 登录态。

## 0. 前置
- `npm run setup` 已跑（esbuild + `@deepseek-ai/*` 就绪），`npm run build` 成功
- `node` / `npm` 不在 PATH 时（DSH 桌面端常态）：
  `NODE=~/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node`，自检改用 `"$NODE" tools/<脚本>.mjs`
- `git status` 只有预期文件（不含私有笔记、截图、`~/.npmrc`）
- npm 包页已绑一次 **Trusted Publisher**（只需一次）：`dsh-token-mb` → Trusted Publisher → GitHub Actions →
  `olimc2016` / `<实际推 tag 的仓库名>` / 工作流文件名 `.github/workflows/publish.yml` / Environment 留空。
  - 本仓 `origin` = `dsh-token-meter-panel`、`new` = `dsh-token-mb`，`package.json.repository` 已指向 `dsh-token-mb`；
    **当前用哪个仓库发、绑定是否生效，需人工确认**（本机无 npm 登录态与 `gh`，无法自查）。

## 1. 版本与记录
1. 改 `package.json` 版本（semver）；孪生包版本由 `tools/make-twin.mjs` 自动继承，不手改 `dist/`
2. `CHANGELOG.md` 写「用户可感知的变化」+ 迁移提示
3. 版本与 CHANGELOG **同一次提交**：`chore: <版本>`

## 2. 自检（全绿才允许 tag）
```bash
npm run build; echo "build exit=$?"
npm test;      echo "test  exit=$?"   # 10 项：verify-generations/core/zstd/rates/storage
                                      #       + smoke-host/client/render + verify-twin + verify-docs
git status                            # 产物与源码一致（无未提交差异）
```
- 只看 `exit=`，**不要用 `| tail` 看结果**：管道返回的是 `tail` 的退出码，失败会被吞掉。
- 干净环境再跑一次（可选但推荐）：`env -i HOME=/tmp/cihome PATH="<node 目录>:/usr/bin:/bin" CI=true "$NODE" tools/verify-generations.mjs` 起，10 个脚本逐个看退出码（含 `verify-docs`；单仓无兄弟仓时它会跳过跨仓比对）。
- 发布流程里 CI 也会跑 `npm test`；本地红就不许 tag。

## 3. 打包预检
```bash
npm pack --dry-run        # 逐条看清单，不要接 | tail
```
必须满足（`files` 白名单 = `package.json` 的 `files` 字段）：
- 含：`lib/`（含 `lib/client.js` + `.map`）、`src/`、`docs/*.png`（只 PNG，**不含** `.md` / `.html` / `reviews/` / `process/` / `specs/`）、`cordis.patch.yml`、`README*`、`CHANGELOG.md`、`LICENSE`、`THIRD-PARTY-NOTICES.md`
- 不含：`node_modules`、内部审查/过程文档、`.npmrc`/凭据、本机绝对路径
- 孪生包（`make-twin`）不复制 `docs/`，npm 页面上 README 截图缺图属已知遗留，不在本次修。

## 4. 打 tag 并推（推 tag 即触发发布）
```bash
git tag -a vX.Y.Z -m "vX.Y.Z —— <一句话>"
git push origin main && git push origin vX.Y.Z   # .github/workflows/publish.yml 由 push tag 'v*' 自动触发
```
- tag 必须与 `package.json` 版本一致，且与产物同一 commit。
- 也可在 Actions 页面手动触发 `publish`（`workflow_dispatch`），用于重跑/补发；本机没有 `gh` 时用网页。
- **不要**在 tag 之后再改代码或重发 dist；要改就删 tag 重打（仅在 npm 上还没有任何该版本产物时）。

## 5. CI 发布与暂存批准
`.github/workflows/publish.yml` 的步骤（真实行为）：
1. `npm install -g npm@latest`（`npm stage` 需要 npm ≥ 11.5，必须装在 setup-node 之后）
2. `npm test`
3. `node tools/make-twin.mjs` → `cd dist/dsh-token-mb` → `npm stage publish --provenance --access public`
4. 主力包 `dsh-token-meter-panel` 是 `continue-on-error: true` 的 best-effort 步骤（该包名在 npm 上冻结在 0.6.4，账号不可访问，失败不阻塞）

**暂存 ≠ 发布**：
- `npm stage publish` 只把版本推进暂存区，`latest` 不动；必须维护者到 **npm 网页 Approve**（完成 2FA）才真正上线。
- 暂存区可能有多个版本（多次重跑）→ **只批最新**。
- 批准前 `curl .../dsh-token-mb | jq '.dist-tags'` 看不到新版本，属正常，不要误判 CI 失败。
- 主力包若也进了暂存区，⚠️ 账号不能访问时不要批；以 `dsh-token-mb` 的暂存为准。
- 已知副作用：暂存发布不写 registry 的 `readme` 字段（tarball 里有 README），npm 页面可能没有 README——**需人工确认当前 npm 行为**。

**应急（无 OIDC / 仅本地，仍走暂存）**：
```bash
TMP=$(mktemp -d); printf '//registry.npmjs.org/:_authToken=%s\n' "$TOKEN" > "$TMP/.npmrc"; chmod 600 "$TMP/.npmrc"
node tools/make-twin.mjs
# 需要本地 npm ≥ 11.5；token 方式没有 provenance
(cd dist/dsh-token-mb && NPM_CONFIG_USERCONFIG="$TMP/.npmrc" \
   npm stage publish --access public --registry=https://registry.npmjs.org/)
rm -rf "$TMP"     # 用完立即删除；并到 npm 撤销该 token
```
本机没有 npm，应急路径**需人工确认工具就绪**。**不要 `pnpm publish` 直发**（会绕过暂存与人工批准）。

## 6. 发布后核验（批准之后）
```bash
curl -s https://registry.npmjs.org/dsh-token-mb | jq '.dist-tags'
# 下载 tarball 看文件清单，确认含 lib/index.js、lib/client.js、cordis.patch.yml
```
- `latest` 指向新版本、版本号正确、tarball 内 `package.json` 的 `files` 正确。
- 从 npm 真装一次（临时 profile）：`pnpm add dsh-token-mb@<ver>`，确认 `dependencies` 为空、插件目录内无 `node_modules/@deepseek-ai`。
- 真机重启 DSH 打开面板，按 `docs/process/development-standard.md` §4 对账一次。

## 7. 归档（私有目录，不入库）
`~/Documents/dsh-evidence/dsh-token-mb/<version>/`：真机截图 + 对账结果 + 本次踩坑。

## 8. 止血（发现坏版本时，顺序不能反）
1. **先动 `latest`**：`npm dist-tag add <pkg>@<good> latest` —— 自动更新只认 `latest`，先把坏版本挡住。
2. 按阶段处置：
   - **还没批准（暂存区）**：npm 网页 Reject 该暂存版本（无需 revoke registry 产物）。
   - **已批准、发布 72 小时内**：`npm unpublish <pkg>@<ver>`；同一版本号**不可重发**，必须换版本号（72h 窗口以 npm 当前规则为准，**需人工确认**）。
   - **超过 72 小时**：`npm deprecate "<pkg>@<range>" "原因 + 替代版本"`，同时尽快发补丁版。
3. 只撤**单个版本**，不要 `unpublish` 整个包。
4. 事后在 `docs/reviews/` 写一篇复盘：症状、根因、防线、还差什么（文件名自定）。
