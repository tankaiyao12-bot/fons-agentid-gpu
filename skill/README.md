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

## ❗ 这个仓库里的 skill 装得上，但跑不了

本仓库**不含 `scripts/`**，而 SKILL.md 里的命令（`node scripts/gpu.mjs …`）要它。
这是有意的，不是漏传 —— 原因见仓库根 README。

**想实际跑起来：** 照 SKILL.md 自己实现一套，或者联系我们。
只想体验产品的话，直接用我们的官网。

## ① Pancake 没有代码，这不是漏了

`fons-pancake` 只有 SKILL.md，没有脚本 —— **这个市场不需要代码**。
agent 自己拼 PancakeSwap 的 calldata，调 `fons-core` 的 `spend` 就行。

这正是这套接口成立的证据：**接一个新的链上 DEX，不用写一行代码。**
想接自己的市场，照 `fons-pancake` 的说明写。
