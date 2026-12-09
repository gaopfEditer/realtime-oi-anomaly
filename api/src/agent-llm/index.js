'use strict';

const express = require('express');
const { createAgentLlmService } = require('./service');

function asyncRoute(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function createAgentLlmRouter(service = createAgentLlmService()) {
  const router = express.Router();
  const svc = service;

  router.get('/config', (req, res) => {
    res.json(svc.getConfig());
  });

  router.put('/config', (req, res) => {
    res.status(405).json({
      error: '运行期不允许修改模型配置或密钥。',
      note: '请通过后端环境变量配置 OPENAI_API_KEY / OPENAI_BASE_URL / AGENT_MODEL（或 XAI_* / AGENT_*）后重启 API。',
    });
  });

  router.post('/analyze', asyncRoute(async (req, res) => {
    const out = svc.analyze(req.body || {});
    res.status(202).json(out);
  }));

  router.post('/research', asyncRoute(async (req, res) => {
    const out = svc.analyze(req.body || {});
    res.status(202).json(out);
  }));

  router.get('/tasks', (req, res) => {
    const limit = Number(req.query.limit) || 30;
    res.json(svc.listTasks(limit));
  });

  router.get('/tasks/:id', (req, res) => {
    const out = svc.getTaskDetail(req.params.id);
    if (!out) return res.status(404).json({ error: '任务不存在' });
    return res.json(out);
  });

  router.get('/reports', (req, res) => {
    const limit = Number(req.query.limit) || 20;
    res.json(svc.listReports(limit, req.query.asset || null));
  });

  router.get('/reports/:id', (req, res) => {
    const report = svc.getReport(req.params.id);
    if (!report) return res.status(404).json({ error: '报告不存在' });
    return res.json(report);
  });

  router.get('/market-regime', asyncRoute(async (req, res) => {
    res.json(await svc.latestMarketRegime());
  }));

  router.get('/asset-bias', asyncRoute(async (req, res) => {
    if (!req.query.asset) return res.status(400).json({ error: '缺少 asset 参数' });
    res.json(await svc.latestAssetBias(req.query.asset));
  }));

  router.get('/opportunities', (req, res) => {
    const limit = Number(req.query.limit) || 30;
    res.json(svc.listOpportunities(limit, req.query.asset || null));
  });

  router.get('/opportunities/:id', (req, res) => {
    const opp = svc.getOpportunity(req.params.id);
    if (!opp) return res.status(404).json({ error: '机会不存在' });
    return res.json(opp);
  });

  router.post('/opportunities/:id/feedback', (req, res) => {
    const opp = svc.feedback(req.params.id, req.body || {});
    if (!opp) return res.status(404).json({ error: '机会不存在' });
    return res.json({ opportunity: opp });
  });

  router.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
    return res.status(status).json({
      error: String(err.message || err),
      code: err.code || null,
      issues: err.issues || undefined,
    });
  });

  return router;
}

module.exports = {
  createAgentLlmRouter,
  createAgentLlmService,
};
