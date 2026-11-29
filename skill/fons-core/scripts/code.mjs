/**
 * 接入码 `tfn1:<handle>:<payload>`
 *
 * Design 的网页上是一个文本框,用户从 agent 对话框里复制一串粘进去。所以它必须:
 *   · 一行、能全选复制、不含空白
 *   · 开头看得出是什么(`tfn1:`),中间看得见是谁(handle 明文)
 *   · **少复制几位要能当场发现** —— 带 4 字节校验
 *   · 过期要能分辨,因为界面上这两种错的话术不一样
 *
 * payload(base64url,不带 =):
 *   account 20 · agentKey 20 · agentIdEoa 20 · deadline 6 · claimSig 65 · 校验 4  = 135 字节
 *
 * 校验把**明文 handle 也算进去**,所以没法把前面那段名字换掉而不被发现。
 */
import { getAddress, keccak256, toUtf8Bytes, hexlify, concat, zeroPadValue, toBeHex, getBytes } from 'ethers';

const B64 = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const UNB64 = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

const BODY = 20 + 20 + 20 + 6 + 65; // 131
const SUM = 4;

export class CodeError extends Error {
  /** @param {'bad'|'exp'} kind 和 Design 网页上的两种错误态一一对应 */
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

function digest(body, agentId) {
  return keccak256(hexlify(concat([body, toUtf8Bytes(agentId)])));
}

/** @param {{account,agentKey,agentIdEoa,agentId,deadline,claimSig}} c */
export function encodeCode(c) {
  const deadline = BigInt(c.deadline);
  if (deadline <= 0n || deadline > 0xffffffffffffn) throw new Error(`deadline 越界: ${deadline}`);
  const sig = getBytes(c.claimSig);
  if (sig.length !== 65) throw new Error('认领签名必须是 65 字节');
  if (!c.agentId || /[\s:]/.test(c.agentId)) throw new Error('handle 不能为空、不能带空白或冒号');

  const body = getBytes(
    hexlify(concat([
      getAddress(c.account), getAddress(c.agentKey), getAddress(c.agentIdEoa),
      zeroPadValue(toBeHex(deadline), 6), sig,
    ])),
  );
  const sum = getBytes(digest(body, c.agentId)).slice(0, SUM);
  return `tfn1:${c.agentId}:${B64(Buffer.concat([Buffer.from(body), Buffer.from(sum)]))}`;
}

/**
 * @param {string} raw 用户粘进来的东西，可能带换行和空格
 * @param {number} [now] 秒。传了就顺便判过期
 */
export function decodeCode(raw, now) {
  const s = String(raw ?? '').trim().replace(/\s+/g, '');
  const m = /^tfn1:([^:]+):([A-Za-z0-9\-_]+)$/.exec(s);
  if (!m) throw new CodeError('bad', '这串不像接入码 —— 接入码以 tfn1: 开头');
  const agentId = m[1];

  let all;
  try {
    all = UNB64(m[2]);
  } catch {
    throw new CodeError('bad', '接入码里有不该出现的字符,可能复制串行了');
  }
  if (all.length !== BODY + SUM) {
    throw new CodeError('bad', `接入码长度不对(${all.length} 字节,应该是 ${BODY + SUM})—— 多半是少复制了几位`);
  }

  const body = all.subarray(0, BODY);
  const want = getBytes(digest(body, agentId)).slice(0, SUM);
  if (!Buffer.from(want).equals(all.subarray(BODY))) {
    throw new CodeError('bad', '接入码校验不过 —— 少复制了几位,或者中间被改过');
  }

  const hex = (a, b) => '0x' + Buffer.from(body.subarray(a, b)).toString('hex');
  const out = {
    account: getAddress(hex(0, 20)),
    agentKey: getAddress(hex(20, 40)),
    agentIdEoa: getAddress(hex(40, 60)),
    agentId,
    deadline: Number(BigInt(hex(60, 66))),
    claimSig: hex(66, 131),
  };
  if (now !== undefined && out.deadline <= now) {
    throw new CodeError('exp', '这串接入码过期了 —— 回 agent 里重新认领一次');
  }
  return out;
}
