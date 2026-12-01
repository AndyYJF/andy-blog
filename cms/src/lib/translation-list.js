import { HttpError } from './db.js';

const filters = {
  all: '1=1',
  review: 'needsReview',
  failed: 'translationFailed',
  pending: 'awaitingLive',
  outdated: 'liveOutdated',
};

export async function listTranslations(db, { filter = 'all', beforeCid } = {}) {
  if (!Object.hasOwn(filters, filter)) throw new HttpError(400, '无效译文筛选');
  const params = [];
  if (beforeCid !== undefined) {
    if (!/^[1-9]\d*$/.test(beforeCid) || !Number.isSafeInteger(Number(beforeCid)))
      throw new HttpError(400, '分页游标无效');
    params.push(Number(beforeCid));
  }
  const [rows] = await db.query(`
    SELECT * FROM (
      SELECT c.cid, c.title, c.type, s.source_revision sourceRevision,
        h.draft_version_id draftVersion, h.approved_version_id approvedVersion,
        l.last_live_version_id liveVersion, l.last_live_release lastLiveRelease,
        COALESCE(h.publication_state, 'enabled') publicationState,
        j.status jobStatus, o.status publishStatus,
        (h.publication_state='enabled' AND h.draft_version_id IS NOT NULL
          AND NOT (h.draft_version_id <=> h.approved_version_id)) needsReview,
        (COALESCE(h.publication_state,'enabled')='enabled'
          AND (j.status='failed' OR (j.status='queued' AND j.last_error IS NOT NULL))) translationFailed,
        (h.publication_state='enabled' AND h.approved_version_id IS NOT NULL
          AND (NOT (h.approved_version_id <=> l.last_live_version_id) OR o.status IN ('pending','accepted'))
          AND COALESCE(o.status,'pending') NOT IN ('needs_fix','cancelled','superseded')) awaitingLive,
        (h.publication_state='enabled' AND live.version_id IS NOT NULL
          AND CASE WHEN COALESCE(live.source_hash,'')<>'' AND COALESCE(s.source_hash,'')<>''
                   THEN live.source_hash<>s.source_hash ELSE live.source_revision<s.source_revision END) liveOutdated
      FROM cms_contents c
      LEFT JOIN cms_i18n_source_state s ON s.cid=c.cid
      LEFT JOIN cms_i18n_translation_head h ON h.cid=c.cid AND h.locale='en'
      LEFT JOIN cms_i18n_publication_ledger l ON l.cid=c.cid AND l.locale='en'
      LEFT JOIN cms_i18n_translation_version live ON live.version_id=l.last_live_version_id
      LEFT JOIN cms_i18n_translation_job j ON j.idem_key=CONCAT('translate:',c.cid,':en:',s.source_revision)
        AND j.expected_source_hash=s.source_hash
      LEFT JOIN cms_i18n_publish_outbox o ON o.idem_key=CONCAT('publish:',c.cid,':en:',h.approved_version_id)
      WHERE c.type IN ('post','page') AND c.status='publish' AND c.created<=UNIX_TIMESTAMP()
        AND COALESCE(c.password,'')='' AND NOT EXISTS (
          SELECT 1 FROM cms_fields k WHERE k.cid=c.cid AND k.name='content_kind' AND TRIM(k.str_value)='moment'
        ) ${params.length ? 'AND c.cid<?' : ''}
    ) entries WHERE ${filters[filter]} ORDER BY cid DESC LIMIT 41`, params);
  const items = rows.slice(0, 40);
  return { items, nextCursor: rows.length > items.length ? items.at(-1).cid : null };
}
