--
-- PostgreSQL database dump
--

\restrict Oa91BnNedlOhdjO2kDGGa0bIta7chAgoeSQIdX3MVzJC3csJGFMO8PTFgvDIz3u

-- Dumped from database version 16.11
-- Dumped by pg_dump version 16.11

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: pgcrypto; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;


--
-- Name: EXTENSION pgcrypto; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pgcrypto IS 'cryptographic functions';


--
-- Name: cleanup_audit_tables(integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cleanup_audit_tables(snapshot_retention_days integer DEFAULT 365, timeline_noncritical_retention_days integer DEFAULT 90) RETURNS TABLE(snapshots_deleted bigint, timeline_noncritical_deleted bigint)
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_snapshots_del BIGINT := 0;
  v_timeline_del  BIGINT := 0;
BEGIN
  -- Delete old snapshots beyond retention
  DELETE FROM audit_trade_snapshots
  WHERE ts < NOW() - (snapshot_retention_days || ' days')::INTERVAL;
  GET DIAGNOSTICS v_snapshots_del = ROW_COUNT;

  -- Delete non-critical timeline events beyond retention
  DELETE FROM audit_timeline_events
  WHERE is_critical = FALSE
    AND ts < NOW() - (timeline_noncritical_retention_days || ' days')::INTERVAL;
  GET DIAGNOSTICS v_timeline_del = ROW_COUNT;

  RETURN QUERY SELECT v_snapshots_del, v_timeline_del;
END;
$$;


--
-- Name: cleanup_old_idca_hybrid_state(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cleanup_old_idca_hybrid_state() RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM idca_hybrid_state WHERE updated_at < NOW() - INTERVAL '60 days';
  DELETE FROM idca_grid_legs   WHERE updated_at < NOW() - INTERVAL '90 days'
    AND status IN ('cancelled', 'closed');
  DELETE FROM idca_hybrid_events WHERE ts < NOW() - INTERVAL '90 days';
END;
$$;


--
-- Name: cleanup_old_smart_exit_state(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cleanup_old_smart_exit_state() RETURNS integer
    LANGUAGE plpgsql
    AS $$
DECLARE
  deleted_count INTEGER;
BEGIN
  DELETE FROM smart_exit_state
  WHERE updated_at < NOW() - INTERVAL '30 days';
  
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;


--
-- Name: cleanup_old_telegram_alert_dedupe(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cleanup_old_telegram_alert_dedupe() RETURNS integer
    LANGUAGE plpgsql
    AS $$
DECLARE
  deleted_count INTEGER;
BEGIN
  DELETE FROM telegram_alert_dedupe
  WHERE last_sent_at < NOW() - INTERVAL '7 days';
  
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;


--
-- Name: fisco_mark_stale_rebuilds(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fisco_mark_stale_rebuilds() RETURNS integer
    LANGUAGE plpgsql
    AS $$
DECLARE
  updated_count INTEGER;
BEGIN
  UPDATE fisco_rebuild_runs
  SET
    status       = 'failed_stale',
    completed_at = NOW(),
    errors_json  = jsonb_build_array(
      jsonb_build_object(
        'code',    'STALE_REBUILD_TIMEOUT',
        'phase',   'unknown',
        'message', 'Rebuild run exceeded 15-minute timeout without completing',
        'detail',  'started_at=' || started_at::text
      )
    )
  WHERE status = 'running'
    AND started_at < NOW() - INTERVAL '15 minutes';

  GET DIAGNOSTICS updated_count = ROW_COUNT;
  RETURN updated_count;
END;
$$;


--
-- Name: update_fisco_auto_sync_jobs_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_fisco_auto_sync_jobs_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;


--
-- Name: update_market_candles_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_market_candles_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;


--
-- Name: update_smart_exit_state_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_smart_exit_state_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;


--
-- Name: update_telegram_alert_dedupe_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_telegram_alert_dedupe_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;


--
-- Name: update_telegram_alert_rules_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_telegram_alert_rules_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;


--
-- Name: update_telegram_bot_tokens_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_telegram_bot_tokens_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;


--
-- Name: update_updated_at_column(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_updated_at_column() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: ai_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_config (
    id integer NOT NULL,
    filter_enabled boolean DEFAULT false,
    shadow_enabled boolean DEFAULT false,
    model_path text,
    model_version text,
    last_train_ts timestamp without time zone,
    last_backfill_ts timestamp without time zone,
    last_backfill_error text,
    last_backfill_discard_reasons_json jsonb,
    last_train_error text,
    n_samples integer DEFAULT 0,
    threshold numeric(5,4) DEFAULT 0.60,
    metrics_json jsonb,
    updated_at timestamp without time zone DEFAULT now()
);


--
-- Name: ai_config_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ai_config_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ai_config_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ai_config_id_seq OWNED BY public.ai_config.id;


--
-- Name: ai_shadow_decisions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_shadow_decisions (
    id integer NOT NULL,
    trade_id text NOT NULL,
    ts timestamp without time zone DEFAULT now(),
    score numeric(5,4) DEFAULT 0 NOT NULL,
    threshold numeric(5,4) DEFAULT 0.6 NOT NULL,
    would_block boolean DEFAULT false NOT NULL,
    final_pnl_net numeric(18,8),
    pair text,
    signal text,
    action text,
    confidence numeric(6,4),
    would_allow boolean DEFAULT false NOT NULL,
    reason text,
    model_version text,
    features_json jsonb,
    source_context_id text,
    outcome_status text,
    linked_trade_id text,
    realized_pnl_usd numeric(18,8),
    evaluated_at timestamp with time zone,
    metadata_json jsonb,
    effective_decision_context_json jsonb
);


--
-- Name: ai_shadow_decisions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ai_shadow_decisions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ai_shadow_decisions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ai_shadow_decisions_id_seq OWNED BY public.ai_shadow_decisions.id;


--
-- Name: alert_throttle; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.alert_throttle (
    id integer NOT NULL,
    key text NOT NULL,
    last_alert_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: alert_throttle_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.alert_throttle_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: alert_throttle_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.alert_throttle_id_seq OWNED BY public.alert_throttle.id;


--
-- Name: ama_audit_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_audit_events (
    id integer NOT NULL,
    event_name text NOT NULL,
    cycle_id text,
    tranche_id text,
    mandate_id text,
    policy_id text,
    severity text DEFAULT 'INFO'::text NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: ama_audit_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_audit_events_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_audit_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_audit_events_id_seq OWNED BY public.ama_audit_events.id;


--
-- Name: ama_cooldown_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_cooldown_state (
    id integer NOT NULL,
    cycle_id text NOT NULL,
    last_tranche_at timestamp with time zone,
    cooldown_ends_at timestamp with time zone,
    cooldown_policy text DEFAULT '1_daily'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: ama_cooldown_state_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_cooldown_state_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_cooldown_state_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_cooldown_state_id_seq OWNED BY public.ama_cooldown_state.id;


--
-- Name: ama_cycles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_cycles (
    id integer NOT NULL,
    cycle_id text NOT NULL,
    asset text DEFAULT 'BTC'::text NOT NULL,
    pair text DEFAULT 'BTC/USD'::text NOT NULL,
    mode text DEFAULT 'OFF'::text NOT NULL,
    state text DEFAULT 'OBSERVING'::text NOT NULL,
    high_water_mark numeric(18,8),
    ceiling_confirmed_at timestamp with time zone,
    cycle_low numeric(18,8),
    cycle_low_at timestamp with time zone,
    max_drop_pct numeric(10,4),
    current_drop_pct numeric(10,4),
    rebound_from_low_pct numeric(10,4),
    budget_usd numeric(18,2) DEFAULT 0 NOT NULL,
    deployed_usd numeric(18,2) DEFAULT 0 NOT NULL,
    reserved_usd numeric(18,2) DEFAULT 0 NOT NULL,
    accumulated_quantity numeric(18,8) DEFAULT 0 NOT NULL,
    average_cost_basis numeric(18,8),
    active_policy_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    closed_at timestamp with time zone,
    free_usd numeric(18,2) DEFAULT 0 NOT NULL,
    CONSTRAINT ama_cycles_accumulated_quantity_check CHECK ((accumulated_quantity >= (0)::numeric)),
    CONSTRAINT ama_cycles_asset_check CHECK ((asset = ANY (ARRAY['BTC'::text, 'ETH'::text]))),
    CONSTRAINT ama_cycles_budget_usd_check CHECK ((budget_usd >= (0)::numeric)),
    CONSTRAINT ama_cycles_deployed_usd_check CHECK ((deployed_usd >= (0)::numeric)),
    CONSTRAINT ama_cycles_free_usd_check CHECK ((free_usd >= (0)::numeric)),
    CONSTRAINT ama_cycles_reserved_usd_check CHECK ((reserved_usd >= (0)::numeric)),
    CONSTRAINT chk_ama_cycles_budget CHECK ((((deployed_usd + reserved_usd) <= budget_usd) AND (free_usd >= (0)::numeric) AND (((deployed_usd + reserved_usd) + free_usd) <= budget_usd)))
);


--
-- Name: ama_cycles_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_cycles_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_cycles_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_cycles_id_seq OWNED BY public.ama_cycles.id;


--
-- Name: ama_hwm_bootstrap; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_hwm_bootstrap (
    id integer DEFAULT 1 NOT NULL,
    pair text DEFAULT 'BTC/USD'::text NOT NULL,
    hwm numeric(18,8),
    hwm_timestamp timestamp with time zone,
    bootstrap_status text DEFAULT 'PENDING'::text NOT NULL,
    data_coverage_pct numeric(5,2) DEFAULT 0,
    candles_processed integer DEFAULT 0,
    candles_total integer DEFAULT 0,
    error_message text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_hwm_bootstrap_bootstrap_status_check CHECK ((bootstrap_status = ANY (ARRAY['PENDING'::text, 'IN_PROGRESS'::text, 'COMPLETED'::text, 'FAILED'::text]))),
    CONSTRAINT chk_ama_hwm_singleton CHECK ((id = 1))
);


--
-- Name: ama_hwm_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_hwm_records (
    id integer NOT NULL,
    cycle_id text NOT NULL,
    authoritative_cycle_hwm numeric(18,8) NOT NULL,
    rolling_high numeric(18,8) NOT NULL,
    state text DEFAULT 'CANDIDATE'::text NOT NULL,
    confirmed_at timestamp with time zone,
    superseded_at timestamp with time zone,
    invalidated_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_hwm_records_authoritative_cycle_hwm_check CHECK ((authoritative_cycle_hwm > (0)::numeric)),
    CONSTRAINT ama_hwm_records_rolling_high_check CHECK ((rolling_high > (0)::numeric)),
    CONSTRAINT ama_hwm_records_state_check CHECK ((state = ANY (ARRAY['CANDIDATE'::text, 'CONFIRMING'::text, 'CONFIRMED'::text, 'FROZEN'::text, 'SUPERSEDED'::text, 'INVALIDATED'::text])))
);


--
-- Name: ama_hwm_records_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_hwm_records_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_hwm_records_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_hwm_records_id_seq OWNED BY public.ama_hwm_records.id;


--
-- Name: ama_lab_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_lab_sessions (
    id integer NOT NULL,
    lab_session_id text NOT NULL,
    asset text DEFAULT 'BTC'::text NOT NULL,
    pair text DEFAULT 'BTC/USD'::text NOT NULL,
    scenario_name text NOT NULL,
    config_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'CREATED'::text NOT NULL,
    result_json jsonb,
    total_tranches_planned integer DEFAULT 0 NOT NULL,
    total_tranches_simulated integer DEFAULT 0 NOT NULL,
    total_usd_simulated numeric(18,2) DEFAULT 0 NOT NULL,
    final_quantity numeric(18,8) DEFAULT 0 NOT NULL,
    final_value_usd numeric(18,2),
    error_message text,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_lab_sessions_asset_check CHECK ((asset = ANY (ARRAY['BTC'::text, 'ETH'::text]))),
    CONSTRAINT ama_lab_sessions_status_check CHECK ((status = ANY (ARRAY['CREATED'::text, 'RUNNING'::text, 'COMPLETED'::text, 'FAILED'::text])))
);


--
-- Name: ama_lab_sessions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_lab_sessions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_lab_sessions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_lab_sessions_id_seq OWNED BY public.ama_lab_sessions.id;


--
-- Name: ama_lab_tranche_results; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_lab_tranche_results (
    id integer NOT NULL,
    lab_session_id text NOT NULL,
    tranche_index integer NOT NULL,
    tranche_type text NOT NULL,
    trigger_drop_pct numeric(10,4) NOT NULL,
    activation_price numeric(18,8),
    amount_usd numeric(18,2) DEFAULT 0 NOT NULL,
    simulated_quantity numeric(18,8) DEFAULT 0 NOT NULL,
    simulated_fill_price numeric(18,8),
    status text DEFAULT 'PLANNED'::text NOT NULL,
    eligibility_reasons jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_lab_tranche_results_status_check CHECK ((status = ANY (ARRAY['PLANNED'::text, 'ELIGIBLE'::text, 'SIMULATED_FILLED'::text, 'SKIPPED'::text, 'REJECTED'::text]))),
    CONSTRAINT ama_lab_tranche_results_tranche_index_check CHECK ((tranche_index >= 0))
);


--
-- Name: ama_lab_tranche_results_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_lab_tranche_results_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_lab_tranche_results_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_lab_tranche_results_id_seq OWNED BY public.ama_lab_tranche_results.id;


--
-- Name: ama_mode_change_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_mode_change_log (
    id integer NOT NULL,
    from_mode text NOT NULL,
    to_mode text NOT NULL,
    changed_by text NOT NULL,
    reason text,
    previous_kill_switch boolean DEFAULT false NOT NULL,
    new_kill_switch boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: ama_mode_change_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_mode_change_log_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_mode_change_log_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_mode_change_log_id_seq OWNED BY public.ama_mode_change_log.id;


--
-- Name: ama_pre_trade_gates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_pre_trade_gates (
    id integer NOT NULL,
    gate_id text NOT NULL,
    cycle_id text NOT NULL,
    tranche_id text NOT NULL,
    gate_type text NOT NULL,
    passed boolean NOT NULL,
    reason text,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    evaluated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_pre_trade_gates_gate_type_check CHECK ((gate_type = ANY (ARRAY['AUTHORIZATION'::text, 'KILL_SWITCH'::text, 'AUTO_BLOCK'::text, 'BUDGET'::text, 'COOLDOWN'::text, 'SPREAD'::text, 'DATA_QUALITY'::text, 'RECONCILIATION'::text])))
);


--
-- Name: ama_pre_trade_gates_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_pre_trade_gates_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_pre_trade_gates_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_pre_trade_gates_id_seq OWNED BY public.ama_pre_trade_gates.id;


--
-- Name: ama_real_authorization; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_real_authorization (
    id integer DEFAULT 1 NOT NULL,
    authorized_mode text DEFAULT 'NONE'::text NOT NULL,
    authorized_by text NOT NULL,
    authorized_at timestamp with time zone NOT NULL,
    revoked_by text,
    revoked_at timestamp with time zone,
    is_active boolean DEFAULT false NOT NULL,
    max_capital_usd numeric(18,2) DEFAULT 0 NOT NULL,
    max_single_tranche_usd numeric(18,2) DEFAULT 0 NOT NULL,
    max_tranches_per_cycle integer DEFAULT 0 NOT NULL,
    expires_at timestamp with time zone,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_real_authorization_authorized_mode_check CHECK ((authorized_mode = ANY (ARRAY['NONE'::text, 'REAL_LIMITED'::text]))),
    CONSTRAINT ama_real_authorization_max_capital_usd_check CHECK ((max_capital_usd >= (0)::numeric)),
    CONSTRAINT ama_real_authorization_max_single_tranche_usd_check CHECK ((max_single_tranche_usd >= (0)::numeric)),
    CONSTRAINT ama_real_authorization_max_tranches_per_cycle_check CHECK ((max_tranches_per_cycle >= 0)),
    CONSTRAINT chk_ama_real_auth_mode CHECK ((authorized_mode <> 'REAL_FULL'::text)),
    CONSTRAINT chk_ama_real_auth_singleton CHECK ((id = 1))
);


--
-- Name: ama_real_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_real_state (
    id integer DEFAULT 1 NOT NULL,
    operational_state text DEFAULT 'NOT_READY'::text NOT NULL,
    previous_state text,
    transition_reason text,
    transitioned_at timestamp with time zone,
    transitioned_by text,
    requires_manual_resume boolean DEFAULT false NOT NULL,
    auto_block_reason text,
    kill_switch_active boolean DEFAULT false NOT NULL,
    kill_switch_reason text,
    kill_switch_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_real_state_operational_state_check CHECK ((operational_state = ANY (ARRAY['NOT_READY'::text, 'READY_DISABLED'::text, 'ARMED'::text, 'ACTIVE'::text, 'PAUSED_BY_USER'::text, 'PAUSED_BY_RESTART'::text, 'DISABLED_BY_USER'::text, 'AUTO_BLOCKED'::text, 'KILL_SWITCHED'::text, 'EXPIRED'::text]))),
    CONSTRAINT chk_ama_real_state_singleton CHECK ((id = 1))
);


--
-- Name: ama_reconciliation_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_reconciliation_log (
    id integer NOT NULL,
    reconciliation_id text NOT NULL,
    cycle_id text,
    status text NOT NULL,
    expected_state jsonb NOT NULL,
    actual_state jsonb NOT NULL,
    discrepancies jsonb DEFAULT '[]'::jsonb NOT NULL,
    resolved boolean DEFAULT false NOT NULL,
    resolved_by text,
    resolved_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_reconciliation_log_status_check CHECK ((status = ANY (ARRAY['MATCH'::text, 'MISMATCH'::text, 'PENDING'::text, 'FAILED'::text])))
);


--
-- Name: ama_reconciliation_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_reconciliation_log_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_reconciliation_log_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_reconciliation_log_id_seq OWNED BY public.ama_reconciliation_log.id;


--
-- Name: ama_replay_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_replay_events (
    id integer NOT NULL,
    replay_run_id text NOT NULL,
    event_seq integer NOT NULL,
    event_type text NOT NULL,
    timestamp_simulated timestamp with time zone NOT NULL,
    price numeric(18,8),
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_replay_events_event_seq_check CHECK ((event_seq >= 0))
);


--
-- Name: ama_replay_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_replay_events_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_replay_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_replay_events_id_seq OWNED BY public.ama_replay_events.id;


--
-- Name: ama_replay_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_replay_runs (
    id integer NOT NULL,
    replay_run_id text NOT NULL,
    asset text DEFAULT 'BTC'::text NOT NULL,
    pair text DEFAULT 'BTC/USD'::text NOT NULL,
    start_date date NOT NULL,
    end_date date NOT NULL,
    initial_capital_usd numeric(18,2) DEFAULT 0 NOT NULL,
    status text DEFAULT 'QUEUED'::text NOT NULL,
    config_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    result_json jsonb,
    total_tranches_executed integer DEFAULT 0 NOT NULL,
    total_usd_deployed numeric(18,2) DEFAULT 0 NOT NULL,
    final_quantity numeric(18,8) DEFAULT 0 NOT NULL,
    final_value_usd numeric(18,2),
    error_message text,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_replay_runs_asset_check CHECK ((asset = ANY (ARRAY['BTC'::text, 'ETH'::text]))),
    CONSTRAINT ama_replay_runs_initial_capital_usd_check CHECK ((initial_capital_usd >= (0)::numeric)),
    CONSTRAINT ama_replay_runs_status_check CHECK ((status = ANY (ARRAY['QUEUED'::text, 'RUNNING'::text, 'COMPLETED'::text, 'FAILED'::text, 'CANCELLED'::text]))),
    CONSTRAINT chk_ama_replay_dates CHECK ((end_date >= start_date))
);


--
-- Name: ama_replay_runs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_replay_runs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_replay_runs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_replay_runs_id_seq OWNED BY public.ama_replay_runs.id;


--
-- Name: ama_resolved_policies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_resolved_policies (
    id integer NOT NULL,
    policy_id text NOT NULL,
    mandate_id text NOT NULL,
    asset text DEFAULT 'BTC'::text NOT NULL,
    policy_version integer DEFAULT 1 NOT NULL,
    user_inputs jsonb NOT NULL,
    resolved_parameters jsonb NOT NULL,
    resolver_version text DEFAULT '1.0.0'::text NOT NULL,
    strategy_version text DEFAULT '1.0.0'::text NOT NULL,
    policy_hash text NOT NULL,
    status text DEFAULT 'DRAFT'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    approved_at timestamp with time zone,
    activated_at timestamp with time zone,
    effective_from timestamp with time zone,
    superseded_at timestamp with time zone,
    CONSTRAINT ama_resolved_policies_asset_check CHECK ((asset = ANY (ARRAY['BTC'::text, 'ETH'::text]))),
    CONSTRAINT ama_resolved_policies_policy_version_check CHECK ((policy_version > 0)),
    CONSTRAINT chk_ama_policies_status CHECK ((status = ANY (ARRAY['DRAFT'::text, 'RESOLVED'::text, 'ACTIVE'::text, 'SUPERSEDED'::text, 'RETIRED'::text])))
);


--
-- Name: ama_resolved_policies_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_resolved_policies_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_resolved_policies_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_resolved_policies_id_seq OWNED BY public.ama_resolved_policies.id;


--
-- Name: ama_restart_recovery; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_restart_recovery (
    id integer NOT NULL,
    recovery_id text NOT NULL,
    trigger text NOT NULL,
    previous_mode text,
    previous_state text,
    previous_cycle_id text,
    actions_taken jsonb DEFAULT '[]'::jsonb NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_restart_recovery_status_check CHECK ((status = ANY (ARRAY['PENDING'::text, 'IN_PROGRESS'::text, 'COMPLETED'::text, 'FAILED'::text]))),
    CONSTRAINT ama_restart_recovery_trigger_check CHECK ((trigger = ANY (ARRAY['PROCESS_RESTART'::text, 'CRASH_RECOVERY'::text, 'MANUAL_RECOVERY'::text])))
);


--
-- Name: ama_restart_recovery_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_restart_recovery_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_restart_recovery_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_restart_recovery_id_seq OWNED BY public.ama_restart_recovery.id;


--
-- Name: ama_runtime_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_runtime_state (
    id integer DEFAULT 1 NOT NULL,
    mode text DEFAULT 'OFF'::text NOT NULL,
    state text DEFAULT 'OBSERVING'::text NOT NULL,
    protection_state text,
    kill_switch_active boolean DEFAULT false NOT NULL,
    auto_block_active boolean DEFAULT false NOT NULL,
    auto_block_reason text,
    active_cycle_id text,
    active_mandate_id text,
    active_policy_id text,
    last_tick_at timestamp with time zone,
    last_reconciliation_at timestamp with time zone,
    restart_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_runtime_state_mode_check CHECK ((mode = ANY (ARRAY['OFF'::text, 'LAB'::text, 'REPLAY'::text, 'SHADOW_SCENARIO'::text, 'SHADOW_LIVE'::text, 'REAL_LIMITED'::text, 'REAL_FULL'::text]))),
    CONSTRAINT chk_ama_runtime_singleton CHECK ((id = 1))
);


--
-- Name: ama_scheduler_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_scheduler_state (
    id integer DEFAULT 1 NOT NULL,
    current_mode text DEFAULT 'OFF'::text NOT NULL,
    last_tick_at timestamp with time zone,
    last_cycle_id text,
    tick_count integer DEFAULT 0 NOT NULL,
    error_count integer DEFAULT 0 NOT NULL,
    last_error text,
    advisory_lock_held boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chk_ama_scheduler_singleton CHECK ((id = 1))
);


--
-- Name: ama_shadow_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_shadow_orders (
    id integer NOT NULL,
    order_id text NOT NULL,
    cycle_id text NOT NULL,
    tranche_id text NOT NULL,
    pair text NOT NULL,
    side text NOT NULL,
    order_type text NOT NULL,
    price numeric(18,8) NOT NULL,
    quantity numeric(18,8) NOT NULL,
    amount_usd numeric(18,2) NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    simulated_fill_price numeric(18,8),
    simulated_fill_timestamp timestamp with time zone,
    rejection_reason text,
    shadow_mode text NOT NULL,
    scenario_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_shadow_orders_amount_usd_check CHECK ((amount_usd > (0)::numeric)),
    CONSTRAINT ama_shadow_orders_order_type_check CHECK ((order_type = ANY (ARRAY['LIMIT_MAKER'::text, 'LIMIT_TAKER'::text]))),
    CONSTRAINT ama_shadow_orders_price_check CHECK ((price > (0)::numeric)),
    CONSTRAINT ama_shadow_orders_quantity_check CHECK ((quantity > (0)::numeric)),
    CONSTRAINT ama_shadow_orders_shadow_mode_check CHECK ((shadow_mode = ANY (ARRAY['SHADOW_SCENARIO'::text, 'SHADOW_LIVE'::text]))),
    CONSTRAINT ama_shadow_orders_side_check CHECK ((side = ANY (ARRAY['BUY'::text, 'SELL'::text]))),
    CONSTRAINT ama_shadow_orders_status_check CHECK ((status = ANY (ARRAY['PENDING'::text, 'SIMULATED_EXECUTED'::text, 'SIMULATED_FILLED'::text, 'SIMULATED_REJECTED'::text, 'EXPIRED'::text])))
);


--
-- Name: ama_shadow_orders_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_shadow_orders_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_shadow_orders_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_shadow_orders_id_seq OWNED BY public.ama_shadow_orders.id;


--
-- Name: ama_shadow_reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_shadow_reports (
    id integer NOT NULL,
    report_id text NOT NULL,
    scenario_id text,
    shadow_mode text NOT NULL,
    total_orders integer DEFAULT 0 NOT NULL,
    filled integer DEFAULT 0 NOT NULL,
    rejected integer DEFAULT 0 NOT NULL,
    expired integer DEFAULT 0 NOT NULL,
    pending integer DEFAULT 0 NOT NULL,
    total_simulated_usd numeric(18,2) DEFAULT 0 NOT NULL,
    total_simulated_quantity numeric(18,8) DEFAULT 0 NOT NULL,
    average_fill_price numeric(18,8),
    slippage_pct numeric(10,4),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_shadow_reports_shadow_mode_check CHECK ((shadow_mode = ANY (ARRAY['SHADOW_SCENARIO'::text, 'SHADOW_LIVE'::text])))
);


--
-- Name: ama_shadow_reports_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_shadow_reports_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_shadow_reports_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_shadow_reports_id_seq OWNED BY public.ama_shadow_reports.id;


--
-- Name: ama_shadow_scenarios; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_shadow_scenarios (
    id integer NOT NULL,
    scenario_id text NOT NULL,
    name text NOT NULL,
    description text,
    asset text DEFAULT 'BTC'::text NOT NULL,
    pair text DEFAULT 'BTC/USD'::text NOT NULL,
    config_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'DRAFT'::text NOT NULL,
    total_orders integer DEFAULT 0 NOT NULL,
    total_filled integer DEFAULT 0 NOT NULL,
    total_simulated_usd numeric(18,2) DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_shadow_scenarios_asset_check CHECK ((asset = ANY (ARRAY['BTC'::text, 'ETH'::text]))),
    CONSTRAINT ama_shadow_scenarios_status_check CHECK ((status = ANY (ARRAY['DRAFT'::text, 'ACTIVE'::text, 'PAUSED'::text, 'COMPLETED'::text, 'ARCHIVED'::text])))
);


--
-- Name: ama_shadow_scenarios_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_shadow_scenarios_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_shadow_scenarios_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_shadow_scenarios_id_seq OWNED BY public.ama_shadow_scenarios.id;


--
-- Name: ama_state_transitions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_state_transitions (
    id integer NOT NULL,
    cycle_id text,
    from_state text NOT NULL,
    to_state text NOT NULL,
    reason text,
    metadata jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: ama_state_transitions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_state_transitions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_state_transitions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_state_transitions_id_seq OWNED BY public.ama_state_transitions.id;


--
-- Name: ama_tranche_fill_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_tranche_fill_events (
    id integer NOT NULL,
    fill_event_id text NOT NULL,
    idempotency_key text NOT NULL,
    tranche_id text NOT NULL,
    cycle_id text NOT NULL,
    asset text NOT NULL,
    policy_id text NOT NULL,
    policy_version integer NOT NULL,
    seed_tranche_index integer NOT NULL,
    executed_amount_usd numeric(18,2) NOT NULL,
    executed_quantity numeric(18,8) NOT NULL,
    executed_at timestamp with time zone NOT NULL,
    fill_status text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_tranche_fill_events_asset_check CHECK ((asset = ANY (ARRAY['BTC'::text, 'ETH'::text]))),
    CONSTRAINT ama_tranche_fill_events_executed_amount_usd_check CHECK ((executed_amount_usd > (0)::numeric)),
    CONSTRAINT ama_tranche_fill_events_executed_quantity_check CHECK ((executed_quantity > (0)::numeric)),
    CONSTRAINT ama_tranche_fill_events_fill_status_check CHECK ((fill_status = ANY (ARRAY['PARTIAL'::text, 'FILLED'::text]))),
    CONSTRAINT ama_tranche_fill_events_policy_version_check CHECK ((policy_version > 0)),
    CONSTRAINT ama_tranche_fill_events_seed_tranche_index_check CHECK ((seed_tranche_index >= 0))
);


--
-- Name: ama_tranche_fill_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_tranche_fill_events_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_tranche_fill_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_tranche_fill_events_id_seq OWNED BY public.ama_tranche_fill_events.id;


--
-- Name: ama_tranche_plans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_tranche_plans (
    id integer NOT NULL,
    plan_id text NOT NULL,
    cycle_id text NOT NULL,
    asset text DEFAULT 'BTC'::text NOT NULL,
    policy_id text NOT NULL,
    policy_version integer DEFAULT 1 NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    planned_purchase_count integer DEFAULT 0 NOT NULL,
    mandatory_reserve_usd numeric(18,2) DEFAULT 0 NOT NULL,
    deployable_cycle_capital_usd numeric(18,2) DEFAULT 0 NOT NULL,
    hwm_price numeric(18,8) NOT NULL,
    hwm_timestamp timestamp with time zone NOT NULL,
    as_of_confirmed_close_price numeric(18,8) NOT NULL,
    as_of_confirmed_close_timestamp timestamp with time zone NOT NULL,
    effective_deployment_pct numeric(10,4) NOT NULL,
    effective_reserve_pct numeric(10,4) NOT NULL,
    effective_deployable_pct numeric(10,4) NOT NULL,
    risk_overlay_multiplier numeric(10,6) DEFAULT 1 NOT NULL,
    plan_hash text NOT NULL,
    candidate_tranches jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ama_tranche_plans_as_of_confirmed_close_price_check CHECK ((as_of_confirmed_close_price > (0)::numeric)),
    CONSTRAINT ama_tranche_plans_asset_check CHECK ((asset = ANY (ARRAY['BTC'::text, 'ETH'::text]))),
    CONSTRAINT ama_tranche_plans_deployable_cycle_capital_usd_check CHECK ((deployable_cycle_capital_usd >= (0)::numeric)),
    CONSTRAINT ama_tranche_plans_effective_deployable_pct_check CHECK (((effective_deployable_pct >= (0)::numeric) AND (effective_deployable_pct <= (100)::numeric))),
    CONSTRAINT ama_tranche_plans_effective_deployment_pct_check CHECK (((effective_deployment_pct >= (0)::numeric) AND (effective_deployment_pct <= (100)::numeric))),
    CONSTRAINT ama_tranche_plans_effective_reserve_pct_check CHECK (((effective_reserve_pct >= (0)::numeric) AND (effective_reserve_pct <= (100)::numeric))),
    CONSTRAINT ama_tranche_plans_hwm_price_check CHECK ((hwm_price > (0)::numeric)),
    CONSTRAINT ama_tranche_plans_mandatory_reserve_usd_check CHECK ((mandatory_reserve_usd >= (0)::numeric)),
    CONSTRAINT ama_tranche_plans_planned_purchase_count_check CHECK ((planned_purchase_count >= 0)),
    CONSTRAINT ama_tranche_plans_policy_version_check CHECK ((policy_version > 0)),
    CONSTRAINT ama_tranche_plans_risk_overlay_multiplier_check CHECK (((risk_overlay_multiplier > (0)::numeric) AND (risk_overlay_multiplier <= (1)::numeric))),
    CONSTRAINT ama_tranche_plans_version_check CHECK ((version > 0)),
    CONSTRAINT chk_ama_plans_deployable_le_100_minus_reserve CHECK ((effective_deployable_pct <= ((100)::numeric - effective_reserve_pct))),
    CONSTRAINT chk_ama_plans_deployable_le_deployment CHECK ((effective_deployable_pct <= effective_deployment_pct)),
    CONSTRAINT chk_ama_plans_ts_order CHECK ((as_of_confirmed_close_timestamp > hwm_timestamp))
);


--
-- Name: ama_tranche_plans_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_tranche_plans_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_tranche_plans_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_tranche_plans_id_seq OWNED BY public.ama_tranche_plans.id;


--
-- Name: ama_tranches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_tranches (
    id integer NOT NULL,
    tranche_id text NOT NULL,
    cycle_id text NOT NULL,
    plan_id text,
    type text NOT NULL,
    status text DEFAULT 'CREATED'::text NOT NULL,
    planned_amount_usd numeric(18,2) DEFAULT 0 NOT NULL,
    executed_amount_usd numeric(18,2) DEFAULT 0 NOT NULL,
    asset_quantity numeric(18,8) DEFAULT 0 NOT NULL,
    fill_price numeric(18,8),
    cost_basis numeric(18,8),
    sleeve_allocation text DEFAULT 'RECOVER_PRINCIPAL'::text NOT NULL,
    remaining_quantity numeric(18,8) DEFAULT 0 NOT NULL,
    realized_quantity numeric(18,8) DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    filled_at timestamp with time zone,
    CONSTRAINT ama_tranches_asset_quantity_check CHECK ((asset_quantity >= (0)::numeric)),
    CONSTRAINT ama_tranches_executed_amount_usd_check CHECK ((executed_amount_usd >= (0)::numeric)),
    CONSTRAINT ama_tranches_planned_amount_usd_check CHECK ((planned_amount_usd >= (0)::numeric)),
    CONSTRAINT ama_tranches_realized_quantity_check CHECK ((realized_quantity >= (0)::numeric)),
    CONSTRAINT ama_tranches_remaining_quantity_check CHECK ((remaining_quantity >= (0)::numeric)),
    CONSTRAINT chk_ama_tranches_executed_le_planned CHECK ((executed_amount_usd <= planned_amount_usd))
);


--
-- Name: ama_tranches_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_tranches_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_tranches_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_tranches_id_seq OWNED BY public.ama_tranches.id;


--
-- Name: ama_user_mandates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ama_user_mandates (
    id integer NOT NULL,
    mandate_id text NOT NULL,
    asset text DEFAULT 'BTC'::text NOT NULL,
    max_capital_usd numeric(18,2) DEFAULT 0 NOT NULL,
    risk_mandate text DEFAULT 'PRUDENTE'::text NOT NULL,
    accumulation_style text DEFAULT 'ADAPTATIVO'::text NOT NULL,
    exit_objective text DEFAULT 'RECUPERAR_CAPITAL'::text NOT NULL,
    autonomy_level text DEFAULT 'SOLO_ANALISIS'::text NOT NULL,
    status text DEFAULT 'DRAFT'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    approved_by text,
    approved_at timestamp with time zone,
    activated_at timestamp with time zone,
    superseded_at timestamp with time zone,
    CONSTRAINT ama_user_mandates_asset_check CHECK ((asset = ANY (ARRAY['BTC'::text, 'ETH'::text]))),
    CONSTRAINT ama_user_mandates_max_capital_usd_check CHECK ((max_capital_usd >= (0)::numeric)),
    CONSTRAINT ama_user_mandates_version_check CHECK ((version > 0)),
    CONSTRAINT chk_ama_mandates_status CHECK ((status = ANY (ARRAY['DRAFT'::text, 'APPROVED'::text, 'ACTIVE'::text, 'SUPERSEDED'::text, 'RETIRED'::text])))
);


--
-- Name: ama_user_mandates_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.ama_user_mandates_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: ama_user_mandates_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.ama_user_mandates_id_seq OWNED BY public.ama_user_mandates.id;


--
-- Name: api_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_config (
    id integer NOT NULL,
    kraken_api_key text,
    kraken_api_secret text,
    kraken_connected boolean DEFAULT false NOT NULL,
    kraken_enabled boolean DEFAULT true NOT NULL,
    revolutx_api_key text,
    revolutx_private_key text,
    revolutx_connected boolean DEFAULT false NOT NULL,
    revolutx_enabled boolean DEFAULT false NOT NULL,
    trading_exchange text DEFAULT 'kraken'::text NOT NULL,
    data_exchange text DEFAULT 'kraken'::text NOT NULL,
    active_exchange text DEFAULT 'kraken'::text NOT NULL,
    telegram_token text,
    telegram_chat_id text,
    telegram_connected boolean DEFAULT false NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: TABLE api_config; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.api_config IS 'Stores API credentials for exchanges and Telegram';


--
-- Name: api_config_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.api_config_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: api_config_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.api_config_id_seq OWNED BY public.api_config.id;


--
-- Name: applied_trades; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.applied_trades (
    id integer NOT NULL,
    exchange text NOT NULL,
    pair text NOT NULL,
    trade_id text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: applied_trades_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.applied_trades_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: applied_trades_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.applied_trades_id_seq OWNED BY public.applied_trades.id;


--
-- Name: audit_timeline_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_timeline_events (
    id integer NOT NULL,
    entity_type text NOT NULL,
    entity_id integer NOT NULL,
    pair text NOT NULL,
    ts timestamp with time zone DEFAULT now() NOT NULL,
    event_type text NOT NULL,
    description text,
    price numeric(20,8),
    pnl_usd numeric(20,8),
    is_critical boolean DEFAULT false NOT NULL,
    raw_json jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: audit_timeline_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.audit_timeline_events_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: audit_timeline_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.audit_timeline_events_id_seq OWNED BY public.audit_timeline_events.id;


--
-- Name: audit_trade_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_trade_snapshots (
    id bigint NOT NULL,
    entity_type text NOT NULL,
    entity_id integer NOT NULL,
    pair text NOT NULL,
    ts timestamp with time zone DEFAULT now() NOT NULL,
    price numeric(20,8),
    pnl_usd numeric(20,8),
    pnl_pct numeric(10,4),
    max_pnl_usd_so_far numeric(20,8),
    min_pnl_usd_so_far numeric(20,8),
    be_active boolean,
    trailing_active boolean,
    grid_state text,
    regime text,
    raw_json jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: audit_trade_snapshots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.audit_trade_snapshots_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: audit_trade_snapshots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.audit_trade_snapshots_id_seq OWNED BY public.audit_trade_snapshots.id;


--
-- Name: bot_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bot_config (
    id integer NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    strategy text DEFAULT 'momentum'::text NOT NULL,
    risk_per_trade_pct numeric DEFAULT 2.0 NOT NULL,
    max_total_exposure_pct numeric DEFAULT 50 NOT NULL,
    max_pair_exposure_pct numeric DEFAULT 20 NOT NULL,
    min_order_usd numeric DEFAULT 100 NOT NULL,
    max_order_usd numeric DEFAULT 1000 NOT NULL,
    max_spread_pct numeric DEFAULT 1.0 NOT NULL,
    trading_hours_enabled boolean DEFAULT false NOT NULL,
    trading_hours_start integer DEFAULT 0 NOT NULL,
    trading_hours_end integer DEFAULT 23 NOT NULL,
    regime_detection_enabled boolean DEFAULT true NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    sg_max_open_lots_per_pair integer DEFAULT 1,
    sg_pair_overrides jsonb,
    dry_run_mode boolean DEFAULT false,
    sg_min_entry_usd numeric(10,2) DEFAULT 100.00,
    sg_allow_under_min boolean DEFAULT true,
    sg_be_at_pct numeric(5,2) DEFAULT 1.50,
    sg_trail_start_pct numeric(5,2) DEFAULT 2.00,
    sg_trail_distance_pct numeric(5,2) DEFAULT 1.50,
    sg_trail_step_pct numeric(5,2) DEFAULT 0.25,
    sg_tp_fixed_enabled boolean DEFAULT false,
    sg_tp_fixed_pct numeric(5,2) DEFAULT 10.00,
    sg_scale_out_enabled boolean DEFAULT false,
    sg_scale_out_pct numeric(5,2) DEFAULT 35.00,
    sg_min_part_usd numeric(10,2) DEFAULT 50.00,
    sg_scale_out_threshold numeric(5,2) DEFAULT 80.00,
    sg_fee_cushion_pct numeric(5,2) DEFAULT 0.45,
    sg_fee_cushion_auto boolean DEFAULT true,
    signal_timeframe text DEFAULT 'cycle'::text NOT NULL,
    risk_level text DEFAULT 'medium'::text NOT NULL,
    active_pairs text[] DEFAULT ARRAY['BTC/USD'::text, 'ETH/USD'::text, 'SOL/USD'::text] NOT NULL,
    stop_loss_percent numeric(5,2) DEFAULT 5.00 NOT NULL,
    take_profit_percent numeric(5,2) DEFAULT 7.00 NOT NULL,
    trailing_stop_enabled boolean DEFAULT false NOT NULL,
    trailing_stop_percent numeric(5,2) DEFAULT 2.00 NOT NULL,
    nonce_error_alerts_enabled boolean DEFAULT true NOT NULL,
    daily_loss_limit_enabled boolean DEFAULT true NOT NULL,
    daily_loss_limit_percent numeric(5,2) DEFAULT 10.00 NOT NULL,
    exposure_base text DEFAULT 'cash'::text NOT NULL,
    position_mode text DEFAULT 'SINGLE'::text NOT NULL,
    regime_router_enabled boolean DEFAULT false NOT NULL,
    range_cooldown_minutes integer DEFAULT 60 NOT NULL,
    transition_size_factor numeric(4,2) DEFAULT 0.50 NOT NULL,
    transition_cooldown_minutes integer DEFAULT 120 NOT NULL,
    transition_be_at_pct numeric(5,2) DEFAULT 2.00 NOT NULL,
    transition_trail_start_pct numeric(5,2) DEFAULT 2.80 NOT NULL,
    transition_tp_pct numeric(5,2) DEFAULT 5.00 NOT NULL,
    adaptive_exit_enabled boolean DEFAULT false NOT NULL,
    taker_fee_pct numeric(5,3) DEFAULT 0.400 NOT NULL,
    maker_fee_pct numeric(5,3) DEFAULT 0.250 NOT NULL,
    profit_buffer_pct numeric(5,2) DEFAULT 1.00 NOT NULL,
    min_be_floor_pct numeric(5,2) DEFAULT 2.00 NOT NULL,
    time_stop_hours integer DEFAULT 36 NOT NULL,
    time_stop_mode text DEFAULT 'soft'::text NOT NULL,
    notif_cooldown_stop_updated integer DEFAULT 60 NOT NULL,
    notif_cooldown_regime_change integer DEFAULT 300 NOT NULL,
    notif_cooldown_heartbeat integer DEFAULT 3600 NOT NULL,
    notif_cooldown_trades integer DEFAULT 0 NOT NULL,
    notif_cooldown_errors integer DEFAULT 60 NOT NULL,
    error_alert_chat_id text,
    signal_rejection_alerts_enabled boolean DEFAULT true,
    signal_rejection_alert_chat_id text,
    spread_filter_enabled boolean DEFAULT true NOT NULL,
    spread_dynamic_enabled boolean DEFAULT true NOT NULL,
    spread_max_pct numeric(5,2) DEFAULT 2.00 NOT NULL,
    spread_threshold_trend numeric(5,2) DEFAULT 1.50 NOT NULL,
    spread_threshold_range numeric(5,2) DEFAULT 2.00 NOT NULL,
    spread_threshold_transition numeric(5,2) DEFAULT 2.50 NOT NULL,
    spread_cap_pct numeric(5,2) DEFAULT 3.50 NOT NULL,
    spread_floor_pct numeric(5,2) DEFAULT 0.30 NOT NULL,
    spread_revolutx_markup_pct numeric(5,2) DEFAULT 0.80 NOT NULL,
    spread_telegram_alert_enabled boolean DEFAULT true NOT NULL,
    spread_telegram_cooldown_ms integer DEFAULT 600000 NOT NULL,
    dynamic_markup_enabled boolean DEFAULT true NOT NULL,
    staleness_gate_enabled boolean DEFAULT true NOT NULL,
    staleness_max_sec integer DEFAULT 60 NOT NULL,
    chase_gate_enabled boolean DEFAULT true NOT NULL,
    chase_max_pct numeric(5,2) DEFAULT 0.50 NOT NULL,
    log_retention_enabled boolean DEFAULT true NOT NULL,
    log_retention_days integer DEFAULT 7 NOT NULL,
    events_retention_enabled boolean DEFAULT true NOT NULL,
    events_retention_days integer DEFAULT 14 NOT NULL,
    last_log_purge_at timestamp without time zone,
    last_log_purge_count integer DEFAULT 0,
    last_events_purge_at timestamp without time zone,
    last_events_purge_count integer DEFAULT 0,
    market_metrics_config jsonb,
    smart_exit_config jsonb DEFAULT '{}'::jsonb NOT NULL,
    buy_snapshot_alerts_enabled boolean DEFAULT true NOT NULL,
    telegram_alert_config jsonb DEFAULT jsonb_build_object(),
    idca_hybrid_mode text DEFAULT 'off'::text,
    idca_hybrid_config jsonb DEFAULT '{"profile": "conservative", "gridEnabled": false, "maxGridLevels": 3, "executionScope": "observer", "gridLevelPolicy": "dynamic_atr", "gridProfitPolicy": "fees_aware", "gridCapitalPolicy": "dynamic_low", "doNotRewriteAnchor": true, "meanReversionEnabled": true, "bearTrendBlockEnabled": true, "dataQualityBlockEnabled": true, "dynamicVolatilityEnabled": true, "maxGridCapitalPctOfCycle": 10, "allowGridWithoutActiveCycle": false}'::jsonb,
    idca_hybrid_alert_config jsonb DEFAULT '{"enabled": true, "cycleExit": true, "gridArmed": true, "verbosity": "normal", "gridPaused": true, "dataQuality": true, "gridExecuted": true, "regimeChange": true, "dedupeMinutes": 15, "meanReversionAllowed": true, "meanReversionBlocked": true}'::jsonb,
    sg_absolute_dust_usd numeric(10,2) DEFAULT 20.00 NOT NULL,
    sg_min_expected_profit_usd numeric(10,2) DEFAULT 1.00 NOT NULL,
    sg_slot_efficiency_enabled boolean DEFAULT true NOT NULL,
    sg_exclude_micro_trades_from_score boolean DEFAULT true NOT NULL,
    spot_execution_mode text DEFAULT 'OFF'::text NOT NULL,
    spot_shadow_capital_usd numeric(18,2) DEFAULT 10000,
    spot_shadow_reserved_usd numeric(18,2) DEFAULT 0,
    spot_shadow_realized_pnl_usd numeric(18,2) DEFAULT 0,
    spot_shadow_total_fees_usd numeric(18,2) DEFAULT 0,
    spot_real_reserved_capital_usd numeric(18,8) DEFAULT 0
);


--
-- Name: TABLE bot_config; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.bot_config IS 'Stores bot trading configuration';


--
-- Name: bot_config_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.bot_config_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: bot_config_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.bot_config_id_seq OWNED BY public.bot_config.id;


--
-- Name: bot_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bot_events (
    id integer NOT NULL,
    "timestamp" timestamp without time zone DEFAULT now() NOT NULL,
    level text NOT NULL,
    type text NOT NULL,
    message text NOT NULL,
    meta text
);


--
-- Name: bot_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.bot_events_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: bot_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.bot_events_id_seq OWNED BY public.bot_events.id;


--
-- Name: config_change; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.config_change (
    id integer NOT NULL,
    config_id text NOT NULL,
    user_id text,
    change_type text NOT NULL,
    description text NOT NULL,
    previous_config jsonb,
    new_config jsonb NOT NULL,
    changed_fields text[] NOT NULL,
    metadata jsonb,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    applied_at timestamp without time zone,
    is_active boolean DEFAULT false NOT NULL
);


--
-- Name: TABLE config_change; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.config_change IS 'Audit trail for all configuration changes';


--
-- Name: COLUMN config_change.change_type; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.config_change.change_type IS 'Type of change: CREATE, UPDATE, DELETE, ACTIVATE_PRESET, ROLLBACK';


--
-- Name: config_change_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.config_change_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: config_change_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.config_change_id_seq OWNED BY public.config_change.id;


--
-- Name: config_preset; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.config_preset (
    id integer NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    config jsonb NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: TABLE config_preset; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.config_preset IS 'Pre-defined configuration templates';


--
-- Name: COLUMN config_preset.is_default; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.config_preset.is_default IS 'Indicates if this is the default preset to use';


--
-- Name: config_preset_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.config_preset_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: config_preset_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.config_preset_id_seq OWNED BY public.config_preset.id;


--
-- Name: dry_run_trades; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dry_run_trades (
    id integer NOT NULL,
    sim_txid text NOT NULL,
    pair text NOT NULL,
    type text NOT NULL,
    price numeric(18,8) NOT NULL,
    amount numeric(18,8) NOT NULL,
    total_usd numeric(18,2) NOT NULL,
    reason text,
    status text DEFAULT 'open'::text NOT NULL,
    entry_sim_txid text,
    entry_price numeric(18,8),
    realized_pnl_usd numeric(18,2),
    realized_pnl_pct numeric(10,4),
    closed_at timestamp without time zone,
    strategy_id text,
    regime text,
    confidence numeric(5,2),
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    normalized_reason text DEFAULT 'UNKNOWN'::text,
    excluded_from_pnl boolean DEFAULT false NOT NULL,
    exclusion_reason text,
    excluded_at timestamp without time zone,
    audit_batch_id text,
    effective_decision_context_json jsonb
);


--
-- Name: dry_run_trades_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.dry_run_trades_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: dry_run_trades_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.dry_run_trades_id_seq OWNED BY public.dry_run_trades.id;


--
-- Name: dry_run_trades_archive; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dry_run_trades_archive (
    id integer DEFAULT nextval('public.dry_run_trades_id_seq'::regclass) NOT NULL,
    sim_txid text NOT NULL,
    pair text NOT NULL,
    type text NOT NULL,
    price numeric(18,8) NOT NULL,
    amount numeric(18,8) NOT NULL,
    total_usd numeric(18,2) NOT NULL,
    reason text,
    status text DEFAULT 'open'::text NOT NULL,
    entry_sim_txid text,
    entry_price numeric(18,8),
    realized_pnl_usd numeric(18,2),
    realized_pnl_pct numeric(10,4),
    closed_at timestamp without time zone,
    strategy_id text,
    regime text,
    confidence numeric(5,2),
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    normalized_reason text DEFAULT 'UNKNOWN'::text,
    excluded_from_pnl boolean DEFAULT false NOT NULL,
    exclusion_reason text,
    excluded_at timestamp without time zone,
    audit_batch_id text,
    archived_at timestamp without time zone DEFAULT now() NOT NULL,
    archive_reason text DEFAULT 'exact_duplicate'::text NOT NULL,
    original_id integer
);


--
-- Name: dry_run_trades_backup_20260617_5a697dc8; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dry_run_trades_backup_20260617_5a697dc8 (
    id integer,
    sim_txid text,
    pair text,
    type text,
    price numeric(18,8),
    amount numeric(18,8),
    total_usd numeric(18,2),
    reason text,
    status text,
    entry_sim_txid text,
    entry_price numeric(18,8),
    realized_pnl_usd numeric(18,2),
    realized_pnl_pct numeric(10,4),
    closed_at timestamp without time zone,
    strategy_id text,
    regime text,
    confidence numeric(5,2),
    created_at timestamp without time zone,
    normalized_reason text,
    excluded_from_pnl boolean,
    exclusion_reason text,
    excluded_at timestamp without time zone,
    audit_batch_id text
);


--
-- Name: dry_run_trades_backup_20260617_eb1ff742; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dry_run_trades_backup_20260617_eb1ff742 (
    id integer,
    sim_txid text,
    pair text,
    type text,
    price numeric(18,8),
    amount numeric(18,8),
    total_usd numeric(18,2),
    reason text,
    status text,
    entry_sim_txid text,
    entry_price numeric(18,8),
    realized_pnl_usd numeric(18,2),
    realized_pnl_pct numeric(10,4),
    closed_at timestamp without time zone,
    strategy_id text,
    regime text,
    confidence numeric(5,2),
    created_at timestamp without time zone,
    normalized_reason text,
    excluded_from_pnl boolean,
    exclusion_reason text,
    excluded_at timestamp without time zone,
    audit_batch_id text
);


--
-- Name: exchange_balance_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exchange_balance_snapshots (
    id bigint NOT NULL,
    exchange text NOT NULL,
    pair text DEFAULT 'BTC/USD'::text NOT NULL,
    strategy_type text NOT NULL,
    balance_usd numeric(18,8),
    balance_btc numeric(18,8),
    open_orders_count integer DEFAULT 0 NOT NULL,
    snapshot_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: exchange_balance_snapshots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.exchange_balance_snapshots_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: exchange_balance_snapshots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.exchange_balance_snapshots_id_seq OWNED BY public.exchange_balance_snapshots.id;


--
-- Name: exchange_sync_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exchange_sync_state (
    exchange text NOT NULL,
    scope text NOT NULL,
    cursor_type text NOT NULL,
    cursor_value timestamp with time zone,
    last_run_at timestamp with time zone,
    last_ok_at timestamp with time zone,
    last_error text
);


--
-- Name: fisco_alert_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_alert_config (
    id integer NOT NULL,
    chat_id text NOT NULL,
    sync_daily_enabled boolean DEFAULT true NOT NULL,
    sync_manual_enabled boolean DEFAULT true NOT NULL,
    report_generated_enabled boolean DEFAULT true NOT NULL,
    error_sync_enabled boolean DEFAULT true NOT NULL,
    notify_always boolean DEFAULT false NOT NULL,
    summary_threshold integer DEFAULT 30 NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: fisco_alert_config_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_alert_config_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_alert_config_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_alert_config_id_seq OWNED BY public.fisco_alert_config.id;


--
-- Name: fisco_auto_sync_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_auto_sync_jobs (
    id integer NOT NULL,
    scheduled_for timestamp with time zone NOT NULL,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    timezone character varying(50) DEFAULT 'Europe/Madrid'::character varying NOT NULL,
    attempt_number integer DEFAULT 1 NOT NULL,
    max_attempts integer DEFAULT 5 NOT NULL,
    status character varying(50) DEFAULT 'pending'::character varying NOT NULL,
    exchanges_synced jsonb,
    new_operations_count integer DEFAULT 0,
    new_operations_by_exchange jsonb,
    dry_run_id integer,
    commit_run_id integer,
    finalization_status jsonb,
    portfolio_status jsonb,
    warnings jsonb,
    error_message text,
    telegram_sent boolean DEFAULT false,
    telegram_message_id bigint,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    next_retry_at timestamp with time zone,
    retry_group_id uuid,
    parent_job_id integer,
    current_phase character varying(80),
    dry_run_rebuild_id uuid,
    commit_rebuild_id uuid
);


--
-- Name: fisco_auto_sync_jobs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_auto_sync_jobs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_auto_sync_jobs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_auto_sync_jobs_id_seq OWNED BY public.fisco_auto_sync_jobs.id;


--
-- Name: fisco_backup_disposals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_backup_disposals (
    id integer NOT NULL,
    backup_id text NOT NULL,
    original_id integer,
    sell_operation_id integer,
    lot_id_str text,
    asset text NOT NULL,
    quantity numeric(18,8) NOT NULL,
    proceeds_eur numeric(18,8) NOT NULL,
    cost_basis_eur numeric(18,8) NOT NULL,
    gain_loss_eur numeric(18,8) NOT NULL,
    disposed_at timestamp without time zone NOT NULL,
    backed_up_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: fisco_backup_disposals_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_backup_disposals_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_backup_disposals_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_backup_disposals_id_seq OWNED BY public.fisco_backup_disposals.id;


--
-- Name: fisco_backup_lots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_backup_lots (
    id integer NOT NULL,
    backup_id text NOT NULL,
    original_id integer,
    operation_id integer,
    asset text NOT NULL,
    quantity numeric(18,8) NOT NULL,
    remaining_qty numeric(18,8) NOT NULL,
    cost_eur numeric(18,8) NOT NULL,
    unit_cost_eur numeric(18,8) NOT NULL,
    fee_eur numeric(18,8) DEFAULT 0,
    acquired_at timestamp without time zone NOT NULL,
    is_closed boolean DEFAULT false,
    backed_up_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: fisco_backup_lots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_backup_lots_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_backup_lots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_backup_lots_id_seq OWNED BY public.fisco_backup_lots.id;


--
-- Name: fisco_backup_operations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_backup_operations (
    id integer NOT NULL,
    backup_id text NOT NULL,
    original_id integer,
    exchange text NOT NULL,
    external_id text NOT NULL,
    op_type text NOT NULL,
    asset text NOT NULL,
    amount numeric(18,8) NOT NULL,
    price_eur numeric(18,8),
    total_eur numeric(18,8),
    fee_eur numeric(18,8) DEFAULT 0,
    counter_asset text,
    pair text,
    executed_at timestamp without time zone NOT NULL,
    raw_data jsonb,
    backed_up_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: fisco_backup_operations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_backup_operations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_backup_operations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_backup_operations_id_seq OWNED BY public.fisco_backup_operations.id;


--
-- Name: fisco_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_config (
    id integer NOT NULL,
    key text NOT NULL,
    value text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: TABLE fisco_config; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.fisco_config IS 'FISCO V2: configuración del motor fiscal y parámetros de matching';


--
-- Name: fisco_config_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_config_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_config_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_config_id_seq OWNED BY public.fisco_config.id;


--
-- Name: fisco_control_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_control_snapshots (
    id integer NOT NULL,
    fiscal_year integer NOT NULL,
    operation_set_hash text NOT NULL,
    operations_count integer NOT NULL,
    lots_count integer NOT NULL,
    disposals_count integer NOT NULL,
    transfer_links_count integer NOT NULL,
    last_operation_executed_at timestamp with time zone,
    last_operation_created_at timestamp with time zone,
    net_gain_loss_eur numeric(18,8),
    fiscal_result_status text NOT NULL,
    run_id text,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: fisco_control_snapshots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_control_snapshots_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_control_snapshots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_control_snapshots_id_seq OWNED BY public.fisco_control_snapshots.id;


--
-- Name: fisco_disposals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_disposals (
    id integer NOT NULL,
    sell_operation_id integer NOT NULL,
    lot_id integer,
    quantity numeric(18,8) NOT NULL,
    proceeds_eur numeric(18,8) NOT NULL,
    cost_basis_eur numeric(18,8) NOT NULL,
    gain_loss_eur numeric(18,8) NOT NULL,
    disposed_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: fisco_disposals_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_disposals_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_disposals_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_disposals_id_seq OWNED BY public.fisco_disposals.id;


--
-- Name: fisco_external_statement_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_external_statement_items (
    id integer NOT NULL,
    exchange text NOT NULL,
    year integer NOT NULL,
    asset text NOT NULL,
    statement_type text NOT NULL,
    event_at timestamp without time zone NOT NULL,
    amount_sent numeric(18,8),
    fee_amount numeric(18,8),
    fee_asset text,
    total_out numeric(18,8),
    network text,
    gross_proceeds_usd numeric(18,8),
    cost_basis_usd numeric(18,8),
    fees_usd numeric(18,8),
    net_pnl_usd numeric(18,8),
    transaction_identifier text,
    source_document text,
    reconciliation_status text DEFAULT 'unmatched'::text NOT NULL,
    matched_operation_id integer,
    matched_transfer_link_id integer,
    notes text,
    raw_data_json jsonb,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    classification text DEFAULT 'pending'::text NOT NULL,
    classification_source text,
    taxable text DEFAULT 'pending_review'::text NOT NULL,
    market_price_eur numeric(18,8),
    proceeds_eur numeric(18,8),
    cost_basis_eur numeric(18,8),
    gain_loss_eur numeric(18,8),
    finalized_at timestamp without time zone,
    finalized_note text,
    conservative_reversed_at timestamp without time zone,
    conservative_reversed_to text
);


--
-- Name: fisco_external_statement_items_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_external_statement_items_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_external_statement_items_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_external_statement_items_id_seq OWNED BY public.fisco_external_statement_items.id;


--
-- Name: fisco_import_batches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_import_batches (
    id bigint NOT NULL,
    import_batch_id text NOT NULL,
    exchange text NOT NULL,
    year integer NOT NULL,
    status text DEFAULT 'preview'::text NOT NULL,
    dry_run boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    confirmed_at timestamp with time zone,
    options_json jsonb DEFAULT '{}'::jsonb,
    summary_json jsonb DEFAULT '{}'::jsonb,
    error_message text,
    CONSTRAINT fisco_import_batches_exchange_check CHECK ((exchange = ANY (ARRAY['kraken'::text, 'revolutx'::text]))),
    CONSTRAINT fisco_import_batches_status_check CHECK ((status = ANY (ARRAY['preview'::text, 'confirmed'::text, 'rejected'::text, 'partial'::text]))),
    CONSTRAINT fisco_import_batches_year_check CHECK (((year >= 2020) AND (year <= 2100)))
);


--
-- Name: TABLE fisco_import_batches; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.fisco_import_batches IS 'FISCO V2: tracking de importaciones CSV con preview y dedupe';


--
-- Name: fisco_import_batches_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_import_batches_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_import_batches_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_import_batches_id_seq OWNED BY public.fisco_import_batches.id;


--
-- Name: fisco_import_rows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_import_rows (
    id bigint NOT NULL,
    import_batch_id text NOT NULL,
    row_number integer NOT NULL,
    exchange text NOT NULL,
    raw_type text NOT NULL,
    normalized_type text,
    buy_amount numeric(30,12),
    buy_asset text,
    sell_amount numeric(30,12),
    sell_asset text,
    fee_amount numeric(30,12),
    fee_asset text,
    executed_at timestamp with time zone,
    external_id text,
    status text DEFAULT 'pending'::text NOT NULL,
    message text,
    hash text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT fisco_import_rows_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'ok'::text, 'warning'::text, 'error'::text, 'duplicate'::text, 'skipped'::text])))
);


--
-- Name: TABLE fisco_import_rows; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.fisco_import_rows IS 'FISCO V2: filas individuales de CSV con estado de normalización';


--
-- Name: fisco_import_rows_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_import_rows_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_import_rows_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_import_rows_id_seq OWNED BY public.fisco_import_rows.id;


--
-- Name: fisco_lots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_lots (
    id integer NOT NULL,
    operation_id integer NOT NULL,
    asset text NOT NULL,
    quantity numeric(18,8) NOT NULL,
    remaining_qty numeric(18,8) NOT NULL,
    cost_eur numeric(18,8) NOT NULL,
    unit_cost_eur numeric(18,8) NOT NULL,
    fee_eur numeric(18,8) DEFAULT 0,
    acquired_at timestamp without time zone NOT NULL,
    is_closed boolean DEFAULT false,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: fisco_lots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_lots_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_lots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_lots_id_seq OWNED BY public.fisco_lots.id;


--
-- Name: fisco_opening_balances; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_opening_balances (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    asset text NOT NULL,
    quantity numeric(28,10) NOT NULL,
    acquisition_date timestamp with time zone NOT NULL,
    cost_basis_eur numeric(20,6) NOT NULL,
    exchange text DEFAULT 'manual'::text NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    CONSTRAINT fisco_ob_positive_cost CHECK ((cost_basis_eur >= (0)::numeric)),
    CONSTRAINT fisco_ob_positive_qty CHECK ((quantity > (0)::numeric))
);


--
-- Name: fisco_operations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_operations (
    id integer NOT NULL,
    exchange text NOT NULL,
    external_id text NOT NULL,
    op_type text NOT NULL,
    asset text NOT NULL,
    amount numeric(18,8) NOT NULL,
    price_eur numeric(18,8),
    total_eur numeric(18,8),
    fee_eur numeric(18,8) DEFAULT 0,
    counter_asset text,
    pair text,
    executed_at timestamp without time zone NOT NULL,
    raw_data jsonb,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: fisco_operations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_operations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_operations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_operations_id_seq OWNED BY public.fisco_operations.id;


--
-- Name: fisco_rebuild_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_rebuild_runs (
    id text NOT NULL,
    started_at timestamp without time zone DEFAULT now() NOT NULL,
    completed_at timestamp without time zone,
    mode text DEFAULT 'dry_run'::text NOT NULL,
    status text DEFAULT 'running'::text NOT NULL,
    triggered_by text,
    backup_id text,
    exchange_filter text,
    operations_count integer DEFAULT 0,
    lots_count integer DEFAULT 0,
    disposals_count integer DEFAULT 0,
    critical_errors_count integer DEFAULT 0,
    warnings_count integer DEFAULT 0,
    is_safe_for_report boolean DEFAULT false,
    errors_json jsonb,
    warnings_json jsonb,
    comparison_json jsonb,
    notes text,
    fetch_stats_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    operation_set_hash text,
    fiscal_year integer,
    gains_eur numeric(18,8),
    losses_eur numeric(18,8),
    net_gain_loss_eur numeric(18,8),
    previous_net_gain_loss_eur numeric(18,8),
    delta_net_gain_loss_eur numeric(18,8),
    delta_gains_eur numeric(18,8),
    delta_losses_eur numeric(18,8),
    changed_from_previous boolean DEFAULT false
);


--
-- Name: fisco_reconciliation_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_reconciliation_items (
    id integer NOT NULL,
    run_id text NOT NULL,
    item_type text NOT NULL,
    exchange text,
    external_id text,
    asset text,
    expected_value numeric(18,8),
    actual_value numeric(18,8),
    diff_value numeric(18,8),
    detail text,
    severity text DEFAULT 'warning'::text NOT NULL
);


--
-- Name: fisco_reconciliation_items_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_reconciliation_items_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_reconciliation_items_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_reconciliation_items_id_seq OWNED BY public.fisco_reconciliation_items.id;


--
-- Name: fisco_reconciliation_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_reconciliation_runs (
    id text NOT NULL,
    rebuild_run_id text,
    reconciled_at timestamp without time zone DEFAULT now() NOT NULL,
    year_from integer,
    year_to integer,
    exchange_filter text,
    total_operations_checked integer DEFAULT 0,
    discrepancies_found integer DEFAULT 0,
    status text DEFAULT 'ok'::text NOT NULL,
    summary_json jsonb
);


--
-- Name: fisco_result_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_result_history (
    id integer NOT NULL,
    fiscal_year integer NOT NULL,
    run_id text,
    mode text NOT NULL,
    status text NOT NULL,
    operations_count integer DEFAULT 0,
    lots_count integer DEFAULT 0,
    disposals_count integer DEFAULT 0,
    gains_eur numeric(18,8) DEFAULT 0,
    losses_eur numeric(18,8) DEFAULT 0,
    net_gain_loss_eur numeric(18,8) DEFAULT 0,
    operation_set_hash text,
    previous_net_gain_loss_eur numeric(18,8),
    delta_net_gain_loss_eur numeric(18,8),
    delta_gains_eur numeric(18,8),
    delta_losses_eur numeric(18,8),
    changed_from_previous boolean DEFAULT false,
    explanation text,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: fisco_result_history_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_result_history_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_result_history_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_result_history_id_seq OWNED BY public.fisco_result_history.id;


--
-- Name: fisco_staging_disposals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_staging_disposals (
    id integer NOT NULL,
    sell_operation_id integer NOT NULL,
    lot_id_str text,
    asset text NOT NULL,
    quantity numeric(18,8) NOT NULL,
    proceeds_eur numeric(18,8) NOT NULL,
    cost_basis_eur numeric(18,8) NOT NULL,
    gain_loss_eur numeric(18,8) NOT NULL,
    disposed_at timestamp without time zone NOT NULL,
    rebuild_run_id text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: fisco_staging_disposals_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_staging_disposals_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_staging_disposals_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_staging_disposals_id_seq OWNED BY public.fisco_staging_disposals.id;


--
-- Name: fisco_staging_lots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_staging_lots (
    id integer NOT NULL,
    operation_id integer NOT NULL,
    asset text NOT NULL,
    quantity numeric(18,8) NOT NULL,
    remaining_qty numeric(18,8) NOT NULL,
    cost_eur numeric(18,8) NOT NULL,
    unit_cost_eur numeric(18,8) NOT NULL,
    fee_eur numeric(18,8) DEFAULT 0,
    acquired_at timestamp without time zone NOT NULL,
    is_closed boolean DEFAULT false,
    rebuild_run_id text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: fisco_staging_lots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_staging_lots_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_staging_lots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_staging_lots_id_seq OWNED BY public.fisco_staging_lots.id;


--
-- Name: fisco_staging_operations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_staging_operations (
    id integer NOT NULL,
    exchange text NOT NULL,
    external_id text NOT NULL,
    op_type text NOT NULL,
    asset text NOT NULL,
    amount numeric(18,8) NOT NULL,
    price_eur numeric(18,8),
    total_eur numeric(18,8),
    fee_eur numeric(18,8) DEFAULT 0,
    counter_asset text,
    pair text,
    executed_at timestamp without time zone NOT NULL,
    raw_data jsonb,
    requires_eur_price boolean DEFAULT false,
    rebuild_run_id text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: fisco_staging_operations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_staging_operations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_staging_operations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_staging_operations_id_seq OWNED BY public.fisco_staging_operations.id;


--
-- Name: fisco_staging_summary; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_staging_summary (
    id integer NOT NULL,
    fiscal_year integer NOT NULL,
    asset text NOT NULL,
    total_acquisitions numeric(18,8) DEFAULT 0,
    total_disposals numeric(18,8) DEFAULT 0,
    total_cost_basis_eur numeric(18,8) DEFAULT 0,
    total_proceeds_eur numeric(18,8) DEFAULT 0,
    total_gain_loss_eur numeric(18,8) DEFAULT 0,
    total_fees_eur numeric(18,8) DEFAULT 0,
    rebuild_run_id text NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: fisco_staging_summary_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_staging_summary_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_staging_summary_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_staging_summary_id_seq OWNED BY public.fisco_staging_summary.id;


--
-- Name: fisco_summary; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_summary (
    id integer NOT NULL,
    fiscal_year integer NOT NULL,
    asset text NOT NULL,
    total_acquisitions numeric(18,8) DEFAULT 0,
    total_disposals numeric(18,8) DEFAULT 0,
    total_cost_basis_eur numeric(18,8) DEFAULT 0,
    total_proceeds_eur numeric(18,8) DEFAULT 0,
    total_gain_loss_eur numeric(18,8) DEFAULT 0,
    total_fees_eur numeric(18,8) DEFAULT 0,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: fisco_summary_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_summary_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_summary_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_summary_id_seq OWNED BY public.fisco_summary.id;


--
-- Name: fisco_sync_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_sync_history (
    id integer NOT NULL,
    run_id text NOT NULL,
    mode text NOT NULL,
    triggered_by text,
    started_at timestamp without time zone DEFAULT now() NOT NULL,
    completed_at timestamp without time zone,
    status text DEFAULT 'running'::text NOT NULL,
    results_json jsonb,
    error_json jsonb
);


--
-- Name: fisco_sync_history_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_sync_history_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_sync_history_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_sync_history_id_seq OWNED BY public.fisco_sync_history.id;


--
-- Name: fisco_sync_retry; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_sync_retry (
    id integer NOT NULL,
    exchange text NOT NULL,
    retry_count integer DEFAULT 0 NOT NULL,
    next_retry_at timestamp without time zone,
    last_error_code text,
    last_error_msg text,
    status text DEFAULT 'pending'::text NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: fisco_sync_retry_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_sync_retry_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_sync_retry_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_sync_retry_id_seq OWNED BY public.fisco_sync_retry.id;


--
-- Name: fisco_transfer_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_transfer_links (
    id integer NOT NULL,
    asset text NOT NULL,
    from_exchange text NOT NULL,
    to_exchange text,
    from_statement_item_id integer,
    from_operation_id integer,
    to_operation_id integer,
    amount_sent numeric(18,8) NOT NULL,
    amount_received numeric(18,8),
    fee_amount numeric(18,8),
    fee_asset text,
    network text,
    tx_hash text,
    confidence text DEFAULT 'low'::text NOT NULL,
    status text DEFAULT 'unmatched'::text NOT NULL,
    match_reason text,
    matched_at timestamp without time zone,
    metadata_json jsonb,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: fisco_transfer_links_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fisco_transfer_links_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fisco_transfer_links_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fisco_transfer_links_id_seq OWNED BY public.fisco_transfer_links.id;


--
-- Name: fisco_v2_audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_v2_audit_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    year integer NOT NULL,
    event_type text NOT NULL,
    engine_before text,
    engine_after text,
    operation_set_hash text,
    expected_operation_set_hash text,
    legacy_net_gain_loss_eur numeric,
    v2_net_gain_loss_eur numeric,
    diff_eur numeric,
    safe_for_official_switch boolean,
    backup_id uuid,
    request_json jsonb,
    result_json jsonb,
    blockers jsonb,
    warnings jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'system'::text
);


--
-- Name: fisco_v2_backups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_v2_backups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    year integer NOT NULL,
    backup_type text NOT NULL,
    official_engine_before text,
    official_engine_after text,
    operation_set_hash text,
    legacy_result_json jsonb,
    v2_result_json jsonb,
    comparison_json jsonb,
    config_snapshot jsonb,
    disposals_snapshot jsonb,
    lots_snapshot jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'system'::text,
    notes text
);


--
-- Name: fisco_v2_disposals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_v2_disposals (
    v2_disposal_id text NOT NULL,
    source_event_id text NOT NULL,
    sell_operation_id integer NOT NULL,
    asset text NOT NULL,
    quantity_disposed numeric(18,8) NOT NULL,
    gross_transmission_eur numeric(18,8),
    direct_fee_eur numeric(18,8) DEFAULT 0,
    transmission_value_eur numeric(18,8),
    cost_basis_eur numeric(18,8),
    gain_loss_eur numeric(18,8),
    fee_treatment text NOT NULL,
    lots_consumed jsonb,
    executed_at timestamp with time zone NOT NULL,
    exchange text NOT NULL
);


--
-- Name: fisco_v2_fee_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_v2_fee_events (
    fee_id text NOT NULL,
    source_operation_id integer NOT NULL,
    fee_eur numeric(18,8),
    fee_asset text,
    fee_quantity numeric(18,8),
    fee_treatment text NOT NULL,
    linked_operation_id integer,
    included_in_acquisition_value boolean DEFAULT false,
    included_in_transmission_value boolean DEFAULT false,
    creates_explicit_disposal boolean DEFAULT false,
    is_network_fee boolean DEFAULT false,
    is_third_asset_fee boolean DEFAULT false,
    executed_at timestamp with time zone NOT NULL
);


--
-- Name: fisco_v2_lots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fisco_v2_lots (
    v2_lot_id text NOT NULL,
    source_event_id text NOT NULL,
    source_operation_id integer NOT NULL,
    asset text NOT NULL,
    quantity_acquired numeric(18,8) NOT NULL,
    quantity_remaining numeric(18,8) NOT NULL,
    gross_acquisition_eur numeric(18,8),
    direct_fee_eur numeric(18,8) DEFAULT 0,
    acquisition_value_eur numeric(18,8),
    fee_treatment text NOT NULL,
    acquired_at timestamp with time zone NOT NULL,
    exchange text NOT NULL,
    transfer_link_id integer
);


--
-- Name: grid_isolated_backtests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.grid_isolated_backtests (
    id bigint NOT NULL,
    pair text DEFAULT 'BTC/USD'::text NOT NULL,
    start_date timestamp with time zone NOT NULL,
    end_date timestamp with time zone NOT NULL,
    timeframe text DEFAULT '1h'::text NOT NULL,
    initial_capital_usd numeric(18,2) NOT NULL,
    fill_model text DEFAULT 'realistic'::text NOT NULL,
    variants_json jsonb NOT NULL,
    results_json jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: grid_isolated_backtests_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.grid_isolated_backtests_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: grid_isolated_backtests_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.grid_isolated_backtests_id_seq OWNED BY public.grid_isolated_backtests.id;


--
-- Name: grid_isolated_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.grid_isolated_configs (
    id integer NOT NULL,
    pair text DEFAULT 'BTC/USD'::text NOT NULL,
    mode text DEFAULT 'OFF'::text NOT NULL,
    capital_profile text DEFAULT 'balanced'::text NOT NULL,
    execution_policy text DEFAULT 'MAKER_ONLY'::text NOT NULL,
    net_profit_target_pct numeric(6,3) DEFAULT 0.500 NOT NULL,
    band_period integer DEFAULT 20 NOT NULL,
    band_std_dev_multiplier numeric(4,2) DEFAULT 2.00 NOT NULL,
    atr_period integer DEFAULT 14 NOT NULL,
    atr_timeframe text DEFAULT '1h'::text NOT NULL,
    grid_step_atr_multiplier numeric(4,2) DEFAULT 1.50 NOT NULL,
    grid_step_min_pct numeric(6,3) DEFAULT 0.150 NOT NULL,
    grid_step_max_pct numeric(6,3) DEFAULT 3.000 NOT NULL,
    geometric_ratio_min numeric(4,3) DEFAULT 0.800 NOT NULL,
    geometric_ratio_max numeric(4,3) DEFAULT 1.200 NOT NULL,
    trailing_activation_pct numeric(6,3) DEFAULT 1.000 NOT NULL,
    trailing_stop_pct numeric(6,3) DEFAULT 0.400 NOT NULL,
    stop_loss_soft_pct numeric(6,3) DEFAULT 2.000 NOT NULL,
    stop_loss_hard_pct numeric(6,3) DEFAULT 5.000 NOT NULL,
    stop_loss_emergency_pct numeric(6,3) DEFAULT 10.000 NOT NULL,
    hodl_recovery_enabled boolean DEFAULT true NOT NULL,
    pump_guard_deviation_pct numeric(6,3) DEFAULT 3.000 NOT NULL,
    pump_guard_volume_spike_ratio numeric(6,2) DEFAULT 3.00 NOT NULL,
    pump_guard_cooldown_minutes integer DEFAULT 30 NOT NULL,
    dump_guard_deviation_pct numeric(6,3) DEFAULT 3.000 NOT NULL,
    dump_guard_volume_spike_ratio numeric(6,2) DEFAULT 3.00 NOT NULL,
    dump_guard_cooldown_minutes integer DEFAULT 30 NOT NULL,
    max_open_cycles integer DEFAULT 10 NOT NULL,
    max_daily_orders integer DEFAULT 300 NOT NULL,
    fiscal_status text DEFAULT 'pending'::text NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    maker_attempts_before_taker integer DEFAULT 3 NOT NULL,
    taker_fallback_enabled boolean DEFAULT false NOT NULL,
    taker_fallback_attempt_number integer DEFAULT 4 NOT NULL,
    max_taker_fallback_per_cycle integer DEFAULT 1 NOT NULL,
    taker_fallback_requires_net_profit boolean DEFAULT true NOT NULL,
    taker_fallback_audit_required boolean DEFAULT true NOT NULL,
    grid_wallet_mode text DEFAULT 'automatic'::text NOT NULL,
    grid_wallet_initial_usd numeric(12,2) DEFAULT 1000.00 NOT NULL,
    grid_wallet_max_usd numeric(12,2) DEFAULT 5000.00 NOT NULL,
    grid_wallet_use_profits boolean DEFAULT true NOT NULL,
    grid_wallet_compound_profits boolean DEFAULT true NOT NULL,
    grid_max_capital_per_cycle_usd numeric(12,2) DEFAULT 600.00 NOT NULL,
    grid_max_capital_per_cycle_pct numeric(6,2) DEFAULT 60.00 NOT NULL,
    grid_reserve_pct numeric(6,2) DEFAULT 20.00 NOT NULL,
    grid_min_free_capital_usd numeric(12,2) DEFAULT 50.00 NOT NULL,
    grid_pause_cycle_when_capital_depleted boolean DEFAULT true NOT NULL,
    grid_allow_new_cycle_when_capital_free boolean DEFAULT true NOT NULL,
    grid_allocation_mode text DEFAULT 'uniform'::text NOT NULL,
    grid_capital_deployment_mode text DEFAULT 'capped'::text NOT NULL,
    grid_progressive_intensity numeric(5,2) DEFAULT 0.30 NOT NULL,
    grid_max_level_pct numeric(5,2) DEFAULT 40.00 NOT NULL,
    grid_min_level_usd numeric(10,2) DEFAULT 30.00 NOT NULL,
    enforce_compact_range boolean DEFAULT true NOT NULL,
    grid_range_max_pct numeric(6,2) DEFAULT 2.50 NOT NULL,
    max_distance_from_center_pct numeric(6,2) DEFAULT 1.25 NOT NULL,
    max_sell_distance_from_nearest_buy_pct numeric(6,2) DEFAULT 1.50 NOT NULL,
    grid_range_control_mode text DEFAULT 'adaptive_smart'::text NOT NULL,
    adaptive_range_enabled boolean DEFAULT true NOT NULL,
    adaptive_range_profile text DEFAULT 'balanced'::text NOT NULL,
    adaptive_range_min_pct numeric(6,2) DEFAULT 1.50 NOT NULL,
    adaptive_range_max_pct numeric(6,2) DEFAULT 7.00 NOT NULL,
    adaptive_range_low_vol_max_pct numeric(6,2) DEFAULT 3.00 NOT NULL,
    adaptive_range_normal_max_pct numeric(6,2) DEFAULT 5.00 NOT NULL,
    adaptive_range_high_vol_max_pct numeric(6,2) DEFAULT 7.00 NOT NULL,
    adaptive_range_target_full_levels boolean DEFAULT false NOT NULL,
    adaptive_range_min_viable_levels integer DEFAULT 4 NOT NULL,
    default_exit_policy_version text DEFAULT 'FIRST_PROFITABLE_HIGHER_RUNG_V2'::text,
    trailing_enabled boolean DEFAULT false NOT NULL,
    stop_loss_enabled boolean DEFAULT false NOT NULL,
    buy_fee_pct numeric(6,4) DEFAULT 0.09 NOT NULL,
    sell_fee_pct numeric(6,4) DEFAULT 0.09 NOT NULL,
    circuit_breaker_open boolean DEFAULT false NOT NULL,
    circuit_breaker_opened_at timestamp with time zone,
    circuit_breaker_reason text,
    circuit_breaker_cooldown_until timestamp with time zone,
    circuit_breaker_source_cycle_id text,
    circuit_breaker_severity text,
    circuit_breaker_review_after timestamp with time zone,
    circuit_breaker_resolved_at timestamp with time zone,
    circuit_breaker_resolved_by text,
    circuit_breaker_resolution_reason text,
    trailing_mode text DEFAULT 'adaptive_atr'::text NOT NULL,
    trailing_atr_multiplier numeric(6,4) DEFAULT 0.7500 NOT NULL,
    trailing_min_pct numeric(6,4) DEFAULT 0.2500 NOT NULL,
    trailing_max_pct numeric(6,4) DEFAULT 1.2000 NOT NULL,
    trailing_atr_smoothing_alpha numeric(6,4) DEFAULT 0.2500 NOT NULL,
    protective_taker_fallback_enabled boolean DEFAULT false NOT NULL,
    protective_maker_max_attempts integer DEFAULT 3 NOT NULL,
    protective_maker_max_wait_seconds integer DEFAULT 30 NOT NULL,
    protective_taker_max_slippage_pct numeric(5,2)
);


--
-- Name: grid_isolated_configs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.grid_isolated_configs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: grid_isolated_configs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.grid_isolated_configs_id_seq OWNED BY public.grid_isolated_configs.id;


--
-- Name: grid_isolated_cycles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.grid_isolated_cycles (
    id text NOT NULL,
    range_version_id text NOT NULL,
    cycle_number integer NOT NULL,
    pair text DEFAULT 'BTC/USD'::text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    buy_level_id text,
    sell_level_id text,
    buy_price numeric(18,8),
    sell_price numeric(18,8),
    quantity numeric(18,8) NOT NULL,
    gross_pnl_usd numeric(18,8) DEFAULT 0 NOT NULL,
    fee_total_usd numeric(18,8) DEFAULT 0 NOT NULL,
    tax_reserve_usd numeric(18,8) DEFAULT 0 NOT NULL,
    net_pnl_usd numeric(18,8) DEFAULT 0 NOT NULL,
    net_pnl_pct numeric(10,4) DEFAULT 0 NOT NULL,
    buy_client_order_id text,
    sell_client_order_id text,
    buy_filled_at timestamp with time zone,
    sell_filled_at timestamp with time zone,
    hold_time_minutes integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    target_sell_level_id text,
    target_sell_price numeric(18,8),
    target_sell_quantity numeric(18,8),
    exit_policy_version text,
    target_kind text,
    target_rung_level_id text,
    target_calculation_json jsonb,
    risk_state_json jsonb,
    maker_exit_state_json jsonb,
    requires_review boolean DEFAULT false NOT NULL,
    review_reason text,
    review_code text,
    review_detected_at timestamp with time zone,
    review_source text
);


--
-- Name: grid_isolated_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.grid_isolated_events (
    id bigint NOT NULL,
    event_type text NOT NULL,
    pair text DEFAULT 'BTC/USD'::text NOT NULL,
    range_version_id text,
    level_id text,
    cycle_id text,
    mode text NOT NULL,
    message text NOT NULL,
    metadata_json jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: grid_isolated_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.grid_isolated_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: grid_isolated_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.grid_isolated_events_id_seq OWNED BY public.grid_isolated_events.id;


--
-- Name: grid_isolated_levels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.grid_isolated_levels (
    id text NOT NULL,
    range_version_id text NOT NULL,
    level_index integer NOT NULL,
    side text NOT NULL,
    price numeric(18,8) NOT NULL,
    notional_usd numeric(18,2) NOT NULL,
    quantity numeric(18,8) NOT NULL,
    status text DEFAULT 'planned'::text NOT NULL,
    filled_quantity numeric(18,8) DEFAULT 0 NOT NULL,
    filled_price numeric(18,8),
    client_order_id text NOT NULL,
    exchange_order_id text,
    post_only_attempts integer DEFAULT 0 NOT NULL,
    used_taker_fallback boolean DEFAULT false NOT NULL,
    net_profit_target_usd numeric(18,8) DEFAULT 0 NOT NULL,
    fee_estimate_usd numeric(18,8) DEFAULT 0 NOT NULL,
    tax_reserve_usd numeric(18,8) DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    placed_at timestamp with time zone,
    filled_at timestamp with time zone,
    cancelled_at timestamp with time zone,
    buy_maker_pending_at timestamp with time zone,
    buy_maker_pending_tick_id integer,
    buy_maker_requested_price numeric(18,8)
);


--
-- Name: grid_isolated_metrics_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.grid_isolated_metrics_snapshots (
    id bigint NOT NULL,
    pair text DEFAULT 'BTC/USD'::text NOT NULL,
    mode text NOT NULL,
    active_range_version_id text,
    open_levels integer DEFAULT 0 NOT NULL,
    open_cycles integer DEFAULT 0 NOT NULL,
    daily_order_count integer DEFAULT 0 NOT NULL,
    circuit_breaker_open boolean DEFAULT false NOT NULL,
    pump_dump_state text DEFAULT 'normal'::text NOT NULL,
    capital_reserved_usd numeric(18,2) DEFAULT 0 NOT NULL,
    capital_available_usd numeric(18,2) DEFAULT 0 NOT NULL,
    total_net_pnl_usd numeric(18,8) DEFAULT 0 NOT NULL,
    total_cycles_completed integer DEFAULT 0 NOT NULL,
    captured_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: grid_isolated_metrics_snapshots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.grid_isolated_metrics_snapshots_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: grid_isolated_metrics_snapshots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.grid_isolated_metrics_snapshots_id_seq OWNED BY public.grid_isolated_metrics_snapshots.id;


--
-- Name: grid_range_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.grid_range_versions (
    id text NOT NULL,
    version_number integer NOT NULL,
    pair text DEFAULT 'BTC/USD'::text NOT NULL,
    status text DEFAULT 'proposed'::text NOT NULL,
    mid_price numeric(18,8) NOT NULL,
    upper_price numeric(18,8) NOT NULL,
    lower_price numeric(18,8) NOT NULL,
    band_upper numeric(18,8) NOT NULL,
    band_middle numeric(18,8) NOT NULL,
    band_lower numeric(18,8) NOT NULL,
    band_width_pct numeric(8,4) NOT NULL,
    atr_pct numeric(8,4) NOT NULL,
    regime text NOT NULL,
    levels_count integer NOT NULL,
    geometric_ratio numeric(6,4) NOT NULL,
    capital_budget_usd numeric(18,2) NOT NULL,
    capital_per_level_usd numeric(18,2) NOT NULL,
    net_profit_target_pct numeric(6,3) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    activated_at timestamp with time zone,
    closed_at timestamp with time zone
);


--
-- Name: hybrid_reentry_watches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.hybrid_reentry_watches (
    id integer NOT NULL,
    exchange character varying(32) NOT NULL,
    pair character varying(24) NOT NULL,
    strategy character varying(64) NOT NULL,
    reason character varying(32) NOT NULL,
    status character varying(16) DEFAULT 'active'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    scan_id character varying(64),
    regime character varying(24),
    raw_signal character varying(16),
    reject_price numeric,
    ema20 numeric,
    price_vs_ema20_pct numeric,
    volume_ratio numeric,
    mtf_alignment numeric,
    signals_count integer,
    min_signals_required integer,
    meta jsonb DEFAULT '{}'::jsonb
);


--
-- Name: hybrid_reentry_watches_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.hybrid_reentry_watches_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: hybrid_reentry_watches_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.hybrid_reentry_watches_id_seq OWNED BY public.hybrid_reentry_watches.id;


--
-- Name: idca_cycle_exit_instructions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.idca_cycle_exit_instructions (
    id integer NOT NULL,
    cycle_id integer NOT NULL,
    pair text NOT NULL,
    mode text NOT NULL,
    type text NOT NULL,
    trigger_price numeric(18,8),
    trigger_direction text,
    trigger_time timestamp with time zone,
    timezone text DEFAULT 'Europe/Madrid'::text NOT NULL,
    close_pct numeric(5,2) NOT NULL,
    requested_quantity numeric(18,8),
    status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'user'::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    executing_started_at timestamp with time zone,
    execution_client_order_id text,
    executed_at timestamp with time zone,
    execution_exchange_order_id text,
    execution_price numeric(18,8),
    execution_quantity numeric(18,8),
    cost_basis_sold_usd numeric(18,4),
    realized_pnl_increment_usd numeric(18,4),
    remaining_capital_used_usd numeric(18,4),
    remaining_cycle_quantity_after numeric(18,8),
    gross_value_usd numeric(18,2),
    fees_usd numeric(18,4),
    net_value_usd numeric(18,2),
    cancelled_at timestamp with time zone,
    cancel_reason text,
    failure_reason text,
    telegram_sent_at timestamp with time zone,
    notes text,
    CONSTRAINT chk_exit_type_coherence CHECK ((((type = 'immediate'::text) AND (trigger_price IS NULL) AND (trigger_direction IS NULL) AND (trigger_time IS NULL)) OR ((type = 'price_target'::text) AND (trigger_price IS NOT NULL) AND (trigger_direction IS NOT NULL) AND (trigger_time IS NULL)) OR ((type = 'scheduled_time'::text) AND (trigger_price IS NULL) AND (trigger_direction IS NULL) AND (trigger_time IS NOT NULL)))),
    CONSTRAINT idca_cycle_exit_instructions_close_pct_check CHECK ((close_pct = ANY (ARRAY[(25)::numeric, (50)::numeric, (75)::numeric, (100)::numeric]))),
    CONSTRAINT idca_cycle_exit_instructions_mode_check CHECK ((mode = ANY (ARRAY['simulation'::text, 'live'::text]))),
    CONSTRAINT idca_cycle_exit_instructions_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'executing'::text, 'executed'::text, 'cancelled'::text, 'failed'::text, 'failed_requires_review'::text]))),
    CONSTRAINT idca_cycle_exit_instructions_trigger_direction_check CHECK (((trigger_direction = ANY (ARRAY['above'::text, 'below'::text])) OR (trigger_direction IS NULL))),
    CONSTRAINT idca_cycle_exit_instructions_type_check CHECK ((type = ANY (ARRAY['immediate'::text, 'price_target'::text, 'scheduled_time'::text])))
);


--
-- Name: TABLE idca_cycle_exit_instructions; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.idca_cycle_exit_instructions IS 'Instrucciones de salida manual/programada por ciclo IDCA. Máximo una instrucción activa (pending/executing/failed_requires_review) por ciclo, garantizado por índice único parcial.';


--
-- Name: idca_cycle_exit_instructions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.idca_cycle_exit_instructions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: idca_cycle_exit_instructions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.idca_cycle_exit_instructions_id_seq OWNED BY public.idca_cycle_exit_instructions.id;


--
-- Name: idca_cycle_observations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.idca_cycle_observations (
    cycle_id integer NOT NULL,
    favorable jsonb,
    adverse jsonb,
    observed_count integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: idca_grid_legs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.idca_grid_legs (
    id integer NOT NULL,
    pair text NOT NULL,
    cycle_id integer,
    leg_index integer NOT NULL,
    status text DEFAULT 'planned'::text NOT NULL,
    side text DEFAULT 'buy'::text NOT NULL,
    planned_price numeric(20,8) NOT NULL,
    executed_price numeric(20,8),
    quantity numeric(20,8),
    gross_pnl numeric(20,8),
    net_pnl numeric(20,8),
    fees numeric(20,8),
    reason text,
    natural_reason text,
    order_id text,
    observer_only boolean DEFAULT true NOT NULL,
    raw_json jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    grid_plan_id text,
    planned_entry_price numeric(20,8) DEFAULT NULL::numeric,
    planned_exit_price numeric(20,8) DEFAULT NULL::numeric,
    planned_notional_usd numeric(20,8) DEFAULT NULL::numeric,
    planned_capital_pct_of_cycle numeric(10,4) DEFAULT NULL::numeric,
    expected_gross_profit_usd numeric(20,8) DEFAULT NULL::numeric,
    expected_fees_usd numeric(20,8) DEFAULT NULL::numeric,
    expected_net_profit_usd numeric(20,8) DEFAULT NULL::numeric,
    trigger_condition_json jsonb,
    cancel_condition_json jsonb,
    regime_at_creation text,
    atr_pct_at_creation numeric(10,4) DEFAULT NULL::numeric,
    z_score_at_creation numeric(10,4) DEFAULT NULL::numeric,
    vwap_at_creation numeric(20,8) DEFAULT NULL::numeric,
    current_price_at_creation numeric(20,8) DEFAULT NULL::numeric,
    triggered_at timestamp with time zone,
    closed_at timestamp with time zone,
    grid_level_index integer,
    leg_role text
);


--
-- Name: idca_grid_legs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.idca_grid_legs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: idca_grid_legs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.idca_grid_legs_id_seq OWNED BY public.idca_grid_legs.id;


--
-- Name: idca_hybrid_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.idca_hybrid_events (
    id integer NOT NULL,
    ts timestamp with time zone DEFAULT now() NOT NULL,
    pair text NOT NULL,
    cycle_id integer,
    event_type text NOT NULL,
    severity text DEFAULT 'info'::text NOT NULL,
    observer_only boolean DEFAULT true NOT NULL,
    grid_plan_id text,
    leg_index integer,
    state_before text,
    state_after text,
    price numeric(20,8),
    quantity numeric(20,8),
    notional_usd numeric(20,8),
    expected_pnl_usd numeric(20,8),
    reason text,
    natural_reason text,
    raw_json jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: idca_hybrid_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.idca_hybrid_events_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: idca_hybrid_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.idca_hybrid_events_id_seq OWNED BY public.idca_hybrid_events.id;


--
-- Name: idca_hybrid_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.idca_hybrid_state (
    id integer NOT NULL,
    pair text NOT NULL,
    cycle_id integer,
    mode text DEFAULT 'off'::text NOT NULL,
    regime text DEFAULT 'unknown'::text NOT NULL,
    mean_reversion_state text DEFAULT 'neutral'::text NOT NULL,
    grid_state text DEFAULT 'inactive'::text NOT NULL,
    last_price numeric(20,8),
    vwap numeric(20,8),
    ema20 numeric(20,8),
    ema50 numeric(20,8),
    atr_pct numeric(10,4),
    z_score numeric(10,4),
    score integer,
    reason text,
    natural_reason text,
    raw_json jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: idca_hybrid_state_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.idca_hybrid_state_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: idca_hybrid_state_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.idca_hybrid_state_id_seq OWNED BY public.idca_hybrid_state.id;


--
-- Name: idca_phantom_order_audit_034; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.idca_phantom_order_audit_034 (
    audit_id integer NOT NULL,
    original_order_id integer NOT NULL,
    cycle_id integer NOT NULL,
    pair text NOT NULL,
    order_snapshot jsonb NOT NULL,
    audit_reason text NOT NULL,
    audited_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: idca_phantom_order_audit_034_audit_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.idca_phantom_order_audit_034_audit_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: idca_phantom_order_audit_034_audit_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.idca_phantom_order_audit_034_audit_id_seq OWNED BY public.idca_phantom_order_audit_034.audit_id;


--
-- Name: idca_price_context_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.idca_price_context_snapshots (
    id integer NOT NULL,
    pair text NOT NULL,
    bucket text NOT NULL,
    snapshot_date date NOT NULL,
    high_max numeric(18,8),
    low_min numeric(18,8),
    p95_high numeric(18,8),
    avg_close numeric(18,8),
    drawdown_from_high_pct numeric(8,4),
    range_position numeric(8,4),
    source text DEFAULT 'scheduled'::text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: idca_price_context_snapshots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.idca_price_context_snapshots_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: idca_price_context_snapshots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.idca_price_context_snapshots_id_seq OWNED BY public.idca_price_context_snapshots.id;


--
-- Name: idca_price_context_static; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.idca_price_context_static (
    id integer NOT NULL,
    pair text NOT NULL,
    high_2y numeric(18,8),
    high_2y_time timestamp without time zone,
    low_2y numeric(18,8),
    low_2y_time timestamp without time zone,
    year_high numeric(18,8),
    year_low numeric(18,8),
    last_p95_90d numeric(18,8),
    last_p95_180d numeric(18,8),
    last_drawdown_90d_pct numeric(8,4),
    last_drawdown_180d_pct numeric(8,4),
    last_range_position_90d numeric(8,4),
    last_range_position_180d numeric(8,4),
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: idca_price_context_static_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.idca_price_context_static_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: idca_price_context_static_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.idca_price_context_static_id_seq OWNED BY public.idca_price_context_static.id;


--
-- Name: idca_trailing_buy_telegram_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.idca_trailing_buy_telegram_state (
    pair character varying(20) NOT NULL,
    mode character varying(20) NOT NULL,
    state character varying(20) DEFAULT 'idle'::character varying NOT NULL,
    last_notified_at bigint,
    last_notified_best_price numeric(20,8),
    last_notified_state character varying(20),
    armed_at bigint,
    trigger_price numeric(20,8),
    local_low numeric(20,8),
    cancelled_at bigint,
    rearm_allowed_after bigint,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: idca_vwap_anchors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.idca_vwap_anchors (
    pair character varying(20) NOT NULL,
    anchor_price numeric(20,8) NOT NULL,
    anchor_ts bigint NOT NULL,
    set_at bigint NOT NULL,
    drawdown_pct numeric(10,4) DEFAULT 0 NOT NULL,
    prev_price numeric(20,8),
    prev_ts bigint,
    prev_set_at bigint,
    prev_replaced_at bigint,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: institutional_dca_asset_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.institutional_dca_asset_configs (
    id integer NOT NULL,
    pair text NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    min_dip_pct numeric(5,2) DEFAULT 2.00 NOT NULL,
    dip_reference text DEFAULT 'hybrid'::text NOT NULL,
    require_rebound_confirmation boolean DEFAULT true NOT NULL,
    trailing_buy_enabled boolean DEFAULT true NOT NULL,
    safety_orders_json jsonb DEFAULT '[{"dipPct": 2.0, "sizePctOfAssetBudget": 25}, {"dipPct": 4.0, "sizePctOfAssetBudget": 25}, {"dipPct": 6.0, "sizePctOfAssetBudget": 25}, {"dipPct": 8.0, "sizePctOfAssetBudget": 25}]'::jsonb NOT NULL,
    max_safety_orders integer DEFAULT 4 NOT NULL,
    take_profit_pct numeric(5,2) DEFAULT 4.00 NOT NULL,
    dynamic_take_profit boolean DEFAULT true NOT NULL,
    trailing_pct numeric(5,2) DEFAULT 1.20 NOT NULL,
    partial_take_profit_pct numeric(5,2) DEFAULT 30.00 NOT NULL,
    breakeven_enabled boolean DEFAULT true NOT NULL,
    cooldown_minutes_between_buys integer DEFAULT 180 NOT NULL,
    max_cycle_duration_hours integer DEFAULT 720 NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    protection_activation_pct numeric(5,2) DEFAULT 1.00 NOT NULL,
    trailing_activation_pct numeric(5,2) DEFAULT 3.50 NOT NULL,
    trailing_margin_pct numeric(5,2) DEFAULT 1.50 NOT NULL,
    rebound_min_pct numeric(5,2) DEFAULT 0.30 NOT NULL,
    vwap_enabled boolean DEFAULT false NOT NULL,
    vwap_dynamic_safety_enabled boolean DEFAULT false NOT NULL,
    ladder_atrp_config_json jsonb,
    ladder_atrp_enabled boolean DEFAULT false NOT NULL,
    trailing_buy_level_1_config_json jsonb,
    be_net_buffer_pct numeric(5,3) DEFAULT 0.30 NOT NULL,
    dynamic_distance_config_json jsonb,
    entry_mode text DEFAULT 'assisted_entry'::text NOT NULL,
    dynamic_rebound_config_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT chk_dip_reference_valid CHECK ((dip_reference = ANY (ARRAY['hybrid'::text, 'swing_high'::text, 'window_high'::text]))),
    CONSTRAINT idca_asset_configs_entry_mode_check CHECK ((entry_mode = ANY (ARRAY['assisted_entry'::text, 'dynamic_intelligent_entry'::text, 'legacy'::text])))
);


--
-- Name: COLUMN institutional_dca_asset_configs.be_net_buffer_pct; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_asset_configs.be_net_buffer_pct IS 'Buffer above avgEntryPrice for net break-even protection stops (covers fees+spread). Default 0.30%%';


--
-- Name: COLUMN institutional_dca_asset_configs.dynamic_distance_config_json; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_asset_configs.dynamic_distance_config_json IS 'Dynamic Distance configuration: mode (manual/dynamic_hybrid), atrMultiplier, aggressiveness, clamps, feeFloor, feature toggles';


--
-- Name: COLUMN institutional_dca_asset_configs.entry_mode; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_asset_configs.entry_mode IS 'Entry distance mode: assisted_entry (slider-based + optional smart adjustment) | dynamic_intelligent_entry (ATR/market-driven) | legacy (backward-compat fallback)';


--
-- Name: COLUMN institutional_dca_asset_configs.dynamic_rebound_config_json; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_asset_configs.dynamic_rebound_config_json IS 'Dynamic rebound config for intelligent trailing buy: minReboundPct, maxReboundPct, reboundAtrMultiplier, minRequiredDropRetentionRatio, minActualDrawdownRetentionRatio, antiOverextendedEnabled';


--
-- Name: institutional_dca_asset_configs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.institutional_dca_asset_configs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: institutional_dca_asset_configs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.institutional_dca_asset_configs_id_seq OWNED BY public.institutional_dca_asset_configs.id;


--
-- Name: institutional_dca_backtests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.institutional_dca_backtests (
    id integer NOT NULL,
    pair text NOT NULL,
    from_date timestamp without time zone NOT NULL,
    to_date timestamp without time zone NOT NULL,
    config_snapshot_json jsonb NOT NULL,
    total_return_pct numeric(10,4),
    total_return_usd numeric(18,2),
    max_drawdown_pct numeric(10,4),
    win_rate_pct numeric(10,4),
    profit_factor numeric(10,4),
    cycles_count integer,
    avg_cycle_duration_hours numeric(10,2),
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: institutional_dca_backtests_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.institutional_dca_backtests_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: institutional_dca_backtests_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.institutional_dca_backtests_id_seq OWNED BY public.institutional_dca_backtests.id;


--
-- Name: institutional_dca_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.institutional_dca_config (
    id integer NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    mode text DEFAULT 'disabled'::text NOT NULL,
    allocated_capital_usd numeric(18,2) DEFAULT 1000.00 NOT NULL,
    protect_principal boolean DEFAULT true NOT NULL,
    reinvest_mode text DEFAULT 'none'::text NOT NULL,
    max_module_exposure_pct numeric(5,2) DEFAULT 80.00 NOT NULL,
    max_asset_exposure_pct numeric(5,2) DEFAULT 50.00 NOT NULL,
    max_module_drawdown_pct numeric(5,2) DEFAULT 15.00 NOT NULL,
    max_combined_btc_exposure_pct numeric(5,2) DEFAULT 40.00 NOT NULL,
    max_combined_eth_exposure_pct numeric(5,2) DEFAULT 30.00 NOT NULL,
    block_on_breakdown boolean DEFAULT true NOT NULL,
    block_on_high_spread boolean DEFAULT true NOT NULL,
    block_on_sell_pressure boolean DEFAULT true NOT NULL,
    scheduler_interval_seconds integer DEFAULT 60 NOT NULL,
    local_high_lookback_minutes integer DEFAULT 1440 NOT NULL,
    smart_mode_enabled boolean DEFAULT true NOT NULL,
    volatility_trailing_enabled boolean DEFAULT true NOT NULL,
    adaptive_tp_enabled boolean DEFAULT true NOT NULL,
    adaptive_position_sizing_enabled boolean DEFAULT true NOT NULL,
    btc_market_gate_for_eth_enabled boolean DEFAULT true NOT NULL,
    learning_window_cycles integer DEFAULT 20 NOT NULL,
    learning_auto_apply boolean DEFAULT false NOT NULL,
    min_trailing_pct_btc numeric(5,2) DEFAULT 0.50 NOT NULL,
    max_trailing_pct_btc numeric(5,2) DEFAULT 2.50 NOT NULL,
    min_trailing_pct_eth numeric(5,2) DEFAULT 0.80 NOT NULL,
    max_trailing_pct_eth numeric(5,2) DEFAULT 3.50 NOT NULL,
    min_tp_pct_btc numeric(5,2) DEFAULT 2.00 NOT NULL,
    max_tp_pct_btc numeric(5,2) DEFAULT 6.00 NOT NULL,
    min_tp_pct_eth numeric(5,2) DEFAULT 2.50 NOT NULL,
    max_tp_pct_eth numeric(5,2) DEFAULT 8.00 NOT NULL,
    market_score_weights_json jsonb DEFAULT '{"rsi": 15, "ema20_slope": 10, "ema50_slope": 10, "btc_condition": 15, "ema20_distance": 15, "ema50_distance": 10, "relative_volume": 10, "drawdown_from_high": 15}'::jsonb NOT NULL,
    partial_tp_min_pct numeric(5,2) DEFAULT 20.00 NOT NULL,
    partial_tp_max_pct numeric(5,2) DEFAULT 50.00 NOT NULL,
    simulation_initial_balance_usd numeric(18,2) DEFAULT 10000.00 NOT NULL,
    simulation_fee_pct numeric(5,3) DEFAULT 0.400 NOT NULL,
    simulation_slippage_pct numeric(5,3) DEFAULT 0.100 NOT NULL,
    simulation_telegram_enabled boolean DEFAULT false NOT NULL,
    event_retention_days integer DEFAULT 90 NOT NULL,
    order_archive_days integer DEFAULT 180 NOT NULL,
    telegram_enabled boolean DEFAULT false NOT NULL,
    telegram_chat_id text,
    telegram_thread_id text,
    telegram_summary_mode text DEFAULT 'compact'::text NOT NULL,
    telegram_cooldown_seconds integer DEFAULT 30 NOT NULL,
    telegram_alert_toggles_json jsonb DEFAULT '{"tp_armed": true, "buy_blocked": true, "cycle_closed": true, "cycle_started": true, "daily_summary": true, "trailing_exit": true, "breakeven_exit": true, "critical_error": true, "trailing_updated": false, "base_buy_executed": true, "safety_buy_executed": true, "partial_sell_executed": true, "smart_adjustment_applied": true, "simulation_alerts_enabled": true}'::jsonb NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    dynamic_tp_config_json jsonb DEFAULT '{"baseTpPctBtc": 4.0, "baseTpPctEth": 5.0, "mainMaxTpPctBtc": 6.0, "mainMaxTpPctEth": 8.0, "mainMinTpPctBtc": 2.0, "mainMinTpPctEth": 2.5, "plusMaxTpPctBtc": 5.0, "plusMaxTpPctEth": 6.0, "plusMinTpPctBtc": 2.5, "plusMinTpPctEth": 3.0, "strongReboundBonusMain": 0.3, "strongReboundBonusPlus": 0.2, "lowVolatilityAdjustMain": -0.2, "lowVolatilityAdjustPlus": -0.1, "highVolatilityAdjustMain": 0.3, "highVolatilityAdjustPlus": 0.2, "reductionPerExtraBuyMain": 0.3, "reductionPerExtraBuyPlus": 0.2, "weakReboundReductionMain": 0.5, "weakReboundReductionPlus": 0.3}'::jsonb NOT NULL,
    plus_config_json jsonb DEFAULT '{"enabled": false, "baseTpPctBtc": 4.0, "baseTpPctEth": 4.5, "entryDipSteps": [2.0, 3.5, 5.0], "maxPlusEntries": 3, "trailingPctBtc": 1.0, "trailingPctEth": 1.2, "entrySizingMode": "fixed", "capitalAllocationPct": 15, "maxPlusCyclesPerMain": 2, "requireMainExhausted": true, "activationExtraDipPct": 4.0, "autoCloseIfMainClosed": true, "maxExposurePctPerAsset": 20, "cooldownMinutesBetweenBuys": 60, "requireReboundConfirmation": true}'::jsonb NOT NULL,
    recovery_config_json jsonb DEFAULT '{"enabled": false, "recoveryTpPctBtc": 2.5, "recoveryTpPctEth": 3.0, "maxPairExposurePct": 40, "maxRecoveryEntries": 2, "capitalAllocationPct": 10, "activationDrawdownPct": 25, "autoCloseIfMainClosed": true, "maxRecoveryCapitalUsd": 500, "maxTotalCyclesPerPair": 3, "recoveryEntryDipSteps": [2.0, 4.0], "recoveryTrailingPctBtc": 0.8, "recoveryTrailingPctEth": 1.0, "autoCloseIfMainRecovers": false, "maxRecoveryCyclesPerMain": 1, "maxRecoveryDurationHours": 168, "minMarketScoreForRecovery": 40, "requireReboundConfirmation": true, "cooldownMinutesAfterMainBuy": 120, "cooldownMinutesBetweenRecovery": 360}'::jsonb NOT NULL,
    scheduler_idle_seconds integer DEFAULT 900 NOT NULL,
    scheduler_active_seconds integer DEFAULT 300 NOT NULL,
    scheduler_protected_seconds integer DEFAULT 120 NOT NULL,
    entry_ui_json jsonb,
    telegram_ui_json jsonb,
    execution_fees_json jsonb,
    idca_dynamic_anchor_enabled boolean DEFAULT true NOT NULL,
    idca_dynamic_anchor_fallback_to_legacy boolean DEFAULT true NOT NULL,
    idca_dynamic_anchor_emergency_disable boolean DEFAULT false NOT NULL
);


--
-- Name: COLUMN institutional_dca_config.idca_dynamic_anchor_enabled; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_config.idca_dynamic_anchor_enabled IS 'Si true, la Ancla Dinámica IDCA decide la referencia de entrada para nuevas entradas';


--
-- Name: COLUMN institutional_dca_config.idca_dynamic_anchor_fallback_to_legacy; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_config.idca_dynamic_anchor_fallback_to_legacy IS 'Si true y el servicio dinámico falla, cae al comportamiento anterior (VWAP anchor si existe, Hybrid si no)';


--
-- Name: COLUMN institutional_dca_config.idca_dynamic_anchor_emergency_disable; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_config.idca_dynamic_anchor_emergency_disable IS 'Kill switch de emergencia: si true, vuelve inmediatamente al comportamiento anterior sin tocar ciclos ni DB sensible';


--
-- Name: institutional_dca_config_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.institutional_dca_config_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: institutional_dca_config_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.institutional_dca_config_id_seq OWNED BY public.institutional_dca_config.id;


--
-- Name: institutional_dca_cycles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.institutional_dca_cycles (
    id integer NOT NULL,
    pair text NOT NULL,
    strategy text DEFAULT 'institutional_dca_v1'::text NOT NULL,
    mode text NOT NULL,
    status text DEFAULT 'idle'::text NOT NULL,
    capital_reserved_usd numeric(18,2) DEFAULT 0 NOT NULL,
    capital_used_usd numeric(18,2) DEFAULT 0 NOT NULL,
    total_quantity numeric(18,8) DEFAULT 0 NOT NULL,
    avg_entry_price numeric(18,8),
    current_price numeric(18,8),
    unrealized_pnl_usd numeric(18,2) DEFAULT 0,
    unrealized_pnl_pct numeric(10,4) DEFAULT 0,
    realized_pnl_usd numeric(18,2) DEFAULT 0,
    buy_count integer DEFAULT 0 NOT NULL,
    highest_price_after_tp numeric(18,8),
    tp_target_pct numeric(5,2),
    tp_target_price numeric(18,8),
    tp_armed_at timestamp without time zone,
    trailing_pct numeric(5,2),
    trailing_active_at timestamp without time zone,
    next_buy_level_pct numeric(5,2),
    next_buy_price numeric(18,8),
    market_score numeric(5,2),
    volatility_score numeric(5,2),
    adaptive_size_profile text,
    last_buy_at timestamp without time zone,
    close_reason text,
    max_drawdown_pct numeric(5,2) DEFAULT 0,
    notes_json jsonb,
    started_at timestamp without time zone DEFAULT now() NOT NULL,
    closed_at timestamp without time zone,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    tp_breakdown_json jsonb,
    cycle_type text DEFAULT 'main'::text NOT NULL,
    parent_cycle_id integer,
    plus_cycles_completed integer DEFAULT 0 NOT NULL,
    is_manual_cycle boolean DEFAULT false NOT NULL,
    exchange_source text,
    estimated_fee_pct numeric(8,4),
    estimated_fee_usd numeric(18,2),
    fees_override_manual boolean DEFAULT false NOT NULL,
    import_warning_acknowledged boolean DEFAULT false NOT NULL,
    is_imported boolean DEFAULT false NOT NULL,
    imported_at timestamp without time zone,
    source_type text,
    managed_by text,
    solo_salida boolean DEFAULT false NOT NULL,
    import_notes text,
    import_snapshot_json jsonb,
    protection_armed_at timestamp without time zone,
    protection_stop_price numeric(18,8),
    base_price numeric(18,8),
    base_price_type text,
    base_price_window_minutes integer,
    base_price_timestamp timestamp without time zone,
    base_price_meta_json jsonb,
    entry_dip_pct numeric(10,4),
    last_manual_edit_at timestamp without time zone,
    last_manual_edit_reason text,
    edit_history_json jsonb DEFAULT '[]'::jsonb,
    skipped_safety_levels integer DEFAULT 0,
    skipped_levels_detail jsonb,
    exit_overrides_json jsonb,
    total_cost_basis_usd numeric(18,2) DEFAULT 0 NOT NULL,
    realized_cost_basis_usd numeric(18,2) DEFAULT 0 NOT NULL,
    partial_sell_count integer DEFAULT 0 NOT NULL,
    last_partial_sell_at timestamp with time zone,
    reconciliation_status text,
    reconciliation_blocked_reason text,
    reconciliation_blocked_at timestamp without time zone,
    needs_manual_review boolean DEFAULT false,
    manual_review_reason text
);


--
-- Name: COLUMN institutional_dca_cycles.exit_overrides_json; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_cycles.exit_overrides_json IS 'Per-cycle exit override toggles set via UI. Shape: { timeStopDisabled: bool, timeStopDisabledAt: string, timeStopDisabledBy: "manual" }';


--
-- Name: COLUMN institutional_dca_cycles.total_cost_basis_usd; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_cycles.total_cost_basis_usd IS 'Coste histórico total comprado por el ciclo. Sube con cada compra, NUNCA baja. Denominador para realizedPnlPct en ciclos cerrados.';


--
-- Name: COLUMN institutional_dca_cycles.realized_cost_basis_usd; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_cycles.realized_cost_basis_usd IS 'Coste acumulado de la parte ya vendida (Lote 4 ventas parciales). Sube con cada venta parcial.';


--
-- Name: COLUMN institutional_dca_cycles.partial_sell_count; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_cycles.partial_sell_count IS 'Número de ventas parciales ejecutadas sobre este ciclo.';


--
-- Name: COLUMN institutional_dca_cycles.last_partial_sell_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_cycles.last_partial_sell_at IS 'Timestamp de la última venta parcial ejecutada.';


--
-- Name: institutional_dca_cycles_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.institutional_dca_cycles_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: institutional_dca_cycles_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.institutional_dca_cycles_id_seq OWNED BY public.institutional_dca_cycles.id;


--
-- Name: institutional_dca_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.institutional_dca_events (
    id integer NOT NULL,
    cycle_id integer,
    pair text,
    mode text,
    event_type text NOT NULL,
    severity text DEFAULT 'info'::text NOT NULL,
    message text NOT NULL,
    payload_json jsonb,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    reason_code text,
    human_title text,
    human_message text,
    technical_summary text
);


--
-- Name: institutional_dca_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.institutional_dca_events_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: institutional_dca_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.institutional_dca_events_id_seq OWNED BY public.institutional_dca_events.id;


--
-- Name: institutional_dca_ohlcv_cache; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.institutional_dca_ohlcv_cache (
    id integer NOT NULL,
    pair text NOT NULL,
    timeframe text NOT NULL,
    ts timestamp without time zone NOT NULL,
    open numeric(18,8) NOT NULL,
    high numeric(18,8) NOT NULL,
    low numeric(18,8) NOT NULL,
    close numeric(18,8) NOT NULL,
    volume numeric(18,8) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: institutional_dca_ohlcv_cache_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.institutional_dca_ohlcv_cache_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: institutional_dca_ohlcv_cache_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.institutional_dca_ohlcv_cache_id_seq OWNED BY public.institutional_dca_ohlcv_cache.id;


--
-- Name: institutional_dca_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.institutional_dca_orders (
    id integer NOT NULL,
    cycle_id integer NOT NULL,
    pair text NOT NULL,
    mode text NOT NULL,
    order_type text NOT NULL,
    buy_index integer,
    side text NOT NULL,
    price numeric(18,8) NOT NULL,
    quantity numeric(18,8) NOT NULL,
    gross_value_usd numeric(18,2) NOT NULL,
    fees_usd numeric(18,2) DEFAULT 0 NOT NULL,
    slippage_usd numeric(18,2) DEFAULT 0 NOT NULL,
    net_value_usd numeric(18,2) NOT NULL,
    trigger_reason text,
    exchange_order_id text,
    executed_at timestamp without time zone DEFAULT now() NOT NULL,
    human_reason text,
    execution_status text DEFAULT 'pending'::text,
    intended_quantity numeric(18,8),
    intended_usd numeric(18,2),
    executed_quantity numeric(18,8),
    executed_usd numeric(18,2),
    avg_fill_price numeric(18,8),
    raw_exchange_response_json jsonb,
    voided_reason text,
    voided_at timestamp without time zone,
    reconciled_at timestamp without time zone,
    size_adjusted boolean DEFAULT false,
    original_intended_usd numeric(18,2),
    adjusted_usd numeric(18,2),
    idempotency_key text,
    available_quote_before numeric(18,2),
    spendable_quote numeric(18,2),
    needs_verification_reason text,
    gross_base_qty numeric(18,8),
    net_base_qty numeric(18,8),
    fee_asset text,
    fee_amount numeric(18,8),
    fee_source text,
    entry_source text
);


--
-- Name: TABLE institutional_dca_orders; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.institutional_dca_orders IS 'IDCA Orders with execution traceability (HOTFIX: requires confirmed fill before cycle update)';


--
-- Name: COLUMN institutional_dca_orders.execution_status; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_orders.execution_status IS 'Status: pending, submitted, filled, partially_filled, rejected, canceled, failed, phantom_voided, verified, reconciled';


--
-- Name: COLUMN institutional_dca_orders.gross_base_qty; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_orders.gross_base_qty IS 'Gross quantity filled by exchange (before base-asset fee deduction)';


--
-- Name: COLUMN institutional_dca_orders.net_base_qty; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_orders.net_base_qty IS 'Net quantity available after base-asset fee deduction (used for cycle.totalQuantity)';


--
-- Name: COLUMN institutional_dca_orders.fee_asset; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_orders.fee_asset IS 'Asset in which fee was charged (e.g., BTC, USD, null if unknown)';


--
-- Name: COLUMN institutional_dca_orders.fee_amount; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_orders.fee_amount IS 'Fee amount in the fee_asset currency';


--
-- Name: COLUMN institutional_dca_orders.fee_source; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_orders.fee_source IS 'Source of fee data: exchange_api, inferred_from_default_pct, manual, null';


--
-- Name: COLUMN institutional_dca_orders.entry_source; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.institutional_dca_orders.entry_source IS 'Solo compras nuevas confirmadas: trailing_buy, normal, plus o recovery; NULL significa no documentado.';


--
-- Name: institutional_dca_orders_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.institutional_dca_orders_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: institutional_dca_orders_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.institutional_dca_orders_id_seq OWNED BY public.institutional_dca_orders.id;


--
-- Name: institutional_dca_simulation_wallet; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.institutional_dca_simulation_wallet (
    id integer NOT NULL,
    initial_balance_usd numeric(18,2) DEFAULT 10000.00 NOT NULL,
    available_balance_usd numeric(18,2) DEFAULT 10000.00 NOT NULL,
    used_balance_usd numeric(18,2) DEFAULT 0 NOT NULL,
    realized_pnl_usd numeric(18,2) DEFAULT 0 NOT NULL,
    unrealized_pnl_usd numeric(18,2) DEFAULT 0 NOT NULL,
    total_equity_usd numeric(18,2) DEFAULT 10000.00 NOT NULL,
    total_cycles_simulated integer DEFAULT 0 NOT NULL,
    total_orders_simulated integer DEFAULT 0 NOT NULL,
    last_reset_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: institutional_dca_simulation_wallet_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.institutional_dca_simulation_wallet_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: institutional_dca_simulation_wallet_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.institutional_dca_simulation_wallet_id_seq OWNED BY public.institutional_dca_simulation_wallet.id;


--
-- Name: lot_matches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lot_matches (
    id integer NOT NULL,
    sell_fill_txid text NOT NULL,
    lot_id text NOT NULL,
    matched_qty numeric(18,8) NOT NULL,
    buy_price numeric(18,8) NOT NULL,
    sell_price numeric(18,8) NOT NULL,
    buy_fee_allocated numeric(18,8) NOT NULL,
    sell_fee_allocated numeric(18,8) NOT NULL,
    pnl_net numeric(18,8) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: lot_matches_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.lot_matches_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: lot_matches_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.lot_matches_id_seq OWNED BY public.lot_matches.id;


--
-- Name: market_candles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.market_candles (
    id bigint NOT NULL,
    pair text NOT NULL,
    timeframe text NOT NULL,
    source text DEFAULT 'kraken'::text NOT NULL,
    open_time timestamp with time zone NOT NULL,
    close_time timestamp with time zone,
    open numeric(30,12) NOT NULL,
    high numeric(30,12) NOT NULL,
    low numeric(30,12) NOT NULL,
    close numeric(30,12) NOT NULL,
    volume numeric(30,12),
    is_closed boolean DEFAULT true NOT NULL,
    fetched_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: TABLE market_candles; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.market_candles IS 'Cache persistente de velas OHLCV para todos los módulos del sistema. No es fuente primaria.';


--
-- Name: COLUMN market_candles.source; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.market_candles.source IS 'Fuente original: kraken, mds_cache, db_fallback, etc.';


--
-- Name: COLUMN market_candles.is_closed; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.market_candles.is_closed IS 'TRUE si la vela está cerrada, FALSE si está en formación';


--
-- Name: COLUMN market_candles.fetched_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.market_candles.fetched_at IS 'Timestamp de cuando se obtuvo la vela de la fuente';


--
-- Name: market_candles_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.market_candles_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: market_candles_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.market_candles_id_seq OWNED BY public.market_candles.id;


--
-- Name: market_data; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.market_data (
    id integer NOT NULL,
    pair text NOT NULL,
    price numeric NOT NULL,
    volume numeric,
    "timestamp" timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    volume_24h numeric(18,2),
    change_24h numeric(10,2)
);


--
-- Name: market_data_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.market_data_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: market_data_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.market_data_id_seq OWNED BY public.market_data.id;


--
-- Name: market_metrics_evaluations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.market_metrics_evaluations (
    id bigint NOT NULL,
    pair text NOT NULL,
    side text DEFAULT 'buy'::text NOT NULL,
    ts timestamp with time zone DEFAULT now() NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    score integer DEFAULT 0 NOT NULL,
    risk_level text DEFAULT 'DESCONOCIDO'::text NOT NULL,
    bias text DEFAULT 'DESCONOCIDO'::text NOT NULL,
    action text DEFAULT 'PERMITIR'::text NOT NULL,
    mode text DEFAULT 'observacion'::text NOT NULL,
    reasons text[] DEFAULT '{}'::text[] NOT NULL,
    snapshot jsonb DEFAULT '{}'::jsonb NOT NULL
);


--
-- Name: market_metrics_evaluations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.market_metrics_evaluations_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: market_metrics_evaluations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.market_metrics_evaluations_id_seq OWNED BY public.market_metrics_evaluations.id;


--
-- Name: market_metrics_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.market_metrics_snapshots (
    id bigint NOT NULL,
    source text NOT NULL,
    metric text NOT NULL,
    asset text,
    pair text,
    value numeric NOT NULL,
    ts_provider timestamp with time zone,
    ts_ingested timestamp with time zone DEFAULT now() NOT NULL,
    meta jsonb DEFAULT '{}'::jsonb NOT NULL
);


--
-- Name: market_metrics_snapshots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.market_metrics_snapshots_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: market_metrics_snapshots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.market_metrics_snapshots_id_seq OWNED BY public.market_metrics_snapshots.id;


--
-- Name: master_backups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.master_backups (
    id integer NOT NULL,
    name text NOT NULL,
    original_name text,
    type text NOT NULL,
    file_path text NOT NULL,
    size text NOT NULL,
    notes text,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    marked_as_master_at timestamp without time zone DEFAULT now() NOT NULL,
    metrics jsonb,
    system_info jsonb,
    tags text[] DEFAULT ARRAY[]::text[] NOT NULL,
    priority integer DEFAULT 10 NOT NULL,
    protection text DEFAULT 'permanent'::text NOT NULL
);


--
-- Name: master_backups_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.master_backups_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: master_backups_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.master_backups_id_seq OWNED BY public.master_backups.id;


--
-- Name: notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notifications (
    id integer NOT NULL,
    type text NOT NULL,
    message text NOT NULL,
    sent boolean DEFAULT false NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    telegram_sent boolean DEFAULT false NOT NULL,
    sent_at timestamp without time zone
);


--
-- Name: notifications_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.notifications_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: notifications_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.notifications_id_seq OWNED BY public.notifications.id;


--
-- Name: open_positions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.open_positions (
    id integer NOT NULL,
    lot_id text NOT NULL,
    pair text NOT NULL,
    buy_txid text,
    buy_price numeric,
    buy_amount numeric,
    buy_cost numeric,
    buy_fee numeric DEFAULT 0,
    opened_at timestamp without time zone DEFAULT now() NOT NULL,
    target_profit_pct numeric,
    stop_loss_pct numeric,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    sg_break_even_activated boolean DEFAULT false,
    sg_trailing_activated boolean DEFAULT false,
    sg_current_stop_price numeric(18,8),
    sg_scale_out_done boolean DEFAULT false,
    config_snapshot_json jsonb,
    entry_price numeric(18,8),
    amount numeric(18,8),
    qty_remaining numeric(18,8),
    qty_filled numeric(18,8) DEFAULT 0,
    highest_price numeric(18,8),
    trade_id text,
    kraken_order_id text,
    entry_strategy_id text DEFAULT 'momentum_cycle'::text,
    entry_signal_tf text DEFAULT 'cycle'::text,
    signal_confidence numeric(5,2),
    signal_reason text,
    entry_mode text,
    entry_fee numeric(18,8) DEFAULT 0,
    time_stop_disabled boolean DEFAULT false,
    time_stop_expired_at timestamp without time zone,
    be_progressive_level integer DEFAULT 0,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    exchange text DEFAULT 'kraken'::text NOT NULL,
    status text DEFAULT 'OPEN'::text,
    client_order_id character varying(255),
    order_intent_id integer,
    expected_amount numeric(18,8),
    total_cost_quote numeric(18,8) DEFAULT 0,
    total_amount_base numeric(18,8) DEFAULT 0,
    average_entry_price numeric(18,8),
    fill_count integer DEFAULT 0,
    last_fill_id text,
    first_fill_at timestamp without time zone,
    last_fill_at timestamp without time zone,
    venue_order_id text,
    entry_context_json jsonb,
    execution_mode text DEFAULT 'REAL'::text,
    policy_version text,
    engine_owner text,
    origin text,
    setup_tag text,
    signal_id text,
    market_context_id text,
    regime_at_entry text,
    direction_at_entry text,
    macro_at_entry text,
    atr_pct_at_entry numeric(8,4),
    initial_stop_price numeric(18,8),
    initial_stop_distance_pct numeric(8,4),
    initial_stop_distance_usd numeric(18,8),
    risk_usd numeric(18,8),
    mfe numeric(18,8) DEFAULT 0,
    mae numeric(18,8) DEFAULT 0,
    mfe_r numeric(10,4) DEFAULT 0,
    mae_r numeric(10,4) DEFAULT 0,
    break_even_stop_price numeric(18,8),
    trailing_stop_price numeric(18,8),
    trailing_highest_price numeric(18,8),
    lowest_price numeric(18,8),
    filled_notional_usd numeric(18,8)
);


--
-- Name: TABLE open_positions; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.open_positions IS 'Stores currently open trading positions';


--
-- Name: COLUMN open_positions.status; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.open_positions.status IS 'Position lifecycle: PENDING_FILL, OPEN, FAILED, CANCELLED';


--
-- Name: COLUMN open_positions.client_order_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.open_positions.client_order_id IS 'UUID linking position to order_intent for idempotent upsert';


--
-- Name: COLUMN open_positions.total_cost_quote; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.open_positions.total_cost_quote IS 'Sum of (fill.amount * fill.price) in quote currency';


--
-- Name: COLUMN open_positions.total_amount_base; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.open_positions.total_amount_base IS 'Sum of fill.amount in base currency';


--
-- Name: COLUMN open_positions.average_entry_price; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.open_positions.average_entry_price IS 'Coste medio = total_cost_quote / total_amount_base';


--
-- Name: open_positions_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.open_positions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: open_positions_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.open_positions_id_seq OWNED BY public.open_positions.id;


--
-- Name: order_intents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_intents (
    id integer NOT NULL,
    client_order_id text NOT NULL,
    exchange text NOT NULL,
    pair text NOT NULL,
    side text NOT NULL,
    volume numeric(18,8) NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    exchange_order_id text,
    matched_trade_id integer,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    hybrid_guard_watch_id integer,
    hybrid_guard_reason text,
    internal_intent_id text,
    engine_owner text,
    policy_version text,
    execution_mode text,
    lot_id text,
    requested_price numeric(18,8),
    order_type text,
    reason text,
    fill_price numeric(18,8),
    fill_volume numeric(18,8),
    fee_usd numeric(18,8),
    reserved_quote_usd numeric(18,8),
    reserved_quote_currency text
);


--
-- Name: TABLE order_intents; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.order_intents IS 'Stores bot order intents for attribution of synced trades';


--
-- Name: COLUMN order_intents.client_order_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.order_intents.client_order_id IS 'UUID generated by bot before sending order';


--
-- Name: COLUMN order_intents.status; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.order_intents.status IS 'pending, accepted, filled, failed, expired';


--
-- Name: order_intents_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.order_intents_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: order_intents_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.order_intents_id_seq OWNED BY public.order_intents.id;


--
-- Name: portfolio_holdings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.portfolio_holdings (
    id integer NOT NULL,
    asset text NOT NULL,
    exchange text NOT NULL,
    quantity numeric(18,8) DEFAULT 0 NOT NULL,
    cost_basis_usd numeric(18,2) DEFAULT 0 NOT NULL,
    current_price_usd numeric(18,2),
    current_value_usd numeric(18,2),
    unrealized_pnl_usd numeric(18,2),
    unrealized_pnl_pct numeric(8,2),
    last_valuation_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT portfolio_holdings_quantity_check CHECK ((quantity >= (0)::numeric))
);


--
-- Name: portfolio_holdings_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.portfolio_holdings_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: portfolio_holdings_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.portfolio_holdings_id_seq OWNED BY public.portfolio_holdings.id;


--
-- Name: portfolio_inventory_attribution; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.portfolio_inventory_attribution (
    id integer NOT NULL,
    attribution_id text NOT NULL,
    exchange text NOT NULL,
    asset text NOT NULL,
    mode text NOT NULL,
    quantity numeric(18,8) DEFAULT 0 NOT NULL,
    cost_basis_usd numeric(18,2) DEFAULT 0 NOT NULL,
    source_type text DEFAULT 'MANUAL'::text NOT NULL,
    source_id text,
    cycle_id text,
    tranche_id text,
    lot_id text,
    status text DEFAULT 'ACTIVE'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT portfolio_inventory_attribution_mode_check CHECK ((mode = ANY (ARRAY['AMA'::text, 'GRID'::text, 'IDCA'::text, 'SPOT_NORMAL'::text, 'MANUAL'::text]))),
    CONSTRAINT portfolio_inventory_attribution_quantity_check CHECK ((quantity >= (0)::numeric)),
    CONSTRAINT portfolio_inventory_attribution_source_type_check CHECK ((source_type = ANY (ARRAY['GRID_FILL'::text, 'IDCA_LOT'::text, 'AMA_TRANCHE'::text, 'TRADING_POSITION'::text, 'MANUAL'::text, 'BOOTSTRAP'::text]))),
    CONSTRAINT portfolio_inventory_attribution_status_check CHECK ((status = ANY (ARRAY['ACTIVE'::text, 'REDUCED'::text, 'CLOSED'::text, 'TRANSFERRED'::text])))
);


--
-- Name: portfolio_inventory_attribution_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.portfolio_inventory_attribution_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: portfolio_inventory_attribution_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.portfolio_inventory_attribution_id_seq OWNED BY public.portfolio_inventory_attribution.id;


--
-- Name: portfolio_ledger_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.portfolio_ledger_entries (
    id integer NOT NULL,
    event_id text NOT NULL,
    idempotency_key text NOT NULL,
    entry_type text NOT NULL,
    exchange text NOT NULL,
    asset text NOT NULL,
    quantity numeric(18,8) NOT NULL,
    from_bucket text,
    to_bucket text,
    mode text,
    cycle_id text,
    tranche_id text,
    logical_intent_id text,
    fill_id text,
    source text DEFAULT 'SYSTEM'::text NOT NULL,
    metadata_hash text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    amount_usd numeric(18,2) DEFAULT 0 NOT NULL,
    price_usd numeric(18,8),
    fee_usd numeric(18,2) DEFAULT 0 NOT NULL,
    reservation_id text,
    order_id text,
    realized_pnl_usd numeric(18,2),
    environment text DEFAULT 'LIVE'::text NOT NULL,
    simulation_source text,
    CONSTRAINT portfolio_ledger_entries_environment_check CHECK ((environment = ANY (ARRAY['LIVE'::text, 'SHADOW'::text, 'LAB'::text, 'REPLAY'::text])))
);


--
-- Name: portfolio_ledger_entries_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.portfolio_ledger_entries_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: portfolio_ledger_entries_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.portfolio_ledger_entries_id_seq OWNED BY public.portfolio_ledger_entries.id;


--
-- Name: portfolio_mode_budgets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.portfolio_mode_budgets (
    id integer NOT NULL,
    mode text NOT NULL,
    exchange text DEFAULT 'revolutx'::text NOT NULL,
    asset text DEFAULT 'BTC'::text NOT NULL,
    budgeted_usd numeric(18,2) DEFAULT 0 NOT NULL,
    deployed_usd numeric(18,2) DEFAULT 0 NOT NULL,
    reserved_usd numeric(18,2) DEFAULT 0 NOT NULL,
    allocation_type text DEFAULT 'MANUAL_FIXED_ALLOCATION'::text NOT NULL,
    status text DEFAULT 'DISABLED'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    free_usd numeric(18,2) GENERATED ALWAYS AS (GREATEST((0)::numeric, ((budgeted_usd - deployed_usd) - reserved_usd))) STORED,
    updated_by text,
    version integer DEFAULT 1 NOT NULL,
    last_reconciled_at timestamp with time zone,
    CONSTRAINT chk_portfolio_budgets_total CHECK (((deployed_usd + reserved_usd) <= budgeted_usd)),
    CONSTRAINT portfolio_mode_budgets_budgeted_usd_check CHECK ((budgeted_usd >= (0)::numeric)),
    CONSTRAINT portfolio_mode_budgets_deployed_usd_check CHECK ((deployed_usd >= (0)::numeric)),
    CONSTRAINT portfolio_mode_budgets_reserved_usd_check CHECK ((reserved_usd >= (0)::numeric)),
    CONSTRAINT portfolio_mode_budgets_version_check CHECK ((version > 0))
);


--
-- Name: portfolio_mode_budgets_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.portfolio_mode_budgets_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: portfolio_mode_budgets_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.portfolio_mode_budgets_id_seq OWNED BY public.portfolio_mode_budgets.id;


--
-- Name: portfolio_order_locks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.portfolio_order_locks (
    id integer NOT NULL,
    lock_id text NOT NULL,
    lock_key text NOT NULL,
    mode text NOT NULL,
    exchange text NOT NULL,
    asset text NOT NULL,
    logical_intent_id text,
    status text DEFAULT 'ACQUIRED'::text NOT NULL,
    owner_instance text,
    acquired_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone,
    released_at timestamp with time zone,
    CONSTRAINT portfolio_order_locks_mode_check CHECK ((mode = ANY (ARRAY['AMA'::text, 'GRID'::text, 'IDCA'::text, 'SPOT_NORMAL'::text, 'MANUAL'::text]))),
    CONSTRAINT portfolio_order_locks_status_check CHECK ((status = ANY (ARRAY['ACQUIRED'::text, 'RELEASED'::text, 'EXPIRED'::text])))
);


--
-- Name: portfolio_order_locks_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.portfolio_order_locks_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: portfolio_order_locks_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.portfolio_order_locks_id_seq OWNED BY public.portfolio_order_locks.id;


--
-- Name: portfolio_reconciliation_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.portfolio_reconciliation_runs (
    reconciliation_id text NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    exchange text NOT NULL,
    asset text NOT NULL,
    physical_balance numeric(18,8) DEFAULT 0 NOT NULL,
    attributed_balance numeric(18,8) DEFAULT 0 NOT NULL,
    budgeted_usd numeric(18,2) DEFAULT 0 NOT NULL,
    deployed_usd numeric(18,2) DEFAULT 0 NOT NULL,
    reserved_usd numeric(18,2) DEFAULT 0 NOT NULL,
    discrepancy_qty numeric(18,8) DEFAULT 0 NOT NULL,
    discrepancy_usd numeric(18,2) DEFAULT 0 NOT NULL,
    discrepancy_pct numeric(8,2) DEFAULT 0 NOT NULL,
    details_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    blockers_json jsonb DEFAULT '[]'::jsonb NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT portfolio_reconciliation_runs_status_check CHECK ((status = ANY (ARRAY['RECONCILED'::text, 'PENDING'::text, 'DISCREPANCY_DETECTED'::text, 'FAILED'::text])))
);


--
-- Name: portfolio_reservations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.portfolio_reservations (
    id integer NOT NULL,
    reservation_id text NOT NULL,
    idempotency_key text NOT NULL,
    mode text NOT NULL,
    exchange text NOT NULL,
    asset text NOT NULL,
    amount_usd numeric(18,2) DEFAULT 0 NOT NULL,
    status text DEFAULT 'PENDING'::text NOT NULL,
    logical_intent_id text,
    order_id text,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    confirmed_at timestamp with time zone,
    released_at timestamp with time zone,
    release_reason text,
    CONSTRAINT portfolio_reservations_amount_usd_check CHECK ((amount_usd >= (0)::numeric)),
    CONSTRAINT portfolio_reservations_mode_check CHECK ((mode = ANY (ARRAY['AMA'::text, 'GRID'::text, 'IDCA'::text, 'SPOT_NORMAL'::text, 'MANUAL'::text]))),
    CONSTRAINT portfolio_reservations_status_check CHECK ((status = ANY (ARRAY['PENDING'::text, 'CONFIRMED'::text, 'CONVERTED'::text, 'RELEASED'::text, 'EXPIRED'::text])))
);


--
-- Name: portfolio_reservations_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.portfolio_reservations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: portfolio_reservations_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.portfolio_reservations_id_seq OWNED BY public.portfolio_reservations.id;


--
-- Name: portfolio_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.portfolio_snapshots (
    snapshot_id text NOT NULL,
    "timestamp" timestamp with time zone DEFAULT now() NOT NULL,
    total_value_usd numeric(18,2) DEFAULT 0 NOT NULL,
    cash_usd numeric(18,2) DEFAULT 0 NOT NULL,
    holdings_json jsonb DEFAULT '[]'::jsonb NOT NULL,
    mode_budgets_json jsonb DEFAULT '[]'::jsonb NOT NULL,
    attribution_json jsonb DEFAULT '[]'::jsonb NOT NULL,
    total_deployed_usd numeric(18,2) DEFAULT 0 NOT NULL,
    total_reserved_usd numeric(18,2) DEFAULT 0 NOT NULL,
    total_free_usd numeric(18,2) DEFAULT 0 NOT NULL,
    total_unrealized_pnl_usd numeric(18,2),
    total_realized_pnl_usd numeric(18,2),
    reconciliation_status text DEFAULT 'PENDING'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT portfolio_snapshots_reconciliation_status_check CHECK ((reconciliation_status = ANY (ARRAY['RECONCILED'::text, 'PENDING'::text, 'DISCREPANCY_DETECTED'::text, 'FAILED'::text])))
);


--
-- Name: regime_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.regime_state (
    pair text NOT NULL,
    current_regime text DEFAULT 'TRANSITION'::text NOT NULL,
    confirmed_at timestamp without time zone,
    last_notified_at timestamp without time zone,
    hold_until timestamp without time zone,
    transition_since timestamp without time zone,
    candidate_regime text,
    candidate_count integer DEFAULT 0 NOT NULL,
    last_params_hash text,
    last_reason_hash text,
    last_adx numeric(5,2),
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schema_migrations (
    id text NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL,
    checksum text
);


--
-- Name: server_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.server_logs (
    id integer NOT NULL,
    "timestamp" timestamp without time zone DEFAULT now() NOT NULL,
    source text NOT NULL,
    level text DEFAULT 'INFO'::text NOT NULL,
    line text NOT NULL,
    is_error boolean DEFAULT false
);


--
-- Name: server_logs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.server_logs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: server_logs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.server_logs_id_seq OWNED BY public.server_logs.id;


--
-- Name: smart_exit_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.smart_exit_state (
    id integer NOT NULL,
    pair text NOT NULL,
    position_id text NOT NULL,
    current_state text NOT NULL,
    previous_state text,
    state_changed_at timestamp with time zone DEFAULT now() NOT NULL,
    last_evaluation_at timestamp with time zone DEFAULT now() NOT NULL,
    last_score integer,
    last_regime text,
    last_pnl_pct numeric(10,4),
    last_suppression_reason text,
    last_signals jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: smart_exit_state_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.smart_exit_state_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: smart_exit_state_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.smart_exit_state_id_seq OWNED BY public.smart_exit_state.id;


--
-- Name: spot_ai_advisory_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.spot_ai_advisory_logs (
    id integer NOT NULL,
    scan_id text NOT NULL,
    pair text NOT NULL,
    model_name text NOT NULL,
    model_version text NOT NULL,
    feature_schema_version integer NOT NULL,
    entry_quality_score real,
    prob_0_5r real,
    prob_1r real,
    prob_2r real,
    expected_mfe_r real,
    expected_mae_r real,
    prob_net_profit real,
    giveback_risk_score real,
    lot_id text,
    "timestamp" bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: spot_ai_advisory_logs_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.spot_ai_advisory_logs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: spot_ai_advisory_logs_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.spot_ai_advisory_logs_id_seq OWNED BY public.spot_ai_advisory_logs.id;


--
-- Name: spot_ai_forward_giveback_samples; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.spot_ai_forward_giveback_samples (
    id integer NOT NULL,
    feature_schema_version integer NOT NULL,
    forward_twin_schema_version integer NOT NULL,
    lot_id text NOT NULL,
    pair text NOT NULL,
    "timestamp" bigint NOT NULL,
    state_json jsonb NOT NULL,
    labels_json jsonb NOT NULL,
    has_label boolean NOT NULL,
    policy_version text NOT NULL,
    dataset_fingerprint text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chk_giveback_has_label CHECK ((has_label = true)),
    CONSTRAINT chk_giveback_policy_version CHECK ((btrim(policy_version) <> ''::text))
);


--
-- Name: spot_ai_forward_giveback_samples_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.spot_ai_forward_giveback_samples_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: spot_ai_forward_giveback_samples_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.spot_ai_forward_giveback_samples_id_seq OWNED BY public.spot_ai_forward_giveback_samples.id;


--
-- Name: spot_ai_forward_training_trades; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.spot_ai_forward_training_trades (
    id integer NOT NULL,
    feature_schema_version integer NOT NULL,
    forward_twin_schema_version integer NOT NULL,
    lot_id text NOT NULL,
    pair text NOT NULL,
    entry_scan_id text NOT NULL,
    entry_time bigint NOT NULL,
    exit_time bigint NOT NULL,
    entry_price double precision NOT NULL,
    exit_price double precision NOT NULL,
    stop_price double precision NOT NULL,
    risk_usd double precision NOT NULL,
    mfe double precision NOT NULL,
    mae double precision NOT NULL,
    mfe_r double precision NOT NULL,
    mae_r double precision NOT NULL,
    net_pnl_usd double precision NOT NULL,
    gross_pnl_usd double precision NOT NULL,
    entry_fee_usd double precision NOT NULL,
    total_entry_fee_usd double precision NOT NULL,
    entry_fee_allocated_usd double precision NOT NULL,
    exit_fee_usd double precision NOT NULL,
    executed_qty double precision NOT NULL,
    weighted_avg_exit_price double precision NOT NULL,
    weighted_avg_entry_price double precision NOT NULL,
    total_entry_volume double precision NOT NULL,
    total_exit_volume double precision NOT NULL,
    closed_qty double precision NOT NULL,
    residual_qty double precision NOT NULL,
    is_trainable boolean NOT NULL,
    exit_reason_type text,
    entry_features_json jsonb NOT NULL,
    entry_labels_json jsonb NOT NULL,
    policy_version text NOT NULL,
    dataset_fingerprint text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chk_training_trades_is_trainable CHECK ((is_trainable = true)),
    CONSTRAINT chk_training_trades_policy_version CHECK ((btrim(policy_version) <> ''::text))
);


--
-- Name: spot_ai_forward_training_trades_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.spot_ai_forward_training_trades_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: spot_ai_forward_training_trades_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.spot_ai_forward_training_trades_id_seq OWNED BY public.spot_ai_forward_training_trades.id;


--
-- Name: spot_ai_model_registry; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.spot_ai_model_registry (
    id integer NOT NULL,
    model_name text NOT NULL,
    model_version text NOT NULL,
    feature_schema_version integer NOT NULL,
    status text DEFAULT 'CANDIDATE'::text NOT NULL,
    dataset_start bigint,
    dataset_end bigint,
    trade_count integer,
    git_sha text,
    trained_at bigint NOT NULL,
    metrics_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    model_path text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: spot_ai_model_registry_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.spot_ai_model_registry_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: spot_ai_model_registry_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.spot_ai_model_registry_id_seq OWNED BY public.spot_ai_model_registry.id;


--
-- Name: spot_forward_twin_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.spot_forward_twin_snapshots (
    id integer NOT NULL,
    schema_version integer DEFAULT 1 NOT NULL,
    snapshot_type text NOT NULL,
    scan_id text NOT NULL,
    "timestamp" bigint NOT NULL,
    pair text NOT NULL,
    policy_version text NOT NULL,
    execution_mode text NOT NULL,
    engine_owner text NOT NULL,
    data jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    regime text,
    direction text,
    regime_projection_version smallint,
    CONSTRAINT spot_forward_twin_snapshots_snapshot_type_check CHECK ((snapshot_type = ANY (ARRAY['SCAN'::text, 'SUPERVISOR'::text, 'FILL'::text])))
);


--
-- Name: spot_forward_twin_snapshots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.spot_forward_twin_snapshots_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: spot_forward_twin_snapshots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.spot_forward_twin_snapshots_id_seq OWNED BY public.spot_forward_twin_snapshots.id;


--
-- Name: strategy_capital_reservations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.strategy_capital_reservations (
    id text NOT NULL,
    strategy_type text NOT NULL,
    pair text NOT NULL,
    reserved_usd numeric(18,2) NOT NULL,
    available_usd numeric(18,2) NOT NULL,
    reserved_at timestamp with time zone DEFAULT now() NOT NULL,
    released_at timestamp with time zone,
    reason text NOT NULL
);


--
-- Name: strategy_profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.strategy_profiles (
    id integer NOT NULL,
    strategy_type text NOT NULL,
    pair text,
    profile_name text NOT NULL,
    mode text DEFAULT 'ACTIVE'::text NOT NULL,
    config_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    parent_profile_id integer,
    rollback_of_profile_id integer,
    is_active boolean DEFAULT false NOT NULL,
    notes text,
    approved_by text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    applied_at timestamp with time zone,
    archived_at timestamp with time zone
);


--
-- Name: strategy_profiles_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.strategy_profiles_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: strategy_profiles_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.strategy_profiles_id_seq OWNED BY public.strategy_profiles.id;


--
-- Name: telegram_alert_dedupe; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.telegram_alert_dedupe (
    id integer NOT NULL,
    fingerprint text NOT NULL,
    module text NOT NULL,
    pair text,
    position_id text,
    last_sent_at timestamp with time zone NOT NULL,
    suppressed_count integer DEFAULT 0,
    first_suppressed_at timestamp with time zone,
    last_payload_json jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: telegram_alert_dedupe_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.telegram_alert_dedupe_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: telegram_alert_dedupe_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.telegram_alert_dedupe_id_seq OWNED BY public.telegram_alert_dedupe.id;


--
-- Name: telegram_alert_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.telegram_alert_events (
    id bigint NOT NULL,
    "timestamp" timestamp without time zone DEFAULT now() NOT NULL,
    environment text,
    source_module text,
    mode text,
    alert_type text,
    severity text,
    pair text,
    cycle_id text,
    position_id text,
    dry_run_id text,
    chat_id text,
    channel_id integer,
    dedupe_key text,
    payload_hash text,
    status text DEFAULT 'sent'::text NOT NULL,
    block_reason text,
    sent_at timestamp without time zone,
    failed_at timestamp without time zone,
    error_message text,
    natural_message text,
    technical_details_json jsonb,
    raw_payload_json jsonb,
    token_id integer
);


--
-- Name: telegram_alert_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.telegram_alert_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: telegram_alert_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.telegram_alert_events_id_seq OWNED BY public.telegram_alert_events.id;


--
-- Name: telegram_alert_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.telegram_alert_rules (
    id integer NOT NULL,
    chat_id integer NOT NULL,
    mode text NOT NULL,
    alert_type text NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    min_severity text DEFAULT 'LOW'::text,
    cooldown_seconds integer DEFAULT 0,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: telegram_alert_rules_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.telegram_alert_rules_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: telegram_alert_rules_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.telegram_alert_rules_id_seq OWNED BY public.telegram_alert_rules.id;


--
-- Name: telegram_bot_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.telegram_bot_tokens (
    id integer NOT NULL,
    name text NOT NULL,
    token_encrypted text NOT NULL,
    token_last4 text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    environment text DEFAULT 'production'::text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    last_validated_at timestamp without time zone,
    last_error text,
    deleted_at timestamp without time zone
);


--
-- Name: telegram_bot_tokens_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.telegram_bot_tokens_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: telegram_bot_tokens_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.telegram_bot_tokens_id_seq OWNED BY public.telegram_bot_tokens.id;


--
-- Name: telegram_chats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.telegram_chats (
    id integer NOT NULL,
    name text NOT NULL,
    chat_id text NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    alert_trades boolean DEFAULT true NOT NULL,
    alert_errors boolean DEFAULT true NOT NULL,
    alert_system boolean DEFAULT true NOT NULL,
    alert_balance boolean DEFAULT false NOT NULL,
    alert_heartbeat boolean DEFAULT true NOT NULL,
    alert_preferences jsonb DEFAULT '{}'::jsonb NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    token_id integer,
    enabled_modes text[] DEFAULT ARRAY['trading'::text, 'idca'::text, 'fiscal'::text, 'smart_exit'::text],
    enabled_alerts text[] DEFAULT ARRAY['trades'::text, 'errors'::text, 'system'::text, 'balance'::text, 'heartbeat'::text]
);


--
-- Name: telegram_chats_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.telegram_chats_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: telegram_chats_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.telegram_chats_id_seq OWNED BY public.telegram_chats.id;


--
-- Name: telegram_command_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.telegram_command_log (
    id bigint NOT NULL,
    "timestamp" timestamp without time zone DEFAULT now() NOT NULL,
    chat_id text NOT NULL,
    command text NOT NULL,
    status text DEFAULT 'received'::text NOT NULL,
    is_authorized boolean DEFAULT false NOT NULL,
    permission_level text,
    response_message text,
    error_message text,
    execution_time_ms integer
);


--
-- Name: telegram_command_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.telegram_command_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: telegram_command_log_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.telegram_command_log_id_seq OWNED BY public.telegram_command_log.id;


--
-- Name: telegram_global_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.telegram_global_config (
    id integer NOT NULL,
    telegram_global_enabled boolean DEFAULT true NOT NULL,
    telegram_silent_mode boolean DEFAULT false NOT NULL,
    telegram_min_severity text DEFAULT 'LOW'::text NOT NULL,
    telegram_default_dedupe_minutes integer DEFAULT 5 NOT NULL,
    telegram_default_rate_limit_per_hour integer DEFAULT 30 NOT NULL,
    telegram_quiet_hours_config jsonb DEFAULT '{"end": "08:00", "start": "22:00", "enabled": false, "timezone": "Europe/Madrid"}'::jsonb NOT NULL,
    telegram_environment_label text DEFAULT 'staging'::text NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: telegram_global_config_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.telegram_global_config_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: telegram_global_config_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.telegram_global_config_id_seq OWNED BY public.telegram_global_config.id;


--
-- Name: time_stop_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.time_stop_config (
    id integer NOT NULL,
    pair text NOT NULL,
    market text DEFAULT 'spot'::text NOT NULL,
    ttl_base_hours numeric(8,2) DEFAULT 36.00 NOT NULL,
    factor_trend numeric(5,3) DEFAULT 1.200 NOT NULL,
    factor_range numeric(5,3) DEFAULT 0.800 NOT NULL,
    factor_transition numeric(5,3) DEFAULT 1.000 NOT NULL,
    min_ttl_hours numeric(8,2) DEFAULT 4.00 NOT NULL,
    max_ttl_hours numeric(8,2) DEFAULT 168.00 NOT NULL,
    close_order_type text DEFAULT 'market'::text NOT NULL,
    limit_fallback_seconds integer DEFAULT 30 NOT NULL,
    telegram_alert_enabled boolean DEFAULT true NOT NULL,
    log_expiry_even_if_disabled boolean DEFAULT true NOT NULL,
    priority integer DEFAULT 100 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    soft_mode boolean DEFAULT false NOT NULL,
    min_profit_pct_to_exit numeric(8,4) DEFAULT 0.25 NOT NULL
);


--
-- Name: time_stop_config_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.time_stop_config_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: time_stop_config_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.time_stop_config_id_seq OWNED BY public.time_stop_config.id;


--
-- Name: trade_fills; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trade_fills (
    id integer NOT NULL,
    txid text NOT NULL,
    order_id text NOT NULL,
    pair text NOT NULL,
    type text NOT NULL,
    price numeric(18,8) NOT NULL,
    amount numeric(18,8) NOT NULL,
    cost numeric(18,8) NOT NULL,
    fee numeric(18,8) NOT NULL,
    matched boolean DEFAULT false NOT NULL,
    executed_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    exchange text DEFAULT 'kraken'::text NOT NULL
);


--
-- Name: trade_fills_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.trade_fills_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: trade_fills_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.trade_fills_id_seq OWNED BY public.trade_fills.id;


--
-- Name: trade_metrics; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trade_metrics (
    id bigint NOT NULL,
    source_mode text NOT NULL,
    strategy_type text NOT NULL,
    source_trade_id text NOT NULL,
    pair text NOT NULL,
    sampled_at timestamp with time zone DEFAULT now() NOT NULL,
    current_price numeric(18,8),
    entry_price numeric(18,8),
    floating_pnl_usd numeric(18,8),
    floating_pnl_pct numeric(10,4),
    mfe_pct numeric(8,4),
    mae_pct numeric(8,4),
    max_drawdown_pct numeric(8,4),
    high_price_seen numeric(18,8),
    low_price_seen numeric(18,8),
    trailing_activated boolean DEFAULT false,
    time_positive_minutes integer DEFAULT 0,
    time_negative_minutes integer DEFAULT 0
);


--
-- Name: trade_metrics_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.trade_metrics_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: trade_metrics_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.trade_metrics_id_seq OWNED BY public.trade_metrics.id;


--
-- Name: trade_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trade_snapshots (
    id bigint NOT NULL,
    source_mode text NOT NULL,
    strategy_type text NOT NULL,
    source_trade_id text NOT NULL,
    source_table text NOT NULL,
    snapshot_type text NOT NULL,
    evidence_weight numeric(4,3) DEFAULT 1.000 NOT NULL,
    pair text NOT NULL,
    entry_ts_utc timestamp with time zone,
    exit_ts_utc timestamp with time zone,
    session_label text,
    entry_price numeric(18,8),
    exit_price numeric(18,8),
    executed_amount numeric(18,8),
    entry_fee_usd numeric(18,8),
    exit_fee_usd numeric(18,8),
    slippage_entry_pct numeric(10,6),
    slippage_exit_pct numeric(10,6),
    signal_score numeric(6,3),
    spread_pct numeric(8,4),
    regime text,
    trend_1h text,
    trend_4h text,
    trend_1d text,
    ema10 numeric(18,8),
    ema20 numeric(18,8),
    atr_pct numeric(8,4),
    rsi14 numeric(6,2),
    macd_hist numeric(18,8),
    volume_ratio numeric(8,4),
    distance_to_vwap_pct numeric(8,4),
    distance_to_anchor_pct numeric(8,4),
    capital_available_usd numeric(18,2),
    total_exposure_usd numeric(18,2),
    pair_exposure_usd numeric(18,2),
    config_snapshot_json jsonb,
    entry_rules_met_json jsonb,
    entry_rules_blocked_json jsonb,
    exit_reason text,
    exit_category text,
    was_time_stop boolean DEFAULT false NOT NULL,
    pnl_gross_usd numeric(18,8),
    pnl_net_usd numeric(18,8),
    pnl_pct numeric(10,4),
    mfe_pct numeric(8,4),
    mae_pct numeric(8,4),
    max_drawdown_pct numeric(8,4),
    hold_time_minutes integer,
    trade_quality_score integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    effective_decision_context_json jsonb
);


--
-- Name: trade_snapshots_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.trade_snapshots_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: trade_snapshots_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.trade_snapshots_id_seq OWNED BY public.trade_snapshots.id;


--
-- Name: trades; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trades (
    id integer NOT NULL,
    trade_id text NOT NULL,
    pair text NOT NULL,
    type text NOT NULL,
    price text NOT NULL,
    amount text NOT NULL,
    status text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    kraken_order_id text,
    entry_price numeric(18,8),
    realized_pnl_usd numeric(18,8),
    realized_pnl_pct numeric(10,4),
    executed_at timestamp without time zone,
    exchange text DEFAULT 'kraken'::text,
    origin text DEFAULT 'sync'::text NOT NULL,
    executed_by_bot boolean DEFAULT false,
    order_intent_id integer,
    position_id integer,
    execution_mode text DEFAULT 'REAL'::text,
    policy_version text,
    engine_owner text,
    setup_tag text,
    signal_id text,
    market_context_id text,
    gross_pnl_usd numeric(18,8),
    entry_fee_usd numeric(18,8),
    exit_fee_usd numeric(18,8),
    execution_cost_usd numeric(18,8),
    net_pnl_usd numeric(18,8),
    fee_quality text,
    mfe numeric(18,8) DEFAULT 0,
    mae numeric(18,8) DEFAULT 0,
    mfe_r numeric(10,4) DEFAULT 0,
    mae_r numeric(10,4) DEFAULT 0,
    profit_capture_pct numeric(8,4),
    exit_reason_type text,
    lot_id text,
    hold_time_minutes integer
);


--
-- Name: TABLE trades; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.trades IS 'Stores trade history';


--
-- Name: COLUMN trades.executed_by_bot; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.trades.executed_by_bot IS 'True if trade was initiated by the bot (matched to order_intent)';


--
-- Name: COLUMN trades.order_intent_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.trades.order_intent_id IS 'FK to order_intents.id when trade is matched';


--
-- Name: trades_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.trades_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: trades_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.trades_id_seq OWNED BY public.trades.id;


--
-- Name: trading_config; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trading_config (
    id integer NOT NULL,
    name text NOT NULL,
    description text,
    config jsonb NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: TABLE trading_config; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.trading_config IS 'Stores trading configuration instances with versioning';


--
-- Name: COLUMN trading_config.config; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.trading_config.config IS 'JSONB containing the full trading configuration';


--
-- Name: trading_config_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.trading_config_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: trading_config_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.trading_config_id_seq OWNED BY public.trading_config.id;


--
-- Name: trading_engine_controls; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.trading_engine_controls (
    id integer NOT NULL,
    normal_bot_enabled boolean DEFAULT true NOT NULL,
    institutional_dca_enabled boolean DEFAULT false NOT NULL,
    global_trading_pause boolean DEFAULT false NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL
);


--
-- Name: trading_engine_controls_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.trading_engine_controls_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: trading_engine_controls_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.trading_engine_controls_id_seq OWNED BY public.trading_engine_controls.id;


--
-- Name: training_trades; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.training_trades (
    id integer NOT NULL,
    pair text NOT NULL,
    strategy_id text,
    buy_txid text NOT NULL,
    sell_txid text,
    sell_txids_json jsonb,
    entry_price numeric(18,8) NOT NULL,
    exit_price numeric(18,8),
    entry_amount numeric(18,8) NOT NULL,
    exit_amount numeric(18,8),
    qty_remaining numeric(18,8),
    entry_fee numeric(18,8) DEFAULT 0 NOT NULL,
    exit_fee numeric(18,8),
    cost_usd numeric(18,8) NOT NULL,
    revenue_usd numeric(18,8),
    pnl_gross numeric(18,8),
    pnl_net numeric(18,8),
    pnl_pct numeric(10,4),
    hold_time_minutes integer,
    label_win integer,
    features_json jsonb,
    discard_reason text,
    is_closed boolean DEFAULT false NOT NULL,
    is_labeled boolean DEFAULT false NOT NULL,
    entry_ts timestamp without time zone NOT NULL,
    exit_ts timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    source_mode text DEFAULT 'REAL'::text NOT NULL,
    source_trade_id text,
    source_table text DEFAULT 'trades'::text NOT NULL,
    evidence_weight numeric(4,3) DEFAULT 1.000 NOT NULL,
    exit_reason text,
    exit_category text,
    was_time_stop boolean DEFAULT false NOT NULL,
    regime text,
    config_snapshot_json jsonb,
    mfe_pct numeric(8,4),
    mae_pct numeric(8,4),
    max_drawdown_pct numeric(8,4),
    session_label text,
    entry_score numeric(6,3),
    trade_quality_score integer,
    effective_decision_context_json jsonb
);


--
-- Name: training_trades_backup_before_dryrun_fix_20260619_040608; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.training_trades_backup_before_dryrun_fix_20260619_040608 (
    id integer,
    pair text,
    strategy_id text,
    buy_txid text,
    sell_txid text,
    sell_txids_json jsonb,
    entry_price numeric(18,8),
    exit_price numeric(18,8),
    entry_amount numeric(18,8),
    exit_amount numeric(18,8),
    qty_remaining numeric(18,8),
    entry_fee numeric(18,8),
    exit_fee numeric(18,8),
    cost_usd numeric(18,8),
    revenue_usd numeric(18,8),
    pnl_gross numeric(18,8),
    pnl_net numeric(18,8),
    pnl_pct numeric(10,4),
    hold_time_minutes integer,
    label_win integer,
    features_json jsonb,
    discard_reason text,
    is_closed boolean,
    is_labeled boolean,
    entry_ts timestamp without time zone,
    exit_ts timestamp without time zone,
    created_at timestamp without time zone,
    source_mode text,
    source_trade_id text,
    source_table text,
    evidence_weight numeric(4,3),
    exit_reason text,
    exit_category text,
    was_time_stop boolean,
    regime text,
    config_snapshot_json jsonb,
    mfe_pct numeric(8,4),
    mae_pct numeric(8,4),
    max_drawdown_pct numeric(8,4),
    session_label text,
    entry_score numeric(6,3),
    trade_quality_score integer
);


--
-- Name: training_trades_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.training_trades_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: training_trades_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.training_trades_id_seq OWNED BY public.training_trades.id;


--
-- Name: tuning_proposals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tuning_proposals (
    id integer NOT NULL,
    strategy_type text NOT NULL,
    pair text,
    profile_id integer,
    proposed_profile_id integer,
    parameter_changes_json jsonb,
    metrics_before_json jsonb,
    metrics_after_json jsonb,
    confidence_score numeric(5,2),
    risk_score numeric(5,2),
    recommendation text,
    status text DEFAULT 'OBSERVING'::text NOT NULL,
    rejection_reason text,
    approved_by text,
    sample_count_at_decision integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    approved_at timestamp with time zone,
    applied_at timestamp with time zone,
    rolled_back_at timestamp with time zone
);


--
-- Name: tuning_proposals_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.tuning_proposals_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: tuning_proposals_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.tuning_proposals_id_seq OWNED BY public.tuning_proposals.id;


--
-- Name: ai_config id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_config ALTER COLUMN id SET DEFAULT nextval('public.ai_config_id_seq'::regclass);


--
-- Name: ai_shadow_decisions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_shadow_decisions ALTER COLUMN id SET DEFAULT nextval('public.ai_shadow_decisions_id_seq'::regclass);


--
-- Name: alert_throttle id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alert_throttle ALTER COLUMN id SET DEFAULT nextval('public.alert_throttle_id_seq'::regclass);


--
-- Name: ama_audit_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_audit_events ALTER COLUMN id SET DEFAULT nextval('public.ama_audit_events_id_seq'::regclass);


--
-- Name: ama_cooldown_state id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_cooldown_state ALTER COLUMN id SET DEFAULT nextval('public.ama_cooldown_state_id_seq'::regclass);


--
-- Name: ama_cycles id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_cycles ALTER COLUMN id SET DEFAULT nextval('public.ama_cycles_id_seq'::regclass);


--
-- Name: ama_hwm_records id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_hwm_records ALTER COLUMN id SET DEFAULT nextval('public.ama_hwm_records_id_seq'::regclass);


--
-- Name: ama_lab_sessions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_lab_sessions ALTER COLUMN id SET DEFAULT nextval('public.ama_lab_sessions_id_seq'::regclass);


--
-- Name: ama_lab_tranche_results id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_lab_tranche_results ALTER COLUMN id SET DEFAULT nextval('public.ama_lab_tranche_results_id_seq'::regclass);


--
-- Name: ama_mode_change_log id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_mode_change_log ALTER COLUMN id SET DEFAULT nextval('public.ama_mode_change_log_id_seq'::regclass);


--
-- Name: ama_pre_trade_gates id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_pre_trade_gates ALTER COLUMN id SET DEFAULT nextval('public.ama_pre_trade_gates_id_seq'::regclass);


--
-- Name: ama_reconciliation_log id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_reconciliation_log ALTER COLUMN id SET DEFAULT nextval('public.ama_reconciliation_log_id_seq'::regclass);


--
-- Name: ama_replay_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_replay_events ALTER COLUMN id SET DEFAULT nextval('public.ama_replay_events_id_seq'::regclass);


--
-- Name: ama_replay_runs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_replay_runs ALTER COLUMN id SET DEFAULT nextval('public.ama_replay_runs_id_seq'::regclass);


--
-- Name: ama_resolved_policies id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_resolved_policies ALTER COLUMN id SET DEFAULT nextval('public.ama_resolved_policies_id_seq'::regclass);


--
-- Name: ama_restart_recovery id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_restart_recovery ALTER COLUMN id SET DEFAULT nextval('public.ama_restart_recovery_id_seq'::regclass);


--
-- Name: ama_shadow_orders id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_shadow_orders ALTER COLUMN id SET DEFAULT nextval('public.ama_shadow_orders_id_seq'::regclass);


--
-- Name: ama_shadow_reports id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_shadow_reports ALTER COLUMN id SET DEFAULT nextval('public.ama_shadow_reports_id_seq'::regclass);


--
-- Name: ama_shadow_scenarios id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_shadow_scenarios ALTER COLUMN id SET DEFAULT nextval('public.ama_shadow_scenarios_id_seq'::regclass);


--
-- Name: ama_state_transitions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_state_transitions ALTER COLUMN id SET DEFAULT nextval('public.ama_state_transitions_id_seq'::regclass);


--
-- Name: ama_tranche_fill_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranche_fill_events ALTER COLUMN id SET DEFAULT nextval('public.ama_tranche_fill_events_id_seq'::regclass);


--
-- Name: ama_tranche_plans id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranche_plans ALTER COLUMN id SET DEFAULT nextval('public.ama_tranche_plans_id_seq'::regclass);


--
-- Name: ama_tranches id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranches ALTER COLUMN id SET DEFAULT nextval('public.ama_tranches_id_seq'::regclass);


--
-- Name: ama_user_mandates id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_user_mandates ALTER COLUMN id SET DEFAULT nextval('public.ama_user_mandates_id_seq'::regclass);


--
-- Name: api_config id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_config ALTER COLUMN id SET DEFAULT nextval('public.api_config_id_seq'::regclass);


--
-- Name: applied_trades id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.applied_trades ALTER COLUMN id SET DEFAULT nextval('public.applied_trades_id_seq'::regclass);


--
-- Name: audit_timeline_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_timeline_events ALTER COLUMN id SET DEFAULT nextval('public.audit_timeline_events_id_seq'::regclass);


--
-- Name: audit_trade_snapshots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_trade_snapshots ALTER COLUMN id SET DEFAULT nextval('public.audit_trade_snapshots_id_seq'::regclass);


--
-- Name: bot_config id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bot_config ALTER COLUMN id SET DEFAULT nextval('public.bot_config_id_seq'::regclass);


--
-- Name: bot_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bot_events ALTER COLUMN id SET DEFAULT nextval('public.bot_events_id_seq'::regclass);


--
-- Name: config_change id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.config_change ALTER COLUMN id SET DEFAULT nextval('public.config_change_id_seq'::regclass);


--
-- Name: config_preset id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.config_preset ALTER COLUMN id SET DEFAULT nextval('public.config_preset_id_seq'::regclass);


--
-- Name: dry_run_trades id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dry_run_trades ALTER COLUMN id SET DEFAULT nextval('public.dry_run_trades_id_seq'::regclass);


--
-- Name: exchange_balance_snapshots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exchange_balance_snapshots ALTER COLUMN id SET DEFAULT nextval('public.exchange_balance_snapshots_id_seq'::regclass);


--
-- Name: fisco_alert_config id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_alert_config ALTER COLUMN id SET DEFAULT nextval('public.fisco_alert_config_id_seq'::regclass);


--
-- Name: fisco_auto_sync_jobs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_auto_sync_jobs ALTER COLUMN id SET DEFAULT nextval('public.fisco_auto_sync_jobs_id_seq'::regclass);


--
-- Name: fisco_backup_disposals id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_backup_disposals ALTER COLUMN id SET DEFAULT nextval('public.fisco_backup_disposals_id_seq'::regclass);


--
-- Name: fisco_backup_lots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_backup_lots ALTER COLUMN id SET DEFAULT nextval('public.fisco_backup_lots_id_seq'::regclass);


--
-- Name: fisco_backup_operations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_backup_operations ALTER COLUMN id SET DEFAULT nextval('public.fisco_backup_operations_id_seq'::regclass);


--
-- Name: fisco_config id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_config ALTER COLUMN id SET DEFAULT nextval('public.fisco_config_id_seq'::regclass);


--
-- Name: fisco_control_snapshots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_control_snapshots ALTER COLUMN id SET DEFAULT nextval('public.fisco_control_snapshots_id_seq'::regclass);


--
-- Name: fisco_disposals id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_disposals ALTER COLUMN id SET DEFAULT nextval('public.fisco_disposals_id_seq'::regclass);


--
-- Name: fisco_external_statement_items id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_external_statement_items ALTER COLUMN id SET DEFAULT nextval('public.fisco_external_statement_items_id_seq'::regclass);


--
-- Name: fisco_import_batches id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_import_batches ALTER COLUMN id SET DEFAULT nextval('public.fisco_import_batches_id_seq'::regclass);


--
-- Name: fisco_import_rows id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_import_rows ALTER COLUMN id SET DEFAULT nextval('public.fisco_import_rows_id_seq'::regclass);


--
-- Name: fisco_lots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_lots ALTER COLUMN id SET DEFAULT nextval('public.fisco_lots_id_seq'::regclass);


--
-- Name: fisco_operations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_operations ALTER COLUMN id SET DEFAULT nextval('public.fisco_operations_id_seq'::regclass);


--
-- Name: fisco_reconciliation_items id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_reconciliation_items ALTER COLUMN id SET DEFAULT nextval('public.fisco_reconciliation_items_id_seq'::regclass);


--
-- Name: fisco_result_history id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_result_history ALTER COLUMN id SET DEFAULT nextval('public.fisco_result_history_id_seq'::regclass);


--
-- Name: fisco_staging_disposals id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_staging_disposals ALTER COLUMN id SET DEFAULT nextval('public.fisco_staging_disposals_id_seq'::regclass);


--
-- Name: fisco_staging_lots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_staging_lots ALTER COLUMN id SET DEFAULT nextval('public.fisco_staging_lots_id_seq'::regclass);


--
-- Name: fisco_staging_operations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_staging_operations ALTER COLUMN id SET DEFAULT nextval('public.fisco_staging_operations_id_seq'::regclass);


--
-- Name: fisco_staging_summary id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_staging_summary ALTER COLUMN id SET DEFAULT nextval('public.fisco_staging_summary_id_seq'::regclass);


--
-- Name: fisco_summary id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_summary ALTER COLUMN id SET DEFAULT nextval('public.fisco_summary_id_seq'::regclass);


--
-- Name: fisco_sync_history id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_sync_history ALTER COLUMN id SET DEFAULT nextval('public.fisco_sync_history_id_seq'::regclass);


--
-- Name: fisco_sync_retry id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_sync_retry ALTER COLUMN id SET DEFAULT nextval('public.fisco_sync_retry_id_seq'::regclass);


--
-- Name: fisco_transfer_links id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_transfer_links ALTER COLUMN id SET DEFAULT nextval('public.fisco_transfer_links_id_seq'::regclass);


--
-- Name: grid_isolated_backtests id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_backtests ALTER COLUMN id SET DEFAULT nextval('public.grid_isolated_backtests_id_seq'::regclass);


--
-- Name: grid_isolated_configs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_configs ALTER COLUMN id SET DEFAULT nextval('public.grid_isolated_configs_id_seq'::regclass);


--
-- Name: grid_isolated_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_events ALTER COLUMN id SET DEFAULT nextval('public.grid_isolated_events_id_seq'::regclass);


--
-- Name: grid_isolated_metrics_snapshots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_metrics_snapshots ALTER COLUMN id SET DEFAULT nextval('public.grid_isolated_metrics_snapshots_id_seq'::regclass);


--
-- Name: hybrid_reentry_watches id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.hybrid_reentry_watches ALTER COLUMN id SET DEFAULT nextval('public.hybrid_reentry_watches_id_seq'::regclass);


--
-- Name: idca_cycle_exit_instructions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_cycle_exit_instructions ALTER COLUMN id SET DEFAULT nextval('public.idca_cycle_exit_instructions_id_seq'::regclass);


--
-- Name: idca_grid_legs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_grid_legs ALTER COLUMN id SET DEFAULT nextval('public.idca_grid_legs_id_seq'::regclass);


--
-- Name: idca_hybrid_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_hybrid_events ALTER COLUMN id SET DEFAULT nextval('public.idca_hybrid_events_id_seq'::regclass);


--
-- Name: idca_hybrid_state id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_hybrid_state ALTER COLUMN id SET DEFAULT nextval('public.idca_hybrid_state_id_seq'::regclass);


--
-- Name: idca_phantom_order_audit_034 audit_id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_phantom_order_audit_034 ALTER COLUMN audit_id SET DEFAULT nextval('public.idca_phantom_order_audit_034_audit_id_seq'::regclass);


--
-- Name: idca_price_context_snapshots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_price_context_snapshots ALTER COLUMN id SET DEFAULT nextval('public.idca_price_context_snapshots_id_seq'::regclass);


--
-- Name: idca_price_context_static id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_price_context_static ALTER COLUMN id SET DEFAULT nextval('public.idca_price_context_static_id_seq'::regclass);


--
-- Name: institutional_dca_asset_configs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_asset_configs ALTER COLUMN id SET DEFAULT nextval('public.institutional_dca_asset_configs_id_seq'::regclass);


--
-- Name: institutional_dca_backtests id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_backtests ALTER COLUMN id SET DEFAULT nextval('public.institutional_dca_backtests_id_seq'::regclass);


--
-- Name: institutional_dca_config id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_config ALTER COLUMN id SET DEFAULT nextval('public.institutional_dca_config_id_seq'::regclass);


--
-- Name: institutional_dca_cycles id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_cycles ALTER COLUMN id SET DEFAULT nextval('public.institutional_dca_cycles_id_seq'::regclass);


--
-- Name: institutional_dca_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_events ALTER COLUMN id SET DEFAULT nextval('public.institutional_dca_events_id_seq'::regclass);


--
-- Name: institutional_dca_ohlcv_cache id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_ohlcv_cache ALTER COLUMN id SET DEFAULT nextval('public.institutional_dca_ohlcv_cache_id_seq'::regclass);


--
-- Name: institutional_dca_orders id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_orders ALTER COLUMN id SET DEFAULT nextval('public.institutional_dca_orders_id_seq'::regclass);


--
-- Name: institutional_dca_simulation_wallet id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_simulation_wallet ALTER COLUMN id SET DEFAULT nextval('public.institutional_dca_simulation_wallet_id_seq'::regclass);


--
-- Name: lot_matches id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lot_matches ALTER COLUMN id SET DEFAULT nextval('public.lot_matches_id_seq'::regclass);


--
-- Name: market_candles id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.market_candles ALTER COLUMN id SET DEFAULT nextval('public.market_candles_id_seq'::regclass);


--
-- Name: market_data id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.market_data ALTER COLUMN id SET DEFAULT nextval('public.market_data_id_seq'::regclass);


--
-- Name: market_metrics_evaluations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.market_metrics_evaluations ALTER COLUMN id SET DEFAULT nextval('public.market_metrics_evaluations_id_seq'::regclass);


--
-- Name: market_metrics_snapshots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.market_metrics_snapshots ALTER COLUMN id SET DEFAULT nextval('public.market_metrics_snapshots_id_seq'::regclass);


--
-- Name: master_backups id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.master_backups ALTER COLUMN id SET DEFAULT nextval('public.master_backups_id_seq'::regclass);


--
-- Name: notifications id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications ALTER COLUMN id SET DEFAULT nextval('public.notifications_id_seq'::regclass);


--
-- Name: open_positions id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.open_positions ALTER COLUMN id SET DEFAULT nextval('public.open_positions_id_seq'::regclass);


--
-- Name: order_intents id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_intents ALTER COLUMN id SET DEFAULT nextval('public.order_intents_id_seq'::regclass);


--
-- Name: portfolio_holdings id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_holdings ALTER COLUMN id SET DEFAULT nextval('public.portfolio_holdings_id_seq'::regclass);


--
-- Name: portfolio_inventory_attribution id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_inventory_attribution ALTER COLUMN id SET DEFAULT nextval('public.portfolio_inventory_attribution_id_seq'::regclass);


--
-- Name: portfolio_ledger_entries id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_ledger_entries ALTER COLUMN id SET DEFAULT nextval('public.portfolio_ledger_entries_id_seq'::regclass);


--
-- Name: portfolio_mode_budgets id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_mode_budgets ALTER COLUMN id SET DEFAULT nextval('public.portfolio_mode_budgets_id_seq'::regclass);


--
-- Name: portfolio_order_locks id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_order_locks ALTER COLUMN id SET DEFAULT nextval('public.portfolio_order_locks_id_seq'::regclass);


--
-- Name: portfolio_reservations id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_reservations ALTER COLUMN id SET DEFAULT nextval('public.portfolio_reservations_id_seq'::regclass);


--
-- Name: server_logs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.server_logs ALTER COLUMN id SET DEFAULT nextval('public.server_logs_id_seq'::regclass);


--
-- Name: smart_exit_state id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.smart_exit_state ALTER COLUMN id SET DEFAULT nextval('public.smart_exit_state_id_seq'::regclass);


--
-- Name: spot_ai_advisory_logs id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.spot_ai_advisory_logs ALTER COLUMN id SET DEFAULT nextval('public.spot_ai_advisory_logs_id_seq'::regclass);


--
-- Name: spot_ai_forward_giveback_samples id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.spot_ai_forward_giveback_samples ALTER COLUMN id SET DEFAULT nextval('public.spot_ai_forward_giveback_samples_id_seq'::regclass);


--
-- Name: spot_ai_forward_training_trades id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.spot_ai_forward_training_trades ALTER COLUMN id SET DEFAULT nextval('public.spot_ai_forward_training_trades_id_seq'::regclass);


--
-- Name: spot_ai_model_registry id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.spot_ai_model_registry ALTER COLUMN id SET DEFAULT nextval('public.spot_ai_model_registry_id_seq'::regclass);


--
-- Name: spot_forward_twin_snapshots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.spot_forward_twin_snapshots ALTER COLUMN id SET DEFAULT nextval('public.spot_forward_twin_snapshots_id_seq'::regclass);


--
-- Name: strategy_profiles id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.strategy_profiles ALTER COLUMN id SET DEFAULT nextval('public.strategy_profiles_id_seq'::regclass);


--
-- Name: telegram_alert_dedupe id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_alert_dedupe ALTER COLUMN id SET DEFAULT nextval('public.telegram_alert_dedupe_id_seq'::regclass);


--
-- Name: telegram_alert_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_alert_events ALTER COLUMN id SET DEFAULT nextval('public.telegram_alert_events_id_seq'::regclass);


--
-- Name: telegram_alert_rules id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_alert_rules ALTER COLUMN id SET DEFAULT nextval('public.telegram_alert_rules_id_seq'::regclass);


--
-- Name: telegram_bot_tokens id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_bot_tokens ALTER COLUMN id SET DEFAULT nextval('public.telegram_bot_tokens_id_seq'::regclass);


--
-- Name: telegram_chats id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_chats ALTER COLUMN id SET DEFAULT nextval('public.telegram_chats_id_seq'::regclass);


--
-- Name: telegram_command_log id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_command_log ALTER COLUMN id SET DEFAULT nextval('public.telegram_command_log_id_seq'::regclass);


--
-- Name: telegram_global_config id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_global_config ALTER COLUMN id SET DEFAULT nextval('public.telegram_global_config_id_seq'::regclass);


--
-- Name: time_stop_config id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.time_stop_config ALTER COLUMN id SET DEFAULT nextval('public.time_stop_config_id_seq'::regclass);


--
-- Name: trade_fills id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trade_fills ALTER COLUMN id SET DEFAULT nextval('public.trade_fills_id_seq'::regclass);


--
-- Name: trade_metrics id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trade_metrics ALTER COLUMN id SET DEFAULT nextval('public.trade_metrics_id_seq'::regclass);


--
-- Name: trade_snapshots id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trade_snapshots ALTER COLUMN id SET DEFAULT nextval('public.trade_snapshots_id_seq'::regclass);


--
-- Name: trades id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trades ALTER COLUMN id SET DEFAULT nextval('public.trades_id_seq'::regclass);


--
-- Name: trading_config id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trading_config ALTER COLUMN id SET DEFAULT nextval('public.trading_config_id_seq'::regclass);


--
-- Name: trading_engine_controls id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trading_engine_controls ALTER COLUMN id SET DEFAULT nextval('public.trading_engine_controls_id_seq'::regclass);


--
-- Name: training_trades id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_trades ALTER COLUMN id SET DEFAULT nextval('public.training_trades_id_seq'::regclass);


--
-- Name: tuning_proposals id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tuning_proposals ALTER COLUMN id SET DEFAULT nextval('public.tuning_proposals_id_seq'::regclass);


--
-- Name: ai_config ai_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_config
    ADD CONSTRAINT ai_config_pkey PRIMARY KEY (id);


--
-- Name: ai_shadow_decisions ai_shadow_decisions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_shadow_decisions
    ADD CONSTRAINT ai_shadow_decisions_pkey PRIMARY KEY (id);


--
-- Name: alert_throttle alert_throttle_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alert_throttle
    ADD CONSTRAINT alert_throttle_key_key UNIQUE (key);


--
-- Name: alert_throttle alert_throttle_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.alert_throttle
    ADD CONSTRAINT alert_throttle_pkey PRIMARY KEY (id);


--
-- Name: ama_audit_events ama_audit_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_audit_events
    ADD CONSTRAINT ama_audit_events_pkey PRIMARY KEY (id);


--
-- Name: ama_cooldown_state ama_cooldown_state_cycle_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_cooldown_state
    ADD CONSTRAINT ama_cooldown_state_cycle_id_key UNIQUE (cycle_id);


--
-- Name: ama_cooldown_state ama_cooldown_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_cooldown_state
    ADD CONSTRAINT ama_cooldown_state_pkey PRIMARY KEY (id);


--
-- Name: ama_cycles ama_cycles_cycle_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_cycles
    ADD CONSTRAINT ama_cycles_cycle_id_key UNIQUE (cycle_id);


--
-- Name: ama_cycles ama_cycles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_cycles
    ADD CONSTRAINT ama_cycles_pkey PRIMARY KEY (id);


--
-- Name: ama_hwm_bootstrap ama_hwm_bootstrap_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_hwm_bootstrap
    ADD CONSTRAINT ama_hwm_bootstrap_pkey PRIMARY KEY (id);


--
-- Name: ama_hwm_records ama_hwm_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_hwm_records
    ADD CONSTRAINT ama_hwm_records_pkey PRIMARY KEY (id);


--
-- Name: ama_lab_sessions ama_lab_sessions_lab_session_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_lab_sessions
    ADD CONSTRAINT ama_lab_sessions_lab_session_id_key UNIQUE (lab_session_id);


--
-- Name: ama_lab_sessions ama_lab_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_lab_sessions
    ADD CONSTRAINT ama_lab_sessions_pkey PRIMARY KEY (id);


--
-- Name: ama_lab_tranche_results ama_lab_tranche_results_lab_session_id_tranche_index_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_lab_tranche_results
    ADD CONSTRAINT ama_lab_tranche_results_lab_session_id_tranche_index_key UNIQUE (lab_session_id, tranche_index);


--
-- Name: ama_lab_tranche_results ama_lab_tranche_results_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_lab_tranche_results
    ADD CONSTRAINT ama_lab_tranche_results_pkey PRIMARY KEY (id);


--
-- Name: ama_mode_change_log ama_mode_change_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_mode_change_log
    ADD CONSTRAINT ama_mode_change_log_pkey PRIMARY KEY (id);


--
-- Name: ama_pre_trade_gates ama_pre_trade_gates_gate_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_pre_trade_gates
    ADD CONSTRAINT ama_pre_trade_gates_gate_id_key UNIQUE (gate_id);


--
-- Name: ama_pre_trade_gates ama_pre_trade_gates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_pre_trade_gates
    ADD CONSTRAINT ama_pre_trade_gates_pkey PRIMARY KEY (id);


--
-- Name: ama_real_authorization ama_real_authorization_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_real_authorization
    ADD CONSTRAINT ama_real_authorization_pkey PRIMARY KEY (id);


--
-- Name: ama_real_state ama_real_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_real_state
    ADD CONSTRAINT ama_real_state_pkey PRIMARY KEY (id);


--
-- Name: ama_reconciliation_log ama_reconciliation_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_reconciliation_log
    ADD CONSTRAINT ama_reconciliation_log_pkey PRIMARY KEY (id);


--
-- Name: ama_reconciliation_log ama_reconciliation_log_reconciliation_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_reconciliation_log
    ADD CONSTRAINT ama_reconciliation_log_reconciliation_id_key UNIQUE (reconciliation_id);


--
-- Name: ama_replay_events ama_replay_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_replay_events
    ADD CONSTRAINT ama_replay_events_pkey PRIMARY KEY (id);


--
-- Name: ama_replay_events ama_replay_events_replay_run_id_event_seq_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_replay_events
    ADD CONSTRAINT ama_replay_events_replay_run_id_event_seq_key UNIQUE (replay_run_id, event_seq);


--
-- Name: ama_replay_runs ama_replay_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_replay_runs
    ADD CONSTRAINT ama_replay_runs_pkey PRIMARY KEY (id);


--
-- Name: ama_replay_runs ama_replay_runs_replay_run_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_replay_runs
    ADD CONSTRAINT ama_replay_runs_replay_run_id_key UNIQUE (replay_run_id);


--
-- Name: ama_resolved_policies ama_resolved_policies_mandate_id_policy_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_resolved_policies
    ADD CONSTRAINT ama_resolved_policies_mandate_id_policy_version_key UNIQUE (mandate_id, policy_version);


--
-- Name: ama_resolved_policies ama_resolved_policies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_resolved_policies
    ADD CONSTRAINT ama_resolved_policies_pkey PRIMARY KEY (id);


--
-- Name: ama_resolved_policies ama_resolved_policies_policy_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_resolved_policies
    ADD CONSTRAINT ama_resolved_policies_policy_id_key UNIQUE (policy_id);


--
-- Name: ama_restart_recovery ama_restart_recovery_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_restart_recovery
    ADD CONSTRAINT ama_restart_recovery_pkey PRIMARY KEY (id);


--
-- Name: ama_restart_recovery ama_restart_recovery_recovery_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_restart_recovery
    ADD CONSTRAINT ama_restart_recovery_recovery_id_key UNIQUE (recovery_id);


--
-- Name: ama_runtime_state ama_runtime_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_runtime_state
    ADD CONSTRAINT ama_runtime_state_pkey PRIMARY KEY (id);


--
-- Name: ama_scheduler_state ama_scheduler_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_scheduler_state
    ADD CONSTRAINT ama_scheduler_state_pkey PRIMARY KEY (id);


--
-- Name: ama_shadow_orders ama_shadow_orders_order_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_shadow_orders
    ADD CONSTRAINT ama_shadow_orders_order_id_key UNIQUE (order_id);


--
-- Name: ama_shadow_orders ama_shadow_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_shadow_orders
    ADD CONSTRAINT ama_shadow_orders_pkey PRIMARY KEY (id);


--
-- Name: ama_shadow_reports ama_shadow_reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_shadow_reports
    ADD CONSTRAINT ama_shadow_reports_pkey PRIMARY KEY (id);


--
-- Name: ama_shadow_reports ama_shadow_reports_report_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_shadow_reports
    ADD CONSTRAINT ama_shadow_reports_report_id_key UNIQUE (report_id);


--
-- Name: ama_shadow_scenarios ama_shadow_scenarios_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_shadow_scenarios
    ADD CONSTRAINT ama_shadow_scenarios_pkey PRIMARY KEY (id);


--
-- Name: ama_shadow_scenarios ama_shadow_scenarios_scenario_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_shadow_scenarios
    ADD CONSTRAINT ama_shadow_scenarios_scenario_id_key UNIQUE (scenario_id);


--
-- Name: ama_state_transitions ama_state_transitions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_state_transitions
    ADD CONSTRAINT ama_state_transitions_pkey PRIMARY KEY (id);


--
-- Name: ama_tranche_fill_events ama_tranche_fill_events_fill_event_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranche_fill_events
    ADD CONSTRAINT ama_tranche_fill_events_fill_event_id_key UNIQUE (fill_event_id);


--
-- Name: ama_tranche_fill_events ama_tranche_fill_events_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranche_fill_events
    ADD CONSTRAINT ama_tranche_fill_events_idempotency_key_key UNIQUE (idempotency_key);


--
-- Name: ama_tranche_fill_events ama_tranche_fill_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranche_fill_events
    ADD CONSTRAINT ama_tranche_fill_events_pkey PRIMARY KEY (id);


--
-- Name: ama_tranche_plans ama_tranche_plans_cycle_id_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranche_plans
    ADD CONSTRAINT ama_tranche_plans_cycle_id_version_key UNIQUE (cycle_id, version);


--
-- Name: ama_tranche_plans ama_tranche_plans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranche_plans
    ADD CONSTRAINT ama_tranche_plans_pkey PRIMARY KEY (id);


--
-- Name: ama_tranche_plans ama_tranche_plans_plan_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranche_plans
    ADD CONSTRAINT ama_tranche_plans_plan_id_key UNIQUE (plan_id);


--
-- Name: ama_tranches ama_tranches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranches
    ADD CONSTRAINT ama_tranches_pkey PRIMARY KEY (id);


--
-- Name: ama_tranches ama_tranches_tranche_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranches
    ADD CONSTRAINT ama_tranches_tranche_id_key UNIQUE (tranche_id);


--
-- Name: ama_user_mandates ama_user_mandates_mandate_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_user_mandates
    ADD CONSTRAINT ama_user_mandates_mandate_id_key UNIQUE (mandate_id);


--
-- Name: ama_user_mandates ama_user_mandates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_user_mandates
    ADD CONSTRAINT ama_user_mandates_pkey PRIMARY KEY (id);


--
-- Name: api_config api_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_config
    ADD CONSTRAINT api_config_pkey PRIMARY KEY (id);


--
-- Name: applied_trades applied_trades_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.applied_trades
    ADD CONSTRAINT applied_trades_pkey PRIMARY KEY (id);


--
-- Name: audit_timeline_events audit_timeline_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_timeline_events
    ADD CONSTRAINT audit_timeline_events_pkey PRIMARY KEY (id);


--
-- Name: audit_trade_snapshots audit_trade_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_trade_snapshots
    ADD CONSTRAINT audit_trade_snapshots_pkey PRIMARY KEY (id);


--
-- Name: bot_config bot_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bot_config
    ADD CONSTRAINT bot_config_pkey PRIMARY KEY (id);


--
-- Name: bot_events bot_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bot_events
    ADD CONSTRAINT bot_events_pkey PRIMARY KEY (id);


--
-- Name: config_change config_change_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.config_change
    ADD CONSTRAINT config_change_pkey PRIMARY KEY (id);


--
-- Name: config_preset config_preset_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.config_preset
    ADD CONSTRAINT config_preset_name_key UNIQUE (name);


--
-- Name: config_preset config_preset_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.config_preset
    ADD CONSTRAINT config_preset_pkey PRIMARY KEY (id);


--
-- Name: dry_run_trades_archive dry_run_trades_archive_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dry_run_trades_archive
    ADD CONSTRAINT dry_run_trades_archive_pkey PRIMARY KEY (id);


--
-- Name: dry_run_trades_archive dry_run_trades_archive_sim_txid_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dry_run_trades_archive
    ADD CONSTRAINT dry_run_trades_archive_sim_txid_key UNIQUE (sim_txid);


--
-- Name: dry_run_trades dry_run_trades_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dry_run_trades
    ADD CONSTRAINT dry_run_trades_pkey PRIMARY KEY (id);


--
-- Name: dry_run_trades dry_run_trades_sim_txid_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dry_run_trades
    ADD CONSTRAINT dry_run_trades_sim_txid_key UNIQUE (sim_txid);


--
-- Name: exchange_balance_snapshots exchange_balance_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exchange_balance_snapshots
    ADD CONSTRAINT exchange_balance_snapshots_pkey PRIMARY KEY (id);


--
-- Name: exchange_sync_state exchange_sync_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exchange_sync_state
    ADD CONSTRAINT exchange_sync_state_pkey PRIMARY KEY (exchange, scope);


--
-- Name: fisco_alert_config fisco_alert_config_chat_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_alert_config
    ADD CONSTRAINT fisco_alert_config_chat_id_key UNIQUE (chat_id);


--
-- Name: fisco_alert_config fisco_alert_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_alert_config
    ADD CONSTRAINT fisco_alert_config_pkey PRIMARY KEY (id);


--
-- Name: fisco_auto_sync_jobs fisco_auto_sync_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_auto_sync_jobs
    ADD CONSTRAINT fisco_auto_sync_jobs_pkey PRIMARY KEY (id);


--
-- Name: fisco_backup_disposals fisco_backup_disposals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_backup_disposals
    ADD CONSTRAINT fisco_backup_disposals_pkey PRIMARY KEY (id);


--
-- Name: fisco_backup_lots fisco_backup_lots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_backup_lots
    ADD CONSTRAINT fisco_backup_lots_pkey PRIMARY KEY (id);


--
-- Name: fisco_backup_operations fisco_backup_operations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_backup_operations
    ADD CONSTRAINT fisco_backup_operations_pkey PRIMARY KEY (id);


--
-- Name: fisco_config fisco_config_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_config
    ADD CONSTRAINT fisco_config_key_key UNIQUE (key);


--
-- Name: fisco_config fisco_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_config
    ADD CONSTRAINT fisco_config_pkey PRIMARY KEY (id);


--
-- Name: fisco_control_snapshots fisco_control_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_control_snapshots
    ADD CONSTRAINT fisco_control_snapshots_pkey PRIMARY KEY (id);


--
-- Name: fisco_disposals fisco_disposals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_disposals
    ADD CONSTRAINT fisco_disposals_pkey PRIMARY KEY (id);


--
-- Name: fisco_external_statement_items fisco_external_statement_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_external_statement_items
    ADD CONSTRAINT fisco_external_statement_items_pkey PRIMARY KEY (id);


--
-- Name: fisco_import_batches fisco_import_batches_import_batch_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_import_batches
    ADD CONSTRAINT fisco_import_batches_import_batch_id_key UNIQUE (import_batch_id);


--
-- Name: fisco_import_batches fisco_import_batches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_import_batches
    ADD CONSTRAINT fisco_import_batches_pkey PRIMARY KEY (id);


--
-- Name: fisco_import_rows fisco_import_rows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_import_rows
    ADD CONSTRAINT fisco_import_rows_pkey PRIMARY KEY (id);


--
-- Name: fisco_lots fisco_lots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_lots
    ADD CONSTRAINT fisco_lots_pkey PRIMARY KEY (id);


--
-- Name: fisco_opening_balances fisco_opening_balances_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_opening_balances
    ADD CONSTRAINT fisco_opening_balances_pkey PRIMARY KEY (id);


--
-- Name: fisco_operations fisco_operations_exchange_external_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_operations
    ADD CONSTRAINT fisco_operations_exchange_external_id_key UNIQUE (exchange, external_id);


--
-- Name: fisco_operations fisco_operations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_operations
    ADD CONSTRAINT fisco_operations_pkey PRIMARY KEY (id);


--
-- Name: fisco_rebuild_runs fisco_rebuild_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_rebuild_runs
    ADD CONSTRAINT fisco_rebuild_runs_pkey PRIMARY KEY (id);


--
-- Name: fisco_reconciliation_items fisco_reconciliation_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_reconciliation_items
    ADD CONSTRAINT fisco_reconciliation_items_pkey PRIMARY KEY (id);


--
-- Name: fisco_reconciliation_runs fisco_reconciliation_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_reconciliation_runs
    ADD CONSTRAINT fisco_reconciliation_runs_pkey PRIMARY KEY (id);


--
-- Name: fisco_result_history fisco_result_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_result_history
    ADD CONSTRAINT fisco_result_history_pkey PRIMARY KEY (id);


--
-- Name: fisco_staging_disposals fisco_staging_disposals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_staging_disposals
    ADD CONSTRAINT fisco_staging_disposals_pkey PRIMARY KEY (id);


--
-- Name: fisco_staging_lots fisco_staging_lots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_staging_lots
    ADD CONSTRAINT fisco_staging_lots_pkey PRIMARY KEY (id);


--
-- Name: fisco_staging_operations fisco_staging_operations_exchange_external_id_rebuild_run_i_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_staging_operations
    ADD CONSTRAINT fisco_staging_operations_exchange_external_id_rebuild_run_i_key UNIQUE (exchange, external_id, rebuild_run_id);


--
-- Name: fisco_staging_operations fisco_staging_operations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_staging_operations
    ADD CONSTRAINT fisco_staging_operations_pkey PRIMARY KEY (id);


--
-- Name: fisco_staging_summary fisco_staging_summary_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_staging_summary
    ADD CONSTRAINT fisco_staging_summary_pkey PRIMARY KEY (id);


--
-- Name: fisco_summary fisco_summary_fiscal_year_asset_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_summary
    ADD CONSTRAINT fisco_summary_fiscal_year_asset_key UNIQUE (fiscal_year, asset);


--
-- Name: fisco_summary fisco_summary_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_summary
    ADD CONSTRAINT fisco_summary_pkey PRIMARY KEY (id);


--
-- Name: fisco_sync_history fisco_sync_history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_sync_history
    ADD CONSTRAINT fisco_sync_history_pkey PRIMARY KEY (id);


--
-- Name: fisco_sync_history fisco_sync_history_run_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_sync_history
    ADD CONSTRAINT fisco_sync_history_run_id_key UNIQUE (run_id);


--
-- Name: fisco_sync_retry fisco_sync_retry_exchange_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_sync_retry
    ADD CONSTRAINT fisco_sync_retry_exchange_key UNIQUE (exchange);


--
-- Name: fisco_sync_retry fisco_sync_retry_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_sync_retry
    ADD CONSTRAINT fisco_sync_retry_pkey PRIMARY KEY (id);


--
-- Name: fisco_transfer_links fisco_transfer_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_transfer_links
    ADD CONSTRAINT fisco_transfer_links_pkey PRIMARY KEY (id);


--
-- Name: fisco_v2_audit_log fisco_v2_audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_v2_audit_log
    ADD CONSTRAINT fisco_v2_audit_log_pkey PRIMARY KEY (id);


--
-- Name: fisco_v2_backups fisco_v2_backups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_v2_backups
    ADD CONSTRAINT fisco_v2_backups_pkey PRIMARY KEY (id);


--
-- Name: fisco_v2_disposals fisco_v2_disposals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_v2_disposals
    ADD CONSTRAINT fisco_v2_disposals_pkey PRIMARY KEY (v2_disposal_id);


--
-- Name: fisco_v2_fee_events fisco_v2_fee_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_v2_fee_events
    ADD CONSTRAINT fisco_v2_fee_events_pkey PRIMARY KEY (fee_id);


--
-- Name: fisco_v2_lots fisco_v2_lots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_v2_lots
    ADD CONSTRAINT fisco_v2_lots_pkey PRIMARY KEY (v2_lot_id);


--
-- Name: grid_isolated_backtests grid_isolated_backtests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_backtests
    ADD CONSTRAINT grid_isolated_backtests_pkey PRIMARY KEY (id);


--
-- Name: grid_isolated_configs grid_isolated_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_configs
    ADD CONSTRAINT grid_isolated_configs_pkey PRIMARY KEY (id);


--
-- Name: grid_isolated_cycles grid_isolated_cycles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_cycles
    ADD CONSTRAINT grid_isolated_cycles_pkey PRIMARY KEY (id);


--
-- Name: grid_isolated_events grid_isolated_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_events
    ADD CONSTRAINT grid_isolated_events_pkey PRIMARY KEY (id);


--
-- Name: grid_isolated_levels grid_isolated_levels_client_order_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_levels
    ADD CONSTRAINT grid_isolated_levels_client_order_id_key UNIQUE (client_order_id);


--
-- Name: grid_isolated_levels grid_isolated_levels_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_levels
    ADD CONSTRAINT grid_isolated_levels_pkey PRIMARY KEY (id);


--
-- Name: grid_isolated_metrics_snapshots grid_isolated_metrics_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_metrics_snapshots
    ADD CONSTRAINT grid_isolated_metrics_snapshots_pkey PRIMARY KEY (id);


--
-- Name: grid_range_versions grid_range_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_range_versions
    ADD CONSTRAINT grid_range_versions_pkey PRIMARY KEY (id);


--
-- Name: hybrid_reentry_watches hybrid_reentry_watches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.hybrid_reentry_watches
    ADD CONSTRAINT hybrid_reentry_watches_pkey PRIMARY KEY (id);


--
-- Name: idca_cycle_exit_instructions idca_cycle_exit_instructions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_cycle_exit_instructions
    ADD CONSTRAINT idca_cycle_exit_instructions_pkey PRIMARY KEY (id);


--
-- Name: idca_cycle_observations idca_cycle_observations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_cycle_observations
    ADD CONSTRAINT idca_cycle_observations_pkey PRIMARY KEY (cycle_id);


--
-- Name: idca_grid_legs idca_grid_legs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_grid_legs
    ADD CONSTRAINT idca_grid_legs_pkey PRIMARY KEY (id);


--
-- Name: idca_hybrid_events idca_hybrid_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_hybrid_events
    ADD CONSTRAINT idca_hybrid_events_pkey PRIMARY KEY (id);


--
-- Name: idca_hybrid_state idca_hybrid_state_pair_cycle_uq; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_hybrid_state
    ADD CONSTRAINT idca_hybrid_state_pair_cycle_uq UNIQUE (pair, cycle_id);


--
-- Name: idca_hybrid_state idca_hybrid_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_hybrid_state
    ADD CONSTRAINT idca_hybrid_state_pkey PRIMARY KEY (id);


--
-- Name: idca_phantom_order_audit_034 idca_phantom_order_audit_034_original_order_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_phantom_order_audit_034
    ADD CONSTRAINT idca_phantom_order_audit_034_original_order_id_key UNIQUE (original_order_id);


--
-- Name: idca_phantom_order_audit_034 idca_phantom_order_audit_034_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_phantom_order_audit_034
    ADD CONSTRAINT idca_phantom_order_audit_034_pkey PRIMARY KEY (audit_id);


--
-- Name: idca_price_context_snapshots idca_price_context_snapshots_pair_bucket_snapshot_date_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_price_context_snapshots
    ADD CONSTRAINT idca_price_context_snapshots_pair_bucket_snapshot_date_key UNIQUE (pair, bucket, snapshot_date);


--
-- Name: idca_price_context_snapshots idca_price_context_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_price_context_snapshots
    ADD CONSTRAINT idca_price_context_snapshots_pkey PRIMARY KEY (id);


--
-- Name: idca_price_context_static idca_price_context_static_pair_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_price_context_static
    ADD CONSTRAINT idca_price_context_static_pair_key UNIQUE (pair);


--
-- Name: idca_price_context_static idca_price_context_static_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_price_context_static
    ADD CONSTRAINT idca_price_context_static_pkey PRIMARY KEY (id);


--
-- Name: idca_trailing_buy_telegram_state idca_trailing_buy_telegram_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_trailing_buy_telegram_state
    ADD CONSTRAINT idca_trailing_buy_telegram_state_pkey PRIMARY KEY (pair, mode);


--
-- Name: idca_vwap_anchors idca_vwap_anchors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_vwap_anchors
    ADD CONSTRAINT idca_vwap_anchors_pkey PRIMARY KEY (pair);


--
-- Name: institutional_dca_asset_configs institutional_dca_asset_configs_pair_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_asset_configs
    ADD CONSTRAINT institutional_dca_asset_configs_pair_key UNIQUE (pair);


--
-- Name: institutional_dca_asset_configs institutional_dca_asset_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_asset_configs
    ADD CONSTRAINT institutional_dca_asset_configs_pkey PRIMARY KEY (id);


--
-- Name: institutional_dca_backtests institutional_dca_backtests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_backtests
    ADD CONSTRAINT institutional_dca_backtests_pkey PRIMARY KEY (id);


--
-- Name: institutional_dca_config institutional_dca_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_config
    ADD CONSTRAINT institutional_dca_config_pkey PRIMARY KEY (id);


--
-- Name: institutional_dca_cycles institutional_dca_cycles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_cycles
    ADD CONSTRAINT institutional_dca_cycles_pkey PRIMARY KEY (id);


--
-- Name: institutional_dca_events institutional_dca_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_events
    ADD CONSTRAINT institutional_dca_events_pkey PRIMARY KEY (id);


--
-- Name: institutional_dca_ohlcv_cache institutional_dca_ohlcv_cache_pair_timeframe_ts_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_ohlcv_cache
    ADD CONSTRAINT institutional_dca_ohlcv_cache_pair_timeframe_ts_key UNIQUE (pair, timeframe, ts);


--
-- Name: institutional_dca_ohlcv_cache institutional_dca_ohlcv_cache_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_ohlcv_cache
    ADD CONSTRAINT institutional_dca_ohlcv_cache_pkey PRIMARY KEY (id);


--
-- Name: institutional_dca_orders institutional_dca_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_orders
    ADD CONSTRAINT institutional_dca_orders_pkey PRIMARY KEY (id);


--
-- Name: institutional_dca_simulation_wallet institutional_dca_simulation_wallet_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.institutional_dca_simulation_wallet
    ADD CONSTRAINT institutional_dca_simulation_wallet_pkey PRIMARY KEY (id);


--
-- Name: lot_matches lot_matches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lot_matches
    ADD CONSTRAINT lot_matches_pkey PRIMARY KEY (id);


--
-- Name: lot_matches lot_matches_sell_lot_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lot_matches
    ADD CONSTRAINT lot_matches_sell_lot_unique UNIQUE (sell_fill_txid, lot_id);


--
-- Name: market_candles market_candles_pair_timeframe_source_open_time_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.market_candles
    ADD CONSTRAINT market_candles_pair_timeframe_source_open_time_key UNIQUE (pair, timeframe, source, open_time);


--
-- Name: market_candles market_candles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.market_candles
    ADD CONSTRAINT market_candles_pkey PRIMARY KEY (id);


--
-- Name: market_data market_data_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.market_data
    ADD CONSTRAINT market_data_pkey PRIMARY KEY (id);


--
-- Name: market_metrics_evaluations market_metrics_evaluations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.market_metrics_evaluations
    ADD CONSTRAINT market_metrics_evaluations_pkey PRIMARY KEY (id);


--
-- Name: market_metrics_snapshots market_metrics_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.market_metrics_snapshots
    ADD CONSTRAINT market_metrics_snapshots_pkey PRIMARY KEY (id);


--
-- Name: master_backups master_backups_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.master_backups
    ADD CONSTRAINT master_backups_name_key UNIQUE (name);


--
-- Name: master_backups master_backups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.master_backups
    ADD CONSTRAINT master_backups_pkey PRIMARY KEY (id);


--
-- Name: notifications notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);


--
-- Name: open_positions open_positions_lot_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.open_positions
    ADD CONSTRAINT open_positions_lot_id_key UNIQUE (lot_id);


--
-- Name: open_positions open_positions_lot_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.open_positions
    ADD CONSTRAINT open_positions_lot_id_unique UNIQUE (lot_id);


--
-- Name: open_positions open_positions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.open_positions
    ADD CONSTRAINT open_positions_pkey PRIMARY KEY (id);


--
-- Name: order_intents order_intents_client_order_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_intents
    ADD CONSTRAINT order_intents_client_order_id_key UNIQUE (client_order_id);


--
-- Name: order_intents order_intents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_intents
    ADD CONSTRAINT order_intents_pkey PRIMARY KEY (id);


--
-- Name: portfolio_holdings portfolio_holdings_asset_exchange_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_holdings
    ADD CONSTRAINT portfolio_holdings_asset_exchange_key UNIQUE (asset, exchange);


--
-- Name: portfolio_holdings portfolio_holdings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_holdings
    ADD CONSTRAINT portfolio_holdings_pkey PRIMARY KEY (id);


--
-- Name: portfolio_inventory_attribution portfolio_inventory_attribution_attribution_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_inventory_attribution
    ADD CONSTRAINT portfolio_inventory_attribution_attribution_id_key UNIQUE (attribution_id);


--
-- Name: portfolio_inventory_attribution portfolio_inventory_attribution_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_inventory_attribution
    ADD CONSTRAINT portfolio_inventory_attribution_pkey PRIMARY KEY (id);


--
-- Name: portfolio_ledger_entries portfolio_ledger_entries_event_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_ledger_entries
    ADD CONSTRAINT portfolio_ledger_entries_event_id_key UNIQUE (event_id);


--
-- Name: portfolio_ledger_entries portfolio_ledger_entries_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_ledger_entries
    ADD CONSTRAINT portfolio_ledger_entries_idempotency_key_key UNIQUE (idempotency_key);


--
-- Name: portfolio_ledger_entries portfolio_ledger_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_ledger_entries
    ADD CONSTRAINT portfolio_ledger_entries_pkey PRIMARY KEY (id);


--
-- Name: portfolio_mode_budgets portfolio_mode_budgets_mode_exchange_asset_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_mode_budgets
    ADD CONSTRAINT portfolio_mode_budgets_mode_exchange_asset_key UNIQUE (mode, exchange, asset);


--
-- Name: portfolio_mode_budgets portfolio_mode_budgets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_mode_budgets
    ADD CONSTRAINT portfolio_mode_budgets_pkey PRIMARY KEY (id);


--
-- Name: portfolio_order_locks portfolio_order_locks_lock_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_order_locks
    ADD CONSTRAINT portfolio_order_locks_lock_id_key UNIQUE (lock_id);


--
-- Name: portfolio_order_locks portfolio_order_locks_lock_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_order_locks
    ADD CONSTRAINT portfolio_order_locks_lock_key_key UNIQUE (lock_key);


--
-- Name: portfolio_order_locks portfolio_order_locks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_order_locks
    ADD CONSTRAINT portfolio_order_locks_pkey PRIMARY KEY (id);


--
-- Name: portfolio_reconciliation_runs portfolio_reconciliation_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_reconciliation_runs
    ADD CONSTRAINT portfolio_reconciliation_runs_pkey PRIMARY KEY (reconciliation_id);


--
-- Name: portfolio_reservations portfolio_reservations_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_reservations
    ADD CONSTRAINT portfolio_reservations_idempotency_key_key UNIQUE (idempotency_key);


--
-- Name: portfolio_reservations portfolio_reservations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_reservations
    ADD CONSTRAINT portfolio_reservations_pkey PRIMARY KEY (id);


--
-- Name: portfolio_reservations portfolio_reservations_reservation_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_reservations
    ADD CONSTRAINT portfolio_reservations_reservation_id_key UNIQUE (reservation_id);


--
-- Name: portfolio_snapshots portfolio_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_snapshots
    ADD CONSTRAINT portfolio_snapshots_pkey PRIMARY KEY (snapshot_id);


--
-- Name: regime_state regime_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.regime_state
    ADD CONSTRAINT regime_state_pkey PRIMARY KEY (pair);


--
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (id);


--
-- Name: server_logs server_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.server_logs
    ADD CONSTRAINT server_logs_pkey PRIMARY KEY (id);


--
-- Name: smart_exit_state smart_exit_state_pair_position_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.smart_exit_state
    ADD CONSTRAINT smart_exit_state_pair_position_id_key UNIQUE (pair, position_id);


--
-- Name: smart_exit_state smart_exit_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.smart_exit_state
    ADD CONSTRAINT smart_exit_state_pkey PRIMARY KEY (id);


--
-- Name: spot_ai_advisory_logs spot_ai_advisory_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.spot_ai_advisory_logs
    ADD CONSTRAINT spot_ai_advisory_logs_pkey PRIMARY KEY (id);


--
-- Name: spot_ai_forward_giveback_samples spot_ai_forward_giveback_samples_lot_id_timestamp_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.spot_ai_forward_giveback_samples
    ADD CONSTRAINT spot_ai_forward_giveback_samples_lot_id_timestamp_key UNIQUE (lot_id, "timestamp");


--
-- Name: spot_ai_forward_giveback_samples spot_ai_forward_giveback_samples_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.spot_ai_forward_giveback_samples
    ADD CONSTRAINT spot_ai_forward_giveback_samples_pkey PRIMARY KEY (id);


--
-- Name: spot_ai_forward_training_trades spot_ai_forward_training_trades_lot_id_pair_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.spot_ai_forward_training_trades
    ADD CONSTRAINT spot_ai_forward_training_trades_lot_id_pair_key UNIQUE (lot_id, pair);


--
-- Name: spot_ai_forward_training_trades spot_ai_forward_training_trades_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.spot_ai_forward_training_trades
    ADD CONSTRAINT spot_ai_forward_training_trades_pkey PRIMARY KEY (id);


--
-- Name: spot_ai_model_registry spot_ai_model_registry_model_name_model_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.spot_ai_model_registry
    ADD CONSTRAINT spot_ai_model_registry_model_name_model_version_key UNIQUE (model_name, model_version);


--
-- Name: spot_ai_model_registry spot_ai_model_registry_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.spot_ai_model_registry
    ADD CONSTRAINT spot_ai_model_registry_pkey PRIMARY KEY (id);


--
-- Name: spot_forward_twin_snapshots spot_forward_twin_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.spot_forward_twin_snapshots
    ADD CONSTRAINT spot_forward_twin_snapshots_pkey PRIMARY KEY (id);


--
-- Name: strategy_capital_reservations strategy_capital_reservations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.strategy_capital_reservations
    ADD CONSTRAINT strategy_capital_reservations_pkey PRIMARY KEY (id);


--
-- Name: strategy_profiles strategy_profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.strategy_profiles
    ADD CONSTRAINT strategy_profiles_pkey PRIMARY KEY (id);


--
-- Name: telegram_alert_dedupe telegram_alert_dedupe_fingerprint_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_alert_dedupe
    ADD CONSTRAINT telegram_alert_dedupe_fingerprint_key UNIQUE (fingerprint);


--
-- Name: telegram_alert_dedupe telegram_alert_dedupe_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_alert_dedupe
    ADD CONSTRAINT telegram_alert_dedupe_pkey PRIMARY KEY (id);


--
-- Name: telegram_alert_events telegram_alert_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_alert_events
    ADD CONSTRAINT telegram_alert_events_pkey PRIMARY KEY (id);


--
-- Name: telegram_alert_rules telegram_alert_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_alert_rules
    ADD CONSTRAINT telegram_alert_rules_pkey PRIMARY KEY (id);


--
-- Name: telegram_bot_tokens telegram_bot_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_bot_tokens
    ADD CONSTRAINT telegram_bot_tokens_pkey PRIMARY KEY (id);


--
-- Name: telegram_chats telegram_chats_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_chats
    ADD CONSTRAINT telegram_chats_pkey PRIMARY KEY (id);


--
-- Name: telegram_command_log telegram_command_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_command_log
    ADD CONSTRAINT telegram_command_log_pkey PRIMARY KEY (id);


--
-- Name: telegram_global_config telegram_global_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_global_config
    ADD CONSTRAINT telegram_global_config_pkey PRIMARY KEY (id);


--
-- Name: time_stop_config time_stop_config_pair_market_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.time_stop_config
    ADD CONSTRAINT time_stop_config_pair_market_key UNIQUE (pair, market);


--
-- Name: time_stop_config time_stop_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.time_stop_config
    ADD CONSTRAINT time_stop_config_pkey PRIMARY KEY (id);


--
-- Name: trade_fills trade_fills_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trade_fills
    ADD CONSTRAINT trade_fills_pkey PRIMARY KEY (id);


--
-- Name: trade_fills trade_fills_txid_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trade_fills
    ADD CONSTRAINT trade_fills_txid_key UNIQUE (txid);


--
-- Name: trade_metrics trade_metrics_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trade_metrics
    ADD CONSTRAINT trade_metrics_pkey PRIMARY KEY (id);


--
-- Name: trade_snapshots trade_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trade_snapshots
    ADD CONSTRAINT trade_snapshots_pkey PRIMARY KEY (id);


--
-- Name: trades trades_exchange_pair_trade_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trades
    ADD CONSTRAINT trades_exchange_pair_trade_id_key UNIQUE (exchange, pair, trade_id);


--
-- Name: trades trades_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trades
    ADD CONSTRAINT trades_pkey PRIMARY KEY (id);


--
-- Name: trading_config trading_config_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trading_config
    ADD CONSTRAINT trading_config_name_key UNIQUE (name);


--
-- Name: trading_config trading_config_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trading_config
    ADD CONSTRAINT trading_config_pkey PRIMARY KEY (id);


--
-- Name: trading_engine_controls trading_engine_controls_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.trading_engine_controls
    ADD CONSTRAINT trading_engine_controls_pkey PRIMARY KEY (id);


--
-- Name: training_trades training_trades_buy_txid_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_trades
    ADD CONSTRAINT training_trades_buy_txid_unique UNIQUE (buy_txid);


--
-- Name: training_trades training_trades_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.training_trades
    ADD CONSTRAINT training_trades_pkey PRIMARY KEY (id);


--
-- Name: tuning_proposals tuning_proposals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tuning_proposals
    ADD CONSTRAINT tuning_proposals_pkey PRIMARY KEY (id);


--
-- Name: ai_shadow_decisions_edc_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ai_shadow_decisions_edc_idx ON public.ai_shadow_decisions USING gin (effective_decision_context_json jsonb_path_ops);


--
-- Name: ai_shadow_decisions_model_version_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ai_shadow_decisions_model_version_idx ON public.ai_shadow_decisions USING btree (model_version);


--
-- Name: ai_shadow_decisions_pair_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ai_shadow_decisions_pair_idx ON public.ai_shadow_decisions USING btree (pair);


--
-- Name: ai_shadow_decisions_ts_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ai_shadow_decisions_ts_idx ON public.ai_shadow_decisions USING btree (ts DESC);


--
-- Name: ai_shadow_decisions_would_block_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ai_shadow_decisions_would_block_idx ON public.ai_shadow_decisions USING btree (would_block);


--
-- Name: applied_trades_exchange_pair_trade_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX applied_trades_exchange_pair_trade_id_idx ON public.applied_trades USING btree (exchange, pair, trade_id);


--
-- Name: dry_run_trades_archive_audit_batch_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX dry_run_trades_archive_audit_batch_id_idx ON public.dry_run_trades_archive USING btree (audit_batch_id);


--
-- Name: dry_run_trades_archive_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX dry_run_trades_archive_created_at_idx ON public.dry_run_trades_archive USING btree (created_at DESC);


--
-- Name: dry_run_trades_archive_excluded_from_pnl_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX dry_run_trades_archive_excluded_from_pnl_idx ON public.dry_run_trades_archive USING btree (excluded_from_pnl) WHERE (excluded_from_pnl = true);


--
-- Name: dry_run_trades_archive_pair_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX dry_run_trades_archive_pair_idx ON public.dry_run_trades_archive USING btree (pair);


--
-- Name: dry_run_trades_archive_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX dry_run_trades_archive_status_idx ON public.dry_run_trades_archive USING btree (status);


--
-- Name: grid_isolated_cycles_target_sell_level_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX grid_isolated_cycles_target_sell_level_unique ON public.grid_isolated_cycles USING btree (target_sell_level_id) WHERE (target_sell_level_id IS NOT NULL);


--
-- Name: idx_ama_audit_events_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_audit_events_created ON public.ama_audit_events USING btree (created_at);


--
-- Name: idx_ama_audit_events_cycle; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_audit_events_cycle ON public.ama_audit_events USING btree (cycle_id);


--
-- Name: idx_ama_audit_events_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_audit_events_name ON public.ama_audit_events USING btree (event_name);


--
-- Name: idx_ama_cycles_asset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_cycles_asset ON public.ama_cycles USING btree (asset);


--
-- Name: idx_ama_cycles_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_cycles_pair ON public.ama_cycles USING btree (pair);


--
-- Name: idx_ama_cycles_state; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_cycles_state ON public.ama_cycles USING btree (state);


--
-- Name: idx_ama_fill_events_cycle; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_fill_events_cycle ON public.ama_tranche_fill_events USING btree (cycle_id);


--
-- Name: idx_ama_fill_events_idempotency; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_fill_events_idempotency ON public.ama_tranche_fill_events USING btree (idempotency_key);


--
-- Name: idx_ama_fill_events_tranche; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_fill_events_tranche ON public.ama_tranche_fill_events USING btree (tranche_id);


--
-- Name: idx_ama_hwm_cycle; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_hwm_cycle ON public.ama_hwm_records USING btree (cycle_id);


--
-- Name: idx_ama_hwm_state; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_hwm_state ON public.ama_hwm_records USING btree (state);


--
-- Name: idx_ama_lab_asset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_lab_asset ON public.ama_lab_sessions USING btree (asset);


--
-- Name: idx_ama_lab_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_lab_status ON public.ama_lab_sessions USING btree (status);


--
-- Name: idx_ama_lab_tranches_session; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_lab_tranches_session ON public.ama_lab_tranche_results USING btree (lab_session_id);


--
-- Name: idx_ama_mode_change_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_mode_change_created ON public.ama_mode_change_log USING btree (created_at);


--
-- Name: idx_ama_pre_trade_gates_cycle; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_pre_trade_gates_cycle ON public.ama_pre_trade_gates USING btree (cycle_id);


--
-- Name: idx_ama_pre_trade_gates_passed; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_pre_trade_gates_passed ON public.ama_pre_trade_gates USING btree (passed);


--
-- Name: idx_ama_pre_trade_gates_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_pre_trade_gates_type ON public.ama_pre_trade_gates USING btree (gate_type);


--
-- Name: idx_ama_reconciliation_cycle; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_reconciliation_cycle ON public.ama_reconciliation_log USING btree (cycle_id);


--
-- Name: idx_ama_reconciliation_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_reconciliation_status ON public.ama_reconciliation_log USING btree (status);


--
-- Name: idx_ama_replay_asset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_replay_asset ON public.ama_replay_runs USING btree (asset);


--
-- Name: idx_ama_replay_events_run; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_replay_events_run ON public.ama_replay_events USING btree (replay_run_id);


--
-- Name: idx_ama_replay_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_replay_status ON public.ama_replay_runs USING btree (status);


--
-- Name: idx_ama_restart_recovery_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_restart_recovery_status ON public.ama_restart_recovery USING btree (status);


--
-- Name: idx_ama_shadow_orders_cycle; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_shadow_orders_cycle ON public.ama_shadow_orders USING btree (cycle_id);


--
-- Name: idx_ama_shadow_orders_scenario; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_shadow_orders_scenario ON public.ama_shadow_orders USING btree (scenario_id);


--
-- Name: idx_ama_shadow_orders_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_shadow_orders_status ON public.ama_shadow_orders USING btree (status);


--
-- Name: idx_ama_shadow_reports_scenario; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_shadow_reports_scenario ON public.ama_shadow_reports USING btree (scenario_id);


--
-- Name: idx_ama_shadow_scenarios_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_shadow_scenarios_status ON public.ama_shadow_scenarios USING btree (status);


--
-- Name: idx_ama_state_transitions_cycle; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_state_transitions_cycle ON public.ama_state_transitions USING btree (cycle_id);


--
-- Name: idx_ama_tranche_plans_as_of_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_tranche_plans_as_of_ts ON public.ama_tranche_plans USING btree (as_of_confirmed_close_timestamp);


--
-- Name: idx_ama_tranche_plans_asset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_tranche_plans_asset ON public.ama_tranche_plans USING btree (asset);


--
-- Name: idx_ama_tranche_plans_policy_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_tranche_plans_policy_id ON public.ama_tranche_plans USING btree (policy_id);


--
-- Name: idx_ama_tranches_cycle; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_tranches_cycle ON public.ama_tranches USING btree (cycle_id);


--
-- Name: idx_ama_tranches_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_tranches_status ON public.ama_tranches USING btree (status);


--
-- Name: idx_ama_tranches_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ama_tranches_type ON public.ama_tranches USING btree (type);


--
-- Name: idx_audit_snapshots_entity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_snapshots_entity ON public.audit_trade_snapshots USING btree (entity_type, entity_id, ts DESC);


--
-- Name: idx_audit_snapshots_pair_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_snapshots_pair_ts ON public.audit_trade_snapshots USING btree (pair, ts DESC);


--
-- Name: idx_audit_timeline_entity; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_timeline_entity ON public.audit_timeline_events USING btree (entity_type, entity_id, ts);


--
-- Name: idx_audit_timeline_event_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_timeline_event_type ON public.audit_timeline_events USING btree (event_type);


--
-- Name: idx_audit_timeline_pair_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_timeline_pair_ts ON public.audit_timeline_events USING btree (pair, ts DESC);


--
-- Name: idx_balance_snapshots_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_balance_snapshots_at ON public.exchange_balance_snapshots USING btree (snapshot_at DESC);


--
-- Name: idx_balance_snapshots_exchange; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_balance_snapshots_exchange ON public.exchange_balance_snapshots USING btree (exchange);


--
-- Name: idx_balance_snapshots_strategy; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_balance_snapshots_strategy ON public.exchange_balance_snapshots USING btree (strategy_type);


--
-- Name: idx_bot_events_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bot_events_ts ON public.bot_events USING btree ("timestamp" DESC);


--
-- Name: idx_capital_reservations_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_capital_reservations_pair ON public.strategy_capital_reservations USING btree (pair);


--
-- Name: idx_capital_reservations_strategy; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_capital_reservations_strategy ON public.strategy_capital_reservations USING btree (strategy_type);


--
-- Name: idx_config_change_config_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_config_change_config_id ON public.config_change USING btree (config_id);


--
-- Name: idx_config_change_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_config_change_created_at ON public.config_change USING btree (created_at DESC);


--
-- Name: idx_config_preset_is_default; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_config_preset_is_default ON public.config_preset USING btree (is_default);


--
-- Name: idx_config_preset_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_config_preset_name ON public.config_preset USING btree (name);


--
-- Name: idx_dry_run_trades_archive_batch_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dry_run_trades_archive_batch_id ON public.dry_run_trades_archive USING btree (audit_batch_id);


--
-- Name: idx_dry_run_trades_audit_batch_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dry_run_trades_audit_batch_id ON public.dry_run_trades USING btree (audit_batch_id);


--
-- Name: idx_dry_run_trades_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dry_run_trades_created_at ON public.dry_run_trades USING btree (created_at DESC);


--
-- Name: idx_dry_run_trades_excluded_from_pnl; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dry_run_trades_excluded_from_pnl ON public.dry_run_trades USING btree (excluded_from_pnl) WHERE (excluded_from_pnl = true);


--
-- Name: idx_dry_run_trades_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dry_run_trades_pair ON public.dry_run_trades USING btree (pair);


--
-- Name: idx_dry_run_trades_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dry_run_trades_status ON public.dry_run_trades USING btree (status);


--
-- Name: idx_exit_instr_cycle_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_exit_instr_cycle_id ON public.idca_cycle_exit_instructions USING btree (cycle_id);


--
-- Name: idx_exit_instr_executing_stale; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_exit_instr_executing_stale ON public.idca_cycle_exit_instructions USING btree (executing_started_at) WHERE (status = 'executing'::text);


--
-- Name: idx_exit_instr_price_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_exit_instr_price_pending ON public.idca_cycle_exit_instructions USING btree (trigger_price, trigger_direction) WHERE ((status = 'pending'::text) AND (type = 'price_target'::text));


--
-- Name: idx_exit_instr_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_exit_instr_status ON public.idca_cycle_exit_instructions USING btree (status);


--
-- Name: idx_exit_instr_time_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_exit_instr_time_pending ON public.idca_cycle_exit_instructions USING btree (trigger_time) WHERE ((status = 'pending'::text) AND (type = 'scheduled_time'::text));


--
-- Name: idx_fisco_auto_sync_current_phase; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_auto_sync_current_phase ON public.fisco_auto_sync_jobs USING btree (current_phase);


--
-- Name: idx_fisco_auto_sync_jobs_attempt; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_auto_sync_jobs_attempt ON public.fisco_auto_sync_jobs USING btree (attempt_number);


--
-- Name: idx_fisco_auto_sync_jobs_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_auto_sync_jobs_date ON public.fisco_auto_sync_jobs USING btree (date((scheduled_for AT TIME ZONE 'Europe/Madrid'::text)));


--
-- Name: idx_fisco_auto_sync_jobs_next_retry_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_auto_sync_jobs_next_retry_at ON public.fisco_auto_sync_jobs USING btree (next_retry_at) WHERE (next_retry_at IS NOT NULL);


--
-- Name: idx_fisco_auto_sync_jobs_retry_group_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_auto_sync_jobs_retry_group_id ON public.fisco_auto_sync_jobs USING btree (retry_group_id) WHERE (retry_group_id IS NOT NULL);


--
-- Name: idx_fisco_auto_sync_jobs_scheduled_for; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_auto_sync_jobs_scheduled_for ON public.fisco_auto_sync_jobs USING btree (scheduled_for DESC);


--
-- Name: idx_fisco_auto_sync_jobs_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_auto_sync_jobs_status ON public.fisco_auto_sync_jobs USING btree (status);


--
-- Name: idx_fisco_auto_sync_jobs_unique_pending_day; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_fisco_auto_sync_jobs_unique_pending_day ON public.fisco_auto_sync_jobs USING btree (date((scheduled_for AT TIME ZONE 'Europe/Madrid'::text))) WHERE ((status)::text = ANY ((ARRAY['pending'::character varying, 'running'::character varying])::text[]));


--
-- Name: idx_fisco_auto_sync_running_started; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_auto_sync_running_started ON public.fisco_auto_sync_jobs USING btree (status, started_at) WHERE ((status)::text = 'running'::text);


--
-- Name: idx_fisco_backup_disp_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_backup_disp_id ON public.fisco_backup_disposals USING btree (backup_id);


--
-- Name: idx_fisco_backup_lots_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_backup_lots_id ON public.fisco_backup_lots USING btree (backup_id);


--
-- Name: idx_fisco_backup_ops_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_backup_ops_id ON public.fisco_backup_operations USING btree (backup_id);


--
-- Name: idx_fisco_control_snapshots_year; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_control_snapshots_year ON public.fisco_control_snapshots USING btree (fiscal_year, recorded_at DESC);


--
-- Name: idx_fisco_disposals_sell; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_disposals_sell ON public.fisco_disposals USING btree (sell_operation_id);


--
-- Name: idx_fisco_import_batches_exchange; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_import_batches_exchange ON public.fisco_import_batches USING btree (exchange);


--
-- Name: idx_fisco_import_batches_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_import_batches_status ON public.fisco_import_batches USING btree (status);


--
-- Name: idx_fisco_import_batches_year; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_import_batches_year ON public.fisco_import_batches USING btree (year);


--
-- Name: idx_fisco_import_rows_batch; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_import_rows_batch ON public.fisco_import_rows USING btree (import_batch_id);


--
-- Name: idx_fisco_import_rows_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_import_rows_hash ON public.fisco_import_rows USING btree (hash) WHERE (hash IS NOT NULL);


--
-- Name: idx_fisco_import_rows_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_import_rows_status ON public.fisco_import_rows USING btree (status);


--
-- Name: idx_fisco_lots_asset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_lots_asset ON public.fisco_lots USING btree (asset);


--
-- Name: idx_fisco_lots_open; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_lots_open ON public.fisco_lots USING btree (asset, is_closed) WHERE (NOT is_closed);


--
-- Name: idx_fisco_ob_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_ob_active ON public.fisco_opening_balances USING btree (is_active) WHERE (is_active = true);


--
-- Name: idx_fisco_ob_asset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_ob_asset ON public.fisco_opening_balances USING btree (asset);


--
-- Name: idx_fisco_ob_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_ob_date ON public.fisco_opening_balances USING btree (acquisition_date);


--
-- Name: idx_fisco_ops_asset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_ops_asset ON public.fisco_operations USING btree (asset);


--
-- Name: idx_fisco_ops_exchange; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_ops_exchange ON public.fisco_operations USING btree (exchange);


--
-- Name: idx_fisco_ops_executed; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_ops_executed ON public.fisco_operations USING btree (executed_at);


--
-- Name: idx_fisco_ops_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_ops_type ON public.fisco_operations USING btree (op_type);


--
-- Name: idx_fisco_recon_items_run; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_recon_items_run ON public.fisco_reconciliation_items USING btree (run_id);


--
-- Name: idx_fisco_result_history_year; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_result_history_year ON public.fisco_result_history USING btree (fiscal_year, recorded_at DESC);


--
-- Name: idx_fisco_staging_disp_run; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_staging_disp_run ON public.fisco_staging_disposals USING btree (rebuild_run_id);


--
-- Name: idx_fisco_staging_lots_run; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_staging_lots_run ON public.fisco_staging_lots USING btree (rebuild_run_id);


--
-- Name: idx_fisco_staging_ops_run; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_staging_ops_run ON public.fisco_staging_operations USING btree (rebuild_run_id);


--
-- Name: idx_fisco_stmt_items_asset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_stmt_items_asset ON public.fisco_external_statement_items USING btree (asset, event_at);


--
-- Name: idx_fisco_stmt_items_classification; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_stmt_items_classification ON public.fisco_external_statement_items USING btree (classification);


--
-- Name: idx_fisco_stmt_items_exchange_year; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_stmt_items_exchange_year ON public.fisco_external_statement_items USING btree (exchange, year);


--
-- Name: idx_fisco_stmt_items_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_stmt_items_status ON public.fisco_external_statement_items USING btree (reconciliation_status);


--
-- Name: idx_fisco_stmt_items_taxable; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_stmt_items_taxable ON public.fisco_external_statement_items USING btree (taxable);


--
-- Name: idx_fisco_transfer_links_asset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_transfer_links_asset ON public.fisco_transfer_links USING btree (asset, from_exchange);


--
-- Name: idx_fisco_transfer_links_from_stmt; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_transfer_links_from_stmt ON public.fisco_transfer_links USING btree (from_statement_item_id);


--
-- Name: idx_fisco_transfer_links_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_transfer_links_status ON public.fisco_transfer_links USING btree (status);


--
-- Name: idx_fisco_transfer_links_to_op; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_transfer_links_to_op ON public.fisco_transfer_links USING btree (to_operation_id);


--
-- Name: idx_fisco_v2_audit_event_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_v2_audit_event_type ON public.fisco_v2_audit_log USING btree (event_type);


--
-- Name: idx_fisco_v2_audit_year_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_v2_audit_year_created ON public.fisco_v2_audit_log USING btree (year, created_at DESC);


--
-- Name: idx_fisco_v2_backups_year_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_v2_backups_year_created ON public.fisco_v2_backups USING btree (year, created_at DESC);


--
-- Name: idx_fisco_v2_disposals_asset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_v2_disposals_asset ON public.fisco_v2_disposals USING btree (asset);


--
-- Name: idx_fisco_v2_disposals_op; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_v2_disposals_op ON public.fisco_v2_disposals USING btree (sell_operation_id);


--
-- Name: idx_fisco_v2_fee_events_op; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_v2_fee_events_op ON public.fisco_v2_fee_events USING btree (source_operation_id);


--
-- Name: idx_fisco_v2_lots_asset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_v2_lots_asset ON public.fisco_v2_lots USING btree (asset);


--
-- Name: idx_fisco_v2_lots_op; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fisco_v2_lots_op ON public.fisco_v2_lots USING btree (source_operation_id);


--
-- Name: idx_ft_pair_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ft_pair_type ON public.spot_forward_twin_snapshots USING btree (pair, snapshot_type);


--
-- Name: idx_ft_scan_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ft_scan_id ON public.spot_forward_twin_snapshots USING btree (scan_id);


--
-- Name: idx_ft_scan_regime; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ft_scan_regime ON public.spot_forward_twin_snapshots USING btree ((((data -> 'regime'::text) ->> 'regime'::text)), (((data -> 'regime'::text) ->> 'direction'::text))) WHERE (snapshot_type = 'SCAN'::text);


--
-- Name: idx_ft_timestamp_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ft_timestamp_pair ON public.spot_forward_twin_snapshots USING btree ("timestamp", pair);


--
-- Name: idx_grid_cycles_exit_policy; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_grid_cycles_exit_policy ON public.grid_isolated_cycles USING btree (exit_policy_version) WHERE (exit_policy_version IS NOT NULL);


--
-- Name: idx_grid_cycles_range; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_grid_cycles_range ON public.grid_isolated_cycles USING btree (range_version_id);


--
-- Name: idx_grid_cycles_range_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_grid_cycles_range_status ON public.grid_isolated_cycles USING btree (range_version_id, status);


--
-- Name: idx_grid_cycles_requires_review; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_grid_cycles_requires_review ON public.grid_isolated_cycles USING btree (requires_review) WHERE (requires_review = true);


--
-- Name: idx_grid_cycles_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_grid_cycles_status ON public.grid_isolated_cycles USING btree (status);


--
-- Name: idx_grid_events_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_grid_events_created ON public.grid_isolated_events USING btree (created_at DESC);


--
-- Name: idx_grid_events_range; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_grid_events_range ON public.grid_isolated_events USING btree (range_version_id);


--
-- Name: idx_grid_events_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_grid_events_type ON public.grid_isolated_events USING btree (event_type);


--
-- Name: idx_grid_levels_client_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_grid_levels_client_order ON public.grid_isolated_levels USING btree (client_order_id);


--
-- Name: idx_grid_levels_range; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_grid_levels_range ON public.grid_isolated_levels USING btree (range_version_id);


--
-- Name: idx_grid_levels_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_grid_levels_status ON public.grid_isolated_levels USING btree (status);


--
-- Name: idx_grid_metrics_captured; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_grid_metrics_captured ON public.grid_isolated_metrics_snapshots USING btree (captured_at DESC);


--
-- Name: idx_hybrid_watches_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_hybrid_watches_active ON public.hybrid_reentry_watches USING btree (exchange, pair, status, expires_at);


--
-- Name: idx_hybrid_watches_expires_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_hybrid_watches_expires_at ON public.hybrid_reentry_watches USING btree (expires_at) WHERE ((status)::text = 'active'::text);


--
-- Name: idx_hybrid_watches_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_hybrid_watches_recent ON public.hybrid_reentry_watches USING btree (exchange, pair, created_at) WHERE ((status)::text = 'active'::text);


--
-- Name: idx_idca_asset_configs_ladder_enabled; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_asset_configs_ladder_enabled ON public.institutional_dca_asset_configs USING btree (ladder_atrp_enabled) WHERE (ladder_atrp_enabled = true);


--
-- Name: idx_idca_ctx_snap_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_ctx_snap_created_at ON public.idca_price_context_snapshots USING btree (created_at);


--
-- Name: idx_idca_ctx_snap_pair_bucket_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_ctx_snap_pair_bucket_date ON public.idca_price_context_snapshots USING btree (pair, bucket, snapshot_date DESC);


--
-- Name: idx_idca_ctx_static_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_ctx_static_pair ON public.idca_price_context_static USING btree (pair);


--
-- Name: idx_idca_cycles_pair_mode_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_cycles_pair_mode_status ON public.institutional_dca_cycles USING btree (pair, mode, status);


--
-- Name: idx_idca_cycles_reconciliation_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_cycles_reconciliation_status ON public.institutional_dca_cycles USING btree (reconciliation_status) WHERE (reconciliation_status IS NOT NULL);


--
-- Name: idx_idca_events_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_events_created ON public.institutional_dca_events USING btree (created_at);


--
-- Name: idx_idca_events_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_events_type ON public.institutional_dca_events USING btree (event_type);


--
-- Name: idx_idca_grid_legs_cycle_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_grid_legs_cycle_id ON public.idca_grid_legs USING btree (cycle_id);


--
-- Name: idx_idca_grid_legs_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_grid_legs_pair ON public.idca_grid_legs USING btree (pair);


--
-- Name: idx_idca_grid_legs_pair_cycle; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_grid_legs_pair_cycle ON public.idca_grid_legs USING btree (pair, cycle_id, leg_index);


--
-- Name: idx_idca_grid_legs_plan_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_grid_legs_plan_id ON public.idca_grid_legs USING btree (grid_plan_id);


--
-- Name: idx_idca_grid_legs_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_grid_legs_status ON public.idca_grid_legs USING btree (status);


--
-- Name: idx_idca_grid_legs_status_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_grid_legs_status_pair ON public.idca_grid_legs USING btree (status, pair);


--
-- Name: idx_idca_hybrid_events_cycle_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_hybrid_events_cycle_id ON public.idca_hybrid_events USING btree (cycle_id);


--
-- Name: idx_idca_hybrid_events_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_hybrid_events_pair ON public.idca_hybrid_events USING btree (pair);


--
-- Name: idx_idca_hybrid_events_pair_cycle_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_hybrid_events_pair_cycle_ts ON public.idca_hybrid_events USING btree (pair, cycle_id, ts DESC);


--
-- Name: idx_idca_hybrid_events_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_hybrid_events_ts ON public.idca_hybrid_events USING btree (ts DESC);


--
-- Name: idx_idca_hybrid_events_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_hybrid_events_type ON public.idca_hybrid_events USING btree (event_type);


--
-- Name: idx_idca_hybrid_state_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_hybrid_state_pair ON public.idca_hybrid_state USING btree (pair);


--
-- Name: idx_idca_hybrid_state_regime; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_hybrid_state_regime ON public.idca_hybrid_state USING btree (regime);


--
-- Name: idx_idca_hybrid_state_updated_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_hybrid_state_updated_at ON public.idca_hybrid_state USING btree (updated_at DESC);


--
-- Name: idx_idca_ohlcv_pair_tf_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_ohlcv_pair_tf_ts ON public.institutional_dca_ohlcv_cache USING btree (pair, timeframe, ts);


--
-- Name: idx_idca_orders_cycle_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_orders_cycle_id ON public.institutional_dca_orders USING btree (cycle_id);


--
-- Name: idx_idca_orders_execution_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_orders_execution_status ON public.institutional_dca_orders USING btree (execution_status);


--
-- Name: idx_idca_orders_idempotency; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_orders_idempotency ON public.institutional_dca_orders USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: idx_idca_orders_pair_mode; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_orders_pair_mode ON public.institutional_dca_orders USING btree (pair, mode);


--
-- Name: idx_idca_tb_state_pair_mode; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_idca_tb_state_pair_mode ON public.idca_trailing_buy_telegram_state USING btree (pair, mode);


--
-- Name: idx_institutional_dca_orders_fee_asset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_institutional_dca_orders_fee_asset ON public.institutional_dca_orders USING btree (fee_asset);


--
-- Name: idx_market_candles_fetched; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_market_candles_fetched ON public.market_candles USING btree (pair, timeframe, fetched_at DESC);


--
-- Name: idx_market_candles_open; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_market_candles_open ON public.market_candles USING btree (is_closed) WHERE (is_closed = false);


--
-- Name: idx_market_candles_pair_tf_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_market_candles_pair_tf_time ON public.market_candles USING btree (pair, timeframe, open_time DESC);


--
-- Name: idx_market_candles_timeframe; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_market_candles_timeframe ON public.market_candles USING btree (timeframe, open_time DESC);


--
-- Name: idx_market_data_pair_timestamp; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_market_data_pair_timestamp ON public.market_data USING btree (pair, "timestamp" DESC);


--
-- Name: idx_master_backups_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_master_backups_created_at ON public.master_backups USING btree (created_at DESC);


--
-- Name: idx_master_backups_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_master_backups_name ON public.master_backups USING btree (name);


--
-- Name: idx_master_backups_priority; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_master_backups_priority ON public.master_backups USING btree (priority DESC);


--
-- Name: idx_mme_pair_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mme_pair_ts ON public.market_metrics_evaluations USING btree (pair, ts DESC);


--
-- Name: idx_mme_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mme_ts ON public.market_metrics_evaluations USING btree (ts DESC);


--
-- Name: idx_mms_metric_asset_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mms_metric_asset_ts ON public.market_metrics_snapshots USING btree (metric, asset, ts_ingested DESC);


--
-- Name: idx_mms_source_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_mms_source_ts ON public.market_metrics_snapshots USING btree (source, ts_ingested DESC);


--
-- Name: idx_notifications_sent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_notifications_sent ON public.notifications USING btree (sent);


--
-- Name: idx_open_positions_client_order_id; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_open_positions_client_order_id ON public.open_positions USING btree (client_order_id) WHERE (client_order_id IS NOT NULL);


--
-- Name: idx_open_positions_engine_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_open_positions_engine_owner ON public.open_positions USING btree (engine_owner);


--
-- Name: idx_open_positions_exchange; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_open_positions_exchange ON public.open_positions USING btree (exchange);


--
-- Name: idx_open_positions_execution_mode; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_open_positions_execution_mode ON public.open_positions USING btree (execution_mode);


--
-- Name: idx_open_positions_lot_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_open_positions_lot_id ON public.open_positions USING btree (lot_id);


--
-- Name: idx_open_positions_order_intent_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_open_positions_order_intent_id ON public.open_positions USING btree (order_intent_id) WHERE (order_intent_id IS NOT NULL);


--
-- Name: idx_open_positions_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_open_positions_pair ON public.open_positions USING btree (pair);


--
-- Name: idx_open_positions_policy_version; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_open_positions_policy_version ON public.open_positions USING btree (policy_version);


--
-- Name: idx_open_positions_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_open_positions_status ON public.open_positions USING btree (status);


--
-- Name: idx_open_positions_venue_order_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_open_positions_venue_order_id ON public.open_positions USING btree (venue_order_id) WHERE (venue_order_id IS NOT NULL);


--
-- Name: idx_order_intents_client_order_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_intents_client_order_id ON public.order_intents USING btree (client_order_id);


--
-- Name: idx_order_intents_engine_owner_policy; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_intents_engine_owner_policy ON public.order_intents USING btree (engine_owner, policy_version, execution_mode, status);


--
-- Name: idx_order_intents_exchange_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_intents_exchange_status ON public.order_intents USING btree (exchange, status);


--
-- Name: idx_order_intents_hybrid_guard_watch_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_intents_hybrid_guard_watch_id ON public.order_intents USING btree (hybrid_guard_watch_id);


--
-- Name: idx_order_intents_internal_intent_id_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_order_intents_internal_intent_id_unique ON public.order_intents USING btree (internal_intent_id) WHERE (internal_intent_id IS NOT NULL);


--
-- Name: idx_order_intents_reconcile_provenance; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_intents_reconcile_provenance ON public.order_intents USING btree (status, execution_mode, engine_owner, policy_version) WHERE ((status = ANY (ARRAY['pending'::text, 'accepted'::text, 'uncertain'::text])) AND (engine_owner IS NOT NULL));


--
-- Name: idx_order_intents_reserved_quote; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_intents_reserved_quote ON public.order_intents USING btree (internal_intent_id, reserved_quote_usd) WHERE (reserved_quote_usd IS NOT NULL);


--
-- Name: idx_order_intents_status_provenance; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_intents_status_provenance ON public.order_intents USING btree (status, engine_owner, execution_mode) WHERE (engine_owner IS NOT NULL);


--
-- Name: idx_order_intents_uncertain_provenance; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_intents_uncertain_provenance ON public.order_intents USING btree (status, engine_owner, policy_version) WHERE ((status = 'uncertain'::text) AND (engine_owner IS NOT NULL));


--
-- Name: idx_portfolio_attr_exchange_asset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portfolio_attr_exchange_asset ON public.portfolio_inventory_attribution USING btree (exchange, asset);


--
-- Name: idx_portfolio_attr_mode; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portfolio_attr_mode ON public.portfolio_inventory_attribution USING btree (mode);


--
-- Name: idx_portfolio_attr_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portfolio_attr_status ON public.portfolio_inventory_attribution USING btree (status);


--
-- Name: idx_portfolio_ledger_asset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portfolio_ledger_asset ON public.portfolio_ledger_entries USING btree (asset);


--
-- Name: idx_portfolio_ledger_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portfolio_ledger_created ON public.portfolio_ledger_entries USING btree (created_at);


--
-- Name: idx_portfolio_ledger_mode; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portfolio_ledger_mode ON public.portfolio_ledger_entries USING btree (mode);


--
-- Name: idx_portfolio_locks_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portfolio_locks_key ON public.portfolio_order_locks USING btree (lock_key);


--
-- Name: idx_portfolio_locks_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portfolio_locks_status ON public.portfolio_order_locks USING btree (status);


--
-- Name: idx_portfolio_recon_asset; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portfolio_recon_asset ON public.portfolio_reconciliation_runs USING btree (asset);


--
-- Name: idx_portfolio_recon_exchange; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portfolio_recon_exchange ON public.portfolio_reconciliation_runs USING btree (exchange);


--
-- Name: idx_portfolio_recon_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portfolio_recon_status ON public.portfolio_reconciliation_runs USING btree (status);


--
-- Name: idx_portfolio_resv_expires; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portfolio_resv_expires ON public.portfolio_reservations USING btree (expires_at);


--
-- Name: idx_portfolio_resv_mode; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portfolio_resv_mode ON public.portfolio_reservations USING btree (mode);


--
-- Name: idx_portfolio_resv_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portfolio_resv_status ON public.portfolio_reservations USING btree (status);


--
-- Name: idx_portfolio_snapshots_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_portfolio_snapshots_ts ON public.portfolio_snapshots USING btree ("timestamp" DESC);


--
-- Name: idx_server_logs_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_server_logs_ts ON public.server_logs USING btree ("timestamp" DESC);


--
-- Name: idx_smart_exit_state_pair_position; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_smart_exit_state_pair_position ON public.smart_exit_state USING btree (pair, position_id);


--
-- Name: idx_smart_exit_state_updated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_smart_exit_state_updated ON public.smart_exit_state USING btree (updated_at);


--
-- Name: idx_sp_mode; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sp_mode ON public.strategy_profiles USING btree (mode);


--
-- Name: idx_sp_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sp_pair ON public.strategy_profiles USING btree (pair) WHERE (pair IS NOT NULL);


--
-- Name: idx_sp_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sp_type ON public.strategy_profiles USING btree (strategy_type);


--
-- Name: idx_spot_ai_advisory_logs_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_spot_ai_advisory_logs_pair ON public.spot_ai_advisory_logs USING btree (pair);


--
-- Name: idx_spot_ai_advisory_logs_scan_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_spot_ai_advisory_logs_scan_id ON public.spot_ai_advisory_logs USING btree (scan_id);


--
-- Name: idx_spot_ai_advisory_logs_timestamp; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_spot_ai_advisory_logs_timestamp ON public.spot_ai_advisory_logs USING btree ("timestamp" DESC);


--
-- Name: idx_spot_ai_ft_giveback_ft_schema; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_spot_ai_ft_giveback_ft_schema ON public.spot_ai_forward_giveback_samples USING btree (forward_twin_schema_version);


--
-- Name: idx_spot_ai_ft_giveback_has_label; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_spot_ai_ft_giveback_has_label ON public.spot_ai_forward_giveback_samples USING btree (has_label);


--
-- Name: idx_spot_ai_ft_giveback_lot; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_spot_ai_ft_giveback_lot ON public.spot_ai_forward_giveback_samples USING btree (lot_id);


--
-- Name: idx_spot_ai_ft_giveback_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_spot_ai_ft_giveback_pair ON public.spot_ai_forward_giveback_samples USING btree (pair);


--
-- Name: idx_spot_ai_ft_giveback_schema; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_spot_ai_ft_giveback_schema ON public.spot_ai_forward_giveback_samples USING btree (feature_schema_version);


--
-- Name: idx_spot_ai_ft_giveback_timestamp; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_spot_ai_ft_giveback_timestamp ON public.spot_ai_forward_giveback_samples USING btree ("timestamp" DESC);


--
-- Name: idx_spot_ai_ft_trades_entry_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_spot_ai_ft_trades_entry_time ON public.spot_ai_forward_training_trades USING btree (entry_time DESC);


--
-- Name: idx_spot_ai_ft_trades_ft_schema; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_spot_ai_ft_trades_ft_schema ON public.spot_ai_forward_training_trades USING btree (forward_twin_schema_version);


--
-- Name: idx_spot_ai_ft_trades_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_spot_ai_ft_trades_pair ON public.spot_ai_forward_training_trades USING btree (pair);


--
-- Name: idx_spot_ai_ft_trades_schema; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_spot_ai_ft_trades_schema ON public.spot_ai_forward_training_trades USING btree (feature_schema_version);


--
-- Name: idx_spot_ai_ft_trades_trainable; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_spot_ai_ft_trades_trainable ON public.spot_ai_forward_training_trades USING btree (is_trainable) WHERE (is_trainable = true);


--
-- Name: idx_spot_ai_model_registry_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_spot_ai_model_registry_name ON public.spot_ai_model_registry USING btree (model_name);


--
-- Name: idx_spot_ai_model_registry_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_spot_ai_model_registry_status ON public.spot_ai_model_registry USING btree (status);


--
-- Name: idx_telegram_alert_dedupe_fingerprint; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_alert_dedupe_fingerprint ON public.telegram_alert_dedupe USING btree (fingerprint);


--
-- Name: idx_telegram_alert_dedupe_last_sent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_alert_dedupe_last_sent ON public.telegram_alert_dedupe USING btree (last_sent_at);


--
-- Name: idx_telegram_alert_dedupe_module_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_alert_dedupe_module_pair ON public.telegram_alert_dedupe USING btree (module, pair);


--
-- Name: idx_telegram_alert_events_chat_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_alert_events_chat_id ON public.telegram_alert_events USING btree (chat_id);


--
-- Name: idx_telegram_alert_events_dedupe_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_alert_events_dedupe_key ON public.telegram_alert_events USING btree (dedupe_key);


--
-- Name: idx_telegram_alert_events_source_module; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_alert_events_source_module ON public.telegram_alert_events USING btree (source_module);


--
-- Name: idx_telegram_alert_events_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_alert_events_status ON public.telegram_alert_events USING btree (status);


--
-- Name: idx_telegram_alert_events_timestamp; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_alert_events_timestamp ON public.telegram_alert_events USING btree ("timestamp" DESC);


--
-- Name: idx_telegram_alert_rules_alert_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_alert_rules_alert_type ON public.telegram_alert_rules USING btree (alert_type);


--
-- Name: idx_telegram_alert_rules_chat_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_alert_rules_chat_id ON public.telegram_alert_rules USING btree (chat_id);


--
-- Name: idx_telegram_alert_rules_mode; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_alert_rules_mode ON public.telegram_alert_rules USING btree (mode);


--
-- Name: idx_telegram_alert_rules_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_telegram_alert_rules_unique ON public.telegram_alert_rules USING btree (chat_id, mode, alert_type);


--
-- Name: idx_telegram_bot_tokens_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_bot_tokens_active ON public.telegram_bot_tokens USING btree (is_active) WHERE (deleted_at IS NULL);


--
-- Name: idx_telegram_bot_tokens_default; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_bot_tokens_default ON public.telegram_bot_tokens USING btree (is_default) WHERE (deleted_at IS NULL);


--
-- Name: idx_telegram_bot_tokens_env; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_bot_tokens_env ON public.telegram_bot_tokens USING btree (environment) WHERE (deleted_at IS NULL);


--
-- Name: idx_telegram_bot_tokens_unique_default; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_telegram_bot_tokens_unique_default ON public.telegram_bot_tokens USING btree (environment) WHERE ((is_default = true) AND (is_active = true) AND (deleted_at IS NULL));


--
-- Name: idx_telegram_chats_token_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_chats_token_id ON public.telegram_chats USING btree (token_id) WHERE (token_id IS NOT NULL);


--
-- Name: idx_telegram_command_log_chat_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_command_log_chat_id ON public.telegram_command_log USING btree (chat_id);


--
-- Name: idx_telegram_command_log_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_command_log_status ON public.telegram_command_log USING btree (status);


--
-- Name: idx_telegram_command_log_timestamp; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_telegram_command_log_timestamp ON public.telegram_command_log USING btree ("timestamp" DESC);


--
-- Name: idx_tp_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tp_pair ON public.tuning_proposals USING btree (pair) WHERE (pair IS NOT NULL);


--
-- Name: idx_tp_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tp_status ON public.tuning_proposals USING btree (status);


--
-- Name: idx_tp_strategy_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tp_strategy_type ON public.tuning_proposals USING btree (strategy_type);


--
-- Name: idx_trade_metrics_cleanup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trade_metrics_cleanup ON public.trade_metrics USING btree (sampled_at, source_mode);


--
-- Name: idx_trade_metrics_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trade_metrics_pair ON public.trade_metrics USING btree (pair);


--
-- Name: idx_trade_metrics_sampled; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trade_metrics_sampled ON public.trade_metrics USING btree (sampled_at);


--
-- Name: idx_trade_metrics_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trade_metrics_source ON public.trade_metrics USING btree (source_trade_id, source_mode);


--
-- Name: idx_trades_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trades_created_at ON public.trades USING btree (created_at DESC);


--
-- Name: idx_trades_engine_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trades_engine_owner ON public.trades USING btree (engine_owner);


--
-- Name: idx_trades_exchange_origin_executed_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trades_exchange_origin_executed_at ON public.trades USING btree (exchange, origin, executed_at);


--
-- Name: idx_trades_executed_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trades_executed_at ON public.trades USING btree (executed_at DESC);


--
-- Name: idx_trades_executed_by_bot; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trades_executed_by_bot ON public.trades USING btree (executed_by_bot) WHERE (executed_by_bot = true);


--
-- Name: idx_trades_execution_mode; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trades_execution_mode ON public.trades USING btree (execution_mode);


--
-- Name: idx_trades_lot_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trades_lot_id ON public.trades USING btree (lot_id);


--
-- Name: idx_trades_origin_executed_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trades_origin_executed_at ON public.trades USING btree (origin, executed_at);


--
-- Name: idx_trades_policy_version; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trades_policy_version ON public.trades USING btree (policy_version);


--
-- Name: idx_trades_position_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trades_position_id ON public.trades USING btree (position_id) WHERE (position_id IS NOT NULL);


--
-- Name: idx_trading_config_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trading_config_created_at ON public.trading_config USING btree (created_at DESC);


--
-- Name: idx_trading_config_is_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_trading_config_is_active ON public.trading_config USING btree (is_active);


--
-- Name: idx_ts_entry_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ts_entry_ts ON public.trade_snapshots USING btree (entry_ts_utc) WHERE (entry_ts_utc IS NOT NULL);


--
-- Name: idx_ts_exit_reason; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ts_exit_reason ON public.trade_snapshots USING btree (exit_reason) WHERE (exit_reason IS NOT NULL);


--
-- Name: idx_ts_pair; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ts_pair ON public.trade_snapshots USING btree (pair);


--
-- Name: idx_ts_regime; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ts_regime ON public.trade_snapshots USING btree (regime) WHERE (regime IS NOT NULL);


--
-- Name: idx_ts_snapshot_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ts_snapshot_type ON public.trade_snapshots USING btree (snapshot_type);


--
-- Name: idx_ts_source_mode; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ts_source_mode ON public.trade_snapshots USING btree (source_mode, strategy_type);


--
-- Name: idx_tt_exit_reason; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tt_exit_reason ON public.training_trades USING btree (exit_reason) WHERE (exit_reason IS NOT NULL);


--
-- Name: idx_tt_regime; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tt_regime ON public.training_trades USING btree (regime) WHERE (regime IS NOT NULL);


--
-- Name: idx_tt_source_mode; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tt_source_mode ON public.training_trades USING btree (source_mode);


--
-- Name: idx_tt_was_time_stop; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tt_was_time_stop ON public.training_trades USING btree (was_time_stop) WHERE (was_time_stop = true);


--
-- Name: trade_snapshots_edc_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX trade_snapshots_edc_idx ON public.trade_snapshots USING gin (effective_decision_context_json jsonb_path_ops);


--
-- Name: uq_idca_exit_instruction_active; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_idca_exit_instruction_active ON public.idca_cycle_exit_instructions USING btree (cycle_id) WHERE (status = ANY (ARRAY['pending'::text, 'executing'::text, 'failed_requires_review'::text]));


--
-- Name: uq_sp_active_profile; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_sp_active_profile ON public.strategy_profiles USING btree (strategy_type, COALESCE(pair, '__all__'::text)) WHERE ((is_active = true) AND (mode = 'ACTIVE'::text));


--
-- Name: uq_trade_snapshot_event; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_trade_snapshot_event ON public.trade_snapshots USING btree (source_trade_id, source_mode, snapshot_type);


--
-- Name: market_candles trg_market_candles_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_market_candles_updated_at BEFORE UPDATE ON public.market_candles FOR EACH ROW EXECUTE FUNCTION public.update_market_candles_updated_at();


--
-- Name: fisco_auto_sync_jobs trigger_update_fisco_auto_sync_jobs_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trigger_update_fisco_auto_sync_jobs_updated_at BEFORE UPDATE ON public.fisco_auto_sync_jobs FOR EACH ROW EXECUTE FUNCTION public.update_fisco_auto_sync_jobs_updated_at();


--
-- Name: smart_exit_state trigger_update_smart_exit_state_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trigger_update_smart_exit_state_updated_at BEFORE UPDATE ON public.smart_exit_state FOR EACH ROW EXECUTE FUNCTION public.update_smart_exit_state_updated_at();


--
-- Name: telegram_alert_dedupe trigger_update_telegram_alert_dedupe_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trigger_update_telegram_alert_dedupe_updated_at BEFORE UPDATE ON public.telegram_alert_dedupe FOR EACH ROW EXECUTE FUNCTION public.update_telegram_alert_dedupe_updated_at();


--
-- Name: telegram_alert_rules trigger_update_telegram_alert_rules_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trigger_update_telegram_alert_rules_updated_at BEFORE UPDATE ON public.telegram_alert_rules FOR EACH ROW EXECUTE FUNCTION public.update_telegram_alert_rules_updated_at();


--
-- Name: telegram_bot_tokens trigger_update_telegram_bot_tokens_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trigger_update_telegram_bot_tokens_updated_at BEFORE UPDATE ON public.telegram_bot_tokens FOR EACH ROW EXECUTE FUNCTION public.update_telegram_bot_tokens_updated_at();


--
-- Name: config_preset update_config_preset_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_config_preset_updated_at BEFORE UPDATE ON public.config_preset FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: trading_config update_trading_config_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_trading_config_updated_at BEFORE UPDATE ON public.trading_config FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: fisco_auto_sync_jobs fisco_auto_sync_jobs_parent_job_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_auto_sync_jobs
    ADD CONSTRAINT fisco_auto_sync_jobs_parent_job_id_fkey FOREIGN KEY (parent_job_id) REFERENCES public.fisco_auto_sync_jobs(id);


--
-- Name: fisco_disposals fisco_disposals_lot_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_disposals
    ADD CONSTRAINT fisco_disposals_lot_id_fkey FOREIGN KEY (lot_id) REFERENCES public.fisco_lots(id);


--
-- Name: fisco_disposals fisco_disposals_sell_operation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_disposals
    ADD CONSTRAINT fisco_disposals_sell_operation_id_fkey FOREIGN KEY (sell_operation_id) REFERENCES public.fisco_operations(id);


--
-- Name: fisco_external_statement_items fisco_external_statement_items_matched_operation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_external_statement_items
    ADD CONSTRAINT fisco_external_statement_items_matched_operation_id_fkey FOREIGN KEY (matched_operation_id) REFERENCES public.fisco_operations(id);


--
-- Name: fisco_lots fisco_lots_operation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_lots
    ADD CONSTRAINT fisco_lots_operation_id_fkey FOREIGN KEY (operation_id) REFERENCES public.fisco_operations(id);


--
-- Name: fisco_reconciliation_items fisco_reconciliation_items_run_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_reconciliation_items
    ADD CONSTRAINT fisco_reconciliation_items_run_id_fkey FOREIGN KEY (run_id) REFERENCES public.fisco_reconciliation_runs(id);


--
-- Name: fisco_reconciliation_runs fisco_reconciliation_runs_rebuild_run_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_reconciliation_runs
    ADD CONSTRAINT fisco_reconciliation_runs_rebuild_run_id_fkey FOREIGN KEY (rebuild_run_id) REFERENCES public.fisco_rebuild_runs(id);


--
-- Name: fisco_result_history fisco_result_history_run_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_result_history
    ADD CONSTRAINT fisco_result_history_run_id_fkey FOREIGN KEY (run_id) REFERENCES public.fisco_rebuild_runs(id);


--
-- Name: fisco_transfer_links fisco_transfer_links_from_operation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_transfer_links
    ADD CONSTRAINT fisco_transfer_links_from_operation_id_fkey FOREIGN KEY (from_operation_id) REFERENCES public.fisco_operations(id);


--
-- Name: fisco_transfer_links fisco_transfer_links_from_statement_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_transfer_links
    ADD CONSTRAINT fisco_transfer_links_from_statement_item_id_fkey FOREIGN KEY (from_statement_item_id) REFERENCES public.fisco_external_statement_items(id);


--
-- Name: fisco_transfer_links fisco_transfer_links_to_operation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_transfer_links
    ADD CONSTRAINT fisco_transfer_links_to_operation_id_fkey FOREIGN KEY (to_operation_id) REFERENCES public.fisco_operations(id);


--
-- Name: ama_audit_events fk_ama_audit_cycle; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_audit_events
    ADD CONSTRAINT fk_ama_audit_cycle FOREIGN KEY (cycle_id) REFERENCES public.ama_cycles(cycle_id) ON DELETE RESTRICT;


--
-- Name: ama_audit_events fk_ama_audit_mandate; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_audit_events
    ADD CONSTRAINT fk_ama_audit_mandate FOREIGN KEY (mandate_id) REFERENCES public.ama_user_mandates(mandate_id) ON DELETE RESTRICT;


--
-- Name: ama_audit_events fk_ama_audit_policy; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_audit_events
    ADD CONSTRAINT fk_ama_audit_policy FOREIGN KEY (policy_id) REFERENCES public.ama_resolved_policies(policy_id) ON DELETE RESTRICT;


--
-- Name: ama_audit_events fk_ama_audit_tranche; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_audit_events
    ADD CONSTRAINT fk_ama_audit_tranche FOREIGN KEY (tranche_id) REFERENCES public.ama_tranches(tranche_id) ON DELETE RESTRICT;


--
-- Name: ama_cooldown_state fk_ama_cooldown_cycle; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_cooldown_state
    ADD CONSTRAINT fk_ama_cooldown_cycle FOREIGN KEY (cycle_id) REFERENCES public.ama_cycles(cycle_id) ON DELETE RESTRICT;


--
-- Name: ama_cycles fk_ama_cycles_active_policy; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_cycles
    ADD CONSTRAINT fk_ama_cycles_active_policy FOREIGN KEY (active_policy_id) REFERENCES public.ama_resolved_policies(policy_id) ON DELETE RESTRICT;


--
-- Name: ama_tranche_fill_events fk_ama_fill_events_cycle; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranche_fill_events
    ADD CONSTRAINT fk_ama_fill_events_cycle FOREIGN KEY (cycle_id) REFERENCES public.ama_cycles(cycle_id) ON DELETE RESTRICT;


--
-- Name: ama_tranche_fill_events fk_ama_fill_events_policy; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranche_fill_events
    ADD CONSTRAINT fk_ama_fill_events_policy FOREIGN KEY (policy_id) REFERENCES public.ama_resolved_policies(policy_id) ON DELETE RESTRICT;


--
-- Name: ama_tranche_fill_events fk_ama_fill_events_tranche; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranche_fill_events
    ADD CONSTRAINT fk_ama_fill_events_tranche FOREIGN KEY (tranche_id) REFERENCES public.ama_tranches(tranche_id) ON DELETE RESTRICT;


--
-- Name: ama_hwm_records fk_ama_hwm_cycle; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_hwm_records
    ADD CONSTRAINT fk_ama_hwm_cycle FOREIGN KEY (cycle_id) REFERENCES public.ama_cycles(cycle_id) ON DELETE RESTRICT;


--
-- Name: ama_lab_tranche_results fk_ama_lab_tranches_session; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_lab_tranche_results
    ADD CONSTRAINT fk_ama_lab_tranches_session FOREIGN KEY (lab_session_id) REFERENCES public.ama_lab_sessions(lab_session_id) ON DELETE RESTRICT;


--
-- Name: ama_tranche_plans fk_ama_plans_cycle; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranche_plans
    ADD CONSTRAINT fk_ama_plans_cycle FOREIGN KEY (cycle_id) REFERENCES public.ama_cycles(cycle_id) ON DELETE RESTRICT;


--
-- Name: ama_tranche_plans fk_ama_plans_policy; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranche_plans
    ADD CONSTRAINT fk_ama_plans_policy FOREIGN KEY (policy_id) REFERENCES public.ama_resolved_policies(policy_id) ON DELETE RESTRICT;


--
-- Name: ama_resolved_policies fk_ama_policies_mandate; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_resolved_policies
    ADD CONSTRAINT fk_ama_policies_mandate FOREIGN KEY (mandate_id) REFERENCES public.ama_user_mandates(mandate_id) ON DELETE RESTRICT;


--
-- Name: ama_pre_trade_gates fk_ama_pre_trade_gates_cycle; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_pre_trade_gates
    ADD CONSTRAINT fk_ama_pre_trade_gates_cycle FOREIGN KEY (cycle_id) REFERENCES public.ama_cycles(cycle_id) ON DELETE RESTRICT;


--
-- Name: ama_pre_trade_gates fk_ama_pre_trade_gates_tranche; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_pre_trade_gates
    ADD CONSTRAINT fk_ama_pre_trade_gates_tranche FOREIGN KEY (tranche_id) REFERENCES public.ama_tranches(tranche_id) ON DELETE RESTRICT;


--
-- Name: ama_replay_events fk_ama_replay_events_run; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_replay_events
    ADD CONSTRAINT fk_ama_replay_events_run FOREIGN KEY (replay_run_id) REFERENCES public.ama_replay_runs(replay_run_id) ON DELETE RESTRICT;


--
-- Name: ama_shadow_orders fk_ama_shadow_orders_cycle; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_shadow_orders
    ADD CONSTRAINT fk_ama_shadow_orders_cycle FOREIGN KEY (cycle_id) REFERENCES public.ama_cycles(cycle_id) ON DELETE RESTRICT;


--
-- Name: ama_shadow_orders fk_ama_shadow_orders_tranche; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_shadow_orders
    ADD CONSTRAINT fk_ama_shadow_orders_tranche FOREIGN KEY (tranche_id) REFERENCES public.ama_tranches(tranche_id) ON DELETE RESTRICT;


--
-- Name: ama_tranches fk_ama_tranches_cycle; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranches
    ADD CONSTRAINT fk_ama_tranches_cycle FOREIGN KEY (cycle_id) REFERENCES public.ama_cycles(cycle_id) ON DELETE RESTRICT;


--
-- Name: ama_tranches fk_ama_tranches_plan; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_tranches
    ADD CONSTRAINT fk_ama_tranches_plan FOREIGN KEY (plan_id) REFERENCES public.ama_tranche_plans(plan_id) ON DELETE RESTRICT;


--
-- Name: ama_state_transitions fk_ama_transitions_cycle; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ama_state_transitions
    ADD CONSTRAINT fk_ama_transitions_cycle FOREIGN KEY (cycle_id) REFERENCES public.ama_cycles(cycle_id) ON DELETE RESTRICT;


--
-- Name: fisco_import_rows fk_import_rows_batch; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_import_rows
    ADD CONSTRAINT fk_import_rows_batch FOREIGN KEY (import_batch_id) REFERENCES public.fisco_import_batches(import_batch_id) ON DELETE CASCADE;


--
-- Name: portfolio_ledger_entries fk_portfolio_ledger_cycle; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_ledger_entries
    ADD CONSTRAINT fk_portfolio_ledger_cycle FOREIGN KEY (cycle_id) REFERENCES public.ama_cycles(cycle_id) ON DELETE RESTRICT;


--
-- Name: portfolio_ledger_entries fk_portfolio_ledger_tranche; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.portfolio_ledger_entries
    ADD CONSTRAINT fk_portfolio_ledger_tranche FOREIGN KEY (tranche_id) REFERENCES public.ama_tranches(tranche_id) ON DELETE RESTRICT;


--
-- Name: fisco_external_statement_items fk_stmt_item_transfer_link; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fisco_external_statement_items
    ADD CONSTRAINT fk_stmt_item_transfer_link FOREIGN KEY (matched_transfer_link_id) REFERENCES public.fisco_transfer_links(id);


--
-- Name: grid_isolated_cycles grid_isolated_cycles_buy_level_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_cycles
    ADD CONSTRAINT grid_isolated_cycles_buy_level_id_fkey FOREIGN KEY (buy_level_id) REFERENCES public.grid_isolated_levels(id);


--
-- Name: grid_isolated_cycles grid_isolated_cycles_range_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_cycles
    ADD CONSTRAINT grid_isolated_cycles_range_version_id_fkey FOREIGN KEY (range_version_id) REFERENCES public.grid_range_versions(id);


--
-- Name: grid_isolated_cycles grid_isolated_cycles_sell_level_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_cycles
    ADD CONSTRAINT grid_isolated_cycles_sell_level_id_fkey FOREIGN KEY (sell_level_id) REFERENCES public.grid_isolated_levels(id);


--
-- Name: grid_isolated_cycles grid_isolated_cycles_target_rung_level_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_cycles
    ADD CONSTRAINT grid_isolated_cycles_target_rung_level_id_fkey FOREIGN KEY (target_rung_level_id) REFERENCES public.grid_isolated_levels(id);


--
-- Name: grid_isolated_cycles grid_isolated_cycles_target_sell_level_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_cycles
    ADD CONSTRAINT grid_isolated_cycles_target_sell_level_id_fkey FOREIGN KEY (target_sell_level_id) REFERENCES public.grid_isolated_levels(id);


--
-- Name: grid_isolated_levels grid_isolated_levels_range_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grid_isolated_levels
    ADD CONSTRAINT grid_isolated_levels_range_version_id_fkey FOREIGN KEY (range_version_id) REFERENCES public.grid_range_versions(id);


--
-- Name: idca_cycle_exit_instructions idca_cycle_exit_instructions_cycle_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_cycle_exit_instructions
    ADD CONSTRAINT idca_cycle_exit_instructions_cycle_id_fkey FOREIGN KEY (cycle_id) REFERENCES public.institutional_dca_cycles(id) ON DELETE CASCADE;


--
-- Name: idca_cycle_observations idca_cycle_observations_cycle_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.idca_cycle_observations
    ADD CONSTRAINT idca_cycle_observations_cycle_id_fkey FOREIGN KEY (cycle_id) REFERENCES public.institutional_dca_cycles(id);


--
-- Name: strategy_profiles strategy_profiles_parent_profile_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.strategy_profiles
    ADD CONSTRAINT strategy_profiles_parent_profile_id_fkey FOREIGN KEY (parent_profile_id) REFERENCES public.strategy_profiles(id);


--
-- Name: strategy_profiles strategy_profiles_rollback_of_profile_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.strategy_profiles
    ADD CONSTRAINT strategy_profiles_rollback_of_profile_id_fkey FOREIGN KEY (rollback_of_profile_id) REFERENCES public.strategy_profiles(id);


--
-- Name: telegram_alert_rules telegram_alert_rules_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_alert_rules
    ADD CONSTRAINT telegram_alert_rules_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES public.telegram_chats(id) ON DELETE CASCADE;


--
-- Name: telegram_chats telegram_chats_token_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.telegram_chats
    ADD CONSTRAINT telegram_chats_token_id_fkey FOREIGN KEY (token_id) REFERENCES public.telegram_bot_tokens(id) ON DELETE SET NULL;


--
-- Name: tuning_proposals tuning_proposals_profile_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tuning_proposals
    ADD CONSTRAINT tuning_proposals_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES public.strategy_profiles(id);


--
-- Name: tuning_proposals tuning_proposals_proposed_profile_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tuning_proposals
    ADD CONSTRAINT tuning_proposals_proposed_profile_id_fkey FOREIGN KEY (proposed_profile_id) REFERENCES public.strategy_profiles(id);


--
-- PostgreSQL database dump complete
--

\unrestrict Oa91BnNedlOhdjO2kDGGa0bIta7chAgoeSQIdX3MVzJC3csJGFMO8PTFgvDIz3u

