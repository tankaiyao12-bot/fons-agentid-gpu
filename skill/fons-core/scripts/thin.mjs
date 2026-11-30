#!/usr/bin/env node
/**
 * 瘦客户端 —— **只做三件事:核、签、发。**
 *
 * 「读」和「拼」在 mcp.tradefons.xyz 上。而 agent 自己就会说 MCP
 * (Claude Code / Cursor / Codex 都内置)，所以这里连 MCP 客户端都不用写:
 *
 *   agent  →  MCP        要一笔待签的 op（原生支持，不经过我们这个脚本）
 *   agent  →  这个脚本    「这是 MCP 给我的，核一遍、签了发出去」
 *
 * ❗ 最危险的写法是「服务器递什么就签什么」。所以这里**不信服务器的任何一个字段**，
 *    全部自己重算一遍:
 *
 *      userOpHash   从 op 自己重算 → 必须和 signThis 一模一样
 *      callData     从 agent 自己给的输入重编 → 必须一字节不差
 *      sender       必须是本机状态里的那个账户
 *
 *    重算不过就拒签。这段代码**公开不心疼** —— 它只是按标准算一遍、对不上就停，
 *    里面没有任何踩坑经验。
 *
 * ❗ 唯一的常驻是 `watch`，而且只管回扫 + 追回执（见下面那段）。判断全在 MCP，本机只有钥匙。
 *
 * ❗ 厚版 gpu.mjs 一行没动。MCP 出问题随时退回去用它。
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { getAddress, getBytes } from 'ethers';
import * as store from './store.mjs';
import { packed, userOpHash, toRpc } from './userop.mjs';
import { useProxyIfConfigured } from './chain.mjs';
import { config } from './api.mjs';

const require = createRequire(import.meta.url);
// ❗ 只要编码那一个文件，不要整个 core/ ——
//    车道调度是我们自己的设计，瘦版用不到它，那就别带出去。
//    calldata.js 是零依赖的纯编码，公开不心疼。
const core = require('./core/calldata.js');

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) out[a.slice(2)] = true;
      else { out[a.slice(2)] = v; i++; }
    } else out._.push(a);
  }
  return out;
}

/** 从 MCP 返回的 op 自己重算哈希。对不上就说明那份 op 被动过。 */
function recheckHash(userOp, entryPoint, chainId) {
  return userOpHash(packed({
    sender: userOp.sender,
    nonce: BigInt(userOp.nonce),
    callData: userOp.callData,
    callGasLimit: BigInt(userOp.callGasLimit),
    verificationGasLimit: BigInt(userOp.verificationGasLimit),
    preVerificationGas: BigInt(userOp.preVerificationGas),
    maxFeePerGas: BigInt(userOp.maxFeePerGas),
    maxPriorityFeePerGas: BigInt(userOp.maxPriorityFeePerGas),
  }), entryPoint, chainId);
}

/**
 * 从 agent 自己给的输入重编 calldata。
 *
 * 这一步是整段代码的要点:**agent 知道全部输入**(哪张票、买什么、至少多少、
 * 给市场什么指令)，所以它完全有能力自己编一遍。服务器改了任何一个字节都对不上。
 *
 * 服务器的价值在**判断**(这张票活着吗、真正能送多少、钉没钉 calldata、模拟过不过)，
 * 不在编码 —— 编码是机械的，所以可以不信。
 */
function recheckCallData(expect) {
  const kind = expect.kind ?? 'execute';
  if (kind === 'execute') {
    return core.encodeExecute(expect.note, expect.outAsset ?? '0x' + '00'.repeat(20),
      BigInt(expect.minOut ?? 0), expect.data);
  }
  if (kind === 'sellInto') {
    return core.encodeSellInto(expect.note, expect.sellAsset, BigInt(expect.sellAmount), expect.data);
  }
  if (kind === 'payout') {
    return core.encodeExecutePayout(expect.note, BigInt(expect.amount));
  }
  if (kind === 'sweep') {
    // 回扫。from 必须是链上账户的 agentIdEoa —— sweep_build 的 expect 里给的就是它，
    // 这里重编一遍，服务那边换了地址会在这一步对不上。
    return core.encodeSweep(expect.asset, expect.from);
  }
  throw new Error(`不认识的 kind: ${kind}（只认 execute / sellInto / payout / sweep）`);
}

const cmd = {};

/**
 * 核一遍 MCP 给的 plan。sign-send 和 watch 走的是**同一个函数** —— 不能有两套核对。
 * @returns {{ hash: string, checks: string[] }}
 */
export function verifyPlan(plan, { account, entryPoint, chainId, expect = null }) {
  const { userOp, signThis } = plan ?? {};
  if (!userOp || !signThis) throw new Error('这份 plan 里没有 userOp / signThis —— 是 MCP 的 userop_build 出的那个吗?');
  const checks = [];

  // ① sender 必须是本机这个账户。服务器指不了别的账户
  if (getAddress(userOp.sender) !== getAddress(account)) {
    throw new Error(`拒签:这笔 op 的 sender 是 ${userOp.sender}，不是本机账户 ${account}`);
  }
  checks.push('sender 是本机账户');

  // ② 哈希自己重算一遍
  const mine = recheckHash(userOp, entryPoint, chainId);
  if (mine.toLowerCase() !== String(signThis).toLowerCase()) {
    throw new Error(`拒签:哈希对不上。\n  它说要签 ${signThis}\n  我自己算出来 ${mine}\n  这份 op 被动过，或者 entryPoint/chainId 不一致。`);
  }
  checks.push('userOpHash 自己重算过');

  // ③ calldata —— 有原始输入就重编一遍
  if (expect) {
    const want = recheckCallData(expect);
    if (want.toLowerCase() !== String(userOp.callData).toLowerCase()) {
      throw new Error(`拒签:callData 和我自己编的对不上。\n  它给的 ${userOp.callData.slice(0, 50)}…\n  我编的 ${want.slice(0, 50)}…`);
    }
    checks.push('callData 自己重编过');
  } else {
    checks.push('⚠️ 没给 --expect，callData 没核 —— 只核了哈希和 sender');
  }
  return { hash: mine, checks };
}

async function bundlerRpc(cfg, method, params) {
  const r = await fetch(cfg.bundler, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(`bundler 拒了:${j.error.message ?? JSON.stringify(j.error)}`);
  return j.result;
}

async function signAndSend(cfg, userOp, hash) {
  const sig = await store.loadKey().signMessage(getBytes(hash));
  return bundlerRpc(cfg, 'eth_sendUserOperation', [{ ...toRpc(userOp, sig) }, cfg.entryPoint]);
}

cmd['sign-send'] = async (o) => {
  const cfg = config();
  const s = store.loadState();
  if (!s.account) throw new Error('本机还没开户 —— 先跑 gpu.mjs init');

  const plan = JSON.parse(readFileSync(o.file ?? '/dev/stdin', 'utf8'));
  const expect = o.expect ? JSON.parse(readFileSync(o.expect, 'utf8')) : null;
  const { hash, checks } = verifyPlan(plan, { account: s.account, entryPoint: cfg.entryPoint, chainId: cfg.chainId, expect });

  console.log('核对:');
  for (const c of checks) console.log('  ·', c);
  if (o.dry) { console.log('\n--dry，到此为止。'); return; }

  const sent = await signAndSend(cfg, plan.userOp, hash);
  console.log('\n发出去了,userOpHash:', sent);
  console.log('追回执:thin.mjs watch 会追，或者让 agent 调 MCP 的 lane_next 看车道');
};

// ────────────────────── watch：瘦版唯一的常驻 ──────────────────────
//
// 厚版的「钱自动回家」靠本机那台阶段机。瘦版没有阶段机 —— 这里补一个
// **只管回扫 + 追回执**的小循环。所有判断（能拉多少、堵在哪、怎么编、nonce 多少）
// 都问 MCP；本机只有钥匙、一个定时器、和一条「上一笔发出去了没确认」的记录。
//
// ❗ 不碰花票。买什么、什么时候买是 agent 的决策，不该交给定时器。
// ❗ MCP 不存用户状态：parked（别的轮次占着多少）和在途 op 都在本机，每拍带过去。

/** 把 MCP 的 HTTP 回包解成 tool 的 JSON。无状态服务器直接收 tools/call，不用先 initialize。 */
export function parseMcpBody(text) {
  const t = String(text).trim();
  // streamable HTTP 可能回 SSE（event: message / data: {...}）也可能回裸 JSON
  const line = t.startsWith('{') ? t : (t.split('\n').find((l) => l.startsWith('data:')) ?? '').slice(5).trim();
  if (!line) throw new Error(`MCP 回包里没有 data:${t.slice(0, 120)}`);
  const rpc = JSON.parse(line);
  if (rpc.error) throw new Error(`MCP 错误:${rpc.error.message ?? JSON.stringify(rpc.error)}`);
  const content = rpc.result?.content?.[0]?.text;
  if (content === undefined) throw new Error(`MCP 回包没有 content:${line.slice(0, 120)}`);
  let body;
  try { body = JSON.parse(content); } catch { body = { text: content }; }
  if (rpc.result?.isError) throw new Error(body.error ?? body.message ?? body.text ?? content);
  return body;
}

async function mcpCall(cfg, name, args) {
  if (!cfg.mcp) throw new Error('配置里没有 MCP 地址（addresses.json contracts.mcp.url 或 FONS_GPU_MCP）');
  const r = await fetch(cfg.mcp, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  if (!r.ok) throw new Error(`MCP HTTP ${r.status}`);
  return parseMcpBody(await r.text());
}

/** 一拍该做什么。纯函数，这里是要测的那部分。 */
export function decideTick({ inflight, check, now = Date.now(), staleMs = 10 * 60 * 1000 }) {
  if (inflight) {
    if (inflight.receipt) return { do: 'done' };
    if (now - inflight.sentAt > staleMs) return { do: 'replace', reason: `发出 ${Math.round((now - inflight.sentAt) / 60000)} 分钟没回执，同 nonce 提价重发` };
    return { do: 'wait' };
  }
  if (!check || !check.ok) return { do: 'idle', reason: check?.blockers?.[0] ?? '没什么可拉的' };
  return { do: 'sweep', willPull: check.willPull };
}

async function tickSweep(cfg, o, log) {
  const s = store.loadState();
  if (!s.account) throw new Error('本机还没开户 —— 先跑 gpu.mjs init');
  const asset = o.asset ?? cfg.usdt;
  const thin = s.thin ?? {};
  const parked = o.parked ?? thin.parked?.[asset.toLowerCase()];
  let inflight = thin.inflight ?? null;

  // ① 追回执
  if (inflight) {
    try {
      const rec = await bundlerRpc(cfg, 'eth_getUserOperationReceipt', [inflight.hash]);
      if (rec) inflight = { ...inflight, receipt: { success: rec.success, tx: rec.receipt?.transactionHash } };
    } catch (e) { log(`回执查不到，下一拍再说:${e.message}`); }
  }

  // ② 没在飞的才问能不能拉
  let check = null;
  if (!inflight) check = await mcpCall(cfg, 'sweep_check', { account: s.account, asset, ...(parked ? { parked: String(parked) } : {}) });

  const d = decideTick({ inflight, check });
  if (d.do === 'done') {
    log(inflight.receipt.success ? `✓ 回扫上链 ${inflight.receipt.tx}` : `✗ 回扫那笔 revert 了 ${inflight.receipt.tx}`);
    store.mutate((st) => { st.thin = { ...(st.thin ?? {}), inflight: null }; });
    return;
  }
  if (d.do === 'wait') { log('在飞，等回执'); return; }
  if (d.do === 'idle') { log(`没动:${d.reason}`); return; }

  // ③ 拼 → 核 → 签 → 发。replace 用同一个 nonce 提价；新的问 lane_next
  const built = await mcpCall(cfg, 'sweep_build', { account: s.account, asset, ...(parked ? { parked: String(parked) } : {}), ...(o.force ? { force: true } : {}) });
  let nonce, lane;
  if (d.do === 'replace') { nonce = inflight.nonce; lane = inflight.lane; }
  else {
    const ln = await mcpCall(cfg, 'lane_next', { account: s.account, note: `sweep:${asset}`, inflight: [] });
    if (!ln.nonce) throw new Error(`lane_next 没给 nonce:${ln.detail ?? JSON.stringify(ln).slice(0, 160)}`);
    nonce = ln.nonce; lane = ln.lane;
  }
  const plan = await mcpCall(cfg, 'userop_build', { account: s.account, callData: built.callData, nonce: String(nonce), ...(d.do === 'replace' ? { replaces: true } : {}) });
  const { hash, checks } = verifyPlan(plan, { account: s.account, entryPoint: cfg.entryPoint, chainId: cfg.chainId, expect: built.expect });
  log(`要拉 ${built.declared.willPull} ${built.declared.asset.symbol} · 核对:${checks.join(' / ')}`);
  if (o.dry) { log('--dry，不签不发'); return; }
  const sent = await signAndSend(cfg, plan.userOp, hash);
  store.mutate((st) => { st.thin = { ...(st.thin ?? {}), inflight: { hash: sent, sentAt: Date.now(), nonce: String(nonce), lane, kind: 'sweep', asset } }; });
  log(`发出去了 ${sent}`);
}

cmd.watch = async (o) => {
  const cfg = config();
  const every = Number(o.every ?? 30) * 1000;
  const log = (m) => console.log(`${new Date().toISOString().slice(11, 19)}  ${m}`);
  if (o.once) { await tickSweep(cfg, o, log); return; }
  log(`常驻，每 ${every / 1000} 秒一拍，只管回扫和追回执。Ctrl-C 停。`);
  for (;;) {
    try { await tickSweep(cfg, o, log); } catch (e) { log(`! ${e.message}`); }
    await new Promise((r) => setTimeout(r, every));
  }
};

const HELP = `node scripts/thin.mjs <命令>

  sign-send --file <plan.json> [--expect <inputs.json>] [--dry]
      核一遍 MCP 给的 op，签了发给 bundler。
      plan.json  = MCP userop_build 的返回（含 userOp 和 signThis）
      inputs.json= 你自己给 spend_build 的那些输入，用来重编 calldata 核对

  watch [--every 30] [--asset <地址>] [--parked <数>] [--once] [--dry] [--force]
      瘦版唯一的常驻：只管「钱回家」—— 追上一笔回执、问 MCP 能不能拉、能拉就拼→核→签→发。
      不碰花票。parked = 别的轮次还停在 AgentID 上的数（本机记，MCP 不存）。

瘦版只做「核 · 签 · 发」+ 一个只管回扫的 watch。读和拼在 ${(() => { try { return config().mcp ?? 'mcp.tradefons.xyz'; } catch { return 'mcp.tradefons.xyz'; } })()}。
厚版 gpu.mjs 照常可用 —— 它不依赖 MCP，两条路并存。`;

if (import.meta.url === `file://${process.argv[1]}`) {
  await useProxyIfConfigured();
  const o = args(process.argv.slice(2));
  const name = o._[0];
  if (!name || !cmd[name]) { console.log(HELP); process.exit(name ? 1 : 0); }
  try { await cmd[name](o); } catch (e) { console.error(String(e.message ?? e)); process.exit(1); }
}
