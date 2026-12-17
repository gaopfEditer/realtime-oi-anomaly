'use strict';

const { netFetch } = require('../net-fetch');

const DEFAULT_TIMEOUT_MS = 90000;
const DEFAULT_MAX_TOKENS = 2600;
const DEFAULT_TEMPERATURE = 0.2;

function trimSlash(url) {
  return String(url || '').replace(/\/+$/, '');
}

function defaultModelFor(host, provider) {
  const h = String(host || '').toLowerCase();
  if (h.includes('deepseek')) return 'deepseek-chat';
  if (provider === 'xai' || h.includes('x.ai')) return 'grok-4-fast';
  return 'gpt-4.1-mini';
}

function readProvider() {
  const provider = String(process.env.AGENT_PROVIDER || 'openai').toLowerCase();
  const genericKey = process.env.AGENT_API_KEY || '';
  const genericBase = process.env.AGENT_BASE_URL || '';
  const genericModel = process.env.AGENT_MODEL || '';
  let apiKey = genericKey;
  let baseUrl = genericBase;
  let model = genericModel;
  let keyEnv = 'AGENT_API_KEY';
  if (!apiKey || !baseUrl || !model) {
    if (provider === 'xai') {
      apiKey = apiKey || process.env.XAI_API_KEY || '';
      baseUrl = baseUrl || process.env.XAI_BASE_URL || 'https://api.x.ai/v1';
      model = model || defaultModelFor(baseUrl, 'xai');
      if (process.env.XAI_API_KEY) keyEnv = 'XAI_API_KEY';
    } else {
      apiKey = apiKey || process.env.OPENAI_API_KEY || '';
      baseUrl = baseUrl || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
      model = model || defaultModelFor(baseUrl, 'openai');
      if (process.env.OPENAI_API_KEY) keyEnv = 'OPENAI_API_KEY';
    }
  }
  baseUrl = trimSlash(baseUrl);
  const timeoutMs = Number(process.env.AGENT_MODEL_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  const maxSteps = Math.max(1, Math.min(10, Number(process.env.AGENT_MAX_STEPS) || 6));
  const maxTokens = Math.max(400, Math.min(8000, Number(process.env.AGENT_MAX_TOKENS) || DEFAULT_MAX_TOKENS));
  const temperature = Number.isFinite(Number(process.env.AGENT_TEMPERATURE))
    ? Math.max(0, Math.min(1.5, Number(process.env.AGENT_TEMPERATURE)))
    : DEFAULT_TEMPERATURE;
  return {
    provider,
    apiKey,
    baseUrl,
    model,
    keyEnv,
    timeoutMs,
    maxSteps,
    maxTokens,
    temperature,
    configured: Boolean(apiKey && baseUrl && model),
  };
}

function baseHost(url) {
  try {
    return new URL(url).host;
  } catch (_err) {
    return '';
  }
}

function publicConfig() {
  const c = readProvider();
  return {
    configured: c.configured,
    provider: c.provider,
    model: c.model,
    baseHost: baseHost(c.baseUrl),
    keyEnv: c.configured ? c.keyEnv : (c.provider === 'xai' ? 'XAI_API_KEY' : 'OPENAI_API_KEY'),
    timeoutMs: c.timeoutMs,
    maxSteps: c.maxSteps,
    maxTokens: c.maxTokens,
    temperature: c.temperature,
    mode: c.configured ? 'live' : 'unconfigured',
    note: c.configured
      ? '模型输出会经过结构校验与优先级封顶；失败时任务报错，不会伪造结果。'
      : '未检测到模型密钥。请在后端环境变量中配置后重启 API；未配置时不会调用模型，也不会生成报告。',
  };
}

async function chatCompletion({ messages, tools, toolChoice = 'auto', config, purpose = 'agent' }) {
  const c = config || readProvider();
  if (!c.configured) {
    const err = new Error('模型未配置：缺少 API key / base URL / model');
    err.code = 'MODEL_UNCONFIGURED';
    throw err;
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), c.timeoutMs);
  const started = Date.now();
  try {
    const body = {
      model: c.model,
      messages,
      temperature: c.temperature,
      max_tokens: c.maxTokens,
    };
    if (Array.isArray(tools) && tools.length) {
      body.tools = tools;
      body.tool_choice = toolChoice;
    }
    const res = await netFetch(`${c.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: ctl.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${c.apiKey}`,
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 800);
      try {
        const j = JSON.parse(text);
        detail = (j.error && (j.error.message || j.error.code)) || detail;
      } catch (_err) { /* raw text */ }
      const err = new Error(`模型接口 ${res.status}：${String(detail).slice(0, 500)}`);
      err.code = 'MODEL_HTTP_ERROR';
      err.status = res.status;
      throw err;
    }
    const json = JSON.parse(text);
    const choice = (json.choices || [])[0];
    if (!choice || !choice.message) {
      const err = new Error('模型接口未返回 message');
      err.code = 'MODEL_BAD_RESPONSE';
      throw err;
    }
    return {
      message: choice.message,
      finishReason: choice.finish_reason || null,
      usage: json.usage || {},
      latencyMs: Date.now() - started,
      model: json.model || c.model,
      purpose,
    };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      const e = new Error(`模型调用超时（${c.timeoutMs}ms）`);
      e.code = 'MODEL_TIMEOUT';
      throw e;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  readProvider,
  publicConfig,
  chatCompletion,
};
