# EzRadar — 本地加密 OI 异动监控台

本地运行的真实数据监控台：Express API + Next.js 前端，数据来自 Binance 公开合约接口（U 本位永续）。核心链路是 **OI / 价格异动扫描 → 热榜 → 异动后观察池 → 双向入场计划**，用于复盘和研究，不构成投资建议。

## 快速启动

需要 Node.js 18+（当前验证环境 Node 22）。

```powershell
npm run setup
npm run dev:api
```

另开一个终端：

```powershell
npm run dev:frontend
```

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

### 资产研究（Research）
顶栏「资产研究」是从 [task-os](https://github.com/gaopfEditer/task-os) 提交 `5f5f49c` 迁入的只读快照，不接实时轮询，也不重算数字。

- 大涨大跌：`/?tab=research&pane=vol`。波动快照 `frontend/public/data/asset-research/vol-2026-12-07-1032.json`（冻结 2026-12-07 10:32:26 香港时间），含反转报告、最新会话、主要资产均值、一二梯队币。
- 小币种 OI 异动：`/?tab=research&pane=oi`。快照 `frontend/public/data/asset-research/oi-anomaly.json`，含异动流与下午/live 热榜。
- 页首黄条沿用快照里的口径：样本频率不是期望值，不构成交易建议；OI 只说明杠杆在动，单独不给方向。

```powershell
npm run test:asset-research
```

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

## 验证

```powershell
# 观察池引擎单测（合成 K 线/OI，不依赖网络）
npm run test:watch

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
api/data/                 观察池落盘（运行时生成）
frontend/app/page.jsx     雷达 / 观察池 / 全球 页面
frontend/app/coin/        币种详情
frontend/app/globals.css  暗色主题与全部布局
scripts/test-signals.js   强平/判定纯函数单测
scripts/test-watchlist.js 观察引擎单测
scripts/backtest/judgment-strategy.js  判定事件级回测
scripts/backtest/judgment-overlay.js   判定作为观察池过滤器的回测
scripts/verify.js         接口自检
WATCHLIST_STRATEGY.md     观察与入场策略说明
```

## 已知边界

- 观察池基于 5m K 线与 40s OI 轮询，**不是逐笔/逐档数据**；小市值币种的插针、滑点和假突破无法只靠这些数据完全过滤。
- 资金费率、多空比、清算数据来自公共接口，存在延迟；极端行情下接口可能限流。
- 评分用于排序和“值不值得继续看”，不是胜率预测。
- 本项目仅用于本地研究与技术学习，不提供任何投资建议。
