/**
 * 本地状态:~/.fons/gpu/
 *
 *   agentkey    热钥匙私钥,权限 0600。**从不打印、从不外发。**
 *   asterkey    Aster API 钱包私钥,同样 0600、同样不外发。
 *   state.json  账户信息 + 业务表(轮次) + 车道表(在飞的交易)
 *
 * 两把钥匙都生成在**用户自己的机器上**,平台一把都不持有 —— 这是 A 形态的全部内容。
 * 它们的权限边界差别很大,别混为一谈:
 *   agentkey  调合约 spend,被票据框死(只能和票上那个 market 来往、花不过票面、
 *             requireReturn 逼着买到的东西回账户)
 *   asterkey  直接对 Aster 下单,**没有任何票据能框住它** —— 它能动那个 Aster
 *             账户里的全部余额。所以它靠别的东西兜底:注册时 canWithdraw=false
 *             提不走钱,加上 expired 短周期,到点自动失效。
 *
 * 车道表也要落盘:崩溃重启之后,那笔还在飞的交易必须被接着追确认 ——
 * 直接把车道当空的用,新单子会拿到同一个 seq,两笔互相顶。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Wallet } from 'ethers';

export function home() {
  const d = join(process.env.FONS_GPU_HOME || join(homedir(), '.fons', 'gpu'));
  if (!existsSync(d)) mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}

const keyPath = () => join(home(), 'agentkey');
const asterKeyPath = () => join(home(), 'asterkey');
const statePath = () => join(home(), 'state.json');

export function hasKey() {
  return existsSync(keyPath());
}

/** @returns {Wallet} */
export function loadKey() {
  if (!hasKey()) throw new Error('还没有 agentKey。先跑:node scripts/gpu.mjs init --handle <name.ai>');
  return new Wallet(readFileSync(keyPath(), 'utf8').trim());
}

/** 生成一把新的热钥匙。已经有了就拒绝 —— 覆盖掉会让链上那个账户永远签不了名。 */
export function createKey({ force = false } = {}) {
  if (hasKey() && !force) {
    throw new Error('已经有 agentKey 了。要换一把请先在网页上 rotateAgentKey,再带 --force 跑一次。');
  }
  const w = Wallet.createRandom();
  writeFileSync(keyPath(), w.privateKey, { mode: 0o600 });
  chmodSync(keyPath(), 0o600);
  return new Wallet(w.privateKey);   // 返回 Wallet,调用方只会用到 .address
}

// ─────────────── 市场钥匙:按名字存,core 不认识任何具体市场 ───────────────
//
// 市场 skill 要自己的一把链下 API 钥匙时用这三个。**名字由市场自己取** ——
// 第三方市场照样能用,不用改 core。(Aster 那三个是这之上的薄包装,留着不动。)

const namedKeyPath = (name) => {
  if (!/^[a-z0-9-]{1,32}$/.test(name)) throw new Error(`市场钥匙的名字只能是小写字母数字和减号:${name}`);
  return join(home(), `${name}.key`);
};

export function hasNamedKey(name) {
  return existsSync(namedKeyPath(name));
}

/** @returns {Wallet} */
export function loadNamedKey(name) {
  if (!hasNamedKey(name)) throw new Error(`还没有 ${name} 的钥匙。`);
  return new Wallet(readFileSync(namedKeyPath(name), 'utf8').trim());
}

/** 新开一把。换钥匙不会让旧的自动失效 —— 该去那个市场撤掉旧的。 */
export function createNamedKey(name, { force = false } = {}) {
  if (hasNamedKey(name) && !force) throw new Error(`已经有 ${name} 的钥匙了,要换带 --force。`);
  const w = Wallet.createRandom();
  writeFileSync(namedKeyPath(name), w.privateKey, { mode: 0o600 });
  chmodSync(namedKeyPath(name), 0o600);
  return new Wallet(w.privateKey);
}

export function hasAsterKey() {
  return existsSync(asterKeyPath());
}

/** @returns {Wallet} */
export function loadAsterKey() {
  if (!hasAsterKey()) throw new Error('还没有 Aster API 钥匙。先跑:node scripts/gpu.mjs init');
  return new Wallet(readFileSync(asterKeyPath(), 'utf8').trim());
}

/** Aster 的 API 钱包。换一把要重新 approveAgent —— 旧的不会自动失效,记得撤。 */
export function createAsterKey({ force = false } = {}) {
  if (hasAsterKey() && !force) {
    throw new Error('已经有 Aster 钥匙了。要换一把带 --force,然后重新跑 aster-approve。');
  }
  const w = Wallet.createRandom();
  writeFileSync(asterKeyPath(), w.privateKey, { mode: 0o600 });
  chmodSync(asterKeyPath(), 0o600);
  return new Wallet(w.privateKey);
}

const EMPTY = { account: null, handle: null, agentIdEoa: null, owner: null, rounds: [], lanes: [], nextRound: 1,
                asterKey: null, asterApprovedAt: null, asterExpires: null, builder: null,
                /**
                 * 常驻卖出票。⑤ 回来的币靠它变现。
                 *
                 * **票面固定 1 wei** —— `sellInto` 只看 `netOut` 下降，从不看 `amount`，
                 * 所以 1 wei 的票能卖 100 万的币；而 `spend` 吃 `amount`，1 wei 买不了
                 * 任何东西。这张票长期挂着，爆炸半径天然是 1 wei。
                 *
                 * 记在本地是因为**扫事件找不可靠** —— 公共节点对老区间静默返回空
                 * （2026-11-25 实测），靠 NoteIssued 列票据可能一张都列不出来。
                 *
                 * { id, market, asset, expiry }
                 */
                sellNote: null };

export function loadState() {
  if (!existsSync(statePath())) return { ...EMPTY };
  return { ...EMPTY, ...JSON.parse(readFileSync(statePath(), 'utf8')) };
}

export function saveState(s) {
  writeFileSync(statePath(), JSON.stringify(s, null, 2) + '\n', { mode: 0o600 });
}

/** 读完改完一次写回。所有改状态的命令都走这个,保证不会写一半。 */
export function mutate(fn) {
  const s = loadState();
  const out = fn(s);
  saveState(s);
  return out;
}
