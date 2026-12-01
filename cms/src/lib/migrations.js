import { MIGRATIONS } from '../../../scripts/i18n-migrate.js';
export const CMS_SQL = [
  `CREATE TABLE IF NOT EXISTS cms_publication_schedule (cid INT UNSIGNED PRIMARY KEY,due_at INT UNSIGNED NOT NULL,KEY idx_due(due_at,cid)) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cms_working_drafts (cid INT UNSIGNED PRIMARY KEY,base_revision BIGINT UNSIGNED NOT NULL,revision BIGINT UNSIGNED NOT NULL,snapshot LONGTEXT NOT NULL,modified INT UNSIGNED NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS cms_contents (cid INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,title VARCHAR(200) NULL,slug VARCHAR(200) NULL,created INT UNSIGNED NOT NULL DEFAULT 0,modified INT UNSIGNED NOT NULL DEFAULT 0,text LONGTEXT NULL,\`order\` INT NOT NULL DEFAULT 0,authorId INT UNSIGNED NOT NULL DEFAULT 0,template VARCHAR(32) NULL,type VARCHAR(32) NOT NULL DEFAULT 'post',status VARCHAR(32) NOT NULL DEFAULT 'draft',password VARCHAR(64) NULL,commentsNum INT UNSIGNED NOT NULL DEFAULT 0,allowComment CHAR(1) NOT NULL DEFAULT '1',allowPing CHAR(1) NOT NULL DEFAULT '1',allowFeed CHAR(1) NOT NULL DEFAULT '1',parent INT UNSIGNED NOT NULL DEFAULT 0) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS cms_metas (mid INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,name VARCHAR(200) NULL,slug VARCHAR(200) NULL,type VARCHAR(32) NOT NULL,description TEXT NULL,count INT UNSIGNED NOT NULL DEFAULT 0,\`order\` INT NOT NULL DEFAULT 0,parent INT UNSIGNED NOT NULL DEFAULT 0) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS cms_relationships (cid INT UNSIGNED NOT NULL,mid INT UNSIGNED NOT NULL,PRIMARY KEY(cid,mid)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS cms_fields (cid INT UNSIGNED NOT NULL,name VARCHAR(200) NOT NULL,type VARCHAR(16) NOT NULL,str_value LONGTEXT NULL,int_value BIGINT NULL,float_value DOUBLE NULL,PRIMARY KEY(cid,name)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS cms_migrations (version INT PRIMARY KEY,applied_at INT UNSIGNED NOT NULL) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cms_runtime_state (id TINYINT PRIMARY KEY,mode ENUM('maintenance','mirror','importing','authoring') NOT NULL,active_import VARCHAR(80) NULL) ENGINE=InnoDB`,
  `INSERT IGNORE INTO cms_runtime_state(id,mode) VALUES(1,'maintenance')`,
  `CREATE TABLE IF NOT EXISTS cms_content_state (cid INT UNSIGNED PRIMARY KEY,revision BIGINT UNSIGNED NOT NULL,deleted TINYINT NOT NULL DEFAULT 0) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cms_meta_state (mid INT UNSIGNED PRIMARY KEY,revision BIGINT UNSIGNED NOT NULL,deleted TINYINT NOT NULL DEFAULT 0) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cms_content_revisions (revision_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,cid INT UNSIGNED NOT NULL,revision BIGINT UNSIGNED NOT NULL,snapshot LONGTEXT NOT NULL,operation VARCHAR(32) NOT NULL,created_at INT UNSIGNED NOT NULL,UNIQUE KEY(cid,revision)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS cms_change_log (change_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,entity_type VARCHAR(32) NOT NULL,entity_id VARCHAR(80) NOT NULL,operation VARCHAR(32) NOT NULL,payload LONGTEXT NOT NULL,created_at INT UNSIGNED NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS cms_import_runs (package_id VARCHAR(80) PRIMARY KEY,source_identity VARCHAR(200) NOT NULL,status ENUM('running','failed','complete') NOT NULL,receipt LONGTEXT NULL,started_at INT UNSIGNED NOT NULL,completed_at INT UNSIGNED NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS cms_publish_outbox (event_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,idem_key VARCHAR(96) NOT NULL UNIQUE,change_id BIGINT UNSIGNED NOT NULL,status ENUM('pending','sending','accepted','failed') NOT NULL DEFAULT 'pending',lease_owner VARCHAR(64) NULL,lease_until INT UNSIGNED NULL,attempts INT UNSIGNED NOT NULL DEFAULT 0,max_attempts INT UNSIGNED NOT NULL DEFAULT 10,next_retry_at INT UNSIGNED NOT NULL,last_error VARCHAR(500) NULL,created_at INT UNSIGNED NOT NULL,updated_at INT UNSIGNED NOT NULL,KEY idx_pick(status,next_retry_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS cms_media (media_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,sha256 CHAR(64) NOT NULL UNIQUE,url TEXT NOT NULL,mime VARCHAR(80) NOT NULL,width INT UNSIGNED NOT NULL,height INT UNSIGNED NOT NULL,created_at INT UNSIGNED NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS cms_auth_account (id TINYINT PRIMARY KEY,user_handle VARCHAR(80) NOT NULL,password_hash VARCHAR(160) NULL,bootstrap_hash CHAR(64) NULL,bootstrap_expires INT UNSIGNED NULL,initialized TINYINT NOT NULL DEFAULT 0,totp_encrypted TEXT NULL,totp_last_step BIGINT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS cms_auth_credentials (credential_id VARCHAR(1024) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,public_key BLOB NOT NULL,counter BIGINT UNSIGNED NOT NULL,user_handle VARCHAR(80) NOT NULL,label VARCHAR(80) NOT NULL,transports TEXT NOT NULL,device_type VARCHAR(32) NOT NULL,backed_up TINYINT NOT NULL,created_at INT UNSIGNED NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS cms_auth_challenges (flow_hash CHAR(64) PRIMARY KEY,challenge TEXT NOT NULL,kind VARCHAR(32) NOT NULL,context LONGTEXT NOT NULL,expires_at INT UNSIGNED NOT NULL,used TINYINT NOT NULL DEFAULT 0) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS cms_sessions (session_hash CHAR(64) PRIMARY KEY,csrf_token CHAR(64) NOT NULL,scope ENUM('admin','rebind') NOT NULL,created_at INT UNSIGNED NOT NULL,expires_at INT UNSIGNED NOT NULL,absolute_expires INT UNSIGNED NOT NULL,reauth_at INT UNSIGNED NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS cms_recovery_codes (code_hash CHAR(64) PRIMARY KEY,used_at INT UNSIGNED NULL) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cms_rate_limits (key_hash CHAR(64) PRIMARY KEY,window_start INT UNSIGNED NOT NULL,attempts INT UNSIGNED NOT NULL) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS cms_audit_log (audit_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,action VARCHAR(80) NOT NULL,entity_id VARCHAR(100) NULL,created_at INT UNSIGNED NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
];
export async function migrateCms(conn) {
  // DDL is deliberately independent of the data-import transaction. Re-running
  // an incomplete version repeats idempotent CREATEs; it does not promise rollback.
  for (const sql of CMS_SQL) await conn.query(sql);
  const [passwordColumn] = await conn.query("SHOW COLUMNS FROM cms_auth_account LIKE 'password_hash'");
  if (!passwordColumn.length) await conn.query('ALTER TABLE cms_auth_account ADD COLUMN password_hash VARCHAR(160) NULL');
  await conn.query(
    'CREATE TABLE IF NOT EXISTS cms_i18n_migrations(version INT PRIMARY KEY,applied_at INT UNSIGNED NOT NULL) ENGINE=InnoDB',
  );
  for (const m of MIGRATIONS) {
    const [[done]] = await conn.query('SELECT version FROM cms_i18n_migrations WHERE version=?', [
      m.version,
    ]);
    if (done) continue;
    for (const sql of m.statements('cms_')) await conn.query(sql);
    await conn.query(
      'INSERT INTO cms_i18n_migrations(version,applied_at) VALUES(?,UNIX_TIMESTAMP())',
      [m.version],
    );
  }
  await conn.query(
    'INSERT IGNORE INTO cms_migrations(version,applied_at) VALUES(1,UNIX_TIMESTAMP())',
  );
}
