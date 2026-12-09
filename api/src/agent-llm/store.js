'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_PATH = path.join(__dirname, '..', '..', 'data', 'agent-llm-store.json');
const CAPS = {
  tasks: 300,
  runs: 500,
  reports: 300,
  opportunities: 800,
  feedback: 500,
};

function nowIso() {
  return new Date().toISOString();
}

function id(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function trim(arr, cap) {
  if (arr.length > cap) arr.splice(0, arr.length - cap);
}

function emptyStore() {
  return {
    version: 1,
    tasks: [],
    runs: [],
    reports: [],
    opportunities: [],
    feedback: [],
  };
}

class AgentStore {
  constructor(file = process.env.AGENT_STORE_PATH || DEFAULT_PATH) {
    this.file = file;
    this.data = emptyStore();
    this.loaded = false;
  }

  load() {
    if (this.loaded) return this.data;
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      this.data = {
        ...emptyStore(),
        ...parsed,
        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
        runs: Array.isArray(parsed.runs) ? parsed.runs : [],
        reports: Array.isArray(parsed.reports) ? parsed.reports : [],
        opportunities: Array.isArray(parsed.opportunities) ? parsed.opportunities : [],
        feedback: Array.isArray(parsed.feedback) ? parsed.feedback : [],
      };
    } catch (err) {
      if (err.code !== 'ENOENT') {
        try {
          const backup = `${this.file}.corrupt-${Date.now()}`;
          fs.copyFileSync(this.file, backup);
        } catch (_e) { /* ignore */ }
      }
      this.data = emptyStore();
    }
    this.loaded = true;
    return this.data;
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.data), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  markInterrupted() {
    const t = nowIso();
    for (const task of this.data.tasks) {
      if (task.status === 'running') {
        task.status = 'failed';
        task.stage = 'interrupted';
        task.finishedAt = t;
        task.error = 'API 服务重启，任务中断；未生成报告。';
      }
    }
    this.save();
  }

  createTask({ asset, analysisType, options }) {
    const task = {
      id: id('task'),
      asset,
      analysisType: analysisType || 'comprehensive',
      status: 'queued',
      stage: 'queued',
      options: options || {},
      createdAt: nowIso(),
      startedAt: null,
      finishedAt: null,
      reportId: null,
      runId: null,
      error: null,
      attempts: 0,
    };
    this.data.tasks.push(task);
    trim(this.data.tasks, CAPS.tasks);
    this.save();
    return task;
  }

  getTask(taskId) {
    return this.data.tasks.find((t) => t.id === taskId) || null;
  }

  updateTask(taskId, patch) {
    const task = this.getTask(taskId);
    if (!task) return null;
    Object.assign(task, patch, { updatedAt: nowIso() });
    this.save();
    return task;
  }

  listTasks(limit = 30) {
    return [...this.data.tasks]
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, Math.max(1, Math.min(100, limit)))
      .map((t) => ({ ...t }));
  }

  activeTask(asset, analysisType) {
    return this.data.tasks.find((t) => t.asset === asset && t.analysisType === analysisType && ['queued', 'running'].includes(t.status)) || null;
  }

  pendingTaskIds() {
    return this.data.tasks.filter((t) => t.status === 'queued').map((t) => t.id);
  }

  createRun(taskId, { provider, model }) {
    const run = {
      id: id('run'),
      taskId,
      provider,
      model,
      status: 'running',
      startedAt: nowIso(),
      finishedAt: null,
      steps: 0,
      usage: { prompt: 0, completion: 0, total: 0 },
      cost: null,
      toolCalls: [],
      error: null,
    };
    this.data.runs.push(run);
    trim(this.data.runs, CAPS.runs);
    this.save();
    return run;
  }

  updateRun(runId, patch) {
    const run = this.data.runs.find((r) => r.id === runId);
    if (!run) return null;
    Object.assign(run, patch, { updatedAt: nowIso() });
    this.save();
    return run;
  }

  addToolCall(runId, call) {
    const run = this.data.runs.find((r) => r.id === runId);
    if (!run) return;
    run.toolCalls.push(call);
    run.usage = run.usage || { prompt: 0, completion: 0, total: 0 };
    this.save();
  }

  saveReport(report) {
    const rec = {
      ...report,
      id: report.id || id('report'),
      createdAt: report.createdAt || nowIso(),
    };
    this.data.reports.push(rec);
    trim(this.data.reports, CAPS.reports);
    this.save();
    return rec;
  }

  getReport(reportId) {
    return this.data.reports.find((r) => r.id === reportId) || null;
  }

  listReports(limit = 20, asset = null) {
    return [...this.data.reports]
      .filter((r) => !asset || r.asset === asset)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, Math.max(1, Math.min(100, limit)))
      .map((r) => ({
        id: r.id,
        taskId: r.taskId,
        asset: r.asset,
        createdAt: r.createdAt,
        asOf: r.asOf || null,
        summary: r.output ? String(r.output.summary || '').slice(0, 260) : '',
        bias: r.output && r.output.asset_bias ? r.output.asset_bias.direction : null,
        opportunities: r.output && Array.isArray(r.output.opportunities) ? r.output.opportunities.length : 0,
        model: r.model || null,
        usage: r.usage || null,
        validation_ok: r.validation ? r.validation.ok : null,
      }));
  }

  addOpportunities(report) {
    const rows = [];
    const opps = report.output && Array.isArray(report.output.opportunities) ? report.output.opportunities : [];
    opps.forEach((o, idx) => {
      const rec = {
        id: `${report.id}-o${idx + 1}`,
        reportId: report.id,
        taskId: report.taskId,
        asset: report.asset,
        createdAt: report.createdAt,
        asOf: report.asOf || null,
        direction: o.direction || 'neutral',
        status: o.status || 'insufficient_data',
        research_priority: o.research_priority || 'C',
        strategy_ids: o.strategy_ids || [],
        reasons: o.reasons || [],
        confirmations: o.confirmations || [],
        invalidation: o.invalidation || [],
        evidence_ids: o.evidence_ids || [],
        feedback: null,
        feedbackNote: null,
      };
      rows.push(rec);
      this.data.opportunities.push(rec);
    });
    trim(this.data.opportunities, CAPS.opportunities);
    this.save();
    return rows;
  }

  listOpportunities(limit = 30, asset = null) {
    return [...this.data.opportunities]
      .filter((o) => !asset || o.asset === asset)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, Math.max(1, Math.min(200, limit)))
      .map((o) => ({ ...o }));
  }

  feedback(opportunityId, verdict, note) {
    const opp = this.data.opportunities.find((o) => o.id === opportunityId);
    if (!opp) return null;
    opp.feedback = verdict;
    opp.feedbackNote = note ? String(note).slice(0, 600) : null;
    opp.feedbackAt = nowIso();
    this.data.feedback.push({
      id: id('fb'),
      opportunityId,
      verdict,
      note: opp.feedbackNote,
      createdAt: opp.feedbackAt,
    });
    trim(this.data.feedback, CAPS.feedback);
    this.save();
    return opp;
  }

  stats() {
    const tasks = this.data.tasks;
    return {
      tasks: tasks.length,
      queued: tasks.filter((t) => t.status === 'queued').length,
      running: tasks.filter((t) => t.status === 'running').length,
      completed: tasks.filter((t) => t.status === 'completed').length,
      failed: tasks.filter((t) => t.status === 'failed').length,
      reports: this.data.reports.length,
      opportunities: this.data.opportunities.length,
      feedback: this.data.feedback.length,
    };
  }
}

module.exports = {
  AgentStore,
  CAPS,
};
