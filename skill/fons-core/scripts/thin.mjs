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

cmd['sign-send'] = async (o) => {
  const cfg = config();
  const s = store.loadState();
  if (!s.account) throw new Error('本机还没开户 —— 先跑 gpu.mjs init');

  const plan = JSON.parse(readFileSync(o.file ?? '/dev/stdin', 'utf8'));
  const { userOp, signThis } = plan;
  if (!userOp || !signThis) throw new Error('这份 plan 里没有 userOp / signThis —— 是 MCP 的 userop_build 出的那个吗?');

  const checks = [];

  // ① sender 必须是本机这个账户。服务器指不了别的账户
  if (getAddress(userOp.sender) !== getAddress(s.account)) {
    throw new Error(`拒签:这笔 op 的 sender 是 ${userOp.sender}，不是本机账户 ${s.account}`);
  }
  checks.push('sender 是本机账户');

  // ② 哈希自己重算一遍
  const mine = recheckHash(userOp, cfg.entryPoint, cfg.chainId);
  if (mine.toLowerCase() !== String(signThis).toLowerCase()) {
    throw new Error(`拒签:哈希对不上。\n  它说要签 ${signThis}\n  我自己算出来 ${mine}\n  这份 op 被动过，或者 entryPoint/chainId 不一致。`);
  }
  checks.push('userOpHash 自己重算过');

  // ③ calldata —— agent 给了原始输入就重编一遍
  if (o.expect) {
    const want = recheckCallData(JSON.parse(readFileSync(o.expect, 'utf8')));
    if (want.toLowerCase() !== String(userOp.callData).toLowerCase()) {
      throw new Error(`拒签:callData 和我自己编的对不上。\n  它给的 ${userOp.callData.slice(0, 50)}…\n  我编的 ${want.slice(0, 50)}…`);
    }
    checks.push('callData 自己重编过');
  } else {
    checks.push('⚠️ 没给 --expect，callData 没核 —— 只核了哈希和 sender');
  }

  console.log('核对:');
  for (const c of checks) console.log('  ·', c);
  if (o.dry) { console.log('\n--dry，到此为止。'); return; }

  const sig = await store.loadKey().signMessage(getBytes(mine));
  const body = { jsonrpc: '2.0', id: 1, method: 'eth_sendUserOperation',
    params: [{ ...toRpc(userOp, sig) }, cfg.entryPoint] };
  const r = await fetch(cfg.bundler, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const j = await r.json();
  if (j.error) throw new Error(`bundler 拒了:${j.error.message ?? JSON.stringify(j.error)}`);
  console.log('\n发出去了,userOpHash:', j.result);
  console.log('追回执:gpu.mjs watch，或者让 agent 调 MCP 的 lane_next 看车道');
};

const HELP = `node scripts/thin.mjs <命令>

  sign-send --file <plan.json> [--expect <inputs.json>] [--dry]
      核一遍 MCP 给的 op，签了发给 bundler。
      plan.json  = MCP userop_build 的返回（含 userOp 和 signThis）
      inputs.json= 你自己给 spend_build 的那些输入，用来重编 calldata 核对

瘦版只做「核 · 签 · 发」。读和拼在 ${(() => { try { return config().mcp ?? 'mcp.tradefons.xyz'; } catch { return 'mcp.tradefons.xyz'; } })()}。
厚版 gpu.mjs 照常可用 —— 它不依赖 MCP，两条路并存。`;

if (import.meta.url === `file://${process.argv[1]}`) {
  await useProxyIfConfigured();
  const o = args(process.argv.slice(2));
  const name = o._[0];
  if (!name || !cmd[name]) { console.log(HELP); process.exit(name ? 1 : 0); }
  try { await cmd[name](o); } catch (e) { console.error(String(e.message ?? e)); process.exit(1); }
}
