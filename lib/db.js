const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { createInitialDb, generateApiKey } = require('../data/seed');
const { hashPassword, isPasswordHashed } = require('./security');

const ROOT_DIR = path.join(__dirname, '..');
const CONFIG_PATH = path.join(ROOT_DIR, 'config', 'site.json');
const DB_PATH = path.join(ROOT_DIR, 'data', 'db.json');
const MIGRATION_SQL_PATH = path.join(ROOT_DIR, 'migrations', '001_owner_and_apiv2.sql');

const SCHEMA_VERSION = 2;

let pgPool = null;
let pgInitialized = false;
let writeQueue = Promise.resolve();

function isPostgresConfigured() {
  return Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim().length > 0);
}

function getStorageEngineName() {
  return isPostgresConfigured() ? 'postgresql' : 'local-json';
}

function getPgPool() {
  if (!isPostgresConfigured()) return null;
  if (!pgPool) {
    const connStr = process.env.DATABASE_URL.trim();
    const needsSsl =
      process.env.DATABASE_SSL === 'true' ||
      /sslmode=require|supabase\.co|supabase\.com|neon\.tech/i.test(connStr);
    pgPool = new Pool({
      connectionString: connStr,
      ssl: needsSsl ? { rejectUnauthorized: false } : false,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000
    });
  }
  return pgPool;
}

function loadSiteConfig() {
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}

function saveSiteConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
}

/**
 * Applies idempotent migrations to a StarproSMM DB state object while preserving
 * all existing customer accounts, balances, orders, services, payments, and tickets.
 */
function migrateState(raw) {
  const db = raw && typeof raw === 'object' ? raw : createInitialDb();

  db.nextIds = {
    user: 10,
    order: 48323,
    payment: 7003,
    ticket: 302,
    childPanel: 2,
    service: 802,
    category: 9,
    subscription: 903,
    provider: 1,
    apiLog: 1,
    syncHistory: 1,
    auditLog: 1,
    ...(db.nextIds || {})
  };

  db.categories = Array.isArray(db.categories) ? db.categories : [];
  db.services = Array.isArray(db.services) ? db.services : [];
  db.paymentMethods = Array.isArray(db.paymentMethods) ? db.paymentMethods : [];
  db.users = Array.isArray(db.users) ? db.users : [];
  db.orders = Array.isArray(db.orders) ? db.orders : [];
  db.subscriptions = Array.isArray(db.subscriptions) ? db.subscriptions : [];
  db.payments = Array.isArray(db.payments) ? db.payments : [];
  db.tickets = Array.isArray(db.tickets) ? db.tickets : [];
  db.childPanels = Array.isArray(db.childPanels) ? db.childPanels : [];
  db.announcements = Array.isArray(db.announcements) ? db.announcements : [];
  db.blogs = Array.isArray(db.blogs) ? db.blogs : [];
  db.faqs = Array.isArray(db.faqs) ? db.faqs : [];
  db.sessions = db.sessions && typeof db.sessions === 'object' ? db.sessions : {};
  db.apiProviders = Array.isArray(db.apiProviders) ? db.apiProviders : [];
  db.apiLogs = Array.isArray(db.apiLogs) ? db.apiLogs : [];
  db.syncHistory = Array.isArray(db.syncHistory) ? db.syncHistory : [];
  db.auditLogs = Array.isArray(db.auditLogs) ? db.auditLogs : [];

  db.ownerMeta = {
    ownerClaimed: false,
    ownerId: null,
    globalMarkupPct: 30,
    defaultSyncIntervalMins: 15,
    autoSyncOrdersEnabled: true,
    ...(db.ownerMeta || {})
  };

  // Migrate users: hash plaintext passwords, enforce valid roles/statuses,
  // and neutralize legacy hardcoded default 'admin'/'admin123' backdoor when no owner has claimed the panel.
  const hasRealOwner = db.users.some((u) => u.role === 'owner');
  db.users = db.users.filter((u) => {
    // Remove legacy insecure seeded admin account if no owner has claimed yet
    if (!hasRealOwner && !db.ownerMeta.ownerClaimed && u.username === 'admin' && u.email === 'admin@starprosmm.com' && u.role === 'admin') {
      return false;
    }
    return true;
  });

  db.users.forEach((u) => {
    if (u.password && !u.passwordHash) {
      u.passwordHash = isPasswordHashed(u.password) ? u.password : hashPassword(u.password);
    } else if (u.passwordHash && !isPasswordHashed(u.passwordHash)) {
      u.passwordHash = hashPassword(u.passwordHash);
    } else if (!u.passwordHash) {
      u.passwordHash = hashPassword(generateApiKey());
    }
    delete u.password; // Never store plaintext password

    if (!['owner', 'admin', 'user'].includes(u.role)) u.role = 'user';
    if (!['active', 'pending', 'suspended'].includes(u.status)) u.status = 'active';
    if (typeof u.twoFactorEnabled !== 'boolean') u.twoFactorEnabled = false;
    if (typeof u.twoFactorSecretEnc !== 'string') u.twoFactorSecretEnc = '';
    if (!Array.isArray(u.recoveryCodesHash)) u.recoveryCodesHash = [];
    if (!u.apiKey) u.apiKey = generateApiKey();
    if (!u.createdAt) u.createdAt = new Date().toISOString();
  });

  const existingOwner = db.users.find((u) => u.role === 'owner');
  if (existingOwner) {
    db.ownerMeta.ownerClaimed = true;
    db.ownerMeta.ownerId = existingOwner.id;
  }

  // Migrate services with provider mapping and price protection fields
  db.services.forEach((s) => {
    if (typeof s.active !== 'boolean') s.active = true;
    if (s.providerId === undefined) s.providerId = null;
    if (s.externalServiceId === undefined) s.externalServiceId = null;
    if (s.providerRate === undefined) s.providerRate = null;
    if (s.markupPct === undefined) s.markupPct = null;
    if (typeof s.priceLocked !== 'boolean') {
      // Existing manually configured services stay price-locked by default
      s.priceLocked = s.providerId === null;
    }
    if (typeof s.manualDisabled !== 'boolean') s.manualDisabled = false;
    if (s.lastSyncedAt === undefined) s.lastSyncedAt = null;
  });

  // Migrate orders with provider routing separation fields
  db.orders.forEach((o) => {
    if (o.providerId === undefined) o.providerId = null;
    if (o.externalOrderId === undefined) o.externalOrderId = null;
    if (!o.routingStatus) o.routingStatus = 'local';
    if (o.idempotencyKey === undefined) o.idempotencyKey = null;
    if (o.providerCharge === undefined) o.providerCharge = null;
    if (typeof o.retryCount !== 'number') o.retryCount = 0;
    if (typeof o.lastRouteError !== 'string') o.lastRouteError = '';
    if (o.refillExternalId === undefined) o.refillExternalId = null;
    if (o.refillStatus === undefined) o.refillStatus = null;
    if (typeof o.refundedAmount !== 'number') o.refundedAmount = 0;
    if (o.lastSyncedAt === undefined) o.lastSyncedAt = null;
  });

  // Clean expired sessions
  const nowMs = Date.now();
  Object.keys(db.sessions).forEach((hashKey) => {
    const sess = db.sessions[hashKey];
    if (!sess || (sess.expiresAt && new Date(sess.expiresAt).getTime() < nowMs)) {
      delete db.sessions[hashKey];
    }
  });

  // Sync nextIds above any existing records
  const maxId = (arr, fallback) => arr.reduce((m, item) => Math.max(m, Number(item.id) || 0), fallback);
  db.nextIds.user = Math.max(db.nextIds.user, maxId(db.users, 0) + 1);
  db.nextIds.category = Math.max(db.nextIds.category, maxId(db.categories, 0) + 1);
  db.nextIds.service = Math.max(db.nextIds.service, maxId(db.services, 0) + 1);
  db.nextIds.order = Math.max(db.nextIds.order, maxId(db.orders, 48322) + 1);
  db.nextIds.payment = Math.max(db.nextIds.payment, maxId(db.payments, 7002) + 1);
  db.nextIds.ticket = Math.max(db.nextIds.ticket, maxId(db.tickets, 301) + 1);
  db.nextIds.childPanel = Math.max(db.nextIds.childPanel, maxId(db.childPanels, 1) + 1);
  db.nextIds.subscription = Math.max(db.nextIds.subscription, maxId(db.subscriptions, 902) + 1);
  db.nextIds.provider = Math.max(db.nextIds.provider, maxId(db.apiProviders, 0) + 1);
  db.nextIds.apiLog = Math.max(db.nextIds.apiLog, maxId(db.apiLogs, 0) + 1);
  db.nextIds.syncHistory = Math.max(db.nextIds.syncHistory, maxId(db.syncHistory, 0) + 1);
  db.nextIds.auditLog = Math.max(db.nextIds.auditLog, maxId(db.auditLogs, 0) + 1);

  db.schemaVersion = SCHEMA_VERSION;
  return db;
}

// ==========================================
// Local JSON Store Operations
// ==========================================
function loadLocalDbSync() {
  let raw;
  if (!fs.existsSync(DB_PATH)) {
    raw = createInitialDb();
  } else {
    raw = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  }
  const migrated = migrateState(raw);
  if (!fs.existsSync(DB_PATH) || raw.schemaVersion !== SCHEMA_VERSION) {
    saveLocalDbSync(migrated);
  }
  return migrated;
}

function saveLocalDbSync(db) {
  db.updatedAt = new Date().toISOString();
  // Cap log arrays cleanly
  if (db.apiLogs.length > 500) db.apiLogs = db.apiLogs.slice(0, 500);
  if (db.syncHistory.length > 300) db.syncHistory = db.syncHistory.slice(0, 300);
  if (db.auditLogs.length > 1000) db.auditLogs = db.auditLogs.slice(0, 1000);
  const tmp = `${DB_PATH}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, DB_PATH);
}

// ==========================================
// PostgreSQL Operations (Supabase & Neon.tech)
// ==========================================
async function ensurePgMigrated(pool) {
  if (pgInitialized) return;
  const sql = fs.readFileSync(MIGRATION_SQL_PATH, 'utf8');
  await pool.query(sql);
  const { rows } = await pool.query('SELECT key FROM app_meta WHERE key = $1', ['initialized']);
  if (!rows.length) {
    // Seed from existing local db.json (if present) or fresh initial seed
    const seedState = loadLocalDbSync();
    await persistStateToPg(pool, seedState);
  }
  pgInitialized = true;
}

async function loadStateFromPg(pool) {
  await ensurePgMigrated(pool);

  const [
    metaRes,
    usersRes,
    sessionsRes,
    catsRes,
    provsRes,
    srvsRes,
    ordsRes,
    subsRes,
    paysRes,
    tixRes,
    cpRes,
    logsRes,
    syncRes,
    auditRes
  ] = await Promise.all([
    pool.query('SELECT key, value FROM app_meta'),
    pool.query('SELECT * FROM users ORDER BY id ASC'),
    pool.query('SELECT * FROM sessions WHERE expires_at > NOW()'),
    pool.query('SELECT * FROM categories ORDER BY id ASC'),
    pool.query('SELECT * FROM api_providers ORDER BY id ASC'),
    pool.query('SELECT * FROM services ORDER BY id ASC'),
    pool.query('SELECT * FROM orders ORDER BY id DESC'),
    pool.query('SELECT payload FROM subscriptions ORDER BY id DESC'),
    pool.query('SELECT payload FROM payments ORDER BY id DESC'),
    pool.query('SELECT payload FROM tickets ORDER BY id DESC'),
    pool.query('SELECT payload FROM child_panels ORDER BY id DESC'),
    pool.query('SELECT * FROM api_logs ORDER BY id DESC LIMIT 500'),
    pool.query('SELECT * FROM sync_history ORDER BY id DESC LIMIT 300'),
    pool.query('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 1000')
  ]);

  const meta = {};
  metaRes.rows.forEach((r) => { meta[r.key] = r.value; });

  const sessions = {};
  sessionsRes.rows.forEach((s) => {
    sessions[s.token_hash] = {
      userId: s.user_id,
      ip: s.ip,
      userAgent: s.user_agent,
      createdAt: s.created_at instanceof Date ? s.created_at.toISOString() : s.created_at,
      expiresAt: s.expires_at instanceof Date ? s.expires_at.toISOString() : s.expires_at
    };
  });

  const db = {
    schemaVersion: SCHEMA_VERSION,
    nextIds: meta.nextIds || {},
    ownerMeta: meta.ownerMeta || {},
    paymentMethods: meta.paymentMethods || [],
    announcements: meta.announcements || [],
    blogs: meta.blogs || [],
    faqs: meta.faqs || [],
    users: usersRes.rows.map((u) => ({
      id: u.id,
      username: u.username,
      email: u.email,
      firstName: u.first_name,
      lastName: u.last_name,
      telephone: u.telephone,
      passwordHash: u.password_hash,
      role: u.role,
      status: u.status,
      balance: Number(u.balance),
      spent: Number(u.spent),
      tier: u.tier,
      timezone: u.timezone,
      apiKey: u.api_key,
      referralCode: u.referral_code,
      referralClicks: u.referral_clicks,
      referralSignups: u.referral_signups,
      referralEarnings: Number(u.referral_earnings),
      twoFactorEnabled: u.two_factor_enabled,
      twoFactorSecretEnc: u.two_factor_secret_enc,
      recoveryCodesHash: u.recovery_codes_hash || [],
      createdBy: u.created_by,
      lastLoginAt: u.last_login_at ? new Date(u.last_login_at).toISOString() : null,
      createdAt: u.created_at ? new Date(u.created_at).toISOString() : new Date().toISOString()
    })),
    sessions,
    categories: catsRes.rows,
    apiProviders: provsRes.rows.map((p) => ({
      id: p.id,
      name: p.name,
      adapterType: p.adapter_type,
      apiUrl: p.api_url,
      apiKeyEnc: p.api_key_enc,
      apiKeyMask: p.api_key_mask,
      apiVersion: p.api_version,
      status: p.status,
      balance: Number(p.balance),
      currency: p.currency,
      defaultMarkupPct: Number(p.default_markup_pct),
      autoSyncEnabled: p.auto_sync_enabled,
      syncIntervalMins: p.sync_interval_mins,
      lastSyncAt: p.last_sync_at ? new Date(p.last_sync_at).toISOString() : null,
      lastBalanceAt: p.last_balance_at ? new Date(p.last_balance_at).toISOString() : null,
      lastError: p.last_error || '',
      createdAt: p.created_at ? new Date(p.created_at).toISOString() : new Date().toISOString(),
      updatedAt: p.updated_at ? new Date(p.updated_at).toISOString() : new Date().toISOString()
    })),
    services: srvsRes.rows.map((s) => ({
      id: s.id,
      categoryId: s.category_id,
      name: s.name,
      rate: Number(s.rate),
      min: s.min,
      max: s.max,
      speed: s.speed,
      avgTime: s.avg_time,
      refill: s.refill,
      cancel: s.cancel,
      dripfeed: s.dripfeed,
      tags: s.tags || [],
      description: s.description || '',
      active: s.active,
      providerId: s.provider_id,
      externalServiceId: s.external_service_id,
      providerRate: s.provider_rate !== null ? Number(s.provider_rate) : null,
      markupPct: s.markup_pct !== null ? Number(s.markup_pct) : null,
      priceLocked: s.price_locked,
      manualDisabled: s.manual_disabled,
      lastSyncedAt: s.last_synced_at ? new Date(s.last_synced_at).toISOString() : null
    })),
    orders: ordsRes.rows.map((o) => ({
      id: o.id,
      userId: o.user_id,
      serviceId: o.service_id,
      serviceName: o.service_name,
      link: o.link,
      quantity: o.quantity,
      startCount: o.start_count,
      remains: o.remains,
      charge: Number(o.charge),
      status: o.status,
      dripfeed: o.dripfeed,
      runs: o.runs,
      interval: o.interval_mins,
      providerId: o.provider_id,
      externalOrderId: o.external_order_id,
      routingStatus: o.routing_status,
      idempotencyKey: o.idempotency_key,
      providerCharge: o.provider_charge !== null ? Number(o.provider_charge) : null,
      retryCount: o.retry_count,
      lastRouteError: o.last_route_error || '',
      refillExternalId: o.refill_external_id,
      refillStatus: o.refill_status,
      refundedAmount: Number(o.refunded_amount || 0),
      lastSyncedAt: o.last_synced_at ? new Date(o.last_synced_at).toISOString() : null,
      createdAt: o.created_at ? new Date(o.created_at).toISOString() : new Date().toISOString()
    })),
    subscriptions: subsRes.rows.map((r) => r.payload),
    payments: paysRes.rows.map((r) => r.payload),
    tickets: tixRes.rows.map((r) => r.payload),
    childPanels: cpRes.rows.map((r) => r.payload),
    apiLogs: logsRes.rows.map((l) => ({
      id: l.id,
      providerId: l.provider_id,
      providerName: l.provider_name,
      action: l.action,
      statusCode: l.status_code,
      ok: l.ok,
      latencyMs: l.latency_ms,
      requestSummary: l.request_summary || {},
      responseSummary: l.response_summary || '',
      error: l.error || '',
      createdAt: l.created_at ? new Date(l.created_at).toISOString() : new Date().toISOString()
    })),
    syncHistory: syncRes.rows.map((h) => ({
      id: h.id,
      providerId: h.provider_id,
      providerName: h.provider_name,
      triggerType: h.trigger_type,
      status: h.status,
      fetchedCount: h.fetched_count,
      updatedCount: h.updated_count,
      deactivatedCount: h.deactivated_count,
      priceLockedSkipped: h.price_locked_skipped,
      error: h.error || '',
      startedAt: h.started_at ? new Date(h.started_at).toISOString() : new Date().toISOString(),
      finishedAt: h.finished_at ? new Date(h.finished_at).toISOString() : new Date().toISOString()
    })),
    auditLogs: auditRes.rows.map((a) => ({
      id: a.id,
      actorId: a.actor_id,
      actorUsername: a.actor_username,
      actorRole: a.actor_role,
      action: a.action,
      target: a.target,
      ip: a.ip,
      details: a.details || {},
      createdAt: a.created_at ? new Date(a.created_at).toISOString() : new Date().toISOString()
    }))
  };

  return migrateState(db);
}

async function persistStateToPg(pool, db) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Sync app_meta
    const metaEntries = [
      ['initialized', true],
      ['nextIds', db.nextIds],
      ['ownerMeta', db.ownerMeta],
      ['paymentMethods', db.paymentMethods],
      ['announcements', db.announcements],
      ['blogs', db.blogs],
      ['faqs', db.faqs]
    ];
    for (const [key, value] of metaEntries) {
      await client.query(
        'INSERT INTO app_meta (key, value, updated_at) VALUES ($1, $2::jsonb, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()',
        [key, JSON.stringify(value)]
      );
    }

    // Sync users
    const userIds = db.users.map((u) => u.id);
    if (userIds.length) {
      await client.query('DELETE FROM users WHERE NOT (id = ANY($1::int[]))', [userIds]);
    } else {
      await client.query('DELETE FROM users');
    }
    for (const u of db.users) {
      await client.query(
        `INSERT INTO users (
          id, username, email, first_name, last_name, telephone, password_hash,
          role, status, balance, spent, tier, timezone, api_key, referral_code,
          referral_clicks, referral_signups, referral_earnings,
          two_factor_enabled, two_factor_secret_enc, recovery_codes_hash,
          created_by, last_login_at, created_at
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22,$23,$24
        ) ON CONFLICT (id) DO UPDATE SET
          username = EXCLUDED.username,
          email = EXCLUDED.email,
          first_name = EXCLUDED.first_name,
          last_name = EXCLUDED.last_name,
          telephone = EXCLUDED.telephone,
          password_hash = EXCLUDED.password_hash,
          role = EXCLUDED.role,
          status = EXCLUDED.status,
          balance = EXCLUDED.balance,
          spent = EXCLUDED.spent,
          tier = EXCLUDED.tier,
          timezone = EXCLUDED.timezone,
          api_key = EXCLUDED.api_key,
          referral_code = EXCLUDED.referral_code,
          referral_clicks = EXCLUDED.referral_clicks,
          referral_signups = EXCLUDED.referral_signups,
          referral_earnings = EXCLUDED.referral_earnings,
          two_factor_enabled = EXCLUDED.two_factor_enabled,
          two_factor_secret_enc = EXCLUDED.two_factor_secret_enc,
          recovery_codes_hash = EXCLUDED.recovery_codes_hash,
          created_by = EXCLUDED.created_by,
          last_login_at = EXCLUDED.last_login_at`,
        [
          u.id, u.username, u.email, u.firstName || '', u.lastName || '', u.telephone || '',
          u.passwordHash, u.role, u.status, u.balance || 0, u.spent || 0,
          u.tier || 'Starter Member', u.timezone || 'UTC', u.apiKey, u.referralCode || '',
          u.referralClicks || 0, u.referralSignups || 0, u.referralEarnings || 0,
          Boolean(u.twoFactorEnabled), u.twoFactorSecretEnc || '', JSON.stringify(u.recoveryCodesHash || []),
          u.createdBy || null, u.lastLoginAt || null, u.createdAt || new Date().toISOString()
        ]
      );
    }

    // Sync sessions
    const sessHashes = Object.keys(db.sessions);
    if (sessHashes.length) {
      await client.query('DELETE FROM sessions WHERE NOT (token_hash = ANY($1::text[]))', [sessHashes]);
    } else {
      await client.query('DELETE FROM sessions');
    }
    for (const [tokenHash, s] of Object.entries(db.sessions)) {
      await client.query(
        `INSERT INTO sessions (token_hash, user_id, ip, user_agent, created_at, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (token_hash) DO UPDATE SET expires_at = EXCLUDED.expires_at`,
        [tokenHash, s.userId, s.ip || '', s.userAgent || '', s.createdAt || new Date().toISOString(), s.expiresAt]
      );
    }

    // Sync categories
    const catIds = db.categories.map((c) => c.id);
    if (catIds.length) {
      await client.query('DELETE FROM categories WHERE NOT (id = ANY($1::int[]))', [catIds]);
    } else {
      await client.query('DELETE FROM categories');
    }
    for (const c of db.categories) {
      await client.query(
        `INSERT INTO categories (id, name, platform, icon) VALUES ($1,$2,$3,$4)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, platform = EXCLUDED.platform, icon = EXCLUDED.icon`,
        [c.id, c.name, c.platform || 'general', c.icon || 'ti-bolt']
      );
    }

    // Sync api_providers
    const provIds = db.apiProviders.map((p) => p.id);
    if (provIds.length) {
      await client.query('DELETE FROM api_providers WHERE NOT (id = ANY($1::int[]))', [provIds]);
    } else {
      await client.query('DELETE FROM api_providers');
    }
    for (const p of db.apiProviders) {
      await client.query(
        `INSERT INTO api_providers (
          id, name, adapter_type, api_url, api_key_enc, api_key_mask, api_version,
          status, balance, currency, default_markup_pct, auto_sync_enabled, sync_interval_mins,
          last_sync_at, last_balance_at, last_error, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          adapter_type = EXCLUDED.adapter_type,
          api_url = EXCLUDED.api_url,
          api_key_enc = EXCLUDED.api_key_enc,
          api_key_mask = EXCLUDED.api_key_mask,
          api_version = EXCLUDED.api_version,
          status = EXCLUDED.status,
          balance = EXCLUDED.balance,
          currency = EXCLUDED.currency,
          default_markup_pct = EXCLUDED.default_markup_pct,
          auto_sync_enabled = EXCLUDED.auto_sync_enabled,
          sync_interval_mins = EXCLUDED.sync_interval_mins,
          last_sync_at = EXCLUDED.last_sync_at,
          last_balance_at = EXCLUDED.last_balance_at,
          last_error = EXCLUDED.last_error,
          updated_at = EXCLUDED.updated_at`,
        [
          p.id, p.name, p.adapterType || 'standard-v2', p.apiUrl, p.apiKeyEnc, p.apiKeyMask,
          p.apiVersion || 'v2', p.status || 'active', p.balance || 0, p.currency || 'USD',
          p.defaultMarkupPct ?? 30, Boolean(p.autoSyncEnabled), p.syncIntervalMins || 15,
          p.lastSyncAt || null, p.lastBalanceAt || null, p.lastError || '',
          p.createdAt || new Date().toISOString(), p.updatedAt || new Date().toISOString()
        ]
      );
    }

    // Sync services
    const srvIds = db.services.map((s) => s.id);
    if (srvIds.length) {
      await client.query('DELETE FROM services WHERE NOT (id = ANY($1::int[]))', [srvIds]);
    } else {
      await client.query('DELETE FROM services');
    }
    for (const s of db.services) {
      await client.query(
        `INSERT INTO services (
          id, category_id, name, rate, min, max, speed, avg_time,
          refill, cancel, dripfeed, tags, description, active,
          provider_id, external_service_id, provider_rate, markup_pct,
          price_locked, manual_disabled, last_synced_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18,$19,$20,$21)
        ON CONFLICT (id) DO UPDATE SET
          category_id = EXCLUDED.category_id,
          name = EXCLUDED.name,
          rate = EXCLUDED.rate,
          min = EXCLUDED.min,
          max = EXCLUDED.max,
          speed = EXCLUDED.speed,
          avg_time = EXCLUDED.avg_time,
          refill = EXCLUDED.refill,
          cancel = EXCLUDED.cancel,
          dripfeed = EXCLUDED.dripfeed,
          tags = EXCLUDED.tags,
          description = EXCLUDED.description,
          active = EXCLUDED.active,
          provider_id = EXCLUDED.provider_id,
          external_service_id = EXCLUDED.external_service_id,
          provider_rate = EXCLUDED.provider_rate,
          markup_pct = EXCLUDED.markup_pct,
          price_locked = EXCLUDED.price_locked,
          manual_disabled = EXCLUDED.manual_disabled,
          last_synced_at = EXCLUDED.last_synced_at`,
        [
          s.id, s.categoryId, s.name, s.rate, s.min, s.max, s.speed || '10K/Day', s.avgTime || '15 mins',
          Boolean(s.refill), Boolean(s.cancel), Boolean(s.dripfeed), JSON.stringify(s.tags || []),
          s.description || '', Boolean(s.active), s.providerId || null, s.externalServiceId || null,
          s.providerRate !== null && s.providerRate !== undefined ? s.providerRate : null,
          s.markupPct !== null && s.markupPct !== undefined ? s.markupPct : null,
          Boolean(s.priceLocked), Boolean(s.manualDisabled), s.lastSyncedAt || null
        ]
      );
    }

    // Sync orders
    for (const o of db.orders) {
      await client.query(
        `INSERT INTO orders (
          id, user_id, service_id, service_name, link, quantity, start_count, remains,
          charge, status, dripfeed, runs, interval_mins,
          provider_id, external_order_id, routing_status, idempotency_key,
          provider_charge, retry_count, last_route_error, refill_external_id,
          refill_status, refunded_amount, last_synced_at, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)
        ON CONFLICT (id) DO UPDATE SET
          start_count = EXCLUDED.start_count,
          remains = EXCLUDED.remains,
          status = EXCLUDED.status,
          provider_id = EXCLUDED.provider_id,
          external_order_id = EXCLUDED.external_order_id,
          routing_status = EXCLUDED.routing_status,
          provider_charge = EXCLUDED.provider_charge,
          retry_count = EXCLUDED.retry_count,
          last_route_error = EXCLUDED.last_route_error,
          refill_external_id = EXCLUDED.refill_external_id,
          refill_status = EXCLUDED.refill_status,
          refunded_amount = EXCLUDED.refunded_amount,
          last_synced_at = EXCLUDED.last_synced_at`,
        [
          o.id, o.userId, o.serviceId, o.serviceName, o.link, o.quantity, o.startCount || 0, o.remains || 0,
          o.charge, o.status, Boolean(o.dripfeed), o.runs || 1, o.interval || 0,
          o.providerId || null, o.externalOrderId || null, o.routingStatus || 'local', o.idempotencyKey || null,
          o.providerCharge !== null && o.providerCharge !== undefined ? o.providerCharge : null,
          o.retryCount || 0, o.lastRouteError || '', o.refillExternalId || null,
          o.refillStatus || null, o.refundedAmount || 0, o.lastSyncedAt || null,
          o.createdAt || new Date().toISOString()
        ]
      );
    }

    // Sync JSONB auxiliary tables (subscriptions, payments, tickets, child_panels)
    const upsertJsonTable = async (table, rows) => {
      for (const item of rows) {
        await client.query(
          `INSERT INTO ${table} (id, user_id, payload) VALUES ($1,$2,$3::jsonb)
           ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload`,
          [item.id, item.userId || 0, JSON.stringify(item)]
        );
      }
    };
    await upsertJsonTable('subscriptions', db.subscriptions);
    await upsertJsonTable('payments', db.payments);
    await upsertJsonTable('tickets', db.tickets);
    await upsertJsonTable('child_panels', db.childPanels);

    // Sync api_logs (capped at 500)
    for (const l of db.apiLogs.slice(0, 500)) {
      await client.query(
        `INSERT INTO api_logs (id, provider_id, provider_name, action, status_code, ok, latency_ms, request_summary, response_summary, error, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
        [l.id, l.providerId || null, l.providerName || '', l.action, l.statusCode || 0, Boolean(l.ok), l.latencyMs || 0, JSON.stringify(l.requestSummary || {}), l.responseSummary || '', l.error || '', l.createdAt || new Date().toISOString()]
      );
    }

    // Sync sync_history (capped at 300)
    for (const h of db.syncHistory.slice(0, 300)) {
      await client.query(
        `INSERT INTO sync_history (id, provider_id, provider_name, trigger_type, status, fetched_count, updated_count, deactivated_count, price_locked_skipped, error, started_at, finished_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (id) DO NOTHING`,
        [h.id, h.providerId || null, h.providerName || '', h.triggerType || 'manual', h.status || 'success', h.fetchedCount || 0, h.updatedCount || 0, h.deactivatedCount || 0, h.priceLockedSkipped || 0, h.error || '', h.startedAt, h.finishedAt]
      );
    }

    // Sync audit_logs (capped at 1000)
    for (const a of db.auditLogs.slice(0, 1000)) {
      await client.query(
        `INSERT INTO audit_logs (id, actor_id, actor_username, actor_role, action, target, ip, details, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) ON CONFLICT (id) DO NOTHING`,
        [a.id, a.actorId || null, a.actorUsername || '', a.actorRole || '', a.action, a.target || '', a.ip || '', JSON.stringify(a.details || {}), a.createdAt || new Date().toISOString()]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// ==========================================
// Public Unified Async Repository API
// ==========================================
async function loadDb() {
  if (isPostgresConfigured()) {
    try {
      return await loadStateFromPg(getPgPool());
    } catch (err) {
      console.error('[DB] PostgreSQL read error:', err.message);
      throw new Error('Database temporarily unavailable');
    }
  }
  return loadLocalDbSync();
}

async function saveDb(db) {
  if (isPostgresConfigured()) {
    try {
      await persistStateToPg(getPgPool(), db);
      return;
    } catch (err) {
      console.error('[DB] PostgreSQL write error:', err.message);
      throw new Error('Failed to save changes to database');
    }
  }
  saveLocalDbSync(db);
}

/**
 * Serializes read-modify-write mutations to prevent race conditions.
 */
function withDbMutation(fn) {
  const run = async () => {
    const db = await loadDb();
    const result = await fn(db);
    await saveDb(db);
    return result;
  };
  const next = writeQueue.then(run, run);
  writeQueue = next.catch(() => {});
  return next;
}

/**
 * Appends an immutable audit log entry inside a DB state object.
 */
function appendAuditLog(db, { actor, action, target = '', ip = '', details = {} }) {
  db.auditLogs.unshift({
    id: db.nextIds.auditLog++,
    actorId: actor?.id || null,
    actorUsername: actor?.username || 'system',
    actorRole: actor?.role || 'system',
    action,
    target: String(target || ''),
    ip: String(ip || ''),
    details: details && typeof details === 'object' ? details : {},
    createdAt: new Date().toISOString()
  });
  if (db.auditLogs.length > 1000) db.auditLogs = db.auditLogs.slice(0, 1000);
}

/**
 * Appends a sanitized API call log entry (never containing API keys).
 */
function appendApiLog(db, entry) {
  db.apiLogs.unshift({
    id: db.nextIds.apiLog++,
    providerId: entry.providerId || null,
    providerName: entry.providerName || '',
    action: entry.action || 'unknown',
    statusCode: entry.statusCode || 0,
    ok: Boolean(entry.ok),
    latencyMs: entry.latencyMs || 0,
    requestSummary: entry.requestSummary || {},
    responseSummary: String(entry.responseSummary || '').slice(0, 600),
    error: String(entry.error || '').slice(0, 400),
    createdAt: new Date().toISOString()
  });
  if (db.apiLogs.length > 500) db.apiLogs = db.apiLogs.slice(0, 500);
}

module.exports = {
  loadSiteConfig,
  saveSiteConfig,
  loadDb,
  saveDb,
  withDbMutation,
  appendAuditLog,
  appendApiLog,
  migrateState,
  isPostgresConfigured,
  getStorageEngineName
};
