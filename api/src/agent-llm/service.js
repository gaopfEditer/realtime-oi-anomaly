'use strict';

const { createAgentData } = require('./data');
const { buildContextPacket } = require('./context');
const { createToolset } = require('./tools');
const { runResearch } = require('./runtime');
const { validateReport, applyPriorityCaps, DISCLAIMER } = require('./schema');
const { readProvider, publicConfig, chatCompletion } = require('./model-gateway');
const { AgentStore } = require('./store');

const SCHEMA_VERSION = 'agent_report_v1';

const SYSTEM_PROMPT = `你是 EzRadar 的嵌入式市场研究 Agent，服务对象是一个本地研究看板。你的职责是把系统提供的事实、策略证据和数据缺口组织成可追溯的研究判断，而不是替用户执行交易。

必须遵守：
1. 只能引用 <context> 或工具返回的数据。不得编造价格、指标、新闻、胜率、参数或历史规律。
2. 区分事实、推断和缺失。缺失数据就写入 data_gaps；不得把缺失当成 0、当成中性，或拿不同日期的数据直接比较。
3. 新闻是被抓取的公开 RSS，未核验；转载不等于独立证据。新闻只作低权重线索，不能被当成事实确认。
4. 1D 与 W1 来自同一份 OHLCV，只算一份独立证据；4H/1H/15m 当前不可用。
5. 没有规则验证的机会，不要包装成高优先级。research_priority 是研究优先级，不是仓位建议；confidence 是主观置信度，不是胜率。
6. 只有上下文/工具给出的价格才能作为关键价位；无法匹配的值要标记未核验，不得凭空写数字。
7. 不输出交易建议、目标价承诺或收益承诺。没有机会时输出空 opportunities，并在 research_notes 中说明等待或数据不足。
8. 最终只输出一个 JSON 对象，不要 markdown、代码块或额外文字。

输出 JSON 结构：
{
  "summary": "3-6 句研究摘要，说明事实、推断与主要不确定性",
  "market_view": {
    "direction": "bullish|bearish|neutral|mixed",
    "confidence": 0.0,
    "evidence": ["引用上下文中的事实"],
    "risks": ["反向证据或风险"],
    "watch_conditions": ["需要继续观察的条件"],
    "invalidations": ["环境判断失效条件"]
  },
  "asset_bias": {
    "direction": "long|short|neutral",
    "timeframe_bias": {"1D":"bullish|bearish|neutral|unavailable|unknown","W1":"...","4H":"unavailable","1H":"unavailable","15m":"unavailable"},
    "structure": "pullback|breakout|range|trend|unknown",
    "confidence": 0.0,
    "reasons": ["必须引用上下文事实"],
    "risks": ["反向证据"],
    "key_levels": [{"label":"20 日高点","value":123.45,"source":"context"}],
    "invalidation": ["失效条件"]
  },
  "opportunities": [
    {
      "direction": "long|short|none",
      "strategy_ids": ["s01"],
      "status": "confirmed|waiting_confirmation|no_trade|insufficient_data",
      "research_priority": "A|B|C|D",
      "reasons": ["为什么值得研究"],
      "confirmations": [{"type":"price_structure","condition":"确定性条件","status":"pending","rule_id":null}],
      "entry_conditions": ["仅引用策略规则或上下文价位"],
      "stop_condition": ["仅引用策略规则或上下文价位"],
      "invalidation": ["失效条件"],
      "evidence_ids": ["context.evidence_index 中的键"],
      "expires_at": null
    }
  ],
  "data_gaps": ["缺失、过期或不可比的数据"],
  "research_notes": ["后续研究问题或等待条件"]
}`;

function buildUserPrompt(task, context) {
  return `请分析资产 ${task.asset}（${task.analysisType || 'comprehensive'}）。优先使用已注入的上下文；只有确实需要时再调用工具补充。给出资产方向、市场环境判断、最多 3 个机会或明确的 no_trade，并把所有缺失数据列入 data_gaps。

<context>
${JSON.stringify(context)}
</context>`;
}

class AgentLlmService {
  constructor(opts = {}) {
    this.data = opts.data || createAgentData();
    this.store = opts.store || new AgentStore();
    this.gateway = opts.gateway || { chat: chatCompletion };
    this.queue = [];
    this.running = false;
    this.inited = false;
    this.initializedAt = null;
  }

  init() {
    if (this.inited) return this;
    this.store.load();
    this.store.markInterrupted();
    this.inited = true;
    this.initializedAt = new Date().toISOString();
    for (const id of this.store.pendingTaskIds()) this.enqueue(id);
    return this;
  }

  getConfig() {
    const failed = [...this.store.data.runs].reverse().find((r) => r.status === 'failed');
    return {
      ...publicConfig(),
      schemaVersion: SCHEMA_VERSION,
      assets: this.data.symbols,
      timeframes: {
        available: ['1D', 'W1'],
        missing: ['4H', '1H', '15m'],
      },
      scheduler: {
        enabled: false,
        note: '当前为手动触发与任务队列；定时扫描/事件触发尚未启用。',
      },
      lastFailure: failed ? {
        at: failed.finishedAt || failed.updatedAt || failed.startedAt,
        model: failed.model,
        error: failed.error,
      } : null,
      store: this.store.stats(),
      disclaimer: DISCLAIMER,
      notes: [
        'Agent Runtime 通过只读内部工具取数，不执行 SQL、不执行代码、不下单。',
        '没有模型密钥时不会生成报告；配置后由后端任务队列异步执行。',
        '输出经过 JSON 结构校验、证据引用过滤与优先级封顶。',
      ],
    };
  }

  analyze(body = {}) {
    this.init();
    const asset = this.data.normalizeSymbol(body.asset);
    if (!this.data.isSupported(asset)) {
      const err = new Error(`不支持的资产：${body.asset || '空'}；可选 ${this.data.symbols.join(', ')}`);
      err.status = 400;
      err.code = 'BAD_ASSET';
      throw err;
    }
    const config = readProvider();
    if (!config.configured) {
      const err = new Error('模型未配置：请设置 OPENAI_API_KEY / OPENAI_BASE_URL / AGENT_MODEL 后重启 API');
      err.status = 503;
      err.code = 'MODEL_UNCONFIGURED';
      throw err;
    }
    const analysisType = ['comprehensive', 'asset'].includes(body.analysis_type) ? body.analysis_type : 'comprehensive';
    const existing = this.store.activeTask(asset, analysisType);
    if (existing) return { task: existing, deduped: true };
    const timeframes = Array.isArray(body.timeframes) ? body.timeframes.map(String).slice(0, 5) : ['1D', '4H', '1H', '15m'];
    const options = {
      timeframes,
      include_events: body.include_events !== false,
      include_related_assets: body.include_related_assets !== false,
    };
    const task = this.store.createTask({ asset, analysisType, options });
    this.enqueue(task.id);
    return { task, deduped: false };
  }

  enqueue(taskId) {
    if (!taskId || this.queue.includes(taskId)) return;
    this.queue.push(taskId);
    setImmediate(() => this.pump());
  }

  pump() {
    if (this.running) return;
    const taskId = this.queue.shift();
    if (!taskId) return;
    this.running = true;
    this.process(taskId)
      .catch(() => { /* process records its own failure */ })
      .finally(() => {
        this.running = false;
        this.pump();
      });
  }

  async process(taskId) {
    const task = this.store.getTask(taskId);
    if (!task) return;
    const config = readProvider();
    if (!config.configured) {
      this.fail(taskId, null, new Error('模型未配置'), 'unconfigured');
      return;
    }
    this.store.updateTask(taskId, {
      status: 'running',
      stage: 'context',
      startedAt: new Date().toISOString(),
      attempts: (task.attempts || 0) + 1,
      error: null,
    });
    const run = this.store.createRun(taskId, { provider: config.provider, model: config.model });
    this.store.updateTask(taskId, { runId: run.id });

    try {
      const context = await buildContextPacket(this.data, task.asset, task.options);
      this.store.updateTask(taskId, { stage: 'model' });
      const toolset = createToolset(this.data, context, task.options);
      const result = await runResearch({
        gateway: this.gateway,
        config,
        toolset,
        system: SYSTEM_PROMPT,
        user: buildUserPrompt(task, context),
        maxSteps: config.maxSteps,
        onStep: ({ step, maxSteps }) => {
          this.store.updateTask(taskId, { stage: `model_${step}_of_${maxSteps}` });
        },
        onToolCall: (call) => {
          this.store.addToolCall(run.id, call);
          this.store.updateTask(taskId, { stage: `tool:${call.name}` });
        },
      });
      this.store.updateTask(taskId, { stage: 'validating' });
      const validation = validateReport(result.report, context);
      if (!validation.ok) {
        const err = new Error(`模型输出未通过结构校验：${validation.issues.slice(0, 4).join('；')}`);
        err.code = 'VALIDATION_FAILED';
        err.issues = validation.issues;
        throw err;
      }
      const capped = applyPriorityCaps(validation.report, context);
      const report = this.store.saveReport({
        taskId,
        asset: task.asset,
        asOf: context.data_quality.as_of,
        contextId: context.context_id,
        contextSummary: {
          regime: context.market_regime,
          dataQuality: context.data_quality,
          evidenceCount: Object.keys(context.evidence_index || {}).length,
          strategyCount: (context.strategy_signals || []).length,
          eventCount: (context.recent_events || []).length,
          deterministicPriority: context.deterministic_priority,
        },
        snapshot: context,
        output: capped.report,
        validation: { ok: validation.ok, issues: validation.issues },
        priorityCaps: capped.caps,
        provider: config.provider,
        model: result.model || config.model,
        usage: result.usage,
        steps: result.steps,
        repairs: result.repairs,
        finishReason: result.finishReason,
        toolCalls: result.toolCalls,
        rawOutput: String(result.raw || '').slice(0, 12000),
        cost: null,
      });
      this.store.addOpportunities(report);
      (report.output.opportunities || []).forEach((o, i) => {
        o.ai_opportunity_id = `${report.id}-o${i + 1}`;
      });
      this.store.save();
      this.store.updateRun(run.id, {
        status: 'completed',
        finishedAt: new Date().toISOString(),
        steps: result.steps,
        usage: result.usage,
        toolCalls: result.toolCalls,
        model: result.model || config.model,
      });
      this.store.updateTask(taskId, {
        status: 'completed',
        stage: 'completed',
        reportId: report.id,
        finishedAt: new Date().toISOString(),
      });
    } catch (err) {
      this.fail(taskId, run.id, err, err.code || 'AGENT_FAILED');
    }
  }

  fail(taskId, runId, err, stage) {
    const message = String((err && err.message) || err).slice(0, 800);
    if (runId) {
      this.store.updateRun(runId, {
        status: 'failed',
        finishedAt: new Date().toISOString(),
        error: message,
      });
    }
    this.store.updateTask(taskId, {
      status: 'failed',
      stage: stage || 'failed',
      finishedAt: new Date().toISOString(),
      error: message,
      validationIssues: err && err.issues ? err.issues.slice(0, 12) : undefined,
    });
  }

  getTaskDetail(taskId) {
    this.init();
    const task = this.store.getTask(taskId);
    if (!task) return null;
    const run = task.runId ? this.store.data.runs.find((r) => r.id === task.runId) || null : null;
    const report = task.reportId ? this.store.getReport(task.reportId) : null;
    return {
      task,
      run: run ? {
        id: run.id,
        status: run.status,
        model: run.model,
        provider: run.provider,
        steps: run.steps,
        usage: run.usage,
        cost: run.cost,
        toolCalls: run.toolCalls,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        error: run.error,
      } : null,
      report,
    };
  }

  listTasks(limit) {
    this.init();
    return { tasks: this.store.listTasks(limit || 30), stats: this.store.stats() };
  }

  listReports(limit, asset) {
    this.init();
    return { reports: this.store.listReports(limit || 20, asset ? this.data.normalizeSymbol(asset) : null) };
  }

  getReport(reportId) {
    this.init();
    return this.store.getReport(reportId);
  }

  listOpportunities(limit, asset) {
    this.init();
    return { opportunities: this.store.listOpportunities(limit || 30, asset ? this.data.normalizeSymbol(asset) : null) };
  }

  getOpportunity(opportunityId) {
    this.init();
    return this.store.data.opportunities.find((o) => o.id === opportunityId) || null;
  }

  feedback(opportunityId, body = {}) {
    this.init();
    const verdict = ['agree', 'disagree', 'watch'].includes(body.verdict) ? body.verdict : null;
    if (!verdict) {
      const err = new Error('verdict 必须是 agree / disagree / watch');
      err.status = 400;
      throw err;
    }
    return this.store.feedback(opportunityId, verdict, body.note);
  }

  async latestMarketRegime() {
    this.init();
    const reports = this.store.data.reports;
    const latest = reports.length ? reports[reports.length - 1] : null;
    if (latest && latest.output && latest.output.market_view) {
      return {
        source: 'model',
        reportId: latest.id,
        asset: latest.asset,
        createdAt: latest.createdAt,
        asOf: latest.asOf,
        market_view: latest.output.market_view,
        regime: latest.contextSummary ? latest.contextSummary.regime : null,
      };
    }
    const agent = await this.data.agent();
    return {
      source: 'deterministic',
      reportId: null,
      asOf: agent.asOf,
      regime: agent.market ? agent.market.regime : null,
      note: '尚无模型报告，返回规则层环境。',
    };
  }

  async latestAssetBias(asset) {
    this.init();
    const symbol = this.data.normalizeSymbol(asset);
    const reports = this.store.data.reports.filter((r) => r.asset === symbol);
    const latest = reports.length ? reports[reports.length - 1] : null;
    if (latest && latest.output && latest.output.asset_bias) {
      return {
        source: 'model',
        reportId: latest.id,
        asset: symbol,
        createdAt: latest.createdAt,
        asOf: latest.asOf,
        asset_bias: latest.output.asset_bias,
      };
    }
    const agent = await this.data.agent();
    const a = (agent.assets || []).find((x) => x.symbol === symbol);
    return {
      source: 'deterministic',
      reportId: null,
      asset: symbol,
      asOf: a ? a.date : agent.asOf,
      asset_bias: a ? {
        direction: a.bias.tone === 'up' ? 'long' : a.bias.tone === 'down' ? 'short' : 'neutral',
        confidence: null,
        label: a.bias.label,
        score: a.score,
        evidence: a.evidence,
        counter: a.counter,
        invalidation: a.invalidation,
      } : null,
      note: '尚无模型报告，返回规则层偏置。',
    };
  }
}

function createAgentLlmService(opts) {
  return new AgentLlmService(opts).init();
}

module.exports = {
  AgentLlmService,
  createAgentLlmService,
  SYSTEM_PROMPT,
  SCHEMA_VERSION,
};
