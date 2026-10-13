import { HttpError } from './db.js';
// Migrated Typecho VARCHAR widths can be narrower than the new-library defaults.
export async function assertTextColumnLengths(conn, table, records) {
  if (!['cms_contents', 'cms_metas', 'cms_fields'].includes(table))
    throw new Error('unsupported writable table');
  const [columns] = await conn.query(
    "SELECT COLUMN_NAME,CHARACTER_MAXIMUM_LENGTH FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND DATA_TYPE IN ('char','varchar')",
    [table],
  );
  for (const record of records)
    for (const column of columns) {
      const value = record?.[column.COLUMN_NAME],
        limit = Number(column.CHARACTER_MAXIMUM_LENGTH);
      if (typeof value === 'string' && [...value].length > limit)
        throw new HttpError(422, column.COLUMN_NAME + ' 最多 ' + limit + ' 个字符；当前输入已保留');
    }
}
