'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const DEMO_EMAIL = '';
const DEMO_PASSWORD = '';
const TABS = [
  { id: 'radar', label: '雷达' },
  { id: 'watch', label: '观察池' },
  { id: 'strategy', label: '策略' },
  { id: 'library', label: '策略库' },
  { id: 'global', label: '实时机会' },
  { id: 'research', label: '研究' },
  { id: 'decision', label: '决策' },
  { id: 'cases', label: '综合案例' },
  { id: 'agent', label: 'Agent' },
  { id: 'fund', label: '资金' },
];
const BOARD_WINDOWS = ['15m', '30m', '1h', '4h', '1d', '3d'];
const DEFAULT_POLL_MS = 10000;

function priceDecimals(value) {
  const a = Math.abs(Number(value));
  if (!Number.isFinite(a) || a === 0) return 2;
  if (a >= 1000) return 1;
  if (a >= 100) return 1;
  if (a >= 10) return 2;
  if (a >= 1) return 3;
  if (a >= 0.1) return 5;
  if (a >= 0.01) return 5;
  if (a >= 0.001) return 6;
  if (a >= 0.0001) return 6;
  if (a >= 0.00001) return 7;
  return 8;
}

function formatPrice(value) {
  if (value == null || !Number.isFinite(Number(value))) return '••••';
  const v = Number(value);
  const a = Math.abs(v);
  const decimals = priceDecimals(v);
  let body;
  if (a >= 1000) {
    body = v.toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: decimals,
    });
  } else {
    body = v.toFixed(decimals);
    if (body.includes('.')) {
      body = body.replace(/0+$/, '').replace(/\.$/, '');
    }
  }
  return `$${body}`;
}

function fmtUsd(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

function signalClass(judgment) {
  if (judgment?.type === 'continuation') return 'cont';
  if (judgment?.type === 'reversal') return 'rev';
  return 'neutral';
}

const QUADRANT_TEXT = {
  oi_up_price_up: 'OI↑价↑',
  oi_up_price_down: 'OI↑价↓',
  oi_down_price_up: 'OI↓价↑',
  oi_down_price_down: 'OI↓价↓',
  flat: 'OI/价格未分化',
};

function LiqMini({ liq }) {
  if (!liq) {
    return <div className="liq-mini"><span className="liq-na">强平数据暂缺</span></div>;
  }
  const d = liq.display || {};
  return (
    <div className="liq-mini" title={liq.note || ''}>
      <span>强平1h</span>
      <b className="liq-long-txt">多 {d.long ?? fmtUsd(liq.longUsd)}</b>
      <b className="liq-short-txt">空 {d.short ?? fmtUsd(liq.shortUsd)}</b>
      {Number(liq.burstRatio) >= 3 ? <span className="liq-burst">骤增 {liq.burstRatio}x</span> : null}
    </div>
  );
}

function signedPct(value, digits = 2) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const v = Number(value);
  return `${v > 0 ? '+' : ''}${v.toFixed(digits)}%`;
}

const AS_LEVELS = [
  ['all', '全部'],
  ['core', '核心'],
  ['leader', '龙头'],
  ['watch', '观察'],
];
const AS_LEVEL_TEXT = { core: '核心', leader: '龙头', watch: '观察' };

function asBreadthLabel(pct) {
  if (pct == null) return '广度未知';
  if (pct >= 65) return '普涨';
  if (pct >= 55) return '偏多';
  if (pct >= 45) return '分化';
  if (pct >= 35) return '偏空';
  return '普跌';
}

function asPriceText(item) {
  if (!item || item.price == null) return '—';
  const v = Number(item.price);
  if (item.symbol === 'US10Y') return `${v.toFixed(2)}%`;
  if (item.quoteType === 'forex') return v.toFixed(v >= 10 ? 3 : 5).replace(/0+$/, '').replace(/\.$/, '');
  if (item.quoteType === 'index' || item.quoteType === 'bond') {
    return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  return formatPrice(v);
}

function asTurnover(v) {
  return v == null ? '—' : fmtUsd(v);
}

function asVolText(v) {
  return v == null ? '—' : `${Number(v).toFixed(2)}%`;
}

function asMeanChange(items) {
  const vals = items.map((i) => i.change).filter((v) => v != null);
  if (!vals.length) return null;
  return vals.reduce((s, v) => s + v, 0) / vals.length;
}

function remainText(sec) {
  const v = Math.max(0, Number(sec) || 0);
  if (v <= 0) return '已到期';
  const h = Math.floor(v / 3600);
  const m = Math.floor((v % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${Math.floor(v % 60)}s`;
}

function clock(ts) {
  if (!ts) return '--:--';
  return new Date(ts).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Hong_Kong',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function clockFull(ts) {
  if (!ts) return '--:--:--';
  return new Date(ts).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Hong_Kong',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function TickerLink({ symbol, className = '' }) {
  if (!symbol || symbol === '••••') return <span className={className || 'ticker'}>{symbol || '—'}</span>;
  return (
    <Link href={`/coin/${encodeURIComponent(symbol)}`} className={`ticker-link ${className}`.trim()}>
      {symbol}
    </Link>
  );
}

function AuthBar({ token, email, password, loginBusy, loginError, onEmail, onPassword, onLogin, onLogout, vipRequired }) {
  return (
    <div className="auth">
      {!vipRequired ? <span className="debug-badge">VIP关</span> : null}
      {token ? (
        <>
          <span className="vip-badge">VIP</span>
          <button type="button" className="btn ghost" onClick={onLogout}>退出</button>
        </>
      ) : (
        <form
          className="auth"
          onSubmit={(e) => {
            e.preventDefault();
            onLogin();
          }}
        >
          <input type="email" value={email} onChange={(e) => onEmail(e.target.value)} placeholder="邮箱" aria-label="邮箱" />
          <input type="password" value={password} onChange={(e) => onPassword(e.target.value)} placeholder="密码" aria-label="密码" />
          <button type="submit" className="btn vip" disabled={loginBusy}>{loginBusy ? '…' : '登录'}</button>
          {loginError ? <span className="err" style={{ margin: 0, padding: '2px 6px' }}>{loginError}</span> : null}
        </form>
      )}
    </div>
  );
}

function ChipRow({ chips, resonance, resonanceLong }) {
  const items = [];
  if (chips?.self != null) items.push(['自身', chips.self]);
  if (chips?.mktStrength != null) items.push(['强度', chips.mktStrength]);
  if (chips?.mktValue != null) items.push(['市值', chips.mktValue]);
  const wins = [...(resonance || []), ...(resonanceLong || [])].slice(0, 6);
  if (!items.length && !wins.length) return null;
  return (
    <div className="chips">
      {items.map(([label, n]) => (
        <span key={label} className="chip">{label}<b>#{n}</b></span>
      ))}
      {wins.map((w) => (
        <span key={`r-${w}`} className="chip chip-win">{w}</span>
      ))}
    </div>
  );
}

function TickMarks({ ticks, side }) {
  const vals = Array.isArray(ticks) && ticks.length ? ticks : [0.3, 0.5, 0.4, 0.7, 0.45, 0.6];
  return (
    <div className="ticks" aria-hidden>
      {vals.slice(0, 6).map((t, i) => (
        <span
          key={i}
          className={`tick ${t >= 0.35 ? 'on' : ''} ${side || ''}`}
          style={{ height: `${Math.max(2, Math.round(Number(t) * 10))}px` }}
        />
      ))}
    </div>
  );
}

function AnomalyCol({ anomalies, meta, q, setQ, kind, setKind, showLock, onLoginFocus }) {
  const prevIds = useRef(new Set());
  const [flash, setFlash] = useState({});

  useEffect(() => {
    const nextFlash = {};
    const ids = new Set(anomalies.map((a) => a.id));
    for (const a of anomalies) {
      if (!prevIds.current.has(a.id)) nextFlash[a.id] = a.side;
    }
    prevIds.current = ids;
    if (Object.keys(nextFlash).length) {
      setFlash(nextFlash);
      const t = setTimeout(() => setFlash({}), 500);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [anomalies]);

  const locked = Boolean(meta?.locked) && showLock;
  const hasLockedRows = showLock && anomalies.some((a) => a.locked);
  const visible = anomalies.filter((a) => {
    if (kind === 'oi') return a.eventKind === 'oi';
    if (kind === 'price') return a.eventKind === 'price';
    if (kind === 'state') return a.eventKind === 'state';
    return true;
  });

  return (
    <section className="col col-left">
      <div className="col-head">
        <h2>全市场扫描</h2>
        <span className="grow" />
        <div className="seg">
          <button type="button" className={kind === 'all' ? 'active' : ''} onClick={() => setKind('all')}>全部</button>
          <button type="button" className={kind === 'oi' ? 'active' : ''} onClick={() => setKind('oi')}>OI</button>
          <button type="button" className={kind === 'price' ? 'active' : ''} onClick={() => setKind('price')}>价格</button>
          <button type="button" className={kind === 'state' ? 'active' : ''} onClick={() => setKind('state')}>共振</button>
        </div>
        <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索" />
      </div>
      <div className="scroll">
        {visible.map((a) => (
          <article
            key={a.id}
            className={`card ${a.eventKind === 'state' ? 'card-state' : ''} ${a.locked && showLock ? 'locked' : ''} ${flash[a.id] === 'up' ? 'flash-up' : ''} ${flash[a.id] === 'down' ? 'flash-down' : ''}`}
          >
            <div className="card-top">
              <span className="card-time">{a.timeLabel || clock(a.ts)}</span>
              <span className={`card-mark ${a.side}`} />
              <TickerLink symbol={a.symbol} />
              <span className={`event ${a.side}`}>{a.eventLabel}</span>
            </div>
            <div className={`last-line ${a.side === 'up' ? 'up' : a.side === 'down' ? 'down' : ''}`}>{a.lastLine}</div>
            {a.judgment && !a.locked ? (
              <div className={`signal-line ${signalClass(a.judgment)}`}>
                <b>{a.judgment.label}</b> · {a.judgment.confidence}%
                <span className="playbook"> · {a.judgment.playbook}</span>
              </div>
            ) : null}
            {a.liquidation && !a.locked ? <LiqMini liq={a.liquidation} /> : null}
            <ChipRow chips={a.chips} />
          </article>
        ))}
        {!visible.length ? <div className="empty">暂无异动</div> : null}
        {(locked || hasLockedRows) ? (
          <div className="lock-overlay">
            <div className="lock-card">
              <h3>VIP 解锁完整 OI 异动</h3>
              <p>游客仅可预览部分异动。</p>
              <button type="button" className="btn vip" onClick={onLoginFocus}>VIP 登录</button>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function HotBoardsCol({ boards, window, setWindow, boardMeta }) {
  const ttlSec = Math.round((boardMeta?.cacheTtlMs || boardMeta?.boardRefreshMs || 20000) / 1000);
  return (
    <section className="col col-center">
      <div className="col-head">
        <h2>热钱观察榜</h2>
        <span className="muted" style={{ fontSize: 11 }}>刷新≈{ttlSec}s · {boardMeta?.updatedAt ? clock(boardMeta.updatedAt) : '—'}</span>
        <span className="grow" />
        <div className="seg windows">
          {BOARD_WINDOWS.map((w) => (
            <button key={w} type="button" className={window === w ? 'active' : ''} onClick={() => setWindow(w)}>{w}</button>
          ))}
        </div>
      </div>
      <div className="scroll">
        <div className="boards-grid boards-4x4">
          {(boards || []).map((b) => (
            <div key={b.key} className="mini-board">
              <div className="mini-head">
                <h3 title={b.title}>{b.title}</h3>
                {b.note || b.estimated ? <span className="est-badge" title={b.note || '估算'}>估</span> : null}
              </div>
              {(b.rows || []).slice(0, 7).map((r) => {
                const isStr = b.metric === 'strength';
                const mainVal = isStr ? String(r.strength ?? r.display) : r.display;
                const aux = isStr ? r.auxDisplay : (r.strength != null ? r.strength : null);
                const winDots = [...(r.resonance || []), ...(r.resonanceLong || [])].slice(0, 6);
                return (
                <div key={`${b.key}-${r.symbol}`} className="mini-row">
                  <span className="rank">{r.rank}</span>
                  <div className="sym-cell">
                    <TickerLink symbol={r.symbol} />
                    {winDots.length ? (
                      <span className="res-dots" title={winDots.join(' · ')}>
                        {winDots.map((w) => <i key={w} className="res-dot" data-w={w} />)}
                      </span>
                    ) : null}
                  </div>
                  <span className="str muted">{aux != null ? aux : ''}</span>
                  <TickMarks ticks={r.ticks} side={r.side} />
                  <span className={`val ${r.side === 'up' ? 'up' : 'down'}`}>{mainVal}</span>
                </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function FlowList({ title, rows, mode }) {
  return (
    <div className="rail-block">
      <div className="rb-head">{title}</div>
      {(rows || []).slice(0, 8).map((r) => {
        const flow = r.flow || '混合';
        const pillClass = flow === '流入' ? 'in' : flow === '流出' ? 'out' : 'mix';
        const n = r.N != null ? r.N : r.boardCount;
        return (
          <div key={`${title}-${r.symbol}-${r.rank}`} className="rail-row">
            <span className="rank">{r.rank}</span>
            <TickerLink symbol={r.symbol} />
            <span className="boards-n">{mode === 'intensity'
              ? (r.intensity != null ? `Str ${r.intensity}` : '')
              : (n != null ? `N=${n}` : '')}</span>
            <span className={`flow-pill ${pillClass}`}>{flow}</span>
          </div>
        );
      })}
      {!(rows || []).length ? <div className="empty" style={{ padding: 12 }}>暂无数据</div> : null}
    </div>
  );
}

function OverviewCol({ overview }) {
  const o = overview || {};
  const rows = o.marketRows || [];
  const liq = o.liquidations || null;
  const sig = o.signalStats || null;
  const recent5m = liq?.recent5m || {};
  return (
    <section className="col col-right">
      <div className="col-head">
        <h2>市场动量</h2>
        <span className="muted">{o.updatedAt ? clock(o.updatedAt) : ''}</span>
      </div>
      <div className="scroll">
        <FlowList title="资金共振" rows={o.confluenceList} mode="confluence" />
        <FlowList title="流向强度" rows={o.forceList || o.intensityList} mode="intensity" />
        {liq ? (
          <div className="rail-block">
            <div className="rb-head">公开强平 · 近{liq.windowMin || 60}分钟</div>
            <div className="overview-liq">
              <div className="liq-stat">
                <span>多爆</span>
                <b className="down">{liq.display?.long || fmtUsd(liq.longUsd)}</b>
                <i>占 {liq.longSharePct ?? 0}%</i>
              </div>
              <div className="liq-stat">
                <span>空爆</span>
                <b className="up">{liq.display?.short || fmtUsd(liq.shortUsd)}</b>
                <i>占 {liq.shortSharePct ?? 0}%</i>
              </div>
              <div className="liq-stat">
                <span>净压力</span>
                <b className={(liq.netUsd || 0) >= 0 ? 'up' : 'down'}>{liq.display?.net || fmtUsd(liq.netUsd)}</b>
                <i>空爆 − 多爆</i>
              </div>
              <div className="liq-stat">
                <span>近5分钟</span>
                <b>{fmtUsd((recent5m.longUsd || 0) + (recent5m.shortUsd || 0))}</b>
                <i>多 {fmtUsd(recent5m.longUsd)} / 空 {fmtUsd(recent5m.shortUsd)}</i>
              </div>
            </div>
            {(liq.top || []).slice(0, 4).map((r) => (
              <div key={r.symbol} className="rail-row">
                <span className="rank">{r.rank}</span>
                <TickerLink symbol={r.symbol} />
                <span className="boards-n">{r.display?.total || fmtUsd(r.totalUsd)}</span>
                <span className={`flow-pill ${r.dominantSide === 'long' ? 'out' : r.dominantSide === 'short' ? 'in' : 'mix'}`}>
                  {r.dominantSide === 'long' ? '多爆' : r.dominantSide === 'short' ? '空爆' : '均衡'}
                </span>
              </div>
            ))}
            {!liq.available ? <div className="empty" style={{ padding: 10 }}>{liq.note || '暂无公开强平数据'}</div> : null}
          </div>
        ) : null}
        {sig ? (
          <div className="rail-block">
            <div className="rb-head">延续 / 反转 · OI 异动</div>
            <div className="overview-signal">
              <span className="signal-badge continuation">延续 <b>{sig.continuation || 0}</b></span>
              <span className="signal-badge reversal">反转 <b>{sig.reversal || 0}</b></span>
              <span className="signal-badge neutral">待确认 <b>{sig.neutral || 0}</b></span>
            </div>
            {(sig.rows || []).slice(0, 5).map((r, i) => (
              <div key={`${r.symbol}-${r.ts}-${i}`} className="rail-row">
                <span className="rank">{i + 1}</span>
                <TickerLink symbol={r.symbol} />
                <span className="boards-n">{r.label}</span>
                <span className={`signal-badge ${r.type}`}>{r.confidence}%</span>
              </div>
            ))}
            {!sig.rows?.length ? <div className="empty" style={{ padding: 10 }}>暂无可判断的 OI 异动</div> : null}
          </div>
        ) : null}
        <div className="rail-block">
          <div className="rb-head">市场概览</div>
          {rows.map((r) => (
            <div key={r.key} className="mkt-row">
              <span className="lab">{r.label}</span>
              <span className={`num ${r.side === 'up' ? 'up' : r.side === 'down' ? 'down' : ''}`}>{r.value}</span>
              <div className="sub">
                <span><b>{r.regime || '—'}</b></span>
                <span>较上期 {r.vsPrior || '—'}</span>
              </div>
            </div>
          ))}
          {!rows.length ? <div className="empty" style={{ padding: 12 }}>暂无概览</div> : null}
        </div>
      </div>
    </section>
  );
}


const WATCH_FILTERS = [
  { id: 'active', label: '活跃' },
  { id: 'setup', label: '构筑' },
  { id: 'armed', label: '待触发' },
  { id: 'triggered', label: '已触发' },
  { id: 'invalid', label: '失效' },
  { id: 'all', label: '全部' },
];

function WatchCard({ entry, active, onSelect }) {
  const plan = entry.plan || {};
  const side = plan.activeSide === 'short' ? 'short' : 'long';
  const p = plan[side] || {};
  const m = entry.metrics || {};
  const warn = (entry.warnings || [])[0];
  return (
    <button
      type="button"
      className={`watch-card watch-stage-${entry.stage} ${active ? 'selected' : ''}`}
      onClick={() => onSelect(entry.symbol)}
      aria-pressed={active}
    >
      <div className="watch-card-head">
        <span className={`watch-stage ${entry.stage}`}>{entry.stageLabel}</span>
        <span className="watch-sym">{entry.symbol}</span>
        <span className={`watch-bias ${entry.bias}`}>{entry.biasLabel}</span>
        <span className="grow" />
        <span className={`watch-grade ${entry.grade}`}>{entry.grade}</span>
        <span className="watch-score">{entry.score}</span>
      </div>
      <div className="watch-card-mid">
        <span className="watch-price">{formatPrice(m.price)}</span>
        <span className={m.priceSinceDetectPct >= 0 ? 'up' : 'down'}>{signedPct(m.priceSinceDetectPct)}</span>
        <span className="muted">侦测后</span>
        <span className="grow" />
        <span className="watch-oi">OI 保留 <b>{m.oiRetentionPct}%</b></span>
      </div>
      <div className="watch-plan-line">
        <span className={`watch-side-tag ${side}`}>{plan.activeSide === 'both' ? '双向' : p.sideLabel}</span>
        <span>触发 <b>{formatPrice(p.trigger)}</b></span>
        <span>止损 <b>{formatPrice(p.stop)}</b></span>
        <span>T1 <b>{formatPrice(p.target1)}</b></span>
        <span className="muted">RR {p.rr || 1.5}</span>
      </div>
      {entry.judgment ? (
        <div className={`signal-line ${signalClass(entry.judgment)}`}>
          <b>{entry.judgment.label}</b> · {entry.judgment.confidence}%
          <span className="playbook"> · {QUADRANT_TEXT[entry.judgment.quadrant] || entry.judgment.quadrantLabel} · {entry.judgment.playbook}</span>
        </div>
      ) : null}
      <LiqMini liq={entry.liquidation} />
      <div className="watch-tags">
        <span>量比 {m.volumeRatio}x</span>
        <span>FR {m.fundingDisplay}</span>
        <span>箱体 {m.boxWidthAtr} ATR</span>
        {warn ? <span className="watch-warn-inline" title={warn}>{warn}</span> : null}
      </div>
      {entry.triggered ? (
        <div className={`watch-triggered-note ${entry.outcome?.status || 'running'}`}>
          {entry.triggered.side === 'long' ? '多' : '空'}单已于 {clock(entry.triggered.at)} 触发 · {entry.outcome?.note || '持有观察'}
        </div>
      ) : null}
    </button>
  );
}

function WatchDetail({ entry, nowTs, onDismiss, dismissBusy }) {
  if (!entry) {
    return (
      <aside className="watch-side watch-intro">
        <h2>怎么用这个观察池</h2>
        <p>OI 异动只说明杠杆在进场或离场，<b>不直接给方向</b>。入池后先等 5 分钟，再等 20 分钟箱体收敛，最后等放量突破触发位。</p>
        <ol>
          <li><b>刚侦测</b>：只记录，不追第一根。</li>
          <li><b>确认中</b>：OI 没回吐、价格开始跟随。</li>
          <li><b>构筑中</b>：箱体收紧，算多空两套触发/止损。</li>
          <li><b>待触发</b>：价格靠近触发位，等放量。</li>
          <li><b>已触发</b>：按计划执行；失效就看 OI 回吐与价格破坏。</li>
        </ol>
        <p className="wd-note">仓位建议：单笔风险 0.5%–1% 账户权益；山寨币滑点大，触发后优先等回踩，不追已经离开触发位 0.5 ATR 的价格。</p>
      </aside>
    );
  }
  const m = entry.metrics || {};
  const plan = entry.plan || {};
  const p = plan[entry.triggered?.side || (entry.bias === 'short' ? 'short' : 'long')] || plan.long || {};
  return (
    <aside className="watch-side">
      <div className="wd-head">
        <div className="wd-title">
          <span className={`watch-stage ${entry.stage}`}>{entry.stageLabel}</span>
          <div className="wd-sym-row">
            <h2>{entry.symbol}</h2>
            <span className={`watch-bias ${entry.bias}`}>{entry.biasLabel}</span>
          </div>
          <span className="wd-name">{entry.name} · {entry.category}</span>
        </div>
        <div className={`wd-score ${entry.grade}`}>
          <b>{entry.score}</b>
          <span>{entry.grade}</span>
        </div>
      </div>
      <div className="wd-sub">
        <span>侦测 {clock(entry.createdAt)}</span>
        <span>已观察 {entry.ageMin} 分钟</span>
        <span>剩余 {remainText(Math.floor((entry.expiresAt - nowTs) / 1000))}</span>
      </div>

      {entry.triggered ? (
        <div className={`wd-triggered ${entry.outcome?.status || 'running'}`}>
          <b>{entry.triggered.side === 'long' ? '多单' : '空单'}已触发</b>
          <span>{clock(entry.triggered.at)} @ {formatPrice(entry.triggered.price)}</span>
          <span>{entry.outcome?.note || '持有观察'} · 最大有利 {signedPct(entry.outcome?.favorablePct)} / 最大不利 {signedPct(entry.outcome?.adversePct)}</span>
        </div>
      ) : null}

      {entry.judgment ? (
        <div className={`wd-signal ${entry.judgment.type}`}>
          <div className="wd-signal-head">
            <b>{entry.judgment.label}</b>
            <span className={`signal-badge ${entry.judgment.type}`}>{entry.judgment.type === 'continuation' ? '延续' : entry.judgment.type === 'reversal' ? '反转' : '待确认'}</span>
            <span className="score">延续 {entry.judgment.continuationScore} / 反转 {entry.judgment.reversalScore}</span>
            <span className="conf">{entry.judgment.confidence}%</span>
          </div>
          <div className="wd-signal-meta">
            {QUADRANT_TEXT[entry.judgment.quadrant] || entry.judgment.quadrantLabel}
            {' · '}强平主导 {entry.judgment.liquidationSide === 'long' ? '多爆' : entry.judgment.liquidationSide === 'short' ? '空爆' : '—'}
            {' · '}{entry.judgment.dataQuality === 'liq+oi' ? 'OI+强平' : '仅 OI（置信度封顶）'}
          </div>
          <div className="signal-bar" aria-hidden>
            <span className="cont-fill" style={{ width: `${Math.round((entry.judgment.continuationScore / Math.max(entry.judgment.continuationScore + entry.judgment.reversalScore, 1)) * 100)}%` }} />
            <span className="rev-fill" style={{ width: `${Math.round((entry.judgment.reversalScore / Math.max(entry.judgment.continuationScore + entry.judgment.reversalScore, 1)) * 100)}%` }} />
          </div>
          <div className="playbook">执行：{entry.judgment.playbook}</div>
          {(entry.judgment.reasons || []).length ? (
            <ul className="wd-list">
              {entry.judgment.reasons.slice(0, 3).map((r) => <li key={r}>{r}</li>)}
            </ul>
          ) : null}
          {(entry.judgment.risks || []).length ? (
            <ul className="wd-list warn">
              {entry.judgment.risks.slice(0, 3).map((r) => <li key={r}>{r}</li>)}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="wd-metrics">
        <div className="wd-metric"><span>现价</span><b>{formatPrice(m.price)}</b><i className={m.priceSinceDetectPct >= 0 ? 'up' : 'down'}>{signedPct(m.priceSinceDetectPct)}</i></div>
        <div className="wd-metric"><span>OI 保留</span><b>{m.oiRetentionPct}%</b><i>侦测后 {signedPct(m.oiSinceDetectPct)}</i></div>
        <div className="wd-metric"><span>资金费率</span><b>{m.fundingDisplay}</b><i>拥挤度参考</i></div>
        <div className="wd-metric"><span>量比</span><b>{m.volumeRatio}x</b><i>近 3 根 / 异动前</i></div>
        <div className="wd-metric"><span>触发量</span><b>{m.barVolumeRatio}x</b><i>前 20 根均量 · 0.9–1.5</i></div>
        <div className="wd-metric"><span>高周期</span><b>{m.tf15 === 'up' ? '多' : m.tf15 === 'down' ? '空' : '—'} / {m.tf1h === 'up' ? '多' : m.tf1h === 'down' ? '空' : '—'}</b><i>15m / 1h EMA8-21</i></div>
        <div className="wd-metric"><span>箱体</span><b>{formatPrice(m.boxLow)}–{formatPrice(m.boxHigh)}</b><i>{m.boxWidthAtr} ATR / {m.boxWidthPct}%</i></div>
        <div className="wd-metric"><span>ATR</span><b>{m.atrPct}%</b><i>5m · 止损基准</i></div>
        <div className="wd-metric"><span>VWAP</span><b>{formatPrice(m.vwap)}</b><i>现价偏离 {signedPct(m.vwapDistancePct)}</i></div>
        <div className="wd-metric"><span>24h 成交额</span><b>{m.quoteVolumeDisplay}</b><i>BTC 15m {signedPct(m.btc15mPct)}</i></div>
        <div className="wd-metric"><span>多爆 1h</span><b className="down">{entry.liquidation?.display?.long || fmtUsd(entry.liquidation?.longUsd)}</b><i>{entry.liquidation ? `占 ${entry.liquidation.longSharePct}%` : '数据暂缺'}</i></div>
        <div className="wd-metric"><span>空爆 1h</span><b className="up">{entry.liquidation?.display?.short || fmtUsd(entry.liquidation?.shortUsd)}</b><i>{entry.liquidation ? `占 ${entry.liquidation.shortSharePct}%` : '数据暂缺'}</i></div>
        <div className="wd-metric"><span>强平净压</span><b className={(entry.liquidation?.netUsd || 0) >= 0 ? 'up' : 'down'}>{entry.liquidation?.display?.net || fmtUsd(entry.liquidation?.netUsd)}</b><i>空爆 − 多爆</i></div>
        <div className="wd-metric"><span>5m 骤增</span><b>{entry.liquidation ? `${entry.liquidation.burstRatio}x` : '—'}</b><i>{entry.liquidation?.recent5m ? `近5m ${fmtUsd((entry.liquidation.recent5m.longUsd || 0) + (entry.liquidation.recent5m.shortUsd || 0))}` : '无数据'}</i></div>
      </div>

      <div className="wd-section">
        <h3>双向入场计划 <span className="muted">触发后才执行，不提前埋伏</span></h3>
        <div className="wd-plans">
          {['long', 'short'].map((side) => {
            const q = plan[side];
            if (!q) return null;
            const isActive = entry.triggered ? entry.triggered.side === side : plan.activeSide === side;
            return (
              <div key={side} className={`wd-plan ${side} ${isActive ? 'active' : ''} ${q.valid ? '' : 'invalid'}`}>
                <div className="wd-plan-head">
                  <b>{q.sideLabel}计划</b>
                  <span>{q.valid ? '结构可用' : '暂不可用'}</span>
                </div>
                <div className="wd-levels">
                  <span>触发 <b>{formatPrice(q.trigger)}</b></span>
                  <span>止损 <b>{formatPrice(q.stop)}</b></span>
                  <span>T1 <b>{formatPrice(q.target1)}</b></span>
                  <span>T2 <b>{formatPrice(q.target2)}</b></span>
                </div>
                <div className="wd-plan-foot">
                  RR {q.rr}/{q.rr2} · 止损距离 {q.stopPct}% · 距触发 {signedPct(q.triggerDistancePct)}
                </div>
                <div className="wd-plan-note">{q.note}</div>
              </div>
            );
          })}
        </div>
      </div>

      {(entry.reasons || []).length ? (
        <div className="wd-section">
          <h3>入池理由</h3>
          <ul className="wd-list">
            {entry.reasons.slice(0, 5).map((r) => <li key={r}>{r}</li>)}
          </ul>
        </div>
      ) : null}

      {(entry.warnings || []).length ? (
        <div className="wd-section">
          <h3>风险提示</h3>
          <ul className="wd-list warn">
            {entry.warnings.slice(0, 5).map((r) => <li key={r}>{r}</li>)}
          </ul>
        </div>
      ) : null}

      <div className="wd-section">
        <h3>失效条件</h3>
        <ul className="wd-check">
          {(entry.invalidation || []).map((x) => (
            <li key={x.key} className={x.ok ? 'ok' : 'bad'}>
              <span>{x.ok ? '✓' : '✕'}</span>
              <b>{x.label}</b>
              <i>{x.detail}</i>
            </li>
          ))}
        </ul>
      </div>

      <div className="wd-section">
        <h3>阶段时间线</h3>
        <ol className="wd-timeline">
          {(entry.timeline || []).slice(-7).reverse().map((t, i) => (
            <li key={`${t.ts}-${i}`}>
              <span>{clock(t.ts)}</span>
              <b>{t.label}</b>
              <i>{t.note}</i>
            </li>
          ))}
        </ol>
      </div>

      <div className="wd-actions">
        <Link href={`/coin/${encodeURIComponent(entry.symbol)}`} className="btn ghost">币种详情</Link>
        <button type="button" className="btn ghost danger" disabled={dismissBusy === entry.symbol} onClick={() => onDismiss(entry.symbol)}>
          {dismissBusy === entry.symbol ? '…' : '移出观察池'}
        </button>
      </div>
      <p className="wd-note">更新 {clockFull(entry.updatedAt)} · 数据 {entry.source} · 规则辅助，不构成投资建议</p>
    </aside>
  );
}

function WatchView({ entries, meta, err, loaded, stage, setStage, q, setQ, selected, onSelect, nowTs, onDismiss, dismissBusy }) {
  const counts = meta?.counts || {};
  const updated = meta?.generatedAt ? clock(meta.generatedAt) : '—';
  return (
    <main className="watch-page">
      <div className="watch-top">
        <div className="watch-summary">
          <span><i className="dot active" />活跃 <b>{counts.active ?? 0}</b></span>
          <span><i className="dot armed" />待触发 <b>{counts.armed ?? 0}</b></span>
          <span><i className="dot hot" />已触发 <b>{counts.triggered ?? 0}</b></span>
          <span><i className="dot bad" />失效 <b>{(counts.invalid ?? 0) + (counts.expired ?? 0)}</b></span>
        </div>
        <div className="seg watch-seg">
          {WATCH_FILTERS.map((f) => (
            <button key={f.id} type="button" className={stage === f.id ? 'active' : ''} onClick={() => setStage(f.id)}>{f.label}</button>
          ))}
        </div>
        <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索币种" aria-label="搜索观察池" />
        <span className="muted watch-updated">更新 {updated} · {meta?.tickMs ? `${Math.round(meta.tickMs / 1000)}s` : '—'}</span>
      </div>
      {err ? <div className="err">{err}</div> : null}
      <div className="watch-body">
        <div className="watch-list">
          {entries.map((e) => (
            <WatchCard key={`${e.symbol}-${e.id}`} entry={e} active={selected === e.symbol} onSelect={onSelect} />
          ))}
          {!entries.length ? (
            <div className="watch-empty">
              <h3>{loaded ? '暂无观察中的币种' : '加载中…'}</h3>
              <p>OI 异动出现后会自动入池。若雷达暂时没有大额异动，这里保持为空是正常的，不硬推。</p>
            </div>
          ) : null}
        </div>
        <WatchDetail entry={selected} nowTs={nowTs} onDismiss={onDismiss} dismissBusy={dismissBusy} />
      </div>
    </main>
  );
}

const BT_QUADRANTS = [
  { key: 'oi_up_price_up', oi: '↑', px: '↑', action: '做多', side: 'long', note: '增仓推动', divergent: false },
  { key: 'oi_up_price_down', oi: '↑', px: '↓', action: '做多', side: 'long', note: '增仓吸收', divergent: true },
  { key: 'oi_down_price_up', oi: '↓', px: '↑', action: '做空', side: 'short', note: '空头回补', divergent: true },
  { key: 'oi_down_price_down', oi: '↓', px: '↓', action: '做空', side: 'short', note: '减仓下跌', divergent: false },
];

const BT_IM_ROWS = [
  { tag: 'quadrant_oi_direction', label: '四象限统一按 OI 方向', tone: 'lead' },
  { tag: 'cont_same_quadrant', label: '同向象限：OI↑价↑多 / OI↓价↓空', tone: 'good' },
  { tag: 'fade_opposed_quadrant', label: '背离象限：OI↑价↓多 / OI↓价↑空', tone: 'good' },
  { tag: 'cont_opposed_quadrant', label: '背离象限仍按判定方向（反例）', tone: 'bad' },
  { tag: 'cont_all', label: '判定方向（延续，全部）', tone: '' },
  { tag: 'fade_judgment', label: '反向跟随判定（安慰剂）', tone: 'bad' },
];

const BT_PROFILE_TEXT = { baseline: '基线', optimized: '优化档', volume: '量能档' };
const BT_FILTER_TEXT = { all: '全部触发', all_aligned: '判定一致', neutral: 'neutral' };

function btWin(v) {
  return v == null || !Number.isFinite(Number(v)) ? '—' : `${(Number(v) * 100).toFixed(1)}%`;
}

function btR(v, digits = 2) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n) < 0.5 * 10 ** -digits) return `${(0).toFixed(digits)}R`;
  return `${n > 0 ? '+' : ''}${n.toFixed(digits)}R`;
}

function btInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString('en-US') : '—';
}

function btPeriod(run, label) {
  return (run?.periods || []).find((p) => p.label === label)?.avgR;
}

function btWindowText(run) {
  const ws = run?.windows || [];
  return ws.length ? ws.map((w) => btR(w.avgR)).join(' / ') : '—';
}

function btSignClass(v) {
  const n = Number(v);
  return n > 0 ? 'up' : n < 0 ? 'down' : '';
}

function StrategyView({ data, err, loading, onReload }) {
  if (loading) {
    return (
      <div className="simple-main">
        <div className="bt-loading">加载回测结果…</div>
      </div>
    );
  }
  if (err) {
    return (
      <div className="simple-main">
        <div className="bt-error">
          <h2>回测数据加载失败</h2>
          <p>{err}</p>
          <button type="button" className="bt-retry" onClick={onReload}>重试</button>
        </div>
      </div>
    );
  }
  if (!data) return null;
  if (!data.available) {
    return (
      <div className="simple-main">
        <div className="empty">
          <h2>暂无回测结果</h2>
          <p>{data.note || '先运行回测脚本，再刷新这个页面。'}</p>
          <button type="button" className="bt-retry" onClick={onReload}>重新加载</button>
        </div>
      </div>
    );
  }

  const lead = (data.immediate || []).find((s) => s.tag === 'quadrant_oi_direction');
  const quadStats = Object.fromEntries((lead?.quadrants || []).map((q) => [q.key, q]));
  const immediateByTag = Object.fromEntries((data.immediate || []).map((s) => [s.tag, s]));

  return (
    <div className="simple-main bt-page">
      <section className="bt-hero">
        <div>
          <div className="bt-eyebrow">策略评估 / OI 异动判定</div>
          <h1>方向只看 OI，价格只用来分类</h1>
          <p className="bt-sub">
            5m OI 异动当根收盘判定，下一根开盘入场。OI 增加做多、OI 减少做空；OI 与价格背离时按吸收/回补处理，
            而不是顺着价格追延续。
          </p>
          <div className="bt-tags">
            <span className="bt-tag">{data.period}</span>
            <span className="bt-tag">异动 {btInt(data.universe?.events)}</span>
            <span className="bt-tag">币种 {data.universe?.symbols}</span>
            <span className="bt-tag warn">数据 {data.dataQuality}</span>
            <span className="bt-tag">{data.params?.stop} 止损 · {data.params?.target} 止盈 · {data.params?.hold}</span>
          </div>
        </div>
        <aside className="bt-verdict">
          <div className="bt-eyebrow">结论</div>
          <div className="bt-verdict-title">候选规则，不是上线结论</div>
          <ul>
            <li>训练 / 验证 / 三段窗口方向一致</li>
            <li>但只有 OI 数据，缺资金费率与逐笔强平</li>
            <li>接到观察池触发上过滤，没有增益</li>
          </ul>
        </aside>
      </section>

      <div className="bt-kpis">
        {[
          ['交易笔数', btInt(lead?.trades), ''],
          ['胜率', btWin(lead?.winRate), ''],
          ['平均 R', btR(lead?.avgR), btSignClass(lead?.avgR)],
          ['总 R', btR(lead?.totalR, 0), btSignClass(lead?.totalR)],
          ['最大回撤', lead ? `${Number(lead.maxDdR).toFixed(1)}R` : '—', 'down'],
          ['t 值', lead && Number.isFinite(Number(lead.tStat)) ? Number(lead.tStat).toFixed(1) : '—', ''],
        ].map(([label, value, cls]) => (
          <div className="stat-card bt-kpi" key={label}>
            <div className="label">{label}</div>
            <div className={`stat-val ${cls}`}>{value}</div>
          </div>
        ))}
      </div>

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>四象限动作表</h2>
          <span>同向延续，背离反转；多空只看 OI 变化</span>
        </div>
        <div className="bt-quad-grid">
          {BT_QUADRANTS.map((q) => {
            const s = quadStats[q.key];
            return (
              <div key={q.key} className={`bt-quad ${q.side === 'long' ? 'is-long' : 'is-short'} ${q.divergent ? 'is-divergent' : ''}`}>
                <div className="bt-quad-top">
                  <span className="bt-quad-name">OI {q.oi} <i>/</i> 价 {q.px}</span>
                  <span className={`bt-action ${q.side}`}>{q.action}</span>
                </div>
                <div className="bt-quad-note">
                  {q.note}{q.divergent ? <b className="warn"> · 背离</b> : null}
                </div>
                <div className="bt-quad-stats">
                  <span>n {btInt(s?.trades)}</span>
                  <span>胜率 {btWin(s?.winRate)}</span>
                  <span className={btSignClass(s?.avgR)}>{btR(s?.avgR)}</span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>即时判定 · 分规则对比</h2>
          <span>异动当根收盘判定；胜率 = 净R &gt; 0</span>
        </div>
        <div className="bt-table-wrap">
          <table className="coin-table bt-table">
            <thead>
              <tr>
                <th>规则</th>
                <th className="num">笔数</th>
                <th className="num">胜率</th>
                <th className="num">平均R</th>
                <th className="num">总R</th>
                <th className="num">回撤</th>
                <th className="num">t</th>
                <th className="num">训练 45d</th>
                <th className="num">验证 46d</th>
                <th className="num">w1 / w2 / w3</th>
              </tr>
            </thead>
            <tbody>
              {BT_IM_ROWS.map((row) => {
                const s = immediateByTag[row.tag];
                if (!s) return null;
                return (
                  <tr key={row.tag} className={row.tone ? `bt-row-${row.tone}` : ''}>
                    <td>
                      {row.label}
                      {row.tone === 'lead' ? <span className="bt-tag lead">候选</span> : null}
                    </td>
                    <td className="num">{btInt(s.trades)}</td>
                    <td className="num">{btWin(s.winRate)}</td>
                    <td className={`num ${btSignClass(s.avgR)}`}>{btR(s.avgR)}</td>
                    <td className={`num ${btSignClass(s.totalR)}`}>{btR(s.totalR)}</td>
                    <td className="num down">{Number(s.maxDdR).toFixed(1)}R</td>
                    <td className="num">{Number(s.tStat).toFixed(1)}</td>
                    <td className={`num ${btSignClass(btPeriod(s, 'train-45d'))}`}>{btR(btPeriod(s, 'train-45d'))}</td>
                    <td className={`num ${btSignClass(btPeriod(s, 'test-46d'))}`}>{btR(btPeriod(s, 'test-46d'))}</td>
                    <td className="num bt-windows">{btWindowText(s)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {data.baseline ? (
          <p className="bt-footnote">
            对照基线 {data.baseline.label}：{btInt(data.baseline.trades)} 笔 · 胜率 {btWin(data.baseline.winRate)} ·
            平均 {btR(data.baseline.avgR)} · 回撤 {Number(data.baseline.maxDdR).toFixed(1)}R ·
            t {Number(data.baseline.tStat).toFixed(1)}。本规则与 S1 同方向，只是去掉了 T2/T3 过滤：
            样本更多，但平均 R 略低，没有产生新的方向优势。
          </p>
        ) : null}
      </section>

      <div className="bt-two">
        <section className="bt-block">
          <div className="bt-sec-head">
            <h2>晚 15 分钟再做</h2>
            <span>预注册口径，优势消失</span>
          </div>
          <table className="coin-table bt-table">
            <thead>
              <tr>
                <th>规则</th>
                <th className="num">笔数</th>
                <th className="num">胜率</th>
                <th className="num">平均R</th>
                <th className="num">t</th>
              </tr>
            </thead>
            <tbody>
              {(data.delayed || []).map((s) => (
                <tr key={s.tag}>
                  <td>{s.label}</td>
                  <td className="num">{btInt(s.trades)}</td>
                  <td className="num">{btWin(s.winRate)}</td>
                  <td className={`num ${btSignClass(s.avgR)}`}>{btR(s.avgR)}</td>
                  <td className="num">{Number(s.tStat).toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="bt-block">
          <div className="bt-sec-head">
            <h2>判定时点敏感性</h2>
            <span>越晚判定，延续越差</span>
          </div>
          <table className="coin-table bt-table">
            <thead>
              <tr>
                <th>等待</th>
                <th className="num">延续 n</th>
                <th className="num">延续 平均R</th>
                <th className="num">反转 n</th>
                <th className="num">反转 平均R</th>
              </tr>
            </thead>
            <tbody>
              {(data.delay || []).map((d) => (
                <tr key={d.bars}>
                  <td>{d.minutes} 分钟</td>
                  <td className="num">{btInt(d.continuation?.trades)}</td>
                  <td className={`num ${btSignClass(d.continuation?.avgR)}`}>{btR(d.continuation?.avgR)}</td>
                  <td className="num">{btInt(d.reversal?.trades)}</td>
                  <td className={`num ${btSignClass(d.reversal?.avgR)}`}>{btR(d.reversal?.avgR)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>判定作为观察池过滤器</h2>
          <span>沿用原有箱体触发，只加判定过滤</span>
        </div>
        <div className="bt-table-wrap">
          <table className="coin-table bt-table">
            <thead>
              <tr>
                <th>档位</th>
                <th>过滤</th>
                <th className="num">笔数</th>
                <th className="num">T1 胜率</th>
                <th className="num">平均R</th>
                <th className="num">训练 45d</th>
                <th className="num">验证 46d</th>
              </tr>
            </thead>
            <tbody>
              {(data.overlay || []).flatMap((p) => p.rows.map((r, i) => (
                <tr key={`${p.profile}-${r.tag}`}>
                  {i === 0 ? <td rowSpan={p.rows.length}>{BT_PROFILE_TEXT[p.profile] || p.profile}</td> : null}
                  <td>{BT_FILTER_TEXT[r.tag] || r.label}</td>
                  <td className="num">{btInt(r.trades)}</td>
                  <td className="num">{btWin(r.winRateT1)}</td>
                  <td className={`num ${btSignClass(r.avgNetR)}`}>{btR(r.avgNetR, 3)}</td>
                  <td className={`num ${btSignClass((r.periods || []).find((x) => x.label === 'train-45d')?.avgNetR)}`}>
                    {btR((r.periods || []).find((x) => x.label === 'train-45d')?.avgNetR, 3)}
                  </td>
                  <td className={`num ${btSignClass((r.periods || []).find((x) => x.label === 'test-46d')?.avgNetR)}`}>
                    {btR((r.periods || []).find((x) => x.label === 'test-46d')?.avgNetR, 3)}
                  </td>
                </tr>
              )))}
            </tbody>
          </table>
        </div>
        <p className="bt-footnote">
          三个档位在触发时都没有反转判定样本；neutral 的 +0.10～0.13R 在验证段不稳定，不能当过滤器用。
        </p>
      </section>

      <section className="bt-block bt-limits">
        <div className="bt-sec-head">
          <h2>这批数据不能证明什么</h2>
          <span>先看边界，再决定是否组合新策略</span>
        </div>
        <ul>
          {(data.limitations || []).map((line) => <li key={line}>{line}</li>)}
        </ul>
      </section>

      <div className="bt-footer">
        <span>
          静态回测 · 生成于 {data.generatedAt ? new Date(data.generatedAt).toLocaleString('zh-CN') : '—'} ·
          源 {data.source}
        </span>
        <button type="button" className="bt-retry" onClick={onReload}>刷新</button>
      </div>
    </div>
  );
}

const US_COLUMN_PINNED = ['QQQ', 'SOXL', 'XAUUSD', 'WTI'];
const MONITOR_RANK = { core: 0, leader: 1, watch: 2 };

function buildLiveOpportunityColumns(items) {
  const bySym = new Map(items.map((i) => [i.symbol, i]));
  const take = (syms) => syms.map((s) => bySym.get(s)).filter(Boolean);

  const leaderSyms = items.filter((i) => i.group === 'leaders').map((i) => i.symbol);
  const usOrder = [...US_COLUMN_PINNED];
  for (const s of leaderSyms) {
    if (!usOrder.includes(s)) usOrder.push(s);
  }
  const usItems = take(usOrder);

  const cryptoItems = items
    .filter((i) => i.group === 'crypto')
    .sort(
      (a, b) => (MONITOR_RANK[a.monitor] ?? 9) - (MONITOR_RANK[b.monitor] ?? 9)
        || a.symbol.localeCompare(b.symbol),
    );

  const globalItems = items
    .filter((i) => i.group === 'global')
    .sort((a, b) => a.symbol.localeCompare(b.symbol));

  return [
    {
      key: 'us',
      label: '美股龙头',
      note: '龙头个股 + QQQ · SOXL · 黄金 · 原油',
      items: usItems,
    },
    {
      key: 'crypto',
      label: '币圈核心资产',
      note: '点选行 → 下方看多周期形态/量能（非涨幅）',
      items: cryptoItems,
    },
    {
      key: 'global',
      label: '全球市场',
      note: '主要国家 / 区域指数',
      items: globalItems,
    },
  ].map((col) => ({ ...col, avg: asMeanChange(col.items) }));
}

function AssetGroupTable({ group, cryptoSel, onCryptoSelect }) {
  if (!group.items.length) {
    return <div className="empty" style={{ padding: 16 }}>暂无数据</div>;
  }
  const cryptoPick = group.key === 'crypto' && onCryptoSelect;
  if (cryptoPick) {
    return (
      <div className="as-table-wrap as-table-scroll">
        <table className="coin-table as-table as-table-compact">
          <colgroup>
            <col className="as-cw-asset" />
            <col className="as-cw-num" />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>资产</th>
              <th className="as-num">现价</th>
              <th>15m · 1h · 4h · 1d</th>
            </tr>
          </thead>
          <tbody>
            {group.items.map((i) => (
              <tr
                key={i.symbol}
                className={`as-row-pick ${cryptoSel === i.symbol ? 'active' : ''}`}
                onClick={() => onCryptoSelect(i.symbol)}
                title="点击查看各周期形态、量能与偏多偏空"
              >
                <td className="as-asset">
                  <span className="as-sym">{i.symbol}</span>
                  <span className="as-name">{i.name}</span>
                </td>
                <td className="as-num as-strong">{asPriceText(i)}</td>
                <td className="muted" style={{ fontSize: 12 }}>
                  {cryptoSel === i.symbol ? '已选 · 见下方结构' : '点选 → 形态/量能/判定'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <div className="as-table-wrap as-table-scroll">
      <table className="coin-table as-table as-table-compact">
        <colgroup>
          <col className="as-cw-asset" />
          <col className="as-cw-num" />
          <col className="as-cw-num" />
          <col className="as-cw-num" />
          <col className="as-cw-num" />
          <col className="as-cw-num" />
        </colgroup>
        <thead>
          <tr>
            <th>资产</th>
            <th className="as-num">现价</th>
            <th className="as-num">1日</th>
            <th className="as-num">1周</th>
            <th className="as-num">1月</th>
            <th className="as-num">波动D</th>
          </tr>
        </thead>
        <tbody>
          {group.items.map((i) => <AssetRowCompact item={i} key={i.symbol} />)}
        </tbody>
      </table>
    </div>
  );
}

function AssetRowCompact({ item }) {
  const cls = item.change == null ? '' : item.change > 0 ? 'up' : item.change < 0 ? 'down' : '';
  return (
    <tr title={item.drivers?.length ? `驱动：${item.drivers.join('、')}` : undefined}>
      <td className="as-asset">
        <span className="as-sym">{item.symbol}</span>
        <span className="as-name">{item.name}</span>
      </td>
      <td className="as-num as-strong">{asPriceText(item)}</td>
      <td className={`as-num ${cls}`}>{signedPct(item.change)}</td>
      <td className={`as-num as-dim ${cls}`}>{signedPct(item.perfW)}</td>
      <td className={`as-num as-dim ${cls}`}>{signedPct(item.perf1M)}</td>
      <td className="as-num as-dim">{asVolText(item.volatility)}</td>
    </tr>
  );
}

function AssetRow({ item }) {
  const cls = item.change == null ? '' : item.change > 0 ? 'up' : item.change < 0 ? 'down' : '';
  return (
    <tr title={item.drivers?.length ? `驱动：${item.drivers.join('、')}` : undefined}>
      <td className="as-asset">
        <span className="as-sym">{item.symbol}</span>
        <span className="as-name">{item.name}</span>
        <i className={`as-lv ${item.monitor}`}>{AS_LEVEL_TEXT[item.monitor] || item.monitor}</i>
      </td>
      <td className="as-num as-strong">{asPriceText(item)}</td>
      <td className={`as-num ${cls}`}>{signedPct(item.change)}</td>
      <td className={`as-num as-dim ${cls}`}>{signedPct(item.perfW)}</td>
      <td className={`as-num as-dim ${cls}`}>{signedPct(item.perf1M)}</td>
      <td className="as-num as-dim">{asTurnover(item.turnover)}</td>
      <td className="as-num as-dim">{asVolText(item.volatility)}</td>
      <td className="as-tags">{(item.tags || []).map((t) => <span className="as-tag" key={t}>{t}</span>)}</td>
    </tr>
  );
}

function AssetView({ data, err, loading, busy, onReload, cryptoSel, onCryptoSelect, structureSection }) {
  const [q, setQ] = useState('');
  const [level, setLevel] = useState('all');

  if (loading && !data) {
    return <div className="simple-main bt-page"><div className="bt-loading">加载资产行情…</div></div>;
  }
  if (err && !data) {
    return (
      <div className="simple-main bt-page">
        <div className="bt-error">
          <h2>资产行情加载失败</h2>
          <p>{err}</p>
          <button type="button" className="as-refresh" onClick={onReload}>重试</button>
        </div>
      </div>
    );
  }
  if (!data) return null;

  const s = data.summary || {};
  const all = (data.groups || []).flatMap((g) => (g.items || []).map((i) => ({ ...i, group: g.key })));
  const quoted = all.filter((i) => i.change != null);
  const mover = quoted.reduce(
    (best, i) => (best == null || Math.abs(i.change) > Math.abs(best.change) ? i : best),
    null,
  );
  const pct = s.breadthPct == null ? 0 : Math.max(0, Math.min(100, s.breadthPct));
  const needle = q.trim().toLowerCase();
  const filteredItems = all.filter((i) => {
    if (level !== 'all' && i.monitor !== level) return false;
    if (!needle) return true;
    return i.symbol.toLowerCase().includes(needle)
      || i.name.toLowerCase().includes(needle)
      || (i.tags || []).some((t) => t.toLowerCase().includes(needle));
  });
  const columns = buildLiveOpportunityColumns(filteredItems);
  const hasColumns = columns.some((c) => c.items.length);

  return (
    <div className="simple-main bt-page as-page">
      <section className="as-hero">
        <div>
          <div className="bt-eyebrow">实时机会 · LIVE OPPORTUNITY BOARD</div>
          <h1>三列对照：美股 · 币圈 · 全球</h1>
          <p className="bt-sub">
            左列美股龙头（含 QQQ、SOXL、黄金、原油），中列币圈点选后在下方展示
            <strong>多周期形态/量能/偏多偏空</strong>（非各周期涨跌幅），右列主要国家与区域指数。
            行情为 TradingView 快照；清单在 api/config/assets.json 维护。
          </p>
          <div className="bt-tags">
            <span className="bt-tag">资产 {s.total ?? all.length}</span>
            <span className="bt-tag">3 列</span>
            <span className="bt-tag">美股/全球 1D·1W·1M</span>
            {onCryptoSelect ? <span className="bt-tag">币圈多周期结构</span> : <span className="bt-tag">1D / 1W / 1M</span>}
            {data.quoteFallback ? <span className="bt-tag warn">回退行情</span> : null}
            {data.stale ? <span className="bt-tag warn">行情延迟</span> : <span className="bt-tag">快照行情</span>}
          </div>
        </div>
        <aside className="as-breadth">
          <div className="bt-eyebrow">市场广度</div>
          <div className="as-breadth-num">{s.advancers ?? 0}<span> / {s.total ?? all.length} 上涨</span></div>
          <div className="as-bar" aria-hidden>
            <i className="is-up" style={{ width: `${pct}%` }} />
            <i className="is-down" style={{ width: `${100 - pct}%` }} />
          </div>
          <div className="as-breadth-note">
            {asBreadthLabel(s.breadthPct)} · 下跌 {s.decliners ?? 0} · 平 {s.flat ?? 0}
          </div>
        </aside>
      </section>

      <div className="as-kpis">
        {[
          ['风险资产均值', signedPct(s.riskAvg), s.riskAvg == null ? '' : s.riskAvg >= 0 ? 'up' : 'down', '权益 · 币圈 · 区域'],
          ['避险资产均值', signedPct(s.defensiveAvg), s.defensiveAvg == null ? '' : s.defensiveAvg >= 0 ? 'up' : 'down', '黄金 · 白银 · 长债'],
          ['VIX', signedPct(s.vix?.change), '', s.vix?.price != null ? Number(s.vix.price).toFixed(2) : '—'],
          ['美元指数', signedPct(s.dxy?.change), '', s.dxy?.price != null ? Number(s.dxy.price).toFixed(2) : '—'],
          ['美债10Y', signedPct(s.us10y?.change), '', s.us10y?.price != null ? `${Number(s.us10y.price).toFixed(2)}%` : '—'],
          ['最大异动', mover ? `${mover.symbol} ${signedPct(mover.change)}` : '—', mover ? (mover.change >= 0 ? 'up' : 'down') : '', mover ? mover.name : '—'],
        ].map(([label, value, cls, note]) => (
          <div className="stat-card as-kpi" key={label}>
            <div className="label">{label}</div>
            <div className={`stat-val ${cls}`}>{value}</div>
            <div className="as-kpi-note">{note}</div>
          </div>
        ))}
      </div>

      <div className="as-tools">
        <input
          className="as-search"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜索代码 / 名称 / 属性"
          aria-label="搜索资产"
        />
        <div className="as-levels" role="group" aria-label="监控级别">
          {AS_LEVELS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`as-chip ${level === key ? 'on' : ''}`}
              onClick={() => setLevel(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="as-updated">
          行情 {data.updatedAt ? clock(new Date(data.updatedAt).getTime()) : '—'}
          {data.available === false ? ' · 暂不可用' : data.stale ? ' · 延迟' : ''}
        </span>
        <button type="button" className="as-refresh" onClick={onReload} disabled={busy}>
          {busy ? '刷新中…' : '刷新'}
        </button>
      </div>

      {err ? <div className="err">{err}</div> : null}
      {data.error && (data.summary?.quoted ?? 0) === 0 ? (
        <div className="err" style={{ marginBottom: 4 }}>
          外部行情不可用（{data.error}）。已尝试 Binance / 演示回填；若仍为「—」请检查网络或代理。
        </div>
      ) : null}

      <div className="as-columns">
        {columns.map((g) => (
          <section className="as-block as-col" key={g.key}>
            <div className="bt-sec-head as-col-head">
              <h2>{g.label}</h2>
              <span className={`as-group-avg ${g.avg == null ? '' : g.avg >= 0 ? 'up' : 'down'}`}>
                {g.items.length} 个 · 均值 {signedPct(g.avg)}
              </span>
              <span className="as-col-note">{g.note}</span>
            </div>
            <AssetGroupTable group={g} cryptoSel={cryptoSel} onCryptoSelect={onCryptoSelect} />
          </section>
        ))}
      </div>

      {structureSection || null}

      {!hasColumns ? (
        <div className="empty">
          <h2>没有匹配的资产</h2>
          <p>换个代码、名称或属性关键词。</p>
        </div>
      ) : null}

      <section className="as-notes">
        <div className="bt-eyebrow">口径与边界</div>
        <ul>
          <li>美股/全球列为最近交易日或 1W/1M 涨跌；中列币圈不展示多周期涨幅，改为下方形态/量能结构。</li>
          <li>成交额缺失的资产（指数、外汇、利率、部分期货）显示为 —，不按 0 处理。</li>
          <li>资产清单是静态配置；排名、热门发现、滚动相关性与行为画像还没接入。</li>
          <li>属性标签是研究假设，不是回测结论；涨跌颜色只表示方向。</li>
        </ul>
      </section>

      <div className="bt-footer">
        <span>源 TradingView 快照 · 每 30 秒刷新 · 配置 api/config/assets.json</span>
        <span>{s.quoted ?? 0}/{s.total ?? all.length} 有报价</span>
      </div>
    </div>
  );
}

const RS_STATE_CLASS = { up: 'up', down: 'down', hot: 'warn', cold: 'cold', compression: 'cool', range: '' };

function rsFix(v, digits = 2) {
  return v == null || !Number.isFinite(Number(v)) ? '—' : Number(v).toFixed(digits);
}

function rsWin(v) {
  return v == null ? '—' : `${(Number(v) * 100).toFixed(0)}%`;
}

function rsAvg(v) {
  return v == null ? '—' : signedPct(Number(v) * 100);
}

function rsEnvText(env) {
  if (env === 'support') return '环境支持';
  if (env === 'against') return '环境相反';
  return '环境中性';
}

function rsCorrClass(v) {
  if (v == null) return 'na';
  if (v >= 0.6) return 'p3';
  if (v >= 0.25) return 'p2';
  if (v > -0.25) return 'p0';
  if (v > -0.6) return 'n2';
  return 'n3';
}

function ResearchView({ data, err, loading, busy, onReload }) {
  if (loading && !data) {
    return <div className="simple-main bt-page"><div className="bt-loading">拉取日线历史并计算规律… 首次可能需要十几秒</div></div>;
  }
  if (err && !data) {
    return (
      <div className="simple-main bt-page">
        <div className="bt-error">
          <h2>研究模块加载失败</h2>
          <p>{err}</p>
          <button type="button" className="as-refresh" onClick={onReload}>重试</button>
        </div>
      </div>
    );
  }
  if (!data) return null;
  if (!data.available) {
    return (
      <div className="simple-main bt-page">
        <div className="bt-error">
          <h2>历史行情不足</h2>
          <p>{data.error || '至少需要 3 个资产的历史数据。'}</p>
          <button type="button" className="as-refresh" onClick={onReload}>重试</button>
        </div>
      </div>
    );
  }

  const regime = data.regime || {};
  const assets = data.assets || [];
  const patterns = data.patterns || [];
  const similarity = data.similarity || [];
  const opps = data.opportunities || [];
  const corr = data.correlations || { labels: [], m30: [], m90: [] };
  const patternLabel = {};
  patterns.forEach((p) => { patternLabel[p.key] = p.label; });
  const updated = data.updatedAt ? data.updatedAt.replace('T', ' ').slice(0, 16) : '—';

  return (
    <div className="simple-main bt-page rs-page">
      <section className="as-hero rs-hero">
        <div>
          <div className="bt-eyebrow">规律观察 / OPPORTUNITY RESEARCH</div>
          <h1>先看样本，再谈方向</h1>
          <p className="bt-sub">
            用 12 个核心资产的日线，统计当前状态在历史上出现后的 1/3/5/10 日表现，
            并把仍在触发的规律整理成观察清单。日线口径，不含 8H/4H、期权与 OI。
          </p>
          <div className="bt-tags">
            <span className="bt-tag">资产 {data.window?.assets}</span>
            <span className="bt-tag">{data.window?.from} ~ {data.window?.to}</span>
            <span className="bt-tag">前瞻 5 / 10 日</span>
            <span className="bt-tag warn">描述性统计</span>
          </div>
        </div>
        <aside className={`rs-regime rs-regime-${regime.key || 'neutral'}`}>
          <div className="bt-eyebrow">当前环境</div>
          <div className="rs-regime-label">{regime.label || '待确认'}</div>
          <ul>
            {(regime.reasons || []).map((r) => <li key={r}>{r}</li>)}
          </ul>
          <div className="rs-regime-corr">
            BTC–QQQ 30D 相关 <b>{rsFix(regime.btcQqqCorr30)}</b>
          </div>
        </aside>
      </section>

      <section className="rs-block">
        <div className="bt-sec-head">
          <h2>当前状态</h2>
          <span>由均线、区间位置、RSI 与波动分位组合判定</span>
        </div>
        <div className="as-table-wrap">
          <table className="coin-table as-table rs-table rs-assets">
            <thead>
              <tr>
                <th>资产</th>
                <th>状态</th>
                <th className="as-num">1D</th>
                <th className="as-num">5D</th>
                <th className="as-num">20D</th>
                <th>20 日位置</th>
                <th className="as-num">RSI</th>
                <th className="as-num">量比</th>
                <th className="as-num">ATR 分位</th>
                <th>触发规律</th>
              </tr>
            </thead>
            <tbody>
              {assets.map((a) => {
                const pos = a.rangePos20 == null ? null : Math.max(0, Math.min(100, a.rangePos20 * 100));
                return (
                  <tr key={a.symbol}>
                    <td className="as-asset">
                      <span className="as-sym">{a.symbol}</span>
                      <span className="as-name">{a.name}</span>
                    </td>
                    <td>
                      <span className={`rs-state ${RS_STATE_CLASS[a.state?.key] || ''}`}>{a.state?.label || '—'}</span>
                    </td>
                    <td className={`as-num ${a.ret1 > 0 ? 'up' : a.ret1 < 0 ? 'down' : ''}`}>{signedPct((a.ret1 ?? 0) * 100)}</td>
                    <td className={`as-num ${a.ret5 > 0 ? 'up' : a.ret5 < 0 ? 'down' : ''}`}>{signedPct((a.ret5 ?? 0) * 100)}</td>
                    <td className={`as-num as-dim ${a.ret20 > 0 ? 'up' : a.ret20 < 0 ? 'down' : ''}`}>{signedPct((a.ret20 ?? 0) * 100)}</td>
                    <td>
                      <div className="rs-pos" title={pos == null ? '—' : `区间位置 ${pos.toFixed(0)}%`}>
                        <i style={{ left: `${pos == null ? 50 : pos}%`, opacity: pos == null ? 0.2 : 1 }} />
                      </div>
                    </td>
                    <td className="as-num as-dim">{rsFix(a.rsi, 1)}</td>
                    <td className="as-num as-dim">{a.volRatio == null ? '—' : `${rsFix(a.volRatio)}x`}</td>
                    <td className="as-num as-dim">{rsWin(a.atrPctile)}</td>
                    <td>
                      <div className="rs-fired">
                        {(a.fired || []).slice(0, 2).map((k) => <span className="rs-fired-tag" key={k}>{patternLabel[k] || k}</span>)}
                        {(a.fired || []).length > 2 ? <span className="rs-fired-more">+{(a.fired || []).length - 2}</span> : null}
                        {!(a.fired || []).length ? <span className="rs-fired-none">—</span> : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rs-block">
        <div className="bt-sec-head">
          <h2>规律库</h2>
          <span>跨资产合并样本 · 计数按 10 日间隔去重 · 次日开盘入场</span>
        </div>
        <div className="as-table-wrap">
          <table className="coin-table as-table rs-table">
            <thead>
              <tr>
                <th>规律</th>
                <th className="as-num">样本</th>
                <th className="as-num">5 日胜率</th>
                <th className="as-num">5 日平均</th>
                <th className="as-num">10 日平均</th>
                <th className="as-num">MFE / MAE 5日</th>
                <th className="as-num">训练 / 验证</th>
                <th>当前触发</th>
              </tr>
            </thead>
            <tbody>
              {patterns.map((p) => (
                <tr key={p.key} className={p.currentAssets?.length ? 'rs-hit' : undefined}>
                  <td className="rs-pattern">{p.label}</td>
                  <td className="as-num">{p.samples}</td>
                  <td className="as-num">{rsWin(p.win5)}</td>
                  <td className={`as-num ${p.avg5 > 0 ? 'up' : p.avg5 < 0 ? 'down' : ''}`}>{rsAvg(p.avg5)}</td>
                  <td className={`as-num as-dim ${p.avg10 > 0 ? 'up' : p.avg10 < 0 ? 'down' : ''}`}>{rsAvg(p.avg10)}</td>
                  <td className="as-num as-dim">{rsAvg(p.mfe5)} / {rsAvg(p.mae5)}</td>
                  <td className="as-num as-dim">{rsWin(p.trainWin5)} / {rsWin(p.testWin5)}</td>
                  <td>
                    <div className="rs-fired">
                      {(p.currentAssets || []).map((s) => <span className="rs-fired-tag on" key={s}>{s}</span>)}
                      {!(p.currentAssets || []).length ? <span className="rs-fired-none">—</span> : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="bt-footnote">
          胜率是 5 日后收益为正的占比；MFE / MAE 为持仓期内最大有利 / 不利波动。
          “训练 / 验证”按时间 7:3 切分，用来看规律是否只在某一段有效。
        </p>
      </section>

      <section className="rs-block">
        <div className="bt-sec-head">
          <h2>历史相似状态</h2>
          <span>近 250 日 z-score 距离最近的 40 个交易日 · 与当前至少间隔 10 日</span>
        </div>
        <div className="rs-sim-grid">
          {similarity.map((s) => {
            const upPct = (Number(s.upFirst ?? 0) * 100).toFixed(1);
            const downPct = (Number(s.downFirst ?? 0) * 100).toFixed(1);
            const flatPct = (Number(s.flat ?? 0) * 100).toFixed(1);
            return (
              <div className="rs-sim" key={s.symbol}>
                <div className="rs-sim-top">
                  <b>{s.symbol}</b>
                  <span>{s.name}</span>
                  <i>{s.matches} 个样本</i>
                </div>
                <div className="rs-sim-stats">
                  <div>
                    <span>5 日胜率</span>
                    <b>{rsWin(s.win5)}</b>
                  </div>
                  <div>
                    <span>5 日平均</span>
                    <b className={s.avg5 > 0 ? 'up' : s.avg5 < 0 ? 'down' : ''}>{rsAvg(s.avg5)}</b>
                  </div>
                  <div>
                    <span>先涨 / 先跌 / 无方向</span>
                    <b>{upPct}% / {downPct}% / {flatPct}%</b>
                  </div>
                  <div>
                    <span>MFE / MAE</span>
                    <b>{rsAvg(s.mfe5)} / {rsAvg(s.mae5)}</b>
                  </div>
                </div>
                <div className="rs-sim-feats">
                  <span>1D {signedPct((s.features?.ret1 ?? 0) * 100)}</span>
                  <span>5D {signedPct((s.features?.ret5 ?? 0) * 100)}</span>
                  <span>位置 {rsWin(s.features?.rangePos20)}</span>
                  <span>RSI {rsFix(s.features?.rsi, 0)}</span>
                </div>
                <ul className="rs-sim-recent">
                  {s.recent.map((m) => (
                    <li key={m.date}>
                      <span>{m.date}</span>
                      <em className={m.fwd5 > 0 ? 'up' : 'down'}>{rsAvg(m.fwd5)}</em>
                      <i>d {rsFix(m.dist, 1)}</i>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
        <p className="bt-footnote">
          相似度只用信号日已知的收益、区间位置、量比、RSI 与 ATR；
          前视收益从下一交易日开盘算起。样本是历史类比，不是概率承诺。
        </p>
      </section>

      <div className="rs-two">
        <section className="rs-block">
          <div className="bt-sec-head">
            <h2>跨市场相关</h2>
            <span>30 日收益率相关 · US10Y 为收益率变化</span>
          </div>
          <div className="rs-matrix-wrap">
            <table className="rs-matrix">
              <thead>
                <tr>
                  <th />
                  {(corr.labels || []).map((l) => <th key={l}>{l}</th>)}
                </tr>
              </thead>
              <tbody>
                {(corr.labels || []).map((rowKey, ri) => (
                  <tr key={rowKey}>
                    <th>{rowKey}</th>
                    {(corr.m30?.[ri] || []).map((v, ci) => (
                      <td
                        key={corr.labels[ci]}
                        className={`rs-c ${rsCorrClass(v)}`}
                        title={`${rowKey} / ${corr.labels[ci]} · 30D ${rsFix(v)} · 90D ${rsFix(corr.m90?.[ri]?.[ci])}`}
                      >
                        {v == null ? '—' : rsFix(v)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="bt-footnote">
            BTC 与 QQQ 90 日相关 {rsFix(corr.btcQqq90)}；相关性会随行情阶段变化，不能当成固定常数。
          </p>
        </section>

        <section className="rs-block">
          <div className="bt-sec-head">
            <h2>机会清单</h2>
            <span>当前触发 × 历史优势 × 样本量 × 环境一致度</span>
          </div>
          {opps.length ? (
            <div className="as-table-wrap">
              <table className="coin-table as-table rs-table rs-opps">
                <thead>
                  <tr>
                    <th>资产</th>
                    <th>规律</th>
                    <th>方向</th>
                    <th className="as-num">样本</th>
                    <th className="as-num">5 日胜率</th>
                    <th className="as-num">5 日平均</th>
                    <th>环境</th>
                  </tr>
                </thead>
                <tbody>
                  {opps.map((o) => (
                    <tr key={`${o.symbol}-${o.patternKey}`}>
                      <td className="as-asset">
                        <span className="as-sym">{o.symbol}</span>
                        <span className="as-name">{o.name}</span>
                      </td>
                      <td className="rs-pattern">{o.patternLabel}</td>
                      <td><span className={`rs-dir ${o.direction}`}>{o.direction === 'long' ? '偏多' : '偏空'}</span></td>
                      <td className="as-num as-dim">{o.samples}{o.basis === 'pooled' ? '*' : ''}</td>
                      <td className="as-num">{rsWin(o.win5)}</td>
                      <td className={`as-num ${o.avg5 > 0 ? 'up' : o.avg5 < 0 ? 'down' : ''}`}>{rsAvg(o.avg5)}</td>
                      <td><span className={`rs-env ${o.env}`}>{rsEnvText(o.env)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty">
              <h2>当前没有达到门槛的机会</h2>
              <p>需要规律正在触发、单资产样本 ≥8、5 日平均幅度 ≥0.15%。</p>
            </div>
          )}
          <p className="bt-footnote">
            * 单资产样本不足 8 时退回跨资产合并统计。清单只按历史统计排序，
            不是交易信号；未计成本、滑点与容量。
          </p>
        </section>
      </div>

      <section className="as-notes">
        <div className="bt-eyebrow">口径与边界</div>
        <ul>
          {(data.notes || []).map((n) => <li key={n}>{n}</li>)}
          <li>历史数据来源：Nasdaq 日线、FRED 日度序列、Binance 现货日线；本模块不依赖实时轮询。</li>
          <li>规律库是描述性统计，存在多重检验与样本重叠风险；不要把它当成胜率保证。</li>
        </ul>
      </section>

      <div className="bt-footer">
        <span>源 Nasdaq / FRED / Binance · 日线 · 更新 {updated} UTC</span>
        <button type="button" className="as-refresh" onClick={onReload} disabled={busy}>
          {busy ? '刷新中…' : '刷新'}
        </button>
      </div>
    </div>
  );
}

const LB_REGIME_TEXT = {
  trend_up: '趋势上行',
  trend_down: '趋势下行',
  extreme: '极端',
  compression: '波动压缩',
  range: '震荡',
};
const LB_STATE_CLASS = {
  trend_up: 'up',
  trend_down: 'down',
  extreme: 'warn',
  compression: 'cool',
  range: '',
};
const LB_LEVEL_CLASS = { 优先: 'pri', 适合: 'sec', 条件: 'con', 期权: 'opt', 期货: 'fut' };

function lbR(v, digits = 2) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  const d = Math.abs(n) < 0.01 && n !== 0 ? 3 : digits;
  return `${n > 0 ? '+' : ''}${n.toFixed(d)}R`;
}

function lbNum(v, digits = 2) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  return Number(v).toFixed(digits);
}

function lbPct(v, digits = 1) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  return `${(Number(v) * 100).toFixed(digits)}%`;
}

function lbDirText(dir) {
  return dir === 'short' ? '做空' : dir === 'long' ? '做多' : '—';
}

function LibraryView({ data, err, loading, busy, onReload }) {
  const [selId, setSelId] = useState('s01');
  if (loading && !data) {
    return <div className="simple-main bt-page"><div className="bt-loading">加载策略库、回测与状态过滤…</div></div>;
  }
  if (err && !data) {
    return (
      <div className="simple-main bt-page">
        <div className="bt-error">
          <h2>策略库加载失败</h2>
          <p>{err}</p>
          <button type="button" className="as-refresh" onClick={onReload}>重试</button>
        </div>
      </div>
    );
  }
  if (!data) return null;
  if (!data.available) {
    return (
      <div className="simple-main bt-page">
        <div className="bt-error">
          <h2>历史行情不足</h2>
          <p>{data.error || '至少需要 3 个资产的日线历史。'}</p>
          <button type="button" className="as-refresh" onClick={onReload}>重试</button>
        </div>
      </div>
    );
  }

  const strategies = data.strategies || [];
  const selStrategy = strategies.find((s) => s.id === selId) || strategies[0];
  const opps = data.opportunities || [];
  const recent = data.recentSignals || [];
  const matrix = data.matrix || { columns: [], rows: [] };
  const summary = data.summary || {};
  const updated = data.updatedAt ? new Date(data.updatedAt).toISOString().replace('T', ' ').slice(0, 16) : '—';
  const weakToday = [];
  for (const s of strategies) {
    for (const c of s.current || []) {
      if (!(c.expR > 0 && c.trades >= 8)) {
        weakToday.push({ ...c, strategyId: s.id, strategyName: s.name });
      }
    }
  }
  const f = selStrategy && selStrategy.stats ? selStrategy.stats.filtered : null;
  const all = selStrategy && selStrategy.stats ? selStrategy.stats.all : null;
  const byAsset = selStrategy ? selStrategy.byAsset || [] : [];
  const current = selStrategy ? selStrategy.current || [] : [];
  const recentOwn = selStrategy ? selStrategy.recent || [] : [];
  const ev = selStrategy ? selStrategy.evidence : null;
  const evidenceRows = ev
    ? [
      ['OI 方向（延续 + 反转）', ev.quadrant],
      ['背离反转', ev.fade],
      ['全部判断', ev.allJudgment],
    ].filter(([, v]) => v)
    : [];

  return (
    <div className="simple-main bt-page lb-page">
      <section className="as-hero lb-hero">
        <div>
          <div className="bt-eyebrow">策略组 / GLOBAL STRATEGY LIBRARY</div>
          <h1>策略模板 × 资产 × 市场状态</h1>
          <p className="bt-sub">
            把策略做成模板，再按资产属性和市场状态筛选，而不是为每个资产写死一套规则。
            第一版覆盖 {data.universe?.length || 0} 个日线资产、10 个模板；同一资产同一策略不重叠，
            统计含 5bp/边成本与样本外切分。日线口径，8H/4H、期权与事件数据待接入。
          </p>
          <div className="bt-tags">
            <span className="bt-tag">{summary.templates ?? strategies.length} 模板</span>
            <span className="bt-tag">{data.universe?.length || 0} 资产日线</span>
            <span className="bt-tag">{data.window?.from} ~ {data.window?.to}</span>
            <span className="bt-tag">S01–S10</span>
            <span className="bt-tag warn">研究口径，非实时信号</span>
          </div>
        </div>
        <div className="lb-summary">
          <div className="lb-sum"><i>已回测模板</i><b>{summary.tested ?? '—'}</b></div>
          <div className="lb-sum"><i>历史正优势</i><b className="up">{summary.positive ?? '—'}</b></div>
          <div className="lb-sum"><i>今日候选</i><b className={summary.signals ? 'up' : ''}>{summary.signals ?? 0}</b></div>
          <div className="lb-sum"><i>外部证据</i><b className="as-dim">{summary.external ?? 0}</b></div>
        </div>
      </section>

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>当前市场状态</h2>
          <span>多状态可叠加；策略只在适配状态评估，标签按 极端 &gt; 趋势 &gt; 压缩 &gt; 震荡 取主状态</span>
        </div>
        <div className="lb-chips">
          {(data.regimes || []).map((r) => (
            <div className={`lb-chip ${LB_STATE_CLASS[r.label] || ''}`} key={r.symbol}>
              <span className="lb-chip-sym">{r.symbol}</span>
              <span className="lb-chip-state">{LB_REGIME_TEXT[r.label] || r.label}</span>
              <span className={`lb-chip-ret ${r.ret5 > 0 ? 'up' : r.ret5 < 0 ? 'down' : 'as-dim'}`}>
                {signedPct((r.ret5 ?? 0) * 100)}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="lb-main">
        <div className="bt-block lb-list">
          <div className="bt-sec-head">
            <h2>策略模板</h2>
            <span>点击查看规则、分资产表现与今日触发</span>
          </div>
          <div className="as-table-wrap">
            <table className="coin-table as-table lb-table">
              <thead>
                <tr>
                  <th>策略</th>
                  <th className="as-num">交易</th>
                  <th className="as-num">胜率</th>
                  <th className="as-num">期望</th>
                  <th className="as-num">PF</th>
                  <th className="as-num">验证</th>
                  <th className="as-num">近90D</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {strategies.map((s) => {
                  const st = s.stats ? s.stats.filtered : null;
                  const test = s.stats ? s.stats.test.testExpR : null;
                  const last90 = s.stats ? s.stats.recent90.expR : null;
                  return (
                    <tr
                      key={s.id}
                      className={s.id === (selStrategy && selStrategy.id) ? 'is-sel' : ''}
                      onClick={() => setSelId(s.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelId(s.id); }
                      }}
                      tabIndex={0}
                      aria-selected={s.id === (selStrategy && selStrategy.id)}
                    >
                      <td>
                        <div className="lb-st-name">
                          <span className="lb-st-id">{s.id.toUpperCase()}</span>
                          <span>{s.name}</span>
                        </div>
                        <span className="lb-st-cat">{s.category}</span>
                      </td>
                      <td className="as-num">{st ? st.trades : '—'}</td>
                      <td className="as-num">{lbPct(st && st.win)}</td>
                      <td className={`as-num ${st && st.expR > 0 ? 'up' : st && st.expR < 0 ? 'down' : ''}`}>{lbR(st && st.expR)}</td>
                      <td className="as-num as-dim">{lbNum(st && st.pf)}</td>
                      <td className={`as-num as-dim ${test > 0 ? 'up' : test < 0 ? 'down' : ''}`}>{lbR(test)}</td>
                      <td className={`as-num as-dim ${last90 > 0 ? 'up' : last90 < 0 ? 'down' : ''}`}>{lbR(last90)}</td>
                      <td><span className={`lb-status ${s.status.key}`}>{s.status.label}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bt-block lb-detail">
          {selStrategy ? (
            <>
              <div className="lb-detail-head">
                <div>
                  <span className="bt-eyebrow">{selStrategy.id.toUpperCase()} · {selStrategy.category}</span>
                  <h3>{selStrategy.name}</h3>
                </div>
                <span className={`lb-status ${selStrategy.status.key}`}>{selStrategy.status.label}</span>
              </div>
              <p className="lb-desc">{selStrategy.desc}</p>
              <div className="bt-tags">
                {(selStrategy.regimes || []).map((r) => <span className="bt-tag" key={r}>{LB_REGIME_TEXT[r] || r}</span>)}
                {!(selStrategy.regimes || []).length ? <span className="bt-tag">全状态</span> : null}
                <span className="bt-tag">{selStrategy.timeframes.join(' / ')}</span>
                <span className="bt-tag">{selStrategy.data}</span>
                <span className="bt-tag">{selStrategy.direction}</span>
              </div>

              {selStrategy.stats ? (
                <>
                  <div className="lb-kpis">
                    <div className="lb-kpi"><i>过滤后交易</i><b>{f.trades}</b></div>
                    <div className="lb-kpi"><i>胜率</i><b>{lbPct(f.win)}</b></div>
                    <div className="lb-kpi"><i>期望</i><b className={f.expR > 0 ? 'up' : f.expR < 0 ? 'down' : ''}>{lbR(f.expR)}</b></div>
                    <div className="lb-kpi"><i>PF</i><b>{lbNum(f.pf)}</b></div>
                    <div className="lb-kpi"><i>最大回撤</i><b className="down">{f.maxDDR != null ? lbR(f.maxDDR) : '—'}</b></div>
                    <div className="lb-kpi"><i>验证 / 近90D</i><b>{lbR(selStrategy.stats.test.testExpR)} / {lbR(selStrategy.stats.recent90.expR)}</b></div>
                  </div>
                  <p className="lb-kpi-note">
                    未过滤同策略共 {all.trades} 笔、期望 {lbR(all.expR)}、胜率 {lbPct(all.win)}；
                    状态过滤统计是同一非重叠交易序列的子集，约 {lbNum(f.tradesPerMonth, 1)} 笔/月。
                    验证集 {selStrategy.stats.test.testTrades} 笔，近 90 日 {selStrategy.stats.recent90.trades} 笔。
                  </p>
                </>
              ) : null}

              {evidenceRows.length ? (
                <div className="lb-evidence">
                  <div className="bt-eyebrow">既有证据 · 5m 事件级回测</div>
                  <div className="lb-ev-rows">
                    {evidenceRows.map(([label, v]) => (
                      <div className="lb-ev-row" key={label}>
                        <span className="lb-ev-label">{label}</span>
                        <b>{v.trades} 笔</b>
                        <b>{lbPct(v.winRate)}</b>
                        <b className={v.avgR > 0 ? 'up' : 'down'}>{lbR(v.avgR)}</b>
                        <b>PF {lbNum(v.pf)}</b>
                        <b className="as-dim">DD {lbR(v.maxDdR)}</b>
                      </div>
                    ))}
                  </div>
                  <p className="lb-muted">来源 backtest-results/judgment/judgment-strategy.json；5m 入场、不是本页日线重算。</p>
                </div>
              ) : null}

              <div className="lb-rules">
                <div>
                  <h4>入场</h4>
                  <ul>{(selStrategy.entry || []).map((x) => <li key={x}>{x}</li>)}</ul>
                </div>
                <div>
                  <h4>退出</h4>
                  <ul>{(selStrategy.exit || []).map((x) => <li key={x}>{x}</li>)}</ul>
                  <h4>失效</h4>
                  <ul>{(selStrategy.invalidation || []).map((x) => <li key={x}>{x}</li>)}</ul>
                </div>
              </div>

              {selStrategy.params.note ? (
                <div className="lb-params"><span>{selStrategy.params.note}</span></div>
              ) : (
                <div className="lb-params">
                  <span>止损 {selStrategy.params.stopATR} ATR</span>
                  <span>目标 {selStrategy.params.targetR}R</span>
                  <span>最长 {selStrategy.params.maxBars} 根</span>
                  <span>成本 {selStrategy.params.costPerSideBp}bp / 边</span>
                  {selStrategy.params.gapATR ? <span>跳空阈值 {selStrategy.params.gapATR} ATR</span> : null}
                  {selStrategy.params.regimeLag ? <span>状态滞后 {selStrategy.params.regimeLag} 根</span> : null}
                </div>
              )}

              {byAsset.length ? (
                <div className="lb-sub">
                  <h4>分资产表现</h4>
                  <div className="as-table-wrap">
                    <table className="coin-table as-table lb-asset-table">
                      <thead>
                        <tr>
                          <th>资产</th>
                          <th className="as-num">交易</th>
                          <th className="as-num">胜率</th>
                          <th className="as-num">期望</th>
                          <th className="as-num">PF</th>
                          <th className="as-num">最大回撤</th>
                          <th className="as-num">验证</th>
                          <th className="as-num">近90D</th>
                        </tr>
                      </thead>
                      <tbody>
                        {byAsset.map((a) => (
                          <tr key={a.symbol}>
                            <td className="as-asset"><span className="as-sym">{a.symbol}</span><span className="as-name">{a.name}</span></td>
                            <td className="as-num">{a.trades}</td>
                            <td className="as-num">{lbPct(a.win)}</td>
                            <td className={`as-num ${a.expR > 0 ? 'up' : a.expR < 0 ? 'down' : ''}`}>{lbR(a.expR)}</td>
                            <td className="as-num as-dim">{lbNum(a.pf)}</td>
                            <td className="as-num as-dim">{a.maxDDR != null ? lbR(a.maxDDR) : '—'}</td>
                            <td className={`as-num as-dim ${a.testExpR > 0 ? 'up' : a.testExpR < 0 ? 'down' : ''}`}>{lbR(a.testExpR)}</td>
                            <td className={`as-num as-dim ${a.recent90ExpR > 0 ? 'up' : a.recent90ExpR < 0 ? 'down' : ''}`}>{lbR(a.recent90ExpR)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}

              <div className="lb-sub">
                <h4>今日触发</h4>
                {current.length ? (
                  <div className="lb-now-grid">
                    {current.map((c) => (
                      <div className={`lb-now ${c.direction}`} key={c.symbol}>
                        <div className="lb-now-top">
                          <b>{c.symbol}</b>
                          <span>{c.name}</span>
                          <span className={`rs-dir ${c.direction}`}>{lbDirText(c.direction)}</span>
                        </div>
                        <div className="lb-now-meta">
                          参考 {lbNum(c.close)} · 止损 {lbNum(c.stop)} · 目标 {lbNum(c.target)}
                        </div>
                        <div className="lb-now-meta">
                          历史 {c.trades} 笔 · 期望 <span className={c.expR > 0 ? 'up' : 'down'}>{lbR(c.expR)}</span>
                          {' '}· 环境 {LB_REGIME_TEXT[c.regime] || c.regime || '—'}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="lb-muted">该模板今日没有触发。</p>
                )}
              </div>

              {recentOwn.length ? (
                <div className="lb-sub">
                  <h4>近期触发记录（20 根内）</h4>
                  <div className="lb-recent">
                    {recentOwn.map((r) => (
                      <span className="lb-recent-item" key={r.symbol}>
                        <b>{r.symbol}</b> {lbDirText(r.direction)} · {r.date} · {r.daysAgo === 0 ? '今日' : `${r.daysAgo} 日前`} · 样本 {r.trades || '—'}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </section>

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>策略 × 资产适配矩阵</h2>
          <span>研究优先级，不是已验证的收益排名；条件/期权/期货表示需要额外数据或市场环境</span>
        </div>
        <div className="as-table-wrap">
          <table className="coin-table lb-matrix">
            <thead>
              <tr>
                <th>策略类别</th>
                {matrix.columns.map((c) => <th key={c}>{c}</th>)}
              </tr>
            </thead>
            <tbody>
              {matrix.rows.map((row) => (
                <tr key={row.category}>
                  <td className="lb-mx-cat">{row.category}</td>
                  {row.levels.map((lv, i) => (
                    <td key={`${row.category}-${matrix.columns[i] || i}`}>
                      <span className={`lb-lv ${LB_LEVEL_CLASS[lv] || ''}`}>{lv}</span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>今日候选</h2>
          <span>当日触发 + 单资产样本 ≥8 + 历史期望为正，才进入候选</span>
        </div>
        {opps.length ? (
          <div className="as-table-wrap">
            <table className="coin-table as-table lb-opps">
              <thead>
                <tr>
                  <th>策略</th>
                  <th>资产</th>
                  <th>方向</th>
                  <th className="as-num">参考价</th>
                  <th className="as-num">止损</th>
                  <th className="as-num">目标</th>
                  <th className="as-num">样本</th>
                  <th className="as-num">期望</th>
                  <th>环境</th>
                </tr>
              </thead>
              <tbody>
                {opps.map((o) => (
                  <tr key={`${o.strategyId}-${o.symbol}`}>
                    <td className="lb-st-cat">{o.strategyId.toUpperCase()} · {o.strategyName}</td>
                    <td className="as-asset"><span className="as-sym">{o.symbol}</span><span className="as-name">{o.name}</span></td>
                    <td><span className={`rs-dir ${o.direction}`}>{lbDirText(o.direction)}</span></td>
                    <td className="as-num">{lbNum(o.close)}</td>
                    <td className="as-num as-dim">{lbNum(o.stop)}</td>
                    <td className="as-num as-dim">{lbNum(o.target)}</td>
                    <td className="as-num as-dim">{o.trades}</td>
                    <td className={`as-num ${o.expR > 0 ? 'up' : 'down'}`}>{lbR(o.expR)}</td>
                    <td><span className="lb-regime-tag">{LB_REGIME_TEXT[o.regime] || o.regime || '—'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            <h2>今日没有满足门槛的候选</h2>
            <p>只把当前触发且该资产历史期望为正的模板列入候选，避免用弱优势信号充数。</p>
            {weakToday.length ? (
              <div className="lb-weak">
                {weakToday.map((w) => (
                  <span key={`${w.strategyId}-${w.symbol}`}>
                    {w.strategyId.toUpperCase()} {w.symbol} {lbDirText(w.direction)} · 历史期望 {lbR(w.expR)}（{w.trades || 0} 笔）
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        )}
      </section>

      {recent.length ? (
        <section className="bt-block">
          <div className="bt-sec-head">
            <h2>近 10 日触发</h2>
            <span>历史记录；触发时点已过，不是可执行信号</span>
          </div>
          <div className="as-table-wrap">
            <table className="coin-table as-table lb-recent-table">
              <thead>
                <tr>
                  <th>策略</th>
                  <th>资产</th>
                  <th>方向</th>
                  <th>日期</th>
                  <th className="as-num">距今</th>
                  <th className="as-num">样本</th>
                  <th className="as-num">期望</th>
                  <th>环境</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((r) => (
                  <tr key={`${r.strategyId}-${r.symbol}-${r.date}`}>
                    <td className="lb-st-cat">{r.strategyId.toUpperCase()} · {r.strategyName}</td>
                    <td className="as-asset"><span className="as-sym">{r.symbol}</span><span className="as-name">{r.name}</span></td>
                    <td><span className={`rs-dir ${r.direction}`}>{lbDirText(r.direction)}</span></td>
                    <td className="as-dim">{r.date}</td>
                    <td className="as-num as-dim">{r.daysAgo === 0 ? '今日' : `${r.daysAgo} 日`}</td>
                    <td className="as-num as-dim">{r.trades || '—'}</td>
                    <td className={`as-num ${r.expR > 0 ? 'up' : r.expR < 0 ? 'down' : ''}`}>{lbR(r.expR)}</td>
                    <td><span className={`rs-state ${LB_STATE_CLASS[r.regime] || ''}`}>{LB_REGIME_TEXT[r.regime] || r.regime || '—'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="as-notes">
        <div className="bt-eyebrow">口径与边界</div>
        <ul>
          {(data.notes || []).map((n) => <li key={n}>{n}</li>)}
          <li>历史数据来源：Nasdaq 日线、Binance 现货日线，复用「研究」模块的 12h 历史缓存。</li>
          <li>适配矩阵来自策略设计，不是回测结论；任何资产上的实际优势以分资产统计为准。</li>
        </ul>
      </section>

      <div className="bt-footer">
        <span>源 Nasdaq / Binance · 日线 · 更新 {updated} UTC</span>
        <button type="button" className="as-refresh" onClick={onReload} disabled={busy}>
          {busy ? '刷新中…' : '刷新'}
        </button>
      </div>
    </div>
  );
}

const DC_OUTCOME_TEXT = {
  pending: '待次日开盘',
  holding: '持有中',
  target: '已达目标',
  stopped: '已止损',
};

function dcHit(v) {
  return v == null ? '—' : `${(v * 100).toFixed(1)}%`;
}

function verdictLabel(v) {
  if (v === 'engage') return '可关注执行';
  if (v === 'skip') return '跳过';
  return '观察';
}

function tfBiasClass(bias) {
  if (bias === 'bullish') return 'up';
  if (bias === 'bearish') return 'down';
  return '';
}

function obFmtPct(v, digits = 0) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  return `${(Number(v) * 100).toFixed(digits)}%`;
}

function obFmtR(v) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  return `${n > 0 ? '+' : ''}${n.toFixed(2)}R`;
}

function ObAgentCell({ agent }) {
  if (!agent?.headline) return <td className="ob-agent">—</td>;
  return (
    <td className="ob-agent" title={agent.detail || undefined}>
      <span className={`ob-agent-h ${agent.stance === 'reversal_risk' || agent.stance === 'divergence' ? 'down' : ''} ${agent.stance === 'continuation' ? 'up' : ''}`}>
        {agent.headline}
      </span>
    </td>
  );
}

function ObBacktestCell({ backtest }) {
  if (!backtest?.available) {
    return <td className="ob-bt muted" title={backtest?.note}>—</td>;
  }
  const title = [backtest.label, backtest.period, backtest.caveat].filter(Boolean).join('\n');
  return (
    <td className="ob-bt" title={title}>
      <b>{obFmtPct(backtest.winRate, 0)}</b>
      <i>{obFmtR(backtest.avgR)} · n{backtest.trades}</i>
    </td>
  );
}

function ObTfCell({ cell }) {
  if (!cell) return <td className="ob-tf as-num">—</td>;
  if (cell.error) return <td className="ob-tf as-num warn" title={cell.error}>缺</td>;
  const title = [cell.morphology, cell.volume, cell.judgment].filter(Boolean).join(' · ');
  return (
    <td className={`ob-tf as-num ${tfBiasClass(cell.bias)}`} title={title}>
      <b>{cell.label}</b>
      <i className="ob-morph">{cell.morphology}</i>
    </td>
  );
}

function OpportunityBoardColumn({ col }) {
  const tfs = col.tfs || [];
  return (
    <section className="as-block as-col ob-col">
      <div className="bt-sec-head as-col-head">
        <h2>{col.label}</h2>
        <span className="as-col-note">{col.note} · 锚定 {col.anchorTf}</span>
      </div>
      <div className="as-table-wrap as-table-scroll">
        <table className="coin-table as-table ob-table">
          <thead>
            <tr>
              <th>标的</th>
              {tfs.map((t) => <th key={t} className="as-num">{t}</th>)}
              <th>标记</th>
              <th>Agent</th>
              <th>回测</th>
            </tr>
          </thead>
          <tbody>
            {(col.rows || []).map((r) => (
              <tr key={r.symbol} title={r.name}>
                <td className="as-asset">
                  <TickerLink symbol={r.symbol} className="as-sym" />
                  <span className="as-name">{r.name}</span>
                </td>
                {tfs.map((t) => <ObTfCell key={t} cell={r.cells?.[t]} />)}
                <td className="ob-mark">
                  {(r.markers || []).length
                    ? r.markers.map((m) => <span key={m.label} className="bt-tag warn" title={m.detail}>{m.label}</span>)
                    : <span className="muted">—</span>}
                </td>
                <ObAgentCell agent={r.agent} />
                <ObBacktestCell backtest={r.backtest} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function OpportunityBoardView({
  data,
  err,
  loading,
  busy,
  interval,
  setIntervalMode,
  onReload,
}) {
  if (loading && !data) {
    return (
      <div className="simple-main bt-page">
        <div className="bt-loading">扫描全表多周期形态与量能… 首次可能需 30–90 秒</div>
      </div>
    );
  }
  if (err && !data) {
    return (
      <div className="simple-main bt-page">
        <div className="bt-error">
          <h2>实时机会看板加载失败</h2>
          <p>{err}</p>
          <button type="button" className="as-refresh" onClick={onReload}>重试</button>
        </div>
      </div>
    );
  }
  if (!data) return null;
  const updated = data.generatedAt ? clock(data.generatedAt) : '—';
  return (
    <div className="simple-main bt-page as-page ob-page">
      <section className="as-hero">
        <div>
          <div className="bt-eyebrow">实时机会 · MULTI-ASSET BOARD</div>
          <h1>三列同时看：币圈 · 美股 · 宏观/全球</h1>
          <p className="bt-sub">
            无需点击：每格为各周期<strong>偏多/偏空 + 形态/量能</strong>（非涨跌幅），便于横扫找机会。
            <strong>Agent</strong> 列为规则合成（延续/反转/背离）；<strong>回测</strong> 列在有 OI 判定时挂 judgment 事件池统计（跨币口径）。
          </p>
          <div className="bt-tags">
            <span className="bt-tag">更新 {updated}</span>
            {data.cached ? <span className="bt-tag">缓存</span> : <span className="bt-tag">刚计算</span>}
            <span className="bt-tag warn">研究口径</span>
          </div>
        </div>
        <div className="ob-toolbar">
          <div className="seg" role="group" aria-label="刷新节奏">
            <button type="button" className={interval === '15m' ? 'active' : ''} onClick={() => setIntervalMode('15m')}>15 分钟</button>
            <button type="button" className={interval === '1h' ? 'active' : ''} onClick={() => setIntervalMode('1h')}>1 小时</button>
          </div>
          <button type="button" className="as-refresh" disabled={busy} onClick={onReload}>{busy ? '刷新中…' : '立即刷新'}</button>
        </div>
      </section>
      {err ? <div className="err">{err}</div> : null}
      {loading && data ? <div className="ob-busy muted">后台刷新中…</div> : null}
      <div className="as-columns ob-columns">
        {(data.columns || []).map((c) => <OpportunityBoardColumn key={c.key} col={c} />)}
      </div>
      <p className="wd-note" style={{ marginTop: 12 }}>{data.riskNote}</p>
    </div>
  );
}

function DecisionCasesView({ data, err, loading, busy, onReload, onFeedback }) {
  const [fbNote, setFbNote] = useState('');
  const [fbBusy, setFbBusy] = useState('');
  if (loading && !data) {
    return <div className="simple-main bt-page"><div className="bt-loading">聚合 OI 异动与观察池…</div></div>;
  }
  if (err && !data) {
    return (
      <div className="simple-main bt-page">
        <div className="bt-error">
          <h2>综合案例加载失败</h2>
          <p>{err}</p>
          <button type="button" className="as-refresh" onClick={onReload}>重试</button>
        </div>
      </div>
    );
  }
  if (!data) return null;
  const cases = data.cases || [];
  const defaults = data.hubDefaults || {};
  const submitFb = async (caseId, action) => {
    setFbBusy(`${caseId}:${action}`);
    try { await onFeedback(caseId, action, fbNote); } finally { setFbBusy(''); }
  };
  return (
    <div className="simple-main bt-page">
      <section className="as-hero">
        <div>
          <div className="bt-eyebrow">DECISION CASE</div>
          <h1>OI 异动 · 观察池 · 策略路由</h1>
          <p className="bt-sub">
            默认配置：{defaults.philosophy || 'parallel'} / 判定 {defaults.judgmentMode || 'dual'} / Agent {defaults.agentMode || 'deterministic'}
          </p>
          <div className="bt-tags">
            <span className="bt-tag">展示 {cases.length} / 共 {data.total ?? cases.length}</span>
            <span className="bt-tag warn">{data.riskNote || '研究口径，非投资建议'}</span>
          </div>
        </div>
        <button type="button" className="as-refresh" disabled={busy} onClick={onReload}>{busy ? '刷新中…' : '刷新'}</button>
      </section>
      <div className="bt-block">
        <input className="wl-q" placeholder="反馈备注（可选）" value={fbNote} onChange={(e) => setFbNote(e.target.value)} />
      </div>
      {cases.length === 0 ? <div className="empty"><p>当前无活跃 OI 异动或观察池条目</p></div> : null}
      <div className="wl-list">
        {cases.map((c) => (
          <article key={c.id} className="wl-card">
            <header className="wl-card-head">
              <Link href={`/coin/${c.symbol}`}><b>{c.symbol}</b></Link>
              <span>{c.liquidity?.tier}</span>
              <span>{verdictLabel(c.composite?.verdict)} · {c.composite?.confidence}%</span>
            </header>
            <p className="wl-card-sub">{c.composite?.headline}</p>
            <ul className="wl-reasons">{(c.composite?.checklist || []).map((x) => <li key={x}>{x}</li>)}</ul>
            <ul className="wl-warnings">{(c.composite?.risks || []).map((x) => <li key={x}>{x}</li>)}</ul>
            <div className="bt-tags">{(c.strategyRoutes || []).map((r) => <span key={`${r.id}-${r.fit}`} className="bt-tag">{r.label} · {r.fit}</span>)}</div>
            {c.judgment?.backtestNote ? <p className="wl-card-sub">{c.judgment.backtestNote}</p> : null}
            <div className="wl-fb">
              <button type="button" disabled={!!fbBusy} onClick={() => submitFb(c.id, 'agree')}>同意</button>
              <button type="button" disabled={!!fbBusy} onClick={() => submitFb(c.id, 'watch')}>观望</button>
              <button type="button" disabled={!!fbBusy} onClick={() => submitFb(c.id, 'skip')}>跳过</button>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

function DecisionView({ data, err, loading, busy, onReload }) {
  if (loading && !data) {
    return <div className="simple-main bt-page"><div className="bt-loading">计算市场环境、资产偏置与机会状态…</div></div>;
  }
  if (err && !data) {
    return (
      <div className="simple-main bt-page">
        <div className="bt-error">
          <h2>决策看板加载失败</h2>
          <p>{err}</p>
          <button type="button" className="as-refresh" onClick={onReload}>重试</button>
        </div>
      </div>
    );
  }
  if (!data) return null;
  if (!data.available) {
    return (
      <div className="simple-main bt-page">
        <div className="bt-error">
          <h2>决策数据不可用</h2>
          <p>{data.error || '日线历史或策略库不足。'}</p>
          <button type="button" className="as-refresh" onClick={onReload}>重试</button>
        </div>
      </div>
    );
  }

  const regime = data.regime;
  const biases = data.biases || [];
  const opps = data.opportunities || [];
  const recent = data.recent || [];
  const ledger = data.ledger || {};
  const blocked = data.blocked || [];
  const counts = data.counts || {};
  const updated = data.updatedAt ? new Date(data.updatedAt).toISOString().replace('T', ' ').slice(0, 16) : '—';

  return (
    <div className="simple-main bt-page dc-page">
      <section className="as-hero dc-hero">
        <div>
          <div className="bt-eyebrow">决策层 / GLOBAL MARKET DECISION</div>
          <h1>市场环境 → 资产偏置 → 机会雷达</h1>
          <p className="bt-sub">
            先判断全球风险环境，再给主要资产多空偏置，最后用策略库筛选可关注的机会。
            方向、机会、入场三个判断分开展示；当前只有日线，触发为收盘确认、次日开盘，4H/1H 与盘中触发未接入。
          </p>
          <div className="bt-tags">
            <span className="bt-tag">{data.window?.from} ~ {data.window?.to}</span>
            <span className="bt-tag">{biases.length} 个日线资产</span>
            <span className="bt-tag">1D / 4H 未接入 / 1H 未接入</span>
            <span className="bt-tag lead">判断台账 {ledger.recorded ?? 0} 条</span>
            <span className="bt-tag warn">研究口径，非投资建议</span>
          </div>
        </div>
        <div className="lb-summary dc-summary">
          <div className="lb-sum"><i>风险环境</i><b className={`dc-tone-${regime.tone}`}>{regime.label}</b></div>
          <div className="lb-sum"><i>触发机会</i><b className={counts.triggered ? 'up' : ''}>{counts.triggered ?? 0}</b></div>
          <div className="lb-sum"><i>等待确认</i><b className={counts.waiting ? 'dc-tone-warn' : ''}>{counts.waiting ?? 0}</b></div>
          <div className="lb-sum"><i>台账方向命中</i><b>{dcHit(ledger.hitRate)}</b></div>
        </div>
      </section>

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>一、市场环境</h2>
          <span>规则化打分；必须同时看支持证据、反向证据与失效条件，环境不等于单资产方向</span>
        </div>
        <div className={`dc-regime dc-tone-${regime.tone}`}>
          <div className="dc-regime-main">
            <span className="bt-eyebrow">GLOBAL MARKET REGIME</span>
            <b>{regime.label}</b>
            <span className="dc-regime-score">风险评分 {regime.score > 0 ? `+${regime.score}` : regime.score}</span>
            <span className="dc-regime-cor">
              BTC/QQQ 30 日相关性 {regime.inputs?.btcQqqCorr30 ?? '—'}
            </span>
          </div>
          <div className="dc-regime-side">
            <div>
              <h5>支持证据</h5>
              <ul>{(regime.evidence || []).map((x) => <li key={x}>{x}</li>)}</ul>
            </div>
            <div>
              <h5>反向证据</h5>
              <ul className="dc-counter">{(regime.counter || []).map((x) => <li key={x}>{x}</li>)}</ul>
            </div>
          </div>
        </div>
        <div className="dc-dims">
          {(regime.dimensions || []).map((d) => (
            <div className={`dc-dim dc-tone-${d.tone}`} key={d.key}>
              <div className="dc-dim-head">
                <span>{d.label}</span>
                <b>{d.verdict}</b>
              </div>
              <ul>{d.evidence.map((x) => <li key={x}>{x}</li>)}</ul>
            </div>
          ))}
        </div>
        <div className="dc-invalid">
          <span className="bt-eyebrow">判断失效条件</span>
          <div className="bt-tags">
            {(regime.invalidations || []).map((x) => <span className="bt-tag warn" key={x}>{x}</span>)}
          </div>
        </div>
      </section>

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>二、主要资产偏置</h2>
          <span>1D 规则评分；4H/1H 无数据，不允许用日线冒充多周期共振。历史命中率为同规则样本内回测</span>
        </div>
        <div className="dc-bias-grid">
          {biases.map((b) => {
            const w = Math.min(50, Math.abs(b.score) / 6 * 50);
            const barStyle = b.score >= 0
              ? { left: '50%', width: `${w}%` }
              : { right: '50%', width: `${w}%` };
            return (
              <article className={`dc-bias dc-tone-${b.bias.tone}`} key={b.symbol}>
                <header>
                  <b>{b.symbol}</b>
                  <span className="dc-bias-name">{b.name}</span>
                  <span className={`dc-badge dc-tone-${b.bias.tone}`}>{b.bias.label}</span>
                </header>
                <div className="dc-bias-sub">
                  {b.cls} · {b.date} · 状态 {b.state ? b.state.label : '—'}
                </div>
                <div className="dc-scoreline">
                  <span className="dc-score">{b.score > 0 ? `+${b.score}` : b.score}</span>
                  <div className="dc-bar"><i style={barStyle} /></div>
                  <span className="dc-tf">
                    {(b.timeframes || []).map((t) => (
                      <em key={t.id} className={t.status === 'ok' ? 'ok' : 'miss'}>{t.id}</em>
                    ))}
                  </span>
                </div>
                <ul className="dc-ev">{(b.evidence || []).slice(0, 3).map((x) => <li key={x}>{x}</li>)}</ul>
                {(b.counter || []).length ? (
                  <ul className="dc-counter">
                    {b.counter.slice(0, 2).map((x) => <li key={x}>{x}</li>)}
                  </ul>
                ) : null}
                <div className="dc-levels">
                  <span>EMA20 {lbNum(b.levels.ema20)}</span>
                  <span>20日高 {lbNum(b.levels.high20)}</span>
                  <span>20日低 {lbNum(b.levels.low20)}</span>
                  <span>ATR {lbNum(b.levels.atr)}</span>
                </div>
                <div className="dc-bias-invalid">{b.invalidation}</div>
                <div className="dc-conf">
                  同规则 5 日方向命中 {dcHit(b.confidence?.hitRate)}（{b.confidence?.samples ?? 0} 次 · 多 {dcHit(b.confidence?.longHitRate)} / 空 {dcHit(b.confidence?.shortHitRate)}）
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>三、机会雷达</h2>
          <span>发现 → 等待确认 → 触发入场 → 失效 / 完成；机会必须关联策略库模板</span>
        </div>
        <div className="dc-lifecycle">
          <span>触发 = 当日日线策略信号，次日开盘执行</span>
          <span>等待 = 方向偏置已形成，但策略入场条件未满足</span>
          <span>冲突 = 策略方向与资产偏置相反，仅记录不推荐</span>
        </div>
        {opps.length ? (
          <div className="dc-opps">
            {opps.map((o, idx) => (
              <article className={`dc-opp dc-state-${o.state}`} key={o.id}>
                <div className="dc-opp-rank">{String(idx + 1).padStart(2, '0')}</div>
                <div className="dc-opp-main">
                  <header>
                    <b>{o.symbol}</b>
                    <span className="dc-bias-name">{o.name}</span>
                    <span className={`dc-state ${o.state}`}>{o.stateLabel}</span>
                    <span className={`rs-dir ${o.direction}`}>{lbDirText(o.direction)}</span>
                    <span className="dc-link">{o.strategyId.toUpperCase()} · {o.strategyName}</span>
                    {o.status ? <span className={`lb-status ${o.status.key}`}>{o.status.label}</span> : null}
                    {o.weak ? <span className="dc-outcome pending">资产样本弱</span> : null}
                  </header>
                  <div className="dc-opp-cols">
                    <div>
                      <h5>发现原因</h5>
                      <ul>{(o.reasons || []).map((x) => <li key={x}>{x}</li>)}</ul>
                    </div>
                    <div>
                      <h5>{o.state === 'triggered' ? '入场与风控' : '等待条件'}</h5>
                      <ul>{(o.waiting || []).map((x) => <li key={x}>{x}</li>)}</ul>
                    </div>
                    <div>
                      <h5>失效条件</h5>
                      <ul className="dc-counter">{(o.invalidation || []).map((x) => <li key={x}>{x}</li>)}</ul>
                    </div>
                  </div>
                  <div className="dc-opp-foot">
                    <span>方向判断：{o.bias ? o.bias.label : '—'}</span>
                    <span>机会判断：{o.strategyName}（{o.category}）</span>
                    <span>入场判断：{o.stateLabel}</span>
                    {o.stats ? (
                      <span>
                        历史 {o.stats.trades} 笔 · 胜率 {lbPct(o.stats.win)} ·
                        期望 <em className={o.stats.expR > 0 ? 'up' : o.stats.expR < 0 ? 'down' : ''}>{lbR(o.stats.expR)}</em>
                      </span>
                    ) : <span className="as-dim">该策略在此资产历史样本不足</span>}
                    {o.levels ? (
                      <span>参考 {lbNum(o.levels.close)} · 止损 {lbNum(o.levels.stop)} · 目标 {lbNum(o.levels.target)}</span>
                    ) : null}
                  </div>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty">
            <h2>当前没有触发或等待中的机会</h2>
            <p>偏置未达到方向门槛，或策略适配状态不匹配。系统不会用弱信号填充列表。</p>
          </div>
        )}
        {blocked.length ? (
          <div className="dc-blocked">
            {blocked.map((b) => (
              <div key={b.id}>
                <span className="bt-eyebrow">数据缺口</span>
                <b>{b.id.toUpperCase()} · {b.name}</b>
                <span>{b.note}</span>
                {b.evidence?.allJudgment ? (
                  <span className="as-dim">
                    既有 5m 证据：{b.evidence.allJudgment.trades} 笔 · 胜率 {lbPct(b.evidence.allJudgment.winRate)} · 平均 {lbR(b.evidence.allJudgment.avgR)}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </section>

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>四、近期触发与结果复盘</h2>
          <span>按策略 1.5 ATR 止损 / 2R 目标 / 10 根日线，先止损后目标；只复盘价格结果</span>
        </div>
        {recent.length ? (
          <div className="as-table-wrap">
            <table className="coin-table as-table dc-recent">
              <thead>
                <tr>
                  <th>策略</th>
                  <th>资产</th>
                  <th>方向</th>
                  <th>触发日</th>
                  <th className="as-num">距今</th>
                  <th>结果</th>
                  <th className="as-num">当前 R</th>
                  <th className="as-num">历史期望</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((r) => (
                  <tr key={`${r.strategyId}-${r.symbol}-${r.date}`}>
                    <td className="lb-st-cat">{r.strategyId.toUpperCase()} · {r.strategyName}</td>
                    <td className="as-asset"><span className="as-sym">{r.symbol}</span><span className="as-name">{r.name}</span></td>
                    <td><span className={`rs-dir ${r.direction}`}>{lbDirText(r.direction)}</span></td>
                    <td className="as-dim">{r.date}</td>
                    <td className="as-num as-dim">{r.daysAgo === 0 ? '今日' : `${r.daysAgo} 日`}</td>
                    <td><span className={`dc-outcome ${r.outcome}`}>{DC_OUTCOME_TEXT[r.outcome] || r.outcome}</span></td>
                    <td className={`as-num ${r.rNow > 0 ? 'up' : r.rNow < 0 ? 'down' : ''}`}>{r.rNow != null ? lbR(r.rNow) : '—'}</td>
                    <td className={`as-num ${r.stats?.expR > 0 ? 'up' : r.stats?.expR < 0 ? 'down' : ''}`}>{lbR(r.stats?.expR)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty"><p>近 10 日没有策略触发记录。</p></div>
        )}
      </section>

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>五、判断台账</h2>
          <span>每次构建保存当日偏置快照；5 根日线后自动评估方向命中，避免事后复盘偏差</span>
        </div>
        <div className="dc-ledger">
          <div className="lb-kpis dc-ledger-kpis">
            <div className="lb-kpi"><i>已记录快照</i><b>{ledger.recorded ?? 0}</b></div>
            <div className="lb-kpi"><i>已评估</i><b>{ledger.directional ?? 0}</b></div>
            <div className="lb-kpi"><i>方向命中率</i><b>{dcHit(ledger.hitRate)}</b></div>
          </div>
          {ledger.byBias?.length ? (
            <div className="dc-ledger-rows">
              {ledger.byBias.map((g) => (
                <span key={g.key} className="dc-ledger-row">
                  <b>{g.label}</b>
                  <span>{g.samples} 次</span>
                  <span className={g.hitRate >= 0.5 ? 'up' : 'down'}>{dcHit(g.hitRate)}</span>
                </span>
              ))}
            </div>
          ) : <p className="lb-muted">还没有满 5 根日线的历史快照，命中率会在后续自动累计。</p>}
          <p className="lb-muted">{ledger.note}</p>
        </div>
      </section>

      <section className="as-notes">
        <div className="bt-eyebrow">口径与边界</div>
        <ul>{(data.notes || []).map((n) => <li key={n}>{n}</li>)}</ul>
      </section>

      <div className="bt-footer">
        <span>源 Nasdaq / Binance / FRED · 日线 · 更新 {updated} UTC</span>
        <button type="button" className="as-refresh" onClick={onReload} disabled={busy}>
          {busy ? '刷新中…' : '刷新'}
        </button>
      </div>
    </div>
  );
}

const AG_OUTCOME = {
  pending: '待次日开盘',
  open: '持有中',
  done: '已结束',
  target: '达成目标',
  stopped: '止损',
  expired: '到期平仓',
};

function agTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.valueOf())) return '—';
  return d.toISOString().replace('T', ' ').slice(0, 16);
}

function agAge(h) {
  if (h == null) return '时间未知';
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} 分钟前`;
  if (h < 48) return `${Math.round(h)} 小时前`;
  return `${Math.round(h / 24)} 天前`;
}

const AG_AI_DIR = {
  long: '做多', short: '做空', neutral: '中性', bullish: '看多', bearish: '看空',
  mixed: '分化', unavailable: '未接入', unknown: '未知',
};
const AG_AI_TASK = {
  queued: '排队中', running: '运行中', completed: '已完成', failed: '失败',
};
const AG_AI_STATUS = {
  confirmed: '已确认', waiting_confirmation: '等待确认', no_trade: '无机会', insufficient_data: '数据不足',
};

async function agentLlmApi(url, options) {
  const res = await fetch(url, options);
  let body = null;
  try { body = await res.json(); } catch (_err) { body = null; }
  if (!res.ok) throw new Error((body && body.error) || `HTTP ${res.status}`);
  return body;
}

function AgentLlmPanel() {
  const [cfg, setCfg] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [reports, setReports] = useState([]);
  const [task, setTask] = useState(null);
  const [report, setReport] = useState(null);
  const [asset, setAsset] = useState('QQQ');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  const refreshLists = useCallback(async () => {
    const [t, r] = await Promise.all([
      agentLlmApi('/api/agent/tasks?limit=20'),
      agentLlmApi('/api/agent/reports?limit=12'),
    ]);
    setTasks((t && t.tasks) || []);
    setReports((r && r.reports) || []);
    return { tasks: (t && t.tasks) || [], reports: (r && r.reports) || [] };
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      try {
        const [c, t, r] = await Promise.all([
          agentLlmApi('/api/agent/config'),
          agentLlmApi('/api/agent/tasks?limit=20'),
          agentLlmApi('/api/agent/reports?limit=12'),
        ]);
        if (!alive) return;
        setCfg(c);
        setTasks((t && t.tasks) || []);
        setReports((r && r.reports) || []);
        const active = (t && t.tasks ? t.tasks : []).find((x) => x.status === 'queued' || x.status === 'running');
        if (active) setTask(active);
        const first = r && r.reports && r.reports[0];
        if (!active && first) {
          const full = await agentLlmApi(`/api/agent/reports/${first.id}`);
          if (alive) setReport(full);
        }
      } catch (e) {
        if (alive) setErr(e.message || 'Agent 服务加载失败');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!task || (task.status !== 'queued' && task.status !== 'running')) return undefined;
    const timer = setInterval(async () => {
      try {
        const j = await agentLlmApi(`/api/agent/tasks/${task.id}`);
        setTask(j.task);
        if (j.task.status === 'completed') {
          setReport(j.report);
          refreshLists().catch(() => {});
        } else if (j.task.status === 'failed') {
          setErr(j.task.error || 'Agent 任务失败');
          refreshLists().catch(() => {});
        }
      } catch (e) {
        setErr(e.message || '任务状态读取失败');
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [task && task.id, task && task.status, refreshLists]);

  async function run() {
    setBusy(true);
    setErr('');
    try {
      const j = await agentLlmApi('/api/agent/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          asset,
          analysis_type: 'comprehensive',
          timeframes: ['1D', '4H', '1H', '15m'],
          include_events: true,
          include_related_assets: true,
        }),
      });
      setTask(j.task);
      setReport(null);
      refreshLists().catch(() => {});
    } catch (e) {
      setErr(e.message || 'Agent 分析启动失败');
    } finally {
      setBusy(false);
    }
  }

  async function openReport(id) {
    setLoading(true);
    setErr('');
    try {
      setReport(await agentLlmApi(`/api/agent/reports/${id}`));
    } catch (e) {
      setErr(e.message || '报告读取失败');
    } finally {
      setLoading(false);
    }
  }

  async function feedback(oppId, verdict) {
    try {
      const j = await agentLlmApi(`/api/agent/opportunities/${oppId}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ verdict }),
      });
      const fb = j.opportunity.feedback;
      setReport((prev) => {
        if (!prev) return prev;
        const out = { ...prev, output: { ...prev.output, opportunities: (prev.output.opportunities || []).map((o) => (
          o.ai_opportunity_id === oppId ? { ...o, feedback: fb } : o
        )) } };
        return out;
      });
    } catch (e) {
      setErr(e.message || '反馈保存失败');
    }
  }

  const active = task && (task.status === 'queued' || task.status === 'running');
  const configured = Boolean(cfg && cfg.configured);

  return (
    <section className="bt-block ag-llm">
      <div className="bt-sec-head">
        <h2>AI 研究助手</h2>
        <span>后端任务队列 · 只读内部工具 · 结构化报告 · 人工确认，不自动执行交易</span>
      </div>

      <div className="ag-llm-run">
        <label>
          研究资产
          <select value={asset} onChange={(e) => setAsset(e.target.value)} disabled={busy || active}>
            {((cfg && cfg.assets) || ['QQQ', 'BTC', 'NVDA', 'ETH', 'GLD']).map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <button type="button" className="as-refresh" onClick={run} disabled={!configured || busy || active}>
          {busy ? '提交中…' : active ? '分析运行中…' : '运行 Agent 分析'}
        </button>
        <div className="ag-llm-kv">
          <span className={configured ? 'ok' : 'warn'}>{configured ? '模型已配置' : '模型未配置'}</span>
          {cfg ? <span>{cfg.model || '—'}</span> : null}
          {cfg ? <span>{cfg.baseHost || '—'}</span> : null}
          {cfg ? <span>最多 {cfg.maxSteps || 6} 步</span> : null}
        </div>
      </div>

      {!configured && cfg ? (
        <div className="ag-llm-warn">
          未检测到可用模型配置。请在 API 环境变量中设置 {cfg.keyEnv || 'OPENAI_API_KEY'}、OPENAI_BASE_URL（或 AGENT_BASE_URL）与 AGENT_MODEL 后重启；未配置时不会调用模型，也不会生成报告。
        </div>
      ) : null}
      {cfg && cfg.lastFailure ? (
        <div className="ag-llm-warn">
          上次调用失败（{agTime(cfg.lastFailure.at)}）：{cfg.lastFailure.error}
        </div>
      ) : null}
      {err ? <div className="ag-llm-warn">{err}</div> : null}

      {task ? (
        <div className={`ag-llm-task ${task.status}`}>
          <b>{AG_AI_TASK[task.status] || task.status}</b>
          <span>{task.asset}</span>
          <span>{task.stage}</span>
          {task.error ? <em>{task.error}</em> : null}
        </div>
      ) : null}

      {reports.length ? (
        <div className="ag-llm-history">
          <span>最近报告</span>
          {reports.slice(0, 8).map((r) => (
            <button
              key={r.id}
              type="button"
              className={report && report.id === r.id ? 'active' : ''}
              onClick={() => openReport(r.id)}
            >
              {r.asset} · {agTime(r.createdAt)} · {r.bias || '—'} · {r.opportunities} 机会
            </button>
          ))}
        </div>
      ) : null}

      {loading && !report ? <div className="ag-llm-empty">读取 Agent 报告…</div> : null}

      {report ? (
        <AgentLlmReport report={report} onFeedback={feedback} />
      ) : !loading ? (
        <div className="ag-llm-empty">
          尚无 AI 报告。选择资产并点击「运行 Agent 分析」；任务会在后端异步执行，完成后显示结构化结论、工具调用与数据缺口。
        </div>
      ) : null}

      {cfg ? (
        <div className="ag-llm-notes">
          {(cfg.notes || []).map((n) => <span key={n}>{n}</span>)}
          <span>数据库记录：{cfg.store ? `${cfg.store.reports} 报告 / ${cfg.store.opportunities} 机会 / ${cfg.store.feedback} 反馈` : '—'}</span>
        </div>
      ) : null}
    </section>
  );
}

function AgentLlmReport({ report, onFeedback }) {
  const out = report.output || {};
  const mv = out.market_view || {};
  const ab = out.asset_bias || {};
  const usage = report.usage || {};
  const tools = report.toolCalls || [];
  const dirClass = (d) => (d === 'long' || d === 'bullish' ? 'up' : d === 'short' || d === 'bearish' ? 'down' : '');
  return (
    <div className="ag-llm-report">
      <div className="ag-llm-report-head">
        <div>
          <div className="bt-eyebrow">AI RESEARCH REPORT · {report.model || 'model'}</div>
          <h3>{report.asset} · {ab.direction ? AG_AI_DIR[ab.direction] || ab.direction : '—'}</h3>
          <p>生成 {agTime(report.createdAt)} · 数据截至 {report.asOf || '—'} · 上下文 {report.contextId || '—'}</p>
        </div>
        <div className="bt-tags">
          <span className="bt-tag">结构校验 {report.validation && report.validation.ok ? '通过' : '未通过'}</span>
          <span className="bt-tag">工具 {tools.length}</span>
          <span className="bt-tag">tokens {usage.total || 0}</span>
          {report.priorityCaps && report.priorityCaps.some((c) => c.capped) ? <span className="bt-tag warn">优先级已封顶</span> : null}
        </div>
      </div>

      <p className="ag-llm-summary">{out.summary}</p>

      <div className="ag-llm-grid">
        <div className="ag-llm-card">
          <h4>市场环境</h4>
          <div className="ag-llm-biasline">
            <span className={dirClass(mv.direction)}>{AG_AI_DIR[mv.direction] || mv.direction || '—'}</span>
            <em>置信度 {mv.confidence == null ? '—' : `${Math.round(mv.confidence * 100)}%`}</em>
          </div>
          <ul>{(mv.evidence || []).map((x) => <li key={x}>{x}</li>)}</ul>
          {(mv.risks || []).length ? <p className="ag-llm-warnline">风险：{(mv.risks || []).join('；')}</p> : null}
          {(mv.invalidations || []).length ? <p className="ag-llm-muted">失效：{(mv.invalidations || []).join('；')}</p> : null}
        </div>
        <div className="ag-llm-card">
          <h4>资产偏置</h4>
          <div className="ag-llm-biasline">
            <span className={dirClass(ab.direction)}>{AG_AI_DIR[ab.direction] || ab.direction || '—'}</span>
            <em>置信度 {ab.confidence == null ? '—' : `${Math.round(ab.confidence * 100)}%`}</em>
            {ab.structure ? <em>{ab.structure}</em> : null}
          </div>
          <div className="ag-llm-tfs">
            {Object.entries(ab.timeframe_bias || {}).map(([tf, v]) => (
              <span key={tf}>{tf} <b className={dirClass(v)}>{AG_AI_DIR[v] || v}</b></span>
            ))}
          </div>
          <ul>{(ab.reasons || []).map((x) => <li key={x}>{x}</li>)}</ul>
          {(ab.key_levels || []).length ? (
            <div className="ag-llm-levels">
              {(ab.key_levels || []).map((l, i) => (
                <span key={`${l.label}-${i}`} className={l.verified ? 'ok' : 'warn'}>
                  {l.label} {l.value == null ? '' : l.value} · {l.verified ? '已匹配上下文' : '未核验'}
                </span>
              ))}
            </div>
          ) : null}
          {(ab.invalidation || []).length ? <p className="ag-llm-muted">失效：{(ab.invalidation || []).join('；')}</p> : null}
        </div>
      </div>

      <h4 className="ag-llm-h4">研究机会</h4>
      <div className="ag-llm-opportunities">
        {(out.opportunities || []).map((o, i) => (
          <article key={`${o.ai_opportunity_id || i}`} className={`ag-llm-opp ${o.research_priority || 'C'}`}>
            <header>
              <b>{o.ai_opportunity_id || `机会 ${i + 1}`}</b>
              <span className={dirClass(o.direction)}>{AG_AI_DIR[o.direction] || o.direction}</span>
              <span>{AG_AI_STATUS[o.status] || o.status}</span>
              <em>研究优先级 {o.research_priority}</em>
              {o.priority_capped ? <em className="warn">已封顶</em> : null}
            </header>
            <p>{(o.reasons || []).join('；') || '—'}</p>
            <div className="ag-llm-opp-grid">
              <div><i>策略</i>{(o.strategy_ids || []).join(' / ') || '无'}</div>
              <div><i>确认条件</i>{(o.confirmations || []).map((c) => c.condition).join('；') || '—'}</div>
              <div><i>失效条件</i>{(o.invalidation || []).join('；') || '—'}</div>
              <div><i>证据</i>{(o.evidence_ids || []).join(' / ') || '无'}</div>
            </div>
            {o.ai_opportunity_id ? (
              <div className="ag-llm-feedback">
                <span>人工反馈</span>
                {['agree', 'watch', 'disagree'].map((v) => (
                  <button
                    key={v}
                    type="button"
                    className={o.feedback === v ? 'active' : ''}
                    onClick={() => onFeedback(o.ai_opportunity_id, v)}
                  >
                    {v === 'agree' ? '同意' : v === 'watch' ? '继续观察' : '不同意'}
                  </button>
                ))}
                {o.feedback ? <em>已记录 {o.feedback}</em> : null}
              </div>
            ) : null}
          </article>
        ))}
        {!(out.opportunities || []).length ? <div className="ag-llm-empty">模型判断当前没有值得升级为机会的条件。</div> : null}
      </div>

      <div className="ag-llm-grid">
        <div className="ag-llm-card">
          <h4>数据缺口</h4>
          <ul>{(out.data_gaps || []).map((x) => <li key={x}>{x}</li>)}</ul>
          {!(out.data_gaps || []).length ? <p className="ag-llm-muted">未报告数据缺口。</p> : null}
        </div>
        <div className="ag-llm-card">
          <h4>研究备注</h4>
          <ul>{(out.research_notes || []).map((x) => <li key={x}>{x}</li>)}</ul>
          <p className="ag-llm-muted">{out.disclaimer}</p>
        </div>
      </div>

      <details className="ag-llm-tools">
        <summary>工具调用与运行记录（{tools.length} 次工具 · {report.steps || 0} 步 · {usage.total || 0} tokens）</summary>
        <div>
          {tools.map((t, i) => (
            <div key={`${t.name}-${i}`}>
              <b>{t.name}</b>
              <span className={t.status === 'ok' ? 'ok' : 'warn'}>{t.status}</span>
              <span>{t.ms}ms</span>
              <em>{JSON.stringify(t.arguments)}</em>
            </div>
          ))}
          {!tools.length ? <p className="ag-llm-muted">本次模型未调用额外工具，直接使用预组装上下文。</p> : null}
        </div>
      </details>
    </div>
  );
}

function AgentView({ data, err, loading, busy, onReload }) {
  if (loading && !data) {
    return <div className="simple-main bt-page"><div className="bt-loading">构建事实包、交叉验证与机会评级…</div></div>;
  }
  if (err && !data) {
    return (
      <div className="simple-main bt-page">
        <div className="bt-error">
          <h2>Agent 研究层加载失败</h2>
          <p>{err}</p>
          <button type="button" className="as-refresh" onClick={onReload}>重试</button>
        </div>
      </div>
    );
  }
  if (!data) return null;
  if (!data.available) {
    return (
      <div className="simple-main bt-page">
        <div className="bt-error">
          <h2>Agent 数据不可用</h2>
          <p>{data.error || '决策层或策略库数据不足。'}</p>
          <button type="button" className="as-refresh" onClick={onReload}>重试</button>
        </div>
      </div>
    );
  }

  const market = data.market || {};
  const regime = market.regime || {};
  const brief = market.brief || {};
  const cross = market.crossMarket || {};
  const opps = data.opportunities || [];
  const assets = data.assets || [];
  const news = data.news || {};
  const memory = data.memory || {};
  const stats = memory.opportunityStats || {};
  const exp = memory.experiments || {};
  const changes = data.changes || [];
  const counts = data.counts || {};
  const agent = data.agent || {};
  const updated = data.updatedAt ? agTime(data.updatedAt) : '—';
  const sourcesOk = (news.sources || []).filter((s) => s.ok).length;
  const sourcesTotal = (news.sources || []).length;
  const coreAssets = assets.filter((a) => a.core);
  const otherAssets = assets.filter((a) => !a.core);

  const assetCard = (a) => (
    <article key={a.symbol} className={`ag-asset ${a.core ? 'core' : ''}`}>
      <header>
        <div>
          <b>{a.symbol}</b>
          <span>{a.name}</span>
        </div>
        <div className="ag-asset-badges">
          <span className={`ag-mini-bias ${a.bias.tone}`}>{a.bias.label} {a.score}</span>
          {a.opportunity ? <span className={`ag-mini-grade g${a.opportunity.grade}`}>{a.opportunity.grade}</span> : null}
        </div>
      </header>
      <div className="ag-asset-line">
        <span>1D {a.bias.label}</span>
        <span>W1 {a.weekly?.trendLabel || '不足'}</span>
        <span>收盘 {a.close}</span>
        <span>{a.date}</span>
      </div>
      <div className="ag-asset-grid">
        <div><i>日线状态</i><p>{a.daily?.evidence || '—'}</p></div>
        <div><i>周线结构</i><p>{(a.weekly?.evidence || [a.weekly?.note || '—'])[0]}</p></div>
        <div><i>相对强弱</i><p>{(a.cross || []).join('；') || '—'}</p></div>
        <div>
          <i>策略命中</i>
          <p>{a.strategyHits?.length
            ? a.strategyHits.map((h) => `${h.id.toUpperCase()} ${h.triggered ? '触发' : `${h.trades}笔`}`).join(' / ')
            : '无资产级策略样本'}</p>
        </div>
      </div>
      <div className="ag-asset-foot">
        <span className={`ag-dq ${a.dataQuality?.score >= 0.8 ? 'ok' : a.dataQuality?.score >= 0.6 ? 'warn' : 'bad'}`}>
          数据质量 {Math.round((a.dataQuality?.score || 0) * 100)}
        </span>
        <span>新闻 {a.news?.freshCount ?? 0}/{a.news?.count ?? 0}</span>
        <span>{a.dataQuality?.timeframes?.['4H'] === 'missing' ? '4H/1H 未接入' : '4H 可用'}</span>
        {(a.dataQuality?.notes || []).slice(0, 2).map((n) => <span key={n} className="warn">{n}</span>)}
      </div>
      {a.news?.items?.length ? (
        <a className="ag-asset-news" href={a.news.items[0].url} target="_blank" rel="noreferrer">
          {a.news.items[0].title}
          <em>{a.news.items[0].source} · {a.news.items[0].verificationLabel}</em>
        </a>
      ) : null}
    </article>
  );

  return (
    <div className="simple-main bt-page ag-page">
      <section className="as-hero ag-hero">
        <div>
          <div className="bt-eyebrow">AGENT / RESEARCH ORCHESTRATOR</div>
          <h1>事实包 → 交叉验证 → 机会评级 → 研究记忆</h1>
          <p className="bt-sub">
            Agent 只做研究与编排：复用决策层偏置、策略库回测和日线历史，把支持证据、反向证据、数据缺口与等待条件放在一起，
            再给研究优先级。它不计算指标、不决定入场触发，也不替代策略规则。
          </p>
          <div className="bt-tags">
            <span className="bt-tag">规则编排 · 模型可选</span>
            <span className="bt-tag">共同日 {regime.asOfCommon || data.asOf}</span>
            <span className="bt-tag">新闻源 {sourcesOk}/{sourcesTotal}</span>
            <span className="bt-tag">1D + W1（日线聚合）</span>
            <span className="bt-tag warn">{agent.disclaimer ? '研究口径' : '未配置说明'}</span>
          </div>
        </div>
        <div className="lb-summary ag-summary">
          <div className="lb-sum"><i>A 级研究优先</i><b className="up">{counts.A ?? 0}</b></div>
          <div className="lb-sum"><i>B 级观察</i><b>{counts.B ?? 0}</b></div>
          <div className="lb-sum"><i>C / D 受限</i><b className="dc-tone-warn">{counts.C ?? 0} / {counts.D ?? 0}</b></div>
          <div className="lb-sum"><i>P0–P1 变化</i><b className={(counts.p0 || counts.p1) ? 'dc-tone-warn' : ''}>{(counts.p0 ?? 0) + (counts.p1 ?? 0)}</b></div>
        </div>
      </section>

      <section className="ag-agent-note">
        <span>角色边界</span>
        <p>{agent.disclaimer}</p>
        <div>
          {(agent.boundaries || []).map((b) => <em key={b}>{b}</em>)}
        </div>
      </section>

      <AgentLlmPanel />

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>一、今日状态变化</h2>
          <span>P0 环境/主要资产反转 · P1 新增 A/B 级 · P2 触发/失效 · P3 其他；只比较共同交易日快照</span>
        </div>
        <div className="ag-changes">
          {changes.map((c, i) => (
            <div key={`${c.level}-${i}`} className={`ag-change ${c.level.toLowerCase()}`}>
              <b>{c.level}</b>
              <span>{c.text}</span>
            </div>
          ))}
          {!changes.length ? <p className="lb-muted">没有需要提示的状态变化。</p> : null}
        </div>
      </section>

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>二、市场研究简报</h2>
          <span>规则合成，不引入模型自由生成内容；环境结论不替代单资产方向</span>
        </div>
        <div className={`ag-brief dc-tone-${regime.tone || 'flat'}`}>
          <div className="ag-brief-main">
            <div className="ag-brief-kicker">MARKET BRIEF · {brief.date || data.asOf}</div>
            <h3>{brief.headline}</h3>
            <p>{brief.summary}</p>
            <ul>{(brief.highlights || []).map((h) => <li key={h}>{h}</li>)}</ul>
          </div>
          <aside className="ag-brief-side">
            <div>
              <h5>反向证据 / 风险</h5>
              <ul>{(brief.risks || []).map((r) => <li key={r}>{r}</li>)}</ul>
            </div>
            <div>
              <h5>数据缺口</h5>
              <ul>{(brief.dataGaps || []).slice(0, 5).map((g) => <li key={g}>{g}</li>)}</ul>
            </div>
          </aside>
        </div>
        <div className="ag-cross">
          <span>跨市场</span>
          {(cross.facts || []).map((f) => <em key={f}>{f}</em>)}
          <b className={cross.aligned ? 'ok' : 'warn'}>{cross.aligned ? '全部序列同一最后日期' : '存在日期差，已按共同日对齐'}</b>
        </div>
        {brief.watch?.length ? (
          <div className="ag-watch">
            <div className="ag-watch-head">优先观察（A/B 级的研究条件，不是入场指令）</div>
            {brief.watch.map((w) => (
              <div key={`${w.symbol}-${w.direction}`} className="ag-watch-row">
                <b className={`ag-mini-grade g${w.grade}`}>{w.grade}</b>
                <strong>{w.symbol}</strong>
                <span className={`ag-dir ${w.direction}`}>{w.direction === 'long' ? '偏多' : '偏空'}</span>
                <p>{w.text}</p>
              </div>
            ))}
          </div>
        ) : null}
      </section>

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>三、机会评级</h2>
          <span>5 维工程打分 25/20/20/20/15 + 硬性封顶；A 级要求样本 ≥30、独立证据 ≥2、无方向冲突</span>
        </div>
        <div className="ag-opps">
          {opps.map((o, idx) => (
            <article key={o.id} className={`ag-opp ag-grade-${o.grade}`}>
              <div className="ag-grade">
                <b>{o.grade}</b>
                <span>{o.gradeLabel}</span>
                <em>#{idx + 1}</em>
              </div>
              <div className="ag-opp-main">
                <header>
                  <b>{o.symbol}</b>
                  <span>{o.name}</span>
                  <span className={`dc-state ${o.state}`}>{o.stateText}</span>
                  <span className={`ag-dir ${o.direction}`}>{o.direction === 'long' ? '偏多' : '偏空'}</span>
                  <span className="ag-strategy">{o.strategyId.toUpperCase()} {o.strategyName}</span>
                  {o.weak ? <span className="ag-chip warn">资产样本弱</span> : null}
                </header>
                <div className="ag-opp-score">
                  <span>优先分 <b>{Math.round((o.priority || 0) * 100)}</b></span>
                  <span>资产样本 <b>{o.tradeSamples}</b></span>
                  <span>独立证据 <b>{o.independence}</b></span>
                  <span>跟踪自 <b>{o.trackedSince || data.asOf}</b></span>
                  {o.evaluation?.trade ? (
                    <span>
                      跟踪结果 <b>{AG_OUTCOME[o.evaluation.trade.status] || o.evaluation.trade.status}</b>
                      {o.evaluation.trade.r != null ? ` · ${o.evaluation.trade.r > 0 ? '+' : ''}${o.evaluation.trade.r}R` : ''}
                    </span>
                  ) : null}
                </div>
                <div className="ag-dims">
                  {(o.dims || []).map((d) => (
                    <div key={d.key} className={`ag-dim ${d.status}`}>
                      <div>
                        <span>{d.label}</span>
                        <em>{d.status === 'missing' ? '缺失' : Math.round((d.score || 0) * 100)}</em>
                        <i>{o.weightsUsed?.[d.key] ?? d.weight}%</i>
                      </div>
                      <div className="ag-dim-bar"><span style={{ width: d.status === 'missing' ? '0%' : `${Math.max(4, Math.round((d.score || 0) * 100))}%` }} /></div>
                      <p>{(d.evidence || [])[0] || '—'}</p>
                    </div>
                  ))}
                </div>
                <div className="ag-opp-cols">
                  <div>
                    <h5>{o.state === 'triggered' ? '执行条件' : '等待条件'}</h5>
                    <ul>{(o.waiting || []).slice(0, 3).map((w) => <li key={w}>{w}</li>)}</ul>
                  </div>
                  <div>
                    <h5>失效条件</h5>
                    <ul>{(o.invalidation || []).slice(0, 3).map((w) => <li key={w}>{w}</li>)}</ul>
                  </div>
                  <div>
                    <h5>评级依据 / 封顶原因</h5>
                    <ul>{(o.whyNotA || []).slice(0, 3).map((w) => <li key={w}>{w}</li>)}</ul>
                  </div>
                </div>
                <div className="ag-opp-foot">
                  <span>证据：{(o.evidenceSources || []).map((s) => s.label).join(' / ') || '—'}</span>
                  <span>{o.dimsNote}</span>
                  <span>{o.gradeNote}</span>
                </div>
              </div>
            </article>
          ))}
          {!opps.length ? <p className="lb-muted">当前没有可评级机会。</p> : null}
        </div>
      </section>

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>四、资产研究包</h2>
          <span>首批闭环 QQQ / BTC / NVDA / ETH / GLD；1D 与 W1 同源，4H/1H 明确未接入</span>
        </div>
        <div className="ag-asset-group-label">首批闭环</div>
        <div className="ag-assets">{coreAssets.map(assetCard)}</div>
        {otherAssets.length ? (
          <>
            <div className="ag-asset-group-label">扩展观察</div>
            <div className="ag-assets">{otherAssets.map(assetCard)}</div>
          </>
        ) : null}
      </section>

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>五、信息验证</h2>
          <span>公开 RSS 标题与摘要；关键词映射，不代表事实核验，也不把转载当作独立证据</span>
        </div>
        <div className="ag-news-head">
          <div className="ag-sources">
            {(news.sources || []).map((s) => (
              <span key={s.id} className={s.ok ? 'ok' : 'bad'}>
                {s.name} · {s.ok ? `${s.count} 条` : '失败'}
              </span>
            ))}
          </div>
          <div className="ag-news-stats">
            <span>72h 内 {news.stats?.fresh ?? 0}</span>
            <span>相关 {news.stats?.relevant ?? 0}</span>
            <span>多域 {news.stats?.multiDomain ?? 0}</span>
            <span>{news.cached ? '缓存' : '本次抓取'}</span>
          </div>
        </div>
        <div className="ag-news">
          {(news.items || []).slice(0, 16).map((item) => (
            <a key={item.id} className="ag-news-item" href={item.url} target="_blank" rel="noreferrer">
              <div className="ag-news-meta">
                <span>{item.source}</span>
                <span>{item.publishedAt ? agAge(item.ageH) : '时间未知'}</span>
                <b className={`ag-verify ${item.verification}`}>{item.verificationLabel}</b>
              </div>
              <strong>{item.title}</strong>
              <div className="ag-news-tags">
                {(item.tags || []).map((t) => <em key={t}>{t}</em>)}
              </div>
            </a>
          ))}
          {!(news.items || []).length ? <p className="lb-muted">{news.note || '新闻源不可用。'}</p> : null}
        </div>
        <p className="lb-muted">{news.note}</p>
      </section>

      <section className="bt-block">
        <div className="bt-sec-head">
          <h2>六、研究记忆与实验队列</h2>
          <span>快照 / 机会跟踪 / 研究日志 / 待回测假设；样本内累计，不代表实盘</span>
        </div>
        <div className="ag-memory-kpis">
          <div><i>快照</i><b>{memory.snapshots ?? 0}</b></div>
          <div><i>研究日志</i><b>{memory.researchLogs ?? 0}</b></div>
          <div><i>跟踪机会</i><b>{stats.tracked ?? 0}</b></div>
          <div><i>待回测假设</i><b>{exp.queued ?? 0}</b></div>
          <div><i>今日新增假设</i><b>{exp.added ?? 0}</b></div>
        </div>
        <div className="ag-memory-grid">
          <div className="ag-memory-table">
            <h5>按评级跟踪</h5>
            <table>
              <thead>
                <tr>
                  <th>评级</th><th>跟踪</th><th>交易样本</th><th>目标/止损/到期</th><th>平均R</th><th>方向样本</th><th>方向命中</th>
                </tr>
              </thead>
              <tbody>
                {(stats.byGrade || []).map((g) => (
                  <tr key={g.grade}>
                    <td><span className={`ag-mini-grade g${g.grade}`}>{g.grade}</span></td>
                    <td>{g.tracked}</td>
                    <td>{g.tradeSamples}</td>
                    <td>{g.target} / {g.stopped} / {g.expired}</td>
                    <td className={g.avgR > 0 ? 'up' : g.avgR < 0 ? 'down' : ''}>{g.avgR == null ? '—' : `${g.avgR > 0 ? '+' : ''}${g.avgR}R`}</td>
                    <td>{g.directionSamples}</td>
                    <td>{g.directionHitRate == null ? '—' : `${(g.directionHitRate * 100).toFixed(1)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p>{stats.note}</p>
          </div>
          <div className="ag-exp">
            <h5>待验证假设（未回测，不产生信号）</h5>
            {(exp.recent || []).map((e) => (
              <div key={e.id} className="ag-exp-row">
                <div><b>{e.symbol}</b><em>{e.d}</em></div>
                <p>{e.hypothesis}</p>
                <ul>{(e.facts || []).map((f) => <li key={f}>{f}</li>)}</ul>
              </div>
            ))}
            {!(exp.recent || []).length ? <p className="lb-muted">还没有进入队列的假设。</p> : null}
          </div>
        </div>
        {memory.recentLog?.length ? (
          <div className="ag-log">
            <h5>最近研究日志</h5>
            {memory.recentLog.map((l) => (
              <div key={`${l.d}-${l.at}`} className="ag-log-row">
                <b>{l.d}</b>
                <span>{l.headline}</span>
                <em>{l.changes?.[0] || `${l.news?.count ?? 0} 条新闻`}</em>
              </div>
            ))}
          </div>
        ) : null}
        <p className="lb-muted">{memory.note}</p>
      </section>

      <section className="as-notes">
        <div className="bt-eyebrow">口径与边界</div>
        <ul>{(data.notes || []).map((n) => <li key={n}>{n}</li>)}</ul>
      </section>

      <div className="bt-footer">
        <span>源 决策层 / 策略库 / 日线历史 / 公开 RSS · 共同日 {regime.asOfCommon || data.asOf} · 更新 {updated} UTC</span>
        <button type="button" className="as-refresh" onClick={onReload} disabled={busy}>
          {busy ? '刷新中…' : '刷新'}
        </button>
      </div>
    </div>
  );
}

export default function HomePage() {
  const [tab, setTab] = useState('radar');
  const [email, setEmail] = useState(DEMO_EMAIL);
  const [password, setPassword] = useState(DEMO_PASSWORD);
  const [token, setToken] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [vipRequired, setVipRequired] = useState(false);
  const [pollMs, setPollMs] = useState(DEFAULT_POLL_MS);
  const [nowTs, setNowTs] = useState(0);

  const [q, setQ] = useState('');
  const [kind, setKind] = useState('all');
  const [anomalies, setAnomalies] = useState([]);
  const [anomMeta, setAnomMeta] = useState(null);
  const [anomErr, setAnomErr] = useState('');

  const [boardWindow, setBoardWindow] = useState('15m');
  const [boards, setBoards] = useState([]);
  const [boardMeta, setBoardMeta] = useState(null);
  const [overview, setOverview] = useState(null);

  const [assets, setAssets] = useState(null);
  const [assetsErr, setAssetsErr] = useState('');
  const [assetsLoading, setAssetsLoading] = useState(false);

  const [research, setResearch] = useState(null);
  const [researchErr, setResearchErr] = useState('');
  const [researchLoading, setResearchLoading] = useState(false);

  const [library, setLibrary] = useState(null);
  const [libraryErr, setLibraryErr] = useState('');
  const [libraryLoading, setLibraryLoading] = useState(false);

  const [decision, setDecision] = useState(null);
  const [decisionErr, setDecisionErr] = useState('');
  const [decisionLoading, setDecisionLoading] = useState(false);

  const [cases, setCases] = useState(null);
  const [casesErr, setCasesErr] = useState('');
  const [casesLoading, setCasesLoading] = useState(false);

  const [opportunityBoard, setOpportunityBoard] = useState(null);
  const [opportunityBoardErr, setOpportunityBoardErr] = useState('');
  const [opportunityBoardLoading, setOpportunityBoardLoading] = useState(false);
  const [boardInterval, setBoardInterval] = useState('15m');

  const [agent, setAgent] = useState(null);
  const [agentErr, setAgentErr] = useState('');
  const [agentLoading, setAgentLoading] = useState(false);

  const [backtest, setBacktest] = useState(null);
  const [backtestErr, setBacktestErr] = useState('');
  const [backtestLoading, setBacktestLoading] = useState(false);

  const [watchStage, setWatchStage] = useState('active');
  const [watchQ, setWatchQ] = useState('');
  const [watch, setWatch] = useState([]);
  const [watchMeta, setWatchMeta] = useState(null);
  const [watchErr, setWatchErr] = useState('');
  const [watchLoaded, setWatchLoaded] = useState(false);
  const [watchSel, setWatchSel] = useState('');
  const [dismissBusy, setDismissBusy] = useState('');
  const watchReqRef = useRef(0);

  const authHeader = useMemo(
    () => (token ? { Authorization: `Bearer ${token}` } : {}),
    [token],
  );

  useEffect(() => {
    setNowTs(Date.now());
    const id = setInterval(() => setNowTs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const t = sp.get('tab');
    if (t === 'focus') setTab('global');
    else if (t && TABS.some((x) => x.id === t)) setTab(t);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/v1/config');
        if (!res.ok) return;
        const body = await res.json();
        if (cancelled) return;
        setVipRequired(Boolean(body.vipRequired));
        if (body.pollHintMs) setPollMs(Number(body.pollHintMs) || DEFAULT_POLL_MS);
      } catch (_err) { /* ignore */ }
    })();
    return () => { cancelled = true; };
  }, []);

  const switchTab = useCallback((id) => {
    setTab(id);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', id);
      window.history.replaceState({}, '', url);
    }
  }, []);

  const loadWatch = useCallback(async () => {
    const reqId = watchReqRef.current + 1;
    watchReqRef.current = reqId;
    try {
      const qs = new URLSearchParams({ stage: watchStage });
      if (watchQ.trim()) qs.set('q', watchQ.trim());
      const res = await fetch(`/api/v1/watchlist?${qs}`, { headers: authHeader });
      const body = await res.json();
      if (watchReqRef.current !== reqId) return;
      if (!res.ok) throw new Error(body.error || `watchlist ${res.status}`);
      setWatch(Array.isArray(body.entries) ? body.entries : []);
      setWatchMeta(body.meta || null);
      setWatchErr('');
    } catch (err) {
      if (watchReqRef.current !== reqId) return;
      setWatchErr(err.message || '观察池加载失败');
    } finally {
      if (watchReqRef.current === reqId) setWatchLoaded(true);
    }
  }, [authHeader, watchQ, watchStage]);

  const loadRadar = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ kind });
      if (q.trim()) qs.set('q', q.trim());
      const [aRes, bRes, oRes] = await Promise.all([
        fetch(`/api/v1/anomalies?${qs}`, { headers: authHeader }),
        fetch(`/api/v1/hot-boards?window=${boardWindow}`, { headers: authHeader }),
        fetch('/api/v1/overview', { headers: authHeader }),
      ]);
      const aBody = await aRes.json();
      const bBody = await bRes.json();
      const oBody = await oRes.json();
      if (!aRes.ok) throw new Error(aBody.error || `anomalies ${aRes.status}`);
      setAnomalies(Array.isArray(aBody.anomalies) ? aBody.anomalies : []);
      setAnomMeta(aBody.meta || null);
      if (typeof aBody.meta?.vipRequired === 'boolean') setVipRequired(aBody.meta.vipRequired);
      if (aBody.meta?.tickMs) setPollMs(Number(aBody.meta.tickMs) || DEFAULT_POLL_MS);
      setBoards(Array.isArray(bBody.boards) ? bBody.boards : []);
      setBoardMeta(bBody.meta || null);
      setOverview(oBody.overview || null);
      setAnomErr('');
    } catch (err) {
      setAnomErr(err.message || '雷达加载失败');
    }
  }, [authHeader, boardWindow, kind, q]);

  const loadAssets = useCallback(async (force = false) => {
    setAssetsLoading(true);
    try {
      const res = await fetch(`/api/v1/assets${force ? '?force=1' : ''}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setAssets(body);
      setAssetsErr(body.stale && body.error ? `行情快照延迟：${body.error}` : '');
    } catch (err) {
      setAssetsErr(err.message || '资产行情加载失败');
    } finally {
      setAssetsLoading(false);
    }
  }, []);

  const loadResearch = useCallback(async (force = false) => {
    setResearchLoading(true);
    try {
      const res = await fetch(`/api/v1/research${force ? '?force=1' : ''}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setResearch(body);
      setResearchErr(body.available ? '' : (body.error || '研究数据不可用'));
    } catch (err) {
      setResearchErr(err.message || '研究模块加载失败');
    } finally {
      setResearchLoading(false);
    }
  }, []);

  const loadLibrary = useCallback(async (force = false) => {
    setLibraryLoading(true);
    try {
      const res = await fetch(`/api/v1/strategies${force ? '?force=1' : ''}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setLibrary(body);
      setLibraryErr(body.available ? '' : (body.error || '策略库数据不可用'));
    } catch (err) {
      setLibraryErr(err.message || '策略库加载失败');
    } finally {
      setLibraryLoading(false);
    }
  }, []);

  const loadDecisionCases = useCallback(async () => {
    setCasesLoading(true);
    try {
      const res = await fetch('/api/v1/decision/cases', { headers: authHeader });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setCases(body);
      setCasesErr('');
    } catch (err) {
      setCasesErr(err.message || '综合案例加载失败');
    } finally {
      setCasesLoading(false);
    }
  }, [authHeader]);

  const postCaseFeedback = useCallback(async (caseId, action, note) => {
    const res = await fetch('/api/v1/decision/feedback', {
      method: 'POST',
      headers: { ...authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ caseId, action, note }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `feedback ${res.status}`);
    }
  }, [authHeader]);

  const loadOpportunityBoard = useCallback(async (force = false) => {
    setOpportunityBoardLoading(true);
    try {
      const qs = new URLSearchParams({ interval: boardInterval });
      if (force) qs.set('force', '1');
      const res = await fetch(`/api/v1/opportunity-board?${qs}`, { headers: authHeader });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setOpportunityBoard(body);
      setOpportunityBoardErr('');
    } catch (err) {
      setOpportunityBoardErr(err.message || '看板加载失败');
    } finally {
      setOpportunityBoardLoading(false);
    }
  }, [authHeader, boardInterval]);

  const loadDecision = useCallback(async (force = false) => {
    setDecisionLoading(true);
    try {
      const res = await fetch(`/api/v1/decision${force ? '?force=1' : ''}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setDecision(body);
      setDecisionErr(body.available ? '' : (body.error || '决策数据不可用'));
    } catch (err) {
      setDecisionErr(err.message || '决策看板加载失败');
    } finally {
      setDecisionLoading(false);
    }
  }, []);

  const loadAgent = useCallback(async (force = false) => {
    setAgentLoading(true);
    try {
      const res = await fetch(`/api/v1/agent${force ? '?force=1' : ''}`);
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setAgent(body);
      setAgentErr(body.available ? '' : (body.error || 'Agent 数据不可用'));
    } catch (err) {
      setAgentErr(err.message || 'Agent 研究层加载失败');
    } finally {
      setAgentLoading(false);
    }
  }, []);

  const loadBacktest = useCallback(async () => {
    setBacktestLoading(true);
    try {
      const res = await fetch('/api/v1/backtest/judgment');
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setBacktest(body);
      setBacktestErr('');
    } catch (err) {
      setBacktestErr(err.message || '回测数据加载失败');
    } finally {
      setBacktestLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab !== 'strategy' || backtest) return;
    loadBacktest();
  }, [tab, backtest, loadBacktest]);

  useEffect(() => {
    if (tab !== 'radar') return undefined;
    let cancelled = false;
    async function tick() {
      if (!cancelled) await loadRadar();
    }
    tick();
    const id = setInterval(tick, pollMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [tab, loadRadar, pollMs]);

  useEffect(() => {
    if (tab !== 'watch') return undefined;
    let cancelled = false;
    async function tick() {
      if (!cancelled) await loadWatch();
    }
    tick();
    const id = setInterval(tick, pollMs);
    return () => {
      cancelled = true;
      watchReqRef.current += 1;
      clearInterval(id);
    };
  }, [tab, loadWatch, pollMs]);

  const boardPollMs = boardInterval === '1h' ? 60 * 60 * 1000 : 15 * 60 * 1000;

  useEffect(() => {
    if (tab !== 'global') return undefined;
    let cancelled = false;
    async function tick() {
      if (!cancelled) await loadOpportunityBoard(false);
    }
    tick();
    const id = setInterval(tick, boardPollMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [tab, loadOpportunityBoard, boardPollMs]);

  useEffect(() => {
    if (tab !== 'research' || research) return;
    loadResearch();
  }, [tab, research, loadResearch]);

  useEffect(() => {
    if (tab !== 'library' || library) return;
    loadLibrary();
  }, [tab, library, loadLibrary]);

  useEffect(() => {
    if (tab !== 'decision' || decision) return;
    loadDecision();
  }, [tab, decision, loadDecision]);

  useEffect(() => {
    if (tab !== 'cases') return;
    loadDecisionCases();
  }, [tab, loadDecisionCases]);

  useEffect(() => {
    if (tab !== 'agent' || agent) return;
    loadAgent();
  }, [tab, agent, loadAgent]);

  async function handleLogin() {
    setLoginBusy(true);
    setLoginError('');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || '登录失败');
      setToken(body.token);
    } catch (err) {
      setToken('');
      setLoginError(err.message || '登录失败');
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleDismissWatch(symbol) {
    setDismissBusy(symbol);
    try {
      const res = await fetch(`/api/v1/watchlist/${encodeURIComponent(symbol)}/dismiss`, {
        method: 'POST',
        headers: authHeader,
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `dismiss ${res.status}`);
      if (watchSel === symbol) setWatchSel('');
      await loadWatch();
      setWatchErr('');
    } catch (err) {
      setWatchErr(err.message || '移出失败');
    } finally {
      setDismissBusy('');
    }
  }

  function handleLogout() {
    setToken('');
    setLoginError('');
  }

  const showLock = vipRequired && !token;
  const selectedWatch = useMemo(
    () => watch.find((e) => e.symbol === watchSel) || null,
    [watch, watchSel],
  );

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><span className="brand-mark" /> EzRadar</div>
        <nav className="tabs">
          {TABS.map((t) => (
            <button key={t.id} type="button" className={`tab ${tab === t.id ? 'active' : ''}`} onClick={() => switchTab(t.id)}>
              {t.label}
            </button>
          ))}
          <Link className="tab" href="/cards">卡片池</Link>
          <Link className="tab" href="/opportunities">机会回测</Link>
        </nav>
        {tab === 'radar' ? (
          <span className="top-live">
            <span className="live"><span className="live-dot" /> 实时</span>
            <span className="clock-now">{nowTs ? clockFull(nowTs) : '—'}</span>
            <span className="muted">更新于 {anomMeta?.updatedAt ? clock(anomMeta.updatedAt) : '—'}</span>
          </span>
        ) : null}
        <AuthBar
          token={token}
          email={email}
          password={password}
          loginBusy={loginBusy}
          loginError={loginError}
          onEmail={setEmail}
          onPassword={setPassword}
          onLogin={handleLogin}
          onLogout={handleLogout}
          vipRequired={vipRequired}
        />
      </header>

      {tab === 'radar' ? (
        <>
          {anomErr ? <div className="err">{anomErr}</div> : null}
          <div className="workspace">
            <AnomalyCol
              anomalies={anomalies}
              meta={anomMeta}
              q={q}
              setQ={setQ}
              kind={kind}
              setKind={setKind}
              showLock={showLock}
              onLoginFocus={() => {}}
            />
            <HotBoardsCol boards={boards} window={boardWindow} setWindow={setBoardWindow} boardMeta={boardMeta} />
            <OverviewCol overview={overview} />
          </div>
        </>
      ) : null}

      {tab === 'watch' ? (
        <WatchView
          entries={watch}
          meta={watchMeta}
          err={watchErr}
          loaded={watchLoaded}
          stage={watchStage}
          setStage={setWatchStage}
          q={watchQ}
          setQ={setWatchQ}
          selected={selectedWatch}
          onSelect={setWatchSel}
          nowTs={nowTs}
          onDismiss={handleDismissWatch}
          dismissBusy={dismissBusy}
        />
      ) : null}

      {tab === 'strategy' ? (
        <StrategyView
          data={backtest}
          err={backtestErr}
          loading={backtestLoading && !backtest}
          onReload={loadBacktest}
        />
      ) : null}

      {tab === 'global' ? (
        <OpportunityBoardView
          data={opportunityBoard}
          err={opportunityBoardErr}
          loading={opportunityBoardLoading && !opportunityBoard}
          busy={opportunityBoardLoading}
          interval={boardInterval}
          setIntervalMode={setBoardInterval}
          onReload={() => loadOpportunityBoard(true)}
        />
      ) : null}

      {tab === 'research' ? (
        <ResearchView
          data={research}
          err={researchErr}
          loading={researchLoading && !research}
          busy={researchLoading}
          onReload={() => loadResearch(true)}
        />
      ) : null}

      {tab === 'library' ? (
        <LibraryView
          data={library}
          err={libraryErr}
          loading={libraryLoading && !library}
          busy={libraryLoading}
          onReload={() => loadLibrary(true)}
        />
      ) : null}

      {tab === 'decision' ? (
        <DecisionView
          data={decision}
          err={decisionErr}
          loading={decisionLoading && !decision}
          busy={decisionLoading}
          onReload={() => loadDecision(true)}
        />
      ) : null}

      {tab === 'cases' ? (
        <DecisionCasesView
          data={cases}
          err={casesErr}
          loading={casesLoading && !cases}
          busy={casesLoading}
          onReload={loadDecisionCases}
          onFeedback={postCaseFeedback}
        />
      ) : null}

      {tab === 'agent' ? (
        <AgentView
          data={agent}
          err={agentErr}
          loading={agentLoading && !agent}
          busy={agentLoading}
          onReload={() => loadAgent(true)}
        />
      ) : null}

      {tab === 'fund' ? (
        <div className="simple-main">
          <div className="empty">
            <h2>资金 — 暂未开放</h2>
            <p>预留模块。当前以雷达 OI 异动台为主。</p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
