/**
 * token-meter-panel — DSH Token 用量面板（宿主半侧）
 *
 * 职责：
 *   1. 采集：扫描 $DSH_HOME/sessions 下的会话日志（多帧 zstd，见 src/zstd.mjs），
 *      聚合成「按天 / 按会话 / 按模型」的 token 用量与花费
 *   2. 计价：按 DeepSeek 官方费率（高峰/空闲两档）折算人民币；费率可由用户在设置里改
 *   3. 供数：通过 ctx.webServer 暴露只读路由，供浏览器半侧的面板 fetch
 *   4. 余额：可选，用凭据里的 DeepSeek API key 调官方 /user/balance
 *   5. 设置：注册 token-meter-panel 设置 namespace（费率、预算、告警、余额开关）
 *
 * 浏览器半侧（侧栏面板）在 lib/client.js，按 package.json 的 dsh.client 被组合成 bundle。
 */
import { join, dirname } from 'node:path';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { aggregate, PRICE_TIERS, PRICING_SOURCE, PRICING_FETCHED_AT, isPeakHour, dayKeyOf } from '../src/core.mjs';

/* 浏览器登录态读取器用**动态导入**：任何加载期失败都不能拖垮插件本身，更不能让 DSH 起不来
 * （0.5.0 的教训：静态命名导入 node:zlib 的 zstdDecompressSync，老 Node 上直接链接期报错） */
let browserTokenReader;
/** token 内存缓存：读一次能管很久（登录态几小时才变），避免每 5 分钟重拷一遍 leveldb */
let browserTokenCache = { value: null, at: 0 };
let browserTokenPending = null;
const BROWSER_TOKEN_TTL_MS = 30 * 60 * 1000;
/** 读登录态的单次预算：超时先按「未连接」处理，后台读到了下次自动用上，绝不拖住首屏 */
const BROWSER_TOKEN_BUDGET_MS = 3000;

async function readTokenFromBrowser() {
  if (browserTokenCache.value && Date.now() - browserTokenCache.at < BROWSER_TOKEN_TTL_MS) {
    return browserTokenCache.value;
  }
  if (browserTokenReader === undefined) {
    try {
      browserTokenReader = (await import('../src/chrome-storage.mjs')).readDeepseekPlatformToken ?? null;
    } catch {
      browserTokenReader = null; // 读取器不可用就静默降级（面板会显示「未连接」），绝不抛给上层
    }
  }
  if (!browserTokenReader) return null;
  // 同一个读取任务并发共用；读到了就进缓存（哪怕是这次超时之后才读到）
  if (!browserTokenPending) {
    browserTokenPending = Promise.resolve()
      .then(() => browserTokenReader())
      .then((token) => {
        if (token) browserTokenCache = { value: token, at: Date.now() };
        return token ?? null;
      })
      .catch(() => null)
      .finally(() => { browserTokenPending = null; });
  }
  const budget = new Promise((resolve) => setTimeout(() => resolve(undefined), BROWSER_TOKEN_BUDGET_MS));
  const got = await Promise.race([browserTokenPending, budget]);
  return got ?? browserTokenCache.value ?? null;
}

/** 包元数据（health 路由要报真实版本号） */
const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/**
 * 包名派生的标识。同一个仓库会以**两个名字**发布（`dsh-token-meter-panel` 与 `dsh-token-mb`，
 * 代码完全相同），每个名字必须拥有自己的一套 loader id / 路由前缀 / 设置命名空间 ——
 * 否则两个包同时装进一个 profile 时会撞车：重复的插槽行 id、重复的 webServer 路由、
 * 重复的 settings namespace，加载器会直接报错。
 */
const SHORT_NAME = PKG.name.replace(/^dsh-/, '');

/** 稳定插件名（= 包名去掉 dsh- 前缀） */
export const name = SHORT_NAME;

/**
 * 依赖的宿主服务。
 * 只声明 webServer（插件的核心出口）；settings / credentials / deepseekAccount
 * 都用 ctx.get 或 ctx.inject 探测 —— 按官方《services and dependencies》的约定，
 * 可选依赖不要写进这个数组，否则缺服务的组合里插件会直接加载不起来。
 */
export const inject = ['webServer'];

/** 路由前缀 */
const ROUTE_BASE = `/${SHORT_NAME}`;

/** 聚合缓存有效期（毫秒）；面板可带 ?refresh=1 强制重算 */
const CACHE_TTL_MS = 5000;
/** 余额缓存有效期 */
const BALANCE_TTL_MS = 60000;
/** 官方余额端点（https://api-docs.deepseek.com/api/get-user-balance/） */
const BALANCE_URL = 'https://api.deepseek.com/user/balance';

/* ------------------------------------------------------------------ *
 * 官方用量：DeepSeek Platform 的 dashboard 私有端点（与平台「用量」页同源）
 *   - 需要网页登录态的 userToken（不是 API Key），按引用名从 DSH 凭据里取
 *   - 给出「按天 + 按小时」的费用、三类 token 与请求数；失败只影响这一个数字
 * ------------------------------------------------------------------ */
const PLATFORM_USAGE_BASE = 'https://platform.deepseek.com/api/v0/usage/by_api_key';
const USAGE_TTL_MS = 300000;
/** 面板按北京时间分日，请求也固定用 +08:00 偏移（接口只接受一个偏移量） */
const TZ_OFFSET_SEC = 8 * 3600;
/** 官方用量窗口（天），用于趋势图 */
const OFFICIAL_DAYS = 30;
/** 官方账单 / 用量页（面板上给出跳转） */
const PLATFORM_BILLING_URL = 'https://platform.deepseek.com/usage';

/* ------------------------------------------------------------------ *
 * 版本与更新：面板底部显示版本号 + 开源协议，并提示是否有新版本。
 *   只查 GitHub Releases（公开接口），不下载、不自动安装；
 *   更新动作交给用户一条命令（复制按钮），因为改 profile 需要 pnpm + 重启。
 * ------------------------------------------------------------------ */
const PLUGIN_REPO = 'olimc2016/dsh-token-meter-panel';
const PLUGIN_LICENSE = 'MIT';
/**
 * 升级 / 安装用的 spec。主力包 `dsh-token-meter-panel` 的仓库就是它自己，走 GitHub tag；
 * 孪生包 `dsh-token-mb` 与它同仓库、同 tag 发布到 npm，走 npm spec。
 */
const updateSpec = (tag) => (PKG.name === 'dsh-token-meter-panel'
  ? `github:${PLUGIN_REPO}#v${tag}`
  : `${PKG.name}@${tag}`);
const REPO_URL = `https://github.com/${PLUGIN_REPO}`;
const UPDATE_TTL_MS = 6 * 3600 * 1000;
/** 官方取数的硬超时：超过就落成明确失败，绝不让面板停在「正在获取」 */
const OFFICIAL_FETCH_TIMEOUT_MS = 10000;
/** 官方取数失败后的重试间隔：失败不要粘满 USAGE_TTL_MS */
const FAILED_RETRY_MS = 15000;

/** 比较语义化版本：a > b 返回正数 */
function compareVersion(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

/** 查最新 Release（失败就静默返回 null，不影响面板） */
async function fetchLatestRelease() {
  const res = await fetch(`https://api.github.com/repos/${PLUGIN_REPO}/releases/latest`, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': PKG.name },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  return {
    tag: String(body?.tag_name ?? '').replace(/^v/, ''),
    url: body?.html_url ?? `${REPO_URL}/releases`,
    name: body?.name ?? '',
    publishedAt: body?.published_at ?? null,
  };
}

/** 取某个时刻所在的「北京时间自然日」区间 */
function beijingDayWindow(now = Date.now()) {
  const shifted = now + TZ_OFFSET_SEC * 1000;
  const dayStart = Math.floor(shifted / 86400000) * 86400000 - TZ_OFFSET_SEC * 1000;
  return { start: dayStart, end: dayStart + 86400000 };
}

/** 接口里的数值可能是裸数字、字符串，或 { value: "..." } 包装 */
function scalarValue(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') return Number(v) || 0;
  if (typeof v === 'object' && 'value' in v) return Number(v.value) || 0;
  return 0;
}

/**
 * 拉取官方用量（最近 OFFICIAL_DAYS 天，含今天与今天的分时）。
 * 认证用网页登录态的 userToken；端点为 Platform 私有接口，官方可能改动。
 */
async function fetchOfficialUsage(auth, now = Date.now(), days = OFFICIAL_DAYS) {
  const { start, end } = beijingDayWindow(now);
  const from = start - (days - 1) * 86400000;
  /**
   * 两种登录态，接口是同一个：
   *  - account：桌面端账号登录（DSH 自己的会话）。平台把它当"已安装客户端"，
   *    走 `x-dsh-auth-token`，**不需要任何网页登录** —— 内嵌的官方用量页就是这么调的
   *    （apps/desktop/src/platform-view.ts 给内嵌页注入的正是这套头 + window.dsh.getAuthToken()）。
   *  - web：浏览器里 platform.deepseek.com 的 userToken，走 Bearer（保留兼容）。
   */
  const headers = auth.kind === 'account'
    ? {
      'x-dsh-auth-token': auth.token,
      ...(auth.deploymentHeaders ?? {}),
      accept: 'application/json',
      'x-client-bundle-id': '',
      'x-client-platform': auth.platform,
      'x-client-version': auth.version,
      'x-client-locale': auth.locale,
      'x-client-timezone-offset': String(auth.timezoneOffsetSeconds),
    }
    : {
      authorization: `Bearer ${auth.token}`,
      accept: 'application/json',
      'x-client-platform': 'web',
    };
  /** 取一次用量：注意接口的桶粒度跟窗口跨度有关 —— 长窗口给「按天」，当天窗口才给「按小时」 */
  const get = async (kind, winStart, winEnd) => {
    const qs = `?start=${Math.floor(winStart / 1000)}&end=${Math.floor(winEnd / 1000)}&tz=${TZ_OFFSET_SEC}`;
    const res = await fetch(`${PLATFORM_USAGE_BASE}/${kind}${qs}`, { headers, signal: AbortSignal.timeout(15000) });
    if (res.status === 401 || res.status === 403) throw new Error('userToken 无效或已过期');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  // 长窗口：按天（趋势 + 历史）；当天窗口：按小时（今日分时）
  const [amount, cost, amountToday] = await Promise.all([
    get('amount', from, end),
    get('cost', from, end),
    get('amount', start, end),
  ]);
  const code = Number(amount?.code ?? 0);
  if (code !== 0) throw new Error(`接口返回 code ${code}${amount?.msg ? `：${amount.msg}` : ''}`);
  const bizCode = Number(amount?.data?.biz_code ?? 0);
  if (bizCode !== 0) throw new Error(`接口返回 biz_code ${bizCode}`);

  const todayKey = dayKeyOf(now);
  const yesterdayKey = dayKeyOf(now - 86400000);
  const bucketDay = (unixSec) => dayKeyOf(unixSec * 1000);
  const bucketHour = (unixSec) => new Date(unixSec * 1000 + 8 * 3600e3).getUTCHours();
  const blank = () => ({ cny: 0, hit: 0, miss: 0, out: 0, requests: 0, byHour: new Array(24).fill(0) });
  const dayMap = {};
  for (let i = 0; i < days; i++) dayMap[dayKeyOf(now - i * 86400000)] = blank();

  let currency = 'CNY';
  for (const block of cost?.data?.biz_data?.data ?? []) {
    if (block?.currency) currency = block.currency;
    for (const series of block?.series ?? []) {
      for (const bucket of series?.buckets ?? []) {
        const d = dayMap[bucketDay(bucket?.time ?? 0)];
        if (d) d.cny += scalarValue(bucket?.cost);
      }
    }
  }
  for (const series of amount?.data?.biz_data?.series ?? []) {
    for (const bucket of series?.buckets ?? []) {
      const d = dayMap[bucketDay(bucket?.time ?? 0)];
      if (!d) continue;
      let tokens = 0;
      for (const [key, value] of Object.entries(bucket?.usage ?? {})) {
        const v = scalarValue(value);
        switch (String(key).toUpperCase()) {
          case 'PROMPT_CACHE_HIT_TOKEN': d.hit += v; tokens += v; break;
          case 'PROMPT_CACHE_MISS_TOKEN': d.miss += v; tokens += v; break;
          case 'RESPONSE_TOKEN': d.out += v; tokens += v; break;
          case 'REQUEST': d.requests += v; break;
          default: break;
        }
      }
      d.byHour[bucketHour(bucket?.time ?? 0)] += tokens;
    }
  }
  // 今日分时：来自「当天窗口」的那次请求（长窗口的桶是按天的，用来填分时会全落在 0 点）
  const todayRec = dayMap[todayKey];
  if (todayRec) {
    const byHour = new Array(24).fill(0);
    for (const series of amountToday?.data?.biz_data?.series ?? []) {
      for (const bucket of series?.buckets ?? []) {
        if (bucketDay(bucket?.time ?? 0) !== todayKey) continue;
        let tokens = 0;
        for (const [key, value] of Object.entries(bucket?.usage ?? {})) {
          const k = String(key).toUpperCase();
          if (k === 'REQUEST') continue;
          tokens += scalarValue(value);
        }
        byHour[bucketHour(bucket?.time ?? 0)] += tokens;
      }
    }
    todayRec.byHour = byHour;
  }

  const t = dayMap[todayKey] ?? blank();
  const y = dayMap[yesterdayKey] ?? blank();
  return {
    cny: t.cny,
    currency,
    hit: t.hit,
    miss: t.miss,
    out: t.out,
    requests: t.requests,
    byHour: t.byHour,
    yesterdayCny: y.cny,
    yesterdayRequests: y.requests,
    todayKey,
    days: Object.fromEntries(Object.entries(dayMap).map(([k, v]) => [k, {
      cny: Number(v.cny.toFixed(6)), hit: v.hit, miss: v.miss, out: v.out, requests: v.requests,
    }])),
    start,
    end,
  };
}

/* ------------------------------------------------------------------ *
 * 设置 schema（schemastery）
 *   解析不到 schemastery 时退化为「无 schema」，仍用组合配置 + 内置默认值工作，
 *   这样插件在任何组合里都不会因为一个可选依赖而整体加载失败。
 * ------------------------------------------------------------------ */
const DEFAULTS = {
  dailyBudget: 50,
  lowBalanceAlert: 20,
  alertAtPercent: 80,
  // 默认开启余额查询（在设置里关掉即恢复零出网）
  showBalance: true,
  apiKeyEnv: 'DEEPSEEK_API_KEY',
  // 官方用量（Platform 私有端点）需要网页登录态的 userToken
  showOfficial: true,
  platformTokenEnv: 'DEEPSEEK_PLATFORM_TOKEN',
  /** 皮肤：default（跟随 DSH 主题）/ glass（液态玻璃）—— 0.3 预览期默认玻璃 */
  skin: 'glass',
  /** 后台静默更新：发现新版本后自动升级 profile，下次重启 DSH 即生效 */
  autoUpdate: true,
  refreshSeconds: 60,
  officialOnly: true,
  /** 单次全量扫描的时间预算（毫秒）：日志很大时先用已扫到的部分出数；0 = 不限 */
  scanBudgetMs: 8000,
  /** 冷启动首屏扫描预算：先出数，剩下的交给客户端的 partialScan 重试补齐 */
  firstPaintBudgetMs: 1200,
  /** 冷启动等官方数据的上限：超时就先返回 loading，后台继续取 */
  firstOfficialWaitMs: 2000,
  /** 统计窗口（天）：首次安装也按这个窗口出数，否则 30 天视图是空的 */
  historyDays: 30,
  offPeak: {
    'deepseek-flash': { cacheHit: 0.02, cacheMiss: 1, output: 4 },
    'deepseek-v4-pro': { cacheHit: 0.15, cacheMiss: 4.5, output: 13.5 },
  },
  peak: {
    'deepseek-flash': { cacheHit: 0.04, cacheMiss: 2, output: 8 },
    'deepseek-v4-pro': { cacheHit: 0.3, cacheMiss: 9, output: 27 },
  },
};

export async function loadConfigSchema() {
  try {
    const { default: z } = await import('@deepseek-ai/schemastery');
    // 注意：schemastery 的标量没有隐式默认值，字段缺省时会被对象丢掉 → 必须逐个 .default()
    // 更要紧的是：schema 会把缺失的 offPeak/peak 整个补出来，所以**两档的默认值必须各自正确**，
    // 否则高峰时段的费用会被按空闲价（半价）计算（实测踩过：两档都被填成 0.02/1/4）。
    const triple = (hit, miss, out) => z.object({
      cacheHit: z.number().min(0).default(hit).description('缓存命中输入单价（元/百万 token）'),
      cacheMiss: z.number().min(0).default(miss).description('缓存未命中输入单价'),
      output: z.number().min(0).default(out).description('输出单价'),
    });
    const fill = (tier) => z.object({
      'deepseek-flash': triple(tier['deepseek-flash'].cacheHit, tier['deepseek-flash'].cacheMiss, tier['deepseek-flash'].output),
      'deepseek-v4-pro': triple(tier['deepseek-v4-pro'].cacheHit, tier['deepseek-v4-pro'].cacheMiss, tier['deepseek-v4-pro'].output),
    });
    return z.object({
      dailyBudget: z.number().min(0).default(DEFAULTS.dailyBudget).description('每日预算（元），0 表示不限额'),
      lowBalanceAlert: z.number().min(0).default(DEFAULTS.lowBalanceAlert).description('余额低于该值（元）时在面板提醒充值，0 = 关闭提醒'),
      alertAtPercent: z.number().min(0).max(100).default(DEFAULTS.alertAtPercent).description('达到预算的百分比时告警'),
      showBalance: z.boolean().default(DEFAULTS.showBalance).description('是否查询并显示账户余额'),
      apiKeyEnv: z.string().default(DEFAULTS.apiKeyEnv).role('credential-ref')
        .description('余额查询用的凭据名（凭据引用名，不是密钥本身）。只在未登录 DeepSeek 账号时使用：账号登录的用户走官方账号服务，不需要 API Key'),
      showOfficial: z.boolean().default(DEFAULTS.showOfficial)
        .description('是否向 DeepSeek Platform 查询官方用量（需要 userToken）'),
      platformTokenEnv: z.string().default(DEFAULTS.platformTokenEnv).role('credential-ref')
        .description('官方用量用的 Platform userToken 凭据名（网页登录态，不是 API Key）'),
      refreshSeconds: z.number().min(0).default(DEFAULTS.refreshSeconds).description('面板自动刷新间隔（秒），0 为不刷新'),
      firstPaintBudgetMs: z.number().min(0).default(DEFAULTS.firstPaintBudgetMs)
        .description('冷启动首屏扫描预算（毫秒）：先出数，剩余部分由面板自动重试补齐（0 = 与 scanBudgetMs 相同）'),
      firstOfficialWaitMs: z.number().min(0).default(DEFAULTS.firstOfficialWaitMs)
        .description('冷启动最多等官方用量多少毫秒；超时先返回本地数据，官方数据稍后自动补上'),
      scanBudgetMs: z.number().min(0).default(DEFAULTS.scanBudgetMs)
        .description('单次全量扫描的时间预算（毫秒）。会话日志很大时先用已扫到的部分出数；0 表示不限（首次仍会增量缓存，后续刷新只读变动的文件）'),
      historyDays: z.number().min(1).max(365).default(DEFAULTS.historyDays)
        .description('统计窗口（天）：只看这么多天内有写入的会话日志。首次安装也会覆盖整个窗口，否则 30 天视图没有数据'),
      officialOnly: z.boolean().default(DEFAULTS.officialOnly)
        .description('只统计 DeepSeek 官方计费的调用（API Key 路由 deepseek-official 与桌面端账号路由 deepseek-account）；关掉后会额外计入第三方 provider 的 token，但只有官方路由折算金额'),
      skin: z.union([z.const('default'), z.const('glass')]).default(DEFAULTS.skin)
        .description('面板皮肤：default 跟随 DSH 主题；glass 液态玻璃'),
      autoUpdate: z.boolean().default(DEFAULTS.autoUpdate)
        .description('后台静默更新：发现新版本自动升级 profile，下次重启 DSH 生效（会执行 dsh plugin add 命令）'),
      offPeak: fill(DEFAULTS.offPeak).description('空闲时段费率（官方规则：高峰价的一半）'),
      peak: fill(DEFAULTS.peak).description('高峰时段费率（北京时间周一至周五 9-12、14-18）'),
    });
  } catch (error) {
    return null;
  }
}

let schemaPromise = null;
function configSchema() {
  if (!schemaPromise) schemaPromise = loadConfigSchema();
  return schemaPromise;
}

/** 把解析后的设置摊平成 core.mjs 认识的费率形状 */
function ratesFromSettings(value) {
  const rates = {};
  for (const key of Object.keys(PRICE_TIERS)) {
    const family = key.startsWith('deepseek-v4-pro') ? 'deepseek-v4-pro' : 'deepseek-flash';
    const off = value?.offPeak?.[family];
    const peak = value?.peak?.[family];
    if (!off || !peak) { rates[key] = PRICE_TIERS[key]; continue; }
    rates[key] = {
      label: PRICE_TIERS[key].label,
      cacheHit: { offPeak: Number(off.cacheHit), peak: Number(peak.cacheHit) },
      cacheMiss: { offPeak: Number(off.cacheMiss), peak: Number(peak.cacheMiss) },
      output: { offPeak: Number(off.output), peak: Number(peak.output) },
    };
  }
  return rates;
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  });
  response.end(JSON.stringify(payload));
}

function queryOf(request) {
  try {
    return new URL(request.url ?? '', 'http://localhost').searchParams;
  } catch {
    return new URLSearchParams();
  }
}


/**
 * 解析会话日志根目录，尽量与整个 harness 用同一个「家目录」规则。
 * 优先用官方库 @deepseek-ai/dsh-home-paths（显式配置 > $DSH_HOME > ~/.dsh，
 * 空白环境变量视为未设置，支持 ~ 展开）；解析不到时退回等价实现，保持零依赖可用。
 * @param {object} config 组合配置（可用 config.sessionsRoot 直接指定）
 * @returns {Promise<string>}
 */
export async function resolveSessionsRoot(config = {}) {
  if (config.sessionsRoot) return config.sessionsRoot;
  try {
    const official = await import('@deepseek-ai/dsh-home-paths');
    if (typeof official?.dshHomePath === 'function') return official.dshHomePath('sessions');
    if (typeof official?.resolveDshHome === 'function') return join(official.resolveDshHome(), 'sessions');
  } catch {
    /* 老版本 DSH 或未安装该库：用下面的等价实现 */
  }
  const raw = process.env.DSH_HOME;
  const home = raw && raw.trim() ? raw.trim() : join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh');
  return join(home, 'sessions');
}

/**
 * 插件主体。
 * @param {object} ctx Cordis 上下文
 * @param {object} config 组合配置（cordis.patch.yml 的 config，已过 schema）
 */
export async function apply(ctx, config = {}) {
  const logger = typeof ctx.logger === 'function' ? ctx.logger(SHORT_NAME) : ctx.logger;
  const sessionsRoot = await resolveSessionsRoot(config);

  // ---- 设置：可选服务。用 ctx.inject 作为优雅降级边界——
  //      服务缺席时回调永不执行，插件仍以组合配置 + 内置默认值工作。
  let scope = null;
  let settingsService = null;
  const settings = () => ({
    ...DEFAULTS,
    ...(config && typeof config === 'object' ? config : {}),
    ...(scope?.get?.() ?? {}),
  });
  ctx.inject(['settings'], (sctx) => {
    configSchema().then((Schema) => {
      if (!Schema) return;
      try {
        // watch 在 register 返回的 scope 上，不在 settings 服务上
        scope = sctx.settings.register(SHORT_NAME, Schema, { base: config });
        settingsService = sctx.settings;
        sctx.effect(() => scope.watch(() => {
          cache = { at: 0, value: null, computing: null }; // 改了费率/预算立刻重算
        }), 'token-meter-panel: settings watch');
      } catch (error) {
        logger?.warn?.(`settings namespace unavailable: ${error?.message ?? error}`);
      }
    });
  });

  // ---- 聚合缓存 ----
  let cache = { at: 0, value: null, computing: null };
  // 逐文件的增量缓存：跨次刷新保留，未变动的日志文件直接复用上次的聚合贡献，
  // 只重新解压/解析变动过的文件（工作机上全量重扫曾要 70 秒，现在是毫秒级）。
  const fileCache = new Map();
  function summary({ force = false } = {}) {
    const now = Date.now();
    if (!force && cache.value && now - cache.at < CACHE_TTL_MS) return Promise.resolve(cache.value);
    if (cache.computing) return cache.computing;
    const cold = !cache.value;
    const task = (async () => {
      const cfg = settings();
      const started = Date.now();
      // 冷启动（进程内还没有任何聚合结果）先按首屏预算出数，别让用户对着转圈等满 scanBudgetMs；
      // 之后每次刷新用完整预算，配合增量缓存几轮内补齐。
      const budgetMs = cold
        ? (Number(cfg.firstPaintBudgetMs) > 0 ? Number(cfg.firstPaintBudgetMs) : (Number(cfg.scanBudgetMs) > 0 ? Number(cfg.scanBudgetMs) : DEFAULTS.scanBudgetMs))
        : (Number(cfg.scanBudgetMs) > 0 ? Number(cfg.scanBudgetMs) : DEFAULTS.scanBudgetMs);
      const value = aggregate(sessionsRoot, {
        rates: ratesFromSettings(cfg),
        includeOtherProviders: cfg.officialOnly === false,
        // 硬时间预算：会话日志很大时（工作电脑曾要 70 秒）最多扫这么久，先用已扫到的部分出数；
        // 配合增量缓存，后续刷新会接着往窗口深处扫，几轮内补齐，所以首屏不必等全量。
        budgetMs,
        // 统计窗口：首次安装也按 historyDays 天出数（只看窗口内有写入的文件）
        sinceMs: Date.now() - (Number(cfg.historyDays) > 0 ? Number(cfg.historyDays) : 30) * 86400000,
        cache: fileCache,
      });
      value.elapsedMs = Date.now() - started;
      value.today = dayKeyOf(Date.now());
      value.peakNow = isPeakHour(Date.now());
      value.pricing = { source: PRICING_SOURCE, fetchedAt: PRICING_FETCHED_AT };
      value.sessionsRoot = sessionsRoot;
      // 官方数据：**在同一个响应里带回**（现在实测取数只要 ~325ms，等得起）。
      // 之前做成"后台补齐 + 客户端轮询"会因为缓存时序对不上，面板长时间停在「正在获取」。
      const offStart = Date.now();
      value.official = await officialForSummary({
        waitMs: cold
          ? (Number(cfg.firstOfficialWaitMs) >= 0 ? Number(cfg.firstOfficialWaitMs) : DEFAULTS.firstOfficialWaitMs)
          : OFFICIAL_FETCH_TIMEOUT_MS,
      });
      value.timings = { cold, budgetMs, scanMs: value.elapsedMs, officialMs: Date.now() - offStart };
      // 官方用量可用时，天/时维度直接采用官方数据（与平台用量页同源）；按会话明细仍来自本地日志
      if (value.official?.ok && value.official.days) {
        const o = value.official;
        const localDays = value.days; // 本地聚合结果：含「峰/谷分档」的 token 与金额
        const officialDays = {};
        for (const [date, d] of Object.entries(o.days)) {
          const inTok = d.hit + d.miss;
          officialDays[date] = {
            miss: d.miss, hit: d.hit, out: d.out, cacheWrite: 0, reasoning: 0,
            calls: d.requests, cny: d.cny, peakCalls: 0, unpricedCalls: 0,
            hitRate: inTok > 0 ? Number(((100 * d.hit) / inTok).toFixed(1)) : null,
            byHour: date === o.todayKey ? o.byHour : new Array(24).fill(0),
            // 中栏要「峰/谷分开算再汇总」：分档数据来自本地日志（官方接口没有这个维度）
            tier: localDays?.[date]?.tier,
          };
        }
        value.days = officialDays;
        value.calls = o.requests;
        value.unpricedCalls = 0;
        value.meterSource = 'official';
      } else {
        value.meterSource = 'local';
      }
      value.billingUrl = PLATFORM_BILLING_URL;
      // 版本 / 协议 / 更新提示（不阻塞首屏，缓存 6 小时，后台刷新）
      value.plugin = {
        name,
        version: PKG.version,
        license: PLUGIN_LICENSE,
        repo: REPO_URL,
        update: updateInfo.payload
          ? {
            ...updateInfo.payload,
            running: autoUpdateState.running,
            applied: autoUpdateState.done === updateInfo.payload.latest,
            error: autoUpdateState.error,
          }
          : null,
      };
      if (!updateInfo.payload || Date.now() - updateInfo.at >= UPDATE_TTL_MS) {
        checkUpdate()
          .then((info) => {
            // 后台静默更新：插件跑满 60 秒后才动手（避免和启动抢资源），且只做一次
            if (info?.hasUpdate && settings().autoUpdate !== false) {
              setTimeout(() => {
                if (Date.now() - mountedAt >= 60000) runBackgroundUpdate(info.latest);
              }, 60000);
            }
          })
          .catch(() => { /* 查不到就不提示 */ });
      }
      value.config = {
        dailyBudget: Number(cfg.dailyBudget) || 0,
        lowBalanceAlert: Number.isFinite(Number(cfg.lowBalanceAlert)) ? Number(cfg.lowBalanceAlert) : DEFAULTS.lowBalanceAlert,
        alertAtPercent: Number(cfg.alertAtPercent) || 80,
        showBalance: cfg.showBalance !== false,
        showOfficial: cfg.showOfficial !== false,
        platformTokenEnv: cfg.platformTokenEnv || 'DEEPSEEK_PLATFORM_TOKEN',
        refreshSeconds: Number(cfg.refreshSeconds) || 0,
        officialOnly: cfg.officialOnly !== false,
        skin: cfg.skin === 'glass' ? 'glass' : 'default',
        rates: cfg.offPeak ? { offPeak: cfg.offPeak, peak: cfg.peak } : null,
      };
      cache = { at: Date.now(), value, computing: null };
      return value;
    })();
    cache.computing = task.catch((error) => {
      cache.computing = null;
      throw error;
    });
    return cache.computing;
  }

  // ---- 余额 ----
  // 两条路径，按顺序尝试：
  //   1) 桌面端账号登录（Desktop 默认形态）：用官方 `deepseekAccount` 服务，
  //      账号 token 走 platform 的 /api/v0/users/get_user_summary，**不需要 API Key**
  //   2) 回退：API Key → https://api.deepseek.com/user/balance
  // 之前只实现了第 2 条，于是用账号登录的用户永远只看到「未配置凭据 DEEPSEEK_API_KEY」。
  let balance = { at: 0, payload: null };

  /** 官方平台要求的调用方元数据（版本 / 语言 / UTC 偏移秒），决定 x-client-* 请求头 */
  function accountClientMetadata(locale) {
    return {
      version: PKG.version,
      locale: typeof locale === 'string' && locale.includes('-') ? locale : 'zh-CN',
      timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
    };
  }

  /** 金额是十进制字符串，直接 Number 相加会出 0.30000000000000004，按最长小数位收敛 */
  function addAmounts(...values) {
    const scale = Math.min(8, Math.max(0, ...values.map((v) => (String(v ?? '0').split('.')[1] ?? '').length)));
    const sum = values.reduce((a, v) => a + Number(v ?? 0), 0);
    return Number.isFinite(sum) ? sum.toFixed(scale) : '0';
  }

  /**
   * 把官方账号钱包映射成 api.deepseek.com/user/balance 的同款形状，
   * 这样浏览器半侧（以及任何既有调用方）不需要为新数据源加分支。
   * normal_wallets = 充值余额，bonus_wallets = 赠送余额。
   */
  function walletPayload(wallets, bonusWallets) {
    const pick = (list, currency) => (list ?? []).find((w) => w?.currency === currency)?.balance;
    const currencies = [...new Set([...(wallets ?? []), ...(bonusWallets ?? [])].map((w) => w?.currency).filter(Boolean))];
    const order = ['CNY', 'USD'];
    currencies.sort((a, b) => (order.indexOf(a) + 1 || 9) - (order.indexOf(b) + 1 || 9));
    const balance_infos = currencies.map((currency) => {
      const toppedUp = pick(wallets, currency) ?? '0';
      const granted = pick(bonusWallets, currency) ?? '0';
      return {
        currency,
        total_balance: addAmounts(toppedUp, granted),
        granted_balance: granted,
        topped_up_balance: toppedUp,
      };
    });
    return { is_available: balance_infos.length > 0, balance_infos };
  }

  /**
   * 账号会话里的**累计消费**。官方服务（@deepseek-ai/dsh-deepseek-account-platform）的
   * getBalance 只投影了钱包，而 /api/v0/users/get_user_summary 同一个响应里还带 total_costs；
   * 这里用同一把账号会话 token 自己取一次 —— 走账号授权，**不需要浏览器登录**。
   * 失败/无授权就当作没有，绝不影响余额。
   */
  async function fetchAccountTotalCosts(account) {
    try {
      const session = await account?.getPlatformSession?.();
      if (!session?.token) return null;
      const res = await fetch(`${session.origin || 'https://platform.deepseek.com'}/api/v0/users/get_user_summary`, {
        headers: {
          ...(session.requestHeaders ?? {}),
          'x-dsh-auth-token': session.token,
          accept: 'application/json',
        },
      });
      if (!res.ok) return null;
      const rows = (await res.json())?.data?.biz_data?.total_costs;
      if (!Array.isArray(rows)) return null;
      const clean = rows
        .filter((row) => row && row.currency != null && row.amount != null)
        .map((row) => ({ currency: String(row.currency), amount: String(row.amount) }));
      return clean.length ? clean : null;
    } catch (error) {
      logger?.debug?.(`account total costs failed: ${error?.message ?? error}`);
      return null;
    }
  }

  async function fetchBalance({ force = false, locale } = {}) {
    const cfg = settings();
    if (cfg.showBalance === false) return { supported: false, reason: 'disabled' };
    const now = Date.now();
    if (!force && balance.payload && now - balance.at < BALANCE_TTL_MS) return balance.payload;

    // ---- 1) 官方账号服务（桌面端登录用户） ----
    const account = ctx.get?.('deepseekAccount');
    if (account?.getBalance) {
      try {
        const result = await account.getBalance(accountClientMetadata(locale));
        if (result?.status === 'ready') {
          const payload = { supported: true, ok: true, source: 'account', ...walletPayload(result.value, result.bonusWallets) };
          const totalCosts = await fetchAccountTotalCosts(account);
          if (totalCosts) payload.total_costs = totalCosts;
          balance = { at: now, payload };
          return payload;
        }
        if (result?.status === 'failed') {
          const payload = { supported: true, ok: false, source: 'account', error: '平台余额接口返回失败（账号登录态）' };
          balance = { at: now, payload };
          return payload;
        }
        // result === null：没有账号授权（未登录 / 刚被平台吊销）→ 继续看 API Key
      } catch (error) {
        logger?.warn?.(`account balance failed: ${error?.message ?? error}`);
      }
    }

    // ---- 2) API Key 回退 ----
    const ref = cfg.apiKeyEnv || 'DEEPSEEK_API_KEY';
    // ctx.get 对未提供的服务返回 undefined，不抛错；provider 可能晚于本插件激活，所以惰性取
    const credentials = ctx.get?.('credentials');
    let key;
    if (credentials?.resolve) {
      try {
        key = (await credentials.resolve(ref))?.value;
      } catch (error) {
        const payload = { supported: true, ok: false, source: 'apikey', ref, error: `凭据读取失败：${error?.message ?? error}` };
        balance = { at: now, payload };
        return payload;
      }
    } else {
      key = process.env[ref];
    }
    if (!key) {
      const payload = {
        supported: true, ok: false, source: 'apikey', ref,
        error: account?.getBalance ? `账号未登录，且未配置凭据 ${ref}` : `未配置凭据 ${ref}`,
      };
      balance = { at: now, payload };
      return payload;
    }
    try {
      const response = await fetch(BALANCE_URL, {
        headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) {
        const payload = { supported: true, ok: false, source: 'apikey', ref, error: `官方接口返回 HTTP ${response.status}` };
        balance = { at: now, payload };
        return payload;
      }
      const body = await response.json();
      const payload = { supported: true, ok: true, source: 'apikey', ref, ...body };
      balance = { at: now, payload };
      return payload;
    } catch (error) {
      const payload = { supported: true, ok: false, source: 'apikey', ref, error: `请求失败：${error?.message ?? error}` };
      balance = { at: now, payload };
      return payload;
    }
  }

  // ---- 官方用量（Platform 私有端点，需 userToken；失败只影响这一个数字） ----
  let official = { at: 0, payload: null, inflight: null };

  /**
   * 取官方数据：5 分钟缓存；并发请求共用同一次取数（inflight）；
   * 套 25 秒硬超时护栏，保证**一定**返回终态，绝不挂起。
   */
  async function officialForSummary({ waitMs = OFFICIAL_FETCH_TIMEOUT_MS } = {}) {
    const now = Date.now();
    const ttl = official.payload?.ok ? USAGE_TTL_MS : FAILED_RETRY_MS;
    if (official.payload && now - official.at < ttl) return official.payload;
    if (!official.inflight) {
      const started = Date.now();
      logger?.info?.('official usage: fetch start');
      const guard = new Promise((resolve) => {
        setTimeout(() => resolve({ ok: false, reason: 'timeout', error: `取数超过 ${OFFICIAL_FETCH_TIMEOUT_MS / 1000} 秒` }), OFFICIAL_FETCH_TIMEOUT_MS);
      });
      official.inflight = Promise.race([fetchOfficial(), guard])
        .then((payload) => {
          const settled = payload ?? { ok: false, reason: 'no-result' };
          official = { at: Date.now(), payload: settled, inflight: null };
          logger?.info?.(`official usage: ${settled.ok ? 'ok' : `fail(${settled.reason})`} in ${Date.now() - started}ms`);
          return settled;
        })
        .catch((error) => {
          const settled = { ok: false, reason: 'request-failed', error: `${error?.message ?? error}` };
          official = { at: Date.now(), payload: settled, inflight: null };
          logger?.warn?.(`official usage failed: ${error?.message ?? error}`);
          return settled;
        });
    }
    // 冷启动只等一小段：超时返回 loading（不写缓存），inflight 继续在后台取，客户端重试即可拿到
    if (waitMs > 0 && waitMs < OFFICIAL_FETCH_TIMEOUT_MS) {
      return Promise.race([
        official.inflight,
        new Promise((resolve) => setTimeout(
          () => resolve({ ok: false, reason: 'loading', error: `首屏只等 ${waitMs}ms，官方数据后台继续取` }),
          waitMs,
        )),
      ]);
    }
    return official.inflight;
  }

  async function fetchOfficial({ force = false } = {}) {
    const cfg = settings();
    if (cfg.showOfficial === false) return { ok: false, reason: 'disabled' };
    const now = Date.now();
    if (!force && official.payload && now - official.at < USAGE_TTL_MS) return official.payload;
    const ref = cfg.platformTokenEnv || 'DEEPSEEK_PLATFORM_TOKEN';
    const credentials = ctx.get?.('credentials');
    let token;
    let autoToken = false;
    if (credentials?.resolve) {
      try {
        token = (await credentials.resolve(ref))?.value;
      } catch (error) {
        const payload = { ok: false, ref, reason: 'credential-error', error: `${error?.message ?? error}` };
        official = { at: now, payload };
        return payload;
      }
    } else {
      token = process.env[ref];
    }
    // ---- 1) 账号会话（桌面端已登录，免网页登录）----
    let accountError = null;
    try {
      const account = ctx.get?.('deepseekAccount') ?? ctx.deepseekAccount;
      const session = await account?.getPlatformSession?.();
      if (session?.token) {
        const meta = accountClientMetadata();
        const result = await fetchOfficialUsage({
          kind: 'account',
          token: session.token,
          deploymentHeaders: session.requestHeaders ?? {},
          platform: process.platform === 'win32' ? 'desktop-win' : process.platform === 'darwin' ? 'desktop-mac' : 'web',
          version: meta.version,
          locale: 'zh_CN',
          timezoneOffsetSeconds: TZ_OFFSET_SEC,
        }, now);
        const payload = {
          ok: true,
          ref,
          auto: true,
          auth: 'account',
          source: 'platform.deepseek.com/api/v0/usage/by_api_key',
          fetchedAt: Date.now(),
          ...result,
        };
        official = { at: now, payload };
        return payload;
      }
    } catch (error) {
      accountError = `${error?.message ?? error}`;
      logger?.warn?.(`account session usage failed: ${accountError}`);
    }

    if (!token) {
      // 零配置：直接读浏览器登录态（Edge/Chrome 的 Local Storage），用户无需复制粘贴
      try {
        token = await readTokenFromBrowser();
        if (token) autoToken = true;
      } catch (error) {
        logger?.warn?.(`browser session read failed: ${error?.message ?? error}`);
      }
    }
    if (!token) {
      // 区分「装过 Chromium 系浏览器但没登录平台」与「这台机器上根本没有可读的浏览器配置」：
      // 前者值得提示去登录，后者让用户白跑一趟网页没有意义（面板会改写文案、也不给按钮）。
      let hasBrowser = false;
      try {
        const { findStorageRoots } = await import('../src/chrome-storage.mjs');
        hasBrowser = (findStorageRoots() ?? []).length > 0;
      } catch {
        hasBrowser = true; // 探测失败就按「有浏览器」处理，保持原文案
      }
      const payload = { ok: false, ref, reason: hasBrowser ? 'no-credential' : 'no-browser', ...(accountError ? { accountError } : {}) };
      official = { at: now, payload };
      return payload;
    }
    try {
      const result = await fetchOfficialUsage(token, now);
      const payload = {
        ok: true,
        ref,
        auto: autoToken,
        auth: 'web',
        source: 'platform.deepseek.com/api/v0/usage/by_api_key',
        fetchedAt: Date.now(),
        ...result,
      };
      official = { at: now, payload };
      return payload;
    } catch (error) {
      const payload = { ok: false, ref, reason: 'request-failed', error: `${error?.message ?? error}` };
      official = { at: now, payload };
      logger?.warn?.(`official usage unavailable: ${error?.message ?? error}`);
      return payload;
    }
  }

  // ---- 后台静默更新 ----
  // 只允许一条白名单命令：dsh plugin --profile <本 profile> add github:olimc2016/dsh-token-meter-panel#v<版本>
  // 不接受任何外部输入拼接；升级只改 profile 里的依赖，**下次重启 DSH 才生效**（插件是启动时加载的）。
  // 绝不在启动阶段执行：只在插件运行满 60 秒后、由「发现新版本」触发，且每个版本只做一次。
  /**
   * 找一条真能跑起来的 CLI 调用方式。
   * 桌面端（Electron）进程的 PATH 只有 /usr/bin:/bin:/usr/sbin:/sbin，用户 shell 里的
   * `dsh` 不在其中，直接 spawn('dsh') 只会 ENOENT；所以先认桌面端自带的 CLI 入口
   * （与 DSH 自己的 runtime/cli/bin/dsh 同一入口、同一环境变量），最后才回退 PATH 上的 dsh。
   * @returns {{command:string, args:string[], env:object, kind:string}}
   */
  function resolveUpdateCommand(profile, spec) {
    const nodeExec = process.env.DSH_DESKTOP_NODE_EXECUTABLE || process.execPath;
    const rel = join('dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
    const base = dirname(nodeExec);
    // macOS: Contents/MacOS/<exe> → Contents/Resources；Windows/Linux: <install>/<exe> → <install>/resources
    const resourceDirs = [join(base, '..', 'Resources'), join(base, 'resources'), join(base, '..', 'resources')];
    let cli;
    for (const dir of resourceDirs) {
      const archive = join(dir, 'app.asar');
      const unpackedApp = join(dir, 'app');
      const unpackedAsar = join(dir, 'app.asar.unpacked');
      try {
        // 注意：asar **内部**的路径用普通 fs 看不见（要靠 Electron 的 asar 支持），所以这里
        // 判断的是归档文件本身在不在；DSH 进程内能直接执行 asar 里的入口，官方的
        // runtime/cli/bin/dsh 就是这么调的（ELECTRON_RUN_AS_NODE + --expose-internals）。
        if (!cli && existsSync(archive)) cli = join(archive, rel);
        if (!cli && existsSync(unpackedApp)) cli = join(unpackedApp, rel);
        if (!cli && existsSync(join(unpackedAsar, 'dsh'))) cli = join(unpackedAsar, rel);
      } catch {
        /* 权限/IO 异常按「找不到」处理 */
      }
      if (cli) break;
    }
    if (cli) {
      return {
        kind: 'desktop-cli',
        command: nodeExec,
        args: ['--expose-internals', cli, 'plugin', '--profile', profile, 'add', spec],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_DESKTOP_NODE_EXECUTABLE: nodeExec },
      };
    }
    return {
      kind: 'path-dsh',
      command: 'dsh',
      args: ['plugin', '--profile', profile, 'add', spec],
      env: process.env,
    };
  }

  const mountedAt = Date.now();
  let autoUpdateState = { running: false, done: null, error: null };
  function runBackgroundUpdate(tag) {
    if (!/^\d+\.\d+\.\d+$/.test(tag)) return; // 版本号必须形如 1.2.3，杜绝命令注入
    if (autoUpdateState.running || autoUpdateState.done === tag) return;
    autoUpdateState = { running: true, done: null, error: null };
    const profile = process.env.DSH_PROFILE || config.profile || 'desktop';
    const spec = updateSpec(tag);
    const { command, args, env, kind } = resolveUpdateCommand(profile, spec);
    logger?.info?.(`auto update: start ${spec} (profile=${profile}, via=${kind})`);
    let child;
    try {
      child = spawn(command, args, {
        stdio: 'ignore', env, windowsHide: true,
        // 回退到 PATH 上的 dsh 时，Windows 需要 shell 才能执行 dsh.cmd
        shell: kind === 'path-dsh' && process.platform === 'win32',
      });
    } catch (error) {
      autoUpdateState = { running: false, done: null, error: `${error?.message ?? error}` };
      logger?.warn?.(`auto update spawn failed: ${error?.message ?? error}`);
      return;
    }
    child.on('error', (error) => {
      autoUpdateState = { running: false, done: null, error: `${error?.message ?? error}` };
      logger?.warn?.(`auto update error: ${error?.message ?? error}`);
    });
    child.on('exit', (code) => {
      if (code === 0) {
        autoUpdateState = { running: false, done: tag, error: null };
        logger?.info?.(`auto update: ok → v${tag}（重启 DSH 后生效）`);
      } else {
        autoUpdateState = { running: false, done: null, error: `dsh 退出码 ${code}（可能缺 pnpm）` };
        logger?.warn?.(`auto update failed: exit ${code}`);
      }
    });
  }

  // ---- 版本更新检查（只查 Release，不下载不安装；失败静默） ----
  let updateInfo = { at: 0, payload: null };
  async function checkUpdate({ force = false } = {}) {
    const now = Date.now();
    if (!force && updateInfo.payload && now - updateInfo.at < UPDATE_TTL_MS) return updateInfo.payload;
    try {
      const latest = await fetchLatestRelease();
      const payload = {
        current: PKG.version,
        latest: latest.tag,
        hasUpdate: Boolean(latest.tag) && compareVersion(latest.tag, PKG.version) > 0,
        url: latest.url,
        checkedAt: now,
        // 用户可以直接复制这条命令升级（改 profile 需要 pnpm + 重启，所以不替用户执行）
        command: `dsh plugin --profile ${process.env.DSH_PROFILE || config.profile || 'desktop'} add ${updateSpec(latest.tag)}`,
      };
      updateInfo = { at: now, payload };
      return payload;
    } catch (error) {
      logger?.warn?.(`update check failed: ${error?.message ?? error}`);
      updateInfo = { at: now, payload: updateInfo.payload };
      return updateInfo.payload;
    }
  }

  // ---- 路由准入：webServer 自身不做鉴权，复用 connection 的 Host/Origin 围栏 + 浏览器认证 ----
  const guarded = (handler) => async (request, response) => {
    const connection = ctx.get?.('connection');
    let rejection;
    try {
      rejection = connection?.requestRejection?.(request);
    } catch {
      rejection = undefined;
    }
    if (rejection !== undefined) {
      response.writeHead(rejection);
      response.end();
      return;
    }
    return handler(request, response);
  };

  // ---- 「先做后清」：建立逻辑与清理都挂在同一个 effect 上，注册中途失败也不会泄漏 ----
  ctx.effect(() => {
    const disposers = [
      ctx.webServer.register({
        kind: 'exact',
        path: `${ROUTE_BASE}/summary`,
        handler: guarded(async (request, response) => {
          if (request.method !== 'GET') {
            response.writeHead(405, { allow: 'GET' });
            response.end();
            return;
          }
          try {
            const force = queryOf(request).get('refresh') === '1';
            sendJson(response, 200, { ok: true, data: await summary({ force }) });
          } catch (error) {
            logger?.warn?.(`summary failed: ${error?.stack ?? error}`);
            sendJson(response, 500, { ok: false, error: String(error?.message ?? error) });
          }
        }),
      }),
      ctx.webServer.register({
        kind: 'exact',
        path: `${ROUTE_BASE}/balance`,
        handler: guarded(async (request, response) => {
          if (request.method !== 'GET') {
            response.writeHead(405, { allow: 'GET' });
            response.end();
            return;
          }
          try {
            const query = queryOf(request);
            const force = query.get('refresh') === '1';
            // locale 只影响官方平台 x-client-locale（服务端文案语言），缺省按 zh-CN
            sendJson(response, 200, { ok: true, data: await fetchBalance({ force, locale: query.get('locale') ?? undefined }) });
          } catch (error) {
            sendJson(response, 200, { ok: true, data: { supported: true, ok: false, error: String(error?.message ?? error) } });
          }
        }),
      }),
      // 自检路由：安装后用它可以确认宿主半侧真的活着
      // 面板内改设置：POST {dailyBudget?, lowBalanceAlert?} → 写回 DSH 设置（省得用户去翻设置页）
      ctx.webServer.register({
        kind: 'exact',
        path: `${ROUTE_BASE}/settings`,
        handler: guarded(async (request, response) => {
          if (request.method !== 'POST') {
            response.writeHead(405, { allow: 'POST' });
            response.end();
            return;
          }
          try {
            let raw = '';
            if (typeof request.on === 'function') {
              await new Promise((resolve, reject) => {
                request.on('data', (chunk) => { raw += chunk; if (raw.length > 4096) reject(new Error('请求体过大')); });
                request.on('end', resolve);
                request.on('error', reject);
              });
            }
            const body = raw ? JSON.parse(raw) : {};
            const patch = {};
            for (const key of ['dailyBudget', 'lowBalanceAlert']) {
              if (body?.[key] === undefined) continue;
              const value = Number(body[key]);
              if (!Number.isFinite(value) || value < 0) throw new Error(`${key} 需要非负数字`);
              patch[key] = value;
            }
            if (!Object.keys(patch).length) throw new Error('没有可更新的字段');
            if (typeof scope?.update === 'function') await scope.update(patch);
            else if (typeof settingsService?.update === 'function') await settingsService.update(SHORT_NAME, patch);
            else throw new Error('当前环境不支持写入设置');
            cache = { at: 0, value: null, computing: null };
            sendJson(response, 200, { ok: true, data: { ...(typeof scope?.get === 'function' ? scope.get() : {}), ...patch } });
          } catch (error) {
            sendJson(response, 400, { ok: false, error: String(error?.message ?? error) });
          }
        }),
      }),
      ctx.webServer.register({
        kind: 'exact',
        path: `${ROUTE_BASE}/health`,
        handler: guarded((request, response) => {
          sendJson(response, 200, {
            ok: true,
            plugin: name,
            version: PKG.version,
            sessionsRoot,
            pricing: { source: PRICING_SOURCE, fetchedAt: PRICING_FETCHED_AT },
            supportedRateKeys: Object.keys(PRICE_TIERS),
            settingsReady: scope !== null,
            settingsService: Boolean(ctx.get?.('settings')),
            credentialsService: Boolean(ctx.get?.('credentials')),
            accountService: Boolean(ctx.get?.('deepseekAccount')),
            // 更新通道自检：desktop-cli 表示能自己调起桌面端 CLI（含解析到的入口路径），
            // path-dsh 表示只能靠 PATH 上的 dsh。两端平台都要能解析出来。
            updateChannel: (() => {
              const resolved = resolveUpdateCommand(
                process.env.DSH_PROFILE || config.profile || 'desktop',
                updateSpec('0.0.0'),
              );
              return { kind: resolved.kind, cli: resolved.kind === 'desktop-cli' ? resolved.args[1] : null };
            })(),
          });
        }),
      }),
    ];
    // 注意：这里**绝对不能**在启动阶段预热 summary ——
    // aggregate() 是同步 CPU 重活（解压 + 扫描全部会话日志），在启动窗口里跑会堵住事件循环，
    // 导致 DSH 的「启动插件服务」调用超时并进入恢复模式（0.4.1~0.5.1 踩过）。
    // 首屏速度改由客户端负责：先渲染 + 读秒，再等 /summary 返回，必要时 1.2s 快速重试。
    return () => {
      for (const dispose of disposers) {
        try { dispose?.(); } catch { /* 卸载期清理失败不应打断取消流程 */ }
      }
    };
  }, 'token-meter-panel: http routes');

  logger?.info?.(`mounted (sessions=${sessionsRoot})`);
}
