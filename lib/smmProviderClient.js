const { decryptSecret, assertSafeProviderUrl } = require('./security');
const { appendApiLog } = require('./db');

const DEFAULT_TIMEOUT_MS = 15000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MB safety limit

/**
 * Modular SMM Provider Adapter Registry.
 * Additional provider formats can be added cleanly by registering a new adapter key.
 */
const ADAPTERS = {
  'standard-v2': {
    id: 'standard-v2',
    label: 'Standard SMM Panel API v2 (PerfectPanel / SmartPanel / Indusrabbit)',
    buildRequest(apiUrl, apiKey, action, params = {}) {
      const form = new URLSearchParams();
      form.set('key', apiKey);
      form.set('action', action);
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') {
          form.set(k, String(v));
        }
      });
      return {
        url: apiUrl,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'User-Agent': 'StarproSMM-APIv2/2.0'
        },
        body: form.toString()
      };
    }
  }
};

function getAdapter(adapterType) {
  return ADAPTERS[adapterType] || ADAPTERS['standard-v2'];
}

function listAdapters() {
  return Object.values(ADAPTERS).map(({ id, label }) => ({ id, label }));
}

/**
 * Reads response body with strict byte cap to protect server memory.
 */
async function readCappedText(response, maxBytes = MAX_RESPONSE_BYTES) {
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > maxBytes) {
    throw new Error('Provider response exceeded maximum allowed size (5 MB)');
  }
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new Error('Provider response exceeded maximum allowed size (5 MB)');
  }
  return text;
}

/**
 * Executes a validated, SSRF-protected outbound request to an external SMM provider.
 * API keys are decrypted strictly in-memory for the request and redacted from all logs.
 */
async function callProviderApi(db, provider, action, params = {}, options = {}) {
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  const startedAt = Date.now();
  const adapter = getAdapter(provider.adapterType);

  let apiKey = '';
  try {
    apiKey = options.rawApiKeyOverride || decryptSecret(provider.apiKeyEnc);
  } catch (err) {
    throw new Error('Unable to decrypt provider API key. Please re-enter the provider API key.');
  }

  if (!apiKey) {
    throw new Error('Provider API key is missing.');
  }

  // Enforce HTTPS + DNS/IP SSRF protection unless a unit-test transport is injected
  const safeUrl = options.transport
    ? provider.apiUrl
    : await assertSafeProviderUrl(provider.apiUrl);

  const reqSpec = adapter.buildRequest(safeUrl, apiKey, action, params);
  const redactedParams = { action, ...params };
  delete redactedParams.key;

  let statusCode = 0;
  let parsedData = null;
  let rawSummary = '';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const fetchFn = options.transport || fetch;
    const response = await fetchFn(reqSpec.url, {
      method: reqSpec.method,
      headers: reqSpec.headers,
      body: reqSpec.body,
      redirect: 'error', // Block open redirect SSRF bypasses
      signal: controller.signal
    });

    statusCode = response.status;
    const text = await readCappedText(response);
    rawSummary = text.slice(0, 500);

    try {
      parsedData = JSON.parse(text);
    } catch (_) {
      const err = new Error(`Provider returned invalid JSON (HTTP ${statusCode})`);
      err.statusCode = statusCode;
      err.isRetryable = statusCode >= 500;
      throw err;
    }

    if (!response.ok) {
      const msg = parsedData?.error || `Provider HTTP error ${statusCode}`;
      const err = new Error(String(msg));
      err.statusCode = statusCode;
      err.isRetryable = statusCode >= 500 || statusCode === 429;
      throw err;
    }

    // Standard SMM Panel API v2 returns `{ error: "..." }` on business errors
    if (parsedData && !Array.isArray(parsedData) && typeof parsedData === 'object' && parsedData.error) {
      const err = new Error(String(parsedData.error));
      err.statusCode = statusCode;
      err.isProviderBusinessError = true;
      err.isRetryable = false;
      throw err;
    }

    if (db) {
      appendApiLog(db, {
        providerId: provider.id,
        providerName: provider.name,
        action,
        statusCode,
        ok: true,
        latencyMs: Date.now() - startedAt,
        requestSummary: redactedParams,
        responseSummary: Array.isArray(parsedData)
          ? `Array(${parsedData.length} items)`
          : rawSummary,
        error: ''
      });
    }

    return {
      data: parsedData,
      statusCode,
      latencyMs: Date.now() - startedAt
    };
  } catch (err) {
    const isTimeout = err.name === 'AbortError';
    const finalError = isTimeout
      ? Object.assign(new Error(`Provider request timed out after ${timeoutMs}ms`), { isTimeout: true, isRetryable: false })
      : err;

    if (!finalError.isProviderBusinessError && !isTimeout && finalError.isRetryable === undefined) {
      // Pure transport/connection failure before receiving response
      finalError.isRetryable = true;
    }

    if (db) {
      appendApiLog(db, {
        providerId: provider.id,
        providerName: provider.name,
        action,
        statusCode,
        ok: false,
        latencyMs: Date.now() - startedAt,
        requestSummary: redactedParams,
        responseSummary: rawSummary,
        error: finalError.message
      });
    }
    throw finalError;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Validates and normalizes an external service object from `action=services`.
 */
function normalizeExternalService(item) {
  if (!item || typeof item !== 'object') return null;
  const externalId = String(item.service ?? item.id ?? '').trim();
  const name = String(item.name ?? '').trim();
  const rate = Number(item.rate);
  if (!externalId || !name || !Number.isFinite(rate) || rate < 0) return null;

  const min = Math.max(1, parseInt(item.min, 10) || 10);
  const max = Math.max(min, parseInt(item.max, 10) || 100000);
  const toBool = (v) => v === true || v === 1 || v === '1' || String(v).toLowerCase() === 'true';

  return {
    externalServiceId: externalId,
    name,
    category: String(item.category || 'General').trim(),
    type: String(item.type || 'Default').trim(),
    rate: Number(rate.toFixed(4)),
    min,
    max,
    dripfeed: toBool(item.dripfeed),
    refill: toBool(item.refill),
    cancel: toBool(item.cancel),
    description: String(item.desc ?? item.description ?? '').trim()
  };
}

async function getBalance(db, provider, options = {}) {
  const res = await callProviderApi(db, provider, 'balance', {}, options);
  const balance = Number(res.data?.balance);
  if (!Number.isFinite(balance)) {
    throw new Error('Provider balance response missing valid numeric balance');
  }
  return {
    balance: Number(balance.toFixed(4)),
    currency: String(res.data?.currency || 'USD').trim().toUpperCase(),
    latencyMs: res.latencyMs
  };
}

async function getServices(db, provider, options = {}) {
  const res = await callProviderApi(db, provider, 'services', {}, options);
  if (!Array.isArray(res.data)) {
    throw new Error('Provider services response must be a JSON array');
  }
  const services = res.data.map(normalizeExternalService).filter(Boolean);
  return {
    services,
    rawCount: res.data.length,
    latencyMs: res.latencyMs
  };
}

async function testConnection(db, provider, options = {}) {
  const bal = await getBalance(db, provider, options);
  const srv = await getServices(db, provider, options);
  return {
    ok: true,
    balance: bal.balance,
    currency: bal.currency,
    serviceCount: srv.services.length,
    latencyMs: Math.round((bal.latencyMs + srv.latencyMs) / 2)
  };
}

async function addOrder(db, provider, payload, options = {}) {
  const params = {
    service: payload.service,
    link: payload.link,
    quantity: payload.quantity
  };
  if (payload.runs && Number(payload.runs) > 1) {
    params.runs = payload.runs;
    params.interval = payload.interval || 30;
  }
  const res = await callProviderApi(db, provider, 'add', params, options);
  const externalOrderId = res.data?.order;
  if (externalOrderId === undefined || externalOrderId === null || String(externalOrderId).trim() === '') {
    throw new Error('Provider order response did not return an order ID');
  }
  return {
    externalOrderId: String(externalOrderId).trim(),
    latencyMs: res.latencyMs
  };
}

async function getOrderStatus(db, provider, externalOrderId, options = {}) {
  const res = await callProviderApi(db, provider, 'status', { order: externalOrderId }, options);
  if (!res.data || typeof res.data !== 'object') {
    throw new Error('Invalid order status response from provider');
  }
  return {
    status: String(res.data.status || '').trim(),
    startCount: parseInt(res.data.start_count, 10) || 0,
    remains: parseInt(res.data.remains, 10) || 0,
    charge: res.data.charge !== undefined ? Number(res.data.charge) : null,
    currency: String(res.data.currency || provider.currency || 'USD'),
    latencyMs: res.latencyMs
  };
}

async function getMultiOrderStatus(db, provider, externalOrderIds, options = {}) {
  const cleanIds = [...new Set(externalOrderIds.map((x) => String(x).trim()).filter(Boolean))];
  const results = {};
  for (let i = 0; i < cleanIds.length; i += 100) {
    const chunk = cleanIds.slice(i, i + 100);
    const res = await callProviderApi(db, provider, 'status', { orders: chunk.join(',') }, options);
    if (res.data && typeof res.data === 'object' && !Array.isArray(res.data)) {
      Object.entries(res.data).forEach(([id, info]) => {
        results[String(id)] = info;
      });
    }
  }
  return results;
}

async function refillOrder(db, provider, externalOrderId, options = {}) {
  const res = await callProviderApi(db, provider, 'refill', { order: externalOrderId }, options);
  const refillId = res.data?.refill;
  if (refillId === undefined || refillId === null) {
    throw new Error('Provider refill response did not return a refill ID');
  }
  return {
    refillId: String(refillId),
    latencyMs: res.latencyMs
  };
}

async function getRefillStatus(db, provider, externalRefillId, options = {}) {
  const res = await callProviderApi(db, provider, 'refill_status', { refill: externalRefillId }, options);
  return {
    status: String(res.data?.status || 'Unknown'),
    latencyMs: res.latencyMs
  };
}

async function cancelOrder(db, provider, externalOrderId, options = {}) {
  try {
    const res = await callProviderApi(db, provider, 'cancel', { orders: String(externalOrderId) }, options);
    return { ok: true, data: res.data, latencyMs: res.latencyMs };
  } catch (err) {
    // Fallback for panels expecting singular `order` parameter
    if (err.isProviderBusinessError) {
      const res = await callProviderApi(db, provider, 'cancel', { order: String(externalOrderId) }, options);
      return { ok: true, data: res.data, latencyMs: res.latencyMs };
    }
    throw err;
  }
}

module.exports = {
  listAdapters,
  callProviderApi,
  normalizeExternalService,
  getBalance,
  getServices,
  testConnection,
  addOrder,
  getOrderStatus,
  getMultiOrderStatus,
  refillOrder,
  getRefillStatus,
  cancelOrder
};
