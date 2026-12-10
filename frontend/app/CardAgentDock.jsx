'use client';

import { useEffect, useState } from 'react';

const TFS = ['15m', '1h', '4h', '1d', '1w'];

export default function CardAgentDock() {
  const [open, setOpen] = useState(false);
  const [tf, setTf] = useState('15m');
  const [cards, setCards] = useState([]);
  const [question, setQuestion] = useState('分析当前卡片的量能、OI、形态和异常');
  const [messages, setMessages] = useState([]);
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState('');

  async function refreshCards() {
    try {
      const res = await fetch(`/api/v1/card-agent/cards?timeframe=${encodeURIComponent(tf)}`, { cache: 'no-store' });
      const json = await res.json();
      setCards(Array.isArray(json.cards) ? json.cards : []);
      setSource(json.dataSource || '');
    } catch (_err) {
      setCards([]);
    }
  }

  useEffect(() => {
    if (!open) return undefined;
    refreshCards();
    const id = setInterval(refreshCards, 15000);
    return () => clearInterval(id);
  }, [open, tf]);

  async function send() {
    if (busy) return;
    setBusy(true);
    const symbols = [...new Set(cards.map((c) => c.symbol).filter(Boolean))];
    setMessages((m) => [...m, { role: 'user', text: `${question}（${tf}，${symbols.length} 个标的）` }]);
    try {
      const res = await fetch('/api/v1/card-agent/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question,
          timeframe: tf,
          symbols,
          cards,
          sessionId: 'dock',
          composer: true,
        }),
      });
      const raw = await res.text();
      let json = null;
      try { json = JSON.parse(raw); } catch (_err) { json = null; }
      const text = json
        ? (json.answer || json.error || '没有返回分析')
        : `分析请求失败（${res.status}）：${raw.slice(0, 180)}`;
      setMessages((m) => [...m, { role: 'agent', text, items: (json && json.items) || [] }]);
    } catch (err) {
      setMessages((m) => [...m, { role: 'agent', text: String(err.message || err) }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        style={{
          position: 'fixed', right: 18, bottom: 18, zIndex: 80,
          border: '1px solid #3a4d6b', background: '#152238', color: '#e8eef7',
          borderRadius: 999, padding: '10px 14px', cursor: 'pointer',
        }}
      >
        {open ? '收起分析' : '卡片分析'}
      </button>
      {open ? (
        <section
          style={{
            position: 'fixed', right: 18, bottom: 64, zIndex: 80, width: 380, maxWidth: 'calc(100vw - 24px)',
            height: 520, maxHeight: 'calc(100vh - 90px)', display: 'flex', flexDirection: 'column',
            background: '#0f1726', color: '#e8eef7', border: '1px solid #2a3b55', borderRadius: 12,
            boxShadow: '0 12px 40px rgba(0,0,0,.35)',
          }}
        >
          <header style={{ padding: '10px 12px', borderBottom: '1px solid #2a3b55' }}>
            <b>卡片分析会话</b>
            <div style={{ fontSize: 12, color: '#9fb0c7', marginTop: 4 }}>
              当前列表 {cards.length} 张{source ? ` · 数据源 ${source}` : ''}
            </div>
            <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
              {TFS.map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => setTf(item)}
                  style={{
                    border: '1px solid #3a4d6b',
                    background: tf === item ? '#2b4c7e' : '#152238',
                    color: '#e8eef7',
                    borderRadius: 6,
                    padding: '2px 8px',
                    cursor: 'pointer',
                  }}
                >
                  {item}
                </button>
              ))}
            </div>
            <div style={{ fontSize: 12, color: '#c5d2e4', marginTop: 8, maxHeight: 48, overflow: 'auto' }}>
              {cards.length ? [...new Set(cards.map((c) => c.symbol))].join(' · ') : '当前没有卡片，可先等雷达刷新'}
            </div>
          </header>
          <div style={{ flex: 1, overflow: 'auto', padding: 12, fontSize: 13, whiteSpace: 'pre-wrap' }}>
            {messages.map((msg, i) => (
              <div key={i} style={{ marginBottom: 10, color: msg.role === 'user' ? '#9fd0ff' : '#e8eef7' }}>
                {msg.text}
              </div>
            ))}
            {!messages.length ? <div style={{ color: '#9fb0c7' }}>打开后可对当前卡片列表按所选周期分析量能、OI、形态和异常。</div> : null}
          </div>
          <div style={{ padding: 10, borderTop: '1px solid #2a3b55', display: 'flex', gap: 8 }}>
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              style={{ flex: 1, background: '#152238', color: '#e8eef7', border: '1px solid #3a4d6b', borderRadius: 6, padding: '6px 8px' }}
            />
            <button type="button" onClick={send} disabled={busy} style={{ border: 0, background: '#3d6cb3', color: '#fff', borderRadius: 6, padding: '6px 10px' }}>
              {busy ? '分析中' : '发送'}
            </button>
          </div>
        </section>
      ) : null}
    </>
  );
}
