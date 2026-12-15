const express = require('express');
const path = require('path');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { generateApiKey } = require('./data/seed');
const {
  hashPassword,
  verifyPassword,
  timingSafeStringEqual,
  encryptSecret,
  decryptSecret,
  maskApiKey,
  generateSessionToken,
  hashToken,
  generateTotpSecret,
  buildOtpAuthUri,
  verifyTotpCode,
  generateRecoveryCodes,
  hashRecoveryCode,
  validateProviderUrlSyntax,
  assertSafeProviderUrl,
  createRateLimiter,
  SESSION_COOKIE_NAME,
  parseCookies,
  setSessionCookie,
  clearSessionCookie,
  getClientIp
} = require('./lib/security');
const {
  loadSiteConfig,
  saveSiteConfig,
  loadDb,
  withDbMutation,
  appendAuditLog,
  getStorageEngineName
} = require('./lib/db');
const smmClient = require('./lib/smmProviderClient');
const {
  calculateSellingRate,
  importServicesFromCatalog,
  syncProviderServices,
  routeOrderToProvider,
  syncRoutedOrders,
  applyOrderRefundIfNeeded
} = require('./lib/syncAndRouting');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// Security response headers (iframe-compatible)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Ephemeral in-memory stores for 2FA login challenges & pending 2FA enrollments
const pending2faLogins = new Map(); // challengeToken -> { userId, expiresAt }
const pending2faSetups = new Map(); // userId -> { secret, expiresAt }

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of pending2faLogins.entries()) {
    if (v.expiresAt < now) pending2faLogins.delete(k);
  }
  for (const [k, v] of pending2faSetups.entries()) {
    if (v.expiresAt < now) pending2faSetups.delete(k);
  }
}, 60000).unref();

// Rate Limiters
const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many authentication attempts. Please wait 15 minutes.'
});
const ownerSetupLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 8,
  message: 'Too many setup attempts. Please wait before trying again.'
});
const apiV2Limiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 120,
  message: 'API rate limit exceeded. Please slow down.'
});
const ownerActionLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 90,
  message: 'Too many owner API requests. Please wait a moment.'
});

// ==========================================
// Sanitizers (Strict Secret & Role Isolation)
// ==========================================
function sanitizeUser(u) {
  if (!u) return null;
  const { password, passwordHash, twoFactorSecretEnc, recoveryCodesHash, ...safe } = u;
  return {
    ...safe,
    recoveryCodesRemaining: Array.isArray(recoveryCodesHash) ? recoveryCodesHash.length : 0
  };
}

function sanitizeServiceForCustomer(s) {
  return {
    id: s.id,
    categoryId: s.categoryId,
    name: s.name,
    rate: s.rate,
    min: s.min,
    max: s.max,
    speed: s.speed,
    avgTime: s.avgTime,
    refill: Boolean(s.refill),
    cancel: Boolean(s.cancel),
    dripfeed: Boolean(s.dripfeed),
    tags: s.tags || [],
    description: s.description || '',
    active: Boolean(s.active)
  };
}

function sanitizeOrderForCustomer(o) {
  return {
    id: o.id,
    userId: o.userId,
    serviceId: o.serviceId,
    serviceName: o.serviceName,
    link: o.link,
    quantity: o.quantity,
    startCount: o.startCount,
    remains: o.remains,
    charge: o.charge,
    status: o.status,
    dripfeed: Boolean(o.dripfeed),
    runs: o.runs,
    interval: o.interval,
    refillStatus: o.refillStatus || null,
    createdAt: o.createdAt
  };
}

function sanitizeProviderForOwner(p, db) {
  const mappedCount = db.services.filter((s) => s.providerId === p.id).length;
  const activeMappedCount = db.services.filter((s) => s.providerId === p.id && s.active).length;
  return {
    id: p.id,
    name: p.name,
    adapterType: p.adapterType || 'standard-v2',
    apiUrl: p.apiUrl,
    apiKeyMask: p.apiKeyMask || '••••••••',
    apiVersion: p.apiVersion || 'v2',
    status: p.status,
    balance: Number(p.balance || 0),
    currency: p.currency || 'USD',
    defaultMarkupPct: Number(p.defaultMarkupPct ?? 30),
    autoSyncEnabled: Boolean(p.autoSyncEnabled),
    syncIntervalMins: Number(p.syncIntervalMins || 15),
    lastSyncAt: p.lastSyncAt || null,
    lastBalanceAt: p.lastBalanceAt || null,
    lastError: p.lastError || '',
    mappedCount,
    activeMappedCount,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt
  };
}

// ==========================================
// Authentication & Strict RBAC Middleware
// ==========================================
function extractSessionToken(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const t = authHeader.slice(7).trim();
    if (t) return { token: t, viaCookie: false };
  }
  const headerToken = req.headers['x-auth-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return { token: headerToken.trim(), viaCookie: false };
  }
  const cookies = parseCookies(req);
  if (cookies[SESSION_COOKIE_NAME]) {
    return { token: cookies[SESSION_COOKIE_NAME], viaCookie: true };
  }
  return { token: '', viaCookie: false };
}

function verifyCookieCsrf(req, viaCookie) {
  if (!viaCookie) return true;
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  // Require custom X-Requested-With header or matching Origin for cookie-based mutations
  if (req.headers['x-requested-with'] === 'StarproSMM') return true;
  const origin = req.headers.origin;
  const expectedHost = req.headers['x-forwarded-host'] || req.headers.host;
  if (origin && expectedHost) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === expectedHost) return true;
    } catch (_) {}
  }
  return false;
}

function resolveAuthFromDb(req, db) {
  const { token, viaCookie } = extractSessionToken(req);
  if (!token) return null;
  if (!verifyCookieCsrf(req, viaCookie)) return null;
  const tokenHash = hashToken(token);
  const sess = db.sessions[tokenHash];
  if (!sess) return null;
  if (sess.expiresAt && new Date(sess.expiresAt).getTime() < Date.now()) {
    return null;
  }
  const user = db.users.find((u) => u.id === sess.userId);
  if (!user || user.status !== 'active') return null;
  return { user, tokenHash, sess };
}

function createSessionInDb(db, user, req) {
  const rawToken = generateSessionToken();
  const tokenHash = hashToken(rawToken);
  const now = new Date();
  db.sessions[tokenHash] = {
    userId: user.id,
    ip: getClientIp(req),
    userAgent: String(req.headers['user-agent'] || '').slice(0, 180),
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString()
  };
  user.lastLoginAt = now.toISOString();
  return { rawToken, tokenHash };
}

function revokeUserSessions(db, userId, exceptTokenHash = null) {
  Object.keys(db.sessions).forEach((hashKey) => {
    if (db.sessions[hashKey]?.userId === userId && hashKey !== exceptTokenHash) {
      delete db.sessions[hashKey];
    }
  });
}

function buildUserPayload(db, user) {
  if (!user) return { user: null };
  const isOwner = user.role === 'owner';
  const isStaff = isOwner || user.role === 'admin';
  const userOrders = isStaff ? db.orders : db.orders.filter((o) => o.userId === user.id);

  return {
    user: sanitizeUser(user),
    orders: isOwner ? userOrders : userOrders.map(sanitizeOrderForCustomer),
    subscriptions: isStaff ? db.subscriptions : db.subscriptions.filter((s) => s.userId === user.id),
    payments: isStaff ? db.payments : db.payments.filter((p) => p.userId === user.id),
    tickets: isStaff ? db.tickets : db.tickets.filter((t) => t.userId === user.id),
    childPanels: isStaff ? db.childPanels : db.childPanels.filter((c) => c.userId === user.id),
    // Staff see user list; ONLY owner sees owner controls, providers, logs & audits
    adminUsers: isStaff
      ? db.users
          .filter((u) => isOwner || u.role === 'user')
          .map(sanitizeUser)
      : undefined
  };
}

function asyncHandler(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

async function requireAuth(req, res, next) {
  try {
    const db = await loadDb();
    const auth = resolveAuthFromDb(req, db);
    if (!auth) return res.status(401).json({ error: 'Authentication required' });
    req.auth = auth;
    next();
  } catch (err) {
    next(err);
  }
}

async function requireAdmin(req, res, next) {
  try {
    const db = await loadDb();
    const auth = resolveAuthFromDb(req, db);
    if (!auth) return res.status(401).json({ error: 'Authentication required' });
    if (auth.user.role !== 'owner' && auth.user.role !== 'admin') {
      return res.status(403).json({ error: 'Administrator access required' });
    }
    req.auth = auth;
    next();
  } catch (err) {
    next(err);
  }
}

async function requireOwner(req, res, next) {
  try {
    const db = await loadDb();
    const auth = resolveAuthFromDb(req, db);
    if (!auth) return res.status(401).json({ error: 'Authentication required' });
    if (auth.user.role !== 'owner') {
      return res.status(403).json({ error: 'Verified panel owner access required' });
    }
    req.auth = auth;
    next();
  } catch (err) {
    next(err);
  }
}

// ==========================================
// Core Order Creation Helper
// ==========================================
function placeOrderRecord(db, user, { serviceId, link, quantity, dripfeed = false, runs = 1, interval = 0 }) {
  const service = db.services.find((s) => s.id === Number(serviceId));
  if (!service || !service.active) throw new Error(`Service #${serviceId} is unavailable`);
  if (!link || String(link).trim().length < 4) throw new Error('Please enter a valid target link or username');

  const qty = Number(quantity);
  const runCount = dripfeed ? Math.max(1, Number(runs) || 1) : 1;
  const intervalMins = dripfeed ? Math.max(5, Number(interval) || 30) : 0;

  if (!Number.isFinite(qty) || qty < service.min || qty > service.max) {
    throw new Error(`Quantity must be between ${service.min.toLocaleString()} and ${service.max.toLocaleString()}`);
  }

  const totalQty = qty * runCount;
  const charge = Number(((service.rate * totalQty) / 1000).toFixed(4));
  if (user.balance < charge) {
    throw new Error(`Insufficient balance. Need $${charge.toFixed(2)}, available $${user.balance.toFixed(2)}`);
  }

  user.balance = Number((user.balance - charge).toFixed(4));
  user.spent = Number((user.spent + charge).toFixed(4));

  const order = {
    id: db.nextIds.order++,
    userId: user.id,
    serviceId: service.id,
    serviceName: service.name,
    link: String(link).trim(),
    quantity: totalQty,
    startCount: 0,
    remains: totalQty,
    charge,
    status: 'Pending',
    dripfeed: Boolean(dripfeed && runCount > 1),
    runs: runCount,
    interval: intervalMins,
    providerId: service.providerId || null,
    externalOrderId: null,
    routingStatus: service.providerId ? 'pending_dispatch' : 'local',
    idempotencyKey: `ord_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`,
    providerCharge: null,
    retryCount: 0,
    lastRouteError: '',
    refillExternalId: null,
    refillStatus: null,
    refundedAmount: 0,
    lastSyncedAt: null,
    createdAt: new Date().toISOString()
  };

  db.orders.unshift(order);
  return order;
}

// ==========================================
// Bootstrap Route (Strict Information Boundary)
// ==========================================
app.get('/api/bootstrap', asyncHandler(async (req, res) => {
  const db = await loadDb();
  const site = loadSiteConfig();
  const auth = resolveAuthFromDb(req, db);
  const user = auth?.user || null;
  const isOwner = user?.role === 'owner';

  const visibleServices = db.services.filter((s) => s.active).map(sanitizeServiceForCustomer);

  res.json({
    site,
    categories: db.categories,
    services: visibleServices,
    paymentMethods: db.paymentMethods,
    announcements: db.announcements,
    blogs: db.blogs,
    faqs: db.faqs,
    stats: {
      totalOrders: 13394499 + db.orders.length,
      totalServices: db.services.filter((s) => s.active).length,
      happyClients: 204800 + db.users.length
    },
    ...(user ? buildUserPayload(db, user) : { user: null })
  });
}));

// ==========================================
// One-Time Secure Owner Setup (Locked Permanently After Claim)
// ==========================================
app.get('/api/owner/setup-status', asyncHandler(async (req, res) => {
  const db = await loadDb();
  const ownerExists = Boolean(db.ownerMeta.ownerClaimed || db.users.some((u) => u.role === 'owner'));
  const requiresSetupKey = Boolean(process.env.OWNER_SETUP_KEY && process.env.OWNER_SETUP_KEY.trim().length > 0);
  res.json({
    ownerClaimed: ownerExists,
    requiresSetupKey
  });
}));

app.post('/api/owner/setup', ownerSetupLimiter, asyncHandler(async (req, res) => {
  const { username, email, firstName, lastName, password, setupKey } = req.body || {};

  const requiredSetupKey = (process.env.OWNER_SETUP_KEY || '').trim();
  if (requiredSetupKey && !timingSafeStringEqual(setupKey, requiredSetupKey)) {
    await withDbMutation((db) => {
      appendAuditLog(db, {
        actor: null,
        action: 'OWNER_SETUP_REJECTED',
        target: 'owner-setup',
        ip: getClientIp(req),
        details: { reason: 'Invalid setup key' }
      });
    });
    return res.status(403).json({ error: 'Invalid owner setup key' });
  }

  const cleanUser = String(username || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPass = String(password || '');

  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(cleanUser)) {
    return res.status(400).json({ error: 'Username must be 3–32 characters (letters, numbers, _, ., -)' });
  }
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return res.status(400).json({ error: 'Please provide a valid owner email address' });
  }
  if (cleanPass.length < 8 || !/[A-Za-z]/.test(cleanPass) || !/\d/.test(cleanPass)) {
    return res.status(400).json({ error: 'Owner password must be at least 8 characters and include letters and numbers' });
  }

  const result = await withDbMutation((db) => {
    // Atomic double-check inside serialized write lock
    if (db.ownerMeta.ownerClaimed || db.users.some((u) => u.role === 'owner')) {
      appendAuditLog(db, {
        actor: null,
        action: 'OWNER_SETUP_BLOCKED_ALREADY_CLAIMED',
        target: cleanUser,
        ip: getClientIp(req)
      });
      return { error: 'Owner account is already established. Public owner registration is permanently disabled.', status: 403 };
    }

    if (db.users.some((u) => u.username.toLowerCase() === cleanUser.toLowerCase() || u.email.toLowerCase() === cleanEmail)) {
      return { error: 'Username or email is already registered by an existing user', status: 409 };
    }

    const ownerUser = {
      id: db.nextIds.user++,
      username: cleanUser,
      email: cleanEmail,
      firstName: String(firstName || cleanUser).trim(),
      lastName: String(lastName || '').trim(),
      telephone: '',
      passwordHash: hashPassword(cleanPass),
      role: 'owner',
      status: 'active',
      balance: 0,
      spent: 0,
      tier: 'Panel Owner',
      timezone: 'UTC',
      apiKey: generateApiKey(),
      referralCode: cleanUser.toUpperCase().slice(0, 6) + Math.floor(10 + Math.random() * 89),
      referralClicks: 0,
      referralSignups: 0,
      referralEarnings: 0,
      twoFactorEnabled: false,
      twoFactorSecretEnc: '',
      recoveryCodesHash: [],
      createdBy: null,
      lastLoginAt: new Date().toISOString(),
      createdAt: new Date().toISOString()
    };

    db.users.push(ownerUser);
    db.ownerMeta.ownerClaimed = true;
    db.ownerMeta.ownerId = ownerUser.id;

    const { rawToken } = createSessionInDb(db, ownerUser, req);
    appendAuditLog(db, {
      actor: ownerUser,
      action: 'OWNER_ACCOUNT_CLAIMED',
      target: `user:${ownerUser.id}`,
      ip: getClientIp(req),
      details: { username: ownerUser.username, email: ownerUser.email }
    });

    return { token: rawToken, payload: buildUserPayload(db, ownerUser) };
  });

  if (result.error) {
    return res.status(result.status || 400).json({ error: result.error });
  }

  setSessionCookie(req, res, result.token);
  res.status(201).json({ token: result.token, ...result.payload });
}));

// ==========================================
// Authentication, 2FA & Session Management
// ==========================================
app.post('/api/auth/login', authLimiter, asyncHandler(async (req, res) => {
  const { username, password, totpCode, recoveryCode } = req.body || {};
  const ident = String(username || '').trim().toLowerCase();
  const ip = getClientIp(req);

  const outcome = await withDbMutation((db) => {
    const user = db.users.find(
      (u) => u.username.toLowerCase() === ident || u.email.toLowerCase() === ident
    );

    if (!user || !verifyPassword(password, user.passwordHash)) {
      appendAuditLog(db, {
        actor: user || null,
        action: 'LOGIN_FAILED',
        target: ident,
        ip,
        details: { reason: 'Invalid credentials' }
      });
      return { status: 401, error: 'Invalid username or password' };
    }

    if (user.status !== 'active') {
      appendAuditLog(db, {
        actor: user,
        action: 'LOGIN_BLOCKED_STATUS',
        target: `user:${user.id}`,
        ip,
        details: { status: user.status }
      });
      return { status: 403, error: `Account is ${user.status}. Please contact the panel owner.` };
    }

    // Two-Factor Authentication verification if enabled
    if (user.twoFactorEnabled && user.twoFactorSecretEnc) {
      if (!totpCode && !recoveryCode) {
        const challengeToken = crypto.randomBytes(24).toString('hex');
        pending2faLogins.set(challengeToken, { userId: user.id, expiresAt: Date.now() + 5 * 60 * 1000 });
        return { status: 200, requiresTwoFactor: true, pendingToken: challengeToken };
      }

      let verified = false;
      if (totpCode) {
        const secret = decryptSecret(user.twoFactorSecretEnc);
        verified = verifyTotpCode(secret, totpCode);
      } else if (recoveryCode) {
        const hashed = hashRecoveryCode(recoveryCode);
        const idx = (user.recoveryCodesHash || []).indexOf(hashed);
        if (idx !== -1) {
          user.recoveryCodesHash.splice(idx, 1);
          verified = true;
        }
      }

      if (!verified) {
        appendAuditLog(db, {
          actor: user,
          action: 'LOGIN_2FA_FAILED',
          target: `user:${user.id}`,
          ip
        });
        return { status: 401, error: 'Invalid two-factor authentication code' };
      }
    }

    const { rawToken } = createSessionInDb(db, user, req);
    if (user.role === 'owner' || user.role === 'admin') {
      appendAuditLog(db, {
        actor: user,
        action: 'ADMIN_LOGIN_SUCCESS',
        target: `user:${user.id}`,
        ip,
        details: { twoFactor: user.twoFactorEnabled }
      });
    }

    return { status: 200, token: rawToken, payload: buildUserPayload(db, user) };
  });

  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  if (outcome.requiresTwoFactor) {
    return res.json({ requiresTwoFactor: true, pendingToken: outcome.pendingToken });
  }
  setSessionCookie(req, res, outcome.token);
  res.json({ token: outcome.token, ...outcome.payload });
}));

app.post('/api/auth/login/2fa', authLimiter, asyncHandler(async (req, res) => {
  const { pendingToken, totpCode, recoveryCode } = req.body || {};
  const challenge = pending2faLogins.get(String(pendingToken || ''));
  if (!challenge || challenge.expiresAt < Date.now()) {
    pending2faLogins.delete(String(pendingToken || ''));
    return res.status(401).json({ error: 'Two-factor session expired. Please sign in again.' });
  }

  const ip = getClientIp(req);
  const outcome = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === challenge.userId && u.status === 'active');
    if (!user || !user.twoFactorEnabled || !user.twoFactorSecretEnc) {
      return { status: 401, error: 'Invalid 2FA session' };
    }

    let verified = false;
    let usedRecovery = false;
    if (totpCode) {
      const secret = decryptSecret(user.twoFactorSecretEnc);
      verified = verifyTotpCode(secret, totpCode);
    } else if (recoveryCode) {
      const hashed = hashRecoveryCode(recoveryCode);
      const idx = (user.recoveryCodesHash || []).indexOf(hashed);
      if (idx !== -1) {
        user.recoveryCodesHash.splice(idx, 1);
        verified = true;
        usedRecovery = true;
      }
    }

    if (!verified) {
      appendAuditLog(db, { actor: user, action: 'LOGIN_2FA_FAILED', target: `user:${user.id}`, ip });
      return { status: 401, error: 'Invalid authentication code' };
    }

    pending2faLogins.delete(String(pendingToken));
    const { rawToken } = createSessionInDb(db, user, req);
    appendAuditLog(db, {
      actor: user,
      action: 'LOGIN_2FA_SUCCESS',
      target: `user:${user.id}`,
      ip,
      details: { usedRecovery }
    });
    return { status: 200, token: rawToken, payload: buildUserPayload(db, user) };
  });

  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  setSessionCookie(req, res, outcome.token);
  res.json({ token: outcome.token, ...outcome.payload });
}));

// Demo login strictly restricted to normal customer demo account — NEVER admin or owner
app.post('/api/auth/demo', authLimiter, asyncHandler(async (req, res) => {
  const outcome = await withDbMutation((db) => {
    const demoUser = db.users.find((u) => u.role === 'user' && u.status === 'active');
    if (!demoUser) return { status: 404, error: 'Demo customer account is unavailable' };
    const { rawToken } = createSessionInDb(db, demoUser, req);
    return { token: rawToken, payload: buildUserPayload(db, demoUser) };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  setSessionCookie(req, res, outcome.token);
  res.json({ token: outcome.token, ...outcome.payload });
}));

// Public signup strictly creates normal 'user' accounts — ignores any role/privilege fields
app.post('/api/auth/signup', authLimiter, asyncHandler(async (req, res) => {
  const { username, email, firstName, lastName, telephone, password, referralCode } = req.body || {};
  const site = loadSiteConfig();

  const cleanUser = String(username || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPass = String(password || '');

  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(cleanUser) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || cleanPass.length < 6) {
    return res.status(400).json({ error: 'Valid username (3-32 chars), email, and password (6+ chars) are required' });
  }

  const outcome = await withDbMutation((db) => {
    if (db.users.some((u) => u.username.toLowerCase() === cleanUser.toLowerCase() || u.email.toLowerCase() === cleanEmail)) {
      return { status: 409, error: 'Username or email already registered' };
    }

    if (referralCode) {
      const referrer = db.users.find((u) => u.referralCode === String(referralCode).trim().toUpperCase());
      if (referrer) {
        referrer.referralClicks += 1;
        referrer.referralSignups += 1;
        referrer.referralEarnings = Number((referrer.referralEarnings + 1.0).toFixed(2));
      }
    }

    const newUser = {
      id: db.nextIds.user++,
      username: cleanUser,
      email: cleanEmail,
      firstName: String(firstName || cleanUser).trim(),
      lastName: String(lastName || '').trim(),
      telephone: String(telephone || '').trim(),
      passwordHash: hashPassword(cleanPass),
      role: 'user', // Strictly hardcoded; never accepts client-provided role
      status: 'active',
      balance: Number(site.signupBonus || 0),
      spent: 0,
      tier: 'Starter Member',
      timezone: 'UTC',
      apiKey: generateApiKey(),
      referralCode: cleanUser.toUpperCase().slice(0, 6) + Math.floor(10 + Math.random() * 89),
      referralClicks: 0,
      referralSignups: 0,
      referralEarnings: 0,
      twoFactorEnabled: false,
      twoFactorSecretEnc: '',
      recoveryCodesHash: [],
      createdBy: null,
      lastLoginAt: new Date().toISOString(),
      createdAt: new Date().toISOString()
    };

    db.users.push(newUser);
    const { rawToken } = createSessionInDb(db, newUser, req);
    return { token: rawToken, payload: buildUserPayload(db, newUser) };
  });

  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  setSessionCookie(req, res, outcome.token);
  res.status(201).json({ token: outcome.token, ...outcome.payload });
}));

app.post('/api/auth/logout', asyncHandler(async (req, res) => {
  const { token } = extractSessionToken(req);
  if (token) {
    const tokenHash = hashToken(token);
    await withDbMutation((db) => {
      delete db.sessions[tokenHash];
    });
  }
  clearSessionCookie(req, res);
  res.json({ ok: true });
}));

// ==========================================
// Customer Orders (With Automatic External Provider Routing)
// ==========================================
app.post('/api/orders', requireAuth, asyncHandler(async (req, res) => {
  let placedOrderId = null;
  let userId = req.auth.user.id;

  const created = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    if (!user) return { error: 'User not found', status: 404 };
    try {
      const order = placeOrderRecord(db, user, req.body || {});
      placedOrderId = order.id;
      return { order };
    } catch (err) {
      return { error: err.message, status: 400 };
    }
  });

  if (created.error) return res.status(created.status).json({ error: created.error });

  // Automatically route to mapped external provider if applicable
  const finalPayload = await withDbMutation(async (db) => {
    const order = db.orders.find((o) => o.id === placedOrderId);
    const user = db.users.find((u) => u.id === userId);
    if (order && order.providerId) {
      await routeOrderToProvider(db, order);
    }
    return {
      order: user.role === 'owner' ? order : sanitizeOrderForCustomer(order),
      ...buildUserPayload(db, user)
    };
  });

  res.json(finalPayload);
}));

app.post('/api/orders/mass', requireAuth, asyncHandler(async (req, res) => {
  const lines = String(req.body?.lines || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return res.status(400).json({ error: 'Enter at least one mass order line' });
  const userId = req.auth.user.id;

  const batchResult = await withDbMutation(async (db) => {
    const user = db.users.find((u) => u.id === userId);
    const created = [];
    const errors = [];
    lines.forEach((line, idx) => {
      const parts = line.split('|').map((p) => p.trim());
      if (parts.length < 3) {
        errors.push(`Line ${idx + 1}: expected format service_id | link | quantity`);
        return;
      }
      try {
        const order = placeOrderRecord(db, user, {
          serviceId: parts[0],
          link: parts[1],
          quantity: parts[2]
        });
        created.push(order);
      } catch (err) {
        errors.push(`Line ${idx + 1}: ${err.message}`);
      }
    });

    for (const ord of created) {
      if (ord.providerId) {
        await routeOrderToProvider(db, ord);
      }
    }

    return { createdCount: created.length, errors, ...buildUserPayload(db, user) };
  });

  res.json(batchResult);
}));

app.post('/api/orders/:id/refill', requireAuth, asyncHandler(async (req, res) => {
  const orderId = Number(req.params.id);
  const userId = req.auth.user.id;
  const userRole = req.auth.user.role;

  const outcome = await withDbMutation(async (db) => {
    const user = db.users.find((u) => u.id === userId);
    const order = db.orders.find((o) => o.id === orderId && (o.userId === userId || userRole === 'owner' || userRole === 'admin'));
    if (!order) return { status: 404, error: 'Order not found' };

    if (order.providerId && order.externalOrderId) {
      const provider = db.apiProviders.find((p) => p.id === order.providerId && p.status === 'active');
      if (provider) {
        try {
          const rf = await smmClient.refillOrder(db, provider, order.externalOrderId);
          order.refillExternalId = rf.refillId;
          order.refillStatus = 'Refill Queued';
        } catch (err) {
          return { status: 400, error: `Refill request could not be processed: ${err.message}` };
        }
      } else {
        order.refillStatus = 'Refill Queued';
      }
    } else {
      order.refillStatus = 'Refill Queued';
    }

    return { message: `Refill requested for Order #${order.id}`, ...buildUserPayload(db, user) };
  });

  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/orders/:id/cancel', requireAuth, asyncHandler(async (req, res) => {
  const orderId = Number(req.params.id);
  const userId = req.auth.user.id;
  const userRole = req.auth.user.role;

  const outcome = await withDbMutation(async (db) => {
    const user = db.users.find((u) => u.id === userId);
    const order = db.orders.find((o) => o.id === orderId && (o.userId === userId || userRole === 'owner' || userRole === 'admin'));
    if (!order) return { status: 404, error: 'Order not found' };
    if (order.status === 'Completed' || order.status === 'Canceled') {
      return { status: 400, error: `Cannot cancel order in ${order.status} state` };
    }

    if (order.providerId && order.externalOrderId) {
      const provider = db.apiProviders.find((p) => p.id === order.providerId && p.status === 'active');
      if (provider) {
        try {
          await smmClient.cancelOrder(db, provider, order.externalOrderId);
        } catch (err) {
          return { status: 400, error: `Provider does not support cancellation for this order: ${err.message}` };
        }
      }
    }

    order.status = 'Canceled';
    const refunded = applyOrderRefundIfNeeded(db, order);
    return {
      message: `Order #${order.id} canceled${refunded > 0 ? ` & refunded $${refunded.toFixed(2)}` : ''}`,
      ...buildUserPayload(db, user)
    };
  });

  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/orders/:id/sync', requireAuth, asyncHandler(async (req, res) => {
  const orderId = Number(req.params.id);
  const userId = req.auth.user.id;
  const userRole = req.auth.user.role;

  const outcome = await withDbMutation(async (db) => {
    const user = db.users.find((u) => u.id === userId);
    const order = db.orders.find((o) => o.id === orderId && (o.userId === userId || userRole === 'owner' || userRole === 'admin'));
    if (!order) return { status: 404, error: 'Order not found' };

    if (order.providerId && order.externalOrderId) {
      const resSync = await syncRoutedOrders(db, { orderId: order.id });
      if (resSync.errors.length) {
        return { status: 502, error: 'Unable to sync status with upstream service right now' };
      }
    } else {
      // Local non-routed service progression
      if (order.status === 'Pending') {
        order.status = 'In Progress';
        order.remains = Math.floor(order.quantity * 0.45);
      } else if (order.status === 'In Progress') {
        order.status = 'Completed';
        order.remains = 0;
      }
    }

    return { message: `Order #${order.id} status: ${order.status}`, ...buildUserPayload(db, user) };
  });

  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

// ==========================================
// Subscriptions, Funds, Tickets, Child Panels, Affiliates
// ==========================================
app.post('/api/subscriptions', requireAuth, asyncHandler(async (req, res) => {
  const username = String(req.body?.username || '').trim();
  if (!username) return res.status(400).json({ error: 'Target username is required' });
  const userId = req.auth.user.id;

  const payload = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    const serviceName = String(req.body.serviceName || 'Instagram Auto-Likes [Upcoming Posts]').trim();
    const minQty = Math.max(20, Number(req.body.minQty) || 100);
    const maxQty = Math.max(minQty, Number(req.body.maxQty) || minQty + 100);
    const postsTotal = Math.min(100, Math.max(1, Number(req.body.postsTotal) || 10));
    const delayMins = Math.max(0, Number(req.body.delayMins) || 5);

    const sub = {
      id: db.nextIds.subscription++,
      userId: user.id,
      username: username.startsWith('@') ? username : '@' + username,
      serviceName,
      minQty,
      maxQty,
      postsUsed: 0,
      postsTotal,
      delayMins,
      status: 'Active',
      createdAt: new Date().toISOString()
    };
    db.subscriptions.unshift(sub);
    return { message: `Auto-subscription #${sub.id} created!`, ...buildUserPayload(db, user) };
  });
  res.json(payload);
}));

app.post('/api/subscriptions/:id/action', requireAuth, asyncHandler(async (req, res) => {
  const subId = Number(req.params.id);
  const userId = req.auth.user.id;
  const userRole = req.auth.user.role;
  const actionMap = { pause: 'Paused', resume: 'Active', stop: 'Stopped' };
  const nextStatus = actionMap[req.body?.action];
  if (!nextStatus) return res.status(400).json({ error: 'Invalid subscription action' });

  const outcome = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    const sub = db.subscriptions.find((s) => s.id === subId && (s.userId === userId || userRole === 'owner' || userRole === 'admin'));
    if (!sub) return { status: 404, error: 'Subscription not found' };
    sub.status = nextStatus;
    return { message: `Subscription #${sub.id} is now ${nextStatus}`, ...buildUserPayload(db, user) };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/funds/add', requireAuth, asyncHandler(async (req, res) => {
  const userId = req.auth.user.id;
  const outcome = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    const method = db.paymentMethods.find((m) => m.id === req.body?.methodId);
    const amount = Number(req.body?.amount);
    if (!method) return { status: 400, error: 'Select a valid payment method' };
    if (!Number.isFinite(amount) || amount < method.min || amount > method.max) {
      return { status: 400, error: `Amount must be between $${method.min} and $${method.max}` };
    }
    const bonus = Number(((amount * (method.bonusPct || 0)) / 100).toFixed(2));
    const totalCredited = Number((amount + bonus).toFixed(2));
    user.balance = Number((user.balance + totalCredited).toFixed(4));

    const payment = {
      id: db.nextIds.payment++,
      userId: user.id,
      method: method.name,
      amount,
      bonus,
      totalCredited,
      txId: String(req.body.transactionId || ('SPS-' + crypto.randomBytes(4).toString('hex').toUpperCase())),
      status: 'Completed',
      createdAt: new Date().toISOString()
    };
    db.payments.unshift(payment);
    return { payment, ...buildUserPayload(db, user) };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/funds/transfer', requireAuth, asyncHandler(async (req, res) => {
  const targetName = String(req.body?.username || '').trim().toLowerCase();
  const amount = Number(req.body?.amount);
  const userId = req.auth.user.id;
  if (!targetName) return res.status(400).json({ error: 'Recipient username is required' });
  if (!Number.isFinite(amount) || amount < 1) return res.status(400).json({ error: 'Minimum transfer is $1.00' });

  const outcome = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    const recipient = db.users.find((u) => u.username.toLowerCase() === targetName && u.status === 'active');
    if (!recipient) return { status: 404, error: `User "${targetName}" not found` };
    if (recipient.id === user.id) return { status: 400, error: 'Cannot transfer funds to yourself' };
    const fee = Number((amount * 0.03).toFixed(2));
    const totalDebit = Number((amount + fee).toFixed(2));
    if (user.balance < totalDebit) return { status: 400, error: `Insufficient balance ($${totalDebit.toFixed(2)} incl. 3% fee)` };

    user.balance = Number((user.balance - totalDebit).toFixed(4));
    recipient.balance = Number((recipient.balance + amount).toFixed(4));
    db.payments.unshift({
      id: db.nextIds.payment++,
      userId: user.id,
      method: `Transfer to @${recipient.username}`,
      amount: -totalDebit,
      bonus: 0,
      totalCredited: -totalDebit,
      txId: 'XFER-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
      status: 'Completed',
      createdAt: new Date().toISOString()
    });
    return { message: `Transferred $${amount.toFixed(2)} to @${recipient.username}`, ...buildUserPayload(db, user) };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/tickets', requireAuth, asyncHandler(async (req, res) => {
  const { subject, category, message } = req.body || {};
  if (!subject || !message) return res.status(400).json({ error: 'Subject and message are required' });
  const userId = req.auth.user.id;

  const payload = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    const ticket = {
      id: db.nextIds.ticket++,
      userId: user.id,
      subject: String(subject).trim(),
      category: String(category || 'Order'),
      status: 'Pending',
      updatedAt: new Date().toISOString(),
      messages: [{ sender: user.username, role: 'user', text: String(message).trim(), time: new Date().toISOString() }]
    };
    db.tickets.unshift(ticket);
    return { ticket, ...buildUserPayload(db, user) };
  });
  res.json(payload);
}));

app.post('/api/tickets/:id/reply', requireAuth, asyncHandler(async (req, res) => {
  const ticketId = Number(req.params.id);
  const text = String(req.body?.message || '').trim();
  if (!text) return res.status(400).json({ error: 'Reply message cannot be empty' });
  const userId = req.auth.user.id;
  const isStaff = req.auth.user.role === 'owner' || req.auth.user.role === 'admin';

  const outcome = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    const ticket = db.tickets.find((t) => t.id === ticketId && (t.userId === userId || isStaff));
    if (!ticket) return { status: 404, error: 'Ticket not found' };
    ticket.messages.push({
      sender: isStaff ? 'StarproSMM Support' : user.username,
      role: isStaff ? 'admin' : 'user',
      text,
      time: new Date().toISOString()
    });
    ticket.status = isStaff ? 'Answered' : 'Pending';
    ticket.updatedAt = new Date().toISOString();
    return { ticket, ...buildUserPayload(db, user) };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/tickets/:id/status', requireAuth, asyncHandler(async (req, res) => {
  const ticketId = Number(req.params.id);
  const userId = req.auth.user.id;
  const isStaff = req.auth.user.role === 'owner' || req.auth.user.role === 'admin';

  const outcome = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    const ticket = db.tickets.find((t) => t.id === ticketId && (t.userId === userId || isStaff));
    if (!ticket) return { status: 404, error: 'Ticket not found' };
    ticket.status = req.body?.status === 'Closed' ? 'Closed' : 'Pending';
    ticket.updatedAt = new Date().toISOString();
    return { message: `Ticket #${ticket.id} marked ${ticket.status}`, ...buildUserPayload(db, user) };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/child-panels', requireAuth, asyncHandler(async (req, res) => {
  const site = loadSiteConfig();
  const domain = String(req.body?.domain || '').trim().toLowerCase();
  const currency = String(req.body?.currency || 'USD');
  const price = Number(site.childPanelPrice || 15);
  if (!domain || !domain.includes('.')) return res.status(400).json({ error: 'Enter a valid domain name (e.g. panel.yourdomain.com)' });
  const userId = req.auth.user.id;

  const outcome = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    if (user.balance < price) return { status: 400, error: `Insufficient balance ($${price.toFixed(2)} required)` };
    user.balance = Number((user.balance - price).toFixed(4));
    user.spent = Number((user.spent + price).toFixed(4));
    const panel = {
      id: db.nextIds.childPanel++,
      userId: user.id,
      domain,
      currency,
      price,
      status: 'Active',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30 * 86400000).toISOString()
    };
    db.childPanels.unshift(panel);
    return { panel, ...buildUserPayload(db, user) };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/affiliates/payout', requireAuth, asyncHandler(async (req, res) => {
  const site = loadSiteConfig();
  const min = Number(site.referralMinPayout || 10);
  const userId = req.auth.user.id;
  const outcome = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    if (user.referralEarnings < min) return { status: 400, error: `Minimum affiliate payout is $${min.toFixed(2)}` };
    const amount = user.referralEarnings;
    user.balance = Number((user.balance + amount).toFixed(4));
    user.referralEarnings = 0;
    return { message: `$${amount.toFixed(2)} transferred to your wallet!`, ...buildUserPayload(db, user) };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

// ==========================================
// Account Settings, Security, Sessions & 2FA
// ==========================================
app.post('/api/account/password', requireAuth, asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  const userId = req.auth.user.id;
  const currentHash = req.auth.tokenHash;

  const outcome = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    if (!verifyPassword(currentPassword, user.passwordHash)) {
      return { status: 400, error: 'Current password is incorrect' };
    }
    if (!newPassword || String(newPassword).length < 6) {
      return { status: 400, error: 'New password must be at least 6 characters' };
    }
    user.passwordHash = hashPassword(newPassword);
    revokeUserSessions(db, user.id, currentHash);
    appendAuditLog(db, { actor: user, action: 'PASSWORD_CHANGED', target: `user:${user.id}`, ip: getClientIp(req) });
    return { message: 'Password updated successfully (other sessions signed out)' };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/account/timezone', requireAuth, asyncHandler(async (req, res) => {
  const userId = req.auth.user.id;
  const payload = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    user.timezone = String(req.body?.timezone || 'UTC');
    return { message: 'Timezone saved', ...buildUserPayload(db, user) };
  });
  res.json(payload);
}));

app.post('/api/account/apikey', requireAuth, asyncHandler(async (req, res) => {
  const userId = req.auth.user.id;
  const payload = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    user.apiKey = generateApiKey();
    appendAuditLog(db, { actor: user, action: 'USER_APIKEY_ROTATED', target: `user:${user.id}`, ip: getClientIp(req) });
    return { message: 'New API Key generated', ...buildUserPayload(db, user) };
  });
  res.json(payload);
}));

// Strictly allows updating safe profile fields only — NEVER role, status, or balance
app.post('/api/account/profile', requireAuth, asyncHandler(async (req, res) => {
  const { firstName, lastName, telephone } = req.body || {};
  const userId = req.auth.user.id;
  const payload = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    if (firstName !== undefined) user.firstName = String(firstName).trim().slice(0, 80);
    if (lastName !== undefined) user.lastName = String(lastName).trim().slice(0, 80);
    if (telephone !== undefined) user.telephone = String(telephone).trim().slice(0, 40);
    return { message: 'Profile updated', ...buildUserPayload(db, user) };
  });
  res.json(payload);
}));

app.get('/api/account/sessions', requireAuth, asyncHandler(async (req, res) => {
  const db = await loadDb();
  const list = Object.entries(db.sessions)
    .filter(([, s]) => s.userId === req.auth.user.id)
    .map(([hashKey, s]) => ({
      id: hashKey.slice(0, 12),
      ip: s.ip || 'unknown',
      userAgent: s.userAgent || '',
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
      isCurrent: hashKey === req.auth.tokenHash
    }));
  res.json({ sessions: list });
}));

app.post('/api/account/sessions/revoke-all', requireAuth, asyncHandler(async (req, res) => {
  const userId = req.auth.user.id;
  const currentHash = req.auth.tokenHash;
  await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    revokeUserSessions(db, userId, currentHash);
    appendAuditLog(db, { actor: user, action: 'SESSIONS_REVOKED_OTHERS', target: `user:${userId}`, ip: getClientIp(req) });
  });
  res.json({ message: 'All other active sessions have been signed out.' });
}));

app.post('/api/account/2fa/setup', requireAuth, asyncHandler(async (req, res) => {
  const site = loadSiteConfig();
  const secret = generateTotpSecret();
  const otpauthUri = buildOtpAuthUri(site.brandName || 'StarproSMM', req.auth.user.email || req.auth.user.username, secret);
  const qrDataUrl = await QRCode.toDataURL(otpauthUri, { width: 220, margin: 1 });
  pending2faSetups.set(req.auth.user.id, { secret, expiresAt: Date.now() + 10 * 60 * 1000 });
  res.json({ secret, otpauthUri, qrDataUrl });
}));

app.post('/api/account/2fa/verify', requireAuth, asyncHandler(async (req, res) => {
  const { code } = req.body || {};
  const pending = pending2faSetups.get(req.auth.user.id);
  if (!pending || pending.expiresAt < Date.now()) {
    return res.status(400).json({ error: '2FA setup expired. Click "Setup 2FA" to generate a new QR code.' });
  }
  if (!verifyTotpCode(pending.secret, code)) {
    return res.status(400).json({ error: 'Invalid 6-digit authenticator code. Please try again.' });
  }

  const recoveryCodes = generateRecoveryCodes(8);
  const userId = req.auth.user.id;

  const payload = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    user.twoFactorEnabled = true;
    user.twoFactorSecretEnc = encryptSecret(pending.secret);
    user.recoveryCodesHash = recoveryCodes.map(hashRecoveryCode);
    pending2faSetups.delete(userId);
    appendAuditLog(db, { actor: user, action: '2FA_ENABLED', target: `user:${user.id}`, ip: getClientIp(req) });
    return { message: 'Two-Factor Authentication enabled!', recoveryCodes, ...buildUserPayload(db, user) };
  });

  res.json(payload);
}));

app.post('/api/account/2fa/disable', requireAuth, asyncHandler(async (req, res) => {
  const { password, code } = req.body || {};
  const userId = req.auth.user.id;

  const outcome = await withDbMutation((db) => {
    const user = db.users.find((u) => u.id === userId);
    if (!verifyPassword(password, user.passwordHash)) {
      return { status: 400, error: 'Current password is incorrect' };
    }
    if (user.twoFactorEnabled && user.twoFactorSecretEnc) {
      const secret = decryptSecret(user.twoFactorSecretEnc);
      const okTotp = verifyTotpCode(secret, code);
      const hashedRec = hashRecoveryCode(code);
      const okRec = (user.recoveryCodesHash || []).includes(hashedRec);
      if (!okTotp && !okRec) {
        return { status: 400, error: 'Valid 6-digit 2FA code or recovery code is required' };
      }
    }
    user.twoFactorEnabled = false;
    user.twoFactorSecretEnc = '';
    user.recoveryCodesHash = [];
    appendAuditLog(db, { actor: user, action: '2FA_DISABLED', target: `user:${user.id}`, ip: getClientIp(req) });
    return { message: 'Two-Factor Authentication disabled', ...buildUserPayload(db, user) };
  });

  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

// ==========================================
// Delegated Admin Operations (Owner + Approved Admins)
// ==========================================
app.post('/api/admin/orders/:id/status', requireAdmin, asyncHandler(async (req, res) => {
  const orderId = Number(req.params.id);
  const actorId = req.auth.user.id;

  const outcome = await withDbMutation((db) => {
    const actor = db.users.find((u) => u.id === actorId);
    const order = db.orders.find((o) => o.id === orderId);
    if (!order) return { status: 404, error: 'Order not found' };
    const allowed = ['Pending', 'In Progress', 'Processing', 'Partial', 'Completed', 'Canceled'];
    const nextStatus = String(req.body?.status || order.status);
    if (!allowed.includes(nextStatus)) return { status: 400, error: 'Invalid order status' };
    const prevStatus = order.status;
    order.status = nextStatus;
    if (order.status === 'Completed') order.remains = 0;
    if (order.status === 'Canceled') applyOrderRefundIfNeeded(db, order);
    appendAuditLog(db, {
      actor,
      action: 'ORDER_STATUS_UPDATED',
      target: `order:${order.id}`,
      ip: getClientIp(req),
      details: { from: prevStatus, to: nextStatus }
    });
    return { message: `Order #${order.id} set to ${order.status}`, ...buildUserPayload(db, actor) };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/admin/users/:id/balance', requireAdmin, asyncHandler(async (req, res) => {
  const targetId = Number(req.params.id);
  const delta = Number(req.body?.amount);
  if (!Number.isFinite(delta) || Math.abs(delta) > 100000) return res.status(400).json({ error: 'Invalid amount' });
  const actorId = req.auth.user.id;

  const outcome = await withDbMutation((db) => {
    const actor = db.users.find((u) => u.id === actorId);
    const target = db.users.find((u) => u.id === targetId);
    if (!target) return { status: 404, error: 'User not found' };
    if (target.role === 'owner' && actor.role !== 'owner') {
      return { status: 403, error: 'Cannot modify panel owner account' };
    }
    target.balance = Math.max(0, Number((target.balance + delta).toFixed(4)));
    appendAuditLog(db, {
      actor,
      action: 'USER_BALANCE_ADJUSTED',
      target: `user:${target.id}`,
      ip: getClientIp(req),
      details: { username: target.username, delta, newBalance: target.balance }
    });
    return { message: `Updated ${target.username} balance to $${target.balance.toFixed(2)}`, ...buildUserPayload(db, actor) };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/admin/branding', requireOwner, asyncHandler(async (req, res) => {
  const site = loadSiteConfig();
  const { brandName, domain, supportEmail, tagline } = req.body || {};
  if (brandName) site.brandName = String(brandName).trim();
  if (domain) site.domain = String(domain).trim();
  if (supportEmail) site.supportEmail = String(supportEmail).trim();
  if (tagline) site.tagline = String(tagline).trim();
  saveSiteConfig(site);
  await withDbMutation((db) => {
    const actor = db.users.find((u) => u.id === req.auth.user.id);
    appendAuditLog(db, { actor, action: 'SITE_BRANDING_UPDATED', target: 'site.json', ip: getClientIp(req), details: { brandName: site.brandName, domain: site.domain } });
  });
  res.json({ message: 'Branding config updated', site });
}));

app.post('/api/admin/services', requireOwner, asyncHandler(async (req, res) => {
  const { categoryId, name, rate, min, max, speed, description } = req.body || {};
  if (!name || !Number(rate) || Number(rate) <= 0) return res.status(400).json({ error: 'Service name and positive rate are required' });
  const actorId = req.auth.user.id;

  const payload = await withDbMutation((db) => {
    const actor = db.users.find((u) => u.id === actorId);
    const srv = {
      id: db.nextIds.service++,
      categoryId: Number(categoryId) || 1,
      name: String(name).trim(),
      rate: Number(Number(rate).toFixed(4)),
      min: Math.max(10, Number(min) || 50),
      max: Math.max(100, Number(max) || 100000),
      speed: String(speed || '10K/Day'),
      avgTime: '15 mins',
      refill: true,
      cancel: true,
      dripfeed: true,
      tags: ['Manual'],
      description: String(description || 'Added via StarproSMM Owner Control Center.'),
      active: true,
      providerId: null,
      externalServiceId: null,
      providerRate: null,
      markupPct: null,
      priceLocked: true,
      manualDisabled: false,
      lastSyncedAt: null
    };
    db.services.push(srv);
    appendAuditLog(db, { actor, action: 'MANUAL_SERVICE_CREATED', target: `service:${srv.id}`, ip: getClientIp(req), details: { name: srv.name, rate: srv.rate } });
    return { message: `Service #${srv.id} added!`, services: db.services, ...buildUserPayload(db, actor) };
  });
  res.json(payload);
}));

// ==========================================
// OWNER-ONLY Control Center: Overview, Admin RBAC, API V2, Sync, Routing, Audits
// ==========================================
app.get('/api/owner/overview', requireOwner, asyncHandler(async (req, res) => {
  const db = await loadDb();
  const providers = db.apiProviders.map((p) => sanitizeProviderForOwner(p, db));
  const providerNameById = Object.fromEntries(db.apiProviders.map((p) => [p.id, p.name]));

  const mappedServices = db.services.map((s) => ({
    ...s,
    providerName: s.providerId ? (providerNameById[s.providerId] || `Provider #${s.providerId}`) : 'Local / Manual',
    categoryName: (db.categories.find((c) => c.id === s.categoryId) || {}).name || 'General'
  }));

  const routedOrders = db.orders
    .filter((o) => o.providerId || o.routingStatus !== 'local')
    .slice(0, 150)
    .map((o) => ({
      ...o,
      providerName: o.providerId ? (providerNameById[o.providerId] || `Provider #${o.providerId}`) : 'Local',
      customerUsername: (db.users.find((u) => u.id === o.userId) || {}).username || `User #${o.userId}`
    }));

  const admins = db.users
    .filter((u) => u.role === 'owner' || u.role === 'admin')
    .map(sanitizeUser);

  res.json({
    storageEngine: getStorageEngineName(),
    ownerMeta: db.ownerMeta,
    adapters: smmClient.listAdapters(),
    providers,
    services: mappedServices,
    routedOrders,
    admins,
    syncHistory: db.syncHistory.slice(0, 80),
    apiLogs: db.apiLogs.slice(0, 120),
    auditLogs: db.auditLogs.slice(0, 150)
  });
}));

app.post('/api/owner/settings', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const { globalMarkupPct, defaultSyncIntervalMins, autoSyncOrdersEnabled } = req.body || {};
  const actorId = req.auth.user.id;

  const ownerMeta = await withDbMutation((db) => {
    const actor = db.users.find((u) => u.id === actorId);
    if (globalMarkupPct !== undefined && Number.isFinite(Number(globalMarkupPct))) {
      db.ownerMeta.globalMarkupPct = Math.max(0, Math.min(1000, Number(globalMarkupPct)));
    }
    if (defaultSyncIntervalMins !== undefined && Number.isFinite(Number(defaultSyncIntervalMins))) {
      db.ownerMeta.defaultSyncIntervalMins = Math.max(5, Math.min(1440, Math.round(Number(defaultSyncIntervalMins))));
    }
    if (autoSyncOrdersEnabled !== undefined) {
      db.ownerMeta.autoSyncOrdersEnabled = Boolean(autoSyncOrdersEnabled);
    }
    appendAuditLog(db, { actor, action: 'OWNER_SETTINGS_UPDATED', target: 'ownerMeta', ip: getClientIp(req), details: db.ownerMeta });
    return db.ownerMeta;
  });

  res.json({ message: 'Owner automation & margin settings saved', ownerMeta });
}));

// --- Owner-Only Admin Team RBAC ---
app.post('/api/owner/admins', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const { username, email, firstName, lastName, password, status } = req.body || {};
  const cleanUser = String(username || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPass = String(password || '');

  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(cleanUser)) return res.status(400).json({ error: 'Invalid admin username (3-32 chars)' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) return res.status(400).json({ error: 'Valid admin email required' });
  if (cleanPass.length < 8) return res.status(400).json({ error: 'Admin password must be at least 8 characters' });

  const initialStatus = status === 'pending' ? 'pending' : 'active';
  const actorId = req.auth.user.id;

  const outcome = await withDbMutation((db) => {
    const actor = db.users.find((u) => u.id === actorId);
    if (db.users.some((u) => u.username.toLowerCase() === cleanUser.toLowerCase() || u.email.toLowerCase() === cleanEmail)) {
      return { status: 409, error: 'Username or email already exists' };
    }
    const adminUser = {
      id: db.nextIds.user++,
      username: cleanUser,
      email: cleanEmail,
      firstName: String(firstName || cleanUser).trim(),
      lastName: String(lastName || '').trim(),
      telephone: '',
      passwordHash: hashPassword(cleanPass),
      role: 'admin', // Never allows creating a second 'owner'
      status: initialStatus,
      balance: 0,
      spent: 0,
      tier: 'Delegated Admin',
      timezone: 'UTC',
      apiKey: generateApiKey(),
      referralCode: cleanUser.toUpperCase().slice(0, 6) + Math.floor(10 + Math.random() * 89),
      referralClicks: 0,
      referralSignups: 0,
      referralEarnings: 0,
      twoFactorEnabled: false,
      twoFactorSecretEnc: '',
      recoveryCodesHash: [],
      createdBy: actor.id,
      lastLoginAt: null,
      createdAt: new Date().toISOString()
    };
    db.users.push(adminUser);
    appendAuditLog(db, {
      actor,
      action: 'ADMIN_CREATED',
      target: `user:${adminUser.id}`,
      ip: getClientIp(req),
      details: { username: adminUser.username, status: adminUser.status }
    });
    return { admin: sanitizeUser(adminUser) };
  });

  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.status(201).json({ message: `Admin "${outcome.admin.username}" created`, admin: outcome.admin });
}));

app.post('/api/owner/admins/:id/status', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const targetId = Number(req.params.id);
  const nextStatus = String(req.body?.status || '').trim();
  if (!['active', 'pending', 'suspended'].includes(nextStatus)) {
    return res.status(400).json({ error: 'Status must be active, pending, or suspended' });
  }
  const actorId = req.auth.user.id;

  const outcome = await withDbMutation((db) => {
    const actor = db.users.find((u) => u.id === actorId);
    const target = db.users.find((u) => u.id === targetId && u.role === 'admin');
    if (!target) return { status: 404, error: 'Delegated administrator not found' };
    target.status = nextStatus;
    if (nextStatus !== 'active') revokeUserSessions(db, target.id);
    appendAuditLog(db, {
      actor,
      action: 'ADMIN_STATUS_CHANGED',
      target: `user:${target.id}`,
      ip: getClientIp(req),
      details: { username: target.username, status: nextStatus }
    });
    return { message: `Admin "${target.username}" is now ${nextStatus}`, admin: sanitizeUser(target) };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.delete('/api/owner/admins/:id', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const targetId = Number(req.params.id);
  const actorId = req.auth.user.id;

  const outcome = await withDbMutation((db) => {
    const actor = db.users.find((u) => u.id === actorId);
    const idx = db.users.findIndex((u) => u.id === targetId && u.role === 'admin');
    if (idx === -1) return { status: 404, error: 'Delegated administrator not found (owner account cannot be removed)' };
    const [removed] = db.users.splice(idx, 1);
    revokeUserSessions(db, removed.id);
    appendAuditLog(db, {
      actor,
      action: 'ADMIN_REMOVED',
      target: `user:${removed.id}`,
      ip: getClientIp(req),
      details: { username: removed.username }
    });
    return { message: `Administrator "${removed.username}" removed` };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

// --- Owner-Only API V2 External Providers ---
app.post('/api/owner/providers', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const { name, apiUrl, apiKey, apiVersion, status, adapterType, defaultMarkupPct, autoSyncEnabled, syncIntervalMins } = req.body || {};
  const cleanName = String(name || '').trim();
  const cleanKey = String(apiKey || '').trim();
  if (!cleanName || cleanName.length < 2) return res.status(400).json({ error: 'Provider name is required' });
  if (!cleanKey || cleanKey.length < 6) return res.status(400).json({ error: 'Valid API key is required' });

  let safeUrl;
  try {
    safeUrl = validateProviderUrlSyntax(apiUrl).toString();
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  // Enforce DNS SSRF check on creation too
  try {
    await assertSafeProviderUrl(safeUrl);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  const actorId = req.auth.user.id;
  const result = await withDbMutation((db) => {
    const actor = db.users.find((u) => u.id === actorId);
    const now = new Date().toISOString();
    const provider = {
      id: db.nextIds.provider++,
      name: cleanName,
      adapterType: String(adapterType || 'standard-v2'),
      apiUrl: safeUrl,
      apiKeyEnc: encryptSecret(cleanKey),
      apiKeyMask: maskApiKey(cleanKey),
      apiVersion: String(apiVersion || 'v2').trim(),
      status: status === 'disabled' ? 'disabled' : 'active',
      balance: 0,
      currency: 'USD',
      defaultMarkupPct: Number.isFinite(Number(defaultMarkupPct)) ? Math.max(0, Number(defaultMarkupPct)) : Number(db.ownerMeta.globalMarkupPct || 30),
      autoSyncEnabled: autoSyncEnabled !== false,
      syncIntervalMins: Math.max(5, Math.min(1440, Number(syncIntervalMins) || Number(db.ownerMeta.defaultSyncIntervalMins || 15))),
      lastSyncAt: null,
      lastBalanceAt: null,
      lastError: '',
      createdAt: now,
      updatedAt: now
    };
    db.apiProviders.push(provider);
    appendAuditLog(db, {
      actor,
      action: 'PROVIDER_ADDED',
      target: `provider:${provider.id}`,
      ip: getClientIp(req),
      details: { name: provider.name, apiUrl: provider.apiUrl, apiVersion: provider.apiVersion }
    });
    return { provider: sanitizeProviderForOwner(provider, db) };
  });

  res.status(201).json({ message: `Provider "${result.provider.name}" added securely`, provider: result.provider });
}));

app.put('/api/owner/providers/:id', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const providerId = Number(req.params.id);
  const { name, apiUrl, apiKey, apiVersion, status, adapterType, defaultMarkupPct, autoSyncEnabled, syncIntervalMins } = req.body || {};

  let validatedUrl = null;
  if (apiUrl !== undefined && String(apiUrl).trim()) {
    try {
      validatedUrl = await assertSafeProviderUrl(apiUrl);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  }

  const actorId = req.auth.user.id;
  const outcome = await withDbMutation((db) => {
    const actor = db.users.find((u) => u.id === actorId);
    const provider = db.apiProviders.find((p) => p.id === providerId);
    if (!provider) return { status: 404, error: 'Provider not found' };

    if (name !== undefined && String(name).trim()) provider.name = String(name).trim();
    if (validatedUrl) provider.apiUrl = validatedUrl;
    if (apiKey !== undefined && String(apiKey).trim().length >= 6) {
      const cleanKey = String(apiKey).trim();
      provider.apiKeyEnc = encryptSecret(cleanKey);
      provider.apiKeyMask = maskApiKey(cleanKey);
    }
    if (apiVersion !== undefined && String(apiVersion).trim()) provider.apiVersion = String(apiVersion).trim();
    if (adapterType !== undefined && String(adapterType).trim()) provider.adapterType = String(adapterType).trim();
    if (status === 'active' || status === 'disabled') provider.status = status;
    if (defaultMarkupPct !== undefined && Number.isFinite(Number(defaultMarkupPct))) {
      provider.defaultMarkupPct = Math.max(0, Math.min(1000, Number(defaultMarkupPct)));
    }
    if (autoSyncEnabled !== undefined) provider.autoSyncEnabled = Boolean(autoSyncEnabled);
    if (syncIntervalMins !== undefined && Number.isFinite(Number(syncIntervalMins))) {
      provider.syncIntervalMins = Math.max(5, Math.min(1440, Math.round(Number(syncIntervalMins))));
    }
    provider.updatedAt = new Date().toISOString();

    appendAuditLog(db, {
      actor,
      action: 'PROVIDER_UPDATED',
      target: `provider:${provider.id}`,
      ip: getClientIp(req),
      details: { name: provider.name, status: provider.status, keyRotated: Boolean(apiKey && String(apiKey).trim()) }
    });
    return { message: `Provider "${provider.name}" updated`, provider: sanitizeProviderForOwner(provider, db) };
  });

  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/owner/providers/:id/toggle', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const providerId = Number(req.params.id);
  const actorId = req.auth.user.id;
  const outcome = await withDbMutation((db) => {
    const actor = db.users.find((u) => u.id === actorId);
    const provider = db.apiProviders.find((p) => p.id === providerId);
    if (!provider) return { status: 404, error: 'Provider not found' };
    provider.status = provider.status === 'active' ? 'disabled' : 'active';
    provider.updatedAt = new Date().toISOString();
    appendAuditLog(db, { actor, action: 'PROVIDER_TOGGLED', target: `provider:${provider.id}`, ip: getClientIp(req), details: { status: provider.status } });
    return { message: `${provider.name} is now ${provider.status}`, provider: sanitizeProviderForOwner(provider, db) };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.delete('/api/owner/providers/:id', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const providerId = Number(req.params.id);
  const actorId = req.auth.user.id;
  const outcome = await withDbMutation((db) => {
    const actor = db.users.find((u) => u.id === actorId);
    const idx = db.apiProviders.findIndex((p) => p.id === providerId);
    if (idx === -1) return { status: 404, error: 'Provider not found' };
    const [removed] = db.apiProviders.splice(idx, 1);
    // Deactivate services mapped to the deleted provider
    db.services.forEach((s) => {
      if (s.providerId === removed.id) {
        s.providerId = null;
        s.externalServiceId = null;
        s.active = false;
      }
    });
    appendAuditLog(db, { actor, action: 'PROVIDER_DELETED', target: `provider:${removed.id}`, ip: getClientIp(req), details: { name: removed.name } });
    return { message: `Provider "${removed.name}" deleted and linked services deactivated` };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/owner/providers/:id/test', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const providerId = Number(req.params.id);
  const outcome = await withDbMutation(async (db) => {
    const provider = db.apiProviders.find((p) => p.id === providerId);
    if (!provider) return { status: 404, error: 'Provider not found' };
    try {
      const testRes = await smmClient.testConnection(db, provider);
      provider.balance = testRes.balance;
      provider.currency = testRes.currency;
      provider.lastBalanceAt = new Date().toISOString();
      provider.lastError = '';
      provider.updatedAt = new Date().toISOString();
      return {
        ok: true,
        message: `Connected to ${provider.name}! Balance: ${testRes.balance.toFixed(2)} ${testRes.currency} (${testRes.serviceCount} services, ${testRes.latencyMs}ms)`,
        ...testRes,
        provider: sanitizeProviderForOwner(provider, db)
      };
    } catch (err) {
      provider.lastError = err.message;
      provider.updatedAt = new Date().toISOString();
      return { status: 502, error: `Connection test failed: ${err.message}` };
    }
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/owner/providers/:id/balance', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const providerId = Number(req.params.id);
  const outcome = await withDbMutation(async (db) => {
    const provider = db.apiProviders.find((p) => p.id === providerId);
    if (!provider) return { status: 404, error: 'Provider not found' };
    try {
      const bal = await smmClient.getBalance(db, provider);
      provider.balance = bal.balance;
      provider.currency = bal.currency;
      provider.lastBalanceAt = new Date().toISOString();
      provider.lastError = '';
      return {
        message: `${provider.name} balance: ${bal.balance.toFixed(2)} ${bal.currency}`,
        balance: bal.balance,
        currency: bal.currency,
        provider: sanitizeProviderForOwner(provider, db)
      };
    } catch (err) {
      provider.lastError = err.message;
      return { status: 502, error: `Balance check failed: ${err.message}` };
    }
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/owner/providers/:id/fetch-services', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const providerId = Number(req.params.id);
  const outcome = await withDbMutation(async (db) => {
    const provider = db.apiProviders.find((p) => p.id === providerId);
    if (!provider) return { status: 404, error: 'Provider not found' };
    try {
      const fetched = await smmClient.getServices(db, provider);
      const existingByExt = new Map(
        db.services
          .filter((s) => s.providerId === provider.id && s.externalServiceId !== null)
          .map((s) => [String(s.externalServiceId), s])
      );
      const markup = Number(provider.defaultMarkupPct ?? db.ownerMeta.globalMarkupPct ?? 30);
      const annotated = fetched.services.map((ext) => {
        const mapped = existingByExt.get(String(ext.externalServiceId));
        return {
          ...ext,
          previewSellingRate: calculateSellingRate(ext.rate, markup),
          alreadyImported: Boolean(mapped),
          internalServiceId: mapped ? mapped.id : null
        };
      });
      provider.lastError = '';
      return {
        provider: sanitizeProviderForOwner(provider, db),
        latencyMs: fetched.latencyMs,
        services: annotated
      };
    } catch (err) {
      provider.lastError = err.message;
      return { status: 502, error: `Failed to fetch services: ${err.message}` };
    }
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/owner/providers/:id/import-services', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const providerId = Number(req.params.id);
  const { selectedExternalIds, importAll, markupPct } = req.body || {};
  const actorId = req.auth.user.id;

  const outcome = await withDbMutation(async (db) => {
    const actor = db.users.find((u) => u.id === actorId);
    const provider = db.apiProviders.find((p) => p.id === providerId);
    if (!provider) return { status: 404, error: 'Provider not found' };

    try {
      const fetched = await smmClient.getServices(db, provider);
      const resImport = importServicesFromCatalog(db, provider, fetched.services, {
        selectedExternalIds,
        importAll,
        markupPct
      });
      provider.lastSyncAt = new Date().toISOString();
      provider.lastError = '';
      appendAuditLog(db, {
        actor,
        action: 'PROVIDER_SERVICES_IMPORTED',
        target: `provider:${provider.id}`,
        ip: getClientIp(req),
        details: { importedCount: resImport.importedCount, skippedDuplicates: resImport.skippedDuplicates }
      });
      return {
        message: `Imported ${resImport.importedCount} services (${resImport.skippedDuplicates} duplicates skipped)`,
        ...resImport
      };
    } catch (err) {
      provider.lastError = err.message;
      return { status: 502, error: `Service import failed: ${err.message}` };
    }
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/owner/providers/:id/sync', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const providerId = Number(req.params.id);
  const forceOverwritePrices = Boolean(req.body?.forceOverwritePrices);
  const actorId = req.auth.user.id;

  const outcome = await withDbMutation(async (db) => {
    const actor = db.users.find((u) => u.id === actorId);
    const provider = db.apiProviders.find((p) => p.id === providerId);
    if (!provider) return { status: 404, error: 'Provider not found' };

    const history = await syncProviderServices(db, provider, {
      triggerType: 'manual',
      forceOverwritePrices
    });
    appendAuditLog(db, {
      actor,
      action: 'PROVIDER_SYNCED',
      target: `provider:${provider.id}`,
      ip: getClientIp(req),
      details: { status: history.status, updated: history.updatedCount, deactivated: history.deactivatedCount, forceOverwritePrices }
    });
    if (history.status === 'failed') {
      return { status: 502, error: `Sync failed: ${history.error}`, history };
    }
    return {
      message: `Synced ${provider.name}: ${history.updatedCount} updated, ${history.deactivatedCount} deactivated, ${history.priceLockedSkipped} manual prices preserved`,
      history
    };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error, history: outcome.history });
  res.json(outcome);
}));

app.post('/api/owner/sync-all', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const forceOverwritePrices = Boolean(req.body?.forceOverwritePrices);
  const actorId = req.auth.user.id;

  const summary = await withDbMutation(async (db) => {
    const actor = db.users.find((u) => u.id === actorId);
    const activeProviders = db.apiProviders.filter((p) => p.status === 'active');
    const results = [];
    for (const provider of activeProviders) {
      const h = await syncProviderServices(db, provider, {
        triggerType: 'manual-all',
        forceOverwritePrices
      });
      results.push(h);
    }
    appendAuditLog(db, {
      actor,
      action: 'ALL_PROVIDERS_SYNCED',
      target: `providers:${activeProviders.length}`,
      ip: getClientIp(req),
      details: { count: activeProviders.length, failed: results.filter((r) => r.status === 'failed').length }
    });
    return results;
  });

  const okCount = summary.filter((r) => r.status === 'success').length;
  const failCount = summary.filter((r) => r.status === 'failed').length;
  res.json({
    message: summary.length
      ? `Synced ${okCount}/${summary.length} active providers${failCount ? ` (${failCount} failed)` : ''}`
      : 'No active providers configured to sync',
    results: summary
  });
}));

// --- Owner-Only Individual Service Management & Price Lock ---
app.put('/api/owner/services/:id', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const serviceId = Number(req.params.id);
  const { rate, markupPct, priceLocked, active, name, min, max, description } = req.body || {};
  const actorId = req.auth.user.id;

  const outcome = await withDbMutation((db) => {
    const actor = db.users.find((u) => u.id === actorId);
    const srv = db.services.find((s) => s.id === serviceId);
    if (!srv) return { status: 404, error: 'Service not found' };

    if (name !== undefined && String(name).trim()) srv.name = String(name).trim();
    if (description !== undefined) srv.description = String(description).trim();
    if (min !== undefined && Number.isFinite(Number(min)) && Number(min) > 0) srv.min = Math.round(Number(min));
    if (max !== undefined && Number.isFinite(Number(max)) && Number(max) >= srv.min) srv.max = Math.round(Number(max));

    if (active !== undefined) {
      srv.active = Boolean(active);
      srv.manualDisabled = !srv.active;
    }

    if (markupPct !== undefined && markupPct !== '' && Number.isFinite(Number(markupPct))) {
      srv.markupPct = Math.max(0, Math.min(1000, Number(markupPct)));
      if (srv.providerRate !== null && priceLocked === false) {
        srv.rate = calculateSellingRate(srv.providerRate, srv.markupPct);
      }
    }

    if (rate !== undefined && Number.isFinite(Number(rate)) && Number(rate) > 0) {
      const nextRate = Number(Number(rate).toFixed(4));
      if (nextRate !== srv.rate) {
        srv.rate = nextRate;
        // Automatically lock manual selling price unless caller explicitly passed priceLocked: false
        srv.priceLocked = priceLocked === undefined ? true : Boolean(priceLocked);
      }
    } else if (priceLocked !== undefined) {
      srv.priceLocked = Boolean(priceLocked);
      if (!srv.priceLocked && srv.providerRate !== null) {
        const provider = db.apiProviders.find((p) => p.id === srv.providerId);
        const effMarkup = srv.markupPct ?? provider?.defaultMarkupPct ?? db.ownerMeta.globalMarkupPct ?? 30;
        srv.rate = calculateSellingRate(srv.providerRate, effMarkup);
      }
    }

    appendAuditLog(db, {
      actor,
      action: 'SERVICE_UPDATED',
      target: `service:${srv.id}`,
      ip: getClientIp(req),
      details: { rate: srv.rate, priceLocked: srv.priceLocked, active: srv.active }
    });
    return { message: `Service #${srv.id} updated`, service: srv };
  });

  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

// --- Owner-Only Order Routing Controls ---
app.post('/api/owner/orders/sync-all', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const actorId = req.auth.user.id;
  const result = await withDbMutation(async (db) => {
    const actor = db.users.find((u) => u.id === actorId);
    const syncRes = await syncRoutedOrders(db);
    appendAuditLog(db, {
      actor,
      action: 'ROUTED_ORDERS_SYNCED',
      target: 'orders',
      ip: getClientIp(req),
      details: syncRes
    });
    return syncRes;
  });
  res.json({
    message: `Checked ${result.checkedCount} routed orders (${result.updatedCount} updated${result.refundedTotal ? `, $${result.refundedTotal.toFixed(2)} auto-refunded` : ''})`,
    ...result
  });
}));

app.post('/api/owner/orders/:id/retry', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const orderId = Number(req.params.id);
  const actorId = req.auth.user.id;

  const outcome = await withDbMutation(async (db) => {
    const actor = db.users.find((u) => u.id === actorId);
    const order = db.orders.find((o) => o.id === orderId);
    if (!order) return { status: 404, error: 'Order not found' };
    if (order.externalOrderId) {
      return { status: 409, error: `Duplicate prevented: already submitted as External Order #${order.externalOrderId}` };
    }
    const routeRes = await routeOrderToProvider(db, order, { isRetry: true });
    appendAuditLog(db, {
      actor,
      action: 'ORDER_ROUTE_RETRIED',
      target: `order:${order.id}`,
      ip: getClientIp(req),
      details: routeRes
    });
    if (!routeRes.routed) {
      return { status: 502, error: routeRes.error || routeRes.reason || 'Retry failed', order };
    }
    return { message: `Order #${order.id} dispatched (External #${routeRes.externalOrderId})`, order };
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

app.post('/api/owner/orders/:id/refill-status', requireOwner, ownerActionLimiter, asyncHandler(async (req, res) => {
  const orderId = Number(req.params.id);
  const outcome = await withDbMutation(async (db) => {
    const order = db.orders.find((o) => o.id === orderId);
    if (!order || !order.providerId || !order.refillExternalId) {
      return { status: 400, error: 'No external refill ID recorded for this order' };
    }
    const provider = db.apiProviders.find((p) => p.id === order.providerId);
    if (!provider) return { status: 404, error: 'Provider not found' };
    try {
      const rf = await smmClient.getRefillStatus(db, provider, order.refillExternalId);
      order.refillStatus = rf.status;
      return { message: `Refill #${order.refillExternalId} status: ${rf.status}`, refillStatus: rf.status };
    } catch (err) {
      return { status: 502, error: `Refill status check failed: ${err.message}` };
    }
  });
  if (outcome.error) return res.status(outcome.status).json({ error: outcome.error });
  res.json(outcome);
}));

// ==========================================
// Public Reseller SMM Panel API v2 (For Customers Calling StarproSMM)
// ==========================================
app.all('/api/v2', apiV2Limiter, asyncHandler(async (req, res) => {
  const params = { ...req.query, ...req.body };
  const key = String(params.key || '').trim();
  const action = String(params.action || '').toLowerCase();

  const db = await loadDb();
  const user = db.users.find((u) => u.apiKey === key && u.status === 'active');
  if (!user) return res.status(401).json({ error: 'Invalid API key' });

  if (action === 'services') {
    return res.json(
      db.services
        .filter((s) => s.active)
        .map((s) => ({
          service: s.id,
          name: s.name,
          type: 'Default',
          category: (db.categories.find((c) => c.id === s.categoryId) || {}).name || 'General',
          rate: s.rate.toFixed(4),
          min: String(s.min),
          max: String(s.max),
          refill: Boolean(s.refill),
          cancel: Boolean(s.cancel),
          dripfeed: Boolean(s.dripfeed)
        }))
    );
  }
  if (action === 'balance') {
    return res.json({ balance: user.balance.toFixed(4), currency: 'USD' });
  }
  if (action === 'add') {
    const created = await withDbMutation(async (mutDb) => {
      const u = mutDb.users.find((usr) => usr.id === user.id);
      try {
        const order = placeOrderRecord(mutDb, u, {
          serviceId: params.service,
          link: params.link,
          quantity: params.quantity,
          dripfeed: Boolean(params.runs && Number(params.runs) > 1),
          runs: params.runs,
          interval: params.interval
        });
        if (order.providerId) {
          await routeOrderToProvider(mutDb, order);
        }
        return { order: order.id };
      } catch (err) {
        return { error: err.message };
      }
    });
    if (created.error) return res.status(400).json({ error: created.error });
    return res.json({ order: created.order });
  }
  if (action === 'status') {
    if (params.orders) {
      const ids = String(params.orders).split(',').map((n) => Number(n.trim())).filter(Number.isFinite).slice(0, 100);
      const map = {};
      ids.forEach((id) => {
        const o = db.orders.find((ord) => ord.id === id && ord.userId === user.id);
        map[id] = o
          ? { charge: String(o.charge), start_count: String(o.startCount), status: o.status, remains: String(o.remains), currency: 'USD' }
          : { error: 'Incorrect order ID' };
      });
      return res.json(map);
    }
    const o = db.orders.find((ord) => ord.id === Number(params.order) && ord.userId === user.id);
    if (!o) return res.json({ error: 'Incorrect order ID' });
    return res.json({ charge: String(o.charge), start_count: String(o.startCount), status: o.status, remains: String(o.remains), currency: 'USD' });
  }
  if (action === 'refill') {
    const orderId = Number(params.order);
    const out = await withDbMutation(async (mutDb) => {
      const o = mutDb.orders.find((ord) => ord.id === orderId && ord.userId === user.id);
      if (!o) return { error: 'Incorrect order ID' };
      if (o.providerId && o.externalOrderId) {
        const prov = mutDb.apiProviders.find((p) => p.id === o.providerId && p.status === 'active');
        if (prov) {
          const rf = await smmClient.refillOrder(mutDb, prov, o.externalOrderId);
          o.refillExternalId = rf.refillId;
        }
      }
      o.refillStatus = 'Refill Queued';
      return { refill: o.id };
    });
    return res.json(out);
  }
  if (action === 'refill_status') {
    const o = db.orders.find((ord) => ord.id === Number(params.refill) && ord.userId === user.id);
    if (!o) return res.json({ error: 'Incorrect refill ID' });
    return res.json({ status: o.refillStatus || 'Pending' });
  }
  if (action === 'cancel') {
    const ids = String(params.orders || params.order || '').split(',').map((n) => Number(n.trim())).filter(Number.isFinite);
    const out = await withDbMutation(async (mutDb) => {
      let canceled = 0;
      for (const id of ids) {
        const o = mutDb.orders.find((ord) => ord.id === id && ord.userId === user.id);
        if (o && o.status !== 'Completed' && o.status !== 'Canceled') {
          o.status = 'Canceled';
          applyOrderRefundIfNeeded(mutDb, o);
          canceled += 1;
        }
      }
      return { cancel: canceled };
    });
    return res.json(out);
  }

  return res.status(400).json({ error: 'Incorrect request action' });
}));

// Static frontend & SPA fallback
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Sanitized Error Handler (never leaks stack traces or DB internals)
app.use((err, req, res, next) => {
  console.error('[Server Error]', err?.message || err);
  if (res.headersSent) return next(err);
  res.status(err?.status || 500).json({ error: err?.publicMessage || 'An unexpected server error occurred' });
});

// ==========================================
// Background Auto-Sync Scheduler (Services + Routed Orders)
// ==========================================
let schedulerBusy = false;
let lastOrderSyncMs = 0;

async function runScheduledSyncTick() {
  if (schedulerBusy) return;
  schedulerBusy = true;
  try {
    const snapshot = await loadDb();
    const now = Date.now();
    const dueProviderIds = snapshot.apiProviders
      .filter((p) => {
        if (p.status !== 'active' || !p.autoSyncEnabled) return false;
        const intervalMs = Math.max(5, Number(p.syncIntervalMins || 15)) * 60 * 1000;
        const lastMs = p.lastSyncAt ? Date.parse(p.lastSyncAt) : 0;
        return now - lastMs >= intervalMs;
      })
      .map((p) => p.id);

    for (const pid of dueProviderIds) {
      await withDbMutation(async (db) => {
        const prov = db.apiProviders.find((p) => p.id === pid && p.status === 'active');
        if (prov) {
          await syncProviderServices(db, prov, { triggerType: 'scheduled' });
        }
      });
    }

    if (snapshot.ownerMeta.autoSyncOrdersEnabled && now - lastOrderSyncMs >= 5 * 60 * 1000) {
      const hasActiveRouted = snapshot.orders.some(
        (o) => o.providerId && o.externalOrderId && ['Pending', 'In Progress', 'Processing'].includes(o.status)
      );
      if (hasActiveRouted) {
        lastOrderSyncMs = now;
        await withDbMutation(async (db) => {
          await syncRoutedOrders(db);
        });
      }
    }
  } catch (err) {
    console.warn('[Scheduler] Sync tick error:', err.message);
  } finally {
    schedulerBusy = false;
  }
}

const schedulerInterval = setInterval(runScheduledSyncTick, 60 * 1000);
if (schedulerInterval.unref) schedulerInterval.unref();

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`StarproSMM running at http://0.0.0.0:${PORT} (storage: ${getStorageEngineName()})`);
  });
}

module.exports = { app };
