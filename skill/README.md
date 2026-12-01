# skill —— 一个地基 + 五类市场

这六个合起来就是全套。**没有单独的「完整版」** —— 全装这六个，就是完整版。

```
fons-core      账户 · 票据 · 车道 · 签名 · 回扫    ← 地基，市场 skill 都要它
fons-pancake   ① 链上现货（PancakeSwap）
fons-aster     ② 永续 + 现货（Aster）
fons-predict   ③ 预测市场（Predict.fun）
fons-renaiss   ④ 抽卡（Renaiss）—— 预留，还缺 builder key
fons-mint      ⑤ 身份门禁 mint
```

## 怎么装

```bash
# 全套：六个一次装完
npx skills add tankaiyao12-bot/fons-agentid-gpu

# 只要某一个市场：core 必须在前面，它不会自动装
npx skills add tankaiyao12-bot/fons-agentid-gpu --skill fons-core
npx skills add tankaiyao12-bot/fons-agentid-gpu --skill fons-aster
```

用的是 [`vercel-labs/skills`](https://github.com/vercel-labs/skills)。重复安装是幂等的
—— 按名字覆盖，不是追加，所以先单装一个、回头再装全套也不会乱。

## 装得上，也用得了；但搭不出自己的一套

装完之后 agent 就能用：读 SKILL.md 里的规矩，执行走我们托管的 MCP（`mcp.tradefons.xyz`，无状态、不要 key）
和 bundler，本机只有 `fons-core/scripts/thin.mjs` 这个瘦客户端和 agent 自己的钥匙。瘦客户端只做三件事：
核、签、发。MCP 递过来的每一笔它都自己重算一遍，对不上就拒签。

本仓库没有的是各市场的实现脚本、调度器和 bundler 的源码，所以你能用这套产品，但不能自己搭一套。
店主那一侧的操作（开户、充值、开票、提款）在官网 https://tradefons.xyz 。

## ① Pancake 没有代码，这不是漏了

`fons-pancake` 只有 SKILL.md，没有脚本 —— **这个市场不需要代码**。
agent 自己拼 PancakeSwap 的 calldata，调 `fons-core` 的 `spend` 就行。

这正是这套接口成立的证据：**接一个新的链上 DEX，不用写一行代码。**
想接自己的市场，照 `fons-pancake` 的说明写。
