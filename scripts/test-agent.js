'use strict';

const assert = require('assert');
const {
  buildWeekly,
  gradeFromScore,
  assetNews,
  parseFeed,
} = require('../api/src/agent');

function plan(name) {
  console.log(`- ${name}`);
}

// ---- parseFeed: CDATA 与 Atom link ----
plan('RSS 解析：CDATA 标题/链接不被 HTML 清洗吞掉');
{
  const rss = `<rss><channel>
    <item>
      <title><![CDATA[Nvidia and Fed lift <b>tech</b> stocks]]></title>
      <link><![CDATA[https://example.com/a?x=1&y=2]]></link>
      <pubDate>Wed, 09 Dec 2026 10:00:00 GMT</pubDate>
      <description><![CDATA[Gold and Bitcoin also moved.]]></description>
    </item>
  </channel></rss>`;
  const items = parseFeed(rss, { id: 'test', name: 'Test' });
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].title, 'Nvidia and Fed lift tech stocks');
  assert.strictEqual(items[0].url, 'https://example.com/a?x=1&y=2');
  assert.strictEqual(items[0].domain, 'example.com');
  assert.deepStrictEqual(items[0].tags.sort(), ['BTC', 'GLD', 'MACRO', 'NVDA', 'QQQ']);
}

plan('Atom 解析：link href 回退');
{
  const atom = `<feed><entry>
    <title>Ethereum upgrade ships</title>
    <link href="https://example.org/eth" />
    <updated>2026-12-09T09:00:00Z</updated>
  </entry></feed>`;
  const items = parseFeed(atom, { id: 'atom', name: 'Atom' });
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].url, 'https://example.org/eth');
  assert.deepStrictEqual(items[0].tags, ['ETH']);
}

// ---- buildWeekly: 只使用完整周 ----
plan('周线结构：排除当前未完成周，使用上一完整周');
{
  const rows = [];
  let d = new Date(Date.UTC(2026, 0, 5)); // Monday
  let close = 100;
  let tradingDays = 0;
  while (tradingDays < 102) { // 20 full weeks + Mon/Tue partial week
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) {
      close *= 1.004;
      rows.push({
        date: d.toISOString().slice(0, 10),
        o: close / 1.002,
        h: close * 1.005,
        l: close * 0.995,
        c: close,
        v: 1000,
      });
      tradingDays += 1;
    }
    d = new Date(d.valueOf() + 24 * 3600 * 1000);
  }
  const weekly = buildWeekly(rows);
  assert.strictEqual(weekly.status, 'ok');
  assert.strictEqual(weekly.trend, 'up');
  assert.strictEqual(weekly.weekEnd, '2026-05-22');
  assert.strictEqual(weekly.currentWeek.partial, true);
  assert.ok(weekly.close < weekly.currentWeek.close);
}

plan('周线结构：样本不足返回 thin');
{
  const rows = Array.from({ length: 40 }, (_, i) => ({
    date: `2026-01-${String(i + 1).padStart(2, '0')}`,
    c: 100 + i,
  }));
  assert.strictEqual(buildWeekly(rows).status, 'thin');
  assert.strictEqual(buildWeekly([]).status, 'thin');
}

// ---- assetNews: 缺失不等于零 ----
plan('新闻信息：源缺失不计 0 分；72 小时外不计加分');
{
  assert.deepStrictEqual(assetNews('QQQ', null), {
    available: false, status: 'missing', score: null, count: 0, freshCount: 0, items: [],
  });

  const base = { tags: ['QQQ'], ageH: 6, verification: 'single', verificationLabel: '单一来源，未核验' };
  const one = assetNews('QQQ', { status: 'ok', items: [base] });
  assert.strictEqual(one.available, true);
  assert.strictEqual(one.freshCount, 1);
  assert.strictEqual(one.score, 0.45);

  const multi = assetNews('QQQ', { status: 'ok', items: [{ ...base, verification: 'multi_domain' }] });
  assert.strictEqual(multi.score, 0.8);

  const stale = assetNews('QQQ', { status: 'ok', items: [{ ...base, ageH: 100 }] });
  assert.strictEqual(stale.freshCount, 0);
  assert.strictEqual(stale.score, 0);
}

// ---- gradeFromScore: 硬阈值 ----
plan('评级阈值：A/B/C/D 边界');
{
  assert.strictEqual(gradeFromScore(0.74), 'A');
  assert.strictEqual(gradeFromScore(0.739), 'B');
  assert.strictEqual(gradeFromScore(0.6), 'B');
  assert.strictEqual(gradeFromScore(0.44), 'C');
  assert.strictEqual(gradeFromScore(0.439), 'D');
}

console.log('agent tests passed');
