"use strict";
/**
 * callData 编码。
 *
 * 手写而不是 import ethers：调度器承重的那两张表要能在不装依赖的环境里跑测试，
 * 而这里需要的编码只有「定长字 + 一段 bytes」两种，手写比引一个大库更好审。
 *
 * 所有 selector 都是 `cast sig` 实算出来的，没有一个是记的。
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.SEL_GET_NONCE = exports.SEL_SWEEP = exports.SEL_RELEASE_AND_SWEEP = exports.SEL_SELL_INTO = exports.SEL_EXECUTE_PAYOUT = exports.SEL_EXECUTE = void 0;
exports.word = word;
exports.addr = addr;
exports.bytes32 = bytes32;
exports.tailBytes = tailBytes;
exports.encodeExecute = encodeExecute;
exports.encodeSellInto = encodeSellInto;
exports.encodeExecutePayout = encodeExecutePayout;
exports.encodeSweep = encodeSweep;
exports.encodeReleaseAndSweep = encodeReleaseAndSweep;
exports.encodeGetNonce = encodeGetNonce;
/** cast sig "execute(bytes32,address,uint256,bytes)" */
exports.SEL_EXECUTE = '0xfce670fd';
/** cast sig "executePayout(bytes32,uint128)" */
exports.SEL_EXECUTE_PAYOUT = '0x7248aa94';
/** cast sig "sellInto(bytes32,address,uint256,bytes)" */
exports.SEL_SELL_INTO = '0xa8afa060';
/** cast sig "releaseAndSweep(bytes32,address,address)" */
exports.SEL_RELEASE_AND_SWEEP = '0x1958c7da';
/** cast sig "sweep(address,address)" */
exports.SEL_SWEEP = '0xb8dc491b';
/** cast sig "getNonce(address,uint192)" —— EntryPoint 上的 */
exports.SEL_GET_NONCE = '0x35567e1a';
function strip(hex) {
    const h = hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex;
    if (!/^[0-9a-fA-F]*$/.test(h))
        throw new Error(`不是十六进制: ${hex}`);
    return h.toLowerCase();
}
/** 32 字节一个字，左边补零。 */
function word(v) {
    const h = typeof v === 'string' ? strip(v) : v.toString(16);
    if (h.length > 64)
        throw new Error(`塞不进一个字: ${v}`);
    return h.padStart(64, '0');
}
function addr(a) {
    const h = strip(a);
    if (h.length !== 40)
        throw new Error(`不是地址: ${a}`);
    return h.padStart(64, '0');
}
function bytes32(b) {
    const h = strip(b);
    if (h.length !== 64)
        throw new Error(`不是 bytes32: ${b}`);
    return h;
}
/** 动态 bytes 的尾部：长度 + 内容，内容补到 32 的整数倍。 */
function tailBytes(data) {
    const h = strip(data);
    if (h.length % 2 !== 0)
        throw new Error(`字节数不是整数: ${data}`);
    const len = h.length / 2;
    const padded = len === 0 ? '' : h.padEnd(Math.ceil(len / 32) * 64, '0');
    return word(len) + padded;
}
/**
 * AgentAccount.execute(noteId, data) —— 调度器发出去的每一笔花票都是这个形状。
 *
 * 市场地址**不在参数里**：它写在票据里，由合约从票据取。
 * 这是结构性的保证 —— 调度器就算被打穿，也只能让这张票去打它自己那个市场。
 */
/**
 * @param outAsset 申报这一笔要买回来的币。`address(0)` = 不期待任何东西回来，
 *                 **只有 `requireReturn = false` 的票（②③④ 入金）收得下**。
 * @param minOut   至少回来多少。**它的大小不影响去向保证** —— 一次 router 调用只有
 *                 一个收款人，哪怕填 1 wei，把 `to` 填成别人也会让账户余额纹丝不动而
 *                 revert。大小只是 agent 自己的滑点保护。
 *
 * 四个参数里前三个定长，所以 bytes 的偏移是 **0x80**，不是以前那个 0x40。
 */
function encodeExecute(noteId, outAsset, minOut, data) {
    return ('0x' + strip(exports.SEL_EXECUTE) + bytes32(noteId) + addr(outAsset) + word(minOut) + word(0x80) + tailBytes(data));
}
/**
 * 卖出：把账户持有的任意 ERC20 卖回这张票的计价资产。
 *
 * 和 `encodeExecute` 一样，**市场不在参数里** —— 合约从票据取。
 * 调度器能选的只有「卖哪个币、卖多少、给市场什么指令」，选不了打谁。
 *
 * 四个参数里前三个定长，第四个是 bytes，所以偏移是 **0x80**（4 个字），
 * 不是 execute 那个 0x40。这里写错不会报错，只会编出一段市场读不懂的 calldata。
 */
function encodeSellInto(noteId, sellAsset, sellAmount, data) {
    return ('0x' + strip(exports.SEL_SELL_INTO) + bytes32(noteId) + addr(sellAsset) + word(sellAmount) + word(0x80) + tailBytes(data));
}
/**
 * AgentAccount.executePayout(noteId, amount) —— ④ ⑤ 把钱「推」出去那一笔。
 *
 * 为什么不是 execute:execute 的动作是「approve 给 market + 调它」,
 * 对合约成立,但 ⑤ 的 market 是 AgentID 的 EOA —— 调一个 EOA 什么都不发生,
 * approve 又在同一笔里归零了,钱根本到不了。目标地址同样不在参数里,从票里取。
 */
function encodeExecutePayout(noteId, amount) {
    if (amount <= 0n || amount > (1n << 128n) - 1n)
        throw new Error(`付款金额越界: ${amount}`);
    return '0x' + strip(exports.SEL_EXECUTE_PAYOUT) + bytes32(noteId) + word(amount);
}
/** AgentAccount.sweep(asset, from) —— 回扫那一笔。 */
function encodeSweep(asset, from) {
    return '0x' + strip(exports.SEL_SWEEP) + addr(asset) + addr(from);
}
/**
 * AgentAccount.releaseAndSweep(noteId, asset, from) —— 结账那一笔。
 *
 * 比 sweep 多做一件事：先把这张票占着的「还没结」解掉，再拉。
 * 不先解就只会拉回**别人**那份 —— 这张票自己推出去的钱正被它自己留着。
 */
function encodeReleaseAndSweep(noteId, asset, from) {
    return '0x' + strip(exports.SEL_RELEASE_AND_SWEEP) + bytes32(noteId) + addr(asset) + addr(from);
}
/** EntryPoint.getNonce(sender, key) 的 eth_call 数据。 */
function encodeGetNonce(sender, key) {
    if (key < 0n || key > (1n << 192n) - 1n)
        throw new Error(`nonce key 越界: ${key}`);
    return '0x' + strip(exports.SEL_GET_NONCE) + addr(sender) + word(key);
}
