#!/usr/bin/env npx tsx
/**
 * Non-interactive database migration script for Docker/NAS deployment.
 * This script runs before the app starts to ensure schema is up-to-date.
 * Includes Hybrid Guard (re-entry) tables and metadata.
 * 
 * Usage: npx tsx script/migrate.ts
 * 
 * Features:
 * - No interactive prompts (unlike drizzle-kit push)
 * - Safe ADD COLUMN IF NOT EXISTS
 * - Backfills lot_id for existing positions
 * - Adds unique constraint only if safe
 */

import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import pg from "pg";
import fs from "fs";
import path from "path";

const { Pool } = pg;

async function tryExecute(db: any, statement: string, label: string): Promise<void> {
  try {
    await db.execute(sql.raw(statement));
  } catch (e) {
    console.log(`[migrate] ${label} note:`, e);
  }
}

async function tryExecuteFile(db: any, filePath: string, label: string): Promise<void> {
  try {
    if (!fs.existsSync(filePath)) {
      console.log(`[migrate] ${label} skipped (file not found): ${filePath}`);
      return;
    }
    const content = fs.readFileSync(filePath, "utf-8");
    if (!content.trim()) {
      console.log(`[migrate] ${label} skipped (empty file): ${filePath}`);
      return;
    }
    await db.execute(sql.raw(content));
    console.log(`[migrate] ${label} applied: ${path.basename(filePath)}`);
  } catch (e) {
    console.log(`[migrate] ${label} note:`, e);
  }
}

async function runMigration() {
  console.log("[migrate] Starting non-interactive database migration...");

  // Perfil seguro QA/STAGING (NEXA_SAFE_PROFILE): el arranque no ejecuta
  // migraciones — ningún DML de bootstrap corre en perfil de solo lectura.
  // El DDL se aplica por operación explícita (wrapper in-lock), separado del
  // bootstrap HTTP.
  const safeProfile = new Set(["1", "true", "yes", "qa_readonly", "readonly", "staging_qa"])
    .has((process.env.NEXA_SAFE_PROFILE ?? "").trim().toLowerCase());
  if (safeProfile) {
    console.log("[migrate] NEXA_SAFE_PROFILE active — boot migrations SKIPPED (DDL via explicit operation only)");
    return;
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("[migrate] ERROR: DATABASE_URL not set");
    process.exit(1);
  }
  
  const pool = new Pool({ connectionString: databaseUrl });
  const db = drizzle(pool);
  
  try {
    // Trading configuration tables + presets (Trade Configuration dashboard)
    console.log("[migrate] Ensuring trading configuration tables and presets exist...");
    const configSqlPath = path.resolve(process.cwd(), "db", "migrations", "001_create_config_tables.sql");
    await tryExecuteFile(db, configSqlPath, "trading_config/config_preset/config_change");

    // exchange_sync_state table (exchange sync cursors)
    console.log("[migrate] Ensuring exchange_sync_state table exists...");
    const exchangeSyncStateSqlPath = path.resolve(process.cwd(), "db", "migrations", "004_create_exchange_sync_state.sql");
    await tryExecuteFile(db, exchangeSyncStateSqlPath, "exchange_sync_state");

    // trades.origin + dedupe constraints
    console.log("[migrate] Ensuring trades origin/dedupe constraints exist...");
    const tradesOriginSqlPath = path.resolve(process.cwd(), "db", "migrations", "005_trades_origin_and_dedupe.sql");
    await tryExecuteFile(db, tradesOriginSqlPath, "trades.origin/dedupe");

    // applied_trades table for idempotent position updates
    console.log("[migrate] Ensuring applied_trades table exists...");
    const appliedTradesSqlPath = path.resolve(process.cwd(), "db", "migrations", "006_applied_trades.sql");
    await tryExecuteFile(db, appliedTradesSqlPath, "applied_trades");

    // order_intents table (bot order attribution)
    console.log("[migrate] Ensuring order_intents table exists...");
    const orderIntentsSqlPath = path.resolve(process.cwd(), "db", "migrations", "007_order_intents.sql");
    await tryExecuteFile(db, orderIntentsSqlPath, "order_intents");

    // order_intents hybrid guard metadata columns
    console.log("[migrate] Ensuring order_intents hybrid guard columns exist...");
    const orderIntentsHybridSqlPath = path.resolve(process.cwd(), "db", "migrations", "012_order_intents_hybrid_guard.sql");
    await tryExecuteFile(db, orderIntentsHybridSqlPath, "order_intents_hybrid_guard");

    const tradeFillsExchangeSqlPath = path.resolve(process.cwd(), "db", "migrations", "014_trade_fills_exchange.sql");
    await tryExecuteFile(db, tradeFillsExchangeSqlPath, "trade_fills.exchange");

    // hybrid_reentry_watches table (hybrid guard re-entry)
    console.log("[migrate] Ensuring hybrid_reentry_watches table exists...");
    const hybridWatchesSqlPath = path.resolve(process.cwd(), "db", "migrations", "006_hybrid_reentry_watches.sql");
    await tryExecuteFile(db, hybridWatchesSqlPath, "hybrid_reentry_watches");

    // api_config table (credentials)
    console.log("[migrate] Ensuring api_config table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS api_config (
        id SERIAL PRIMARY KEY,
        kraken_api_key TEXT,
        kraken_api_secret TEXT,
        kraken_connected BOOLEAN NOT NULL DEFAULT false,
        kraken_enabled BOOLEAN NOT NULL DEFAULT true,
        revolutx_api_key TEXT,
        revolutx_private_key TEXT,
        revolutx_connected BOOLEAN NOT NULL DEFAULT false,
        revolutx_enabled BOOLEAN NOT NULL DEFAULT false,
        trading_exchange TEXT NOT NULL DEFAULT 'kraken',
        data_exchange TEXT NOT NULL DEFAULT 'kraken',
        active_exchange TEXT NOT NULL DEFAULT 'kraken',
        telegram_token TEXT,
        telegram_chat_id TEXT,
        telegram_connected BOOLEAN NOT NULL DEFAULT false,
        updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now()
      );`,
      "api_config table"
    );

    // bot_config table (core bot settings)
    console.log("[migrate] Ensuring bot_config table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS bot_config (
        id SERIAL PRIMARY KEY,
        is_active BOOLEAN NOT NULL DEFAULT false,
        strategy TEXT NOT NULL DEFAULT 'momentum',
        updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now()
      );`,
      "bot_config table"
    );

    // bot_config extended columns (keep in sync with shared/schema.ts)
    console.log("[migrate] Ensuring bot_config extended columns exist...");
    const botConfigSqlPath = path.resolve(process.cwd(), "db", "migrations", "003_add_missing_bot_config_columns.sql");
    await tryExecuteFile(db, botConfigSqlPath, "bot_config columns");

    // open_positions table (positions)
    console.log("[migrate] Ensuring open_positions table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS open_positions (
        id SERIAL PRIMARY KEY,
        pair TEXT NOT NULL,
        opened_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now(),
        updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now()
      );`,
      "open_positions table"
    );

    // Ensure open_positions timestamps exist even if table pre-existed (fix /api/open-positions 500)
    console.log("[migrate] Ensuring open_positions timestamp columns exist...");
    const openPositionsTimestampMigrations = [
      "ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS opened_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now()",
      "ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now()",
    ];
    for (const migration of openPositionsTimestampMigrations) {
      try {
        await db.execute(sql.raw(migration));
      } catch (e) {
        // Ignore errors
      }
    }

    // notifications table
    console.log("[migrate] Ensuring notifications table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS notifications (
        id SERIAL PRIMARY KEY,
        type TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now()
      );`,
      "notifications table"
    );

    // market_data table
    console.log("[migrate] Ensuring market_data table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS market_data (
        id SERIAL PRIMARY KEY,
        pair TEXT NOT NULL,
        price DECIMAL(18,8) NOT NULL,
        timestamp TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now()
      );`,
      "market_data table"
    );

    // ai_config table (AI diagnostics/status)
    console.log("[migrate] Ensuring ai_config table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS ai_config (
        id SERIAL PRIMARY KEY,
        filter_enabled BOOLEAN DEFAULT false,
        shadow_enabled BOOLEAN DEFAULT false,
        model_path TEXT,
        model_version TEXT,
        last_train_ts TIMESTAMP WITHOUT TIME ZONE,
        last_backfill_ts TIMESTAMP WITHOUT TIME ZONE,
        last_backfill_error TEXT,
        last_backfill_discard_reasons_json JSONB,
        last_train_error TEXT,
        n_samples INTEGER DEFAULT 0,
        threshold DECIMAL(5,4) DEFAULT 0.60,
        metrics_json JSONB,
        updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT now()
      );`,
      "ai_config table"
    );

    // regime_state table (regime router stabilization)
    console.log("[migrate] Ensuring regime_state table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS regime_state (
        pair TEXT PRIMARY KEY,
        current_regime TEXT NOT NULL DEFAULT 'TRANSITION',
        confirmed_at TIMESTAMP WITHOUT TIME ZONE,
        last_notified_at TIMESTAMP WITHOUT TIME ZONE,
        hold_until TIMESTAMP WITHOUT TIME ZONE,
        transition_since TIMESTAMP WITHOUT TIME ZONE,
        candidate_regime TEXT,
        candidate_count INTEGER NOT NULL DEFAULT 0,
        last_params_hash TEXT,
        last_reason_hash TEXT,
        last_adx DECIMAL(5,2),
        updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now()
      );`,
      "regime_state table"
    );

    // telegram_chats table (multi-chat support)
    console.log("[migrate] Ensuring telegram_chats table exists...");
    try {
      await db.execute(sql.raw(`
        CREATE TABLE IF NOT EXISTS telegram_chats (
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL,
          chat_id TEXT NOT NULL,
          is_default BOOLEAN NOT NULL DEFAULT false,
          alert_trades BOOLEAN NOT NULL DEFAULT true,
          alert_errors BOOLEAN NOT NULL DEFAULT true,
          alert_system BOOLEAN NOT NULL DEFAULT true,
          alert_balance BOOLEAN NOT NULL DEFAULT false,
          alert_heartbeat BOOLEAN NOT NULL DEFAULT true,
          alert_preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
          is_active BOOLEAN NOT NULL DEFAULT true,
          created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now(),
          updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now()
        );
      `));
    } catch (e) {
      console.log("[migrate] telegram_chats table note:", e);
    }

    // Ensure expected telegram_chats columns exist (for older DBs created before these columns)
    console.log("[migrate] Ensuring telegram_chats columns exist...");
    const telegramChatsMigrations = [
      "ALTER TABLE telegram_chats ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT false",
      "ALTER TABLE telegram_chats ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now()",
    ];
    for (const migration of telegramChatsMigrations) {
      try {
        await db.execute(sql.raw(migration));
      } catch (e) {
        // Ignore errors
      }
    }

    // trades table + columns required by dashboard
    console.log("[migrate] Ensuring trades table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS trades (
        id SERIAL PRIMARY KEY,
        trade_id TEXT NOT NULL UNIQUE,
        pair TEXT NOT NULL,
        type TEXT NOT NULL,
        price TEXT NOT NULL,
        amount TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now()
      );`,
      "trades table"
    );

    console.log("[migrate] Ensuring trades columns exist...");
    const tradesMigrations = [
      "ALTER TABLE trades ADD COLUMN IF NOT EXISTS exchange TEXT DEFAULT 'kraken'",
      "ALTER TABLE trades ADD COLUMN IF NOT EXISTS kraken_order_id TEXT",
      "ALTER TABLE trades ADD COLUMN IF NOT EXISTS entry_price DECIMAL(18,8)",
      "ALTER TABLE trades ADD COLUMN IF NOT EXISTS realized_pnl_usd DECIMAL(18,8)",
      "ALTER TABLE trades ADD COLUMN IF NOT EXISTS realized_pnl_pct DECIMAL(10,4)",
      "ALTER TABLE trades ADD COLUMN IF NOT EXISTS executed_at TIMESTAMP WITHOUT TIME ZONE",
    ];
    for (const migration of tradesMigrations) {
      try {
        await db.execute(sql.raw(migration));
      } catch (e) {
        // Ignore errors
      }
    }

    // Backfill exchange for legacy rows
    try {
      await db.execute(sql`
        UPDATE trades
        SET exchange = CASE
          WHEN trade_id LIKE 'KRAKEN-%' THEN 'kraken'
          WHEN trade_id LIKE 'RX-%' THEN 'revolutx'
          WHEN trade_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN 'revolutx'
          ELSE 'kraken'
        END
        WHERE exchange IS NULL OR exchange = ''
      `);
    } catch (e) {
      // Ignore
    }

    // Correct legacy RevolutX trades that may have been fast-defaulted to 'kraken'
    // (Postgres can show default for existing rows after ADD COLUMN DEFAULT)
    try {
      await db.execute(sql`
        UPDATE trades
        SET exchange = 'revolutx'
        WHERE exchange <> 'revolutx'
          AND (
            trade_id LIKE 'RX-%'
            OR trade_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
          )
      `);
    } catch (e) {
      // Ignore
    }

    // kraken_order_id should be Kraken-only; clear it for RevolutX trades
    try {
      await db.execute(sql`
        UPDATE trades
        SET kraken_order_id = NULL
        WHERE exchange = 'revolutx' AND kraken_order_id IS NOT NULL
      `);
    } catch (e) {
      // Ignore
    }

    console.log("[migrate] Ensuring notifications columns exist...");
    const notificationsMigrations = [
      "ALTER TABLE notifications ADD COLUMN IF NOT EXISTS telegram_sent BOOLEAN NOT NULL DEFAULT false",
      "ALTER TABLE notifications ADD COLUMN IF NOT EXISTS sent_at TIMESTAMP WITHOUT TIME ZONE",
    ];
    for (const migration of notificationsMigrations) {
      try {
        await db.execute(sql.raw(migration));
      } catch (e) {
        // Ignore errors
      }
    }

    // market_data table columns used by portfolio/prices
    console.log("[migrate] Ensuring market_data columns exist...");
    const marketDataMigrations = [
      "ALTER TABLE market_data ADD COLUMN IF NOT EXISTS volume_24h DECIMAL(18,2)",
      "ALTER TABLE market_data ADD COLUMN IF NOT EXISTS change_24h DECIMAL(10,2)",
    ];
    for (const migration of marketDataMigrations) {
      try {
        await db.execute(sql.raw(migration));
      } catch (e) {
        // Ignore errors
      }
    }

    // bot_events table (logs feed)
    console.log("[migrate] Ensuring bot_events table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS bot_events (
        id SERIAL PRIMARY KEY,
        timestamp TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now(),
        level TEXT NOT NULL,
        type TEXT NOT NULL,
        message TEXT NOT NULL,
        meta TEXT
      );`,
      "bot_events table"
    );

    // trade_fills table
    console.log("[migrate] Ensuring trade_fills table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS trade_fills (
        id SERIAL PRIMARY KEY,
        txid TEXT NOT NULL UNIQUE,
        order_id TEXT NOT NULL,
        pair TEXT NOT NULL,
        type TEXT NOT NULL,
        price DECIMAL(18,8) NOT NULL,
        amount DECIMAL(18,8) NOT NULL,
        cost DECIMAL(18,8) NOT NULL,
        fee DECIMAL(18,8) NOT NULL,
        matched BOOLEAN NOT NULL DEFAULT false,
        executed_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now()
      );`,
      "trade_fills table"
    );

    // lot_matches table
    console.log("[migrate] Ensuring lot_matches table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS lot_matches (
        id SERIAL PRIMARY KEY,
        sell_fill_txid TEXT NOT NULL,
        lot_id TEXT NOT NULL,
        matched_qty DECIMAL(18,8) NOT NULL,
        buy_price DECIMAL(18,8) NOT NULL,
        sell_price DECIMAL(18,8) NOT NULL,
        buy_fee_allocated DECIMAL(18,8) NOT NULL,
        sell_fee_allocated DECIMAL(18,8) NOT NULL,
        pnl_net DECIMAL(18,8) NOT NULL,
        created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now()
      );`,
      "lot_matches table"
    );
    await tryExecute(
      db,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1
           FROM information_schema.table_constraints
           WHERE table_name = 'lot_matches'
             AND constraint_type = 'UNIQUE'
             AND constraint_name = 'lot_matches_sell_lot_unique'
         ) THEN
           ALTER TABLE lot_matches
             ADD CONSTRAINT lot_matches_sell_lot_unique UNIQUE (sell_fill_txid, lot_id);
         END IF;
       END $$;`,
      "lot_matches unique constraint"
    );

    // training_trades table (used by backfills and telegram profits fallback)
    console.log("[migrate] Ensuring training_trades table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS training_trades (
        id SERIAL PRIMARY KEY,
        pair TEXT NOT NULL,
        strategy_id TEXT,
        buy_txid TEXT NOT NULL,
        sell_txid TEXT,
        sell_txids_json JSONB,
        entry_price DECIMAL(18,8) NOT NULL,
        exit_price DECIMAL(18,8),
        entry_amount DECIMAL(18,8) NOT NULL,
        exit_amount DECIMAL(18,8),
        qty_remaining DECIMAL(18,8),
        entry_fee DECIMAL(18,8) NOT NULL DEFAULT 0,
        exit_fee DECIMAL(18,8),
        cost_usd DECIMAL(18,8) NOT NULL,
        revenue_usd DECIMAL(18,8),
        pnl_gross DECIMAL(18,8),
        pnl_net DECIMAL(18,8),
        pnl_pct DECIMAL(10,4),
        hold_time_minutes INTEGER,
        label_win INTEGER,
        features_json JSONB,
        discard_reason TEXT,
        is_closed BOOLEAN NOT NULL DEFAULT false,
        is_labeled BOOLEAN NOT NULL DEFAULT false,
        entry_ts TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        exit_ts TIMESTAMP WITHOUT TIME ZONE,
        created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT now()
      );`,
      "training_trades table"
    );

    // bot_config columns
    const botConfigMigrations = [
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_max_open_lots_per_pair INTEGER DEFAULT 1',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_pair_overrides JSONB',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS dry_run_mode BOOLEAN DEFAULT false',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_min_entry_usd DECIMAL(10,2) DEFAULT 100.00',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_allow_under_min BOOLEAN DEFAULT true',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_be_at_pct DECIMAL(5,2) DEFAULT 1.50',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_trail_start_pct DECIMAL(5,2) DEFAULT 2.00',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_trail_distance_pct DECIMAL(5,2) DEFAULT 1.50',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_trail_step_pct DECIMAL(5,2) DEFAULT 0.25',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_tp_fixed_enabled BOOLEAN DEFAULT false',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_tp_fixed_pct DECIMAL(5,2) DEFAULT 10.00',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_scale_out_enabled BOOLEAN DEFAULT false',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_scale_out_pct DECIMAL(5,2) DEFAULT 35.00',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_min_part_usd DECIMAL(10,2) DEFAULT 50.00',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_scale_out_threshold DECIMAL(5,2) DEFAULT 80.00',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_fee_cushion_pct DECIMAL(5,2) DEFAULT 0.45',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_fee_cushion_auto BOOLEAN DEFAULT true',
      "ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS signal_timeframe TEXT DEFAULT 'cycle'",
      "ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS risk_level TEXT DEFAULT 'medium'",
      "ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS active_pairs TEXT[] DEFAULT ARRAY['BTC/USD','ETH/USD','SOL/USD']",
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS error_alert_chat_id TEXT',
      // D2: Dynamic markup from real entry cost history
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS dynamic_markup_enabled BOOLEAN NOT NULL DEFAULT true',
      // MINI-B: Staleness gate
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS staleness_gate_enabled BOOLEAN NOT NULL DEFAULT true',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS staleness_max_sec INTEGER NOT NULL DEFAULT 60',
      // MINI-B: Chase gate
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS chase_gate_enabled BOOLEAN NOT NULL DEFAULT true',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS chase_max_pct DECIMAL(5,2) NOT NULL DEFAULT 0.50',
      // Log Retention (017)
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS log_retention_enabled BOOLEAN NOT NULL DEFAULT true',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS log_retention_days INTEGER NOT NULL DEFAULT 7',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS events_retention_enabled BOOLEAN NOT NULL DEFAULT true',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS events_retention_days INTEGER NOT NULL DEFAULT 14',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS last_log_purge_at TIMESTAMP',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS last_log_purge_count INTEGER DEFAULT 0',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS last_events_purge_at TIMESTAMP',
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS last_events_purge_count INTEGER DEFAULT 0',
      // Smart Exit Engine (experimental dynamic exit)
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS smart_exit_config JSONB',
      // BUY Execution Snapshot Alert toggle (Part D — Anti-Cresta refactor)
      'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS buy_snapshot_alerts_enabled BOOLEAN NOT NULL DEFAULT true',
    ];
    
    // open_positions columns
    const openPositionsMigrations = [
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS lot_id TEXT',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS entry_price DECIMAL(18,8)',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS amount DECIMAL(18,8)',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS qty_remaining DECIMAL(18,8)',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS qty_filled DECIMAL(18,8) DEFAULT 0',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS highest_price DECIMAL(18,8)',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS trade_id TEXT',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS kraken_order_id TEXT',
      "ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS entry_strategy_id TEXT DEFAULT 'momentum_cycle'",
      "ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS entry_signal_tf TEXT DEFAULT 'cycle'",
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS signal_confidence DECIMAL(5,2)',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS signal_reason TEXT',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS entry_mode TEXT',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS config_snapshot_json JSONB',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS entry_fee DECIMAL(18,8) DEFAULT 0',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS sg_break_even_activated BOOLEAN DEFAULT false',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS sg_trailing_activated BOOLEAN DEFAULT false',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS sg_current_stop_price DECIMAL(18,8)',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS sg_scale_out_done BOOLEAN DEFAULT false',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS time_stop_disabled BOOLEAN DEFAULT false',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS time_stop_expired_at TIMESTAMP WITHOUT TIME ZONE',
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS be_progressive_level INTEGER DEFAULT 0',
      // Smart Exit Engine entry context snapshot
      'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS entry_context_json JSONB',
    ];
    
    console.log("[migrate] Applying bot_config migrations...");
    for (const migration of botConfigMigrations) {
      try {
        await db.execute(sql.raw(migration));
      } catch (e) {
        // Ignore errors (column may already exist)
      }
    }
    
    console.log("[migrate] Applying open_positions migrations...");
    for (const migration of openPositionsMigrations) {
      try {
        await db.execute(sql.raw(migration));
      } catch (e) {
        // Ignore errors
      }
    }

    // open_positions.exchange (multi-exchange support)
    try {
      await db.execute(sql.raw("ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS exchange TEXT DEFAULT 'kraken'"));
    } catch (e) {
      // Ignore
    }

    // Backfill open_positions.exchange where possible
    try {
      await db.execute(sql`
        UPDATE open_positions
        SET exchange = CASE
          WHEN trade_id LIKE 'RX-%' THEN 'revolutx'
          WHEN trade_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN 'revolutx'
          ELSE 'kraken'
        END
        WHERE exchange IS NULL OR exchange = ''
      `);
    } catch (e) {
      // Ignore
    }

    // open_positions legacy compatibility: older DBs may have buy_* NOT NULL columns
    // that are no longer written by the app (we use entry_*). Make sure they won't
    // block inserts, and ensure opened_at has a default.
    console.log("[migrate] Ensuring open_positions legacy columns won't block inserts...");
    await tryExecute(
      db,
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_name = 'open_positions' AND column_name = 'opened_at'
         ) THEN
           EXECUTE 'ALTER TABLE open_positions ALTER COLUMN opened_at SET DEFAULT now()';
         END IF;
       END $$;`,
      "open_positions.opened_at default"
    );
    await tryExecute(
      db,
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_name = 'open_positions' AND column_name = 'buy_price'
         ) THEN
           EXECUTE 'ALTER TABLE open_positions ALTER COLUMN buy_price DROP NOT NULL';
         END IF;
       END $$;`,
      "open_positions.buy_price nullable"
    );
    await tryExecute(
      db,
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_name = 'open_positions' AND column_name = 'buy_amount'
         ) THEN
           EXECUTE 'ALTER TABLE open_positions ALTER COLUMN buy_amount DROP NOT NULL';
         END IF;
       END $$;`,
      "open_positions.buy_amount nullable"
    );
    await tryExecute(
      db,
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_name = 'open_positions' AND column_name = 'buy_cost'
         ) THEN
           EXECUTE 'ALTER TABLE open_positions ALTER COLUMN buy_cost DROP NOT NULL';
         END IF;
       END $$;`,
      "open_positions.buy_cost nullable"
    );
    await tryExecute(
      db,
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_name = 'open_positions' AND column_name = 'buy_fee'
         ) THEN
           EXECUTE 'ALTER TABLE open_positions ALTER COLUMN buy_fee SET DEFAULT 0';
           EXECUTE 'ALTER TABLE open_positions ALTER COLUMN buy_fee DROP NOT NULL';
         END IF;
       END $$;`,
      "open_positions.buy_fee default/nullable"
    );

    // Backfill entry_* columns from legacy buy_* columns (safe no-op if columns don't exist)
    await tryExecute(
      db,
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_name = 'open_positions' AND column_name = 'buy_price'
         ) THEN
           UPDATE open_positions
           SET
             entry_price = COALESCE(entry_price, buy_price),
             amount = COALESCE(amount, buy_amount),
             highest_price = COALESCE(highest_price, buy_price),
             entry_fee = CASE
               WHEN (entry_fee IS NULL OR entry_fee = 0) AND buy_fee IS NOT NULL THEN buy_fee
               ELSE entry_fee
             END
           WHERE (entry_price IS NULL OR amount IS NULL OR highest_price IS NULL);
         END IF;
       END $$;`,
      "open_positions backfill entry_* from buy_*"
    );

    // Tighten constraints to match current app expectations when safe
    await tryExecute(
      db,
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_name = 'open_positions' AND column_name = 'lot_id'
         ) AND NOT EXISTS (SELECT 1 FROM open_positions WHERE lot_id IS NULL) THEN
           EXECUTE 'ALTER TABLE open_positions ALTER COLUMN lot_id SET NOT NULL';
         END IF;
       END $$;`,
      "open_positions.lot_id set NOT NULL when safe"
    );
    await tryExecute(
      db,
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_name = 'open_positions' AND column_name = 'exchange'
         ) AND NOT EXISTS (SELECT 1 FROM open_positions WHERE exchange IS NULL OR exchange = '') THEN
           EXECUTE 'ALTER TABLE open_positions ALTER COLUMN exchange SET NOT NULL';
         END IF;
       END $$;`,
      "open_positions.exchange set NOT NULL when safe"
    );

    // training_trades: add unique constraint on buy_txid if safe (idempotent via pg_constraint)
    console.log("[migrate] Checking training_trades.buy_txid uniqueness...");
    try {
      const duplicates = await db.execute(sql`
        SELECT buy_txid, COUNT(*)::int AS cnt
        FROM training_trades
        WHERE buy_txid IS NOT NULL
        GROUP BY buy_txid
        HAVING COUNT(*) > 1
        LIMIT 1
      `);

      if (duplicates.rows.length === 0) {
        await db.execute(sql.raw(`
          DO $$
          BEGIN
            IF NOT EXISTS (
              SELECT 1
              FROM pg_constraint
              WHERE conname = 'training_trades_buy_txid_unique'
            ) THEN
              ALTER TABLE training_trades
                ADD CONSTRAINT training_trades_buy_txid_unique UNIQUE (buy_txid);
            END IF;
          END $$;
        `));
        console.log("[migrate] training_trades buy_txid unique constraint ensured");
      } else {
        console.log("[migrate] WARNING: Duplicate buy_txid found, skipping unique constraint");
      }
    } catch (e) {
      console.log("[migrate] training_trades constraint note:", e);
    }
    
    // Backfill lot_id for existing positions
    console.log("[migrate] Backfilling lot_id for existing positions...");
    try {
      await db.execute(sql`
        UPDATE open_positions 
        SET lot_id = 'LEGACY-' || id::text || '-' || SUBSTRING(MD5(pair || opened_at::text) FROM 1 FOR 6)
        WHERE lot_id IS NULL
      `);
    } catch (e) {
      console.log("[migrate] lot_id backfill note:", e);
    }
    
    // Add unique constraint on lot_id if safe (idempotent via pg_constraint)
    console.log("[migrate] Checking lot_id uniqueness...");
    try {
      const duplicates = await db.execute(sql`
        SELECT lot_id, COUNT(*) FROM open_positions 
        WHERE lot_id IS NOT NULL 
        GROUP BY lot_id 
        HAVING COUNT(*) > 1
      `);
      
      if (duplicates.rows.length === 0) {
        // Use pg_constraint (more reliable than information_schema — catches auto-named constraints)
        await db.execute(sql.raw(`
          DO $$
          BEGIN
            IF NOT EXISTS (
              SELECT 1
              FROM pg_constraint
              WHERE conname = 'open_positions_lot_id_unique'
            ) THEN
              ALTER TABLE open_positions
                ADD CONSTRAINT open_positions_lot_id_unique UNIQUE (lot_id);
            END IF;
          END $$;
        `));
        console.log("[migrate] lot_id unique constraint ensured");
      } else {
        console.log("[migrate] WARNING: Duplicate lot_ids found, skipping unique constraint");
      }
    } catch (e) {
      console.log("[migrate] lot_id constraint note:", e);
    }
    
    // ============================================================
    // SMART TIME-STOP: per-asset TTL + regime multipliers (016)
    // ============================================================
    console.log("[migrate] Ensuring time_stop_config table exists...");
    const timeStopConfigSqlPath = path.resolve(process.cwd(), "db", "migrations", "016_time_stop_smart_config.sql");
    await tryExecuteFile(db, timeStopConfigSqlPath, "time_stop_config");

    // ============================================================
    // FISCO: Fiscal Control Tables
    // ============================================================
    console.log("[migrate] Ensuring fisco_alert_config table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS fisco_alert_config (
        id SERIAL PRIMARY KEY,
        chat_id TEXT NOT NULL UNIQUE,
        sync_daily_enabled BOOLEAN NOT NULL DEFAULT true,
        sync_manual_enabled BOOLEAN NOT NULL DEFAULT true,
        report_generated_enabled BOOLEAN NOT NULL DEFAULT true,
        error_sync_enabled BOOLEAN NOT NULL DEFAULT true,
        notify_always BOOLEAN NOT NULL DEFAULT false,
        summary_threshold INTEGER NOT NULL DEFAULT 30,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      )`,
      "fisco_alert_config"
    );

    console.log("[migrate] Ensuring fisco_sync_history table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS fisco_sync_history (
        id SERIAL PRIMARY KEY,
        run_id TEXT NOT NULL UNIQUE,
        mode TEXT NOT NULL,
        triggered_by TEXT,
        started_at TIMESTAMP NOT NULL DEFAULT NOW(),
        completed_at TIMESTAMP,
        status TEXT NOT NULL DEFAULT 'running',
        results_json JSONB,
        error_json JSONB
      )`,
      "fisco_sync_history"
    );

    // fisco_operations may already exist from fisco.routes — ensure it does
    console.log("[migrate] Ensuring fisco_operations table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS fisco_operations (
        id SERIAL PRIMARY KEY,
        exchange TEXT NOT NULL,
        external_id TEXT NOT NULL,
        op_type TEXT NOT NULL,
        asset TEXT NOT NULL,
        amount DECIMAL(18,8) NOT NULL,
        price_eur DECIMAL(18,8),
        total_eur DECIMAL(18,8),
        fee_eur DECIMAL(18,8) DEFAULT 0,
        counter_asset TEXT,
        pair TEXT,
        executed_at TIMESTAMP NOT NULL,
        raw_data JSONB,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        UNIQUE(exchange, external_id)
      )`,
      "fisco_operations"
    );

    console.log("[migrate] Ensuring fisco_lots table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS fisco_lots (
        id SERIAL PRIMARY KEY,
        asset TEXT NOT NULL,
        exchange TEXT NOT NULL,
        quantity DECIMAL(18,8) NOT NULL,
        remaining_qty DECIMAL(18,8) NOT NULL,
        cost_eur DECIMAL(18,8) NOT NULL,
        unit_cost_eur DECIMAL(18,8) NOT NULL,
        fee_eur DECIMAL(18,8) DEFAULT 0,
        acquired_at TIMESTAMP NOT NULL,
        is_closed BOOLEAN NOT NULL DEFAULT false,
        source_operation_id INTEGER REFERENCES fisco_operations(id),
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )`,
      "fisco_lots"
    );

    console.log("[migrate] Ensuring fisco_disposals table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS fisco_disposals (
        id SERIAL PRIMARY KEY,
        sell_operation_id INTEGER NOT NULL REFERENCES fisco_operations(id),
        lot_id INTEGER NOT NULL REFERENCES fisco_lots(id),
        quantity DECIMAL(18,8) NOT NULL,
        proceeds_eur DECIMAL(18,8) NOT NULL,
        cost_basis_eur DECIMAL(18,8) NOT NULL,
        gain_loss_eur DECIMAL(18,8) NOT NULL,
        disposed_at TIMESTAMP NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )`,
      "fisco_disposals"
    );

    // fisco_sync_retry: persiste estado de reintentos Kraken (RATE_LIMIT backoff)
    console.log("[migrate] Ensuring fisco_sync_retry table exists...");
    await tryExecute(
      db,
      `CREATE TABLE IF NOT EXISTS fisco_sync_retry (
        id SERIAL PRIMARY KEY,
        exchange TEXT NOT NULL UNIQUE,
        retry_count INTEGER NOT NULL DEFAULT 0,
        next_retry_at TIMESTAMP,
        last_error_code TEXT,
        last_error_msg TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      )`,
      "fisco_sync_retry"
    );

    // ============================================================
    // INSTITUTIONAL DCA MODULE (019)
    // ============================================================
    console.log("[migrate] Ensuring Institutional DCA tables exist...");
    const idcaSqlPath = path.resolve(process.cwd(), "db", "migrations", "019_institutional_dca.sql");
    await tryExecuteFile(db, idcaSqlPath, "institutional_dca");

    // ============================================================
    // IDCA HUMAN MESSAGES (020)
    // ============================================================
    console.log("[migrate] Adding IDCA human message columns...");
    const idcaHumanPath = path.resolve(process.cwd(), "db", "migrations", "020_idca_human_messages.sql");
    await tryExecuteFile(db, idcaHumanPath, "idca_human_messages");

    // ============================================================
    // IDCA DYNAMIC TP + CYCLE PLUS (021)
    // ============================================================
    console.log("[migrate] Adding IDCA dynamic TP + cycle plus columns...");
    const idcaDynTpPath = path.resolve(process.cwd(), "db", "migrations", "021_idca_dynamic_tp.sql");
    await tryExecuteFile(db, idcaDynTpPath, "idca_dynamic_tp");

    // ============================================================
    // DRY RUN TRADES TABLE (024) — paper trading positions
    // ============================================================
    console.log("[migrate] Ensuring dry_run_trades table exists...");
    const dryRunTradesSqlPath = path.resolve(process.cwd(), "db", "migrations", "024_create_dry_run_trades.sql");
    await tryExecuteFile(db, dryRunTradesSqlPath, "dry_run_trades");

    // ============================================================
    // IDCA PRICE CONTEXT TABLES (025) — dip reference refactor
    // Normalizes legacy dipReference values, adds CHECK constraint,
    // and creates idca_price_context_snapshots + idca_price_context_static
    // ============================================================
    console.log("[migrate] Ensuring IDCA price context tables exist...");
    const idcaPriceContextSqlPath = path.resolve(process.cwd(), "db", "migrations", "025_idca_price_context.sql");
    await tryExecuteFile(db, idcaPriceContextSqlPath, "idca_price_context");

    // ============================================================
    // TIME-STOP SOFT MODE (026) — adds soft_mode column to time_stop_config
    // (FASE 4 refactor: soft mode now really blocks close on net loss).
    // ============================================================
    console.log("[migrate] Ensuring time_stop_config.soft_mode column exists...");
    const timeStopSoftModePath = path.resolve(process.cwd(), "db", "migrations", "026_time_stop_soft_mode.sql");
    await tryExecuteFile(db, timeStopSoftModePath, "time_stop_soft_mode");

    // ============================================================
    // IDCA ADAPTIVE SCHEDULER (027) — adds 3 state-aware interval columns
    // to institutional_dca_config (idle / active / protected).
    // ============================================================
    console.log("[migrate] Ensuring IDCA adaptive scheduler columns exist...");
    const idcaSchedulerAdaptivePath = path.resolve(process.cwd(), "db", "migrations", "027_idca_scheduler_adaptive.sql");
    await tryExecuteFile(db, idcaSchedulerAdaptivePath, "idca_scheduler_adaptive");

    // ============================================================
    // IDCA VWAP + REBOUND CONFIG (028) — adds rebound_min_pct,
    // vwap_enabled, vwap_dynamic_safety_enabled to asset configs.
    // ============================================================
    console.log("[migrate] Ensuring IDCA VWAP + rebound config columns exist...");
    const idcaVwapReboundPath = path.resolve(process.cwd(), "db", "migrations", "028_idca_vwap_rebound_config.sql");
    await tryExecuteFile(db, idcaVwapReboundPath, "idca_vwap_rebound_config");

    // ============================================================
    // IDCA VWAP ANCHORS TABLE (029a) — persistent anchor memory
    // ============================================================
    console.log("[migrate] Ensuring IDCA VWAP anchors table exists...");
    const idcaVwapAnchorsPath = path.resolve(process.cwd(), "db", "migrations", "029_idca_vwap_anchors.sql");
    await tryExecuteFile(db, idcaVwapAnchorsPath, "idca_vwap_anchors");

    // ============================================================
    // IDCA LADDER ATRP + TRAILING BUY LEVEL 1 (029b)
    // Uses IF NOT EXISTS to be idempotent (safe re-run)
    // ============================================================
    console.log("[migrate] Ensuring IDCA ladder ATRP columns exist...");
    const idcaLadderMigrations = [
      "ALTER TABLE institutional_dca_asset_configs ADD COLUMN IF NOT EXISTS ladder_atrp_config_json JSONB",
      "ALTER TABLE institutional_dca_asset_configs ADD COLUMN IF NOT EXISTS ladder_atrp_enabled BOOLEAN NOT NULL DEFAULT FALSE",
      "ALTER TABLE institutional_dca_asset_configs ADD COLUMN IF NOT EXISTS trailing_buy_level_1_config_json JSONB",
    ];
    for (const m of idcaLadderMigrations) {
      await tryExecute(db, m, "idca_ladder_atrp");
    }
    // Backfill default configs for existing rows
    await tryExecute(db, `
      UPDATE institutional_dca_asset_configs
      SET
        ladder_atrp_config_json = '{"enabled":false,"profile":"balanced","sliderIntensity":50,"baseMultiplier":0.8,"stepMultiplier":0.4,"maxMultiplier":4.0,"effectiveMultipliers":[0.8,1.2,1.6,2.0,2.4],"sizeDistribution":[25,25,20,15,15],"minDipPct":0.8,"maxDipPct":20,"maxLevels":5,"adaptiveScaling":true,"volatilityScaling":1.0,"rebalanceOnVwap":true}'::jsonb,
        trailing_buy_level_1_config_json = '{"enabled":false,"triggerLevel":0,"triggerMode":"dip_pct","trailingMode":"rebound_pct","trailingValue":0.3,"maxWaitMinutes":60,"cancelOnRecovery":true,"minVolumeCheck":false,"confirmWithVwap":false}'::jsonb
      WHERE ladder_atrp_config_json IS NULL
    `, "idca_ladder_atrp_backfill");
    // Create index if not exists
    await tryExecute(db, `
      CREATE INDEX IF NOT EXISTS idx_idca_asset_configs_ladder_enabled
      ON institutional_dca_asset_configs(ladder_atrp_enabled)
      WHERE ladder_atrp_enabled = true
    `, "idca_ladder_atrp_index");

    // ============================================================
    // IDCA TRAILING BUY STATE (030) — persistent trailing buy state
    // ============================================================
    console.log("[migrate] Ensuring IDCA trailing buy state columns exist...");
    const idcaTrailingBuyStatePath = path.resolve(process.cwd(), "db", "migrations", "030_idca_trailing_buy_state.sql");
    await tryExecuteFile(db, idcaTrailingBuyStatePath, "idca_trailing_buy_state");

    // ============================================================
    // IDCA SLIDER CONFIG (031) — adds slider_intensity to asset configs
    // ============================================================
    console.log("[migrate] Ensuring IDCA slider config columns exist...");
    const idcaSliderConfigPath = path.resolve(process.cwd(), "db", "migrations", "031_idca_slider_config.sql");
    await tryExecuteFile(db, idcaSliderConfigPath, "idca_slider_config");

    // ============================================================
    // IDCA EXIT OVERRIDES (032) — adds exit_overrides_json to cycles
    // ============================================================
    console.log("[migrate] Ensuring IDCA exit overrides columns exist...");
    const idcaExitOverridesPath = path.resolve(process.cwd(), "db", "migrations", "032_idca_exit_overrides.sql");
    await tryExecuteFile(db, idcaExitOverridesPath, "idca_exit_overrides");

    // ============================================================
    // LOTE 4: IDCA CYCLE EXITS (033) — exit instructions table + cost basis columns
    // ============================================================
    console.log("[migrate] Ensuring IDCA cycle exit instructions table and cost basis columns exist...");
    const idcaExitInstructionsPath = path.resolve(process.cwd(), "db", "migrations", "033_idca_exit_instructions.sql");

    if (!fs.existsSync(idcaExitInstructionsPath)) {
      throw new Error(`[migrate] Missing migration file: ${idcaExitInstructionsPath}`);
    }

    await tryExecuteFile(db, idcaExitInstructionsPath, "idca_exit_instructions");

    await tryExecute(db, `
DO $$
DECLARE
  missing_columns integer;
BEGIN
  IF to_regclass('public.idca_cycle_exit_instructions') IS NULL THEN
    RAISE EXCEPTION 'Migration 033 failed: table idca_cycle_exit_instructions does not exist';
  END IF;

  SELECT 4 - COUNT(*)
  INTO missing_columns
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'institutional_dca_cycles'
    AND column_name IN (
      'total_cost_basis_usd',
      'realized_cost_basis_usd',
      'partial_sell_count',
      'last_partial_sell_at'
    );

  IF missing_columns <> 0 THEN
    RAISE EXCEPTION 'Migration 033 failed: missing % cost basis columns in institutional_dca_cycles', missing_columns;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename = 'idca_cycle_exit_instructions'
      AND indexname = 'uq_idca_exit_instruction_active'
  ) THEN
    RAISE EXCEPTION 'Migration 033 failed: missing index uq_idca_exit_instruction_active';
  END IF;
END $$;
`, "idca_exit_instructions_verify");

    console.log("[migrate] Verified idca_cycle_exit_instructions exists");
    console.log("[migrate] Verified institutional_dca_cycles cost basis columns exist");
    console.log("[migrate] Verified uq_idca_exit_instruction_active index exists");

    // ============================================================
    // LOTE 4 HOTFIX: IDCA BTC #22 FEE/DUST RESET (034)
    // Reconciles totalQuantity and resets BE/trailing state for BTC/USD #22
    // after a sell failed due to fee/dust difference vs exchange balance.
    // Idempotent: only applies to the exact known case; no-op otherwise.
    // ============================================================
    console.log("[migrate] Ensuring BTC #22 fee/dust reset hotfix is applied...");
    const idcaBtc22ResetPath = path.resolve(process.cwd(), "db", "migrations", "034_idca_reset_btc22_fee_dust.sql");

    if (!fs.existsSync(idcaBtc22ResetPath)) {
      throw new Error(`[migrate] Missing migration file: ${idcaBtc22ResetPath}`);
    }

    await tryExecuteFile(db, idcaBtc22ResetPath, "idca_btc22_fee_dust_reset");

    await tryExecute(db, `
DO $$
DECLARE
  v_qty numeric;
  v_status text;
  v_protection_armed_at timestamptz;
  v_protection_stop_price numeric;
  v_tp_armed_at timestamptz;
  v_trailing_active_at timestamptz;
  v_highest_price numeric;
BEGIN
  SELECT
    total_quantity::numeric,
    status,
    protection_armed_at,
    protection_stop_price::numeric,
    tp_armed_at,
    trailing_active_at,
    highest_price_after_tp::numeric
  INTO
    v_qty,
    v_status,
    v_protection_armed_at,
    v_protection_stop_price,
    v_tp_armed_at,
    v_trailing_active_at,
    v_highest_price
  FROM institutional_dca_cycles
  WHERE id = 22
    AND pair = 'BTC/USD';

  IF NOT FOUND THEN
    RAISE NOTICE '[034 verify] BTC/USD #22 no existe. Verificación omitida.';
    RETURN;
  END IF;

  -- If still in the problematic state, fail migration
  IF v_status = 'trailing_active'
     AND ABS(v_qty - 0.00782637) <= 0.00000020 THEN
    RAISE EXCEPTION '[034 verify] BTC/USD #22 sigue en estado problemático trailing_active con qty=%', v_qty;
  END IF;

  -- If qty is reconciled, must be clean of BE/trailing state
  IF ABS(v_qty - 0.00781932) <= 0.00000002 THEN
    IF v_status <> 'active'
       OR v_protection_armed_at IS NOT NULL
       OR v_protection_stop_price IS NOT NULL
       OR v_tp_armed_at IS NOT NULL
       OR v_trailing_active_at IS NOT NULL
       OR v_highest_price IS NOT NULL THEN
      RAISE EXCEPTION '[034 verify] BTC/USD #22 qty reconciliada pero BE/trailing no quedó limpio';
    END IF;
  END IF;
END $$;
`, "idca_btc22_fee_dust_reset_verify");

    console.log("[migrate] Verified BTC #22 fee/dust reset hotfix applied");

    // ============================================================
    // LOTE 5: IDCA DYNAMIC ANCHOR CONFIG (035)
    // Adds idca_dynamic_anchor_enabled, idca_dynamic_anchor_fallback_to_legacy,
    // idca_dynamic_anchor_emergency_disable to institutional_dca_config.
    // ============================================================
    console.log("[migrate] Ensuring IDCA Dynamic Anchor config columns exist...");
    const idcaDynamicAnchorPath = path.resolve(process.cwd(), "db", "migrations", "035_idca_dynamic_anchor_config.sql");
    await tryExecuteFile(db, idcaDynamicAnchorPath, "idca_dynamic_anchor_config");

    // ============================================================
    // LOTE 5: IDCA NET BREAK-EVEN BUFFER (036)
    // Adds be_net_buffer_pct to institutional_dca_asset_configs for fee-aware BE protection.
    // ============================================================
    console.log("[migrate] Ensuring IDCA net break-even buffer column exists...");
    const idcaBeNetBufferPath = path.resolve(process.cwd(), "db", "migrations", "036_idca_be_net_buffer.sql");
    await tryExecuteFile(db, idcaBeNetBufferPath, "idca_be_net_buffer");

    // ============================================================
    // LOTE 6: MARKET CANDLES CACHE (037)
    // Shared persistent candle cache for IDCA, normal mode and future modules.
    // ============================================================
    console.log("[migrate] Ensuring shared market candles cache table exists...");
    const marketCandlesPath = path.resolve(process.cwd(), "db", "migrations", "037_market_candles_cache.sql");
    await tryExecuteFile(db, marketCandlesPath, "market_candles_cache");

    // ============================================================
    // HOTFIX CRÍTICO: IDCA EXECUTION TRACEABILITY (038 -> 105 schema-only)
    // Adds execution_status, exchange_order_id tracking, and reconciliation
    // fields to prevent phantom buys and enable safe auto-reconciliation.
    // Orden 7951148759: la histórica 038 mezclaba DDL con un backfill por
    // ventana móvil (pending -> legacy_pre_hotfix, NOW()-1d). El bootstrap
    // ejecuta ahora únicamente la garantía de esquema idempotente (105);
    // el backfill histórico NO forma parte del arranque bajo ninguna
    // condición — sería una operación explícita autorizada con rango fijo.
    // ============================================================
    console.log("[migrate] Ensuring IDCA execution traceability columns exist (schema-only 105)...");
    const idcaExecutionTraceabilityPath = path.resolve(process.cwd(), "db", "migrations", "105_idca_execution_traceability_schema.sql");
    await tryExecuteFile(db, idcaExecutionTraceabilityPath, "idca_execution_traceability_schema");

    // ============================================================
    // IDCA DYNAMIC DISTANCE CONFIG (039)
    // Adds dynamic_distance_config_json JSONB column to asset_configs.
    // Default mode=manual → zero behavioral change for existing setups.
    // ============================================================
    console.log("[migrate] Ensuring IDCA dynamic distance config column exists (039)...");
    const idcaDynamicDistancePath = path.resolve(process.cwd(), "db", "migrations", "039_idca_dynamic_distance_config.sql");
    await tryExecuteFile(db, idcaDynamicDistancePath, "idca_dynamic_distance_config");

    // ============================================================
    // IDCA ORDER FEE TRACKING (042)
    // Adds gross_base_qty, net_base_qty, fee_asset, fee_amount, fee_source
    // to institutional_dca_orders for Revolut X base-asset fee tracking.
    // ============================================================
    console.log("[migrate] Ensuring IDCA order fee tracking columns exist (042)...");
    const idcaOrderFeeTrackingPath = path.resolve(process.cwd(), "db", "migrations", "042_idca_order_fee_tracking.sql");
    await tryExecuteFile(db, idcaOrderFeeTrackingPath, "idca_order_fee_tracking");

    // IDCA trace 098: add observational extrema and confirmed entry provenance.
    // No backfill or trading configuration change. Deploy only after the
    // authorized database backup and migration precheck.
    const idcaCycleTracePath = path.resolve(process.cwd(), "db", "migrations", "098_idca_cycle_trace.sql");
    await tryExecuteFile(db, idcaCycleTracePath, "idca_cycle_trace");

    // ============================================================
    // FISCO REBUILD & RECONCILIATION (043)
    // Staging tables, backup tables, rebuild run tracking,
    // and reconciliation tables for controlled FISCO rebuilds.
    // All statements use IF NOT EXISTS — fully idempotent.
    // ============================================================
    console.log("[migrate] Applying 043_fisco_rebuild_reconciliation...");
    const fiscoRebuildPath = path.resolve(process.cwd(), "db", "migrations", "043_fisco_rebuild_reconciliation.sql");
    await tryExecuteFile(db, fiscoRebuildPath, "fisco_rebuild_reconciliation");
    console.log("[migrate] 043_fisco_rebuild_reconciliation OK");

    // ============================================================
    // FISCO OPENING BALANCES + FETCH STATS (044)
    // Adds fisco_opening_balances table for manual opening lots,
    // and fetch_stats_json column to fisco_rebuild_runs.
    // ============================================================
    console.log("[migrate] Applying 044_fisco_opening_balances...");
    const fiscoOpeningBalancesPath = path.resolve(process.cwd(), "db", "migrations", "044_fisco_opening_balances.sql");
    await tryExecuteFile(db, fiscoOpeningBalancesPath, "fisco_opening_balances");
    console.log("[migrate] 044_fisco_opening_balances OK");

    // ============================================================
    // FISCO TRANSFER LINKS + EXTERNAL STATEMENT ITEMS (045)
    // fisco_external_statement_items: non-API movements (RevolutX withdrawals, etc.)
    // fisco_transfer_links: links a withdrawal to a deposit on another exchange
    // Enables OK_INTERNAL_TRANSFER status in reconciliation (no fake trade_sell)
    // ============================================================
    console.log("[migrate] Applying 045_fisco_transfer_links...");
    const fiscoTransferLinksPath = path.resolve(process.cwd(), "db", "migrations", "045_fisco_transfer_links.sql");
    await tryExecuteFile(db, fiscoTransferLinksPath, "fisco_transfer_links");
    console.log("[migrate] 045_fisco_transfer_links OK");

    // ============================================================
    // FISCO CONSERVATIVE EXTERNAL DISPOSAL (046)
    // Adds classification, taxable, and disposal columns to
    // fisco_external_statement_items so unmatched withdrawals
    // can be auto-closed as conservative_external_disposal.
    // ============================================================
    console.log("[migrate] Applying 046_fisco_conservative_disposal...");
    const fiscoConservativePath = path.resolve(process.cwd(), "db", "migrations", "046_fisco_conservative_disposal.sql");
    await tryExecuteFile(db, fiscoConservativePath, "fisco_conservative_disposal");
    console.log("[migrate] 046_fisco_conservative_disposal OK");

    // ============================================================
    // TIMESTOP SMART DEFERRAL (048)
    // - soft_mode=true for ALL time_stop_config rows
    // - adds min_profit_pct_to_exit (default 0.25%)
    // - adds normalized_reason to dry_run_trades
    // - backfills normalized_reason for existing sell rows
    // ============================================================
    console.log("[migrate] Applying 048_timestop_smart_deferral...");
    const timestopDeferralPath = path.resolve(process.cwd(), "db", "migrations", "048_timestop_smart_deferral.sql");
    await tryExecuteFile(db, timestopDeferralPath, "timestop_smart_deferral");
    console.log("[migrate] 048_timestop_smart_deferral OK");

    // ============================================================
    // DRY RUN AUDIT COLUMNS (049)
    // - adds excluded_from_pnl, exclusion_reason, excluded_at, audit_batch_id
    // - creates dry_run_trades_archive table for duplicate storage
    // - enables SPOT DRY RUN cleanup without deleting history
    // ============================================================
    console.log("[migrate] Applying 049_dryrun_audit_columns...");
    const dryrunAuditPath = path.resolve(process.cwd(), "db", "migrations", "049_dryrun_audit_columns.sql");
    await tryExecuteFile(db, dryrunAuditPath, "dryrun_audit_columns");
    console.log("[migrate] 049_dryrun_audit_columns OK");

    // ============================================================
    // TRACKED MIGRATIONS (051+)
    // Uses AutoMigrationRunner: advisory lock + transactions + schema_migrations table.
    // These migrations throw on failure — the app will NOT start if they fail.
    // Includes 071_grid_cycle_target_sell for Grid Isolated target SELL columns.
    // ============================================================
    console.log("[migrate] Running tracked migrations...");
    const { AutoMigrationRunner } = await import("../server/services/AutoMigrationRunner");
    const autoRunner = new AutoMigrationRunner(pool);
    const trackedMigrations = [
      "051_autotuning_training_trades_extension",
      "052_autotuning_trade_snapshots",
      "053_autotuning_trade_metrics",
      "054_autotuning_strategy_profiles",
      "055_autotuning_tuning_proposals",
      "056_ai_shadow_decisions",
      "057_idca_hybrid_intelligent_layers",
      "058_ai_effective_decision_context",
      "059_fisco_v2_import_config",
      "060_idca_hybrid_grid_traceability",
      "061_audit_tables",
      "062_capital_efficiency_gate",
      "063_grid_isolated",
      "064_grid_wallet_execution",
      "065_telegram_global_config",
      "066_telegram_bot_tokens",
      "067_telegram_alert_rules",
      "068_disable_legacy_alert_rules",
      "069_grid_compact_range_control",
      "070_grid_adaptive_smart_range",
      "071_grid_cycle_target_sell",
      "072_grid_maker_only_defaults",
      "073_grid_cycle_exit_policy_v2",
      "074_grid_exit_runtime_config_and_maker_state",
      "075_grid_circuit_breaker_persistence",
      "076_grid_open_cycles_range_status_index",
      "077_grid_circuit_breaker_full",
      "078_grid_buy_maker_lifecycle",
      "079_grid_cycle_forensic_review_state",
      "094_grid_protective_taker_fallback",
    ].map((name) => ({
      id: name,
      filePath: path.resolve(process.cwd(), "db", "migrations", `${name}.sql`),
    }));
    await autoRunner.run(trackedMigrations);

    console.log("[migrate] Migration completed successfully!");
    await pool.end();
    process.exit(0);
  } catch (error) {
    console.error("[migrate] Migration failed:", error);
    await pool.end();
    process.exit(1);
  }
}

runMigration();
