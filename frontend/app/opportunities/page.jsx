'use client';

import { useEffect, useState } from 'react';

function pct(n) {
  if (n == null) return '—';
  return `${(Number(n) * 100).toFixed(1)}%`;
}

function num(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  return Number(n).toFixed(3);
}

export default function OpportunitiesPage() {
  const [data, setData] = useState(null);
  const [health, setHealth] = useState(null);
  const [range, setRange] = useState(null);
  const [err, setErr] = useState('');
  const [from, setFrom] = useState('2026-11-01');
  const [to, setTo] = useState('2026-11-30');
  const [symbols, setSymbols] = useState('BTC,ETH,QQQ,SPY,NVDA,AMD');
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const res = await fetch('/api/v1/opportunities', { cache: 'no-store' });
      const json = await res.json();
      setData(json);
      const h = await fetch('/api/v1/opportunities/health', { cache: 'no-store' });
      setHealth(await h.json());
      const r = await fetch('/api/v1/opportunities/backtest', { cache: 'no-store' });
      setRange(await r.json());
      setErr('');
    } catch (e) {
      setErr(String(e.message || e));
    }
  }

  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, []);

  async function runRange(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch('/api/v1/opportunities/backtest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from,
          to,
          symbols: symbols.split(',').map((s) => s.trim()).filter(Boolean),
        }),
      });
      const json = await res.json();
      if (!res.ok) setErr(json.error || '区间回测未能开始');
      setTimeout(load, 1500);
    } catch (e2) {
      setErr(String(e2.message || e2));
    } finally {
      setBusy(false);
    }
  }

  const rows = (data && data.opportunities) || [];
  const recs = (data && data.recommendations) || [];
  const strategies = (health && health.strategies) || [];
  const rangeRows = (range && range.rows) || [];

  return (
    <main style={{ padding: 24, color: '#e8eef7', background: '#0b1220', minHeight: '100vh', fontFamily: 'sans-serif' }}>
      <p style={{ marginTop: 0 }}><a href="/" style={{ color: '#9fb0c7' }}>返回雷达</a></p>
      <h1 style={{ marginTop: 0 }}>多周期机会</h1>
      <p style={{ color: '#9fb0c7' }}>
        加密货币看 15m / 1h / 4h / 1d；美股、指数及其他非加密标的看 1h / 4h / 1d / 1w。
        服务运行时每小时自动更新并筛选机会，随后检查策略回测是否正常。结果来自规则回测，不构成投资建议。
      </p>
      {err ? <p>{err}</p> : null}
      {!data ? <p>加载中…</p> : null}
      {data && data.available === false ? <p>{data.note || '尚无扫描结果，自动任务会写入。'}</p> : null}
      {data && data.generatedAtHkt ? (
        <p>最近扫描：{data.generatedAtHkt} 香港时间 · 标的 {data.scanned} · 机会 {rows.length} · 计划每小时更新</p>
      ) : null}
      {data && data.running ? <p>扫描进行中：{data.progress || ''}</p> : null}

      <h2>策略健康检查</h2>
      {health && health.status ? (
        <p>{health.status} · {health.summary} · 检查时点 {health.generatedAtHkt || data?.generatedAtHkt} · 序列 {health.checked}</p>
      ) : <p>尚无健康检查，下一次扫描后会写入。</p>}
      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
          <thead>
            <tr>
              {['策略', '状态', '成交', '验证笔数', '样本外为正', '平均验证期望R', '说明'].map((h) => (
                <th key={h} style={{ textAlign: 'left', borderBottom: '1px solid #243044', padding: '6px 8px' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {strategies.map((s) => (
              <tr key={s.id}>
                <td style={{ padding: '6px 8px' }}>{s.name}</td>
                <td style={{ padding: '6px 8px' }}>{s.status}</td>
                <td style={{ padding: '6px 8px' }}>{s.trades}</td>
                <td style={{ padding: '6px 8px' }}>{s.validationTrades}</td>
                <td style={{ padding: '6px 8px' }}>{s.positiveValidation}</td>
                <td style={{ padding: '6px 8px' }}>{num(s.avgValidationExpectancyR)}</td>
                <td style={{ padding: '6px 8px' }}>{s.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>历史区间回测</h2>
      <p style={{ color: '#9fb0c7' }}>
        当前规则：止损 1.6 ATR，目标 2.8R，持有时间延长到原来的 1.8 倍；双边成本超过止损距离 0.08R 的信号跳过。
        这组参数按 2026-08-20 至 2026-10-15 训练，并用 2026-10-16 至 2026-11-15 核对。
      </p>
      <form onSubmit={runRange} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        <label>开始 <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>结束 <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label>标的 <input value={symbols} onChange={(e) => setSymbols(e.target.value)} style={{ width: 260 }} /></label>
        <button type="submit" disabled={busy}>{busy ? '提交中' : '运行区间回测'}</button>
      </form>
      {range && range.running ? <p>区间回测进行中：{range.progress || ''}</p> : null}
      {range && range.available ? (
        <p>
          最近区间：{range.from} 至 {range.to} · {range.generatedAtHkt} 香港时间 · 标的 {(range.symbols || []).join('、')}
        </p>
      ) : <p>{(range && range.note) || '选择历史起止日期后运行，用来验证策略。'}</p>}
      {range && range.strategies ? (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
            <thead>
              <tr>
                {['策略', '序列', '成交', '合计R', '优化前合计R', '样本外为正'].map((h) => (
                  <th key={h} style={{ textAlign: 'left', borderBottom: '1px solid #243044', padding: '6px 8px' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {range.strategies.map((s) => (
                <tr key={s.id}>
                  <td style={{ padding: '6px 8px' }}>{s.name}</td>
                  <td style={{ padding: '6px 8px' }}>{s.series}</td>
                  <td style={{ padding: '6px 8px' }}>{s.trades}</td>
                  <td style={{ padding: '6px 8px' }}>{num(s.totalR)}</td>
                  <td style={{ padding: '6px 8px' }}>{num(s.baselineTotalR)}</td>
                  <td style={{ padding: '6px 8px' }}>{s.positive}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {rangeRows.length ? (
        <div style={{ overflowX: 'auto', marginTop: 12 }}>
          <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
            <thead>
              <tr>
                {['标的', '周期', '策略', '成交', '胜率', '期望R', '验证期望R', '最大回撤R'].map((h) => (
                  <th key={h} style={{ textAlign: 'left', borderBottom: '1px solid #243044', padding: '6px 8px' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rangeRows.filter((r) => r.trades > 0).slice(0, 80).map((r, i) => (
                <tr key={`${r.symbol}-${r.tf}-${r.id}-${i}`}>
                  <td style={{ padding: '6px 8px' }}>{r.symbol}</td>
                  <td style={{ padding: '6px 8px' }}>{r.tf}</td>
                  <td style={{ padding: '6px 8px' }}>{r.name}</td>
                  <td style={{ padding: '6px 8px' }}>{r.trades}</td>
                  <td style={{ padding: '6px 8px' }}>{pct(r.winRate)}</td>
                  <td style={{ padding: '6px 8px' }}>{num(r.expectancyR)}</td>
                  <td style={{ padding: '6px 8px' }}>{num(r.validationExpectancyR)}</td>
                  <td style={{ padding: '6px 8px' }}>{num(r.maxDrawdownR)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {range && range.failures && range.failures.length ? (
        <p>区间回测失败 {range.failures.length} 项：{range.failures.slice(0, 6).map((f) => `${f.symbol} ${f.tf} ${f.error}`).join('；')}</p>
      ) : null}

      <h2>当前机会</h2>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
          <thead>
            <tr>
              {['标的', '周期', '策略', '方向', '信号时间', '验证笔数', '验证胜率', '验证期望R', '共振'].map((h) => (
                <th key={h} style={{ textAlign: 'left', borderBottom: '1px solid #243044', padding: '6px 8px' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 60).map((o, i) => (
              <tr key={`${o.symbol}-${o.tf}-${o.strategyId}-${i}`}>
                <td style={{ padding: '6px 8px' }}>{o.symbol}</td>
                <td style={{ padding: '6px 8px' }}>{o.tf}</td>
                <td style={{ padding: '6px 8px' }}>{o.strategy}</td>
                <td style={{ padding: '6px 8px' }}>{o.side === 'long' ? '多' : '空'}</td>
                <td style={{ padding: '6px 8px' }}>{o.signalAt}</td>
                <td style={{ padding: '6px 8px' }}>{o.validation ? o.validation.trades : '—'}</td>
                <td style={{ padding: '6px 8px' }}>{pct(o.validation && o.validation.winRate)}</td>
                <td style={{ padding: '6px 8px' }}>{num(o.validation && o.validation.expectancyR)}</td>
                <td style={{ padding: '6px 8px' }}>{o.resonance || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && data && data.available ? <p>本轮没有样本外期望为正的触发机会。</p> : null}

      <h2>策略推荐</h2>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
          <thead>
            <tr>
              {['标的', '周期', '推荐策略', '验证期望R', '状态', '最新K线'].map((h) => (
                <th key={h} style={{ textAlign: 'left', borderBottom: '1px solid #243044', padding: '6px 8px' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {recs.map((r) => (
              <tr key={`${r.symbol}-${r.tf}`}>
                <td style={{ padding: '6px 8px' }}>{r.symbol}</td>
                <td style={{ padding: '6px 8px' }}>{r.tf}</td>
                <td style={{ padding: '6px 8px' }}>{r.recommended ? r.recommended.name : '样本不足'}</td>
                <td style={{ padding: '6px 8px' }}>{num(r.recommended && r.recommended.validation && r.recommended.validation.expectancyR)}</td>
                <td style={{ padding: '6px 8px' }}>{r.status}</td>
                <td style={{ padding: '6px 8px' }}>{r.lastBar || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {data && data.composer && data.composer.text ? (
        <>
          <h2>Composer 2.5 复核</h2>
          <pre style={{ whiteSpace: 'pre-wrap', background: '#121a2b', padding: 12 }}>{data.composer.text}</pre>
        </>
      ) : null}
    </main>
  );
}
