import { database } from '../src/lib/db.js';
import { dispatchPublish, publishConfig } from '../src/lib/outbox.js';
import { HttpError } from '../src/lib/db.js';
const db = database(),
  watch = process.argv.includes('--watch');
try {
  const config = await publishConfig();
  do {
    try {
      for (let i = 0; i < 20; i++) {
        const result = await dispatchPublish(db, config);
        if (!result.sent) break;
        console.log(JSON.stringify(result));
      }
    } catch (e) {
      if (!watch || !(e instanceof HttpError && e.status === 503)) throw e;
    }
    if (watch) await new Promise((r) => setTimeout(r, 5000));
  } while (watch);
} finally {
  await db.end();
}
