import mysql from 'mysql2/promise';
export const PREFIX = 'cms_';
let pool;
export function databaseConfig(env = process.env, stem = 'CMS_DB_') {
  for (const name of ['HOST', 'USER', 'PASSWORD', 'NAME'])
    if (!env[stem + name]) throw new Error(`${stem + name} required`);
  const port = Number(env[stem + 'PORT'] || 3306);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid database port');
  return {
    host: env[stem + 'HOST'],
    port,
    user: env[stem + 'USER'],
    password: env[stem + 'PASSWORD'],
    database: env[stem + 'NAME'],
    charset: 'utf8mb4',
    supportBigNumbers: true,
    bigNumberStrings: true,
    dateStrings: true,
    multipleStatements: false,
  };
}
export function database() {
  return (pool ??= mysql.createPool({ ...databaseConfig(), connectionLimit: 6 }));
}
export async function transaction(db, fn) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}
export function identifier(name) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(name)) throw new Error('invalid SQL identifier');
  return `\`${name}\``;
}
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export async function requireAuthoring(conn, { exclusive = false } = {}) {
  const [[state]] = await conn.query(
    `SELECT mode FROM cms_runtime_state WHERE id=1 FOR ${exclusive ? 'UPDATE' : 'SHARE'}`,
  );
  if (state?.mode !== 'authoring') throw new HttpError(503, '当前库禁止写入（维护或镜像模式）');
}
