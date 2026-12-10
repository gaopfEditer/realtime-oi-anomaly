'use client';

import { useEffect, useState } from 'react';

export default function CardPoolPage() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [hover, setHover] = useState(null);

  async function load() {
    try {
      const res = await fetch('/api/v1/screen/cards', { cache: 'no-store' });
      const json = await res.json();
      setData(json);
      setErr('');
    } catch (e) {
      setErr(String(e.message || e));
    }
  }

  useEffect(() => {
    load();
    const id = setInterval(load, 60000);
    return () => clearInterval(id);
  }, []);

  const cards = (data && data.cards) || [];

  return (
    <main style={{ padding: 24, minHeight: '100vh', background: '#0b1220', color: '#e8eef7', fontFamily: 'sans-serif' }}>
      <p style={{ marginTop: 0 }}><a href="/" style={{ color: '#9fb0c7' }}>返回雷达</a></p>
      <h1 style={{ marginTop: 0 }}>每日筛选卡片池</h1>
      <p style={{ color: '#9fb0c7' }}>
        按市场环境、趋势启动、突破回踩、相对强弱、极端反转和缺口规则筛选。鼠标悬停卡片可查看入选原因。
      </p>
      {err ? <p>{err}</p> : null}
      {data && data.generatedAtHkt ? (
        <p>
          筛选时点：{data.generatedAtHkt} 香港时间
          {data.regime ? ` · 市场环境：${data.regime.label}` : ''}
          {` · 卡片 ${cards.length} 张`}
        </p>
      ) : <p>正在读取卡片池…</p>}
      {data && data.regime && data.regime.reasons ? (
        <p style={{ color: '#9fb0c7', fontSize: 13 }}>{data.regime.reasons.join('；')}</p>
      ) : null}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 12 }}>
        {cards.map((card) => (
          <article
            key={card.symbol}
            onMouseEnter={() => setHover(card.symbol)}
            onMouseLeave={() => setHover(null)}
            style={{
              position: 'relative',
              background: '#121c2e',
              border: '1px solid #2a3b55',
              borderRadius: 10,
              padding: 12,
              minHeight: 128,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <b>{card.symbol}</b>
              <span>{card.grade} · {card.score}</span>
            </div>
            <div style={{ color: '#9fb0c7', fontSize: 13, marginTop: 4 }}>{card.name}</div>
            <div style={{ marginTop: 8 }}>{card.directionText} · {card.stage}</div>
            <div style={{ marginTop: 6, fontSize: 13, color: '#c5d2e4' }}>{(card.skills || []).join(' / ')}</div>
            <div style={{ marginTop: 6, fontSize: 12, color: '#9fb0c7' }}>
              {card.entryReady ? '入场确认已出现' : '等待入场确认'} · 收盘 {card.close}
            </div>
            {hover === card.symbol ? (
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: '100%',
                  zIndex: 8,
                  marginTop: 6,
                  width: 340,
                  maxWidth: 'min(340px, 80vw)',
                  background: '#0f1726',
                  border: '1px solid #3a4d6b',
                  borderRadius: 8,
                  padding: 10,
                  fontSize: 12,
                  lineHeight: 1.5,
                  boxShadow: '0 10px 24px rgba(0,0,0,.35)',
                }}
              >
                <div><b>入选原因</b></div>
                {(card.reasons || []).map((r, i) => <div key={`${card.symbol}-r-${i}`}>· {r}</div>)}
                {(card.counters || []).length ? <div style={{ marginTop: 6 }}><b>反面证据</b></div> : null}
                {(card.counters || []).map((r, i) => <div key={`${card.symbol}-c-${i}`}>· {r}</div>)}
                {(card.dataNotes || []).length ? <div style={{ marginTop: 6 }}><b>数据说明</b></div> : null}
                {(card.dataNotes || []).map((r, i) => <div key={`${card.symbol}-n-${i}`}>· {r}</div>)}
                <div style={{ marginTop: 6 }}>等待：{card.wait}</div>
                <div>入场参考 {card.entry} · 止损 {card.stop} · 目标 {card.target} · 盈亏比 {card.rr}</div>
                <div>失效：{card.invalidation}</div>
                <div>数据时点：{card.asOf}</div>
              </div>
            ) : null}
          </article>
        ))}
      </div>
      {data && data.available && !cards.length ? <p>今日没有通过筛选规则的卡片。</p> : null}
      {data && data.fundamentals ? <p style={{ color: '#9fb0c7', marginTop: 18 }}>{data.fundamentals.note}</p> : null}
    </main>
  );
}
