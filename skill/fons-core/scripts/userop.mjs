/**
 * ERC-4337 v0.7 的 UserOperation:打包、算哈希、签名。
 *
 * ⚠️ userOpHash 的算法是从 v0.7 的 UserOperationLib 抄的结构,**还没有和链上对过**。
 *    `gpu.mjs selftest --rpc <url>` 会调 EntryPoint 自己的 getUserOpHash 核一次。
 *    核过之前,这里算出来的签名有可能被 EntryPoint 判为无效(AA24)。
 */
import { AbiCoder, keccak256, getBytes, hexlify, concat, zeroPadValue, toBeHex } from 'ethers';

const abi = AbiCoder.defaultAbiCoder();

/** 两个 uint128 挤进一个 bytes32:高 128 位在前。 */
export function pack2(hi, lo) {
  return hexlify(concat([zeroPadValue(toBeHex(BigInt(hi)), 16), zeroPadValue(toBeHex(BigInt(lo)), 16)]));
}

/**
 * 打包版 UserOperation —— EntryPoint 看到的就是这个形状。
 * @param {{sender,nonce,callData,verificationGasLimit,callGasLimit,preVerificationGas,maxPriorityFeePerGas,maxFeePerGas,initCode?,paymasterAndData?,signature?}} o
 */
export function packed(o) {
  return {
    sender: o.sender,
    nonce: BigInt(o.nonce),
    initCode: o.initCode ?? '0x',
    callData: o.callData,
    accountGasLimits: pack2(o.verificationGasLimit, o.callGasLimit),
    preVerificationGas: BigInt(o.preVerificationGas),
    gasFees: pack2(o.maxPriorityFeePerGas, o.maxFeePerGas),
    paymasterAndData: o.paymasterAndData ?? '0x',
    signature: o.signature ?? '0x',
  };
}

/** keccak(abi.encode(...)) —— 签名字段不进哈希。 */
export function userOpHash(p, entryPoint, chainId) {
  const inner = keccak256(
    abi.encode(
      ['address', 'uint256', 'bytes32', 'bytes32', 'bytes32', 'uint256', 'bytes32', 'bytes32'],
      [
        p.sender,
        p.nonce,
        keccak256(p.initCode),
        keccak256(p.callData),
        p.accountGasLimits,
        p.preVerificationGas,
        p.gasFees,
        keccak256(p.paymasterAndData),
      ],
    ),
  );
  return keccak256(abi.encode(['bytes32', 'address', 'uint256'], [inner, entryPoint, BigInt(chainId)]));
}

/**
 * 用 agentKey 签。
 * 外面套 personal_sign 前缀 —— AgentAccount.validateUserOp 用的是 Sig.recoverEth,对得上。
 */
export async function sign(p, wallet, entryPoint, chainId) {
  return wallet.signMessage(getBytes(userOpHash(p, entryPoint, chainId)));
}

/** v0.7 的 bundler RPC 收的是**拆开**的形状,不是打包版。 */
export function toRpc(o, signature) {
  const hex = (v) => toBeHex(BigInt(v));
  return {
    sender: o.sender,
    nonce: hex(o.nonce),
    callData: o.callData,
    callGasLimit: hex(o.callGasLimit),
    verificationGasLimit: hex(o.verificationGasLimit),
    preVerificationGas: hex(o.preVerificationGas),
    maxFeePerGas: hex(o.maxFeePerGas),
    maxPriorityFeePerGas: hex(o.maxPriorityFeePerGas),
    signature,
  };
}
