import { database, HttpError } from '../src/lib/db.js';
import { dispatchPublish, dispatchTranslationPublish, reconcileTranslationPublishes, publishConfig } from '../src/lib/outbox.js';

const db = database();
const watch = process.argv.includes('--watch');

async function drain(dispatch, config) {
  for (let i = 0; i < 20; i++) {
    const result = await dispatch(db, config);
    if (!result.sent) return;
    console.log(JSON.stringify(result));
  }
}

let nextReconcile = 0;
async function publishTranslations(config) {
  if (Date.now() >= nextReconcile) {
    await reconcileTranslationPublishes(db);
    nextReconcile = Date.now() + 600_000;
  }
  await drain(dispatchTranslationPublish, config);
}

try {
  const config = await publishConfig();
  do {
    const results = await Promise.allSettled([drain(dispatchPublish, config), publishTranslations(config)]);
    for (const result of results) {
      if (result.status === 'fulfilled') continue;
      const error = result.reason;
      if (!watch) throw error;
      if (!(error instanceof HttpError && error.status === 503)) console.error('Publish queue:', error.message);
    }
    if (watch) await new Promise((resolve) => setTimeout(resolve, 5000));
  } while (watch);
} finally {
  await db.end();
}
