/**
 * 票据 id 的本地复算，以及「常驻卖出票」的约定。
 *
 * ❗ 这个文件是**唯一实现**：网页（web/src/notes.js）和 MCP（mcp/src/core/notes.mjs）
 *    都是从这里同步过去的副本，不要分别手改。改了合约里 noteIdOf 的编码，先改这里。
 *
 * 合约：
 *   noteIdOf = keccak256(abi.encode(account, epoch, salt, market, asset, amount, expiry, requireReturn, dataHash))
 *
 * 常驻卖出票为什么能「算」出来而不用扫日志：
 *   salt 固定、expiry 对齐到 UTC 当天 00:00 + 90 天、其余字段都是约定值，
 *   唯一的未知量是「哪一天开的」—— 最多 91 种可能。各算一个 id，批量 notes(id) 查，
 *   哪张 amount≠0 且没关没过期就是它。
 */
import { AbiCoder, keccak256, toUtf8Bytes, getAddress } from 'ethers';

const abi = AbiCoder.defaultAbiCoder();
const DAY = 86_400;

export const STANDING_SALT = keccak256(toUtf8Bytes('fons:standing-sell:v1'));
export const STANDING_DAYS = 90;
export const ZERO32 = '0x' + '00'.repeat(32);

/** UTC 当天 00:00 的秒数。 */
export const dayStartUtc = (nowMs = Date.now()) => Math.floor(nowMs / 1000 / DAY) * DAY;

/** 今天开一张常驻卖出票，它的 expiry 该是多少（对齐到天，agent 才算得出来）。 */
export const standingExpiry = (nowMs = Date.now(), days = STANDING_DAYS) => dayStartUtc(nowMs) + days * DAY;

/** 和合约 noteIdOf 一字不差的本地复算。 */
export function noteIdOf({ account, epoch, salt, market, asset, amount, expiry, requireReturn, dataHash = ZERO32 }) {
  return keccak256(abi.encode(
    ['address', 'uint32', 'bytes32', 'address', 'address', 'uint128', 'uint48', 'bool', 'bytes32'],
    [getAddress(account), epoch, salt, getAddress(market), getAddress(asset), amount, expiry, requireReturn, dataHash],
  ));
}

/** 常驻卖出票的全部字段（给网页组 batch 用）。 */
export function standingSellNote({ market, asset, nowMs = Date.now(), days = STANDING_DAYS }) {
  return {
    salt: STANDING_SALT,
    market: getAddress(market),
    asset: getAddress(asset),
    amount: 1n,
    expiry: standingExpiry(nowMs, days),
    requireReturn: true,
    dataHash: ZERO32,
  };
}

/**
 * 可能存在的常驻卖出票 id —— 最近 `days` 天内每一天开的那张各算一个。
 * 只返回还没过期的。调用方拿去批量 notes(id)，第一张活着的就是。
 */
export function standingSellCandidates({ account, epoch, market, asset, nowMs = Date.now(), days = STANDING_DAYS }) {
  const now = Math.floor(nowMs / 1000);
  const today = dayStartUtc(nowMs);
  const out = [];
  for (let d = 0; d <= days; d++) {
    const expiry = today - d * DAY + days * DAY;      // d 天前开的，到期在这一天
    if (expiry <= now) continue;
    out.push({ expiry, issuedDay: today - d * DAY,
      id: noteIdOf({ account, epoch, salt: STANDING_SALT, market, asset, amount: 1n, expiry, requireReturn: true }) });
  }
  return out;
}
