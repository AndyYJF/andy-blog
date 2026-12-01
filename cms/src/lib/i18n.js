import { transaction, requireAuthoring, HttpError } from './db.js';
import { numericId, revisionMatches, recordChange, isPublic } from './content.js';
import {
  contentDigest,
  publishIdemKey,
  translateIdemKey,
} from '../../../scripts/lib/i18n-store.js';
const localeOnly = (locale) => {
  if (locale !== 'en') throw new HttpError(400, '当前只启用 en');
  return locale;
};
async function locked(conn, cid, locale, expectedRevision) {
  const [[source]] = await conn.query(
    'SELECT * FROM cms_i18n_source_state WHERE cid=? FOR UPDATE',
    [cid],
  );
  const [[head]] = await conn.query(
    'SELECT * FROM cms_i18n_translation_head WHERE cid=? AND locale=? FOR UPDATE',
    [cid, locale],
  );
  if (!source) throw new HttpError(404, '源状态不存在');
  if (head) revisionMatches(head.translation_revision, expectedRevision);
  else if (String(expectedRevision) !== '0') throw new HttpError(409, '译文 head 已变化');
  return { source, head };
}
export async function translationState(conn, cid, locale = 'en') {
  cid = numericId(cid);
  localeOnly(locale);
  const [[source]] = await conn.query('SELECT * FROM cms_i18n_source_state WHERE cid=?', [cid]);
  const [[head]] = await conn.query(
    'SELECT * FROM cms_i18n_translation_head WHERE cid=? AND locale=?',
    [cid, locale],
  );
  const [versions] = await conn.query(
    'SELECT * FROM cms_i18n_translation_version WHERE cid=? AND locale=? ORDER BY version_id DESC',
    [cid, locale],
  );
  const [jobs] = await conn.query(
    'SELECT * FROM cms_i18n_translation_job WHERE cid=? AND locale=? ORDER BY job_id DESC LIMIT 20',
    [cid, locale],
  );
  const [outbox] = await conn.query('SELECT event_id,version_id,status,attempts,release_id,updated_at FROM cms_i18n_publish_outbox WHERE cid=? AND locale=? ORDER BY event_id DESC LIMIT 20', [cid,locale]);
  const [[ledger]] = await conn.query('SELECT * FROM cms_i18n_publication_ledger WHERE cid=? AND locale=?', [cid,locale]);
  return { source: source || null, head: head || null, versions, jobs, outbox, ledger: ledger || null };
}
export async function saveTranslation(
  db,
  { cid, locale = 'en', expectedRevision, expectedSourceRevision, title, summary = '', body },
) {
  cid = numericId(cid);
  localeOnly(locale);
  for (const [key, v] of Object.entries({ title, summary, body }))
    if (
      typeof v !== 'string' ||
      v.includes('\0') ||
      v.length > (key === 'body' ? 1048576 : key === 'summary' ? 10000 : 200)
    )
      throw new HttpError(400, '译文文本无效或超长');
  return transaction(db, async (conn) => {
    await requireAuthoring(conn);
    const { source, head } = await locked(conn, cid, locale, expectedRevision);
    revisionMatches(source.source_revision, expectedSourceRevision);
    const revision = Number(head?.translation_revision || 0) + 1,
      digest = contentDigest(title, summary, body);
    const [ins] = await conn.query(
      "INSERT INTO cms_i18n_translation_version(cid,locale,translation_revision,title,summary,body,source_revision,source_hash,content_digest,author,created_at) VALUES(?,?,?,?,?,?,?,?,?,'human:admin',UNIX_TIMESTAMP())",
      [
        cid,
        locale,
        revision,
        title,
        summary,
        body,
        source.source_revision,
        source.source_hash,
        digest,
      ],
    );
    await conn.query(
      'INSERT INTO cms_i18n_translation_head(cid,locale,translation_revision,draft_version_id,updated_at) VALUES(?,?,?,?,UNIX_TIMESTAMP()) ON DUPLICATE KEY UPDATE translation_revision=VALUES(translation_revision),draft_version_id=VALUES(draft_version_id),updated_at=VALUES(updated_at)',
      [cid, locale, revision, ins.insertId],
    );
    return { versionId: String(ins.insertId), revision: String(revision), digest };
  });
}
async function enqueueApproved(conn, cid, locale, versionId) {
  await conn.query(
    "INSERT INTO cms_i18n_publish_outbox(idem_key,cid,locale,version_id,status,next_retry_at,created_at,updated_at) VALUES(?,?,?,?,'pending',UNIX_TIMESTAMP(),UNIX_TIMESTAMP(),UNIX_TIMESTAMP()) ON DUPLICATE KEY UPDATE status=IF(status IN ('cancelled','superseded'),'pending',status),next_retry_at=UNIX_TIMESTAMP(),updated_at=UNIX_TIMESTAMP()",
    [publishIdemKey(cid, locale, versionId), cid, locale, versionId],
  );
}
export async function approveTranslation(
  db,
  { cid, locale = 'en', expectedRevision, versionId, digest },
) {
  cid = numericId(cid);
  localeOnly(locale);
  if (!/^[1-9]\d*$/.test(String(versionId)) || !/^[a-f0-9]{64}$/.test(digest))
    throw new HttpError(400, '版本/digest 无效');
  return transaction(db, async (conn) => {
    await requireAuthoring(conn);
    const { head } = await locked(conn, cid, locale, expectedRevision);
    if (!head) throw new HttpError(404, 'head 不存在');
    const [[version]] = await conn.query(
      'SELECT * FROM cms_i18n_translation_version WHERE version_id=? AND cid=? AND locale=? FOR UPDATE',
      [String(versionId), cid, locale],
    );
    if (
      !version ||
      version.content_digest !== digest ||
      contentDigest(version.title, version.summary ?? '', version.body) !== digest
    )
      throw new HttpError(409, '译文 digest 不匹配');
    const revision = Number(head.translation_revision) + 1;
    await conn.query(
      'UPDATE cms_i18n_translation_head SET approved_version_id=?,translation_revision=?,updated_at=UNIX_TIMESTAMP() WHERE cid=? AND locale=?',
      [versionId, revision, cid, locale],
    );
    await conn.query(
      "UPDATE cms_i18n_translation_version SET proofread_at=UNIX_TIMESTAMP(),proofreader='human:admin' WHERE version_id=?",
      [versionId],
    );
    if (head.publication_state === 'enabled') await enqueueApproved(conn, cid, locale, versionId);
    await conn.query(
      'INSERT INTO cms_i18n_publication_ledger(cid,locale,translation_available_at,updated_at) VALUES(?,?,UNIX_TIMESTAMP(),UNIX_TIMESTAMP()) ON DUPLICATE KEY UPDATE translation_available_at=COALESCE(translation_available_at,VALUES(translation_available_at)),updated_at=VALUES(updated_at)',
      [cid, locale],
    );
    await recordChange(
      conn,
      'translation',
      `${cid}:${locale}`,
      'approve',
      { versionId: String(versionId), digest, revision },
      false,
    );
    return { versionId: String(versionId), revision: String(revision) };
  });
}
export async function setTranslationState(
  db,
  { cid, locale = 'en', expectedRevision, publicationState, equivalenceState },
) {
  cid = numericId(cid);
  localeOnly(locale);
  if (
    (publicationState !== undefined && !['enabled', 'disabled'].includes(publicationState)) ||
    (equivalenceState !== undefined && !['equivalent', 'not_equivalent'].includes(equivalenceState))
  )
    throw new HttpError(400, '无效译文状态');
  return transaction(db, async (conn) => {
    await requireAuthoring(conn);
    const { source, head } = await locked(conn, cid, locale, expectedRevision);
    if (!head) throw new HttpError(404, 'head 不存在');
    const state = publicationState ?? head.publication_state,
      equivalence = equivalenceState ?? head.equivalence_state,
      revision = Number(head.translation_revision) + 1;
    await conn.query(
      'UPDATE cms_i18n_translation_head SET publication_state=?,equivalence_state=?,translation_revision=?,updated_at=UNIX_TIMESTAMP() WHERE cid=? AND locale=?',
      [state, equivalence, revision, cid, locale],
    );
    if (state === 'disabled') {
      await conn.query(
        "UPDATE cms_i18n_translation_job SET status='cancelled',lease_owner=NULL,lease_until=NULL,updated_at=UNIX_TIMESTAMP() WHERE cid=? AND locale=? AND status IN ('queued','leased','failed')",
        [cid, locale],
      );
      await conn.query(
        "UPDATE cms_i18n_publish_outbox SET status='cancelled',updated_at=UNIX_TIMESTAMP() WHERE cid=? AND locale=? AND status IN ('pending','accepted','needs_fix')",
        [cid, locale],
      );
    } else if (head.approved_version_id)
      await enqueueApproved(conn, cid, locale, head.approved_version_id);
    else {
      const [[row]] = await conn.query('SELECT * FROM cms_contents WHERE cid=?', [cid]);
      if (isPublic(row))
        await conn.query(
          "INSERT INTO cms_i18n_translation_job(idem_key,cid,locale,expected_source_revision,expected_source_hash,next_run_at,created_at,updated_at) VALUES(?,?,?,?,?,UNIX_TIMESTAMP(),UNIX_TIMESTAMP(),UNIX_TIMESTAMP()) ON DUPLICATE KEY UPDATE status=IF(status IN ('cancelled','superseded','failed'),'queued',status),lease_owner=NULL,lease_until=NULL,next_run_at=UNIX_TIMESTAMP()",
          [
            translateIdemKey(cid, locale, source.source_revision),
            cid,
            locale,
            source.source_revision,
            source.source_hash,
          ],
        );
    }
    const changeId = await recordChange(
      conn,
      'translation',
      `${cid}:${locale}`,
      'state',
      { publicationState: state, equivalenceState: equivalence, revision },
      true,
    );
    return { revision: String(revision), changeId };
  });
}
export async function retryTranslation(db, jobId) {
  if (!/^[1-9]\d*$/.test(String(jobId))) throw new HttpError(400, 'job ID 无效');
  return transaction(db, async (conn) => {
    await requireAuthoring(conn);
    const [[job]] = await conn.query(
      'SELECT * FROM cms_i18n_translation_job WHERE job_id=? FOR UPDATE',
      [jobId],
    );
    if (!job) throw new HttpError(404, '任务不存在');
    const [[source]] = await conn.query('SELECT * FROM cms_i18n_source_state WHERE cid=?', [
      job.cid,
    ]);
    if (
      String(source?.source_revision) !== String(job.expected_source_revision) ||
      source?.source_hash !== job.expected_source_hash
    )
      throw new HttpError(409, '旧源任务不能重试；请为当前版本重新调度');
    const [r] = await conn.query(
      "UPDATE cms_i18n_translation_job SET status='queued',attempts=0,lease_owner=NULL,lease_until=NULL,next_run_at=UNIX_TIMESTAMP(),updated_at=UNIX_TIMESTAMP() WHERE job_id=? AND status IN ('failed','superseded','cancelled')",
      [jobId],
    );
    return { changed: r.affectedRows === 1 };
  });
}
