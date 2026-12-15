const crypto = require('crypto');
const smmClient = require('./smmProviderClient');

function calculateSellingRate(providerRate, markupPct) {
  const cost = Number(providerRate) || 0;
  const pct = Number.isFinite(Number(markupPct)) ? Number(markupPct) : 30;
  const computed = cost * (1 + pct / 100);
  return Number(Math.max(0.0001, computed).toFixed(4));
}

function detectPlatform(categoryName, serviceName = '') {
  const hay = `${categoryName} ${serviceName}`.toLowerCase();
  if (hay.includes('instagram') || hay.includes('ig ')) return { platform: 'instagram', icon: 'ti-brand-instagram' };
  if (hay.includes('youtube') || hay.includes('yt ')) return { platform: 'youtube', icon: 'ti-brand-youtube' };
  if (hay.includes('tiktok')) return { platform: 'tiktok', icon: 'ti-brand-tiktok' };
  if (hay.includes('telegram')) return { platform: 'telegram', icon: 'ti-brand-telegram' };
  if (hay.includes('twitter') || hay.includes('tweet') || hay.includes(' x ')) return { platform: 'twitter', icon: 'ti-brand-x' };
  if (hay.includes('facebook') || hay.includes('fb ')) return { platform: 'facebook', icon: 'ti-brand-facebook' };
  if (hay.includes('spotify')) return { platform: 'spotify', icon: 'ti-brand-spotify' };
  return { platform: 'general', icon: 'ti-bolt' };
}

function ensureCategory(db, categoryName, sampleServiceName = '') {
  const cleanName = String(categoryName || 'General Services').trim();
  const existing = db.categories.find((c) => c.name.toLowerCase() === cleanName.toLowerCase());
  if (existing) return existing;
  const { platform, icon } = detectPlatform(cleanName, sampleServiceName);
  const created = {
    id: db.nextIds.category++,
    name: cleanName,
    platform,
    icon
  };
  db.categories.push(created);
  return created;
}

/**
 * Imports selected or all external services from a provider into StarproSMM
 * while strictly preventing duplicate (providerId, externalServiceId) imports.
 */
function importServicesFromCatalog(db, provider, externalServices, options = {}) {
  const importAll = Boolean(options.importAll);
  const selectedSet = new Set((options.selectedExternalIds || []).map((id) => String(id).trim()));
  const markupPct = Number.isFinite(Number(options.markupPct))
    ? Number(options.markupPct)
    : (Number.isFinite(Number(provider.defaultMarkupPct)) ? Number(provider.defaultMarkupPct) : Number(db.ownerMeta.globalMarkupPct || 30));

  const existingKeys = new Set(
    db.services
      .filter((s) => s.providerId === provider.id && s.externalServiceId !== null)
      .map((s) => String(s.externalServiceId))
  );

  const imported = [];
  let skippedDuplicates = 0;
  const now = new Date().toISOString();

  for (const ext of externalServices) {
    const extId = String(ext.externalServiceId);
    if (!importAll && !selectedSet.has(extId)) continue;
    if (existingKeys.has(extId)) {
      skippedDuplicates += 1;
      continue;
    }

    const cat = ensureCategory(db, ext.category, ext.name);
    const sellingRate = calculateSellingRate(ext.rate, markupPct);
    const tags = [];
    if (ext.refill) tags.push('Refill');
    if (ext.cancel) tags.push('Cancel');
    if (ext.dripfeed) tags.push('Drip-Feed');

    const newService = {
      id: db.nextIds.service++,
      categoryId: cat.id,
      name: ext.name,
      rate: sellingRate,
      min: ext.min,
      max: ext.max,
      speed: 'Provider Auto',
      avgTime: 'Live API',
      refill: Boolean(ext.refill),
      cancel: Boolean(ext.cancel),
      dripfeed: Boolean(ext.dripfeed),
      tags: tags.length ? tags : ['API'],
      description: ext.description || `Synced from ${provider.name} (Service #${extId})`,
      active: true,
      providerId: provider.id,
      externalServiceId: extId,
      providerRate: ext.rate,
      markupPct,
      priceLocked: false,
      manualDisabled: false,
      lastSyncedAt: now
    };

    db.services.push(newService);
    existingKeys.add(extId);
    imported.push(newService);
  }

  return {
    importedCount: imported.length,
    skippedDuplicates,
    imported
  };
}

/**
 * Synchronizes mapped services for a provider against the live external catalog.
 * Protects manually priced services (`priceLocked === true`) unless `forceOverwritePrices` is explicitly true.
 */
async function syncProviderServices(db, provider, options = {}) {
  const triggerType = options.triggerType || 'manual';
  const forceOverwritePrices = Boolean(options.forceOverwritePrices);
  const startedAt = new Date().toISOString();

  const historyEntry = {
    id: db.nextIds.syncHistory++,
    providerId: provider.id,
    providerName: provider.name,
    triggerType,
    status: 'success',
    fetchedCount: 0,
    updatedCount: 0,
    deactivatedCount: 0,
    priceLockedSkipped: 0,
    error: '',
    startedAt,
    finishedAt: startedAt
  };

  try {
    const [balRes, srvRes] = await Promise.allSettled([
      smmClient.getBalance(db, provider, { transport: options.transport }),
      smmClient.getServices(db, provider, { transport: options.transport })
    ]);

    if (balRes.status === 'fulfilled') {
      provider.balance = balRes.value.balance;
      provider.currency = balRes.value.currency;
      provider.lastBalanceAt = new Date().toISOString();
    }

    if (srvRes.status === 'rejected') {
      throw srvRes.reason;
    }

    const liveCatalog = srvRes.value.services;
    historyEntry.fetchedCount = liveCatalog.length;

    const liveMap = new Map(liveCatalog.map((item) => [String(item.externalServiceId), item]));
    const mappedServices = db.services.filter((s) => s.providerId === provider.id && s.externalServiceId !== null);
    const now = new Date().toISOString();

    for (const srv of mappedServices) {
      const upstream = liveMap.get(String(srv.externalServiceId));
      if (!upstream) {
        if (srv.active) {
          srv.active = false;
          historyEntry.deactivatedCount += 1;
        }
        srv.lastSyncedAt = now;
        continue;
      }

      // Update metadata, limits, and upstream cost
      srv.providerRate = upstream.rate;
      srv.min = upstream.min;
      srv.max = upstream.max;
      srv.refill = Boolean(upstream.refill);
      srv.cancel = Boolean(upstream.cancel);
      srv.dripfeed = Boolean(upstream.dripfeed);
      if (upstream.description) srv.description = upstream.description;

      // Re-activate if it was auto-deactivated due to upstream unavailability (never override manual disable)
      if (!srv.active && !srv.manualDisabled) {
        srv.active = true;
      }

      // Price protection: NEVER overwrite manually configured selling prices unless explicitly allowed
      if (srv.priceLocked && !forceOverwritePrices) {
        historyEntry.priceLockedSkipped += 1;
      } else {
        const effectiveMarkup = Number.isFinite(Number(srv.markupPct))
          ? Number(srv.markupPct)
          : (Number.isFinite(Number(provider.defaultMarkupPct)) ? Number(provider.defaultMarkupPct) : Number(db.ownerMeta.globalMarkupPct || 30));
        srv.rate = calculateSellingRate(upstream.rate, effectiveMarkup);
        if (forceOverwritePrices) srv.priceLocked = false;
      }

      srv.lastSyncedAt = now;
      historyEntry.updatedCount += 1;
    }

    provider.lastSyncAt = now;
    provider.lastError = '';
    provider.updatedAt = now;
    historyEntry.finishedAt = now;
    db.syncHistory.unshift(historyEntry);
    return historyEntry;
  } catch (err) {
    const now = new Date().toISOString();
    historyEntry.status = 'failed';
    historyEntry.error = err.message || 'Synchronization failed';
    historyEntry.finishedAt = now;
    provider.lastError = historyEntry.error;
    provider.updatedAt = now;
    db.syncHistory.unshift(historyEntry);
    return historyEntry;
  }
}

function normalizeUpstreamStatus(rawStatus) {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s === 'completed' || s === 'complete') return 'Completed';
  if (s === 'in progress' || s === 'inprogress') return 'In Progress';
  if (s === 'processing') return 'Processing';
  if (s === 'partial') return 'Partial';
  if (s === 'canceled' || s === 'cancelled' || s === 'refunded') return 'Canceled';
  if (s === 'pending') return 'Pending';
  return rawStatus ? String(rawStatus) : 'Pending';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Routes a placed customer order to its mapped external SMM provider with:
 * - Duplicate submission protection (idempotencyKey + externalOrderId guard)
 * - Bounded retry on transient network / 5xx failures
 * - Safe handling of timeouts and insufficient provider balance
 */
async function routeOrderToProvider(db, order, options = {}) {
  const service = db.services.find((s) => s.id === order.serviceId);
  if (!service || !service.providerId || !service.externalServiceId) {
    order.routingStatus = 'local';
    return { routed: false, reason: 'Local service (no external provider mapped)' };
  }

  // Prevent duplicate submission if already dispatched
  if (order.externalOrderId) {
    return { routed: false, duplicatePrevented: true, reason: `Already submitted as external order #${order.externalOrderId}` };
  }

  if (!order.idempotencyKey) {
    order.idempotencyKey = `ord_${order.id}_${crypto.randomBytes(6).toString('hex')}`;
  }

  const provider = db.apiProviders.find((p) => p.id === service.providerId);
  order.providerId = service.providerId;

  if (!provider) {
    order.routingStatus = 'failed';
    order.lastRouteError = 'Mapped provider no longer exists';
    return { routed: false, error: order.lastRouteError };
  }

  if (provider.status !== 'active') {
    order.routingStatus = 'failed';
    order.lastRouteError = `Provider "${provider.name}" is currently disabled`;
    return { routed: false, error: order.lastRouteError };
  }

  const maxAttempts = options.maxAttempts || 3;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await smmClient.addOrder(
        db,
        provider,
        {
          service: service.externalServiceId,
          link: order.link,
          quantity: order.dripfeed && order.runs > 1 ? Math.round(order.quantity / order.runs) : order.quantity,
          runs: order.dripfeed ? order.runs : undefined,
          interval: order.dripfeed ? order.interval : undefined
        },
        { transport: options.transport }
      );

      order.externalOrderId = res.externalOrderId;
      order.routingStatus = 'dispatched';
      order.lastRouteError = '';
      order.lastSyncedAt = new Date().toISOString();
      if (service.providerRate !== null) {
        order.providerCharge = Number(((service.providerRate * order.quantity) / 1000).toFixed(4));
      }
      return { routed: true, externalOrderId: res.externalOrderId };
    } catch (err) {
      lastError = err;
      order.retryCount = (order.retryCount || 0) + 1;
      order.lastRouteError = err.message || 'Provider order submission failed';

      // Never blind-retry timeouts (upstream may have accepted the order) or business errors (e.g. insufficient balance)
      if (err.isTimeout) {
        order.routingStatus = 'ambiguous_timeout';
        return { routed: false, error: order.lastRouteError, ambiguousTimeout: true };
      }
      if (!err.isRetryable || attempt === maxAttempts) {
        order.routingStatus = 'failed';
        return { routed: false, error: order.lastRouteError };
      }
      await sleep(attempt * 350);
    }
  }

  order.routingStatus = 'failed';
  order.lastRouteError = lastError?.message || 'Routing failed';
  return { routed: false, error: order.lastRouteError };
}

/**
 * Applies proportional or full wallet refunds safely (idempotent via order.refundedAmount).
 */
function applyOrderRefundIfNeeded(db, order) {
  const ownerUser = db.users.find((u) => u.id === order.userId);
  if (!ownerUser) return 0;

  let targetRefund = 0;
  if (order.status === 'Canceled') {
    targetRefund = Number(order.charge || 0);
  } else if (order.status === 'Partial' && order.quantity > 0 && order.remains > 0) {
    const ratio = Math.min(1, Math.max(0, order.remains / order.quantity));
    targetRefund = Number((order.charge * ratio).toFixed(4));
  }

  const alreadyRefunded = Number(order.refundedAmount || 0);
  const delta = Number((targetRefund - alreadyRefunded).toFixed(4));
  if (delta > 0.0001) {
    ownerUser.balance = Number((ownerUser.balance + delta).toFixed(4));
    order.refundedAmount = Number((alreadyRefunded + delta).toFixed(4));
    return delta;
  }
  return 0;
}

/**
 * Synchronizes active routed customer orders against their external providers using batch status requests.
 */
async function syncRoutedOrders(db, options = {}) {
  const activeStatuses = new Set(['Pending', 'In Progress', 'Processing']);
  const candidates = db.orders.filter((o) => {
    if (!o.providerId || !o.externalOrderId) return false;
    if (options.orderId && o.id !== Number(options.orderId)) return false;
    if (options.providerId && o.providerId !== Number(options.providerId)) return false;
    return options.orderId ? true : activeStatuses.has(o.status);
  });

  const grouped = new Map();
  for (const o of candidates) {
    if (!grouped.has(o.providerId)) grouped.set(o.providerId, []);
    grouped.get(o.providerId).push(o);
  }

  let updatedCount = 0;
  let refundedTotal = 0;
  const errors = [];

  for (const [providerId, orders] of grouped.entries()) {
    const provider = db.apiProviders.find((p) => p.id === providerId);
    if (!provider || provider.status !== 'active') continue;

    try {
      if (orders.length === 1) {
        const ord = orders[0];
        const st = await smmClient.getOrderStatus(db, provider, ord.externalOrderId, { transport: options.transport });
        ord.status = normalizeUpstreamStatus(st.status);
        ord.startCount = st.startCount;
        ord.remains = ord.status === 'Completed' ? 0 : st.remains;
        if (st.charge !== null && Number.isFinite(st.charge)) ord.providerCharge = st.charge;
        ord.lastSyncedAt = new Date().toISOString();
        refundedTotal += applyOrderRefundIfNeeded(db, ord);
        updatedCount += 1;
      } else {
        const extIds = orders.map((o) => o.externalOrderId);
        const batchMap = await smmClient.getMultiOrderStatus(db, provider, extIds, { transport: options.transport });
        const now = new Date().toISOString();
        for (const ord of orders) {
          const info = batchMap[String(ord.externalOrderId)];
          if (!info || info.error) continue;
          ord.status = normalizeUpstreamStatus(info.status);
          ord.startCount = parseInt(info.start_count, 10) || ord.startCount;
          ord.remains = ord.status === 'Completed' ? 0 : (parseInt(info.remains, 10) ?? ord.remains);
          if (info.charge !== undefined && Number.isFinite(Number(info.charge))) {
            ord.providerCharge = Number(info.charge);
          }
          ord.lastSyncedAt = now;
          refundedTotal += applyOrderRefundIfNeeded(db, ord);
          updatedCount += 1;
        }
      }
    } catch (err) {
      errors.push(`${provider.name}: ${err.message}`);
    }
  }

  return {
    checkedCount: candidates.length,
    updatedCount,
    refundedTotal: Number(refundedTotal.toFixed(4)),
    errors
  };
}

module.exports = {
  calculateSellingRate,
  detectPlatform,
  importServicesFromCatalog,
  syncProviderServices,
  routeOrderToProvider,
  syncRoutedOrders,
  applyOrderRefundIfNeeded,
  normalizeUpstreamStatus
};
