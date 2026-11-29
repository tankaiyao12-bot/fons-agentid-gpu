/**
 * Chain 端口的真实实现:节点 RPC + 我们自己的 bundler。
 *
 * 调度器核心(core/)对这一层一无所知 —— 承重的那几条规矩在那边,
 * 这边只负责把它们翻译成网络调用。所以核心能在不连网的情况下跑测试。
 */
import { JsonRpcProvider, Contract, Interface, Network, FetchRequest } from 'ethers';
import { packed, userOpHash, sign, toRpc } from './userop.mjs';

/**
 * 走代理的网络。
 *
 * node 自己**不认** HTTPS_PROXY / https_proxy 这些环境变量(curl 认,所以很容易误判成
 * 「网断了」—— 实际是 node 的 DNS 根本出不去)。受限网络下的用户机器上这是常态,
 * 所以这里显式接一下,让 RPC 和 bundler 两条路都走同一个出口。
 */
const PROXY = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy || '';
let proxied = false;

export const proxyConfigured = () => !!PROXY;

export async function useProxyIfConfigured(log = () => {}) {
  if (!PROXY || proxied) return PROXY;
  // ❗ 两条路要分别接，接一条等于没接：
  //    ① ethers 走它自己的 FetchRequest
  //    ② Aster / ipify 这些走 node 的**全局 fetch**（undici）
  //    只接 ① 的话，所有 aster-* 命令在代理环境里一律 `fetch failed`，
  //    而日志还会打印「走代理」—— 看着像接上了（2026-11-26 踩过）。
  try {
    const { HttpsProxyAgent } = await import('https-proxy-agent');
    const agent = new HttpsProxyAgent(PROXY);
    FetchRequest.registerGetUrl(FetchRequest.createGetUrlFunc({ agent }));
  } catch (e) {
    log('ethers 的代理接不上,那条按直连走', { err: String(e.message ?? e) });
  }
  let global_ok = false;
  try {
    const { setGlobalDispatcher, ProxyAgent } = await import('undici');
    setGlobalDispatcher(new ProxyAgent(PROXY));
    global_ok = true;
  } catch (e) {
    log('全局 fetch 的代理接不上 —— aster-* 命令可能连不上', { err: String(e.message ?? e) });
  }
  proxied = true;
  log('走代理', { via: PROXY.replace(/\/\/.*@/, '//***@'), 全局fetch: global_ok });
  return PROXY;
}

export const ABI = {
  account: [
    'function available(address asset) view returns (uint256)',
    'function feeTo() view returns (address)',
    'function tradeFeeBps() view returns (uint16)',
    'function drawFeeBps() view returns (uint16)',
    'function notes(bytes32 id) view returns (address market, address asset, uint128 amount, uint128 netOut, uint48 expiry, uint32 epoch, bool closed, bool requireReturn, bytes32 dataHash)',
    'function reserved(uint32 epoch, address asset) view returns (uint256)',
    'function epoch() view returns (uint32)',
    'function owner() view returns (address)',
    'function agentKey() view returns (address)',
    'function agentIdEoa() view returns (address)',
    'function agentId() view returns (string)',
    'function parked(bytes32 noteId) view returns (uint256)',
    'function parkedAsset(address asset) view returns (uint256)',
    'function sweepable(address asset, address from) view returns (uint256)',
    'event NoteIssued(bytes32 indexed noteId, address indexed market, address indexed asset, uint128 amount, uint48 expiry, uint32 epoch, bool requireReturn, bytes32 dataHash)',
    'event NoteSpent(bytes32 indexed noteId, address indexed market, uint128 netOutBefore, uint128 netOutAfter)',
    'event NoteClosed(bytes32 indexed noteId, uint128 released, bytes1 reason)',
    'event Swept(address indexed asset, address indexed from, uint256 amount)',
    'event Parked(bytes32 indexed noteId, address indexed asset, uint256 amount, uint256 noteTotal)',
    'event Released(bytes32 indexed noteId, address indexed asset, uint256 amount)',
    'event SoldInto(bytes32 indexed noteId, address indexed sellAsset, uint256 sold, uint256 back, uint128 netOutBefore, uint128 netOutAfter)',
  ],
  factory: [
    'function addressOf(address agentKey, address agentIdEoa, string agentId) view returns (address)',
    'function claimDigest(address account, string agentId, uint256 deadline) view returns (bytes32)',
    'function implementation() view returns (address)',
  ],
  entryPoint: [
    'function getNonce(address sender, uint192 key) view returns (uint256)',
    'function balanceOf(address account) view returns (uint256)',
    'function getUserOpHash((address,uint256,bytes,bytes,bytes32,uint256,bytes32,bytes,bytes)) view returns (bytes32)',
  ],
  erc20: [
    'function balanceOf(address) view returns (uint256)',
    'function allowance(address owner, address spender) view returns (uint256)',
    'function decimals() view returns (uint8)',
    'function symbol() view returns (string)',
    'function transfer(address to, uint256 amount) returns (bool)',
  ],
};

/** bundler 的 JSON-RPC。ethers 不认这几个方法,自己发。 */
export class Bundler {
  constructor(url) {
    this.url = url;
    this.id = 0;
  }

  async call(method, params) {
    // 用 ethers 的 FetchRequest 而不是全局 fetch：代理只需要在一个地方接。
    const req = new FetchRequest(this.url);
    // 但本机的 bundler 不能走代理：代理不认 127.0.0.1，会把这条路也带沟里。
    if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(this.url)) {
      req.getUrlFunc = FetchRequest.createGetUrlFunc();
    }
    req.method = 'POST';
    req.setHeader('content-type', 'application/json');
    req.body = JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params });
    const res = await req.send();
    if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`bundler HTTP ${res.statusCode}`);
    const j = JSON.parse(res.bodyText);
    if (j.error) throw new Error(`bundler ${method}: ${j.error.message ?? JSON.stringify(j.error)}`);
    return j.result;
  }
}

/** 没估出来时的兜底。宁可多给一点,被 EntryPoint 退回来,也别因为不够而验不过。 */
const FALLBACK_GAS = {
  callGasLimit: 400_000n,
  verificationGasLimit: 200_000n,
  preVerificationGas: 80_000n,
};

/**
 * @param {{provider, bundler, entryPoint, chainId, wallet, account, log}} o
 * @returns Chain —— core/ 里 Dispatcher 要的那三个方法
 */
export function makeChain(o) {
  const { provider, bundler, entryPoint, chainId, wallet, account, log = () => {} } = o;
  const ep = new Contract(entryPoint, ABI.entryPoint, provider);

  /** 组装 + 签 + 发。replaces 非空就把 gas 提价顶掉前一笔。 */
  async function submit({ nonce, callData, replaces }) {
    const fee = await provider.getFeeData();
    const bump = replaces ? 13n : 10n; // 替换至少要高一成,留点余量
    // ❗ 不能给 priority 凭空兜一个默认值:BSC 的 getFeeData() 两个 1559 字段都是 null,
    //    只有 gasPrice(0.05 gwei)。兜 1 gwei 就会得到 priority > maxFee —— 那是一笔
    //    非法交易,节点在 estimateGas 阶段直接拒,错误是 "missing revert data",
    //    看起来像合约 revert,其实合约连碰都没碰到。2026-11-22 主网实测撞到过。
    const base = ((fee.maxFeePerGas ?? fee.gasPrice ?? 1_000_000_000n) * bump) / 10n;
    const prio = fee.maxFeePerGas === null ? base : ((fee.maxPriorityFeePerGas ?? 0n) * bump) / 10n;
    const maxFeePerGas = base;
    const maxPriorityFeePerGas = prio > base ? base : prio;

    let gas = { ...FALLBACK_GAS };
    const draft = { sender: account, nonce, callData, maxFeePerGas, maxPriorityFeePerGas, ...gas };
    try {
      const est = await bundler.call('eth_estimateUserOperationGas', [
        toRpc(draft, '0x' + 'ff'.repeat(65)), // 占位签名,只为过估算
        entryPoint,
      ]);
      // ❗ callGasLimit 必须留余量,不能原样用估算值(2026-11-24 主网实测)。
      //    `_spend` 里是 `market.call(data)` —— EVM 的 **63/64 规则**:内层调用
      //    只拿得到剩余 gas 的 63/64。估算给的是刚好够的数,外层一扣,内层就饿死,
      //    交易**上链了但 revert**,而且看不出原因(不是 revert reason,是 out of gas)。
      //    直连实测:估 178680,实际烧到 176338 就死了 —— 用掉 98.7%。
      //    多给不花钱:EntryPoint 按**实际用量**计费,没用掉的退回来。代价只是
      //    bundler 要多垫一点周转金。
      gas = {
        callGasLimit: (BigInt(est.callGasLimit) * 3n) / 2n,
        verificationGasLimit: BigInt(est.verificationGasLimit),
        preVerificationGas: BigInt(est.preVerificationGas),
      };
    } catch (e) {
      log('估算 gas 失败,用兜底值', { err: String(e.message ?? e) });
    }

    const full = { sender: account, nonce, callData, maxFeePerGas, maxPriorityFeePerGas, ...gas };
    const signature = await sign(packed(full), wallet, entryPoint, chainId);
    return bundler.call('eth_sendUserOperation', [toRpc(full, signature), entryPoint]);
  }

  return {
    /** 每次都现问。本地缓存 seq 会在车道上留一个补不回来的空洞,见 core/nonce.js。 */
    async getNonce(acc, key) {
      return BigInt(await ep.getNonce(acc, key));
    },

    async send(op) {
      return submit(op);
    },

    async receipt(hash) {
      const r = await bundler.call('eth_getUserOperationReceipt', [hash]);
      if (!r) return null;
      // txHash 带上来 —— 日志里要能同时给出 userOpHash 和**真正上链的那一笔**。
      // 拿 userOpHash 去区块浏览器查是查不到的，少了这个字段用户会以为交易丢了。
      const txHash = r.receipt?.transactionHash;
      return r.success === true || r.success === 'true'
        ? { success: true, txHash }
        : { success: false, reason: r.reason ?? 'reverted', txHash };
    },
  };
}

export function connect(cfg) {
  // staticNetwork:链 ID 我们已经知道,不要让它开场先探一次网 —— 公共节点上那一次探测很容易超时
  const net = cfg.chainId ? Network.from(Number(cfg.chainId)) : undefined;
  const provider = new JsonRpcProvider(cfg.rpc, net, net ? { staticNetwork: net } : undefined);
  return {
    provider,
    bundler: new Bundler(cfg.bundler),
    account: (addr) => new Contract(addr, ABI.account, provider),
    factory: (addr) => new Contract(addr, ABI.factory, provider),
    entryPoint: (addr) => new Contract(addr, ABI.entryPoint, provider),
    erc20: (addr) => new Contract(addr, ABI.erc20, provider),
    iface: { account: new Interface(ABI.account), erc20: new Interface(ABI.erc20) },
  };
}
