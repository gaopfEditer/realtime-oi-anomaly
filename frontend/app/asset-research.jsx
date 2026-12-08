'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  ANOMALY_COLUMNS,
  BOARD_COLUMNS,
  OI_BOARDS,
  OI_KINDS,
  OI_PATH,
  OI_VIEWS,
  TIMEFRAMES,
  VOL_PATH,
  VOL_UNIVERSES,
  VOL_VIEWS,
  cellClass,
  cellText,
  fmtRes,
  num,
  pct,
  sortRows,
} from '../lib/asset-research';

const VOL_CAVEAT_FALLBACK = '样本频率不是期望值，不构成可操作交易建议。';

function Seg({ name, value, options, onChange }) {
  return (
    <div className="ar-seg" role="group" aria-label={name}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={`ar-seg-btn ${o.value === value ? 'on' : ''}`}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function DataTable({ cols, rows, align = [] }) {
  return (
    <div className="ar-table-wrap">
      <table className="ar-table">
        <thead>
          <tr>
            {cols.map((c, i) => (
              <th key={c} className={align[i] === 'end' ? 'num' : undefined}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {!rows || !rows.length ? (
            <tr>
              <td className="ar-empty" colSpan={cols.length}>暂无行</td>
            </tr>
          ) : rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((cell, i) => (
                <td key={i} className={cellClass(cell, align[i] === 'end') || undefined}>
                  {cellText(cell)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SortableTable({ columns, rows, sortKey, sortDir, onSort, emptyColSpan, numeric = [] }) {
  const numericCols = new Set(numeric);
  return (
    <div className="ar-table-wrap">
      <table className="ar-table">
        <thead>
          <tr>
            {columns.map(([key, label], i) => (
              <th
                key={key}
                className={`ar-sortable${numericCols.has(i) ? ' num' : ''}`}
                onClick={() => onSort(key)}
              >
                {label}{sortKey === key ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {!rows.length ? (
            <tr>
              <td className="ar-empty" colSpan={emptyColSpan}>暂无匹配行</td>
            </tr>
          ) : rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((cell, i) => (
                <td key={i} className={cellClass(cell, numericCols.has(i)) || undefined}>{cellText(cell)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function useSnapshot(path, active) {
  const [state, setState] = useState({ status: 'idle', data: null, error: '' });
  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    let skip = false;
    setState((s) => {
      if (s.status === 'ok' || s.status === 'missing') {
        skip = true;
        return s;
      }
      return { status: 'loading', data: s.data, error: '' };
    });
    if (skip) return undefined;
    (async () => {
      try {
        const res = await fetch(path);
        if (res.status === 404) {
          if (!cancelled) setState({ status: 'missing', data: null, error: '' });
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!cancelled) setState({ status: 'ok', data, error: '' });
      } catch (err) {
        if (!cancelled) setState({ status: 'error', data: null, error: err.message || '加载失败' });
      }
    })();
    return () => { cancelled = true; };
  }, [path, active]);
  return state;
}

function VolPane({ data }) {
  const [view, setView] = useState('reversal');
  const [tf, setTf] = useState('1h');
  const [uni, setUni] = useState('crypto');
  const [q, setQ] = useState('');

  const filteredMean = useMemo(() => {
    if (view !== 'majors' && view !== 'crypto') return [];
    const src = view === 'majors' ? (data.major_tf || {}) : (data.crypto_tf || {});
    let rows = (src[tf] || []).slice();
    const query = q.trim().toLowerCase();
    if (query) rows = rows.filter((r) => r.join(' ').toLowerCase().includes(query));
    return rows;
  }, [data, view, tf, q]);

  const sessionRows = (data.session_rows || []).map((r) => [
    r[0], r[1], r[2], r[3], r[4], r[5],
    r[6] === '偏大' ? { text: '偏大', tone: 'warn' } : (r[6] || '—'),
  ]);

  const revMeta = (data.rev && data.rev.meta) || {};
  const revTables = (data.rev && data.rev.tables) || {};
  const block = ((revTables[uni] || {})[tf]) || {};
  const agg = (data.meta && data.meta.agg && data.meta.agg[tf]) || '';

  return (
    <>
      <div className="ar-callout">{data.caveat || VOL_CAVEAT_FALLBACK}</div>
      <p className="ar-hint">
        冻结快照 <code>{data.archive_id || ''}</code>
        {' · 币种 '}{data.captured_at_hkt || ''}
        {' · 主要资产 '}{data.majors_fetched_at_hkt || ''}
        （香港时间）。{data.lookback || ''}。大波：{data.large_bar_def || ''}
      </p>
      <p className="ar-hint">
        梯队：{data.tier_source || ''}
        {data.assignmentMode && !(data.tier_source || '').includes(`assignmentMode=${data.assignmentMode}`)
          ? ` · assignmentMode=${data.assignmentMode}`
          : ''}
        {' · t1='}{data.t1 || ''}
        {' · t2='}{String(data.t2_count ?? '')}
        。缺数：{data.omit || ''}
      </p>
      {data.highlights && data.highlights.length ? (
        <p className="ar-hint">最新会话波动较大：{data.highlights.join('；')}</p>
      ) : null}

      <Seg name="volView" value={view} options={VOL_VIEWS} onChange={setView} />
      {view !== 'session' ? (
        <Seg name="volTf" value={tf} options={TIMEFRAMES} onChange={setTf} />
      ) : null}
      {view === 'reversal' ? (
        <Seg name="volUni" value={uni} options={VOL_UNIVERSES} onChange={setUni} />
      ) : null}

      {view === 'session' ? (
        <DataTable
          cols={['资产', '会话日', '口径', '收盘/最新', '涨跌', '波幅', '相对常态']}
          rows={sessionRows}
          align={['start', 'start', 'start', 'end', 'end', 'end', 'start']}
        />
      ) : null}

      {view === 'majors' || view === 'crypto' ? (
        <>
          <div className="ar-bar">
            <input
              type="search"
              placeholder="筛选标的…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="筛选标的"
              autoComplete="off"
            />
            <span className="ar-info">{filteredMean.length} 行 · {tf}</span>
          </div>
          {agg ? <p className="ar-hint">{agg}</p> : null}
          <DataTable
            cols={view === 'majors'
              ? ['资产', '样本K', '均波幅', '均上冲', '均下探', '|涨跌|均', '大涨后延续', '大跌后延续']
              : ['梯队', '币种', '样本K', '均波幅', '均上冲', '均下探', '|涨跌|均', '大涨后延续', '大跌后延续']}
            rows={filteredMean}
            align={view === 'majors'
              ? ['start', 'end', 'end', 'end', 'end', 'end', 'start', 'start']
              : ['start', 'start', 'end', 'end', 'end', 'end', 'end', 'start', 'start']}
          />
        </>
      ) : null}

      {view === 'reversal' ? (
        <>
          <p className="ar-hint">
            资产池：{uni === 'crypto' ? '一二梯队' : '主要资产'}
            {' · 周期 '}{tf}
            {' · 参与标的 '}{block.n_sym == null ? '—' : String(block.n_sym)}
            。{block.note || ''} {revMeta.ohlc_note || ''}
          </p>
          <p className="ar-hint">
            {revMeta.pnl_sign || ''} 盈亏未计手续费与滑点。反转补算时点：{revMeta.computed_at_hkt || ''}（香港时间）。
          </p>
          <h3 className="ar-h3">延续长度（含触发根）</h3>
          <DataTable
            cols={['方向', '大波n', '止于1根', '恰2根', '3根+']}
            rows={block.cont || []}
            align={['start', 'end', 'end', 'end', 'end']}
          />
          <h3 className="ar-h3">反转进场样本</h3>
          <DataTable
            cols={['进场规则', '触发', 'n', '下一根胜率', '下一根均盈亏', '触及失效', '再下一根胜率', '再下一根均盈亏', '备注']}
            rows={block.rev || []}
            align={['start', 'start', 'end', 'end', 'end', 'end', 'end', 'end', 'start']}
          />
          {revMeta.setups ? (
            <>
              <h3 className="ar-h3">进场定义</h3>
              <ul className="ar-ul">
                {Object.keys(revMeta.setups).map((k) => (
                  <li key={k}><strong>{k}</strong>：{revMeta.setups[k]}</li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function OiPane({ data, sortKey, sortDir, onSort }) {
  const [view, setView] = useState('anomalies');
  const [boardSet, setBoardSet] = useState('afternoon_1h');
  const [kind, setKind] = useState('all');
  const [q, setQ] = useState('');

  const kou = data['口径'] || {};
  const aft = (data.captures && data.captures.afternoon_smart_boards) || {};
  const live = (data.captures && data.captures.live_api) || {};
  const query = q.trim().toLowerCase();

  const anomalies = useMemo(() => {
    let rows = (data.anomalies || []).slice();
    if (kind !== 'all') rows = rows.filter((r) => String(r.eventKind || '') === kind);
    if (query) {
      rows = rows.filter((r) => (
        `${r.symbol || ''} ${r.eventLabel || ''} ${r.lastLine || ''}`.toLowerCase().includes(query)
      ));
    }
    return sortRows(rows, sortKey, sortDir);
  }, [data, kind, query, sortKey, sortDir]);

  const boards = useMemo(() => {
    let rows = (((data.board_rows || {})[boardSet]) || []).slice();
    if (query) {
      rows = rows.filter((r) => (
        `${r.symbol || ''} ${r.boardTitle || ''} ${r.boardKey || ''}`.toLowerCase().includes(query)
      ));
    }
    const key = sortKey === 'ts' ? 'strength' : sortKey;
    return sortRows(rows, key, sortDir);
  }, [data, boardSet, query, sortKey, sortDir]);

  const anomalyCells = anomalies.map((r) => [
    r.timeLabel || '',
    r.symbol || '',
    r.eventLabel || r.event || '',
    r.eventKind || '',
    r.side || '',
    r.window || '',
    r.pricePct != null ? pct(r.pricePct) : '',
    r.oiDeltaPct != null ? pct(r.oiDeltaPct) : '',
    r.oiDeltaAbsDisplay || '',
    r.lastLine || '',
  ]);

  const boardCells = boards.map((r) => [
    num(r.rank),
    r.symbol || '',
    r.boardTitle || r.boardKey || '',
    r.window || '',
    r.display || num(r.value),
    r.auxDisplay || '',
    num(r.strength),
    r.pct != null ? pct(r.pct) : '',
    fmtRes(r.resonance),
    r.side || '',
  ]);

  const liveSource = ((live.config || {}).dataSource) || ((live.anomalies_meta || {}).dataSource) || '';

  return (
    <>
      <div className="ar-callout">{data.caveat || ''}</div>
      <p className="ar-hint">
        口径：{kou.repo || ''}
        {' · '}{kou.market || ''}
        {' · 异动类型 '}{(kou.anomaly_types || []).join('/')}
        {' · 山寨主池 '}{kou.alt_main_pool || ''}
        {' · '}{kou.watchlist_api || ''}
      </p>
      <p className="ar-hint">
        下午热榜快照：{aft.file_mtime_hkt || ''}（香港时间）· {String(aft.row_count || 0)} 行。{aft.note || ''}
      </p>
      <p className="ar-hint">
        Live API 补拉：{live.captured_at_hkt || ''}（香港时间）
        {' · anomalies '}{String(live.anomalies_count || 0)}
        {' · oi-moves '}{String(live.oi_moves_count || 0)}
        {' · watchlist '}{live.watchlist || ''}
        {' · dataSource='}{liveSource}
      </p>
      {data.anomaly_kind_counts ? (
        <p className="ar-hint">异动 kind 计数：{JSON.stringify(data.anomaly_kind_counts)}</p>
      ) : null}
      {data.notes && data.notes.length ? (
        <ul className="ar-ul">
          {data.notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      ) : null}

      <Seg name="oiView" value={view} options={OI_VIEWS} onChange={setView} />
      {view === 'boards' ? (
        <Seg name="oiBoard" value={boardSet} options={OI_BOARDS} onChange={setBoardSet} />
      ) : (
        <Seg name="oiKind" value={kind} options={OI_KINDS} onChange={setKind} />
      )}

      <div className="ar-bar">
        <input
          type="search"
          placeholder="筛选 symbol / 标题 / 板…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="筛选 OI 异动"
          autoComplete="off"
        />
        <span className="ar-info">
          {view === 'anomalies'
            ? `${anomalies.length} / ${(data.anomalies || []).length} 条`
            : `${boards.length} 行`}
        </span>
      </div>

      {view === 'anomalies' ? (
        <>
          <p className="ar-hint">点击表头排序。当前按 <code>{sortKey}</code> {sortDir}。</p>
          <SortableTable
            columns={ANOMALY_COLUMNS}
            rows={anomalyCells}
            sortKey={sortKey}
            sortDir={sortDir}
            onSort={onSort}
            emptyColSpan={10}
            numeric={[6, 7, 8]}
          />
        </>
      ) : (
        <>
          <p className="ar-hint">点击表头排序。当前板：{boardSet}。</p>
          <SortableTable
            columns={BOARD_COLUMNS}
            rows={boardCells}
            sortKey={sortKey === 'ts' ? 'strength' : sortKey}
            sortDir={sortDir}
            onSort={onSort}
            emptyColSpan={10}
            numeric={[0, 4, 5, 6, 7]}
          />
        </>
      )}
    </>
  );
}

function Status({ status, error, path }) {
  if (status === 'loading' || status === 'idle') return <div className="ar-status">加载中…</div>;
  if (status === 'error') return <div className="err">{error}</div>;
  if (status === 'missing') return <div className="ar-status">尚无 <code>{path}</code>。</div>;
  return <div className="ar-status">（空）</div>;
}

export default function AssetResearchView({ pane, onPane }) {
  const active = pane === 'oi' ? 'oi' : 'vol';
  const vol = useSnapshot(VOL_PATH, active === 'vol');
  const oi = useSnapshot(OI_PATH, active === 'oi');
  const [oiSort, setOiSort] = useState('ts');
  const [oiSortDir, setOiSortDir] = useState('desc');

  function onSort(key) {
    if (oiSort === key) setOiSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setOiSort(key);
      setOiSortDir('desc');
    }
  }

  return (
    <div className="simple-main ar-page">
      <div className="ar-subtabs" role="tablist" aria-label="资产研究">
        <button
          type="button"
          role="tab"
          className={active === 'vol' ? 'on' : ''}
          aria-selected={active === 'vol'}
          onClick={() => onPane('vol')}
        >
          大涨大跌
        </button>
        <button
          type="button"
          role="tab"
          className={active === 'oi' ? 'on' : ''}
          aria-selected={active === 'oi'}
          onClick={() => onPane('oi')}
        >
          小币种 OI 异动
        </button>
      </div>

      {active === 'vol' ? (
        <section>
          <h2 className="ar-title">大涨大跌 · 波动与反转样本</h2>
          <p className="ar-hint">
            冻结快照 <code>2026-12-07-1032</code>，数据文件 <code>data/asset-research/vol-2026-12-07-1032.json</code>。
            频次不是期望、不是交易建议。自 task-os <code>5f5f49c</code> 原样迁入，未重算。
          </p>
          {vol.status === 'ok' && vol.data ? <VolPane data={vol.data} /> : <Status status={vol.status} error={vol.error} path={VOL_PATH} />}
        </section>
      ) : (
        <section>
          <h2 className="ar-title">小币种 OI 异动</h2>
          <p className="ar-hint">
            EzRadar / realtime-oi-anomaly 研究数据：下午热榜 + 本机补拉的异动流。文件 <code>data/asset-research/oi-anomaly.json</code>。
            OI 单独不给方向；快照注明线上观察池 API 当时仍 404。自 task-os <code>5f5f49c</code> 原样迁入，未重算。
          </p>
          {oi.status === 'ok' && oi.data ? (
            <OiPane data={oi.data} sortKey={oiSort} sortDir={oiSortDir} onSort={onSort} />
          ) : <Status status={oi.status} error={oi.error} path={OI_PATH} />}
        </section>
      )}
    </div>
  );
}
