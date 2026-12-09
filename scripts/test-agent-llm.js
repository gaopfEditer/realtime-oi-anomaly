'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { extractJson, validateReport, applyPriorityCaps } = require('../api/src/agent-llm/schema');
const { runResearch } = require('../api/src/agent-llm/runtime');
const { AgentStore } = require('../api/src/agent-llm/store');

function plan(name) {
  console.log(`- ${name}`);
}

const ctx = {
  asset: 'QQQ',
  evidence_index: {
    bias: '偏空 -3.86',
    regime: '风险规避 -3',
    'strategy:s01': 'S01 多周期趋势共振',
  },
  strategy_signals: [{ id: 's01' }],
  price_structure: { key_levels: [{ label: '最新收盘', value: 649.73 }] },
  timeframes: { '1D': { status: 'ok' }, W1: { status: 'ok' }, '4H': { status: 'missing' }, '1H': { status: 'missing' }, '15m': { status: 'missing' } },
  data_quality: { stale: false },
  deterministic_priority: { grade: 'B' },
};

function rawReport(overrides = {}) {
  return {
    summary: '偏空结构，等待日线收盘确认。',
    market_view: { direction: 'bearish', confidence: 0.7, evidence: ['风险规避'], risks: [], invalidations: [] },
    asset_bias: {
      direction: 'short',
      timeframe_bias: { '1D': 'bearish', W1: 'bearish' },
      structure: 'trend',
      confidence: 0.72,
      reasons: ['EMA20 低于 EMA50'],
      risks: [],
      key_levels: [{ label: '最新收盘', value: 649.73 }],
      invalidation: ['站上 EMA20'],
    },
    opportunities: [{
      direction: 'short',
      strategy_ids: ['s01'],
      status: 'waiting_confirmation',
      research_priority: 'A',
      reasons: ['趋势共振'],
      confirmations: [{ type: 'price_structure', condition: '收盘保持在 EMA20 下方', status: 'pending' }],
      entry_conditions: ['等待收盘'],
      stop_condition: ['1.5 ATR'],
      invalidation: ['站上 EMA20'],
      evidence_ids: ['bias', 'regime', 'strategy:s01'],
      expires_at: null,
    }],
    data_gaps: ['4H 未接入'],
    research_notes: [],
    ...overrides,
  };
}

plan('JSON 提取：代码块与前后文字');
{
  assert.deepStrictEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepStrictEqual(extractJson('结果如下 {"a":2} 完毕'), { a: 2 });
  assert.throws(() => extractJson('not json'), /合法 JSON/);
}

plan('结构校验：证据过滤、关键价位核验、优先级封顶');
{
  const raw = rawReport();
  raw.asset_bias.key_levels.push({ label: '编造价位', value: 777.77 });
  raw.opportunities[0].evidence_ids.push('fake:evidence');
  raw.opportunities[0].strategy_ids.push('s99');
  const v = validateReport(raw, ctx);
  assert.strictEqual(v.ok, true);
  assert.deepStrictEqual(v.report.opportunities[0].evidence_ids, ['bias', 'regime', 'strategy:s01']);
  assert.deepStrictEqual(v.report.opportunities[0].strategy_ids, ['s01']);
  assert.strictEqual(v.report.asset_bias.key_levels[0].verified, true);
  assert.strictEqual(v.report.asset_bias.key_levels[1].verified, false);
  assert.ok(v.issues.some((x) => x.includes('fake:evidence')));
  const capped = applyPriorityCaps(v.report, ctx);
  assert.strictEqual(capped.report.opportunities[0].research_priority, 'B');
  assert.strictEqual(capped.report.opportunities[0].priority_capped, true);
  assert.strictEqual(capped.caps[0].before, 'A');
}

plan('结构校验：缺少核心字段时失败');
{
  assert.strictEqual(validateReport({ summary: 'x' }, ctx).ok, false);
  assert.strictEqual(validateReport(null, ctx).ok, false);
}

plan('Runtime：工具调用后输出 JSON，累计 token');
{
  let calls = 0;
  const gateway = {
    async chat({ messages }) {
      calls += 1;
      if (calls === 1) {
        assert.ok(messages.some((m) => m.role === 'system'));
        return {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_market_snapshot', arguments: '{"asset_id":"QQQ"}' } }],
          },
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
          finishReason: 'tool_calls',
          model: 'mock',
        };
      }
      return {
        message: { role: 'assistant', content: JSON.stringify(rawReport()) },
        usage: { prompt_tokens: 20, completion_tokens: 30, total_tokens: 50 },
        finishReason: 'stop',
        model: 'mock',
      };
    },
  };
  const seen = [];
  const toolset = {
    definitions: [{ type: 'function', function: { name: 'get_market_snapshot', parameters: { type: 'object' } } }],
    async execute(name, args) {
      seen.push({ name, args });
      return { available: true, asset: 'QQQ' };
    },
  };
  runResearch({
    gateway,
    config: { model: 'mock', maxSteps: 4 },
    toolset,
    system: 'system',
    user: 'user',
    maxSteps: 4,
    onToolCall: (record) => seen.push(record),
  }).then((res) => {
    assert.strictEqual(res.steps, 2);
    assert.strictEqual(res.toolCalls.length, 1);
    assert.strictEqual(res.toolCalls[0].status, 'ok');
    assert.deepStrictEqual(res.usage, { prompt: 30, completion: 32, total: 62 });
    assert.strictEqual(res.report.asset_bias.direction, 'short');
    assert.deepStrictEqual(seen[0], { name: 'get_market_snapshot', args: { asset_id: 'QQQ' } });
    assert.strictEqual(seen[1].name, 'get_market_snapshot');

    plan('Store：任务、报告、机会与反馈持久化');
    const file = path.join(os.tmpdir(), `ezradar-agent-store-${Date.now()}.json`);
    try {
      const store = new AgentStore(file);
      store.load();
      const task = store.createTask({ asset: 'QQQ', analysisType: 'comprehensive', options: {} });
      store.updateTask(task.id, { status: 'completed', stage: 'completed' });
      const run = store.createRun(task.id, { provider: 'mock', model: 'mock' });
      store.updateRun(run.id, { status: 'completed', usage: { total: 62 } });
      const report = store.saveReport({
        taskId: task.id,
        asset: 'QQQ',
        output: { summary: 'x', opportunities: [{ direction: 'short', status: 'waiting_confirmation' }] },
        validation: { ok: true, issues: [] },
      });
      const opps = store.addOpportunities(report);
      assert.strictEqual(opps.length, 1);
      const fb = store.feedback(opps[0].id, 'watch', '继续看');
      assert.strictEqual(fb.feedback, 'watch');
      const reloaded = new AgentStore(file);
      reloaded.load();
      assert.strictEqual(reloaded.getTask(task.id).status, 'completed');
      assert.strictEqual(reloaded.getReport(report.id).asset, 'QQQ');
      assert.strictEqual(reloaded.listOpportunities(10)[0].feedback, 'watch');
    } finally {
      try { fs.unlinkSync(file); } catch (_err) { /* ignore */ }
    }
    console.log('agent-llm tests passed');
  }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
