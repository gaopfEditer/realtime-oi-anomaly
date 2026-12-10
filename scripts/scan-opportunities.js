'use strict';

const path = require('path');
const { runOpportunityScan, OUT_DIR } = require('../api/src/opportunity-scan');

async function once() {
  const composer = !process.argv.includes('--no-composer');
  const force = process.argv.includes('--force');
  const payload = await runOpportunityScan({ composer, force });
  console.log(JSON.stringify({
    generatedAtHkt: payload.generatedAtHkt,
    scanned: payload.scanned,
    opportunities: payload.opportunities.length,
    watches: payload.watches.length,
    failures: payload.failures.length,
    composer: payload.composer && payload.composer.status,
    report: path.join(OUT_DIR, 'latest.md'),
  }, null, 2));
}

async function loop() {
  const interval = Number(process.env.OPPORTUNITY_SCAN_MS) || 60 * 60 * 1000;
  for (;;) {
    try {
      await once();
    } catch (err) {
      console.error('[scan-opportunities]', err.message);
    }
    await new Promise((r) => setTimeout(r, interval));
  }
}

if (process.argv.includes('--loop')) loop();
else once().catch((err) => {
  console.error(err);
  process.exit(1);
});
