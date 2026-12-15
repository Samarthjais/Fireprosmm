const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');

// In-memory fallback key only when API_ENCRYPTION_KEY is not set in environment.
// Never hardcoded; generated per process if env var is absent.
const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32);
let warnedEphemeralKey = false;

function getEncryptionKey() {
  const envSecret = process.env.API_ENCRYPTION_KEY;
  if (envSecret && envSecret.trim().length >= 16) {
    return crypto.createHash('sha256').update(envSecret.trim()).digest();
  }
  if (!warnedEphemeralKey) {
    warnedEphemeralKey = true;
    console.warn('[Security] API_ENCRYPTION_KEY not set — using ephemeral in-memory key. Set API_ENCRYPTION_KEY in production secrets so encrypted API keys survive restarts.');
  }
  return EPHEMERAL_FALLBACK_KEY;
}

/**
 * Hashes a password using scrypt with a unique random 16-byte salt.
 */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function isPasswordHashed(value) {
  return typeof value === 'string' && value.startsWith('scrypt$') && value.split('$').length === 3;
}

/**
 * Verifies a plaintext password against a stored scrypt hash using timing-safe comparison.
 */
function verifyPassword(password, storedHash) {
  if (!isPasswordHashed(storedHash)) return false;
  const [, salt, hashHex] = storedHash.split('$');
  const expected = Buffer.from(hashHex, 'hex');
  const derived = crypto.scryptSync(String(password), salt, 64);
  if (expected.length !== derived.length) return false;
  return crypto.timingSafeEqual(expected, derived);
}

/**
 * Constant-time string comparison for setup keys or tokens.
 */
function timingSafeStringEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Encrypts sensitive strings (API keys, 2FA secrets) at rest with AES-256-GCM.
 */
function encryptSecret(plaintext) {
  if (!plaintext) return '';
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts AES-256-GCM encrypted strings.
 */
function decryptSecret(payload) {
  if (!payload || typeof payload !== 'string') return '';
  if (!payload.startsWith('enc:v1:')) {
    throw new Error('Invalid encrypted secret format');
  }
  const parts = payload.split(':');
  if (parts.length !== 5) throw new Error('Corrupted encrypted secret payload');
  const [, , ivHex, tagHex, dataHex] = parts;
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
  return decrypted.toString('utf8');
}

/**
 * Masks an API key for safe display in owner UI without exposing the full secret.
 */
function maskApiKey(apiKey) {
  const clean = String(apiKey || '').trim();
  if (!clean) return '••••••••';
  if (clean.length <= 6) return '••••••';
  return `${clean.slice(0, 3)}••••••••${clean.slice(-4)}`;
}

/**
 * Generates a high-entropy session token.
 */
function generateSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

// ==========================================
// RFC 6238 TOTP 2FA Implementation
// ==========================================
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function buildOtpAuthUri(issuer, accountName, secret) {
  const encIssuer = encodeURIComponent(issuer || 'StarproSMM');
  const encLabel = encodeURIComponent(`${issuer || 'StarproSMM'}:${accountName}`);
  return `otpauth://totp/${encLabel}?secret=${secret}&issuer=${encIssuer}&algorithm=SHA1&digits=6&period=30`;
}

function generateTotpCode(secret, stepOffset = 0, timestampMs = Date.now()) {
  const key = base32Decode(secret);
  const counter = Math.floor(timestampMs / 1000 / 30) + stepOffset;
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter), 0);
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1000000).padStart(6, '0');
}

function verifyTotpCode(secret, userCode, windowSteps = 1) {
  const clean = String(userCode || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const expected = generateTotpCode(secret, delta);
    if (timingSafeStringEqual(clean, expected)) return true;
  }
  return false;
}

function generateRecoveryCodes(count = 8) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    const raw = crypto.randomBytes(5).toString('hex').toUpperCase();
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5)}`);
  }
  return codes;
}

function hashRecoveryCode(code) {
  return crypto.createHash('sha256').update(String(code || '').trim().toUpperCase()).digest('hex');
}

// ==========================================
// SSRF Prevention (HTTPS + Private/Internal IP Block)
// ==========================================
function isPrivateOrReservedIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 192 && b === 0 && parts[2] === 0) return true; // IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrReservedIp(ip) {
  const clean = String(ip || '').trim().toLowerCase();
  const family = net.isIP(clean);
  if (family === 4) return isPrivateOrReservedIpv4(clean);
  if (family === 6) {
    if (clean === '::1' || clean === '::' || clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('ff')) {
      return true;
    }
    if (clean.startsWith('::ffff:')) {
      const mapped = clean.slice(7);
      if (net.isIP(mapped) === 4) return isPrivateOrReservedIpv4(mapped);
    }
    return false;
  }
  return true;
}

/**
 * Validates provider API URL syntax, enforces HTTPS, and rejects local/internal hosts.
 */
function validateProviderUrlSyntax(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch (_) {
    throw new Error('Invalid API URL format. Enter a full HTTPS endpoint URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS provider API URLs are permitted.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Embedded credentials in API URL are not allowed.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.arpa') ||
    host === 'metadata.google.internal' ||
    host === 'metadata'
  ) {
    throw new Error('Local, internal, or metadata hostnames are blocked for security.');
  }
  if (net.isIP(host) && isPrivateOrReservedIp(host)) {
    throw new Error('Private, loopback, or reserved IP addresses are blocked.');
  }
  if (parsed.port && !['443', '8443', ''].includes(parsed.port)) {
    throw new Error('Provider API URL must use standard HTTPS port (443 or 8443).');
  }
  return parsed;
}

/**
 * Full SSRF guard: validates URL syntax AND resolves DNS to ensure every target IP is public.
 */
async function assertSafeProviderUrl(rawUrl) {
  const parsed = validateProviderUrlSyntax(rawUrl);
  const host = parsed.hostname;
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Target IP address is private or reserved.');
    }
    return parsed.toString();
  }
  let records;
  try {
    records = await dns.lookup(host, { all: true });
  } catch (_) {
    throw new Error(`Unable to resolve provider host "${host}". Check the API URL.`);
  }
  if (!records || !records.length) {
    throw new Error(`No DNS records found for provider host "${host}".`);
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(`Blocked outbound request: host "${host}" resolved to a private/internal IP.`);
    }
  }
  return parsed.toString();
}

// ==========================================
// Sliding-Window Rate Limiter
// ==========================================
function createRateLimiter({ windowMs = 60000, max = 30, keyFn, message = 'Too many requests. Please wait and try again.' } = {}) {
  const buckets = new Map();
  // Periodic cleanup to keep memory bounded
  const cleanupTimer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, timestamps] of buckets.entries()) {
      const fresh = timestamps.filter((t) => t > cutoff);
      if (fresh.length) buckets.set(key, fresh);
      else buckets.delete(key);
    }
  }, Math.max(windowMs, 30000));
  if (cleanupTimer.unref) cleanupTimer.unref();

  return (req, res, next) => {
    const key = keyFn ? keyFn(req) : (req.ip || req.socket?.remoteAddress || 'unknown');
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (buckets.get(key) || []).filter((t) => t > cutoff);
    if (recent.length >= max) {
      return res.status(429).json({ error: message });
    }
    recent.push(now);
    buckets.set(key, recent);
    next();
  };
}

// ==========================================
// Cookie & Request Helpers
// ==========================================
const SESSION_COOKIE_NAME = 'sps_sid';

function parseCookies(req) {
  const header = req.headers?.cookie || '';
  const map = {};
  header.split(';').forEach((pair) => {
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      map[k] = decodeURIComponent(v);
    }
  });
  return map;
}

function isSecureRequest(req) {
  return Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
}

function setSessionCookie(req, res, token, maxAgeSeconds = 60 * 60 * 24 * 7) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`
  ];
  if (isSecureRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req, res) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0'
  ];
  if (isSecureRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

module.exports = {
  hashPassword,
  isPasswordHashed,
  verifyPassword,
  timingSafeStringEqual,
  encryptSecret,
  decryptSecret,
  maskApiKey,
  generateSessionToken,
  hashToken,
  generateTotpSecret,
  buildOtpAuthUri,
  generateTotpCode,
  verifyTotpCode,
  generateRecoveryCodes,
  hashRecoveryCode,
  isPrivateOrReservedIp,
  validateProviderUrlSyntax,
  assertSafeProviderUrl,
  createRateLimiter,
  SESSION_COOKIE_NAME,
  parseCookies,
  setSessionCookie,
  clearSessionCookie,
  getClientIp
};
