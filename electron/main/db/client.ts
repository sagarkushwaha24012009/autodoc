import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { eq } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { BetterSQLiteSession } from 'drizzle-orm/better-sqlite3/session';
import { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core/db';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core/dialect';
import { createTableRelationsHelpers, extractTablesRelationalConfig } from 'drizzle-orm/relations';
import * as schema from './schema';
import {
  DEFAULT_MODELS,
  DEFAULT_PROMPT_TEMPLATES,
  DEFAULT_PROVIDERS_CATALOG,
  createDefaultSettings,
} from '@shared/defaults';

export interface DbContext {
  sqlite: DatabaseSync;
  db: BetterSQLite3Database<typeof schema>;
  close: () => void;
}

function normalizeSqlParams(params: unknown[]): SQLInputValue[] {
  return params.map((p) => {
    if (p === undefined || p === null) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (typeof p === 'number' || typeof p === 'string' || typeof p === 'bigint' || p instanceof Uint8Array) {
      return p;
    }
    return String(p);
  });
}

function createNodeSqliteDrizzleAdapter(sqlite: DatabaseSync) {
  return {
    prepare(sqlText: string) {
      const stmt = sqlite.prepare(sqlText);
      const runStmt = (arrayMode: boolean) => {
        stmt.setReturnArrays(arrayMode);
        return stmt;
      };
      return {
        run: (...params: unknown[]) => stmt.run(...normalizeSqlParams(params)),
        all: (...params: unknown[]) => {
          stmt.setReturnArrays(false);
          return stmt.all(...normalizeSqlParams(params));
        },
        get: (...params: unknown[]) => {
          stmt.setReturnArrays(false);
          return stmt.get(...normalizeSqlParams(params));
        },
        raw: (isRaw = true) => ({
          all: (...params: unknown[]) => runStmt(isRaw).all(...normalizeSqlParams(params)),
          get: (...params: unknown[]) => runStmt(isRaw).get(...normalizeSqlParams(params)),
        }),
      };
    },
    transaction(fn: (arg: unknown) => unknown) {
      const runTx = (mode: string) => (arg: unknown) => {
        sqlite.exec(`BEGIN ${mode}`);
        try {
          const out = fn(arg);
          sqlite.exec('COMMIT');
          return out;
        } catch (err) {
          sqlite.exec('ROLLBACK');
          throw err;
        }
      };
      return {
        deferred: runTx('DEFERRED'),
        immediate: runTx('IMMEDIATE'),
        exclusive: runTx('EXCLUSIVE'),
      };
    },
    exec: (sqlText: string) => sqlite.exec(sqlText),
    close: () => sqlite.close(),
  };
}

const DDL_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  root_path TEXT NOT NULL,
  topic TEXT NOT NULL,
  status TEXT NOT NULL,
  current_stage TEXT NOT NULL,
  overall_progress REAL NOT NULL DEFAULT 0,
  config_json TEXT NOT NULL,
  active_model TEXT,
  active_provider TEXT,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  actual_cost_usd REAL NOT NULL DEFAULT 0,
  storage_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE TABLE IF NOT EXISTS project_stages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage_index INTEGER NOT NULL,
  stage_key TEXT NOT NULL,
  stage_name TEXT NOT NULL,
  status TEXT NOT NULL,
  progress REAL NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  started_at TEXT,
  completed_at TEXT,
  error_message TEXT,
  error_category TEXT,
  recommended_action TEXT,
  output_summary TEXT,
  active_model TEXT
);
CREATE INDEX IF NOT EXISTS idx_project_stages_proj ON project_stages(project_id, stage_index);

CREATE TABLE IF NOT EXISTS project_artifacts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  artifact_type TEXT NOT NULL,
  json_text TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_project_artifacts_unique ON project_artifacts(project_id, artifact_type);

CREATE TABLE IF NOT EXISTS image_batches (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  batch_number INTEGER NOT NULL,
  scene_ids_json TEXT NOT NULL,
  status TEXT NOT NULL,
  total_count INTEGER NOT NULL,
  success_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  retry_count INTEGER NOT NULL DEFAULT 0,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_details TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_image_batches_proj ON image_batches(project_id, batch_number);

CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  scene_id TEXT,
  file_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  width INTEGER,
  height INTEGER,
  duration_sec REAL,
  prompt TEXT,
  provider TEXT,
  model TEXT,
  verified INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assets_proj ON assets(project_id, kind);

CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  base_url TEXT,
  status TEXT NOT NULL DEFAULT 'unknown',
  last_tested_at TEXT,
  last_error TEXT,
  quota_note TEXT
);

CREATE TABLE IF NOT EXISTS models (
  key TEXT PRIMARY KEY,
  id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  capability TEXT NOT NULL,
  tier TEXT NOT NULL,
  estimated_cost_per_call_usd REAL NOT NULL DEFAULT 0,
  context_window INTEGER NOT NULL DEFAULT 131072,
  supports_structured_output INTEGER NOT NULL DEFAULT 0,
  supports_google_search INTEGER NOT NULL DEFAULT 0,
  supports_reference_images INTEGER NOT NULL DEFAULT 0,
  strengths_json TEXT NOT NULL DEFAULT '[]',
  speed_tier TEXT NOT NULL DEFAULT 'balanced',
  supports_vision INTEGER NOT NULL DEFAULT 0,
  supports_tool_calling INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS fallback_events (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  task TEXT NOT NULL,
  original_provider TEXT NOT NULL,
  original_model TEXT NOT NULL,
  failure_reason TEXT NOT NULL,
  new_provider TEXT,
  new_model TEXT,
  outcome TEXT NOT NULL,
  timestamp TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_metrics (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  capability TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  successes INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  actual_cost_usd REAL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_latency_ms INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS routing_decisions (
  id TEXT PRIMARY KEY,
  task_category TEXT NOT NULL,
  task_label TEXT NOT NULL,
  reason TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  provider_name TEXT NOT NULL,
  model_id TEXT NOT NULL,
  model_display_name TEXT NOT NULL,
  tier TEXT NOT NULL,
  score REAL NOT NULL DEFAULT 0,
  mode_used TEXT NOT NULL,
  latency_ms INTEGER,
  fallback_used INTEGER NOT NULL DEFAULT 0,
  timestamp TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prompt_templates (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  content TEXT NOT NULL,
  default_content TEXT NOT NULL,
  is_locked_verbatim INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prompt_versions (
  id TEXT PRIMARY KEY,
  prompt_id TEXT NOT NULL REFERENCES prompt_templates(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  content TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS logs (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  stage_key TEXT,
  level TEXT NOT NULL,
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  details TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_logs_proj ON logs(project_id, created_at);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  level TEXT NOT NULL,
  project_id TEXT,
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS publishing_jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  thumbnail_path TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  category_id TEXT NOT NULL DEFAULT '27',
  destination_account_id TEXT,
  destination_channel_name TEXT,
  privacy_status TEXT NOT NULL DEFAULT 'private',
  scheduled_at TEXT,
  schedule_mode TEXT NOT NULL DEFAULT 'none',
  contains_synthetic_media INTEGER NOT NULL DEFAULT 1,
  default_language TEXT NOT NULL DEFAULT 'en',
  made_for_kids INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  stage_label TEXT NOT NULL,
  upload_progress REAL,
  processing_progress REAL,
  video_media_id TEXT,
  video_media_expires_at TEXT,
  thumbnail_media_id TEXT,
  uplika_post_id TEXT,
  idempotency_key TEXT,
  youtube_video_id TEXT,
  youtube_url TEXT,
  warnings_json TEXT NOT NULL DEFAULT '[]',
  error_code TEXT,
  error_message TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  retryable INTEGER NOT NULL DEFAULT 1,
  public_approved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  published_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_publishing_jobs_proj ON publishing_jobs(project_id, updated_at);

CREATE TABLE IF NOT EXISTS ai_cache (
  cache_key TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  capability TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

function ensureColumn(sqlite: DatabaseSync, table: string, colName: string, colDef: string): void {
  const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === colName)) {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${colName} ${colDef};`);
  }
}

export function createDatabase(dbPath: string, defaultProjectsDir: string, defaultOutputDir: string): DbContext {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec(DDL_SQL);
  ensureColumn(sqlite, 'models', 'strengths_json', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(sqlite, 'models', 'speed_tier', "TEXT NOT NULL DEFAULT 'balanced'");
  ensureColumn(sqlite, 'models', 'supports_vision', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(sqlite, 'models', 'supports_tool_calling', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(sqlite, 'models', 'runtime', "TEXT NOT NULL DEFAULT 'cloud'");
  ensureColumn(sqlite, 'models', 'license', 'TEXT');
  ensureColumn(sqlite, 'models', 'download_size_mb', 'INTEGER');
  ensureColumn(sqlite, 'models', 'min_ram_gb', 'REAL');
  ensureColumn(sqlite, 'models', 'source_url', 'TEXT');
  ensureColumn(sqlite, 'usage_metrics', 'total_latency_ms', 'INTEGER NOT NULL DEFAULT 0');

  const adapter = createNodeSqliteDrizzleAdapter(sqlite);
  const dialect = new SQLiteSyncDialect();
  const tablesConfig = extractTablesRelationalConfig(schema, createTableRelationsHelpers);
  const relSchema = {
    fullSchema: schema,
    schema: tablesConfig.tables,
    tableNamesMap: tablesConfig.tableNamesMap,
  };
  const session = new BetterSQLiteSession(adapter as never, dialect, relSchema as never, {});
  const db = new BaseSQLiteDatabase('sync', dialect, session, relSchema as never) as unknown as BetterSQLite3Database<typeof schema>;

  seedDefaults(db, defaultProjectsDir, defaultOutputDir);

  return {
    sqlite,
    db,
    close: () => {
      sqlite.close();
    },
  };
}

function seedDefaults(
  db: BetterSQLite3Database<typeof schema>,
  defaultProjectsDir: string,
  defaultOutputDir: string
): void {
  const now = new Date().toISOString();

  // Remove deprecated direct YouTube OAuth provider rows when upgrading existing databases
  db.delete(schema.providers).where(eq(schema.providers.id, 'youtube')).run();

  const existingProviders = db.select().from(schema.providers).all();
  const existingProvIds = new Set(existingProviders.map((p) => p.id));
  const missingProviders = DEFAULT_PROVIDERS_CATALOG.filter((p) => !existingProvIds.has(p.id));
  if (missingProviders.length > 0) {
    db.insert(schema.providers)
      .values(
        missingProviders.map((p) => ({
          id: p.id,
          name: p.name,
          type: p.type,
          enabled: p.enabled,
          baseUrl: p.baseUrl,
          status: 'unknown',
          quotaNote: p.quotaNote,
        }))
      )
      .run();
  }

  const existingModels = db.select().from(schema.models).all();
  const existingModelMap = new Map(existingModels.map((m) => [m.key, m]));
  const missingModels = DEFAULT_MODELS.filter((m) => !existingModelMap.has(`${m.providerId}:${m.capability}:${m.id}`));
  if (missingModels.length > 0) {
    db.insert(schema.models)
      .values(
        missingModels.map((m) => ({
          key: `${m.providerId}:${m.capability}:${m.id}`,
          id: m.id,
          providerId: m.providerId,
          displayName: m.displayName,
          capability: m.capability,
          tier: m.tier,
          estimatedCostPerCallUsd: m.estimatedCostPerCallUsd,
          contextWindow: m.contextWindow,
          supportsStructuredOutput: m.supportsStructuredOutput,
          supportsGoogleSearch: m.supportsGoogleSearch,
          supportsReferenceImages: m.supportsReferenceImages,
          strengthsJson: JSON.stringify(m.strengths ?? []),
          speedTier: m.speedTier ?? 'balanced',
          supportsVision: Boolean(m.supportsVision),
          supportsToolCalling: Boolean(m.supportsToolCalling),
          runtime: m.runtime ?? 'cloud',
          license: m.license ?? null,
          downloadSizeMb: m.downloadSizeMb ?? null,
          minRamGb: m.minRamGb ?? null,
          sourceUrl: m.sourceUrl ?? null,
          notes: m.notes,
          enabled: m.enabled,
          priority: m.priority,
        }))
      )
      .run();
  }

  // Enrich legacy rows that lacked strength tags or local runtime metadata without overwriting user enabled/priority settings
  for (const def of DEFAULT_MODELS) {
    const key = `${def.providerId}:${def.capability}:${def.id}`;
    const existing = existingModelMap.get(key);
    if (
      existing &&
      ((!existing.strengthsJson || existing.strengthsJson === '[]') && (def.strengths?.length ?? 0) > 0 ||
        existing.runtime !== (def.runtime ?? 'cloud') ||
        (def.license && !existing.license))
    ) {
      db.update(schema.models)
        .set({
          strengthsJson:
            !existing.strengthsJson || existing.strengthsJson === '[]'
              ? JSON.stringify(def.strengths ?? [])
              : existing.strengthsJson,
          speedTier: def.speedTier ?? existing.speedTier ?? 'balanced',
          supportsVision: Boolean(def.supportsVision),
          supportsToolCalling: Boolean(def.supportsToolCalling),
          runtime: def.runtime ?? 'cloud',
          license: def.license ?? existing.license ?? null,
          downloadSizeMb: def.downloadSizeMb ?? existing.downloadSizeMb ?? null,
          minRamGb: def.minRamGb ?? existing.minRamGb ?? null,
          sourceUrl: def.sourceUrl ?? existing.sourceUrl ?? null,
        })
        .where(eq(schema.models.key, key))
        .run();
    }
  }

  const existingPrompts = db.select().from(schema.promptTemplates).all();
  if (existingPrompts.length === 0) {
    for (const tpl of DEFAULT_PROMPT_TEMPLATES) {
      db.insert(schema.promptTemplates)
        .values({
          ...tpl,
          updatedAt: now,
        })
        .run();
      db.insert(schema.promptVersions)
        .values({
          id: `${tpl.id}:v1`,
          promptId: tpl.id,
          version: 1,
          content: tpl.content,
          note: 'Initial default template',
          createdAt: now,
        })
        .run();
    }
  }

  const existingSettings = db.select().from(schema.appSettingsTable).all();
  if (existingSettings.length === 0) {
    const defaults = createDefaultSettings(defaultProjectsDir, defaultOutputDir);
    db.insert(schema.appSettingsTable)
      .values({
        key: 'settings',
        valueJson: JSON.stringify(defaults),
        updatedAt: now,
      })
      .run();
  }
}
