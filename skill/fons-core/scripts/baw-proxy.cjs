/**
 * baw 的代理垫片。
 *
 * ❗ 币安的 `baw` 命令行**不读 `HTTPS_PROXY`** —— 在需要代理的网络里，
 *    它会直接报 `[50001004] Host not found (www.binance.com)`，
 *    错误里完全看不出是代理的问题（2026-11-24 和 11-26 各踩一次）。
 *
 * gpu.mjs 的 baw() 会用 `NODE_OPTIONS=--require <本文件>` 把它预加载进去。
 * 两条路都要接：undici（node 的全局 fetch）和老的 http/https 全局 agent。
 */
const PROXY = process.env.HTTPS_PROXY || process.env.https_proxy
           || process.env.ALL_PROXY || process.env.all_proxy || '';

if (PROXY) {
  try {
    const { setGlobalDispatcher, ProxyAgent } = require('undici');
    setGlobalDispatcher(new ProxyAgent(PROXY));
  } catch (e) {
    // undici 没装就算了 —— 老接口那条还在，而且不该因为垫片装不上就让命令挂掉
  }
  try {
    const { HttpsProxyAgent } = require('https-proxy-agent');
    const agent = new HttpsProxyAgent(PROXY);
    require('https').globalAgent = agent;
    require('http').globalAgent = agent;
  } catch (e) { /* 同上 */ }
}
