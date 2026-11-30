/**
 * fons-core 的公开接口 —— **市场 skill 只能用这里的东西。**
 *
 * 这个文件是一份对外承诺:一旦有第三方照它写了市场 skill,改这里就会弄坏别人的代码。
 * 加东西随意,改签名和删东西要当成破坏性变更。
 *
 * ❗ 边界在哪,以及为什么是这条边界:
 *
 *   市场 skill 干的事   拼这个市场的 calldata · 调它的链下 API · 签它要的名
 *   市场 skill 不干的事 发交易、动票据、碰车道 —— 那些由 agent 调 core 的命令完成
 *
 * 这不是靠这个文件拦住的。**skill 之间没有安全边界** —— agent 私钥是
 * `~/.fons/gpu/` 下的明文文件,任何跑在这台机器上的代码都读得到,不 import 也读得到。
 * 真正兜底的是合约:一张票最多放走 `amount` 枚 `asset`,且只能流向开票时钉死的
 * `market`。第三方市场 skill 最坏能做的是**把你开给它的那张票换成垃圾**,
 * 越不过票面,也送不到别的地址去。所以「给陌生市场开票」本身必须是个谨慎动作。
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { proxyConfigured } from './chain.mjs';

export * as store from './store.mjs';
export { connect, makeChain, useProxyIfConfigured, proxyConfigured, ABI } from './chain.mjs';
export { packed, userOpHash } from './userop.mjs';

// 市场 skill 常用的几个 ethers 工具。从这里拿,市场 skill 就**不用自己装依赖** ——
// 省掉一次 `npm install`,也不会出现两份不同版本的 ethers。
export { getAddress, parseUnits, formatUnits, keccak256, toUtf8Bytes } from 'ethers';

/** 配置里的占位符。市场 skill 用它判断「这条链上线了没」。 */
export const PLACEHOLDER = /^<.*>$/;

export function config() {
  const a = JSON.parse(readFileSync(new URL('./addresses.json', import.meta.url), 'utf8'));
  const E = process.env;
  return {
    chainId: Number(E.FONS_GPU_CHAINID || a.chain.chainId),   // 测试链上覆盖
    explorer: a.chain.explorer,
    rpc: E.FONS_GPU_RPC || a.chain.rpc,
    bundler: E.FONS_GPU_BUNDLER || a.contracts.bundler.url,
    mcp: E.FONS_GPU_MCP || a.contracts.mcp?.url,          // 瘦版 watch 问它；厚版不用
    entryPoint: E.FONS_GPU_ENTRYPOINT || a.contracts.entryPoint.address,
    factory: E.FONS_GPU_FACTORY || a.contracts.factory.address,
    implementation: E.FONS_GPU_IMPL || a.contracts.implementation.address,
    usdt: a.assets.USDT.address,
    // 常驻卖出票的 market 默认指它；地址 2026-11-30 链上核过（WETH() = 已信任的 WBNB）
    pancakeRouter: a.markets?.pancakeRouter?.address,
    standingSell: a.standingSell,
    // ② Aster 的 builder 绑定。❗ 2026-11-30 才发现这几项以前没接出来：aster-approve 读 cfg.asterBuilder
    //    拿到 undefined 就跳过 approveBuilder，只打一行提示 —— 用户没绑到我们名下，官网看不到他的
    //    合约账本、builder 费也收不到。本机 state.builder 一直是 null 就是这个原因。
    asterBuilder: E.FONS_ASTER_BUILDER || a.aster?.builder,
    asterBuilderName: a.aster?.builderName ?? 'fons',
    asterMaxFeeRate: a.aster?.maxFeeRate ?? '0.001',
    asterDepositBridge: a.aster?.depositBridge,
    // 车道数是**天花板，不是工作量**：一条车道只在第一次被用到时才写
    // nonceSequenceNumber[sender][key]（冷 SSTORE 约 2 万 gas），没点亮的零成本。
    // 而 acquire() 永远拿编号最小的空闲车道，所以实际点亮几条 = 历史并发峰值。
    // 把天花板设高不花钱，设低会在峰值时白白排队 —— 所以照设计稿取 16。
    lanes: Number(E.FONS_GPU_LANES || 16),
  };
}

/** 占位符就停 —— skill 里写明了「看到占位符就告诉主人没上线」。 */
export function need(cfg, ...keys) {
  const bad = keys.filter((k) => !cfg[k] || PLACEHOLDER.test(String(cfg[k])));
  if (bad.length) {
    throw new Error(
      `这几项还没填,这个模块在这条链上还没上线:${bad.join(' / ')}\n` +
        `(部署后改 deploy/addresses.json 再跑 build_skills.py;本机临时测试可以用 FONS_GPU_RPC 等环境变量覆盖)`,
    );
  }
  return cfg;
}

// ─────────────────────────── 参数 ───────────────────────────

export function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) out[k] = true;
      else { out[k] = v; i++; }
    } else out._.push(a);
  }
  return out;
}

export const must = (o, k) => {
  if (o[k] === undefined) throw new Error(`缺参数 --${k}`);
  return o[k];
};

// ─────────────────────────── baw ───────────────────────────

/**
 * 调币安 Agentic Wallet 的命令行。
 *
 * ❗ **这是便利路径，不是承重的。** 正式契约是 `claim --sig <签好的>` ——
 * agent 自己装了币安的钱包 skill，让它去签、把签名传回来就行。
 * 下面这段只是省掉那一次来回。**币安哪天改了 CLI 形状，这段坏掉不影响产品**，
 * 别为了维护它去追别人的版本。（2026-11-24 第一次真连上，一次就撞出四处不符。）
 *
 * ❗ 三件 2026-11-24 真连上之后才发现的事（之前这段是照假设写的，一次没跑过）：
 *
 * 1. **所有返回都是 `{success, data}`**，要的东西在 `data` 里。原来直接读顶层，全是 undefined。
 * 2. **baw 不认 `HTTPS_PROXY`**（它是 node CLI，和我们自己踩过的坑一样）。报错是
 *    `DNS_RESOLVE_FAILED: Host not found (www.binance.com)` —— **看着像断网，其实是代理没接上**。
 *    要在它启动前用 `NODE_OPTIONS=--require` 注入，而且 **undici 和 http/https 两条路都要装**，
 *    只装一条不够（实测）。`FONS_BAW_PRELOAD` 指到那个预加载文件。
 * 3. `success: false` 时不会抛，要自己看。
 */
export function baw(...a) {
  const env = { ...process.env };
  // ❗ baw 不读 HTTPS_PROXY —— 不垫的话在要代理的网络里直接
  //    `[50001004] Host not found (www.binance.com)`，错误里看不出是代理。
  //    默认用随包的 baw-proxy.cjs；FONS_BAW_PRELOAD 可以换成自己的。
  const preload = process.env.FONS_BAW_PRELOAD
    ?? (proxyConfigured() ? new URL('./baw-proxy.cjs', import.meta.url).pathname : '');
  if (preload) {
    env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --require ${preload}`.trim();
  }
  let out;
  try {
    out = JSON.parse(execFileSync('baw', [...a, '--json'], { encoding: 'utf8', env }));
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error('找不到 baw —— 币安 Agentic Wallet 的命令行没装上。');
    throw new Error(`baw ${a[0]} 失败:${String(e.stderr || e.message).trim()}`);
  }
  if (out && out.success === false) {
    const err = out.error ?? {};
    throw new Error(`baw ${a.join(' ')} 失败:${err.name ?? ''} ${err.message ?? JSON.stringify(out)}`.trim());
  }
  return out.data ?? out;
}

/**
 * 把 baw 返回的签名拼成标准 65 字节。
 *
 * 它返回的是 `{signature: '363c…ae48', signatureRecovery: '01'}` —— **分开两个字段、都不带 0x**。
 * signature 是 r+s（64 字节），recovery 是 0/1。合约里 `Sig.recoverRaw` 只认 v ∈ {27,28}，
 * 所以要 +27。直接把 `signature` 当完整签名用会得到 64 字节 → `BadSignature`。
 */
export function joinBawSig(r) {
  const raw = String(r.signature ?? '').replace(/^0x/, '');
  if (raw.length === 130) return '0x' + raw;              // 已经是 65 字节
  if (raw.length !== 128) throw new Error(`baw 签名长度不对(${raw.length / 2} 字节):${JSON.stringify(r)}`);
  const rec = Number(r.signatureRecovery);
  if (!Number.isInteger(rec) || rec < 0 || rec > 1) throw new Error(`signatureRecovery 不对:${r.signatureRecovery}`);
  return '0x' + raw + (27 + rec).toString(16).padStart(2, '0');
}

/** 这个币安链 ID 对应的地址。`wallet address` 返回的是**一串按链分的**，不是单个地址。 */
export function bawAddress(binanceChainId) {
  const list = baw('wallet', 'address').addresses ?? [];
  const hit = list.find((x) => String(x.binanceChainId) === String(binanceChainId));
  if (!hit) throw new Error(`Agentic Wallet 里没有链 ${binanceChainId} 的地址（有的是：${list.map((x) => x.binanceChainId).join(', ')}）`);
  return hit.address;
}

// ──────────────────── 调度器的装配与落盘 ────────────────────
