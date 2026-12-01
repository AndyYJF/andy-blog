// One definition feeds the checked-in schemas and runtime validators.
const nullable = (type) => ({ type: [type, 'null'] });
const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const uint = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const hash = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const bit = {
  anyOf: [
    { type: 'boolean' },
    { type: 'integer', enum: [0, 1] },
    { type: 'string', enum: ['0', '1'] },
    { type: 'null' },
  ],
};
const nullableUint = { anyOf: [uint, { type: 'null' }] };
const str = nullable('string');
const row = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  required,
  properties,
  additionalProperties: true,
});

export const rowSchemas = {
  contents: row({
    cid: id,
    type: str,
    title: str,
    slug: str,
    text: str,
    created: nullableUint,
    modified: nullableUint,
    allowComment: bit,
    allowFeed: bit,
    order: nullable('integer'),
    template: str,
    password: str,
    status: str,
  }),
  relations: row({ cid: id, mid: id, name: str, slug: str, type: str, order: nullable('integer') }),
  relationships: row({ cid: id, mid: id }),
  fields: row({
    cid: id,
    name: { type: 'string', minLength: 1 },
    type: { type: 'string' },
    str_value: str,
    int_value: nullable('integer'),
    float_value: nullable('number'),
  }),
  metas: row({
    mid: id,
    name: str,
    slug: str,
    type: str,
    description: str,
    count: nullableUint,
    order: nullable('integer'),
  }),
  sourceState: row({
    // Preserve the legacy pre-insert CID=0 registry row. It has no content
    // identity; content rows and all translation references still require >=1.
    cid: uint,
    source_revision: uint,
    source_hash: { anyOf: [hash, { const: '' }] },
    visibility: { type: 'string' },
    content_type: { type: 'string' },
    saved_at: uint,
  }),
  heads: row({
    cid: id,
    locale: { type: 'string' },
    translation_revision: uint,
    draft_version_id: { anyOf: [id, { type: 'null' }] },
    approved_version_id: { anyOf: [id, { type: 'null' }] },
    publication_state: { enum: ['enabled', 'disabled'] },
    equivalence_state: { enum: ['equivalent', 'not_equivalent'] },
    updated_at: uint,
  }),
  versions: row({
    version_id: id,
    cid: id,
    locale: { type: 'string' },
    translation_revision: uint,
    title: { type: 'string' },
    summary: str,
    body: { type: 'string' },
    source_revision: uint,
    source_hash: hash,
    content_digest: hash,
    glossary_version: { type: 'string' },
    author: { type: 'string' },
    proofread_at: nullable('integer'),
    proofreader: str,
    render_verdict: str,
    render_fingerprint: { anyOf: [hash, { type: 'null' }] },
    verified_at: nullable('integer'),
    created_at: uint,
  }),
  ledger: row({
    cid: id,
    locale: { type: 'string' },
    translation_available_at: nullable('integer'),
    first_published_at: nullable('integer'),
    last_live_version_id: { anyOf: [id, { type: 'null' }] },
    last_live_release: str,
    updated_at: uint,
  }),
};
export const primaryKeys = {
  contents: ['cid'],
  metas: ['mid'],
  fields: ['cid', 'name'],
  relationships: ['cid', 'mid'],
  relations: ['cid', 'mid'],
  sourceState: ['cid'],
  heads: ['cid', 'locale'],
  versions: ['version_id'],
  ledger: ['cid', 'locale'],
  i18n_source_state: ['cid'],
  i18n_translation_head: ['cid', 'locale'],
  i18n_translation_version: ['version_id'],
  i18n_translation_job: ['job_id'],
  i18n_publish_outbox: ['event_id'],
  i18n_publication_ledger: ['cid', 'locale'],
  i18n_migrations: ['version'],
};
export const i18nNames = {
  sourceState: 'i18n_source_state',
  heads: 'i18n_translation_head',
  versions: 'i18n_translation_version',
  ledger: 'i18n_publication_ledger',
};
export const cmsPrivateTables = [
  'runtime_state',
  'content_state',
  'meta_state',
  'content_revisions',
  'working_drafts',
  'publication_schedule',
  'change_log',
  'import_runs',
  'publish_outbox',
  'media',
  'auth_account',
  'auth_credentials',
  'auth_challenges',
  'sessions',
  'recovery_codes',
  'rate_limits',
  'audit_log',
  'migrations',
];
export const snapshotSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'https://andy-y.cn/schemas/cms/build-snapshot-v2',
  type: 'object',
  required: ['schemaVersion', 'snapshotEpoch', 'contents', 'relations', 'fields', 'metas'],
  additionalProperties: false,
  properties: {
    schemaVersion: { const: 2 },
    snapshotEpoch: { ...uint, minimum: 1000000000, maximum: 9999999999 },
    ...Object.fromEntries(
      ['contents', 'relations', 'fields', 'metas'].map((k) => [
        k,
        { type: 'array', items: rowSchemas[k] },
      ]),
    ),
    i18n: {
      type: 'object',
      required: Object.keys(i18nNames),
      additionalProperties: false,
      properties: Object.fromEntries(
        Object.keys(i18nNames).map((k) => [k, { type: 'array', items: rowSchemas[k] }]),
      ),
    },
  },
};
const decimal = { type: 'string', pattern: '^[1-9][0-9]*$' };
export const migrationSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'https://andy-y.cn/schemas/cms/private-migration-v1',
  type: 'object',
  required: [
    'migrationPackageVersion',
    'packageId',
    'createdAt',
    'source',
    'tables',
    'reservedIdentities',
    'assets',
  ],
  additionalProperties: false,
  properties: {
    migrationPackageVersion: { const: 1 },
    packageId: { type: 'string', pattern: '^[a-zA-Z0-9-]{1,80}$' },
    createdAt: { type: 'string', minLength: 20 },
    source: {
      type: 'object',
      required: ['kind', 'identity', 'readMode', 'snapshotEpoch'],
      additionalProperties: false,
      properties: {
        kind: { enum: ['typecho', 'cms'] },
        identity: { type: 'string', minLength: 1 },
        readMode: { enum: ['transaction', 'frozen'] },
        snapshotEpoch: snapshotSchema.properties.snapshotEpoch,
      },
    },
    reservedIdentities: {
      type: 'object',
      required: ['cid', 'mid'],
      additionalProperties: { type: 'array', items: decimal },
    },
    tables: {
      type: 'object',
      required: ['contents', 'metas', 'relationships', 'fields'],
      minProperties: 4,
      propertyNames: { pattern: '^[a-z][a-z0-9_]{0,63}$' },
      additionalProperties: {
        type: 'object',
        required: ['file', 'sha256', 'rowCount', 'primaryKey', 'columns', 'pkRange', 'sequence'],
        additionalProperties: false,
        properties: {
          file: { type: 'string', pattern: '^tables/[a-z][a-z0-9_]*\\.json$' },
          sha256: hash,
          rowCount: uint,
          primaryKey: {
            type: 'array',
            minItems: 1,
            uniqueItems: true,
            items: { type: 'string', pattern: '^[a-zA-Z_][a-zA-Z0-9_]*$' },
          },
          columns: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              required: ['name', 'sqlType', 'nullable', 'default', 'extra'],
              additionalProperties: false,
              properties: {
                name: { type: 'string', pattern: '^[a-zA-Z_][a-zA-Z0-9_]*$' },
                sqlType: { type: 'string', minLength: 1 },
                nullable: { type: 'boolean' },
                default: {},
                extra: { type: 'string' },
                encoding: { const: 'base64' },
                charset: { type: ['string', 'null'] },
                collation: { type: ['string', 'null'] },
              },
            },
          },
          pkRange: {
            type: 'object',
            required: ['first', 'last'],
            additionalProperties: false,
            properties: { first: { type: ['array', 'null'] }, last: { type: ['array', 'null'] } },
          },
          indexes: {
            type: 'array',
            items: {
              type: 'object',
              required: ['name', 'unique', 'columns'],
              additionalProperties: false,
              properties: {
                name: { type: 'string', pattern: '^[a-zA-Z_][a-zA-Z0-9_]*$' },
                unique: { type: 'boolean' },
                columns: {
                  type: 'array',
                  minItems: 1,
                  items: {
                    type: 'object',
                    required: ['name', 'prefixLength', 'order'],
                    additionalProperties: false,
                    properties: {
                      name: { type: 'string' },
                      prefixLength: { type: ['integer', 'null'], minimum: 1 },
                      order: { enum: ['ASC', 'DESC'] },
                    },
                  },
                },
              },
            },
          },
          sequence: {
            anyOf: [
              { type: 'null' },
              {
                type: 'object',
                required: ['column', 'nextId', 'readAt'],
                additionalProperties: false,
                properties: {
                  column: { type: 'string' },
                  nextId: decimal,
                  readAt: { type: 'string', minLength: 20 },
                },
              },
            ],
          },
        },
      },
    },
    assets: {
      type: 'array',
      items: {
        type: 'object',
        required: ['file', 'sha256', 'size', 'legacyPath'],
        additionalProperties: false,
        properties: {
          file: { type: 'string', pattern: '^assets/[a-zA-Z0-9_./-]+$' },
          sha256: hash,
          size: uint,
          legacyPath: { type: 'string', pattern: '^/usr/uploads/' },
        },
      },
    },
  },
};
