# Decision Case（综合案例）Phase 0–1

## 已落地

- `api/config/strategy-registry.json`：观察池 / 事件 S1 / 判定元数据与回测引用
- `api/src/decision-scoring.js`：流动性分层、策略路由、综合评级（纯函数）
- `api/src/decision-hub.js`：聚合异动 + 观察池，输出 `DecisionCase`
- API：`GET /api/v1/decision/cases`、`GET /api/v1/decision/cases/:id`、`POST /api/v1/decision/feedback`
- 前端 Tab：**综合案例**

## 当前默认（未单独拍板时）

| 项 | 默认 |
|----|------|
| 主哲学 | **parallel**（观察池主路由 + 事件 S2/S1 条件副路由） |
| 判定 | **dual**（生产 `judgeOiSignal` + 回测口径免责声明，不改生产判定） |
| Agent | **deterministic**（不调 LLM；仅结构化卡） |

修改默认：编辑 `strategy-registry.json` 的 `hubDefaults`，或后续环境变量扩展。

## 验证

```powershell
node scripts/test-decision-hub.js
# API 启动后
Invoke-RestMethod http://localhost:3101/api/v1/decision/cases | ConvertTo-Json -Depth 4
```

## Phase 2+（未做）

- Agent LLM 工具 `get_decision_case`
- 回测先验按象限/层级自动挂载 JSON 切片
- Webhook / 推送
