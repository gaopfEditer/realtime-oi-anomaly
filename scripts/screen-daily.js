'use strict';

const { runDailyScreen, POOL_PATH } = require('../api/src/screen-pool');

runDailyScreen({ force: true }).then((pool) => {
  console.log(JSON.stringify({
    date: pool.date,
    generatedAtHkt: pool.generatedAtHkt,
    regime: pool.regime && pool.regime.label,
    cards: pool.cards.length,
    path: POOL_PATH,
  }, null, 2));
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
