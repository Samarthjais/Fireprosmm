/**
 * StarproSMM Server-Authoritative Client Store.
 * Holds bearer tokens strictly in JS memory (never localStorage/sessionStorage)
 * and pairs with HttpOnly server session cookies + CSRF header protection.
 */
const CURRENCY_KEY = 'starprosmm_currency';
const THEME_KEY = 'starprosmm_theme';
const IFACE_KEY = 'starprosmm_iface_mode';

const DEFAULT_CURRENCIES = [
  { code: 'USD', symbol: '$', rate: 1, name: 'US Dollar' },
  { code: 'INR', symbol: '₹', rate: 84.5, name: 'Indian Rupee' },
  { code: 'EUR', symbol: '€', rate: 0.92, name: 'Euro' },
  { code: 'GBP', symbol: '£', rate: 0.79, name: 'British Pound' },
  { code: 'PKR', symbol: 'Rs', rate: 278.0, name: 'Pakistani Rupee' },
  { code: 'EGP', symbol: 'EGP', rate: 49.5, name: 'Egyptian Pound' }
];

// Session token held in memory only — never persisted to Web Storage
let memoryAuthToken = '';

// Clear any legacy localStorage auth tokens from prior versions
try {
  localStorage.removeItem('starprosmm_auth_token');
  localStorage.removeItem('starprosmm_local_db_v1');
} catch (_) {}

export const Store = {
  isLiveBackend: true,
  state: null,
  ownerOverview: null,
  ownerSetupStatus: null,

  getToken() {
    return memoryAuthToken;
  },
  setToken(t) {
    memoryAuthToken = String(t || '');
  },
  getCurrencyCode() {
    try { return localStorage.getItem(CURRENCY_KEY) || 'USD'; } catch (_) { return 'USD'; }
  },
  setCurrencyCode(code) {
    try { localStorage.setItem(CURRENCY_KEY, code); } catch (_) {}
  },
  getTheme() {
    try { return localStorage.getItem(THEME_KEY) || 'light'; } catch (_) { return 'light'; }
  },
  setTheme(mode) {
    try { localStorage.setItem(THEME_KEY, mode); } catch (_) {}
  },
  getInterfaceMode() {
    try { return localStorage.getItem(IFACE_KEY) || 'auto'; } catch (_) { return 'auto'; }
  },
  setInterfaceMode(mode) {
    try { localStorage.setItem(IFACE_KEY, mode); } catch (_) {}
  },

  formatMoney(usdAmount, decimals = 2) {
    const currencies = this.state?.site?.currencies || DEFAULT_CURRENCIES;
    const code = this.getCurrencyCode();
    const cur = currencies.find((c) => c.code === code) || currencies[0];
    const val = (Number(usdAmount) || 0) * cur.rate;
    return `${cur.symbol}${val.toFixed(decimals)}`;
  },

  _buildHeaders(hasBody = false) {
    const headers = {
      'X-Requested-With': 'StarproSMM'
    };
    if (hasBody) headers['Content-Type'] = 'application/json';
    if (memoryAuthToken) headers.Authorization = `Bearer ${memoryAuthToken}`;
    return headers;
  },

  async init() {
    const res = await fetch('/api/bootstrap', {
      credentials: 'same-origin',
      headers: this._buildHeaders(false)
    });
    if (!res.ok) {
      throw new Error('Unable to connect to StarproSMM backend');
    }
    this.isLiveBackend = true;
    this.state = await res.json();
    return this.state;
  },

  async fetchOwnerSetupStatus() {
    const res = await fetch('/api/owner/setup-status', {
      credentials: 'same-origin',
      headers: this._buildHeaders(false)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to check owner setup status');
    this.ownerSetupStatus = data;
    return data;
  },

  async fetchOwnerOverview() {
    const data = await this.request('/api/owner/overview', null, 'GET');
    this.ownerOverview = data;
    return data;
  },

  async request(path, body = null, method = null) {
    const resolvedMethod = method || (body !== null ? 'POST' : 'GET');
    const hasBody = body !== null && resolvedMethod !== 'GET' && resolvedMethod !== 'HEAD';
    const res = await fetch(path, {
      method: resolvedMethod,
      credentials: 'same-origin',
      headers: this._buildHeaders(hasBody),
      body: hasBody ? JSON.stringify(body) : undefined
    });

    let data = {};
    try {
      data = await res.json();
    } catch (_) {
      data = {};
    }

    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    if (data.token) {
      this.setToken(data.token);
    }
    if (data.user !== undefined) {
      this.state = { ...this.state, ...data };
    } else if (data.site) {
      this.state = { ...this.state, site: data.site };
    } else if (data.services && this.state && !path.includes('/fetch-services')) {
      this.state = { ...this.state, services: data.services };
    }
    return data;
  },

  async logout() {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: this._buildHeaders(false)
      });
    } catch (_) {}
    this.setToken('');
    this.ownerOverview = null;
    await this.init();
  }
};
