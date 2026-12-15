import { Store } from './store.js';

let activeAdminTab = 'overview';
let selectedImportProviderId = null;
let fetchedCatalog = [];
let catalogSearch = '';
let catalogCategoryFilter = 'all';
let catalogSelectedIds = new Set();
let catalogMarkupInput = '';
let mappingProviderFilter = 'all';
let mappingSearch = '';
let routingStatusFilter = 'all';
let activeSessionsCache = [];
let pending2faQr = null;
let lastRecoveryCodes = null;
let busyAction = '';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDate(iso) {
  if (!iso) return 'Never';
  try {
    return new Date(iso).toLocaleString();
  } catch (_) {
    return String(iso);
  }
}

function pill(text, tone = 'default') {
  const map = {
    success: 'label-success',
    danger: 'label-danger',
    warning: 'label-warning',
    info: 'label-info',
    primary: 'label-primary',
    default: 'label-default'
  };
  return `<span class="label ${map[tone] || 'label-default'}">${esc(text)}</span>`;
}

function routingTone(status) {
  if (status === 'dispatched') return 'success';
  if (status === 'failed' || status === 'ambiguous_timeout') return 'danger';
  if (status === 'pending_dispatch') return 'warning';
  return 'default';
}

export function resetOwnerAdminState() {
  activeAdminTab = 'overview';
  fetchedCatalog = [];
  catalogSelectedIds.clear();
  pending2faQr = null;
  lastRecoveryCodes = null;
  activeSessionsCache = [];
}

/**
 * Renders the dedicated One-Time Owner Claim page (/owner-setup).
 * Permanently locks itself once the sole owner account is created.
 */
export function renderOwnerSetupPage(setupStatus, site) {
  const claimed = Boolean(setupStatus?.ownerClaimed);
  const requiresKey = Boolean(setupStatus?.requiresSetupKey);

  if (claimed) {
    return `
      <div class="main-content sideclosdmain" style="padding-top:95px">
        <div class="container" style="max-width:560px">
          <div class="well sp-owner-card">
            <div style="text-align:center;margin-bottom:16px">
              <i class="fas fa-shield-alt" style="font-size:44px;color:#f53e31"></i>
              <h3 style="font-weight:800;margin-top:12px">Owner Setup Permanently Locked</h3>
              <p class="text-muted">The verified panel owner account for <strong>${esc(site?.brandName || 'StarproSMM')}</strong> has already been established. Public owner registration is permanently disabled.</p>
            </div>
            <button type="button" class="btn btn-primary btn-block" data-nav="home">Return to Sign In</button>
          </div>
        </div>
      </div>
    `;
  }

  return `
    <div class="main-content sideclosdmain" style="padding-top:95px">
      <div class="container" style="max-width:600px">
        <div class="well sp-owner-card">
          <div class="wellhdr">
            <div class="headrwell">
              <i class="fas fa-crown"></i>
              <p>Initial Verified Owner Setup — ${esc(site?.brandName || 'StarproSMM')}</p>
            </div>
          </div>
          <div class="alert alert-warning" style="font-size:13px">
            <strong>One-Time Security Bootstrap:</strong> This page is active only because no panel owner account exists yet. Once you claim ownership, this setup flow locks permanently.
          </div>
          <form id="owner-setup-form">
            ${requiresKey ? `
              <div class="form-group">
                <label class="control-label">Server Owner Setup Key <span class="text-danger">*</span></label>
                <input class="form-control" type="password" name="setupKey" placeholder="Enter OWNER_SETUP_KEY from server secrets" required/>
              </div>
            ` : `
              <div class="alert alert-info" style="font-size:12.5px">
                First-run mode active (no <code>OWNER_SETUP_KEY</code> set). For production deployments, set <code>OWNER_SETUP_KEY</code> and <code>API_ENCRYPTION_KEY</code> in your server environment variables.
              </div>
            `}
            <div class="row">
              <div class="col-sm-6">
                <div class="form-group">
                  <label class="control-label">First Name</label>
                  <input class="form-control" name="firstName" placeholder="Owner" required/>
                </div>
              </div>
              <div class="col-sm-6">
                <div class="form-group">
                  <label class="control-label">Last Name</label>
                  <input class="form-control" name="lastName" placeholder="Admin"/>
                </div>
              </div>
            </div>
            <div class="form-group">
              <label class="control-label">Owner Username</label>
              <input class="form-control" name="username" placeholder="e.g. panel_owner" pattern="[A-Za-z0-9_.-]{3,32}" required/>
            </div>
            <div class="form-group">
              <label class="control-label">Owner Email</label>
              <input class="form-control" type="email" name="email" placeholder="owner@yourdomain.com" required/>
            </div>
            <div class="form-group">
              <label class="control-label">Strong Password (8+ chars with letters & numbers)</label>
              <input class="form-control" type="password" name="password" minlength="8" required/>
            </div>
            <div class="form-group">
              <label class="control-label">Confirm Password</label>
              <input class="form-control" type="password" name="confirmPassword" minlength="8" required/>
            </div>
            <button type="submit" class="btn btn-primary btn-block" ${busyAction === 'owner-setup' ? 'disabled' : ''}>
              <i class="fas fa-lock"></i> ${busyAction === 'owner-setup' ? 'Creating Owner Account...' : 'Establish Verified Owner Account'}
            </button>
          </form>
        </div>
      </div>
    </div>
  `;
}

/**
 * Renders the Owner Control Center (or scoped Admin Operations panel for delegated admins).
 */
export function renderOwnerAdminWorkspace({ pageHeaderBlock, statusBadge }) {
  const { user, site, categories, orders = [], adminUsers = [] } = Store.state;
  const isOwner = user?.role === 'owner';
  const overview = Store.ownerOverview;

  if (!isOwner && user?.role !== 'admin') {
    return `
      <div class="container-fluid" style="padding:36px">
        <div class="alert alert-danger">Access Denied: Administrative privileges required.</div>
      </div>
    `;
  }

  const tabs = isOwner
    ? [
        ['overview', 'fas fa-sliders-h', 'Overview'],
        ['admins', 'fas fa-user-shield', 'Admin Team'],
        ['providers', 'fas fa-plug', 'API V2 Providers'],
        ['mapping', 'fas fa-sync-alt', 'Import & Mapping'],
        ['routing', 'fas fa-route', 'Order Routing'],
        ['logs', 'fas fa-stream', 'Sync & API Logs'],
        ['security', 'fas fa-lock', 'Security & Audit']
      ]
    : [
        ['overview', 'fas fa-tasks', 'Admin Operations'],
        ['security', 'fas fa-lock', 'My 2FA & Sessions']
      ];

  if (!tabs.some(([id]) => id === activeAdminTab)) {
    activeAdminTab = 'overview';
  }

  const headerTitle = isOwner ? 'OWNER' : 'ADMIN';
  const headerSub = isOwner ? 'CONTROL CENTER' : 'OPERATIONS';
  const headerDesc = isOwner
    ? 'Verified panel owner dashboard for RBAC security, API V2 providers, service sync, profit margins, and order routing.'
    : 'Delegated administrator operations for customer balances, orders, and support tickets.';

  let tabBody = '';
  if (isOwner && !overview && activeAdminTab !== 'security') {
    tabBody = `<div class="well" style="text-align:center;padding:36px"><i class="fas fa-spinner fa-spin"></i> Loading Owner Control Center...</div>`;
  } else if (activeAdminTab === 'overview') {
    tabBody = renderOverviewTab({ isOwner, site, categories, orders, adminUsers, overview, statusBadge });
  } else if (activeAdminTab === 'admins' && isOwner) {
    tabBody = renderAdminsTab(overview);
  } else if (activeAdminTab === 'providers' && isOwner) {
    tabBody = renderProvidersTab(overview);
  } else if (activeAdminTab === 'mapping' && isOwner) {
    tabBody = renderMappingTab(overview);
  } else if (activeAdminTab === 'routing' && isOwner) {
    tabBody = renderRoutingTab(overview, statusBadge);
  } else if (activeAdminTab === 'logs' && isOwner) {
    tabBody = renderLogsTab(overview);
  } else if (activeAdminTab === 'security') {
    tabBody = renderSecurityTab({ isOwner, user, overview });
  }

  return `
    ${pageHeaderBlock(headerTitle, headerSub, headerDesc, 'https://cdn.mypanel.link/edeed4/tcz91mw3qruabug1.png')}
    <div class="container-fluid">
      <div class="sp-admin-tabs" role="tablist">
        ${tabs.map(([id, icon, label]) => `
          <button type="button" class="sp-admin-tab ${activeAdminTab === id ? 'active' : ''}" data-admin-tab="${id}">
            <i class="${icon}"></i> <span>${esc(label)}</span>
          </button>
        `).join('')}
      </div>
      ${tabBody}
    </div>
  `;
}

function renderOverviewTab({ isOwner, site, categories, orders, adminUsers, overview, statusBadge }) {
  const meta = overview?.ownerMeta || { globalMarkupPct: 30, defaultSyncIntervalMins: 15, autoSyncOrdersEnabled: true };
  const providers = overview?.providers || [];
  const mappedCount = (overview?.services || []).filter((s) => s.providerId).length;
  const routedCount = (overview?.routedOrders || []).length;
  const totalProvBal = providers.reduce((sum, p) => sum + (Number(p.balance) || 0), 0);

  return `
    ${isOwner ? `
      <div class="sp-kpi-grid">
        <div class="sp-kpi-card">
          <span class="sp-kpi-label">API V2 Providers</span>
          <strong>${providers.filter((p) => p.status === 'active').length} / ${providers.length} Active</strong>
        </div>
        <div class="sp-kpi-card">
          <span class="sp-kpi-label">Mapped API Services</span>
          <strong>${mappedCount} Services</strong>
        </div>
        <div class="sp-kpi-card">
          <span class="sp-kpi-label">Combined Provider Balance</span>
          <strong>$${totalProvBal.toFixed(2)}</strong>
        </div>
        <div class="sp-kpi-card">
          <span class="sp-kpi-label">Routed Orders</span>
          <strong>${routedCount} Orders</strong>
        </div>
      </div>

      <div class="row">
        <div class="col-md-6">
          <div class="well">
            <h4><i class="fas fa-percentage"></i> Global Profit Margin & Sync Defaults</h4>
            <form id="owner-settings-form">
              <div class="row">
                <div class="col-xs-6">
                  <div class="form-group">
                    <label class="control-label">Default Profit Markup (%)</label>
                    <input class="form-control" type="number" step="0.5" min="0" max="1000" name="globalMarkupPct" value="${esc(meta.globalMarkupPct)}" required/>
                  </div>
                </div>
                <div class="col-xs-6">
                  <div class="form-group">
                    <label class="control-label">Default Auto-Sync (mins)</label>
                    <input class="form-control" type="number" min="5" max="1440" name="defaultSyncIntervalMins" value="${esc(meta.defaultSyncIntervalMins)}" required/>
                  </div>
                </div>
              </div>
              <div class="form-group">
                <label style="font-weight:600;cursor:pointer">
                  <input type="checkbox" name="autoSyncOrdersEnabled" ${meta.autoSyncOrdersEnabled ? 'checked' : ''}/>
                  Automatically synchronize routed customer order statuses in background
                </label>
              </div>
              <div class="sp-btn-row">
                <button type="submit" class="btn btn-primary">Save Profit & Sync Settings</button>
                <button type="button" class="btn btn-default" id="owner-sync-all-quick" ${busyAction ? 'disabled' : ''}>
                  <i class="fas fa-sync ${busyAction === 'sync-all' ? 'fa-spin' : ''}"></i> Sync All Services
                </button>
              </div>
            </form>
          </div>

          <div class="well">
            <h4><i class="fas fa-palette"></i> Site Branding Settings</h4>
            <form id="admin-branding-form">
              <div class="form-group"><label class="control-label">Brand Name</label><input class="form-control" name="brandName" value="${esc(site.brandName)}"/></div>
              <div class="form-group"><label class="control-label">Domain</label><input class="form-control" name="domain" value="${esc(site.domain)}"/></div>
              <div class="form-group"><label class="control-label">Support Email</label><input class="form-control" name="supportEmail" value="${esc(site.supportEmail)}"/></div>
              <button type="submit" class="btn btn-primary btn-block">Save Branding</button>
            </form>
          </div>
        </div>

        <div class="col-md-6">
          <div class="well">
            <h4><i class="fas fa-plus-circle"></i> Add Manual Local Service</h4>
            <form id="admin-add-service-form">
              <div class="form-group"><label class="control-label">Category</label><select class="form-control" name="categoryId">${categories.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></div>
              <div class="form-group"><label class="control-label">Service Name</label><input class="form-control" name="name" required/></div>
              <div class="row">
                <div class="col-xs-4"><div class="form-group"><label class="control-label">Rate ($/1K)</label><input class="form-control" type="number" step="0.01" name="rate" value="1.50" required/></div></div>
                <div class="col-xs-4"><div class="form-group"><label class="control-label">Min</label><input class="form-control" type="number" name="min" value="50" required/></div></div>
                <div class="col-xs-4"><div class="form-group"><label class="control-label">Max</label><input class="form-control" type="number" name="max" value="50000" required/></div></div>
              </div>
              <button type="submit" class="btn btn-primary btn-block">Add Manual Service</button>
            </form>
          </div>
        </div>
      </div>
    ` : ''}

    <div class="row">
      <div class="col-md-6">
        <div class="well">
          <h4>Customer Balances</h4>
          <div class="table-responsive">
            <table class="table">
              <thead><tr><th>User</th><th>Role</th><th>Balance</th><th>Action</th></tr></thead>
              <tbody>
                ${adminUsers.map((u) => `
                  <tr>
                    <td><strong>${esc(u.username)}</strong><br/><small class="text-muted">${esc(u.email)}</small></td>
                    <td>${pill(u.role, u.role === 'owner' ? 'primary' : u.role === 'admin' ? 'info' : 'default')}</td>
                    <td>${Store.formatMoney(u.balance)}</td>
                    <td><button type="button" class="btn btn-primary btn-xs" data-admin-credit="${u.id}">+$25</button></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <div class="col-md-6">
        <div class="well">
          <h4>Recent Customer Orders</h4>
          <div class="table-responsive">
            <table class="table">
              <thead><tr><th>ID</th><th>Charge</th><th>Status</th><th>Update</th></tr></thead>
              <tbody>
                ${orders.slice(0, 10).map((o) => `
                  <tr>
                    <td>#${o.id}</td>
                    <td>${Store.formatMoney(o.charge)}</td>
                    <td>${statusBadge(o.status)}</td>
                    <td>
                      <select class="form-control input-sm" data-admin-ord-status="${o.id}">
                        ${['Pending', 'In Progress', 'Processing', 'Partial', 'Completed', 'Canceled'].map((s) => `<option ${o.status === s ? 'selected' : ''}>${s}</option>`).join('')}
                      </select>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderAdminsTab(overview) {
  const admins = overview?.admins || [];
  return `
    <div class="row">
      <div class="col-md-5">
        <div class="well">
          <h4><i class="fas fa-user-plus"></i> Create Delegated Administrator</h4>
          <p class="text-muted" style="font-size:12.5px">Delegated admins can assist with customer orders, balances, and support tickets. They can <strong>never</strong> access API V2 keys, providers, owner settings, or other admins.</p>
          <form id="owner-create-admin-form">
            <div class="form-group"><label class="control-label">Username</label><input class="form-control" name="username" required/></div>
            <div class="form-group"><label class="control-label">Email</label><input class="form-control" type="email" name="email" required/></div>
            <div class="row">
              <div class="col-xs-6"><div class="form-group"><label class="control-label">First Name</label><input class="form-control" name="firstName"/></div></div>
              <div class="col-xs-6"><div class="form-group"><label class="control-label">Initial Status</label>
                <select class="form-control" name="status">
                  <option value="active">Active (Approved)</option>
                  <option value="pending">Pending Approval</option>
                </select>
              </div></div>
            </div>
            <div class="form-group"><label class="control-label">Temporary Password (8+ chars)</label><input class="form-control" type="password" name="password" minlength="8" required/></div>
            <button type="submit" class="btn btn-primary btn-block">Create Administrator</button>
          </form>
        </div>
      </div>
      <div class="col-md-7">
        <div class="well">
          <h4><i class="fas fa-users-cog"></i> Owner & Delegated Administrators</h4>
          <div class="table-responsive">
            <table class="table">
              <thead><tr><th>Account</th><th>Role</th><th>Status</th><th>2FA</th><th>Controls</th></tr></thead>
              <tbody>
                ${admins.map((a) => `
                  <tr>
                    <td><strong>${esc(a.username)}</strong><br/><small class="text-muted">${esc(a.email)}</small></td>
                    <td>${pill(a.role === 'owner' ? 'Verified Owner' : 'Delegated Admin', a.role === 'owner' ? 'primary' : 'info')}</td>
                    <td>${pill(a.status, a.status === 'active' ? 'success' : a.status === 'pending' ? 'warning' : 'danger')}</td>
                    <td>${a.twoFactorEnabled ? pill('On', 'success') : pill('Off', 'default')}</td>
                    <td>
                      ${a.role === 'owner' ? '<span class="text-muted" style="font-size:12px">Protected Owner</span>' : `
                        <div class="sp-btn-row">
                          ${a.status !== 'active' ? `<button type="button" class="btn btn-success btn-xs" data-admin-status="${a.id}" data-next="active">Approve</button>` : ''}
                          ${a.status === 'active' ? `<button type="button" class="btn btn-warning btn-xs" data-admin-status="${a.id}" data-next="suspended">Suspend</button>` : ''}
                          <button type="button" class="btn btn-danger btn-xs" data-admin-remove="${a.id}" data-name="${esc(a.username)}">Remove</button>
                        </div>
                      `}
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderProvidersTab(overview) {
  const providers = overview?.providers || [];
  return `
    <div class="well">
      <div class="sp-section-head">
        <div>
          <h4 style="margin:0"><i class="fas fa-plug"></i> Connected External SMM API V2 Providers</h4>
          <small class="text-muted">All API keys are encrypted at rest (AES-256-GCM) and never exposed to browsers or logs. HTTPS & private-network blocking enforced.</small>
        </div>
        <div class="sp-btn-row">
          <button type="button" class="btn btn-default btn-sm" id="owner-sync-all-btn" ${busyAction ? 'disabled' : ''}>
            <i class="fas fa-sync ${busyAction === 'sync-all' ? 'fa-spin' : ''}"></i> Sync All Services
          </button>
          <button type="button" class="btn btn-primary btn-sm" id="owner-add-provider-btn">
            <i class="fas fa-plus"></i> Add New Provider
          </button>
        </div>
      </div>

      ${!providers.length ? `
        <div class="sp-empty-box">
          <i class="fas fa-network-wired" style="font-size:32px;opacity:.45"></i>
          <h5>No External API V2 Providers Connected Yet</h5>
          <p class="text-muted">Click <strong>Add New Provider</strong> to connect an official SMM panel using its HTTPS API v2 URL and API Key.</p>
        </div>
      ` : `
        <div class="table-responsive" style="margin-top:14px">
          <table class="table">
            <thead>
              <tr>
                <th>Provider</th>
                <th>Status</th>
                <th>Balance</th>
                <th>Margin & Sync</th>
                <th>Mapped</th>
                <th>Last Sync / Error</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${providers.map((p) => `
                <tr>
                  <td>
                    <strong>${esc(p.name)}</strong> ${pill(p.apiVersion, 'info')}<br/>
                    <small class="text-muted">${esc(p.apiUrl)}</small><br/>
                    <small class="text-muted">Key: <code>${esc(p.apiKeyMask)}</code></small>
                  </td>
                  <td>${pill(p.status === 'active' ? 'Active' : 'Disabled', p.status === 'active' ? 'success' : 'danger')}</td>
                  <td>
                    <strong>${Number(p.balance || 0).toFixed(2)} ${esc(p.currency)}</strong><br/>
                    <small class="text-muted">${fmtDate(p.lastBalanceAt)}</small>
                  </td>
                  <td>
                    +${esc(p.defaultMarkupPct)}% markup<br/>
                    <small class="text-muted">${p.autoSyncEnabled ? `Auto every ${p.syncIntervalMins}m` : 'Manual sync'}</small>
                  </td>
                  <td><strong>${p.activeMappedCount}</strong> / ${p.mappedCount}</td>
                  <td style="max-width:200px">
                    <small>${fmtDate(p.lastSyncAt)}</small>
                    ${p.lastError ? `<div class="text-danger" style="font-size:11.5px;margin-top:3px"><i class="fas fa-exclamation-triangle"></i> ${esc(p.lastError)}</div>` : ''}
                  </td>
                  <td>
                    <div class="sp-btn-row">
                      <button type="button" class="btn btn-info btn-xs" data-prov-test="${p.id}" ${busyAction ? 'disabled' : ''}>Test</button>
                      <button type="button" class="btn btn-default btn-xs" data-prov-bal="${p.id}" ${busyAction ? 'disabled' : ''}>Balance</button>
                      <button type="button" class="btn btn-primary btn-xs" data-prov-import="${p.id}">Import</button>
                      <button type="button" class="btn btn-success btn-xs" data-prov-sync="${p.id}" ${busyAction ? 'disabled' : ''}>Sync</button>
                      <button type="button" class="btn btn-warning btn-xs" data-prov-toggle="${p.id}">${p.status === 'active' ? 'Disable' : 'Enable'}</button>
                      <button type="button" class="btn btn-default btn-xs" data-prov-edit="${p.id}">Edit</button>
                      <button type="button" class="btn btn-danger btn-xs" data-prov-del="${p.id}" data-name="${esc(p.name)}">Delete</button>
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>
  `;
}

function renderMappingTab(overview) {
  const providers = overview?.providers || [];
  const allServices = overview?.services || [];
  if (!selectedImportProviderId && providers.length) {
    selectedImportProviderId = providers[0].id;
  }
  const activeProv = providers.find((p) => p.id === Number(selectedImportProviderId));

  // Filter fetched external services
  const extCategories = [...new Set(fetchedCatalog.map((s) => s.category))];
  const filteredExt = fetchedCatalog.filter((s) => {
    if (catalogCategoryFilter !== 'all' && s.category !== catalogCategoryFilter) return false;
    if (catalogSearch.trim()) {
      const q = catalogSearch.trim().toLowerCase();
      return s.name.toLowerCase().includes(q) || String(s.externalServiceId).includes(q) || s.category.toLowerCase().includes(q);
    }
    return true;
  });

  // Filter internal mapped services
  const filteredMapped = allServices.filter((s) => {
    if (mappingProviderFilter === 'local' && s.providerId !== null) return false;
    if (mappingProviderFilter === 'mapped' && s.providerId === null) return false;
    if (mappingProviderFilter !== 'all' && mappingProviderFilter !== 'local' && mappingProviderFilter !== 'mapped') {
      if (String(s.providerId) !== String(mappingProviderFilter)) return false;
    }
    if (mappingSearch.trim()) {
      const q = mappingSearch.trim().toLowerCase();
      return s.name.toLowerCase().includes(q) || String(s.id).includes(q) || String(s.externalServiceId || '').includes(q);
    }
    return true;
  });

  const effMarkup = catalogMarkupInput !== ''
    ? Number(catalogMarkupInput)
    : Number(activeProv?.defaultMarkupPct ?? overview?.ownerMeta?.globalMarkupPct ?? 30);

  return `
    <div class="well">
      <div class="sp-section-head">
        <div>
          <h4 style="margin:0"><i class="fas fa-cloud-download-alt"></i> Live Provider Service Fetch & Import</h4>
          <small class="text-muted">Fetch real-time catalogs from connected API V2 providers, preview profit margins, and import selected or all services without duplicates.</small>
        </div>
      </div>

      ${!providers.length ? `
        <p class="text-muted" style="margin-top:12px">Add an API V2 provider in the <strong>API V2 Providers</strong> tab first to fetch and import services.</p>
      ` : `
        <div class="row" style="margin-top:12px">
          <div class="col-md-4">
            <div class="form-group">
              <label class="control-label">Select Provider</label>
              <select class="form-control" id="import-provider-select">
                ${providers.map((p) => `<option value="${p.id}" ${p.id === Number(selectedImportProviderId) ? 'selected' : ''}>${esc(p.name)} (${esc(p.status)})</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="col-md-3">
            <div class="form-group">
              <label class="control-label">Import Profit Markup (%)</label>
              <input class="form-control" type="number" step="0.5" min="0" id="import-markup-input" value="${esc(effMarkup)}"/>
            </div>
          </div>
          <div class="col-md-5" style="padding-top:25px">
            <div class="sp-btn-row">
              <button type="button" class="btn btn-primary" id="fetch-catalog-btn" ${busyAction ? 'disabled' : ''}>
                <i class="fas fa-download"></i> ${busyAction === 'fetch-catalog' ? 'Fetching Live Catalog...' : 'Fetch External Services'}
              </button>
              ${fetchedCatalog.length ? `
                <button type="button" class="btn btn-success" id="import-selected-btn" ${busyAction || !catalogSelectedIds.size ? 'disabled' : ''}>
                  Import Selected (${catalogSelectedIds.size})
                </button>
                <button type="button" class="btn btn-default" id="import-all-btn" ${busyAction ? 'disabled' : ''}>
                  Import All (${fetchedCatalog.filter((x) => !x.alreadyImported).length} New)
                </button>
              ` : ''}
            </div>
          </div>
        </div>

        ${fetchedCatalog.length ? `
          <div class="row" style="margin-top:6px">
            <div class="col-sm-5"><input class="form-control input-sm" id="catalog-search-input" placeholder="Search external ID, name, category..." value="${esc(catalogSearch)}"/></div>
            <div class="col-sm-4">
              <select class="form-control input-sm" id="catalog-cat-filter">
                <option value="all">All Categories (${extCategories.length})</option>
                ${extCategories.map((c) => `<option value="${esc(c)}" ${catalogCategoryFilter === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
              </select>
            </div>
            <div class="col-sm-3">
              <button type="button" class="btn btn-default btn-sm btn-block" id="catalog-select-visible-btn">Toggle Select Visible (${filteredExt.length})</button>
            </div>
          </div>
          <div class="table-responsive" style="margin-top:10px;max-height:360px;overflow-y:auto">
            <table class="table table-condensed">
              <thead>
                <tr>
                  <th style="width:32px"></th>
                  <th>Ext ID</th>
                  <th>Service & Category</th>
                  <th>Provider Cost</th>
                  <th>Your Price (+${esc(effMarkup)}%)</th>
                  <th>Min / Max</th>
                  <th>Features</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                ${filteredExt.slice(0, 120).map((s) => {
                  const preview = (Number(s.rate) * (1 + effMarkup / 100)).toFixed(4);
                  const checked = catalogSelectedIds.has(String(s.externalServiceId));
                  return `
                    <tr>
                      <td>
                        <input type="checkbox" data-cat-check="${esc(s.externalServiceId)}" ${checked ? 'checked' : ''} ${s.alreadyImported ? 'disabled' : ''}/>
                      </td>
                      <td><code>#${esc(s.externalServiceId)}</code></td>
                      <td>
                        <strong>${esc(s.name)}</strong><br/>
                        <small class="text-muted">${esc(s.category)} • ${esc(s.type)}</small>
                        ${s.description ? `<div class="text-muted" style="font-size:11px">${esc(s.description.slice(0, 120))}</div>` : ''}
                      </td>
                      <td>$${Number(s.rate).toFixed(4)}</td>
                      <td><strong class="text-success">$${preview}</strong></td>
                      <td>${s.min.toLocaleString()} / ${s.max.toLocaleString()}</td>
                      <td>
                        ${s.refill ? pill('Refill', 'info') : ''}
                        ${s.cancel ? pill('Cancel', 'warning') : ''}
                        ${s.dripfeed ? pill('Drip', 'default') : ''}
                      </td>
                      <td>${s.alreadyImported ? pill(`Imported #${s.internalServiceId}`, 'success') : pill('Available', 'primary')}</td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
          ${filteredExt.length > 120 ? `<small class="text-muted">Showing first 120 of ${filteredExt.length} matching services. Use search/category filter or Import All.</small>` : ''}
        ` : ''}
      `}
    </div>

    <div class="well">
      <div class="sp-section-head">
        <div>
          <h4 style="margin:0"><i class="fas fa-exchange-alt"></i> Service Mapping, Pricing & Activation</h4>
          <small class="text-muted">Locked prices (🔒) are never overwritten by automatic or manual provider sync unless you explicitly unlock them.</small>
        </div>
        <div class="sp-btn-row">
          <button type="button" class="btn btn-primary btn-sm" id="mapping-sync-all-btn" ${busyAction ? 'disabled' : ''}>
            <i class="fas fa-sync ${busyAction === 'sync-all' ? 'fa-spin' : ''}"></i> Sync All Services
          </button>
        </div>
      </div>

      <div class="row" style="margin-top:12px">
        <div class="col-sm-5"><input class="form-control input-sm" id="mapping-search-input" placeholder="Search internal ID, external ID, or name..." value="${esc(mappingSearch)}"/></div>
        <div class="col-sm-4">
          <select class="form-control input-sm" id="mapping-provider-filter">
            <option value="all" ${mappingProviderFilter === 'all' ? 'selected' : ''}>All Services (${allServices.length})</option>
            <option value="mapped" ${mappingProviderFilter === 'mapped' ? 'selected' : ''}>Mapped API Services Only</option>
            <option value="local" ${mappingProviderFilter === 'local' ? 'selected' : ''}>Local / Manual Services Only</option>
            ${providers.map((p) => `<option value="${p.id}" ${String(mappingProviderFilter) === String(p.id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
          </select>
        </div>
      </div>

      <div class="table-responsive" style="margin-top:10px">
        <table class="table">
          <thead>
            <tr>
              <th>Internal ID</th>
              <th>Service & Mapping</th>
              <th>Provider Cost</th>
              <th>Selling Rate ($/1K)</th>
              <th>Price Lock</th>
              <th>Active</th>
              <th>Save</th>
            </tr>
          </thead>
          <tbody>
            ${filteredMapped.slice(0, 80).map((s) => `
              <tr>
                <td><strong>#${s.id}</strong></td>
                <td>
                  <strong>${esc(s.name)}</strong><br/>
                  <small class="text-muted">
                    ${s.providerId ? `${esc(s.providerName)} → Ext <code>#${esc(s.externalServiceId)}</code>` : 'Local / Manual'}
                    • Min ${s.min} / Max ${s.max}
                  </small>
                </td>
                <td>${s.providerRate !== null ? `$${Number(s.providerRate).toFixed(4)}` : '—'}</td>
                <td style="width:130px">
                  <input type="number" step="0.0001" min="0.0001" class="form-control input-sm" data-srv-rate="${s.id}" value="${Number(s.rate).toFixed(4)}"/>
                </td>
                <td>
                  <button type="button" class="btn btn-xs ${s.priceLocked ? 'btn-warning' : 'btn-default'}" data-srv-lock="${s.id}" data-locked="${s.priceLocked ? '1' : '0'}" title="Lock prevents sync from overwriting manual selling price">
                    <i class="fas ${s.priceLocked ? 'fa-lock' : 'fa-lock-open'}"></i> ${s.priceLocked ? 'Locked' : 'Auto'}
                  </button>
                </td>
                <td>
                  <button type="button" class="btn btn-xs ${s.active ? 'btn-success' : 'btn-danger'}" data-srv-active="${s.id}" data-active="${s.active ? '1' : '0'}">
                    ${s.active ? 'Active' : 'Disabled'}
                  </button>
                </td>
                <td>
                  <button type="button" class="btn btn-primary btn-xs" data-srv-save="${s.id}">Save</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderRoutingTab(overview, statusBadge) {
  const routedOrders = (overview?.routedOrders || []).filter((o) => {
    if (routingStatusFilter === 'all') return true;
    return o.routingStatus === routingStatusFilter;
  });

  return `
    <div class="well">
      <div class="sp-section-head">
        <div>
          <h4 style="margin:0"><i class="fas fa-route"></i> Automated Order Routing & Provider Sync</h4>
          <small class="text-muted">Internal customer order IDs remain strictly separated from external provider order IDs. Customers never see provider credentials or external IDs.</small>
        </div>
        <div class="sp-btn-row">
          <select class="form-control input-sm" id="routing-status-filter" style="width:auto">
            <option value="all" ${routingStatusFilter === 'all' ? 'selected' : ''}>All Routed Orders</option>
            <option value="dispatched" ${routingStatusFilter === 'dispatched' ? 'selected' : ''}>Dispatched</option>
            <option value="failed" ${routingStatusFilter === 'failed' ? 'selected' : ''}>Failed</option>
            <option value="ambiguous_timeout" ${routingStatusFilter === 'ambiguous_timeout' ? 'selected' : ''}>Timeout Review</option>
          </select>
          <button type="button" class="btn btn-primary btn-sm" id="owner-sync-orders-btn" ${busyAction ? 'disabled' : ''}>
            <i class="fas fa-sync ${busyAction === 'sync-orders' ? 'fa-spin' : ''}"></i> Sync Active Order Statuses
          </button>
        </div>
      </div>

      ${!routedOrders.length ? `
        <div class="sp-empty-box">
          <i class="fas fa-route" style="font-size:30px;opacity:.45"></i>
          <h5>No Routed Orders Yet</h5>
          <p class="text-muted">When customers order any service mapped to an API V2 provider, routing records and external provider order IDs appear here automatically.</p>
        </div>
      ` : `
        <div class="table-responsive" style="margin-top:14px">
          <table class="table">
            <thead>
              <tr>
                <th>Internal ID</th>
                <th>Customer & Service</th>
                <th>Provider & Ext ID</th>
                <th>Order Status</th>
                <th>Routing State</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${routedOrders.map((o) => `
                <tr>
                  <td><strong>#${o.id}</strong><br/><small class="text-muted">${fmtDate(o.createdAt)}</small></td>
                  <td>
                    <strong>@${esc(o.customerUsername)}</strong><br/>
                    <small>${esc(o.serviceName)} (Qty ${o.quantity.toLocaleString()})</small>
                  </td>
                  <td>
                    <strong>${esc(o.providerName)}</strong><br/>
                    ${o.externalOrderId ? `Ext ID: <code>#${esc(o.externalOrderId)}</code>` : '<span class="text-muted">Not submitted</span>'}
                    ${o.refillExternalId ? `<br/><small>Refill ID: <code>#${esc(o.refillExternalId)}</code> (${esc(o.refillStatus || 'Pending')})</small>` : ''}
                  </td>
                  <td>${statusBadge(o.status)}<br/><small class="text-muted">Remains: ${o.remains}</small></td>
                  <td>
                    ${pill(o.routingStatus, routingTone(o.routingStatus))}
                    ${o.retryCount ? `<br/><small class="text-muted">Retries: ${o.retryCount}</small>` : ''}
                    ${o.lastRouteError ? `<div class="text-danger" style="font-size:11.5px;margin-top:3px">${esc(o.lastRouteError)}</div>` : ''}
                  </td>
                  <td>
                    <div class="sp-btn-row">
                      ${!o.externalOrderId ? `<button type="button" class="btn btn-warning btn-xs" data-route-retry="${o.id}">Retry Send</button>` : ''}
                      ${o.externalOrderId ? `<button type="button" class="btn btn-info btn-xs" data-route-sync="${o.id}">Sync Status</button>` : ''}
                      ${o.refillExternalId ? `<button type="button" class="btn btn-default btn-xs" data-route-refill="${o.id}">Refill Status</button>` : ''}
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>
  `;
}

function renderLogsTab(overview) {
  const syncHistory = overview?.syncHistory || [];
  const apiLogs = overview?.apiLogs || [];

  return `
    <div class="well">
      <h4><i class="fas fa-history"></i> Synchronization History</h4>
      <div class="table-responsive">
        <table class="table table-condensed">
          <thead><tr><th>Time</th><th>Provider</th><th>Trigger</th><th>Status</th><th>Stats</th><th>Error</th></tr></thead>
          <tbody>
            ${!syncHistory.length ? '<tr><td colspan="6" class="text-muted">No synchronization runs recorded yet.</td></tr>' : syncHistory.map((h) => `
              <tr>
                <td><small>${fmtDate(h.finishedAt)}</small></td>
                <td><strong>${esc(h.providerName)}</strong></td>
                <td>${pill(h.triggerType, 'default')}</td>
                <td>${pill(h.status, h.status === 'success' ? 'success' : 'danger')}</td>
                <td><small>Fetched ${h.fetchedCount} • Updated ${h.updatedCount} • Deactivated ${h.deactivatedCount} • Locked ${h.priceLockedSkipped}</small></td>
                <td><small class="text-danger">${esc(h.error)}</small></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="well">
      <h4><i class="fas fa-terminal"></i> Outbound API V2 Logs (Keys Redacted)</h4>
      <div class="table-responsive">
        <table class="table table-condensed">
          <thead><tr><th>Time</th><th>Provider</th><th>Action</th><th>HTTP</th><th>Latency</th><th>Summary / Error</th></tr></thead>
          <tbody>
            ${!apiLogs.length ? '<tr><td colspan="6" class="text-muted">No outbound API calls logged yet.</td></tr>' : apiLogs.map((l) => `
              <tr>
                <td><small>${fmtDate(l.createdAt)}</small></td>
                <td><strong>${esc(l.providerName)}</strong></td>
                <td><code>${esc(l.action)}</code></td>
                <td>${pill(l.ok ? `${l.statusCode || 200} OK` : `${l.statusCode || 'ERR'}`, l.ok ? 'success' : 'danger')}</td>
                <td><small>${l.latencyMs}ms</small></td>
                <td style="max-width:340px;word-break:break-word">
                  ${l.error ? `<span class="text-danger">${esc(l.error)}</span>` : `<small>${esc(l.responseSummary)}</small>`}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderSecurityTab({ isOwner, user, overview }) {
  const auditLogs = overview?.auditLogs || [];
  return `
    <div class="row">
      <div class="col-md-6">
        <div class="well">
          <h4><i class="fas fa-mobile-alt"></i> Two-Factor Authentication (TOTP 2FA)</h4>
          <p class="text-muted" style="font-size:13px">Protect your account with Google Authenticator, Authy, or 1Password 6-digit codes.</p>
          <p>Current Status: ${user.twoFactorEnabled ? pill('Enabled', 'success') : pill('Not Enabled', 'warning')}</p>

          ${lastRecoveryCodes ? `
            <div class="alert alert-warning">
              <strong>Save Your One-Time Recovery Codes Now:</strong> These will not be shown again.
              <div class="sp-code-block" style="margin-top:8px">${esc(lastRecoveryCodes.join('\n'))}</div>
            </div>
          ` : ''}

          ${!user.twoFactorEnabled ? `
            ${pending2faQr ? `
              <div style="text-align:center;margin:14px 0">
                <img src="${esc(pending2faQr.qrDataUrl)}" alt="2FA QR Code" style="border-radius:10px;border:1px solid rgba(0,0,0,0.1);padding:6px;background:#fff"/>
                <div style="margin-top:8px;font-size:12px">Manual Key: <code>${esc(pending2faQr.secret)}</code></div>
              </div>
              <form id="verify-2fa-form">
                <div class="form-group">
                  <label class="control-label">Enter 6-Digit Authenticator Code</label>
                  <input class="form-control" name="code" pattern="[0-9]{6}" maxlength="6" placeholder="123456" required/>
                </div>
                <button type="submit" class="btn btn-success btn-block">Verify & Enable 2FA</button>
              </form>
            ` : `
              <button type="button" class="btn btn-primary btn-block" id="start-2fa-setup-btn">Setup 2FA Authenticator</button>
            `}
          ` : `
            <form id="disable-2fa-form">
              <div class="form-group"><label class="control-label">Current Password</label><input class="form-control" type="password" name="password" required/></div>
              <div class="form-group"><label class="control-label">6-Digit 2FA Code (or Recovery Code)</label><input class="form-control" name="code" required/></div>
              <button type="submit" class="btn btn-danger btn-block">Disable 2FA</button>
            </form>
          `}
        </div>
      </div>

      <div class="col-md-6">
        <div class="well">
          <div class="sp-section-head">
            <h4 style="margin:0"><i class="fas fa-desktop"></i> Active Sessions</h4>
            <button type="button" class="btn btn-warning btn-xs" id="revoke-other-sessions-btn">Sign Out Other Sessions</button>
          </div>
          <div class="table-responsive" style="margin-top:10px">
            <table class="table table-condensed">
              <thead><tr><th>Session</th><th>IP</th><th>Created</th><th>Status</th></tr></thead>
              <tbody>
                ${!activeSessionsCache.length ? '<tr><td colspan="4" class="text-muted">Click Security tab to refresh active sessions.</td></tr>' : activeSessionsCache.map((s) => `
                  <tr>
                    <td><code>${esc(s.id)}</code></td>
                    <td><small>${esc(s.ip)}</small></td>
                    <td><small>${fmtDate(s.createdAt)}</small></td>
                    <td>${s.isCurrent ? pill('Current', 'success') : pill('Active', 'default')}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>

    ${isOwner ? `
      <div class="well">
        <h4><i class="fas fa-clipboard-list"></i> Security & Administrative Audit Log</h4>
        <div class="table-responsive">
          <table class="table table-condensed">
            <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Target</th><th>IP</th><th>Details</th></tr></thead>
            <tbody>
              ${!auditLogs.length ? '<tr><td colspan="6" class="text-muted">No audit events recorded yet.</td></tr>' : auditLogs.map((a) => `
                <tr>
                  <td><small>${fmtDate(a.createdAt)}</small></td>
                  <td><strong>${esc(a.actorUsername)}</strong> ${pill(a.actorRole, a.actorRole === 'owner' ? 'primary' : 'default')}</td>
                  <td><code>${esc(a.action)}</code></td>
                  <td><small>${esc(a.target)}</small></td>
                  <td><small>${esc(a.ip)}</small></td>
                  <td><small>${esc(JSON.stringify(a.details || {}))}</small></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : ''}
  `;
}

function openProviderModal(existing, overview, { openModal, closeModal, toast, refreshOwner }) {
  const isEdit = Boolean(existing);
  const adapters = overview?.adapters || [{ id: 'standard-v2', label: 'Standard SMM Panel API v2' }];
  const defaultMarkup = existing ? existing.defaultMarkupPct : (overview?.ownerMeta?.globalMarkupPct ?? 30);
  const defaultInterval = existing ? existing.syncIntervalMins : (overview?.ownerMeta?.defaultSyncIntervalMins ?? 15);

  openModal(isEdit ? `Edit Provider: ${existing.name}` : 'Add New API V2 Provider', `
    <form id="provider-modal-form">
      <div class="form-group">
        <label class="control-label">1. Provider Name</label>
        <input class="form-control" name="name" value="${esc(existing?.name || '')}" placeholder="e.g. PeakSMM Wholesale" required/>
      </div>
      <div class="form-group">
        <label class="control-label">2. API URL (HTTPS Only)</label>
        <input class="form-control" type="url" name="apiUrl" value="${esc(existing?.apiUrl || '')}" placeholder="https://providerpanel.com/api/v2" required/>
      </div>
      <div class="form-group">
        <label class="control-label">3. API Key ${isEdit ? `(leave blank to keep ${esc(existing.apiKeyMask)})` : ''}</label>
        <input class="form-control" type="password" name="apiKey" placeholder="${isEdit ? 'Enter new API key to rotate' : 'Paste official provider API key'}" ${isEdit ? '' : 'required'}/>
      </div>
      <div class="row">
        <div class="col-xs-6">
          <div class="form-group">
            <label class="control-label">4. API Version</label>
            <select class="form-control" name="apiVersion">
              <option value="v2" ${(existing?.apiVersion || 'v2') === 'v2' ? 'selected' : ''}>API v2 (Standard)</option>
              <option value="v2.1" ${existing?.apiVersion === 'v2.1' ? 'selected' : ''}>API v2.1</option>
            </select>
          </div>
        </div>
        <div class="col-xs-6">
          <div class="form-group">
            <label class="control-label">5. Provider Status</label>
            <select class="form-control" name="status">
              <option value="active" ${(existing?.status || 'active') === 'active' ? 'selected' : ''}>Active</option>
              <option value="disabled" ${existing?.status === 'disabled' ? 'selected' : ''}>Disabled</option>
            </select>
          </div>
        </div>
      </div>
      <div class="form-group">
        <label class="control-label">Provider Adapter Format</label>
        <select class="form-control" name="adapterType">
          ${adapters.map((a) => `<option value="${esc(a.id)}" ${(existing?.adapterType || 'standard-v2') === a.id ? 'selected' : ''}>${esc(a.label)}</option>`).join('')}
        </select>
      </div>
      <div class="row">
        <div class="col-xs-6">
          <div class="form-group">
            <label class="control-label">Default Profit Markup (%)</label>
            <input class="form-control" type="number" step="0.5" min="0" name="defaultMarkupPct" value="${esc(defaultMarkup)}" required/>
          </div>
        </div>
        <div class="col-xs-6">
          <div class="form-group">
            <label class="control-label">Auto-Sync Interval (mins)</label>
            <input class="form-control" type="number" min="5" max="1440" name="syncIntervalMins" value="${esc(defaultInterval)}" required/>
          </div>
        </div>
      </div>
      <div class="form-group">
        <label style="cursor:pointer;font-weight:600">
          <input type="checkbox" name="autoSyncEnabled" ${existing ? (existing.autoSyncEnabled ? 'checked' : '') : 'checked'}/>
          Enable Automatic Background Service Synchronization
        </label>
      </div>
      <button type="submit" class="btn btn-primary btn-block">${isEdit ? 'Save Provider Changes' : 'Encrypt Key & Save Provider'}</button>
    </form>
  `);

  const form = document.getElementById('provider-modal-form');
  if (form) {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(form));
      fd.autoSyncEnabled = Boolean(form.querySelector('[name="autoSyncEnabled"]').checked);
      try {
        const res = isEdit
          ? await Store.request(`/api/owner/providers/${existing.id}`, fd, 'PUT')
          : await Store.request('/api/owner/providers', fd, 'POST');
        closeModal();
        toast(res.message);
        await refreshOwner();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }
}

export async function ensureOwnerDataLoaded(render) {
  const user = Store.state?.user;
  if (!user) return;
  if (user.role === 'owner' && !Store.ownerOverview) {
    try {
      await Store.fetchOwnerOverview();
      render();
    } catch (_) {}
  }
  if (activeAdminTab === 'security') {
    try {
      const s = await Store.request('/api/account/sessions', null, 'GET');
      activeSessionsCache = s.sessions || [];
      render();
    } catch (_) {}
  }
}

export function bindOwnerSetupEvents({ root, toast, navigate }) {
  const form = document.getElementById('owner-setup-form');
  if (!form) return;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    if (fd.password !== fd.confirmPassword) {
      return toast('Passwords do not match', 'error');
    }
    busyAction = 'owner-setup';
    try {
      await Store.request('/api/owner/setup', fd, 'POST');
      await Store.init();
      await Store.fetchOwnerOverview();
      history.replaceState({}, '', '/');
      toast('Verified Owner account established! Public owner setup is now permanently locked.');
      navigate('admin');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      busyAction = '';
    }
  };
}

export function bindOwnerAdminEvents({ root, render, toast, openModal, closeModal }) {
  const isOwner = Store.state?.user?.role === 'owner';

  const refreshOwner = async () => {
    await Store.init();
    if (isOwner) {
      await Store.fetchOwnerOverview();
    }
    if (activeAdminTab === 'security') {
      try {
        const s = await Store.request('/api/account/sessions', null, 'GET');
        activeSessionsCache = s.sessions || [];
      } catch (_) {}
    }
    render();
  };

  // Tab switcher
  root.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.onclick = async () => {
      activeAdminTab = btn.dataset.adminTab;
      if (activeAdminTab === 'security') {
        try {
          const s = await Store.request('/api/account/sessions', null, 'GET');
          activeSessionsCache = s.sessions || [];
        } catch (_) {}
      } else if (isOwner) {
        try {
          await Store.fetchOwnerOverview();
        } catch (_) {}
      }
      render();
    };
  });

  // Owner global profit margin & sync settings
  const settingsForm = document.getElementById('owner-settings-form');
  if (settingsForm) {
    settingsForm.onsubmit = async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(settingsForm));
      fd.autoSyncOrdersEnabled = Boolean(settingsForm.querySelector('[name="autoSyncOrdersEnabled"]').checked);
      try {
        const r = await Store.request('/api/owner/settings', fd, 'POST');
        toast(r.message);
        await refreshOwner();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }

  // Create delegated admin
  const createAdminForm = document.getElementById('owner-create-admin-form');
  if (createAdminForm) {
    createAdminForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await Store.request('/api/owner/admins', Object.fromEntries(new FormData(createAdminForm)), 'POST');
        toast(r.message);
        createAdminForm.reset();
        await refreshOwner();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }

  root.querySelectorAll('[data-admin-status]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const r = await Store.request(`/api/owner/admins/${btn.dataset.adminStatus}/status`, { status: btn.dataset.next }, 'POST');
        toast(r.message);
        await refreshOwner();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  root.querySelectorAll('[data-admin-remove]').forEach((btn) => {
    btn.onclick = () => {
      openModal('Remove Delegated Admin', `
        <p>Permanently remove administrator <strong>${esc(btn.dataset.name)}</strong> and revoke all active sessions?</p>
        <div class="sp-btn-row" style="justify-content:flex-end;margin-top:14px">
          <button type="button" class="btn btn-default" id="cancel-del-admin">Cancel</button>
          <button type="button" class="btn btn-danger" id="confirm-del-admin">Remove Admin</button>
        </div>
      `);
      document.getElementById('cancel-del-admin').onclick = closeModal;
      document.getElementById('confirm-del-admin').onclick = async () => {
        try {
          const r = await Store.request(`/api/owner/admins/${btn.dataset.adminRemove}`, null, 'DELETE');
          closeModal();
          toast(r.message);
          await refreshOwner();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    };
  });

  // Add / Edit Provider Modal
  document.getElementById('owner-add-provider-btn')?.addEventListener('click', () => {
    openProviderModal(null, Store.ownerOverview, { openModal, closeModal, toast, refreshOwner });
  });

  root.querySelectorAll('[data-prov-edit]').forEach((btn) => {
    btn.onclick = () => {
      const p = (Store.ownerOverview?.providers || []).find((x) => x.id === Number(btn.dataset.provEdit));
      if (p) openProviderModal(p, Store.ownerOverview, { openModal, closeModal, toast, refreshOwner });
    };
  });

  root.querySelectorAll('[data-prov-test]').forEach((btn) => {
    btn.onclick = async () => {
      busyAction = 'test';
      render();
      try {
        const r = await Store.request(`/api/owner/providers/${btn.dataset.provTest}/test`, {}, 'POST');
        toast(r.message);
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        busyAction = '';
        await refreshOwner();
      }
    };
  });

  root.querySelectorAll('[data-prov-bal]').forEach((btn) => {
    btn.onclick = async () => {
      busyAction = 'bal';
      render();
      try {
        const r = await Store.request(`/api/owner/providers/${btn.dataset.provBal}/balance`, {}, 'POST');
        toast(r.message);
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        busyAction = '';
        await refreshOwner();
      }
    };
  });

  root.querySelectorAll('[data-prov-sync]').forEach((btn) => {
    btn.onclick = async () => {
      busyAction = 'sync';
      render();
      try {
        const r = await Store.request(`/api/owner/providers/${btn.dataset.provSync}/sync`, {}, 'POST');
        toast(r.message);
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        busyAction = '';
        await refreshOwner();
      }
    };
  });

  root.querySelectorAll('[data-prov-toggle]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const r = await Store.request(`/api/owner/providers/${btn.dataset.provToggle}/toggle`, {}, 'POST');
        toast(r.message);
        await refreshOwner();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  root.querySelectorAll('[data-prov-import]').forEach((btn) => {
    btn.onclick = () => {
      selectedImportProviderId = Number(btn.dataset.provImport);
      fetchedCatalog = [];
      catalogSelectedIds.clear();
      activeAdminTab = 'mapping';
      render();
    };
  });

  root.querySelectorAll('[data-prov-del]').forEach((btn) => {
    btn.onclick = () => {
      openModal('Delete API V2 Provider', `
        <p>Delete provider <strong>${esc(btn.dataset.name)}</strong>? Any mapped services from this provider will be safely deactivated.</p>
        <div class="sp-btn-row" style="justify-content:flex-end;margin-top:14px">
          <button type="button" class="btn btn-default" id="cancel-del-prov">Cancel</button>
          <button type="button" class="btn btn-danger" id="confirm-del-prov">Delete Provider</button>
        </div>
      `);
      document.getElementById('cancel-del-prov').onclick = closeModal;
      document.getElementById('confirm-del-prov').onclick = async () => {
        try {
          const r = await Store.request(`/api/owner/providers/${btn.dataset.provDel}`, null, 'DELETE');
          closeModal();
          toast(r.message);
          await refreshOwner();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    };
  });

  // Sync All Services buttons
  const syncAllHandler = async () => {
    busyAction = 'sync-all';
    render();
    try {
      const r = await Store.request('/api/owner/sync-all', {}, 'POST');
      toast(r.message);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      busyAction = '';
      await refreshOwner();
    }
  };
  document.getElementById('owner-sync-all-btn')?.addEventListener('click', syncAllHandler);
  document.getElementById('owner-sync-all-quick')?.addEventListener('click', syncAllHandler);
  document.getElementById('mapping-sync-all-btn')?.addEventListener('click', syncAllHandler);

  // Import & Mapping Tab Controls
  const impProvSel = document.getElementById('import-provider-select');
  if (impProvSel) {
    impProvSel.onchange = () => {
      selectedImportProviderId = Number(impProvSel.value);
      fetchedCatalog = [];
      catalogSelectedIds.clear();
      catalogMarkupInput = '';
      render();
    };
  }
  const impMarkup = document.getElementById('import-markup-input');
  if (impMarkup) {
    impMarkup.oninput = () => { catalogMarkupInput = impMarkup.value; };
    impMarkup.onchange = () => { catalogMarkupInput = impMarkup.value; render(); };
  }

  document.getElementById('fetch-catalog-btn')?.addEventListener('click', async () => {
    if (!selectedImportProviderId) return;
    busyAction = 'fetch-catalog';
    render();
    try {
      const r = await Store.request(`/api/owner/providers/${selectedImportProviderId}/fetch-services`, {}, 'POST');
      fetchedCatalog = r.services || [];
      catalogSelectedIds.clear();
      catalogCategoryFilter = 'all';
      toast(`Fetched ${fetchedCatalog.length} live services (${r.latencyMs}ms)`);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      busyAction = '';
      render();
    }
  });

  document.getElementById('catalog-search-input')?.addEventListener('input', (e) => {
    catalogSearch = e.target.value;
    render();
  });
  document.getElementById('catalog-cat-filter')?.addEventListener('change', (e) => {
    catalogCategoryFilter = e.target.value;
    render();
  });

  root.querySelectorAll('[data-cat-check]').forEach((cb) => {
    cb.onchange = () => {
      if (cb.checked) catalogSelectedIds.add(cb.dataset.catCheck);
      else catalogSelectedIds.delete(cb.dataset.catCheck);
      render();
    };
  });

  document.getElementById('catalog-select-visible-btn')?.addEventListener('click', () => {
    const visibleNew = fetchedCatalog.filter((s) => {
      if (s.alreadyImported) return false;
      if (catalogCategoryFilter !== 'all' && s.category !== catalogCategoryFilter) return false;
      if (catalogSearch.trim()) {
        const q = catalogSearch.trim().toLowerCase();
        return s.name.toLowerCase().includes(q) || String(s.externalServiceId).includes(q) || s.category.toLowerCase().includes(q);
      }
      return true;
    });
    const allSelected = visibleNew.length > 0 && visibleNew.every((s) => catalogSelectedIds.has(String(s.externalServiceId)));
    visibleNew.forEach((s) => {
      if (allSelected) catalogSelectedIds.delete(String(s.externalServiceId));
      else catalogSelectedIds.add(String(s.externalServiceId));
    });
    render();
  });

  const doImport = async (importAll) => {
    if (!selectedImportProviderId) return;
    busyAction = 'import';
    render();
    try {
      const r = await Store.request(`/api/owner/providers/${selectedImportProviderId}/import-services`, {
        importAll,
        selectedExternalIds: [...catalogSelectedIds],
        markupPct: catalogMarkupInput !== '' ? Number(catalogMarkupInput) : undefined
      }, 'POST');
      toast(r.message);
      catalogSelectedIds.clear();
      fetchedCatalog = [];
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      busyAction = '';
      await refreshOwner();
    }
  };
  document.getElementById('import-selected-btn')?.addEventListener('click', () => doImport(false));
  document.getElementById('import-all-btn')?.addEventListener('click', () => doImport(true));

  // Service Mapping Table Controls
  document.getElementById('mapping-search-input')?.addEventListener('input', (e) => {
    mappingSearch = e.target.value;
    render();
  });
  document.getElementById('mapping-provider-filter')?.addEventListener('change', (e) => {
    mappingProviderFilter = e.target.value;
    render();
  });

  root.querySelectorAll('[data-srv-save]').forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.srvSave;
      const rateInput = root.querySelector(`[data-srv-rate="${id}"]`);
      try {
        const r = await Store.request(`/api/owner/services/${id}`, { rate: Number(rateInput?.value) }, 'PUT');
        toast(r.message);
        await refreshOwner();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  root.querySelectorAll('[data-srv-lock]').forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.srvLock;
      const nextLocked = btn.dataset.locked !== '1';
      try {
        const r = await Store.request(`/api/owner/services/${id}`, { priceLocked: nextLocked }, 'PUT');
        toast(nextLocked ? 'Selling price locked against sync overwrites' : 'Selling price unlocked for auto-markup sync');
        await refreshOwner();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  root.querySelectorAll('[data-srv-active]').forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.srvActive;
      const nextActive = btn.dataset.active !== '1';
      try {
        const r = await Store.request(`/api/owner/services/${id}`, { active: nextActive }, 'PUT');
        toast(nextActive ? 'Service enabled for customers' : 'Service disabled');
        await refreshOwner();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  // Order Routing Controls
  document.getElementById('routing-status-filter')?.addEventListener('change', (e) => {
    routingStatusFilter = e.target.value;
    render();
  });
  document.getElementById('owner-sync-orders-btn')?.addEventListener('click', async () => {
    busyAction = 'sync-orders';
    render();
    try {
      const r = await Store.request('/api/owner/orders/sync-all', {}, 'POST');
      toast(r.message);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      busyAction = '';
      await refreshOwner();
    }
  });

  root.querySelectorAll('[data-route-retry]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const r = await Store.request(`/api/owner/orders/${btn.dataset.routeRetry}/retry`, {}, 'POST');
        toast(r.message);
        await refreshOwner();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  root.querySelectorAll('[data-route-sync]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const r = await Store.request(`/api/orders/${btn.dataset.routeSync}/sync`, {}, 'POST');
        toast(r.message);
        await refreshOwner();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  root.querySelectorAll('[data-route-refill]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const r = await Store.request(`/api/owner/orders/${btn.dataset.routeRefill}/refill-status`, {}, 'POST');
        toast(r.message);
        await refreshOwner();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  // 2FA & Sessions Controls
  document.getElementById('start-2fa-setup-btn')?.addEventListener('click', async () => {
    try {
      pending2faQr = await Store.request('/api/account/2fa/setup', {}, 'POST');
      lastRecoveryCodes = null;
      render();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  const verify2faForm = document.getElementById('verify-2fa-form');
  if (verify2faForm) {
    verify2faForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await Store.request('/api/account/2fa/verify', Object.fromEntries(new FormData(verify2faForm)), 'POST');
        pending2faQr = null;
        lastRecoveryCodes = r.recoveryCodes || null;
        toast(r.message);
        await refreshOwner();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }

  const disable2faForm = document.getElementById('disable-2fa-form');
  if (disable2faForm) {
    disable2faForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await Store.request('/api/account/2fa/disable', Object.fromEntries(new FormData(disable2faForm)), 'POST');
        lastRecoveryCodes = null;
        toast(r.message);
        await refreshOwner();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }

  document.getElementById('revoke-other-sessions-btn')?.addEventListener('click', async () => {
    try {
      const r = await Store.request('/api/account/sessions/revoke-all', {}, 'POST');
      toast(r.message);
      await refreshOwner();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}
