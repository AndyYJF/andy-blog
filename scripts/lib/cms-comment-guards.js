import { identifier } from '../../cms/src/lib/db.js';
export const COMMENT_POLICY = 'frozen-legacy-comments';
export const COMMENT_GUARD_SQL =
  "SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO=1644, MESSAGE_TEXT='TYPECHO_COMMENTS_READ_ONLY_AFTER_ASTRO_CUTOVER'";
export function classifyCommentGuards(triggers, prefix) {
  const groups = new Map();
  for (const trigger of triggers) {
    const table = trigger.EVENT_OBJECT_TABLE;
    if (table !== prefix + 'comments')
      throw new Error('source triggers require an explicit inventory/mapping before migration');
    const sql = String(trigger.ACTION_STATEMENT).trim().replace(/;\s*$/, '').replace(/\s+/g, ' ');
    if (
      trigger.ACTION_TIMING !== 'BEFORE' ||
      !['INSERT', 'UPDATE', 'DELETE'].includes(trigger.EVENT_MANIPULATION) ||
      !/^SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO\s*=\s*1644,\s*MESSAGE_TEXT\s*=\s*'TYPECHO_COMMENTS_READ_ONLY_AFTER_ASTRO_CUTOVER'$/i.test(
        sql,
      )
    )
      throw new Error('unrecognized legacy comment trigger');
    const events = groups.get(table) || new Set();
    if (events.has(trigger.EVENT_MANIPULATION)) throw new Error('duplicate legacy comment guard');
    events.add(trigger.EVENT_MANIPULATION);
    groups.set(table, events);
  }
  for (const events of groups.values())
    if (events.size !== 3) throw new Error('incomplete legacy comment guards');
  return groups.has(prefix + 'comments') ? COMMENT_POLICY : undefined;
}
export async function readCommentPolicy(conn, prefix) {
  const [triggers] = await conn.query(
    'SELECT TRIGGER_NAME,EVENT_OBJECT_TABLE,ACTION_TIMING,EVENT_MANIPULATION,ACTION_STATEMENT FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE()',
  );
  return classifyCommentGuards(triggers, prefix);
}
export async function createCommentGuards(conn, table, token) {
  for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
    const name = 'cms_comment_guard_' + token + '_' + event.toLowerCase();
    await conn.query(
      'CREATE TRIGGER ' +
        identifier(name) +
        ' BEFORE ' +
        event +
        ' ON ' +
        identifier(table) +
        ' FOR EACH ROW ' +
        COMMENT_GUARD_SQL,
    );
  }
}
