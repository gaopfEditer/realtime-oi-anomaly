# EzRadar — 本地加密 OI 异动监控台

本地运行的真实数据监控台：Express API + Next.js 前端，数据来自 Binance 公开合约接口（U 本位永续）。核心链路是 **OI / 价格异动扫描 → 热榜 → 异动后观察池 → 双向入场计划**，用于复盘和研究，不构成投资建议。

## 每日选股卡片池

- 页面：`http://localhost:3000/cards`
- 规则覆盖市场环境、趋势启动、突破回踩、相对强弱、极端反转、缺口，以及交易评估
- 方向、机会和入场确认分开记录；基本面数据未接入时不编造
- 结果写入 `api/data/screen-card-pool.json`
- 接口：`GET /api/v1/screen/cards`，`POST /api/v1/screen/run`
- API 启动后若当天尚未筛选会自动跑一次，之后每 30 分钟检查日期是否变化
- 手动执行：`npm run screen:daily`

## 多周期机会扫描

- 加密货币：`15m` / `1h` / `4h` / `1d`
- 美股、指数、商品、外汇与全球市场：`1h` / `4h` / `1d` / `1w`
- 规则沿用策略库的趋势、反转、压缩突破、回踩、假突破、量价吸收；缺口回补只用于非加密日线
- 回测：信号收盘确认，下一根开盘入场，止损 1.6 ATR，目标 2.8R，持有时间 1.8 倍，单边成本 5bp；双边成本超过止损距离 0.08R 的信号跳过；时间 7:3 训练/验证
- 结果写入 `backtest-results/opportunities/latest.json` 与 `latest.md`
- 页面：`http://localhost:3000/opportunities`
- 接口：`GET /api/v1/opportunities`，`POST /api/v1/opportunities/run`
- API 启动后会自动扫描，默认每小时更新并筛选机会，扫描结束后写入策略健康检查
- 健康检查：`npm run backtest:health`，接口 `GET /api/v1/opportunities/health`
- 历史区间回测：`npm run backtest:range -- --from 2026-11-01 --to 2026-11-30 --symbols BTC,ETH,QQQ,NVDA`
- 区间回测接口：`GET /api/v1/opportunities/backtest`，`POST /api/v1/opportunities/backtest`
- 也可 `npm run scan:opportunities`。`npm run auto` 会在服务未启动时拉起 API/前端，并在结果超过约一小时时补跑
- 若环境有 `CURSOR_API_KEY`，扫描结束后用 Composer 2.5 复核前列机会；模型只读本轮数字，失败时保留规则结果

```powershell
npm run test:opportunities
npm run scan:opportunities
npm run auto
```

## 快速启动

需要 Node.js 18+（当前验证环境 Node 22）。

```powershell
npm run setup
npm run dev
```

一条命令同时拉起 **API（3101）+ 前端（3000）**，`Ctrl+C` 会一起停。需要拆开跑时仍可用 `npm run dev:api` / `npm run dev:frontend`。

若 **3000** 被占用：`npm run dev:alt`（前端改 **3002**）。

- API（本地 dev）：`http://localhost:3101`（`npm run dev:api` 固定 `PORT=3101`，避免与常见占用 3001 的其他 dev 服务冲突）
- 前端：`http://localhost:3000`
- 若 3000 被其他项目占用：`npm run dev:frontend:alt`（**3002**），或直接 `cd frontend; npm run dev:alt`

前端通过 Next.js rewrite 把浏览器里的 `/api/*` 转到 `NEXT_PUBLIC_API_URL`（本地默认 `http://localhost:3101`）。Docker / 生产仍为容器内 `3001`。

自定义 API 端口时同步设置：

```powershell
$env:PORT='3101'; npm run dev --prefix api
$env:NEXT_PUBLIC_API_URL='http://localhost:3101'; npm run dev:frontend
```

## 功能

### 雷达（Radar）
- 实时异动流：价格急涨/急跌、OI 急增/急减，5 分钟桶去重，按幅度排序。
- 三列工作台：异动流 / 热榜（全球、宏观、资金三组榜单）/ 币种速览。
- 每个异动带时间、窗口涨跌幅、OI 变化额、估算主动买卖流、交易所分布。

### 观察池（Watchlist）
OI 异动只说明杠杆在进场/离场，**不直接说明方向**。观察池把“异动事件”变成一条可跟踪的状态机：

`刚侦测 → 确认中 → 构筑中 → 待触发 → 已触发 / 已失效 / 已过期`

每个币种给出：
- 阶段、0–100 评分与 A/B/C 分级；
- OI 结构保留比例、箱体上下沿、ATR、VWAP 偏离、资金费率、量比、24h 成交额；
- 多空两套计划：触发位、止损、T1（2R）、T2（3R）、止损距离、是否已离开触发位；
- 触发量能带：信号 bar / 前 20 根均量必须在 0.9–1.5x，过滤无量假突破和情绪高潮；
- 失效条件清单（OI 回吐、价格破坏、超时、触发后止损）；
- 阶段时间线与触发后的 MFE/MAE 跟踪；
- 清算指标：1 小时多/空强平金额、净压力、5 分钟骤增倍数（Binance `allForceOrders` + OKX `liquidation-orders`，缺失时明确标注）；
- 延续/反转判定：OI/价格四象限、15m/1h 趋势、资金费率拥挤度、强平方向与骤增、VWAP 偏离、OI 保留，输出「延续 / 反转 / 待确认」、置信度、理由与风险；
- 一键移出观察池。

规则细节见 [WATCHLIST_STRATEGY.md](./WATCHLIST_STRATEGY.md)。

### 清算指标 + 延续/反转判定

- 强平数据：Binance `allForceOrders` 与 OKX `liquidation-orders`，轮询观察池、近期异动和主流合约，最多 36 个；事件按 `交易所|时间|方向|价格|金额` 去重，滚动保留 2 小时。
- 聚合口径：`netUsd = 空头强平 − 多头强平`，正值代表空头被挤爆、形成向上买压；同时计算多/空占比、1 小时总量、5 分钟近期量与骤增倍数。
- 判定输入：OI/价格 5m 四象限、15m/1h 趋势、资金费率、强平方向/骤增、VWAP 偏离、OI 保留。
- 输出：`continuation`（延续）/ `reversal`（反转）/ `neutral`（待确认），带方向、置信度（0–88）、执行提示、理由与风险；缺少强平数据时降级为 `oi-only`，置信度封顶 64。
- 判定是风险提示，不改变原有触发规则，也不构成胜率承诺。

纯函数测试：`npm run test:signals`。

### 回测（91 天真实历史 / 51 币）

- 30 天旧结果备份：[backtest-results/30d](./backtest-results/30d)
- 91 天扩容报告：[EXPANDED_BACKTEST_91D.md](./EXPANDED_BACKTEST_91D.md)
- 基线报告：[BACKTEST_REPORT.md](./BACKTEST_REPORT.md)
- 优化报告：[OPTIMIZATION_REPORT.md](./OPTIMIZATION_REPORT.md)
- 形态/量能报告：[MORPHOLOGY_REPORT.md](./MORPHOLOGY_REPORT.md)
- 盈亏比实验：[RR_OPTIMIZATION.md](./RR_OPTIMIZATION.md)
- 分层策略与回测：[LAYERED_STRATEGY.md](./LAYERED_STRATEGY.md)
- 事件级 OI 策略与回测：[EVENT_OI_STRATEGIES.md](./EVENT_OI_STRATEGIES.md)
- S1 止盈止损优化：[S1_EXIT_OPTIMIZATION.md](./S1_EXIT_OPTIMIZATION.md)
- S1 质量过滤与资金分配：[S1_QUALITY_STRATEGY.md](./S1_QUALITY_STRATEGY.md)
- 延续/反转判定策略：`scripts/backtest/judgment-strategy.js` + [backtest-results/judgment](./backtest-results/judgment)（见下）
- 数据：Binance USD-M 官方日归档，5m K 线 + 5m OI
- 区间：2026-08-24 ～ 2026-11-22 UTC，91 个完整交易日；下载从 2026-08-23 开始预热
- 币种：51 个山寨永续 + BTC 过滤；`TONUSDT` 因 OI 缺 42 天被剔除
- 基线：6150 个异动信号 → 930 笔触发；T1 42.2%，止损率 57.8%，平均 -0.142R
- 优化档：577 笔；T1 35.9%，T2 26.4%，止损率 64.1%，平均 -0.018R
- 默认量能档：286 笔；T1 37.0%，T2 25.0%，止损率 63.0%，平均 +0.018R，总 +5.03R，最大回撤 -35.55R
- `rr` 档：271 笔；T1 36.1%，平均 -0.013R，总 -3.43R；91 天里没有优于 0.45 ATR 量能档
- 分段：量能档前 60 天 -0.037R/笔，最后 31 天 +0.246R/笔；正期望集中在最后一个月

```powershell
python scripts\backtest\fetch_history.py --workers 45
npm run backtest:repair
npm run backtest:replay
npm run backtest:replay:optimized
npm run backtest:replay:volume
npm run backtest:replay:rr
npm run backtest:period
npm run backtest:layered
npm run backtest:event-study
npm run backtest:event-strategies
npm run backtest:event-param
npm run backtest:event-placebo
npm run backtest:optimize
npm run backtest:validate
npm run backtest:morphology
npm run backtest:morphology:validate
npm run backtest:morphology:windows
```

观察池默认继续使用 `VOLUME_STRATEGY`（0.45 ATR，0.9–1.5x 触发量能带）；如需对照：
```powershell
$env:WATCH_STRATEGY_PROFILE='optimized'   # 91 天 577 笔，负期望
$env:WATCH_STRATEGY_PROFILE='rr'          # 91 天 271 笔，未复现 30 天优势
$env:WATCH_STRATEGY_PROFILE='legacy'      # 旧规则
```

### 延续 / 反转判定策略回测（事件级）

判定本身是提示，不是入场系统。为了验证它能否变成可执行规则，这里把判定接在 **6150 个 5m OI 异动**（`backtest-results/event-study/events.json`）上做了事件级回测：

- 判定发生在异动 bar 收盘；下一根 5m 开盘入场；1.0 ATR 止损，2.5R 止盈，最多持有 4h；同一币种不重叠；往返成本 0.12%。
- 表中胜率为 **净R > 0** 的占比，总R 与回撤均以 R 为单位。
- 历史归档只有 5m K 线 + 5m OI，没有资金费率和逐笔强平：判定按 `oi-only` 降级，置信度上限 64，反转分支样本天然偏少。
- 结果写入 `backtest-results/judgment/judgment-strategy.json`，窗口按 `w1/w2/w3` 各约 30 天，训练段前 45 天、验证段后 46 天。

回测得出的可执行规则：

| 象限 | 判定 | 动作 |
|------|------|------|
| OI↑ 价↑ | 增仓推动 | 做多 |
| OI↓ 价↓ | 减仓下跌 | 做空 |
| OI↑ 价↓ | 增仓吸收/背离 | **做多**（不是延续做空） |
| OI↓ 价↑ | 空头回补/背离 | **做空**（不是延续做多） |

即：**方向只看 OI 变化**（增仓做多、减仓做空），价格方向用于区分同向延续和背离反转。

**等 15 分钟再做判定会丢掉优势：**

| 规则 | 笔数 | 胜率 | 平均R | 总R | 最大回撤 | t |
|------|-----:|-----:|------:|-----:|--------:|--:|
| 延续 · 全部 | 3179 | 27.7% | -0.233 | -742 | -771R | -8.6 |
| 反转 · 全部 | 17 | 52.9% | +0.547 | +9.3 | -2.5R | 1.3 |

**异动当根即时判定，按象限分开看：**

| 规则 | 笔数 | 胜率 | 平均R | 总R | 最大回撤 | t |
|------|-----:|-----:|------:|-----:|--------:|--:|
| 判定方向（延续+反转） | 3553 | 56.0% | +0.733 | +2605 | -92R | 25.4 |
| 同向象限：OI↑价↑做多 / OI↓价↓做空 | 2482 | 76.1% | +1.435 | +3561 | -95R | 48.3 |
| 背离象限，仍按判定方向 | 1215 | 4.3% | -1.056 | -1283 | -1283R | -54.0 |
| **背离象限，改按 OI 方向**（OI↑价↓做多 / OI↓价↑做空） | **1744** | **70.9%** | **+1.256** | **+2190** | **-53R** | **33.0** |
| **四象限统一按 OI 方向** | **4750** | **74.2%** | **+1.372** | **+6515** | **-130R** | **62.1** |

- 背离象限反转规则：训练段 +1.474R、验证段 +0.887R；w1/w2/w3 分别为 +1.399 / +1.241 / +0.976R。
- 四象限统一规则：训练段 +1.536R、验证段 +1.126R；w1/w2/w3 分别为 +1.472 / +1.425 / +1.098R。
- 对照基线 S1（OI 方向 + T2/T3 过滤）：2903 笔，胜率 77.4%，平均 +1.491R，回撤 -90.31R，t=55.1。

结论：

1. **判定必须在异动当根做**。延后 15 分钟等结构显形，延续样本从 +0.73R 掉到 -0.23R，说明 OI 异动的初始延续窗口很短。
2. **“OI 与价格同向”才是延续**（OI↑价↑ / OI↓价↓）；这两个象限按判定方向做有优势。
3. **“OI 与价格背离”在历史数据里是反转/吸收，不是延续**：OI↑价↓ 应做多、OI↓价↑ 应做空，独立 1744 笔样本 +1.256R，回撤仅 -53R。
4. 因此可执行的规则是 **四象限统一按 OI 方向**：OI 增 → 做多，OI 减 → 做空；价格方向只用于分类和过滤，不改变方向。
5. 当前生产版 `judgeOiSignal` 仍把 `oi_up_price_down` / `oi_down_price_up` 标成价格方向的 `continuation`，与本回测相反；本次只记录结论，未改动生产判定与 `scripts/test-signals.js`。
6. 强平驱动的反转分支（多/空踩踏、骤增）无法用现有历史数据验证，17 笔反转样本不足以说明问题。

**把判定当作观察池触发的过滤器（overlay）：**

| 档位 | 过滤 | 笔数 | T1 | 平均R |
|------|------|-----:|----:|------:|
| optimized | 全部 | 577 | 35.9% | -0.018 |
| optimized | 判定一致 | 415 | 33.3% | -0.088 |
| optimized | neutral | 128 | 41.1% | +0.130 |
| volume | 全部 | 286 | 37.0% | +0.018 |
| volume | 判定一致 | 197 | 36.3% | -0.004 |
| volume | neutral | 69 | 39.4% | +0.100 |

- `neutral` 的 +0.10～0.13R 不稳定：optimized 训练/验证 +0.119 / +0.146R，但 w1 为 -0.037R；volume 训练 +0.219R、验证 -0.097R。
- 结论：判定适合作为**事件级方向过滤/风险提示**，不适合给现有箱体触发规则加分。

```powershell
npm run backtest:judgment
npm run backtest:judgment-overlay
```

### 策略（Strategy）
「策略」页签把判定策略与回测结果直接展示在界面里，先看证据再决定是否组合新规则：

- 四象限动作表：OI↑价↑做多 / OI↓价↓做空 / OI↑价↓做多 / OI↓价↑做空；
- 即时判定分规则对比，含笔数、胜率、平均 R、总 R、回撤、t 值、训练/验证段与三段 30 天窗口；
- 延后 15 分钟的负结果、5/10/15/20/30 分钟判定时点敏感性；
- 判定作为观察池触发过滤器的 overlay 结果；
- 数据边界：oi-only、缺资金费率与逐笔强平、反转样本不足、总 R 不等于实盘资金曲线。

数据来自仓库内静态回测 JSON，不参与实时轮询；点右下「刷新」重新读取。没有回测文件时页面会提示先运行哪条命令。

### 资产（Asset Board）
「资产」页签是 50 个代表性资产的行情看板，用来先判断环境，再回看雷达异动：

- 5 个分组：核心指数与宏观（10）、美股龙头（15）、币圈核心与热门（12）、商品与外汇（7）、全球市场（6）；
- 每个资产带监控级别（核心 / 龙头 / 观察）与属性标签（趋势、清算、避险、事件驱动等），行悬停显示驱动因素；
- 顶部给出上涨/下跌广度、风险资产均值、避险资产均值，以及 VIX、DXY、美债 10Y 与当日最大异动；
- 支持按代码/名称/属性搜索、按监控级别过滤，30 秒自动刷新，也可手动刷新。

行情来自 TradingView 扫描快照（一次请求批量取 50 个代码），资产清单在 `api/config/assets.json` 中维护，增删资产不需要改代码。字段包含 `group`、`monitor`、`risk`、`tv`、`tags`、`drivers`。指数、外汇、利率与部分期货没有成交额，页面显示 `—`。

### 研究（Research）

「研究」页签用日线历史回答三个问题：当前处于什么状态、历史上类似状态之后怎么走、现在有哪些规律正在触发。**全部是描述性统计，不是交易信号**。

- **当前状态**：13 个核心资产（BTC、ETH、QQQ、SPY、GLD、TLT、IWM、SMH、HYG、NVDA、VIX、US10Y、DXY）的 1D / 5D / 20D 收益、20 日区间位置、RSI14、量比、ATR 分位，以及规则化状态（趋势偏多 / 偏空 / 高位过热 / 低位承压 / 波动压缩 / 区间震荡）。
- **规律库**：10 条可计算规律——连续上涨 / 下跌 ≥3 根、放量突破 20 日高点、高位放量滞涨、低位放量承接、ATR P95、向上 / 向下偏离 MA20 ≥2 ATR、单日大涨 / 大跌（近 2 年 P95/P5）。每条给出跨资产合并样本、5 日胜率与平均收益、10 日平均、MFE/MAE、时间 7:3 的训练 / 验证胜率，以及当前触发的资产。
- **历史相似状态**：BTC / QQQ / GLD 用近 250 日 z-score（收益、区间位置、量比、RSI、ATR）找最近的 40 个交易日，输出 5 日胜率、平均收益、先涨 / 先跌 / 无方向占比、MFE/MAE 与最近匹配日期。候选日与当前至少间隔 10 日，前视从下一交易日开盘开始。
- **跨市场相关**：BTC / QQQ / GLD / DXY / US10Y / VIX 的 30 日收益率相关矩阵（90 日在悬停里），并给出 BTC–QQQ 90 日相关。US10Y 用的是收益率变化。
- **机会清单**：把正在触发的规律按「历史优势 × 样本量 × 环境一致度」排序；单资产样本不足 8 时退回跨资产合并统计并标记 `*`。页面明确写出「不是交易信号」。
- **环境判断**：Risk On / Risk Off / 分化 / 波动压缩 / 待确认，由 QQQ、BTC 的 5 日收益与 VIX 5 日变化等规则组合，并列出判定依据。

数据来源：Nasdaq 历史日线（ETF / NVDA 个股）、FRED 日度序列（VIXCLS / DGS10 / DTWEXBGS）、Binance 现货日线（BTC / ETH）。首次请求约十几秒，之后内存缓存 30 分钟、磁盘缓存 12 小时；页面不参与实时轮询，右下角手动刷新。

已知边界：只有日线，没有 8H/4H；TradFi 没有 OI、期权持仓与 COT；最新一根日线可能未收盘；样本包含多轮单边行情，平均收益有阶段偏差；规律库存在多重检验与样本重叠风险。仓库不提供任何投资建议。

### 策略库（Strategy Library）

「策略库」页签把策略做成「模板 × 资产 × 市场状态」的组合，而不是给每个资产写死一套规则。回测复用「研究」模块的日线历史，口径为日线、信号次日开盘入场。

- **10 个模板（S01–S10）**：多周期趋势共振、极端涨跌反转、波动率压缩突破、突破回踩确认、假突破反转、OI 四象限与清算反转、量价异常与吸收、相对强弱与板块轮动、BTC/QQQ 跨市场联动、美股缺口与开盘区间。
- **市场状态**：趋势上行 / 趋势下行 / 震荡 / 波动压缩 / 极端，可叠加；标签按「极端 > 趋势 > 压缩 > 震荡」取主状态。只有模板适配的状态才计入过滤统计。
- **回测口径**：信号日收盘判定，次日开盘入场；止损 1.5 ATR、目标 2R、最长 10 根日线；缺口模板以开盘入场、前收盘为目标、1 ATR 止损、最多 2 根。单边成本 5bp，未建模滑点；同一资产同一策略不重叠。
- **评价指标**：交易数、胜率、期望 R、PF、平均盈亏 R、最大回撤（R）、MFE/MAE、Sharpe、连续亏损，以及时间 7:3 的训练 / 验证和近 90 日表现。状态过滤统计是同一非重叠交易序列的子集，因此过滤后交易数更少。
- **状态标签**：历史正优势 / 样本外无优势 / 近期衰减 / 样本不足。近 90 日只作衰减提示，不参与评级；评级门槛为过滤后 ≥30 笔。
- **适配矩阵**：12 个策略类别 × 6 类资产的 优先 / 适合 / 条件 / 期权 / 期货，是研究优先级，不是收益排名。
- **今日候选**：当日触发、单资产样本 ≥8 且历史期望为正才进入候选；不满足的信号在页面标为「弱优势」。近 10 日触发单独作为历史记录展示，不当作可执行信号。
- **S06**：当前日线库不含 OI / 资金费率 / 清算历史，模板以既有 5m 事件级回测结果作为证据（来源 `backtest-results/judgment/judgment-strategy.json`），不是本页日线重算。
- **数据**：复用 Nasdaq / Binance 日线历史缓存（12h）；页面载荷缓存 30 分钟，`?force=1` 强制重建（历史仍走 12h 缓存）。
- **边界**：只有日线，8H/4H、盘前 / 开盘区间、期权 Gamma、COT、事件日历未接入；参数固定未做优化；最新日线可能未收盘。仓库不提供任何投资建议。

### 决策看板（Decision）

「决策」页签把已有数据收敛成一条决策链：市场环境 → 资产偏置 → 机会雷达 → 结果复盘。它不新增策略统计，所有机会都必须关联「策略库」模板。

- **市场环境**：从美股风险（QQQ / SPY / IWM / VIX）、加密风险（BTC / ETH）、宏观流动性（DXY / US10Y / TLT）、避险与信用（GLD / HYG / VIX 分位）、板块强弱（SMH / IWM 相对收益）、波动状态（QQQ ATR 分位）六个维度规则打分，给出风险偏好 / 风险规避 / 股币分化 / 波动压缩 / 中性，并同时展示支持证据、反向证据与失效条件。
- **资产偏置**：BTC、ETH、QQQ、NVDA、GLD（XAU 代理）、SPY、SMH、IWM、TLT、HYG 的 1D 评分（EMA20/50、5 / 20 日动量、RSI14、区间位置、量能），含关键价位、反向证据、失效条件，以及同一评分规则的历史 5 日方向命中率（样本内）。4H / 1H 无数据，页面明确标记「未接入」，不用日线冒充多周期共振。
- **机会雷达**：触发 = 策略库当日信号，次日开盘执行；等待 = 方向偏置已形成但策略入场条件未满足，直接引用对应策略的入场 / 失效规则；冲突 = 策略方向与资产偏置相反，只记录不推荐。触发但该资产历史期望 ≤0 时标记「资产样本弱」。
- **结果复盘**：近 10 日策略触发按 1.5 ATR 止损、2R 目标、最多 10 根日线、先止损后目标，统计待开盘 / 持有中 / 已达目标 / 已止损与当前 R。
- **判断台账**：每次构建把当日各资产偏置快照写入 `api/data/decision-ledger.json`，5 根日线后自动评估方向命中，保留判断当时的行情，避免只记录结论。
- **数据**：复用研究与策略库的日线历史（新增 NVDA 纳斯达克个股日线，只补缺失序列）；页面载荷缓存 30 分钟，`?force=1` 重建。
- **边界**：只有日线，盘中触发与多周期共振未实现；黄金用 GLD 代理 XAU；台账是研究记录，不含滑点、容量与资金管理。仓库不提供任何投资建议。

### Agent 决策台（Agent）

「Agent」页签不做新的行情计算，也不替代指标、策略扫描或入场规则。它只把决策层的偏置、策略库的回测、日线结构和公开新闻编排成研究包：**事实包 → 交叉验证 → 机会评级 → 研究记忆**。

- **角色边界**：页面顶部明确写出「本版由规则做实编排、交叉验证、评级与记忆」。当前没有接入大模型，`agent.mode=deterministic`、`agent.model=null`；不生成胜率、参数或历史规律，也不输出交易建议。
- **五维评级（25/20/20/20/15）**：策略质量 25（资产级期望 / 样本 / 样本外）、周期共振 20（1D + W1）、量价确认 20、环境匹配 20、信息支持 15。某一维数据不可用时**重新归一化权重，不按 0 分处理**；信息源全挂时不把「没新闻」当成利空。
- **周线 W1**：由同一份日线合成，只使用上一完整周，排除当前未走完的周；1D 与 W1 来自同一 OHLCV，只计一份独立证据。4H/1H 仍标「未接入」。
- **硬性封顶**：策略方向与环境相反 → B；资产级期望 ≤0 → C；1D/W1 冲突 → B；资产样本 <30 → 不允许 A；数据过期 >5 日 → B；独立证据 <2 → B；薄弱 / 弱优势状态 → C；策略衰减 → B。A 级还要求综合分 ≥74、样本 ≥30、独立证据 ≥2 且无冲突。
- **新闻核验**：Yahoo Finance、MarketWatch、Cointelegraph、美联储 4 个公开 RSS；仅取 72 小时内标题 / 摘要，按关键词映射资产。标签只有「单一来源，未核验」与「多域出现，未独立核验」，转载不算独立证据，也不做真伪判断。
- **P0–P3 变化**：P0 环境切换 / 主线反转；P1 新增 A/B 机会；P2 状态失效或触发、机会消失；P3 其他评级变化。只和上一份日快照比较，不推送原始信号噪音。
- **研究记忆**：`api/data/agent-memory.json` 保存市场快照、研究日志、机会跟踪与实验队列；触发机会按次日开盘、1.5 ATR 止损、2R 目标、最多 10 根日线先止损后目标评估，等待 / 冲突机会按 5 日方向评估。实验队列只登记假设，未回测前不影响评分。
- **数据与接口**：复用决策 / 策略库 / 日线历史，载荷缓存 30 分钟，`?force=1` 重建；接口 `GET /api/v1/agent`。
- **边界**：没有大模型与事件真伪核验；新闻只是低权重线索；只有日线，没有盘中触发与 4H/1H 共振；黄金用 GLD 代理 XAU；实验队列不是回测结果。仓库不提供任何投资建议。
- 同一页面的「AI 研究助手」面板是独立的可选模块（需后端配置模型密钥）：上面的编排仍是确定性结果，AI 报告只做研究结论与证据整理，两者不互相覆盖。

### AI 研究助手（后端原生 Agent）

Agent 页顶部的「AI 研究助手」不是聊天框：模型只是在后端读取既有数据、按结构化格式输出研究结论，数据读取与结论校验都由后端掌握。未配置模型密钥时面板只显示未配置状态，不会发起调用。

- **只读工具**：12 个内部工具（资产属性、多周期快照、指标、价格结构、策略扫描 / 定义 / 表现、历史相似行情、新闻检索 / 详情、活跃机会、外部观点）。模型不能写 SQL、不能传表名或文件路径；参数由后端校验。`search_external_opinions` 在未配置 Grok 外部研究时返回 `available:false`，不伪造观点。
- **Context Packet**：每次任务先由后端组装上下文（决策层偏置、策略库回测、1D / W1 结构、关联资产、72h 新闻、证据索引），带 `context_id`、`snapshot_time`、`data_version` 与 `data_quality`；4H / 1H / 15m 明确标记 `missing`，缺失不当 0；1D 与 W1 来自同一 OHLCV，只算一份独立证据。
- **结构化报告**：模型最终必须输出 JSON（摘要 / 市场环境 / 资产偏置 / 机会 / 数据缺口 / 研究备注 + 固定免责声明）。后端校验结构，过滤上下文里不存在的证据 ID 和策略 ID；关键价位与上下文数值偏差超过 0.2% 时标为未核验。
- **优先级封顶**：有确定性基线时以基线评级封顶；无基线时 AI 机会封顶 C；无关联策略封顶 C；独立证据 <2 或行情过期封顶 B；封顶原因与 `priority_capped` 一起写入报告。AI 置信度只代表模型主观判断，不是胜率。
- **任务与审计**：分析请求进入进程内队列（单并发），任务状态 queued / running / completed / failed；报告随 `context_snapshot` 保存，工具调用、tokens、耗时、模型名逐条记录；服务重启时 running 任务标记失败，queued 任务恢复。
- **人工反馈**：每个 AI 机会可标记 同意 / 继续观察 / 不同意，带备注写入存储，供后续评估。
- **接口**：`/api/agent/*`（见下表）；配置只读，修改必须通过后端环境变量（`AGENT_*` / `OPENAI_*` / `XAI_*`，见 `.env.example`），面板不返回密钥。
- **边界**：当前只有单 Agent + 确定性工具，没有多专家分工、定时调度与事件触发；Grok 外部研究未接入；只有日线数据；模型调用成本只记录 token 数，未折算费用；新闻未核验，转载不算独立证据。仓库不提供任何投资建议。

### 币种详情
`/coin/[symbol]`：OI 序列、5m K 线、VWAP、资金费率、多空比、清算分布、分交易所 OI，以及清算摘要与延续/反转判定面板。

## API

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/` | 健康检查，含数据源、币种数、观察池活跃数 |
| GET | `/api/v1/overview` | 市场总览（含 `liquidations` 强平汇总与 `signalStats` 延续/反转计数） |
| GET | `/api/v1/anomalies` | 异动流（支持窗口/类型/搜索；OI 异动带 `liquidation` 与 `judgment`） |
| GET | `/api/v1/oi-moves` | OI 异动专用流（带 `liquidation` 与 `judgment`） |
| GET | `/api/v1/liquidations` | 公开强平汇总 + 强平额最高的合约 |
| GET | `/api/v1/liquidations/:symbol` | 单币强平摘要 + 当前延续/反转判定（`BTC` / `BTCUSDT` 均可） |
| GET | `/api/v1/backtest/judgment` | 判定策略回测摘要（读 `backtest-results/judgment/*.json`，文件缺失时返回 `available:false`） |
| GET | `/api/v1/assets` | 主要资产看板（读 `api/config/assets.json` + TradingView 快照，25s 缓存；支持 `?force=1`） |
| GET | `/api/v1/research` | 规律观察与机会发现（Nasdaq / FRED / Binance 日线，载荷缓存 30min；`?force=1` 重建载荷，历史缓存仍为 12h） |
| GET | `/api/v1/strategies` | 全球策略库（10 个模板 × 资产 × 状态的回测与候选，复用日线历史，载荷缓存 30min；`?force=1` 重建） |
| GET | `/api/v1/opportunity-board` | **实时机会** 全表矩阵：`agent`（规则评判）+ `backtest`（OI 判定类型挂 judgment 回测）；`?interval=15m\|1h` |
| GET | `/api/v1/tf-focus` | 单标的/观察池列表（详情见 `:symbol`） |
| GET | `/api/v1/tf-focus/:symbol` | 多周期结构（形态/量能/判定，非涨幅）；`?anchor=15m\|1h\|4h\|1d` |
| POST | `/api/v1/tf-focus/agent` | 跨周期确定性辅助 `{ symbol, anchorTf, question? }` |
| GET | `/api/v1/decision/cases` | **综合案例**（OI 异动 + 观察池 + 策略路由 + 规则综合评级；`?q=&limit=`） |
| GET | `/api/v1/decision/cases/:id` | 单张 Decision Case 详情 |
| POST | `/api/v1/decision/feedback` | 案例反馈 `{ caseId, action: agree\|watch\|skip, note? }` → `api/data/decision-case-feedback.json` |
| GET | `/api/v1/decision` | 决策看板（市场环境 / 资产偏置 / 机会状态 / 判断台账，复用策略库与日线历史，载荷缓存 30min；`?force=1` 重建） |
| GET | `/api/v1/agent` | Agent 研究编排（五维评级 / 新闻核验 / P0–P3 变化 / 研究记忆，复用决策与策略输出，载荷缓存 30min；`?force=1` 重建） |
| GET | `/api/agent/config` | AI Agent 配置（provider / model / baseHost / 是否已配置；不返回密钥） |
| POST | `/api/agent/analyze` | 发起资产分析，立即返回 `task_id`；body：`{ asset, timeframes?, include_events?, include_related_assets?, max_steps? }` |
| GET | `/api/agent/tasks`、`/api/agent/tasks/:id` | 任务列表 / 任务进度与结果 |
| GET | `/api/agent/reports`、`/api/agent/reports/:id` | 结构化研究报告列表 / 详情（含上下文快照与校验问题） |
| GET | `/api/agent/market-regime`、`/api/agent/asset-bias?asset=` | 最新模型市场环境 / 资产偏置；无模型报告时回退确定性数据并标 `source` |
| GET | `/api/agent/opportunities`、`/api/agent/opportunities/:id` | AI 机会列表 / 详情 |
| POST | `/api/agent/opportunities/:id/feedback` | 人工反馈：`{ action: agree/watch/disagree, note? }` |
| GET | `/api/v1/hot-boards` | 热榜（全球 / 宏观 / 资金） |
| GET | `/api/v1/rankings` | VIP 榜单（`VIP_REQUIRED=true` 时需 token） |
| GET | `/api/v1/coins` | 币种列表 |
| GET | `/api/v1/coins/:symbol` | 币种详情 |
| GET | `/api/v1/watchlist?stage=&q=&limit=` | 观察池列表；`stage=active/all/detected/...` |
| GET | `/api/v1/watchlist/:symbol` | 单个观察条目 |
| POST | `/api/v1/watchlist/:symbol/dismiss` | 手动移出观察池 |
| POST | `/api/auth/login` | 演示登录 |
| GET | `/api/v1/config` | 前端配置（轮询、榜单窗口、观察池阶段） |

`VIP_REQUIRED=false`（默认）时全部开放；设为 `true` 时非 VIP 的观察池只返回前 3 条。

## 数据与运行机制

- 数据源：Binance Futures 公开接口（ticker、5m/1h/4h/1d OI、5m K 线、资金费率、多空比、清算等）。网络不可用时降级到内置演示数据，前端会显示 `dataSource`。
- 轮询：ticker 8s、OI/K 线 40s、榜单与观察池 20s；前端轮询 10s。
- 观察池持久化：`api/data/watchlist.json`，每 60s 落盘，重启后恢复 6 小时内未过期条目。
- 配置：复制 `.env.example` 为 `.env` 可选；`JWT_SECRET`、`VIP_REQUIRED`、可选的 `WATCH_STORE_PATH`，以及 `WATCH_STRATEGY_PROFILE`（默认 `volume`，可设 `optimized` 或 `legacy`）。
- 若健康检查返回 `dataSource=seed`，说明本机访问 `fapi.binance.com` 失败（常见于网络限制）。启动前设置可达的镜像/代理地址：`$env:BINANCE_FAPI='https://your-mirror.example.com'`。服务会先启动、后台重试，不会因为数据源不可达而打不开。
- 资产看板行情来自 TradingView 扫描快照（`scanner.tradingview.com`），与 Binance 是否可达无关；服务端缓存 25s，前端 30s 轮询。快照失败时沿用上一次成功结果并在页面标记 `延迟`。
- 研究页历史数据来自 Nasdaq（ETF 日线）、FRED（VIX / 美债 / 美元日度）与 Binance 现货（BTC / ETH 日线），首次请求抓取全量并写入 `api/data/research-history.json`；12 小时内复用磁盘缓存，页面载荷缓存 30 分钟。与实时 OI 轮询相互独立。
- 策略库复用同一份日线历史，在 API 内按模板逐资产计算非重叠交易，统计含 5bp/边成本、时间 7:3 训练/验证与近 90 日窗口；S06 读取既有 `backtest-results/judgment/judgment-strategy.json` 作为 OI 证据。
- 决策看板复用策略库输出与同一份日线历史；新增资产时只补缺失序列。每次构建把当日偏置快照写入 `api/data/decision-ledger.json`，5 根日线后回填方向命中，用于后续评估判断质量。
- Agent 复用决策 / 策略库 / 日线历史，不重复计算指标；新闻来自公开 RSS，72 小时外不参与信息加分。研究记忆写入 `api/data/agent-memory.json`（快照 / 日志 / 机会跟踪 / 实验队列均有条数上限），机会跟踪按次日开盘与固定止损 / 目标评估。
- AI 研究助手复用同一份决策 / 策略 / 日线 / 新闻数据，模型只通过 12 个只读工具与预组装上下文取数。任务、运行记录、报告、机会与反馈写入 `api/data/agent-llm-store.json`（有上限，原子写入）；任务在进程内排队、单并发，不在 HTTP 请求里等待模型。模型密钥只从后端环境变量读取（`AGENT_*` / `OPENAI_*` / `XAI_*`）。

## 验证

```powershell
# 观察池引擎单测（合成 K 线/OI，不依赖网络）
npm run test:watch

# Agent 周线 / 新闻 / 评级单测（不依赖网络）
npm run test:agent

# AI Agent 结构校验 / 工具循环 / 存储单测（不依赖网络与模型）
npm run test:agent-llm

# 接口自检（API 已启动）
npm run verify

Invoke-RestMethod http://localhost:3101/ | ConvertTo-Json -Compress
Invoke-RestMethod "http://localhost:3101/api/v1/watchlist?stage=active" | ConvertTo-Json -Depth 6
```

前端构建：

```powershell
cd frontend
npm run build
```

## 目录

```
api/src/index.js          Express、数据源、异动扫描、热榜、币种详情、路由
api/src/watchlist.js      异动后观察引擎（阶段机/评分/双向计划/失效/持久化）
api/src/signals.js        强平聚合与延续/反转纯函数判定
api/src/research.js       日线历史抓取、特征/规律/相似状态/相关性计算
api/src/strategies.js     策略模板、日线回测引擎、状态过滤、适配矩阵与候选扫描
api/src/decision.js       市场环境、资产偏置、机会状态机与判断台账
api/src/decision-hub.js   OI 综合案例编排（异动 + 观察池 + 策略路由）
api/src/decision-scoring.js  案例评级与 strategy-registry 纯函数
api/config/strategy-registry.json  策略/回测元数据（只读引用）
api/src/agent.js          Agent 研究编排：周线、五维评级、新闻核验、变化与记忆
api/src/agent-llm/        AI 研究助手：模型网关 / 只读工具 / 上下文 / 运行循环 / 校验 / 存储 / 路由
api/config/assets.json    50 个主要资产配置（分组 / 级别 / 属性 / 驱动）
api/data/                 观察池 / 研究历史 / 决策台账 / Agent 记忆 / AI 报告缓存（运行时生成）
frontend/app/page.jsx     雷达 / 观察池 / 策略 / 策略库 / 资产 / 研究 / 决策 / Agent 页面
frontend/app/coin/        币种详情
frontend/app/globals.css  暗色主题与全部布局
scripts/test-signals.js   强平/判定纯函数单测
scripts/test-watchlist.js 观察引擎单测
scripts/test-agent.js     Agent 周线 / 新闻 / 评级单测
scripts/test-agent-llm.js AI Agent 结构校验 / 工具循环 / 存储单测
scripts/backtest/judgment-strategy.js  判定事件级回测
scripts/backtest/judgment-overlay.js   判定作为观察池过滤器的回测
scripts/verify.js         接口自检
WATCHLIST_STRATEGY.md     观察与入场策略说明
```

## 已知边界

- 观察池基于 5m K 线与 40s OI 轮询，**不是逐笔/逐档数据**；小市值币种的插针、滑点和假突破无法只靠这些数据完全过滤。
- 资金费率、多空比、清算数据来自公共接口，存在延迟；极端行情下接口可能限流。
- 评分用于排序和“值不值得继续看”，不是胜率预测。
- 资产看板使用 TradingView 公共扫描接口，属于非官方接口，可能变更或限流；行情是快照，不是逐笔。
- 资产池是静态配置；热门资产自动发现、滚动相关性与行为画像尚未实现。
- 研究页只有日线历史，没有 8H/4H；TradFi 没有 OI、期权持仓与 COT；最新日线可能未收盘，规律触发会随盘中变化。
- 研究页的规律库是描述性统计，样本存在多重检验与阶段偏差，不能当成胜率承诺。
- 决策看板只有 1D 偏置与收盘确认信号，4H/1H、盘中止损与多周期共振未接入；台账命中率是样本内累计，不是实盘业绩。
- Agent 当前是确定性研究编排，没有大模型推理；新闻标题未核验、转载不独立；实验队列只登记假设，未自动回测；A/B/C/D 是研究优先级，不是收益承诺。
- AI 研究助手需要后端配置模型密钥才会生成报告；未配置或调用失败时任务明确失败，不产出占位结论。当前没有定时扫描 / 事件触发（scheduler 未启用）、没有多 Agent 专家分工、没有 Grok 外部研究；4H / 1H / 15m 缺失；AI 优先级经封顶后仍只是研究优先级，不是持仓建议。
- 本项目仅用于本地研究与技术学习，不提供任何投资建议。
