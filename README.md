# fons-agentid-GPU

给 AI agent 用的链上执行账户，跑在 BNB Chain 上。

一个 agent 今天在链上通常就是一个 EOA：一条 nonce 队列，所有市场排一条线；一把私钥，所有资金共用一个爆炸半径。这个项目把两件事拆开：

- 票据账户。用户把一份余额切成若干张互不重叠、有上限、会过期的支出承诺，agent 只能按票花。钥匙被盗的上限从全部余额变成一张票。
- ERC-4337 二维 nonce 车道。每张票各走各的通道，一笔卡住只堵自己那条，不堵别的市场。

链上执行仍然是串行的，这套东西不加快单笔交易，它去掉的是队头阻塞和故障连带。

## 上线地址（BNB Chain，chainId 56）

下面是正在跑的那一套。本文所有关于权限的说法都可以拿这几个地址去链上核。

| | 地址 |
| --- | --- |
| EntryPoint | [`0x0000000071727De22E5E9d8BAf0edAc6f37da032`](https://bscscan.com/address/0x0000000071727De22E5E9d8BAf0edAc6f37da032) |
| 工厂 | [`0xe6906978d1E097d14Bd328E7C9C314d88624a017`](https://bscscan.com/address/0xe6906978d1E097d14Bd328E7C9C314d88624a017) |
| 账户实现 | [`0x594dd6d1C8b477848cD379FeD6559ddEbA6a39B6`](https://bscscan.com/address/0x594dd6d1C8b477848cD379FeD6559ddEbA6a39B6) |
| 收费地址 | [`0x978cC152DfeC8064eC7d5097F138679a46bfBde8`](https://bscscan.com/address/0x978cC152DfeC8064eC7d5097F138679a46bfBde8) |

每个账户是一个 EIP-1167 最小代理，实现地址写在字节码里，不可升级。费率三个字段是 `immutable`，没有 setter，构造函数限制最高 2%。要改费率只能部署新工厂，新工厂是另一个地址，老账户不受影响。

`deploy/addresses.json` 是这些地址的唯一来源，CI 会核它和本文一致。

两个合约的源码都已在 BscScan 验证（2026-11-25）。打开任何一个地址的 Contract 页能看到完整源码，Read Contract 页能读出 `tradeFeeBps = 25`、`drawFeeBps = 100`，源码里没有任何 setter。

前六个版本已作废，原因逐条写在 `deploy/addresses.json` 的 `note` 里，包括 v4 的出口检查缺陷（agent 能把买到的币发给任意地址，附主网实测 tx）。

## 这个仓库里有什么

```
contracts/   合约 + 全部测试 + foundry 配置。能编、能跑测试、能对着 BscScan 核
skill/       六个 skill 的 SKILL.md（中英）。规矩、边界、owner 权限
deploy/      上线地址
```

这是一份可审计的公开仓，不是一份可安装包。它要回答的问题是：这套合约有没有洞，平台能不能把用户的钱拿走。合约是完整的，字节码在链上已验证，测试全在，owner 的每一项权限都在下面列着。

### 能用，但搭不出自己的一套

装上 skill 的 agent 就能用这套产品：规矩在 SKILL.md 里，执行走我们托管的 MCP（`mcp.tradefons.xyz`）和 bundler，本机只有一个「核、签、发」的瘦客户端和 agent 自己的钥匙。店主那一侧在官网 https://tradefons.xyz 。

本仓库不含各市场的实现脚本、调度器、bundler、官网、代理和后台的源码。这是有意的：合约才是信任的根，它在链上不可升级，看它就够判断资产安全；其余都是客户端和运营层，换一套写法不影响上面任何一条结论。

### 装上看看

```bash
npx skills add tankaiyao12-bot/fons-agentid-gpu
```

六个 skill 一次装完：`fons-core` 一个地基加五类市场。只要某一个市场的话加 `--skill`，但 `fons-core` 得单独装一次，工具不会替你补依赖。细节见 [`skill/README.md`](skill/README.md)。

## 三个角色

| 角色 | 是谁 | 钥匙在哪 | 能做什么 |
| --- | --- | --- | --- |
| 店主 `owner` | 用户自己的主钱包 | 用户的冷钱包 | 开票、撤票、急停、提款、换 agent 钥匙、转移店主 |
| 店员 `agentKey` | 用户的 agent | 在用户机器上生成，私钥不出机器 | 在票的额度内花、卖回、回收、把钱拉回账户 |
| 身份锚 `agentIdEoa` | 用户的币安 Agentic Wallet（AgentID） | 币安 MPC | 什么都不能做，只是写在账户上的身份和回款目的地 |

平台没有角色。工厂里没有管理员函数，账户里没有任何「平台」权限，部署钥匙部署完就没有用了。

一个主钱包可以开多家店（换一把 agent 钥匙或另一个 AgentID 就是另一家）。店可以转让（`transferOwner`，只有现店主能调，不可撤回）。

## 官网

https://tradefons.xyz 是店主的入口：连主钱包、开户、充值、开票、看经历、回款、急停。页面读链直接走节点和只读日志代理，没有后端登录，签名只发生在发交易那一刻。

连上钱包后页面会比一下你是不是这家店的店主。不是店主就进观察模式：能看、能充值，开票、提款、急停要店主签。

## 钱的路径：只有一个本位币 USDT

账户、票、可用、已承诺、总额全部按 USDT 记。别的币只在出口那一步临时换：

```
主钱包 ──USDT──▶ 合约账户
   └─BNB──网页「用 BNB 充」：主钱包一笔 Pancake swap BNB→USDT，收款人填合约账户──▲

  ① Pancake   票 USDT ──▶ Router 多跳 USDT→WBNB→X ──▶ X 回到账户
  ② Aster     票 USDT ──▶ 存款桥 ──▶ Aster 账本（按 USDT 结算）
  ③ Predict   票 USDT ──拨款▶ AgentID 钱包 ──▶ Predict（按 USDT 下单）
  ⑤ Mint      票 USDT ──拨款▶ AgentID 钱包 ──换 BNB / WBNB──▶ mint 合约
```

充进账户的不是 USDT 时：原生 BNB 只当 gas，店主可以取回；WBNB 会出现在 ① 的持仓里，让 agent 卖回 USDT 才进可用，或者店主提回；别的 ERC-20 店主从提款卡按合约地址提回。

## 调度器：两张表必须分开

这是整套东西里最重要的一个工程决定。

| 表 | 只回答 | 什么时候释放 |
| --- | --- | --- |
| 车道表 `scheduler/src/lanes.ts` | 这条车道上有没有一笔还没落地的交易 | 交易落地那一刻 |
| 业务表 `scheduler/src/rounds.ts` | 这一轮生意走到哪了 | 生意真的做完 |

混成一张会出这种事：第五类（身份类）的一轮在等用户去 agent 对话框确认，可能等 48 小时。如果那条车道一直被它占着，Pancake 的单子就会因为没有空车道排在后面，一个无关的人工确认堵住了一个本该并行的市场。

所以 `onConfirm()` 的含义严格是「这笔交易上链了」，不是「这一轮做完了」。业务表里没有 `onchain` 这个状态，留着它只会诱导人把两件事混起来。

### 另外两条规矩

本地不缓存 nonce 的 seq，每次发送前现问 `getNonce`。UserOp 被 bundler 丢掉时那个 seq 没有被消耗，本地自增会在车道上留一个空洞，4337 和 EOA 一样不接受空洞，后面的单子全部卡死。

卡住的车道不自动释放，只能同 nonce 提价重发。那笔可能下一秒就落地，车道一还出去，新单子会拿到同一个 seq，两笔互相顶。重发到上限还不动，就发一笔注定 revert 的空操作把这个 seq 消耗掉（4337 的 nonce 在验签阶段就递增，执行 revert 不会退回来）。

### 第五类的闸

⑤ 的 mint 由 AgentID 的 EOA 自己发交易，那个地址只有一条 nonce 队列，由币安 MPC 管，我们既填不了空洞也催不快，所以这一类的并行度是 1。

调度器从花票发出去那一刻起持闸，直到回扫落地，同一时刻只放一轮。这段时间钱在 AgentID 的 EOA 上，票据「最多亏 N」的保证是失效的，所以要把窗口压到最小。

界面上第五类在任何状态下都不显示成「并行」，写的是「排队中 · 等你在 agent 对话框确认」。这条有测试盯着。

## 权限披露

下面每一行都是从链上部署的字节码读出来的（`forge inspect methodIdentifiers` 对着源码逐个核），不是从文档抄的。合约不可升级，这份清单就是全部。

### 逐个函数

只有 `owner` 能调（9 个）

| 函数 | 做什么 | 能不能动钱 |
| --- | --- | --- |
| `issueBatch` | 开票 | 不动，只把余额标成「已承诺」 |
| `cancel` / `cancelBatch` | 撤票 | 不动，把没花的额度还回可用 |
| `bumpEpoch` | 一键作废全部票 | 不动。一行 `epoch++` |
| `rotateAgentKey` | 换 agent 钥匙 | 不动 |
| `transferOwner` | 转移店主 | 不动，但转走之后旧店主就没权限了 |
| `withdraw(asset,to,amount)` | 提走 ERC-20 | 能，受 `available` 限制，已承诺的部分提不走 |
| `withdrawNative(to,amount)` | 提走原生 BNB | 能，不受限（原生币不进票据账） |
| `withdrawDeposit(to,amount)` | 提走 EntryPoint 里的 gas 存款 | 能 |

只有 `agentKey` 能调（1 个）

| 函数 | 做什么 | 上限 |
| --- | --- | --- |
| `payout(noteId,amount)` | 按票把钱转给票上钉死的收款人 | 票面 |

`agentKey` 或 EntryPoint 能调（3 个）

| 函数 | 做什么 | 上限 |
| --- | --- | --- |
| `spend` / `execute` | 花票：approve 给票上钉死的 market 并调它 | 票面；`requireReturn` 开着时买到的必须回账户 |
| `sellInto` | 把持有的币卖回票的计价资产 | market 钉死；卖出后计价资产必须增加，否则 revert |

`agentKey` / `owner` / EntryPoint 都能调（4 个）

| 函数 | 做什么 |
| --- | --- |
| `reclaim(ids)` | 回收过期票的额度（只减不增） |
| `sweep(asset,from)` | 把钱从 AgentID 钱包拉回账户，拉进来就归 `owner` 管 |
| `release(noteId)` | 这张票这轮完了，解掉它占的「还没结」。只影响回扫能拉多少，动不了钱 |
| `releaseAndSweep(noteId,asset,from)` | 上面两件合成一笔 |

谁都能调

`owner()` `agentKey()` `agentIdEoa()` `agentId()` `epoch()` `notes()` `reserved()` `available()` `noteIdOf()` `parked()` `parkedAsset()` `sweepable()` 全是只读。另外：

- `addDeposit()`：任何人都能往里充 gas
- `validateUserOp()`：只有 EntryPoint 能调，只认 `agentKey` 的签名
- `initialize()`：工厂部署时调一次，`owner != 0` 之后再调直接 revert

### 没有的东西

| | |
| --- | --- |
| 可增发 | 没有，这不是代币合约 |
| 改税率 / 手续费 | 没有。合约里没有收费机制（搜 fee / treasury / 抽成，零命中） |
| 暂停交易 | 没有 `pause`。唯一能停的是 `owner` 自己按 `bumpEpoch` 作废自己的票 |
| 冻结用户资产 | 没有黑名单、没有冻结 |
| 平台提走用户资产 | 没有平台角色。能提款的只有 `owner`，那是用户自己的钱包 |
| 合约可升级 | 不可以。EIP-1167 代理写死实现地址。要改只能部新工厂，老账户永远跑老版本 |
| 代理管理员 / `upgradeTo` | 没有，最小代理没有管理槽 |

### 主网实证（2026-11-24）

下面这些在 BSC 主网拿真钱跑过：

| 做了什么 | 结果 |
| --- | --- |
| `bumpEpoch` | 3 张票锁着 2.3 USDT，一笔交易全释放，gas 50,315，和票数无关 |
| | 票本身一张都没改（`closed` 仍是 false），只是留在旧 epoch 上自动失效 |
| `withdraw` 超过可用 | `OverBudget`，已承诺的钱提不走 |
| `withdraw` 可用范围内 | 到账 |
| `withdrawNative` 被 `agentKey` 调 | `NotOwner` |
| `withdrawNative` 被 `owner` 调 | 原生 BNB 取回（v5 起才有） |
| `withdrawDeposit` | gas 存款取回 |
| `reclaim` 过期票 | 可用 +1.3975，`reserved` 归零，票关闭 |
| `reclaim` 额度用尽但没到期的票 | `NoteNotExpired`，它只收到期的 |
| `rotateAgentKey` 换成新地址 | 链上立刻改。旧钥匙签的 UserOp 当场被拒 |
| `transferOwner` 转给临时地址 | 转完旧 owner 连急停都按不了（`NotOwner`） |
| 临时 owner 转回来 | 权限跟着 owner 走 |

换钥匙之后 skill 不会自己知道：旧私钥签的 UserOp 会被 `validateUserOp` 判成签名无效，bundler 直接拒收，错误里不会提示该换钥匙。所以有 `gpu.mjs rekey`：读链上认哪把、和本地比、不一致就说清楚怎么办。

多车道并行（2026-11-24 第一次在主网验证）：一次 `tick` 把三轮同时发出去，分在三条车道上。

| | nonce | 落在哪块 | 哪把 bundler 钥匙发的 |
| --- | --- | --- | --- |
| 车道 0 | `9` = `0<<64 \| 9` | 135411263 | `0x48C33F57…` |
| 车道 1 | `18446744073709551616` = `1<<64 \| 0` | 135411276 | `0x351f9fbE…` |
| 车道 2 | `36893488147419103232` = `2<<64 \| 0` | 135411289 | `0x2570d90E…` |

并发之后各车道的 seq 是 `0 → 10`、`0 → 1`、`0 → 1`，各自独立计数。两层并行都在起作用：账户内部靠二维 nonce，发送侧靠三把 bundler 钥匙（各自一条 EOA 队列）。只有一条车道的话，这三笔必须严格排队。

身份类那一轮落地后进「等你在 agent 对话框确认」，车道 2 当即还了出来，「等人确认的那一轮不占车道」在并发场景下也成立。

急停为什么是固定 gas：它只做 `epoch++`，票不是被逐张关掉的，是整代作废。票最多的时候正是最该按的时候，遍历方案在那时会 gas 爆炸。

### agentKey 被拿走会怎样

2026-11-24 用 `eth_call` 在主网账户上逐条模拟过。

它做不到的：

| 想干什么 | 结果 |
| --- | --- |
| 自己开一张票（凭空造预算） | `NotOwner` |
| 换掉 agentKey（锁死主人） | `NotOwner` |
| 改 owner（夺走账户） | `NotOwner` |
| 提走账户里的 BNB | `NotOwner` |
| 按急停 | `NotOwner` |
| 撤掉主人开的票 | `NotOwner` |

最要紧的是第一条：它开不了票，造不出新预算。账户里没开票的钱，它一分都碰不到。

它能做的只在主人已经开出的票里：

```solidity
payout(bytes32 noteId, uint128 amount)
       // 没有收款人参数，收款人恒等于票上的 market
```

agent 填不了别的地址。`spend` 同理，`market` 钉死在票上，只能调那一个合约。

但不是所有票都一样安全：

```
① 交易票  requireReturn=true
          买到的东西必须回账户，agent 送不出去
          最坏：买了垃圾币（策略问题，不是安全问题）

②③ 入金票 requireReturn=false 且 dataHash=0
          calldata 自由。如果 market 是那种「能指定收款人」的合约，
          agent 能把不超过票面的钱导到别处
```

这就是 2026-11-24 抓到并用 `dataHash` 堵的那个洞。`dataHash = 0` 仍然允许，填不填在开票人手里。规矩是：入金型票必须钉 `dataHash`。skill 里写了，`spend` 命令会预检，合约不强制，因为 ① 的交易票参数随行情变，钉死就没法交易。

最坏情况：

```
agentKey 被拿走  →  最多损失「所有活着的票还没花完的部分」，每一笔只能流向票上写死的地方
主人能做什么     →  bumpEpoch 一笔交易作废全部票（实测 gas 50,315）；rotateAgentKey 换掉那把钥匙
没开票的钱       →  一分都动不了
```

对比「agent 就是账户本人」的模型：钥匙没了，账户里的钱全暴露。

### 已知的残余风险

1. `owner` 权力很大：能提走全部可用余额、作废全部票、转移店主。这是设计，那是用户自己的钱和钥匙。但 `owner` 私钥丢了这个账户就没救了，没有社恢、没有平台后门。
2. 票保证的是「不超过票面的钱会离开账户」，不是「买到的东西会回来」。`requireReturn` 能强制输出回账户，管不了价格，agent 照样能买垃圾币。
3. 第五类（身份类）的票是毛流出上限。钱转去 AgentID 钱包之后票就管不着了，`sweep` 回来不冲减 `netOut`，所以这类票要按轮开、开小额。合约另记一笔 `parked[noteId]`（2026-11-25 起），回扫时留住还没结的那部分，免得这一轮的钱被另一轮的回扫拉走。这是记账，不是上限。
4. 接入码泄漏能被抢注。后果是抢占地址和归属被污染，不是丢钱（那个账户里本来没钱）。换一把 `agentKey` 就换一个地址，照样开得出户。缓解靠 deadline（默认 10 分钟）。

### 安全约束

- 网页不做扫码登录 Agentic Wallet。登录只能由用户在自己机器上用币安官方 CLI 完成，我们不碰、不存、不代持会话。
- 授权按币种、按额度，默认只授这一轮要拉回来的那笔，不索取无限额授权。
- gas 不由平台出。bundler 垫付，EntryPoint 从用户的 gas 存款退回。

## 部署纪律

- 本地 / GitHub / 服务器三处同源，服务器只做 fast-forward
- 部署到服务器或主网一律需要 owner 明确确认，不自动触发
