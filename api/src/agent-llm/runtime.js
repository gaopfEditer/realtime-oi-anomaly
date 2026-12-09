'use strict';

const { extractJson } = require('./schema');

function tokenCount(usage) {
  if (!usage) return { prompt: 0, completion: 0, total: 0 };
  const prompt = Number(usage.prompt_tokens != null ? usage.prompt_tokens : usage.input_tokens) || 0;
  const completion = Number(usage.completion_tokens != null ? usage.completion_tokens : usage.output_tokens) || 0;
  const total = Number(usage.total_tokens) || prompt + completion;
  return { prompt, completion, total };
}

function preview(value, max = 1400) {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  if (!s) return '';
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

async function runResearch({
  gateway,
  config,
  toolset,
  system,
  user,
  maxSteps = 6,
  onToolCall,
  onStep,
}) {
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
  const usage = { prompt: 0, completion: 0, total: 0 };
  const toolCalls = [];
  let repairs = 0;
  let lastText = '';
  let model = config.model;
  let finishReason = null;

  for (let step = 0; step < maxSteps; step += 1) {
    if (onStep) onStep({ phase: 'model_call', step: step + 1, maxSteps });
    const toolChoice = step === maxSteps - 1 ? 'none' : 'auto';
    const res = await gateway.chat({
      messages,
      tools: step === maxSteps - 1 ? [] : toolset.definitions,
      toolChoice,
      config,
      purpose: 'research',
    });
    finishReason = res.finishReason;
    model = res.model || model;
    const u = tokenCount(res.usage);
    usage.prompt += u.prompt;
    usage.completion += u.completion;
    usage.total += u.total;

    const msg = res.message || {};
    const assistant = { role: 'assistant', content: msg.content == null ? null : msg.content };
    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) assistant.tool_calls = msg.tool_calls;
    messages.push(assistant);

    const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    if (calls.length) {
      for (const call of calls) {
        const name = call.function && call.function.name;
        let args = {};
        let parseError = null;
        try {
          args = call.function && call.function.arguments ? JSON.parse(call.function.arguments) : {};
        } catch (_err) {
          parseError = '工具参数不是合法 JSON';
        }
        const started = Date.now();
        const result = parseError
          ? { error: parseError }
          : await toolset.execute(name, args);
        const ms = Date.now() - started;
        const record = {
          id: call.id || null,
          name: name || 'unknown',
          arguments: args,
          status: result && result.error ? 'error' : 'ok',
          ms,
          result_preview: preview(result),
        };
        toolCalls.push(record);
        if (onToolCall) await onToolCall(record);
        messages.push({
          role: 'tool',
          tool_call_id: call.id || `call_${step}_${toolCalls.length}`,
          content: JSON.stringify(result),
        });
      }
      continue;
    }

    lastText = msg.content == null ? '' : String(msg.content);
    if (!lastText.trim()) {
      throw new Error(`模型在第 ${step + 1} 步返回空内容`);
    }
    try {
      const report = extractJson(lastText);
      return {
        report,
        raw: lastText,
        usage,
        model,
        finishReason,
        steps: step + 1,
        repairs,
        toolCalls,
      };
    } catch (err) {
      if (repairs >= 1) throw new Error(`${err.message}；已尝试一次修复仍失败`);
      repairs += 1;
      messages.push({
        role: 'user',
        content: '上一条输出不是合法 JSON。请只输出一个 JSON 对象，不要 markdown、代码块或额外文字；字段必须包含 summary、market_view、asset_bias、opportunities、data_gaps、research_notes。',
      });
    }
  }
  throw new Error(`达到最大步数 ${maxSteps} 仍未得到最终 JSON${lastText ? `：${lastText.slice(0, 160)}` : ''}`);
}

module.exports = {
  runResearch,
  tokenCount,
};
