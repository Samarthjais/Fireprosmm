import { Store } from './store.js';
import {
  renderOwnerSetupPage,
  renderOwnerAdminWorkspace,
  bindOwnerSetupEvents,
  bindOwnerAdminEvents,
  ensureOwnerDataLoaded,
  resetOwnerAdminState
} from './ownerAdmin.js';

const root = document.getElementById('app');
const toastStack = document.getElementById('toast-stack');
const modalRoot = document.getElementById('modal-root');

let currentView = 'home';
let faqCategory = 'General';
let orderStatusFilter = 'All';
let servicePlatformFilter = 'all';
let newOrderPlatform = 'all';
let selectedServiceId = null;
let selectedTicketId = null;
let sidebarOpen = false;
let guestNavOpen = false;
let notifyOpen = false;

/** Escapes HTML special characters. */
function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Shows an in-page toast notification. */
function toast(msg, type = 'success') {
  const el = document.createElement('div');
  el.className = `sp-toast ${type}`;
  el.textContent = msg;
  toastStack.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

/** Opens an in-page modal dialog. */
function openModal(title, bodyHtml) {
  modalRoot.innerHTML = `
    <div class="sp-modal-backdrop" id="modal-backdrop">
      <div class="sp-modal-card">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px">
          <h4 style="margin:0;font-weight:700">${esc(title)}</h4>
          <button type="button" class="btn btn-default btn-sm" id="modal-close">×</button>
        </div>
        <div>${bodyHtml}</div>
      </div>
    </div>
  `;
  document.getElementById('modal-close').onclick = closeModal;
  document.getElementById('modal-backdrop').onclick = (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  };
}

function closeModal() {
  modalRoot.innerHTML = '';
}

function applyBodyClasses() {
  const user = Store.state?.user;
  document.body.id = user ? 'index' : 'login';
  document.body.className = user ? 'index authorized userauth' : 'login unauthorized';
  if (Store.getTheme() === 'dark') document.body.classList.add('darkmode');
  if (Store.getInterfaceMode() === 'phone') document.body.classList.add('phone-preview');
}

function toggleTheme() {
  Store.setTheme(Store.getTheme() === 'dark' ? 'light' : 'dark');
  applyBodyClasses();
  render();
}

function toggleInterfaceMode() {
  const next = Store.getInterfaceMode() === 'phone' ? 'web' : 'phone';
  Store.setInterfaceMode(next);
  applyBodyClasses();
  toast(next === 'phone' ? 'Switched to Phone Interface' : 'Switched to Website Interface');
  render();
}

function navigate(view, opts = {}) {
  const user = Store.state?.user;
  if (view === 'admin' && (!user || (user.role !== 'owner' && user.role !== 'admin'))) {
    currentView = user ? 'neworder' : 'home';
    toast('Access denied', 'error');
    render();
    return;
  }
  currentView = view;
  sidebarOpen = false;
  guestNavOpen = false;
  if (opts.serviceId) selectedServiceId = Number(opts.serviceId);
  if (opts.platform) servicePlatformFilter = opts.platform;
  if (view !== 'owner-setup' && location.pathname === '/owner-setup') {
    history.replaceState({}, '', '/');
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
  render();
  if (view === 'admin') {
    ensureOwnerDataLoaded(render);
  }
}

function copyText(text, label = 'Copied!') {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => toast(label)).catch(() => toast(label + ': ' + text));
  } else {
    toast(label + ': ' + text);
  }
}

function statusBadge(status) {
  const map = {
    Completed: 'label-success',
    Active: 'label-success',
    Answered: 'label-success',
    'In Progress': 'label-info',
    Processing: 'label-info',
    Pending: 'label-warning',
    Partial: 'label-warning',
    Paused: 'label-warning',
    Canceled: 'label-danger',
    Closed: 'label-danger',
    Stopped: 'label-danger'
  };
  return `<span class="label ${map[status] || 'label-default'}">${esc(status)}</span>`;
}

function openCurrencyModal() {
  const currencies = Store.state.site.currencies;
  const active = Store.getCurrencyCode();
  const rows = currencies.map((c) => `
    <button class="btn ${c.code === active ? 'btn-primary' : 'btn-default'} btn-block" style="margin-top:8px" data-pick-currency="${esc(c.code)}">
      ${esc(c.symbol)} — ${esc(c.code)} (${esc(c.name)})
    </button>
  `).join('');
  openModal('Select Your Currency', `<p>Display prices and wallet balances convert automatically.</p>${rows}`);
  modalRoot.querySelectorAll('[data-pick-currency]').forEach((btn) => {
    btn.onclick = () => {
      Store.setCurrencyCode(btn.dataset.pickCurrency);
      closeModal();
      toast(`Currency changed to ${btn.dataset.pickCurrency}`);
      render();
    };
  });
}

function openResetPasswordModal() {
  openModal('Reset Password', `
    <p>Enter your registered email address to receive reset instructions.</p>
    <div class="form-group">
      <label class="control-label">Email Address</label>
      <input type="email" id="reset-email" class="form-control" placeholder="you@example.com"/>
    </div>
    <button type="button" class="btn btn-primary btn-block" id="reset-send-btn">Send Reset Link</button>
  `);
  document.getElementById('reset-send-btn').onclick = () => {
    const val = document.getElementById('reset-email').value.trim();
    if (!val.includes('@')) return toast('Enter a valid email address', 'error');
    closeModal();
    toast(`Reset instructions sent to ${val}`);
  };
}

// ==========================================
// GUEST UI (EXACT header.twig + login.twig)
// ==========================================

function renderGuestNav() {
  const { site } = Store.state;
  const isPhone = Store.getInterfaceMode() === 'phone';
  const navItems = [
    ['signup', 'Signup'],
    ['home', 'Login'],
    ['services', 'Services'],
    ['terms', 'Terms'],
    ['blog', 'Blog'],
    ['api', 'API']
  ];
  return `
    <nav class="navbar navbar-default navbar-fixed-top guestnav">
      <div class="container-fluid">
        <div class="navbar-header">
          <button type="button" class="navbar-toggle threedblue ${guestNavOpen ? '' : 'collapsed'}" id="guest-nav-toggle" aria-expanded="${guestNavOpen}">
            <span class="sr-only">Toggle navigation</span>
            <span class="icon-bar"></span>
            <span class="icon-bar"></span>
            <span class="icon-bar"></span>
          </button>
          <a class="navbar-brand" data-nav="home" style="cursor:pointer">
            <img src="${esc(site.logoPath)}" alt="${esc(site.brandName)}" class="panel_icon_class"/>
          </a>
        </div>
        <div id="navbar" class="collapse navbar-collapse ${guestNavOpen ? 'in' : ''}">
          <ul class="nav navbar-nav navbar-right">
            ${navItems.map(([id, label]) => `
              <li class="${currentView === id ? 'active' : ''}">
                <a data-nav="${id}" style="cursor:pointer">${label}<span class="highlightbadge">🔥New</span></a>
              </li>
            `).join('')}
            <li><a href="javascript:void(0)" id="iface-toggle">${isPhone ? '🖥️ Web UI' : '📱 Phone UI'}</a></li>
            <li><a href="javascript:void(0)" id="theme-toggle">${Store.getTheme() === 'dark' ? '☀️ Light' : '🌙 Dark'}</a></li>
            <li><a href="javascript:void(0)" id="currency-btn">${esc(Store.getCurrencyCode())}</a></li>
          </ul>
        </div>
      </div>
    </nav>
  `;
}

function renderLanding() {
  const { site, stats, faqs } = Store.state;
  const faqCats = ['General', 'Pricing', 'Dashboard', 'API'];
  const shownFaqs = faqs.filter((f) => f.category === faqCategory);

  return `
    <div class="main-content sideclosdmain">
      <section class="firstSec">
        <div class="container">
          <div class="row">
            <div class="col-md-8 col-md-offset-2">
              <div class="topcont">
                <span class="subtop"><i class="far fa-globe-europe"></i> #1 Best SMM Panel</span>
                <h1>Lighting The Path To <span>Succes!</span></h1>
                <p>Boost Your Social Media Game and Dominate the Digital World with <b>${esc(site.brandName)}</b> - Your Trusted Partner for Unbeatable Growth Strategies and Professional Support!</p>
                <div class="button-grp">
                  <a data-nav="signup" class="btn btn-primary" style="cursor:pointer"><i class="fad fa-user-secret"></i> Create Account!</a>
                  <a data-nav="services" class="btn btn-secondary" style="cursor:pointer"><i class="fad fa-server"></i> Services</a>
                  <button type="button" class="btn btn-primary" id="demo-user-btn" style="margin-left:6px"><i class="fas fa-bolt"></i> Demo Dashboard</button>
                </div>
              </div>
            </div>
          </div>

          <div class="row">
            <div class="col-md-12">
              <div class="loginbox">
                <form id="login-form" style="display:flex;flex-wrap:wrap;gap:12px;width:100%;align-items:center">
                  <div class="loginbox-child" style="flex:1;min-width:180px">
                    <input name="username" class="form-control" id="username" type="text" placeholder="Username (try: alex_creator)" required/>
                  </div>
                  <div class="loginbox-child" style="flex:1;min-width:180px">
                    <input name="password" class="form-control" id="password" type="password" placeholder="Password (demo123)" required/>
                    <a id="forgot-pw-link" class="forgot-password" style="cursor:pointer">Reset</a>
                  </div>
                  <div class="loginbox-child" style="display:flex;align-items:center;gap:10px">
                    <div class="checkbox-wrapper-31">
                      <input type="checkbox" id="remember" value="1" class="ios-checkbox" checked/>
                      <svg viewBox="0 0 35.6 35.6">
                        <circle class="background" cx="17.8" cy="17.8" r="17.8"></circle>
                        <circle class="stroke" cx="17.8" cy="17.8" r="14.37"></circle>
                        <polyline class="check" points="11.78 18.12 15.55 22.23 25.17 12.87"></polyline>
                      </svg>
                    </div>
                    <button type="submit" class="btn btn-primary">Sign in</button>
                    <button type="button" class="btn btn-default" id="quick-demo-user">Demo User</button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="secondSec">
        <div class="container">
          <div class="row"><div class="col-md-12"><div class="secheading"><h2><span>Discover the Benefits of Using the Best SMM Panel</span>!</h2></div></div></div>
          <div class="row">
            <div class="col-md-12">
              <div class="tagssetdown">
                <span class="tags tagstiltcentro primback">${stats.totalOrders.toLocaleString()}+ Orders Completed</span>
                <span class="tags tagstiltlefy">24/7 Customer Support</span>
                <span class="tags primback">Multiple payment methods</span>
                <span class="tags tagstiltlefy">9.9/10 satisfaction</span>
                <span class="tags tagstiltcentro">Distributor panel</span>
                <span class="tags tagstiltlefy">1644 high-quality and affordable services</span>
                <span class="tags tagstiltrighy">+200K happy customers</span>
                <span class="tags tagstiltcentro primback">Reference system</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="thirdSec">
        <div class="container">
          <div class="row"><div class="col-md-12"><div class="secheading"><h2>Why Choose <span>${esc(site.brandName)}</span>?</h2></div></div></div>
          <div class="row">
            <div class="col-md-12">
              <div class="gridrow">
                <div class="gridcol">
                  <div>
                    <h2>Swift and Seamless Solutions</h2>
                    <p>${esc(site.brandName)} provides rapid ROI delivery. Experience instant impact with ${esc(site.brandName)} swift and seamless solutions.</p>
                  </div>
                  <img src="https://cdn.mypanel.link/edeed4/iz8chnjwwfbx007p.webp" alt="Swift solutions"/>
                </div>
              </div>
              <div class="gridrowto">
                <div class="gridcolto">
                  <div><h3>24/7 Customer Support</h3><p>Get instant, round-the-clock assistance from our expert team, ensuring your needs are met any time.</p></div>
                  <img src="https://cdn.mypanel.link/edeed4/9z63zwpq95jxchj9.webp" alt="Support"/>
                </div>
                <div class="gridcolto">
                  <div><h3>Affordable Pricing</h3><p>Affordable pricing that doesn't cut corners on quality. Experience premium services at prices that fit your budget.</p></div>
                  <img src="https://cdn.mypanel.link/edeed4/7hxibblutirl9db7.webp" alt="Pricing"/>
                </div>
                <div class="gridcolto">
                  <div><h3>Wide Range of Services</h3><p>Our panel offers a comprehensive range of services across Instagram, YouTube, TikTok, Telegram, and more.</p></div>
                  <img src="https://cdn.mypanel.link/edeed4/he2tucbqnj5605at.webp" alt="Services"/>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="xtraSec darksec">
        <div class="container">
          <div class="row"><div class="col-md-12"><div class="gridfaq">
            <div class="xtracard"><h3>At ${esc(site.brandName)}, we proudly serve a global clientele:</h3><p>Trusted across India, Pakistan, Bangladesh, USA, Canada, UK, Germany, UAE, Indonesia, Philippines, and worldwide.</p></div>
            <div class="xtracard"><h3>What is our USP?</h3><p>At ${esc(site.brandName)}, we offer reliable, affordable, and comprehensive SMM panel services designed to fuel your social media growth with instant automation.</p></div>
          </div></div></div>
        </div>
      </section>

      <section class="fourthSec">
        <div class="container">
          <div class="row"><div class="col-md-12"><div class="secheading"><h2><span>${esc(site.brandName)}</span> Best Selling Services</h2></div></div></div>
          <div class="row"><div class="col-md-12"><div class="bspgrid">
            ${[
              ['instagram', 'Instagram Services', 'https://cdn.mypanel.link/edeed4/gnm8gc3t2xfu3ne4.webp', `Boost your Instagram with ${site.brandName} top-tier, reliable SMM services.`],
              ['tiktok', 'TikTok Services', 'https://cdn.mypanel.link/edeed4/zxip80wb23u197n7.webp', `Elevate your TikTok presence with ${site.brandName} cost-effective SMM services.`],
              ['youtube', 'YouTube Services', 'https://cdn.mypanel.link/edeed4/asyk7bbs7enfzxx6.webp', `Enhance your YouTube channel with ${site.brandName} budget-friendly services.`],
              ['facebook', 'Facebook Services', 'https://cdn.mypanel.link/edeed4/9s2a84ypmamsf3l7.webp', `Grow your Facebook page with ${site.brandName} affordable, effective services.`]
            ].map(([plat, title, img, desc]) => `
              <div class="bspcard">
                <img src="${img}" alt="${esc(title)}"/>
                <small>Starting From ${Store.formatMoney(0.04)}</small>
                <h3>${esc(title)} — ${esc(desc)}</h3>
                <a style="cursor:pointer" data-jump-plat="${plat}">Check Services</a>
              </div>
            `).join('')}
          </div></div></div>
        </div>
      </section>

      <section class="statSec">
        <div class="container">
          <div class="row"><div class="col-md-12"><div class="cardstat threedblue">
            <h2>${esc(site.brandName)} by the Numbers</h2>
            <p>We serve active clients worldwide with automated delivery, real-time tracking, and unbeatable wholesale pricing.</p>
            <div class="row">
              <div class="col-sm-4"><div class="statistics-box"><div class="statistics-left"><i class="fad fa-wallet threeddarkblue"></i></div><div class="statistics-right"><h3 class="statistics-title">Prices Starting From</h3><p class="statistics-txt txt">${Store.formatMoney(0.04)}/1k</p></div></div></div>
              <div class="col-sm-4"><div class="statistics-box"><div class="statistics-left"><i class="fad fa-chart-line threeddarkblue"></i></div><div class="statistics-right"><h3 class="statistics-title">Order Completed</h3><p class="statistics-txt txt">${stats.totalOrders.toLocaleString()}+</p></div></div></div>
              <div class="col-sm-4"><div class="statistics-box"><div class="statistics-left"><i class="fad fa-user-clock threeddarkblue"></i></div><div class="statistics-right"><h3 class="statistics-title">New Order Every</h3><p class="statistics-txt txt">0.14Sec</p></div></div></div>
            </div>
          </div></div></div>
        </div>
      </section>

      <section class="seventhSec">
        <div class="container">
          <div class="row"><div class="col-md-12"><div class="secheading"><h2>Start your Social Media Empire with <span>${esc(site.brandName)} — just 3 steps!</span></h2></div></div></div>
          <div class="row">
            <div class="col-md-4"><div class="stepcard"><div class="stepcont"><h2>Register Account</h2><p>Sign up with your email and get started with ${esc(site.brandName)} in seconds.</p></div><span class="stepno">01 <small>Step</small></span></div></div>
            <div class="col-md-4"><div class="stepcard"><div class="stepcont"><h2>Choose Service</h2><p>Browse our catalog and select the social media service that fits your goal.</p></div><span class="stepno">02 <small>Step</small></span></div></div>
            <div class="col-md-4"><div class="stepcard"><div class="stepcont"><h2>Track Growth</h2><p>Submit your order and monitor real-time delivery inside your dashboard.</p></div><span class="stepno">03 <small>Step</small></span></div></div>
          </div>
        </div>
      </section>

      <section class="faqSec">
        <div class="container">
          <div class="row"><div class="col-md-12"><div class="secheading"><h2>Frequently Asked Questions <span>(FAQ)</span></h2><p>Commonly asked questions about ${esc(site.brandName)}.</p></div></div></div>
          <div class="row">
            <div class="col-md-12">
              <ul class="nav nav-pills faqpills">
                ${faqCats.map((c) => `<li class="${faqCategory === c ? 'active' : ''}"><a style="cursor:pointer" data-faq-cat="${esc(c)}">${esc(c)}</a></li>`).join('')}
              </ul>
              <div class="gridfaq">
                ${shownFaqs.map((f) => `
                  <div class="faqcard">
                    <div class="faqcardheader"><span class="faqbadge">${esc(f.category)}</span><i class="fas fa-question"></i></div>
                    <div class="faqcont"><h4>${esc(f.q)}</h4><p>${esc(f.a)}</p></div>
                  </div>
                `).join('')}
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="tenthSec">
        <div class="container">
          <div class="row"><div class="col-md-12"><div class="cta-section threeddarkblue">
            <h2>Register Now and Get High Bonus!</h2>
            <p>Enhance your social media presence with ${esc(site.brandName)} services. Sign up now to unlock instant orders, drip-feed, and reseller API access.</p>
            <a class="btn threedblue" data-nav="signup" style="cursor:pointer">Register Now</a>
          </div></div></div>
        </div>
      </section>
    </div>
  `;
}

function renderSignupPage() {
  const { site } = Store.state;
  return `
    <div class="main-content sideclosdmain" style="padding-top:95px">
      <div class="container">
        <div class="row">
          <div class="col-md-7">
            <div class="well">
              <div class="wellhdr"><div class="headrwell"><i class="fas fa-user-plus"></i><p>Create ${esc(site.brandName)} Account</p></div></div>
              <form id="signup-form">
                <div class="row">
                  <div class="col-sm-6"><div class="form-group"><label class="control-label">First Name</label><input class="form-control" name="firstName" required/></div></div>
                  <div class="col-sm-6"><div class="form-group"><label class="control-label">Last Name</label><input class="form-control" name="lastName"/></div></div>
                </div>
                <div class="form-group"><label class="control-label">Username</label><input class="form-control" name="username" required/></div>
                <div class="form-group"><label class="control-label">Email</label><input class="form-control" type="email" name="email" required/></div>
                <div class="form-group"><label class="control-label">WhatsApp / Phone</label><input class="form-control" name="telephone"/></div>
                <div class="form-group"><label class="control-label">Referral Code (Optional)</label><input class="form-control" name="referralCode"/></div>
                <div class="form-group"><label class="control-label">Password</label><input class="form-control" type="password" name="password" required/></div>
                <div class="form-group"><label><input type="checkbox" checked required/> I accept the Terms of Service</label></div>
                <button type="submit" class="btn btn-primary btn-block">Sign up (+${Store.formatMoney(site.signupBonus)} Bonus)</button>
              </form>
            </div>
          </div>
          <div class="col-md-5">
            <div class="well">
              <h3>How to Register on <span>${esc(site.brandName)}</span></h3>
              <p>1. Enter your username, email, and strong password.</p>
              <p>2. Fund your wallet via Card, Crypto (+5% bonus), UPI, or Bank.</p>
              <p>3. Launch orders immediately from phone or desktop.</p>
              <button type="button" class="btn btn-primary btn-block" id="demo-user-btn" style="margin-top:14px">Launch Instant Demo Dashboard</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

// ==========================================
// AUTHORIZED UI (EXACT header.twig + neworder.twig + pages)
// ==========================================

function renderAppShell(innerHtml) {
  const { user, site } = Store.state;
  const isPhone = Store.getInterfaceMode() === 'phone';
  const menu = [
    ['neworder', 'fas fa-bags-shopping', 'New Order', '🔥New'],
    ['addfunds', 'fab fa-amazon-pay', 'Add Funds', '🔥New'],
    ['services', 'fas fa-server', 'Services', ''],
    ['orders', 'fab fa-buffer', 'Order History', '🔥New'],
    ['massorder', 'fas fa-layer-plus', 'Mass Order', ''],
    ['dripfeeds', 'fas fa-tint', 'Drip-Feed', ''],
    ['subscriptions', 'fas fa-sync', 'Subscriptions', ''],
    ['affiliates', 'fal fa-chart-network', 'Earn Money', ''],
    ['childpanels', 'fas fa-baby', 'Child Panels', ''],
    ['api', 'fas fa-paperclip', 'API', ''],
    ['tickets', 'fas fa-headset', 'Tickets', ''],
    ['account', 'fas fa-user-cog', 'Account', ''],
    ...(user.role === 'owner' ? [['admin', 'fas fa-crown', 'Owner Control', 'Owner']] : []),
    ...(user.role === 'admin' ? [['admin', 'fas fa-user-shield', 'Admin Ops', 'Staff']] : [])
  ];

  const bottomTabs = [
    ['neworder', 'fas fa-shopping-bag', 'Order'],
    ['services', 'fas fa-server', 'Services'],
    ['orders', 'fas fa-list', 'Orders'],
    ['addfunds', 'fas fa-wallet', 'Funds']
  ];

  return `
    <div class="sidebar ${sidebarOpen ? 'sideOpened' : 'sideclosd'}">
      <div class="fundcardsb" data-nav="addfunds" style="cursor:pointer">
        <p>Wallet Balance</p>
        <h3>${Store.formatMoney(user.balance)}</h3>
      </div>
      <div class="wrkbtngrp">
        <a class="currenbtn threedblue" id="currency-btn" style="cursor:pointer"><i class="far fa-rupee-sign"></i> ${esc(Store.getCurrencyCode())}</a>
        <a class="langbtn threeddarkblue" id="iface-toggle" style="cursor:pointer"><i class="fas fa-mobile-alt"></i> ${isPhone ? 'Web UI' : 'Phone UI'}</a>
      </div>
      <p class="menuheading">Menu :</p>
      <ul class="sidebarul">
        ${menu.map(([id, icon, label, badge]) => `
          <li class="${currentView === id ? 'active' : ''}">
            <a data-nav="${id}" style="cursor:pointer">
              <i class="navbar-icon threedblue ${icon}"></i> ${label}
              ${badge ? `<span class="highlightbadge">${badge}</span>` : ''}
            </a>
          </li>
        `).join('')}
      </ul>
      <div class="profilecard">
        <div class="profiletop">
          <img class="profilePicture" src="https://res.cloudinary.com/ducwr0k65/image/upload/v1732773046/WhatsApp_Image_2024-11-28_at_11.18.34_997caf14_kxujbq.jpg" alt="Profile"/>
          <div class="profileflecard">
            <p>Good Day 🤝</p>
            <h3>${esc(user.username)}</h3>
          </div>
        </div>
        <div class="sbbtmicn">
          <a data-nav="blog" class="threedblue" style="cursor:pointer" title="Blog"><i class="fas fa-newspaper"></i></a>
          <a data-nav="faq" class="threedblue" style="cursor:pointer" title="FAQ"><i class="fas fa-question-circle"></i></a>
          <a data-nav="account" class="threedblue" style="cursor:pointer" title="Account"><i class="fas fa-user"></i></a>
          <a class="lightbulb threedblue" id="theme-toggle" style="cursor:pointer" title="Toggle Dark/Light"><i class="fad fa-lightbulb"></i></a>
          <a id="logout-btn" class="threedblue" style="cursor:pointer" title="Logout"><i class="fas fa-power-off"></i></a>
        </div>
      </div>
    </div>

    <div class="main-content sideclosdmain">
      <div class="headernav threedblue navbar-fixed-top">
        <a class="navbar-brand" data-nav="neworder" style="cursor:pointer">
          <img src="${esc(site.logoPath)}" alt="${esc(site.brandName)}" class="panel_icon_class"/>
        </a>
        <div class="dropdown profiledd" style="display:flex;align-items:center;gap:10px">
          <div class="breadcrumbhead">
            <p>You are currently on</p>
            <a data-nav="neworder" style="cursor:pointer">${esc(site.brandName)}</a> /${esc(currentView)}
          </div>
          <button type="button" class="sp-iface-btn" id="topbar-iface-toggle">${isPhone ? '🖥️ Web' : '📱 Phone'}</button>
          <a data-nav="account" class="threeddarkblue" style="cursor:pointer">
            <img class="profilePicture" src="https://res.cloudinary.com/ducwr0k65/image/upload/v1732773046/WhatsApp_Image_2024-11-28_at_11.18.34_997caf14_kxujbq.jpg" alt="Profile Picture"/>
          </a>
          <div class="hamburget ${sidebarOpen ? 'tog' : ''}" id="open-sidebar" style="cursor:pointer">
            <div class="icon icon1"></div>
            <div class="icon icon2"></div>
            <div class="icon icon3"></div>
          </div>
        </div>
      </div>

      ${innerHtml}

      <footer>
        <div class="container-fluid">
          <div class="row">
            <div class="col-sm-6">
              <a class="footer-brand" data-nav="neworder" style="cursor:pointer">
                <img src="${esc(site.logoPath)}" alt="${esc(site.brandName)}" class="panel_icon_class"/>
              </a>
            </div>
            <div class="col-sm-6">
              <p class="footerp">${esc(site.copyright)} · ${esc(site.supportEmail)}</p>
            </div>
          </div>
        </div>
      </footer>
    </div>

    <nav class="sp-bottom-nav">
      ${bottomTabs.map(([id, icon, label]) => `
        <button type="button" class="sp-bottom-btn ${currentView === id ? 'active' : ''}" data-nav="${id}">
          <i class="${icon}"></i><span>${label}</span>
        </button>
      `).join('')}
      <button type="button" class="sp-bottom-btn ${sidebarOpen ? 'active' : ''}" id="bottom-more-btn">
        <i class="fas fa-bars"></i><span>Menu</span>
      </button>
    </nav>
  `;
}

function renderNewOrder() {
  const { user, categories, services, orders, announcements, site } = Store.state;
  const visibleCats = newOrderPlatform === 'all' ? categories : categories.filter((c) => c.platform === newOrderPlatform);
  const visibleServices = services.filter((s) => visibleCats.some((c) => c.id === s.categoryId));
  const activeSrv = visibleServices.find((s) => s.id === selectedServiceId) || visibleServices[0] || services[0];
  const activeCatId = activeSrv.categoryId;
  const catServices = services.filter((s) => s.categoryId === activeCatId);

  const platformBtns = [
    ['all', 'https://cdn.mypanel.link/edeed4/bg20h6kguy875e7t.png', 'All'],
    ['instagram', 'https://cdn.mypanel.link/edeed4/e0uaj7mfdur7hyxu.png', 'Instagram'],
    ['youtube', 'https://cdn.mypanel.link/edeed4/5ldsnkpz1838i4ue.png', 'YouTube'],
    ['facebook', 'https://cdn.mypanel.link/edeed4/c024zleu0h02jxgb.png', 'Facebook'],
    ['tiktok', 'https://cdn.mypanel.link/edeed4/n2l0nbrndyymj7qa.png', 'TikTok'],
    ['twitter', 'https://cdn.mypanel.link/edeed4/81zguntsty9s8gyt.png', 'Twitter/X'],
    ['telegram', 'https://cdn.mypanel.link/edeed4/r9xlpte90imhwjbb.webp', 'Telegram'],
    ['spotify', 'https://cdn.mypanel.link/edeed4/xdrxbg7noys8a1iu.webp', 'Spotify']
  ];

  return `
    <div class="headernavbottom headersignin threeddarkblue">
      <div class="container-fluid">
        <div class="row"><div class="col-md-12">
          <div class="welcomebox">
            <span class="threedblue">#1 Reliable Server</span>
            <h2>Hey, <span>${esc(user.username)}</span></h2>
            <p>We are happy to see you ordering and being a part of ${esc(site.brandName)} Family, Congrats Champ!</p>
            <div class="totaluser">
              <div class="avatar">
                <img src="https://cdn.mypanel.link/edeed4/yjo0j5c0wg8z4lc3.webp" alt=""/>
                <img src="https://cdn.mypanel.link/edeed4/a289n18gjhykj14l.webp" alt=""/>
                <img src="https://cdn.mypanel.link/edeed4/zgz7lj2rrsx8e0oi.webp" alt=""/>
                <img src="https://cdn.mypanel.link/edeed4/qfycnthrqxg6kaaa.webp" alt=""/>
              </div>
              <div class="det"><p>Happy Users</p><span>+203K</span></div>
            </div>
          </div>
        </div></div>
      </div>
    </div>

    <div class="headersigninstat">
      <div class="container-fluid">
        <div class="statcardflex">
          <div class="statcard"><div class="dethead"><div class="maindetheadstat"><p><i class="ti ti-mood-smile-beam"></i> Username</p><h4>${esc(user.username)}</h4></div></div></div>
          <div class="statcard"><div class="dethead"><div class="maindetheadstat"><p><i class="ti ti-wallet"></i> Balance</p><h4>${Store.formatMoney(user.balance)}</h4></div></div></div>
          <div class="statcard"><div class="dethead"><div class="maindetheadstat"><p><i class="ti ti-graph"></i> Success Rate</p><h4>99.2%</h4></div></div></div>
          <div class="statcard"><div class="dethead"><div class="maindetheadstat"><p><i class="ti ti-circle-dashed-check"></i> Total Orders</p><h4>${orders.length}</h4></div></div></div>
          <div class="statcard"><div class="dethead"><div class="maindetheadstat"><p><i class="ti ti-package"></i> Spent Balance</p><h4>${Store.formatMoney(user.spent)}</h4></div></div></div>
        </div>
      </div>
    </div>

    <div class="newordpad">
      <div class="container-fluid">
        <div class="row">
          <div class="col-md-6">
            <div class="divstattwo wp" data-nav="affiliates" style="cursor:pointer">
              <i class="fas fa-gift"></i>
              <div><h3>Refer & Earn 5%</h3><p>Share your link and earn instant wallet rewards!</p></div>
            </div>
          </div>
          <div class="col-md-6">
            <div class="divstattwo" data-nav="tickets" style="cursor:pointer">
              <i class="ti ti-bubble-text threeddarkblue"></i>
              <div><h3>Contact Support</h3><p>Feel Free to Contact Us 24/7!</p></div>
            </div>
          </div>
        </div>

        <div class="row">
          <div class="col-lg-7">
            <ul class="nav nav-pills activechngpill">
              <li class="active"><a style="cursor:pointer" data-nav="neworder"><i class="ti ti-shopping-bag-plus"></i> Place Order</a></li>
              <li><a style="cursor:pointer" data-nav="massorder"><i class="ti ti-stack-2"></i> Mass Order</a></li>
            </ul>

            <div class="well add-fund-container" id="orderwell">
              <div class="wellhdr"><div class="headrwell"><i class="far fa-shopping-cart"></i><p>New Order</p></div></div>

              <label class="control-label">Choose a Platform</label>
              <ul class="servFiltr mb-2" id="filtrButns">
                ${platformBtns.map(([p, img, title]) => `
                  <li>
                    <button type="button" class="CatFltr ${newOrderPlatform === p ? 'active' : ''}" data-no-plat="${p}" title="${esc(title)}">
                      <img src="${img}" alt="${esc(title)}"/>
                    </button>
                  </li>
                `).join('')}
              </ul>

              <form id="order-form">
                <div class="form-group ordercat">
                  <label class="control-label" for="neworder_category">Category</label>
                  <select id="neworder_category" class="form-control">
                    ${visibleCats.map((c) => `<option value="${c.id}" ${c.id === activeCatId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
                  </select>
                </div>

                <div class="form-group servicecat">
                  <label class="control-label" for="neworder_services">Service</label>
                  <select class="form-control" id="neworder_services" name="serviceId">
                    ${catServices.map((s) => `<option value="${s.id}" ${s.id === activeSrv.id ? 'selected' : ''}>#${s.id} - ${esc(s.name)} - ${Store.formatMoney(s.rate)}/1K</option>`).join('')}
                  </select>
                </div>

                <div class="well" style="padding:12px;margin-bottom:14px">
                  <div style="font-weight:700">#${activeSrv.id} ${esc(activeSrv.name)}</div>
                  <div class="servicespeed" style="margin:6px 0">
                    ${activeSrv.tags.map((t) => `<span class="tag Hot">${esc(t)}</span>`).join('')}
                    <span>⚡ ${esc(activeSrv.speed)}</span>
                    <span>⏱ ${esc(activeSrv.avgTime)}</span>
                  </div>
                  <p style="margin:4px 0 0;font-size:12.5px">${esc(activeSrv.description)}</p>
                  <span class="help-block min-max" style="display:inline-block;margin-top:8px;padding:4px 10px;border-radius:6px;color:#fff">
                    Min: ${activeSrv.min.toLocaleString()} — Max: ${activeSrv.max.toLocaleString()}
                  </span>
                </div>

                <div class="form-group">
                  <label class="control-label">Link</label>
                  <input type="text" class="form-control" name="link" placeholder="https://instagram.com/your_profile" required/>
                </div>

                <div class="form-group">
                  <label class="control-label">Quantity</label>
                  <input type="number" class="form-control" id="order-qty" name="quantity" min="${activeSrv.min}" max="${activeSrv.max}" value="${Math.max(activeSrv.min, 1000)}" required/>
                </div>

                <div class="form-group">
                  <label style="cursor:pointer"><input type="checkbox" id="dripfeed-toggle" name="dripfeed"/> Drip-feed Order</label>
                </div>

                <div class="row sp-hidden" id="dripfeed-fields">
                  <div class="col-sm-6"><div class="form-group"><label class="control-label">Runs</label><input type="number" class="form-control" id="order-runs" name="runs" value="5" min="2" max="100"/></div></div>
                  <div class="col-sm-6"><div class="form-group"><label class="control-label">Interval (minutes)</label><input type="number" class="form-control" name="interval" value="60" min="5"/></div></div>
                </div>

                <div class="form-group mb-3">
                  <label class="control-label">Charge</label>
                  <input type="text" class="form-control" id="charge" value="${Store.formatMoney((activeSrv.rate * Math.max(activeSrv.min, 1000)) / 1000, 4)}" readonly/>
                </div>

                <button type="submit" class="btn btn-primary btn-block" id="ordbtn">Submit Order</button>
              </form>
            </div>
          </div>

          <div class="col-lg-5">
            <div class="well">
              <div class="wellhdr"><div class="headrwell"><i class="fas fa-bell"></i><p>${esc(site.brandName)} Daily Updates</p></div></div>
              ${announcements.map((a) => `
                <div style="padding:10px 0;border-bottom:1px solid rgba(0,0,0,0.08)">
                  <span class="label label-danger">${esc(a.badge)}</span>
                  <strong style="margin-left:6px">${esc(a.title)}</strong>
                  <p style="margin:4px 0 0;font-size:12.5px">${esc(a.detail)}</p>
                </div>
              `).join('')}
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="icon updates" id="notifications" style="cursor:pointer"><i class="fas fa-bell"></i></div>
    <div class="notify-box ${notifyOpen ? 'active' : ''}">
      <div class="notify-top">
        <span>${esc(site.brandName)} Daily Updates</span>
        <i class="fa fa-times" id="notify-close" style="cursor:pointer"></i>
      </div>
      <div class="notify-list">
        <div class="duyuru-box" style="width:100%">
          ${announcements.map((a) => `
            <div style="background:#f8fafc;color:#162b51;padding:12px;border-radius:10px;margin-bottom:10px">
              <span class="label label-danger">${esc(a.badge)}</span> <strong>${esc(a.title)}</strong>
              <p style="margin:6px 0 0;font-size:12.5px">${esc(a.detail)}</p>
            </div>
          `).join('')}
        </div>
      </div>
    </div>
  `;
}

function pageHeaderBlock(title1, title2, subtitle, imgUrl) {
  const { site } = Store.state;
  return `
    <div class="container-fluid ${Store.state.user ? '' : 'paid'}">
      <div class="row"><div class="col-md-12">
        <div class="page-header-lgin">
          <div class="contpghdr">
            <span class="bdghdr threedblue">${esc(site.brandName)}</span>
            <h2>${esc(title1)} <span>${esc(title2)}</span></h2>
            <p>${esc(subtitle)}</p>
          </div>
          <img src="${imgUrl}" alt="${esc(title2)}"/>
        </div>
      </div></div>
    </div>
  `;
}

function renderServicesPage() {
  const { categories, services } = Store.state;
  const platforms = ['all', ...new Set(categories.map((c) => c.platform))];
  const filtered = services.filter((s) => {
    const cat = categories.find((c) => c.id === s.categoryId);
    return servicePlatformFilter === 'all' || cat?.platform === servicePlatformFilter;
  });

  return `
    <div class="${Store.state.user ? '' : 'main-content sideclosdmain'}">
      ${pageHeaderBlock('OUR', 'SERVICES', 'Providing exceptional service worldwide with unmatched quality and reliability.', 'https://cdn.mypanel.link/edeed4/tcz91mw3qruabug1.png')}
      <div class="container-fluid">
        <div class="ordertopfeats servtopfeats">
          <div class="search">
            <i class="fas fa-search searchico"></i>
            <input type="text" class="form-control" placeholder="Search by ID or Name" id="searchService"/>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">
            ${platforms.map((p) => `
              <button type="button" class="btn btn-sm ${servicePlatformFilter === p ? 'btn-primary' : 'btn-default'}" data-plat="${esc(p)}">
                ${p === 'all' ? 'All' : p.charAt(0).toUpperCase() + p.slice(1)}
              </button>
            `).join('')}
          </div>
        </div>

        <div class="table-responsive">
          <table class="table" id="service-table">
            <thead><tr><th>ID</th><th>Service</th><th>Rate / 1K</th><th>Min / Max</th><th>Speed & Avg</th><th>Action</th></tr></thead>
            <tbody>
              ${filtered.map((s) => `
                <tr class="srv-row" data-search="${esc((s.id + ' ' + s.name).toLowerCase())}">
                  <td class="idtd"><div>${s.id}</div></td>
                  <td>
                    <strong>${esc(s.name)}</strong>
                    <div class="servicespeed" style="margin-top:4px">${s.tags.map((t) => `<span class="tag Hot">${esc(t)}</span>`).join('')}</div>
                  </td>
                  <td><strong>${Store.formatMoney(s.rate)}</strong></td>
                  <td>${s.min.toLocaleString()} / ${s.max.toLocaleString()}</td>
                  <td>${esc(s.speed)}<br/><small>${esc(s.avgTime)}</small></td>
                  <td>
                    <div style="display:flex;gap:6px;flex-wrap:wrap">
                      <button type="button" class="btn btn-default btn-xs" data-srv-info="${s.id}">Details</button>
                      <button type="button" class="btn btn-primary btn-xs" data-order-srv="${s.id}">Order</button>
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function renderOrdersPage(dripOnly = false) {
  const { orders } = Store.state;
  const list = dripOnly ? orders.filter((o) => o.dripfeed) : orders;
  const statuses = ['All', 'Pending', 'In Progress', 'Completed', 'Canceled'];
  const shown = orderStatusFilter === 'All' ? list : list.filter((o) => o.status === orderStatusFilter);

  return `
    ${pageHeaderBlock(dripOnly ? 'DRIP-FEED' : 'TRACK', 'ORDERS', 'Check real-time updates on your orders anytime with our user-friendly UI.', 'https://cdn.mypanel.link/edeed4/8j3kx1dr8qo726yp.png')}
    <div class="container-fluid">
      <div class="ordertopfeats">
        <div class="search">
          <i class="fas fa-search searchico"></i>
          <input type="text" class="form-control" id="order-search" placeholder="Search by ID or Link"/>
        </div>
        <ul class="nav nav-pills ordpills">
          ${statuses.map((st) => `
            <li class="${orderStatusFilter === st ? 'active' : ''}">
              <a style="cursor:pointer" data-ostatus="${esc(st)}">${esc(st)}</a>
            </li>
          `).join('')}
        </ul>
      </div>

      <div class="table-responsive">
        <table class="table">
          <thead><tr><th>ID</th><th>Link & Service</th><th>Charge</th><th>Qty</th><th>Remains</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>
            ${shown.length ? shown.map((o) => {
              const pct = o.status === 'Completed' ? 100 : o.status === 'Canceled' ? 0 : Math.max(0, Math.round(((o.quantity - o.remains) / o.quantity) * 100));
              return `
              <tr class="ord-row" data-search="${esc((o.id + ' ' + o.link + ' ' + o.serviceName).toLowerCase())}">
                <td class="idtd"><div>${o.id}</div></td>
                <td>
                  <strong>${esc(o.serviceName)}</strong>
                  <div style="font-size:12px;opacity:.8">${esc(o.link)}</div>
                  <div class="sp-progress-track"><div class="sp-progress-fill" style="width:${pct}%"></div></div>
                </td>
                <td>${Store.formatMoney(o.charge)}</td>
                <td>${o.quantity.toLocaleString()}</td>
                <td>${o.remains.toLocaleString()}</td>
                <td>${statusBadge(o.status)} ${o.refillStatus ? `<div class="label label-info" style="display:inline-block;margin-top:4px">${esc(o.refillStatus)}</div>` : ''}</td>
                <td class="order-actions">
                  <div style="display:flex;gap:6px;flex-wrap:wrap">
                    ${(o.status === 'Pending' || o.status === 'In Progress') ? `<button type="button" data-sync-ord="${o.id}">Sync</button>` : ''}
                    <button type="button" data-refill="${o.id}">Refill</button>
                    ${(o.status === 'Pending' || o.status === 'In Progress') ? `<button type="button" data-cancel-ord="${o.id}">Cancel</button>` : ''}
                  </div>
                </td>
              </tr>`;
            }).join('') : `<tr><td colspan="7" class="text-center">No orders found.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderMassOrderPage() {
  return `
    ${pageHeaderBlock('MASS', 'ORDER', 'Place multiple orders at once using service_id | link | quantity format.', 'https://cdn.mypanel.link/edeed4/8j3kx1dr8qo726yp.png')}
    <div class="container-fluid">
      <div class="row">
        <div class="col-md-7">
          <ul class="nav nav-pills activechngpill">
            <li><a style="cursor:pointer" data-nav="neworder"><i class="ti ti-shopping-bag-plus"></i> Place Order</a></li>
            <li class="active"><a style="cursor:pointer" data-nav="massorder"><i class="ti ti-stack-2"></i> Mass Order</a></li>
          </ul>
          <div class="well">
            <form id="mass-order-form">
              <div class="form-group">
                <label class="control-label">One order per line: service_id | link | quantity</label>
                <textarea class="form-control" rows="8" name="lines" id="mass-lines" placeholder="101 | https://instagram.com/user1 | 1000&#10;201 | https://instagram.com/p/xyz | 500"></textarea>
              </div>
              <div class="alert alert-info" id="mass-preview-val">Batch Preview: 0 lines · $0.00</div>
              <button type="submit" class="btn btn-primary btn-block">Submit Mass Order</button>
            </form>
          </div>
        </div>
        <div class="col-md-5">
          <div class="well">
            <h4>Example Format</h4>
            <div class="sp-code-block">101 | https://instagram.com/star | 1000
201 | https://instagram.com/p/abc | 500</div>
            <button type="button" class="btn btn-default btn-sm" id="mass-fill-sample" style="margin-top:10px">Insert Sample Batch</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderSubscriptionsPage() {
  const { subscriptions } = Store.state;
  return `
    ${pageHeaderBlock('AUTO', 'SUBSCRIPTIONS', 'Automated engagement for your upcoming social posts.', 'https://cdn.mypanel.link/edeed4/tcz91mw3qruabug1.png')}
    <div class="container-fluid">
      <div class="row">
        <div class="col-md-5">
          <div class="well">
            <h4>Create Auto-Subscription</h4>
            <form id="sub-create-form">
              <div class="form-group"><label class="control-label">Username</label><input class="form-control" name="username" placeholder="@yourprofile" required/></div>
              <div class="form-group"><label class="control-label">Service</label>
                <select class="form-control" name="serviceName">
                  <option>Instagram Auto-Likes [Upcoming Posts]</option>
                  <option>Instagram Auto-Reels Views [Upcoming Reels]</option>
                  <option>TikTok Auto-Views [Future Uploads]</option>
                </select>
              </div>
              <div class="row">
                <div class="col-xs-6"><div class="form-group"><label class="control-label">Min Qty</label><input class="form-control" type="number" name="minQty" value="250" required/></div></div>
                <div class="col-xs-6"><div class="form-group"><label class="control-label">Max Qty</label><input class="form-control" type="number" name="maxQty" value="500" required/></div></div>
              </div>
              <div class="row">
                <div class="col-xs-6"><div class="form-group"><label class="control-label">New Posts</label><input class="form-control" type="number" name="postsTotal" value="15" required/></div></div>
                <div class="col-xs-6"><div class="form-group"><label class="control-label">Delay (Mins)</label><input class="form-control" type="number" name="delayMins" value="5"/></div></div>
              </div>
              <button type="submit" class="btn btn-primary btn-block">Activate Subscription</button>
            </form>
          </div>
        </div>
        <div class="col-md-7">
          <div class="table-responsive">
            <table class="table">
              <thead><tr><th>Account</th><th>Service</th><th>Posts</th><th>Status</th><th>Controls</th></tr></thead>
              <tbody>
                ${subscriptions.map((s) => `
                  <tr>
                    <td><strong>${esc(s.username)}</strong><br/><small>${s.minQty}-${s.maxQty}</small></td>
                    <td>${esc(s.serviceName)}</td>
                    <td>${s.postsUsed}/${s.postsTotal}</td>
                    <td>${statusBadge(s.status)}</td>
                    <td class="order-actions">
                      ${s.status === 'Paused' ? `<button type="button" data-sub-act="resume" data-sub-id="${s.id}">Resume</button>` : ''}
                      ${s.status === 'Active' ? `<button type="button" data-sub-act="pause" data-sub-id="${s.id}">Pause</button>` : ''}
                      ${s.status !== 'Stopped' ? `<button type="button" data-sub-act="stop" data-sub-id="${s.id}">Stop</button>` : ''}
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

function renderAddFundsPage() {
  const { paymentMethods, payments } = Store.state;
  const first = paymentMethods[0];
  return `
    ${pageHeaderBlock('TOP UP', 'WALLET', 'Add funds securely with instant crypto bonuses and multiple payment options.', 'https://cdn.mypanel.link/edeed4/fcngljc30y4nsgx1.png')}
    <div class="container-fluid add_funds authorized">
      <div class="row">
        <div class="col-md-6">
          <div class="well">
            <form id="add-funds-form">
              <div class="form-group">
                <label class="control-label">Payment Method</label>
                <select name="methodId" id="fund-method" class="form-control">
                  ${paymentMethods.map((m) => `<option value="${esc(m.id)}">${esc(m.name)} (${esc(m.badge)})</option>`).join('')}
                </select>
              </div>
              <div class="alert alert-info" id="fund-instructions">${esc(first.instructions)}</div>
              <div class="form-group">
                <label class="control-label">Amount (USD)</label>
                <input class="form-control" name="amount" id="fund-amount" type="number" step="0.01" value="25" required/>
              </div>
              <div class="alert alert-success" id="fund-credit-preview">Total Credit: ${Store.formatMoney(25)}</div>
              <div class="form-group">
                <label class="control-label">Transaction ID (Optional)</label>
                <input class="form-control" name="transactionId" id="transaction_id" type="text" placeholder="Auto-generated if blank"/>
              </div>
              <button type="submit" class="btn btn-primary btn-block">Pay & Add Funds</button>
            </form>
          </div>

          <div class="well">
            <h4>Transfer Funds to Another User</h4>
            <form id="transfer-funds-form">
              <div class="row">
                <div class="col-xs-6"><div class="form-group"><label class="control-label">Username</label><input class="form-control" name="username" placeholder="admin" required/></div></div>
                <div class="col-xs-6"><div class="form-group"><label class="control-label">Amount (3% fee)</label><input class="form-control" type="number" step="0.01" name="amount" value="5" required/></div></div>
              </div>
              <button type="submit" class="btn btn-default btn-block">Transfer Funds</button>
            </form>
          </div>
        </div>

        <div class="col-md-6">
          <div class="table-responsive">
            <table class="table">
              <thead><tr><th>ID</th><th>Method</th><th>Credited</th><th>Status</th></tr></thead>
              <tbody>
                ${payments.map((p) => `
                  <tr>
                    <td>#${p.id}</td>
                    <td><strong>${esc(p.method)}</strong><br/><small>${esc(p.txId)}</small></td>
                    <td>${Store.formatMoney(p.totalCredited)}</td>
                    <td>${statusBadge(p.status)}</td>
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

function renderAffiliatesPage() {
  const { user, site } = Store.state;
  const refUrl = `https://${site.domain}/?ref=${user.referralCode}`;
  return `
    ${pageHeaderBlock('REFER', '& EARN', `Earn ${site.referralCommissionPct}% commission on orders & deposits by your referrals.`, 'https://cdn.mypanel.link/edeed4/fcngljc30y4nsgx1.png')}
    <div class="container-fluid">
      <div class="well affwell">
        <h4>Share Referral Link, Earn Rewards!</h4>
        <div class="input-group" style="margin-bottom:16px">
          <input type="text" class="form-control" value="${esc(refUrl)}" readonly/>
          <span class="input-group-btn">
            <button type="button" class="btn btn-primary" id="copy-ref-btn"><span class="ti ti-link"></span> Copy Link!</button>
          </span>
        </div>
        <div class="row">
          <div class="col-sm-3"><div class="card affcard"><div class="card-body"><div><h2 class="widget-value">${site.referralCommissionPct}%</h2><label class="widget-title">Commission</label></div></div></div></div>
          <div class="col-sm-3"><div class="card affcard"><div class="card-body"><div><h2 class="widget-value">${Store.formatMoney(site.referralMinPayout)}</h2><label class="widget-title">Min Payout</label></div></div></div></div>
          <div class="col-sm-3"><div class="card affcard"><div class="card-body"><div><h2 class="widget-value">${user.referralClicks} / ${user.referralSignups}</h2><label class="widget-title">Visits / Signups</label></div></div></div></div>
          <div class="col-sm-3"><div class="card affcard"><div class="card-body"><div><h2 class="widget-value">${Store.formatMoney(user.referralEarnings)}</h2><label class="widget-title">Earnings</label></div></div></div></div>
        </div>
        <button type="button" class="btn btn-primary" id="payout-ref-btn" style="margin-top:12px">Withdraw Earnings to Wallet (${Store.formatMoney(user.referralEarnings)})</button>
      </div>
    </div>
  `;
}

function renderChildPanelsPage() {
  const { childPanels, site } = Store.state;
  return `
    ${pageHeaderBlock('CHILD', 'PANELS', 'Launch your own white-label SMM panel connected to StarproSMM.', 'https://cdn.mypanel.link/edeed4/fcngljc30y4nsgx1.png')}
    <div class="container-fluid">
      <div class="row">
        <div class="col-md-6">
          <div class="well">
            <p>Point your domain nameservers to <code>ns1.${esc(site.domain)}</code> & <code>ns2.${esc(site.domain)}</code>.</p>
            <form id="child-panel-form">
              <div class="form-group"><label class="control-label">Domain</label><input class="form-control" name="domain" placeholder="smm.yourbrand.com" required/></div>
              <div class="form-group"><label class="control-label">Currency</label>
                <select class="form-control" name="currency">${site.currencies.map((c) => `<option value="${esc(c.code)}">${esc(c.code)} (${esc(c.symbol)})</option>`).join('')}</select>
              </div>
              <h3 class="pricechildpanel">${Store.formatMoney(site.childPanelPrice)} <small>/ month</small></h3>
              <button type="submit" class="btn btn-primary btn-block">Submit Child Panel Order</button>
            </form>
          </div>
        </div>
        <div class="col-md-6">
          <div class="well">
            <h4>Your Child Panels</h4>
            ${childPanels.length ? childPanels.map((p) => `
              <div class="alert alert-info"><strong>${esc(p.domain)}</strong> — ${statusBadge(p.status)} (${esc(p.currency)} · ${Store.formatMoney(p.price)}/mo)</div>
            `).join('') : '<p>No child panels yet.</p>'}
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderApiPage() {
  const { user, site } = Store.state;
  const apiKey = user?.apiKey || 'sps_demo_8f42c91e7a6b4d20f91e3a12';
  const endpoint = Store.isLiveBackend ? `${location.origin}/api/v2` : `https://${site.domain}/api/v2`;
  return `
    <div class="${user ? '' : 'main-content sideclosdmain'}">
      ${pageHeaderBlock('PANEL', 'API', 'Standard JSON REST API v2 for resellers and automation.', 'https://cdn.mypanel.link/edeed4/tcz91mw3qruabug1.png')}
      <div class="container-fluid">
        <div class="row">
          <div class="col-md-6">
            <div class="well">
              <p><strong>API URL:</strong> <code>${esc(endpoint)}</code> (POST)</p>
              ${user ? `<button type="button" class="btn btn-default btn-sm" id="copy-apikey-btn" style="margin-bottom:10px">Copy Key: ${esc(apiKey.slice(0, 14))}...</button>` : ''}
              <div class="sp-code-block">{ "key": "${esc(apiKey)}", "action": "services" }
{ "key": "${esc(apiKey)}", "action": "balance" }
{ "key": "${esc(apiKey)}", "action": "add", "service": 101, "link": "https://instagram.com/star", "quantity": 500 }
{ "key": "${esc(apiKey)}", "action": "status", "order": 48291 }</div>
            </div>
          </div>
          <div class="col-md-6">
            <div class="well">
              <h4>Live API v2 Tester</h4>
              <div class="form-group">
                <label class="control-label">Action</label>
                <select class="form-control" id="api-test-action">
                  <option value="balance">balance</option>
                  <option value="services">services</option>
                  <option value="status">status (Order #48291)</option>
                  <option value="add">add (Test 500 on #101)</option>
                  <option value="refill">refill (Order #48291)</option>
                </select>
              </div>
              <button type="button" class="btn btn-primary btn-block" id="run-api-test-btn" style="margin-bottom:12px">Execute API Request</button>
              <div class="sp-code-block" id="api-test-output">// Click Execute to inspect live JSON response</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderTicketsPage() {
  const { tickets } = Store.state;
  const active = tickets.find((t) => t.id === selectedTicketId) || tickets[0];
  return `
    ${pageHeaderBlock('HELP', 'DESK', 'Open a support ticket and chat directly with our team.', 'https://cdn.mypanel.link/edeed4/8j3kx1dr8qo726yp.png')}
    <div class="container-fluid">
      <div class="row">
        <div class="col-md-5">
          <div class="well">
            <form id="ticket-create-form">
              <div class="form-group"><label class="control-label">Subject Category</label>
                <select class="form-control" name="category"><option>Order</option><option>Payment</option><option>API</option><option>Child Panel</option><option>Other</option></select>
              </div>
              <div class="form-group"><label class="control-label">Subject</label><input class="form-control" name="subject" required/></div>
              <div class="form-group"><label class="control-label">Message</label><textarea class="form-control" rows="4" name="message" required></textarea></div>
              <button type="submit" class="btn btn-primary btn-block">Submit ticket</button>
            </form>
            <hr/>
            ${tickets.map((t) => `
              <div class="alert ${active?.id === t.id ? 'alert-info' : 'alert-default'}" style="cursor:pointer;border:1px solid rgba(0,0,0,0.1)" data-open-ticket="${t.id}">
                <strong>#${t.id} ${esc(t.subject)}</strong> ${statusBadge(t.status)}
              </div>
            `).join('')}
          </div>
        </div>
        <div class="col-md-7">
          <div class="well">
            ${active ? `
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
                <h4 style="margin:0">#${active.id} — ${esc(active.subject)}</h4>
                <div>
                  ${statusBadge(active.status)}
                  <button type="button" class="btn btn-default btn-xs" data-ticket-toggle="${active.id}" data-next-status="${active.status === 'Closed' ? 'Pending' : 'Closed'}">
                    ${active.status === 'Closed' ? 'Reopen' : 'Close'}
                  </button>
                </div>
              </div>
              <div style="max-height:300px;overflow-y:auto;margin-bottom:14px">
                ${active.messages.map((m) => `
                  <div class="alert ${m.role === 'admin' ? 'alert-info' : 'alert-warning'}" style="margin-bottom:8px">
                    <strong>${esc(m.sender)}</strong> <small>(${esc(m.time.slice(0, 16).replace('T', ' '))})</small>
                    <div>${esc(m.text)}</div>
                  </div>
                `).join('')}
              </div>
              <form id="ticket-reply-form" data-ticket-id="${active.id}">
                <div class="form-group"><textarea class="form-control" rows="2" name="message" placeholder="Write reply..." required></textarea></div>
                <button type="submit" class="btn btn-primary btn-block">Send Reply</button>
              </form>
            ` : '<p>Select or create a ticket.</p>'}
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderAccountPage() {
  const { user } = Store.state;
  return `
    ${pageHeaderBlock('YOUR', 'ACCOUNT', 'Manage profile, password, timezone, and API key.', 'https://cdn.mypanel.link/edeed4/tcz91mw3qruabug1.png')}
    <div class="container-fluid">
      <div class="row">
        <div class="col-md-6">
          <div class="well">
            <h4>Profile (${esc(user.username)})</h4>
            <form id="profile-form">
              <div class="row">
                <div class="col-xs-6"><div class="form-group"><label class="control-label">First Name</label><input class="form-control" name="firstName" value="${esc(user.firstName)}"/></div></div>
                <div class="col-xs-6"><div class="form-group"><label class="control-label">Last Name</label><input class="form-control" name="lastName" value="${esc(user.lastName)}"/></div></div>
              </div>
              <div class="form-group"><label class="control-label">Phone</label><input class="form-control" name="telephone" value="${esc(user.telephone)}"/></div>
              <button type="submit" class="btn btn-primary btn-block">Save Profile</button>
            </form>
            <hr/>
            <form id="password-form">
              <div class="form-group"><label class="control-label">Current Password</label><input class="form-control" type="password" name="currentPassword" required/></div>
              <div class="form-group"><label class="control-label">New Password</label><input class="form-control" type="password" name="newPassword" required/></div>
              <button type="submit" class="btn btn-default btn-block">Change password</button>
            </form>
          </div>
        </div>
        <div class="col-md-6">
          <div class="well">
            <form id="timezone-form">
              <div class="form-group"><label class="control-label">Timezone</label>
                <select class="form-control" name="timezone">${['UTC', 'America/New_York', 'Europe/London', 'Asia/Kolkata', 'Asia/Dubai'].map((tz) => `<option ${user.timezone === tz ? 'selected' : ''}>${tz}</option>`).join('')}</select>
              </div>
              <button type="submit" class="btn btn-primary btn-block">Save Timezone</button>
            </form>
            <hr/>
            <div class="form-group"><label class="control-label">API Token/Key</label><input class="form-control" value="${esc(user.apiKey)}" readonly/></div>
            <button type="button" class="btn btn-primary btn-block" id="regen-apikey-btn">Generate / Regenerate API Key</button>
            <hr/>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
              <div>
                <strong>Two-Factor Auth (2FA):</strong>
                ${user.twoFactorEnabled ? '<span class="label label-success">Enabled</span>' : '<span class="label label-warning">Not Enabled</span>'}
              </div>
              <button type="button" class="btn btn-default btn-sm" id="acct-manage-2fa-btn">${user.twoFactorEnabled ? 'Disable 2FA' : 'Enable 2FA'}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderAdminPage() {
  return renderOwnerAdminWorkspace({ pageHeaderBlock, statusBadge });
}

function renderBlogPage() {
  const { blogs, user } = Store.state;
  return `
    <div class="${user ? '' : 'main-content sideclosdmain'}">
      ${pageHeaderBlock('STARPRO', 'BLOG', 'Insights, reseller guides, and social growth tips.', 'https://cdn.mypanel.link/edeed4/tcz91mw3qruabug1.png')}
      <div class="container-fluid"><div class="row">
        ${blogs.map((b) => `
          <div class="col-md-4"><div class="well">
            <span class="label label-primary">${esc(b.category)}</span>
            <h4>${esc(b.title)}</h4>
            <p>${esc(b.excerpt)}</p>
            <button type="button" class="btn btn-primary btn-sm" data-read-blog="${b.id}">Read More</button>
          </div></div>
        `).join('')}
      </div></div>
    </div>
  `;
}

function renderTermsPage() {
  const { site, user } = Store.state;
  return `
    <div class="${user ? '' : 'main-content sideclosdmain'}">
      ${pageHeaderBlock('TERMS', '& PRIVACY', `Policies for ${site.brandName}.`, 'https://cdn.mypanel.link/edeed4/tcz91mw3qruabug1.png')}
      <div class="container-fluid"><div class="well">
        <p><strong>1. Usage:</strong> ${esc(site.brandName)} promotes public profiles and links only. Never share your social passwords.</p>
        <p><strong>2. Refunds:</strong> Undelivered portions of partial or canceled orders credit back to your wallet automatically.</p>
        <p><strong>3. Contact:</strong> ${esc(site.supportEmail)}</p>
      </div></div>
    </div>
  `;
}

function renderFaqOnlyPage() {
  const { faqs, user } = Store.state;
  return `
    <div class="${user ? '' : 'main-content sideclosdmain'}">
      ${pageHeaderBlock('HELP', 'FAQ', 'Answers to common questions.', 'https://cdn.mypanel.link/edeed4/tcz91mw3qruabug1.png')}
      <div class="container-fluid"><div class="gridfaq">
        ${faqs.map((f) => `<div class="faqcard"><div class="faqcardheader"><span class="faqbadge">${esc(f.category)}</span><i class="fas fa-question"></i></div><div class="faqcont"><h4>${esc(f.q)}</h4><p>${esc(f.a)}</p></div></div>`).join('')}
      </div></div>
    </div>
  `;
}

// ==========================================
// RENDER & EVENTS
// ==========================================

function render() {
  applyBodyClasses();
  const user = Store.state.user;
  let html = '';

  if (!user) {
    const guestMap = {
      signup: renderSignupPage,
      services: renderServicesPage,
      api: renderApiPage,
      blog: renderBlogPage,
      faq: renderFaqOnlyPage,
      terms: renderTermsPage,
      'owner-setup': () => renderOwnerSetupPage(Store.ownerSetupStatus, Store.state.site)
    };
    const body = (guestMap[currentView] || renderLanding)();
    html = `
      ${renderGuestNav()}
      ${body}
      <footer>
        <div class="container-fluid"><div class="row">
          <div class="col-sm-6"><a class="footer-brand" data-nav="home" style="cursor:pointer"><img src="${esc(Store.state.site.logoPath)}" alt="${esc(Store.state.site.brandName)}" class="panel_icon_class"/></a></div>
          <div class="col-sm-6"><p class="footerp">${esc(Store.state.site.copyright)} · ${esc(Store.state.site.supportEmail)}</p></div>
        </div></div>
      </footer>
    `;
  } else {
    const isStaff = user.role === 'owner' || user.role === 'admin';
    if (currentView === 'admin' && !isStaff) {
      currentView = 'neworder';
    }
    const viewMap = {
      home: renderNewOrder,
      neworder: renderNewOrder,
      services: renderServicesPage,
      orders: () => renderOrdersPage(false),
      dripfeeds: () => renderOrdersPage(true),
      massorder: renderMassOrderPage,
      subscriptions: renderSubscriptionsPage,
      addfunds: renderAddFundsPage,
      affiliates: renderAffiliatesPage,
      childpanels: renderChildPanelsPage,
      api: renderApiPage,
      tickets: renderTicketsPage,
      account: renderAccountPage,
      ...(isStaff ? { admin: renderAdminPage } : {}),
      blog: renderBlogPage,
      faq: renderFaqOnlyPage,
      terms: renderTermsPage
    };
    html = renderAppShell((viewMap[currentView] || renderNewOrder)());
  }

  root.innerHTML = html;
  bindEvents();
}

function bindEvents() {
  root.querySelectorAll('[data-nav]').forEach((el) => { el.onclick = () => navigate(el.dataset.nav); });
  root.querySelectorAll('[data-jump-plat]').forEach((el) => { el.onclick = () => navigate('services', { platform: el.dataset.jumpPlat }); });

  document.getElementById('theme-toggle')?.addEventListener('click', toggleTheme);
  document.getElementById('iface-toggle')?.addEventListener('click', toggleInterfaceMode);
  document.getElementById('topbar-iface-toggle')?.addEventListener('click', toggleInterfaceMode);
  document.getElementById('currency-btn')?.addEventListener('click', openCurrencyModal);
  document.getElementById('guest-nav-toggle')?.addEventListener('click', () => { guestNavOpen = !guestNavOpen; render(); });
  document.getElementById('open-sidebar')?.addEventListener('click', () => { sidebarOpen = !sidebarOpen; render(); });
  document.getElementById('bottom-more-btn')?.addEventListener('click', () => { sidebarOpen = !sidebarOpen; render(); });
  document.getElementById('logout-btn')?.addEventListener('click', async () => {
    await Store.logout();
    resetOwnerAdminState();
    navigate('home');
    toast('Logged out');
  });
  document.getElementById('notifications')?.addEventListener('click', () => { notifyOpen = !notifyOpen; render(); });
  document.getElementById('notify-close')?.addEventListener('click', () => { notifyOpen = false; render(); });

  const demoUserBtns = [document.getElementById('demo-user-btn'), document.getElementById('quick-demo-user')].filter(Boolean);
  demoUserBtns.forEach((b) => b.onclick = async () => {
    try {
      await Store.request('/api/auth/demo', {});
      toast('Signed in as Demo Customer');
      navigate('neworder');
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  document.getElementById('forgot-pw-link')?.addEventListener('click', openResetPasswordModal);

  const openTwoFactorLoginModal = (pendingToken) => {
    openModal('Two-Factor Authentication Required', `
      <p>Enter the 6-digit code from your authenticator app or a one-time recovery code.</p>
      <form id="login-2fa-form">
        <div class="form-group">
          <label class="control-label">6-Digit Code</label>
          <input class="form-control" name="totpCode" placeholder="123456" autocomplete="one-time-code"/>
        </div>
        <div class="form-group">
          <label class="control-label">Or One-Time Recovery Code</label>
          <input class="form-control" name="recoveryCode" placeholder="XXXXX-XXXXX"/>
        </div>
        <button type="submit" class="btn btn-primary btn-block">Verify & Sign In</button>
      </form>
    `);
    const f2 = document.getElementById('login-2fa-form');
    if (f2) {
      f2.onsubmit = async (ev) => {
        ev.preventDefault();
        const fd2 = Object.fromEntries(new FormData(f2));
        try {
          const res = await Store.request('/api/auth/login/2fa', { pendingToken, ...fd2 });
          closeModal();
          toast('Welcome back!');
          navigate(res.user?.role === 'owner' ? 'admin' : 'neworder');
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }
  };

  const loginForm = document.getElementById('login-form');
  if (loginForm) loginForm.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const res = await Store.request('/api/auth/login', Object.fromEntries(new FormData(loginForm)));
      if (res.requiresTwoFactor && res.pendingToken) {
        openTwoFactorLoginModal(res.pendingToken);
        return;
      }
      toast('Welcome back!');
      navigate(res.user?.role === 'owner' ? 'admin' : 'neworder');
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  const signupForm = document.getElementById('signup-form');
  if (signupForm) signupForm.onsubmit = async (e) => {
    e.preventDefault();
    try { await Store.request('/api/auth/signup', Object.fromEntries(new FormData(signupForm))); toast('Account created!'); navigate('neworder'); }
    catch (err) { toast(err.message, 'error'); }
  };

  root.querySelectorAll('[data-faq-cat]').forEach((b) => { b.onclick = () => { faqCategory = b.dataset.faqCat; render(); }; });

  // New Order
  root.querySelectorAll('[data-no-plat]').forEach((b) => { b.onclick = () => { newOrderPlatform = b.dataset.noPlat; selectedServiceId = null; render(); }; });
  const catSel = document.getElementById('neworder_category');
  const srvSel = document.getElementById('neworder_services');
  const qtyInput = document.getElementById('order-qty');
  const dripToggle = document.getElementById('dripfeed-toggle');
  const runsInput = document.getElementById('order-runs');
  const updateCharge = () => {
    const s = Store.state.services.find((x) => x.id === Number(srvSel?.value));
    if (!s || !qtyInput) return;
    const total = (s.rate * (Number(qtyInput.value) || 0) * (dripToggle?.checked ? (Number(runsInput?.value) || 1) : 1)) / 1000;
    const ch = document.getElementById('charge');
    if (ch) ch.value = Store.formatMoney(total, 4);
  };
  if (catSel) catSel.onchange = () => {
    const firstSrv = Store.state.services.find((s) => s.categoryId === Number(catSel.value));
    if (firstSrv) selectedServiceId = firstSrv.id;
    render();
  };
  if (srvSel) srvSel.onchange = () => { selectedServiceId = Number(srvSel.value); render(); };
  if (qtyInput) qtyInput.oninput = updateCharge;
  if (runsInput) runsInput.oninput = updateCharge;
  if (dripToggle) dripToggle.onchange = () => {
    document.getElementById('dripfeed-fields')?.classList.toggle('sp-hidden', !dripToggle.checked);
    updateCharge();
  };
  const orderForm = document.getElementById('order-form');
  if (orderForm) orderForm.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const fd = Object.fromEntries(new FormData(orderForm));
      fd.dripfeed = Boolean(dripToggle?.checked);
      const res = await Store.request('/api/orders', fd);
      toast(`Order #${res.order.id} placed!`);
      render();
    } catch (err) { toast(err.message, 'error'); }
  };

  // Services
  root.querySelectorAll('[data-plat]').forEach((b) => { b.onclick = () => { servicePlatformFilter = b.dataset.plat; render(); }; });
  const srvSearch = document.getElementById('searchService');
  if (srvSearch) srvSearch.oninput = () => {
    const q = srvSearch.value.trim().toLowerCase();
    root.querySelectorAll('.srv-row').forEach((r) => { r.style.display = r.dataset.search.includes(q) ? '' : 'none'; });
  };
  root.querySelectorAll('[data-order-srv]').forEach((b) => {
    b.onclick = () => {
      if (!Store.state.user) return navigate('signup');
      newOrderPlatform = 'all';
      navigate('neworder', { serviceId: b.dataset.orderSrv });
    };
  });
  root.querySelectorAll('[data-srv-info]').forEach((b) => {
    b.onclick = () => {
      const s = Store.state.services.find((x) => x.id === Number(b.dataset.srvInfo));
      if (!s) return;
      openModal(`Service #${s.id}`, `
        <p><strong>${esc(s.name)}</strong></p>
        <p>${esc(s.description)}</p>
        <p>Rate: ${Store.formatMoney(s.rate)}/1K · Min: ${s.min} · Max: ${s.max}</p>
        <button type="button" class="btn btn-primary btn-block" id="modal-order-now">Order This Service</button>
      `);
      document.getElementById('modal-order-now').onclick = () => {
        closeModal();
        if (!Store.state.user) return navigate('signup');
        newOrderPlatform = 'all';
        navigate('neworder', { serviceId: s.id });
      };
    };
  });

  // Orders
  root.querySelectorAll('[data-ostatus]').forEach((b) => { b.onclick = () => { orderStatusFilter = b.dataset.ostatus; render(); }; });
  const ordSearch = document.getElementById('order-search');
  if (ordSearch) ordSearch.oninput = () => {
    const q = ordSearch.value.trim().toLowerCase();
    root.querySelectorAll('.ord-row').forEach((r) => { r.style.display = r.dataset.search.includes(q) ? '' : 'none'; });
  };
  root.querySelectorAll('[data-sync-ord]').forEach((b) => {
    b.onclick = async () => { try { const r = await Store.request(`/api/orders/${b.dataset.syncOrd}/sync`, {}); toast(r.message); render(); } catch (err) { toast(err.message, 'error'); } };
  });
  root.querySelectorAll('[data-refill]').forEach((b) => {
    b.onclick = async () => { try { const r = await Store.request(`/api/orders/${b.dataset.refill}/refill`, {}); toast(r.message); render(); } catch (err) { toast(err.message, 'error'); } };
  });
  root.querySelectorAll('[data-cancel-ord]').forEach((b) => {
    b.onclick = async () => { try { const r = await Store.request(`/api/orders/${b.dataset.cancelOrd}/cancel`, {}); toast(r.message); render(); } catch (err) { toast(err.message, 'error'); } };
  });

  // Mass Order
  const massLines = document.getElementById('mass-lines');
  const updateMassPreview = () => {
    if (!massLines) return;
    const lines = massLines.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let total = 0; let valid = 0;
    lines.forEach((l) => {
      const [sid, link, qty] = l.split('|').map((p) => p.trim());
      const s = Store.state.services.find((x) => x.id === Number(sid));
      if (s && link && Number(qty) > 0) { valid++; total += (s.rate * Number(qty)) / 1000; }
    });
    const el = document.getElementById('mass-preview-val');
    if (el) el.textContent = `Batch Preview: ${valid}/${lines.length} valid · ${Store.formatMoney(total, 4)}`;
  };
  if (massLines) massLines.oninput = updateMassPreview;
  document.getElementById('mass-fill-sample')?.addEventListener('click', () => {
    massLines.value = '101 | https://instagram.com/starpro.studio | 1000\n201 | https://instagram.com/p/demo123 | 500\n402 | https://tiktok.com/@creator/video/99 | 5000';
    updateMassPreview();
  });
  const massForm = document.getElementById('mass-order-form');
  if (massForm) massForm.onsubmit = async (e) => {
    e.preventDefault();
    try { const res = await Store.request('/api/orders/mass', Object.fromEntries(new FormData(massForm))); toast(`Placed ${res.createdCount} orders`); render(); }
    catch (err) { toast(err.message, 'error'); }
  };

  // Subscriptions
  const subForm = document.getElementById('sub-create-form');
  if (subForm) subForm.onsubmit = async (e) => {
    e.preventDefault();
    try { const r = await Store.request('/api/subscriptions', Object.fromEntries(new FormData(subForm))); toast(r.message); render(); }
    catch (err) { toast(err.message, 'error'); }
  };
  root.querySelectorAll('[data-sub-act]').forEach((b) => {
    b.onclick = async () => { try { const r = await Store.request(`/api/subscriptions/${b.dataset.subId}/action`, { action: b.dataset.subAct }); toast(r.message); render(); } catch (err) { toast(err.message, 'error'); } };
  });

  // Funds
  const fundMethod = document.getElementById('fund-method');
  const fundAmt = document.getElementById('fund-amount');
  const updateFundPreview = () => {
    const m = Store.state.paymentMethods.find((x) => x.id === fundMethod?.value);
    const amt = Number(fundAmt?.value) || 0;
    if (!m) return;
    const box = document.getElementById('fund-instructions');
    if (box) box.textContent = m.instructions;
    const total = amt + (amt * (m.bonusPct || 0)) / 100;
    const pv = document.getElementById('fund-credit-preview');
    if (pv) pv.textContent = `Total Credit: ${Store.formatMoney(total)}`;
  };
  if (fundMethod) fundMethod.onchange = updateFundPreview;
  if (fundAmt) fundAmt.oninput = updateFundPreview;
  const addFundsForm = document.getElementById('add-funds-form');
  if (addFundsForm) addFundsForm.onsubmit = async (e) => {
    e.preventDefault();
    try { await Store.request('/api/funds/add', Object.fromEntries(new FormData(addFundsForm))); toast('Funds added!'); render(); }
    catch (err) { toast(err.message, 'error'); }
  };
  const xferForm = document.getElementById('transfer-funds-form');
  if (xferForm) xferForm.onsubmit = async (e) => {
    e.preventDefault();
    try { const r = await Store.request('/api/funds/transfer', Object.fromEntries(new FormData(xferForm))); toast(r.message); render(); }
    catch (err) { toast(err.message, 'error'); }
  };

  // Affiliates & Child Panels & API
  document.getElementById('copy-ref-btn')?.addEventListener('click', () => copyText(`https://${Store.state.site.domain}/?ref=${Store.state.user.referralCode}`, 'Referral link copied!'));
  document.getElementById('payout-ref-btn')?.addEventListener('click', async () => {
    try { const r = await Store.request('/api/affiliates/payout', {}); toast(r.message); render(); } catch (err) { toast(err.message, 'error'); }
  });
  const cpForm = document.getElementById('child-panel-form');
  if (cpForm) cpForm.onsubmit = async (e) => {
    e.preventDefault();
    try { await Store.request('/api/child-panels', Object.fromEntries(new FormData(cpForm))); toast('Child panel ordered!'); render(); } catch (err) { toast(err.message, 'error'); }
  };
  document.getElementById('copy-apikey-btn')?.addEventListener('click', () => copyText(Store.state.user.apiKey, 'API key copied!'));
  document.getElementById('run-api-test-btn')?.addEventListener('click', async () => {
    const action = document.getElementById('api-test-action').value;
    const out = document.getElementById('api-test-output');
    const key = Store.state.user?.apiKey || 'sps_demo_8f42c91e7a6b4d20f91e3a12';
    const payload = { key, action, order: 48291, service: 101, link: 'https://instagram.com/starpro_api', quantity: 500 };
    if (Store.isLiveBackend) {
      const res = await fetch('/api/v2', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      out.textContent = JSON.stringify(await res.json(), null, 2);
      if (action === 'add') { await Store.init(); render(); }
    } else {
      out.textContent = JSON.stringify(Store.localApiV2(payload), null, 2);
    }
  });

  // Tickets
  const tForm = document.getElementById('ticket-create-form');
  if (tForm) tForm.onsubmit = async (e) => {
    e.preventDefault();
    try { const res = await Store.request('/api/tickets', Object.fromEntries(new FormData(tForm))); selectedTicketId = res.ticket.id; toast('Ticket submitted!'); render(); }
    catch (err) { toast(err.message, 'error'); }
  };
  root.querySelectorAll('[data-open-ticket]').forEach((el) => { el.onclick = () => { selectedTicketId = Number(el.dataset.openTicket); render(); }; });
  root.querySelectorAll('[data-ticket-toggle]').forEach((b) => {
    b.onclick = async () => { try { const r = await Store.request(`/api/tickets/${b.dataset.ticketToggle}/status`, { status: b.dataset.nextStatus }); toast(r.message); render(); } catch (err) { toast(err.message, 'error'); } };
  });
  const replyForm = document.getElementById('ticket-reply-form');
  if (replyForm) replyForm.onsubmit = async (e) => {
    e.preventDefault();
    try { await Store.request(`/api/tickets/${replyForm.dataset.ticketId}/reply`, Object.fromEntries(new FormData(replyForm))); toast('Reply sent!'); render(); }
    catch (err) { toast(err.message, 'error'); }
  };

  // Account
  const profForm = document.getElementById('profile-form');
  if (profForm) profForm.onsubmit = async (e) => {
    e.preventDefault();
    try { const r = await Store.request('/api/account/profile', Object.fromEntries(new FormData(profForm))); toast(r.message); render(); } catch (err) { toast(err.message, 'error'); }
  };
  const pwForm = document.getElementById('password-form');
  if (pwForm) pwForm.onsubmit = async (e) => {
    e.preventDefault();
    try { const r = await Store.request('/api/account/password', Object.fromEntries(new FormData(pwForm))); toast(r.message); pwForm.reset(); } catch (err) { toast(err.message, 'error'); }
  };
  const tzForm = document.getElementById('timezone-form');
  if (tzForm) tzForm.onsubmit = async (e) => {
    e.preventDefault();
    try { const r = await Store.request('/api/account/timezone', Object.fromEntries(new FormData(tzForm))); toast(r.message); render(); } catch (err) { toast(err.message, 'error'); }
  };
  document.getElementById('regen-apikey-btn')?.addEventListener('click', async () => {
    try { const r = await Store.request('/api/account/apikey', {}); toast(r.message); render(); } catch (err) { toast(err.message, 'error'); }
  });
  document.getElementById('acct-manage-2fa-btn')?.addEventListener('click', async () => {
    const u = Store.state.user;
    if (!u) return;
    if (!u.twoFactorEnabled) {
      try {
        const setup = await Store.request('/api/account/2fa/setup', {}, 'POST');
        openModal('Enable Two-Factor Authentication (2FA)', `
          <p>Scan this QR code with Google Authenticator, Authy, or 1Password, then enter the 6-digit code below.</p>
          <div style="text-align:center;margin:12px 0">
            <img src="${esc(setup.qrDataUrl)}" alt="2FA QR Code" style="border-radius:10px;border:1px solid rgba(0,0,0,0.1);padding:6px;background:#fff"/>
            <div style="margin-top:8px;font-size:12px">Manual Key: <code>${esc(setup.secret)}</code></div>
          </div>
          <form id="acct-verify-2fa-form">
            <div class="form-group"><label class="control-label">6-Digit Code</label><input class="form-control" name="code" pattern="[0-9]{6}" maxlength="6" required/></div>
            <button type="submit" class="btn btn-success btn-block">Verify & Enable 2FA</button>
          </form>
        `);
        const vf = document.getElementById('acct-verify-2fa-form');
        if (vf) vf.onsubmit = async (ev) => {
          ev.preventDefault();
          try {
            const res = await Store.request('/api/account/2fa/verify', Object.fromEntries(new FormData(vf)), 'POST');
            openModal('Save Your Recovery Codes', `
              <p>Store these one-time recovery codes in a safe place. They will not be shown again:</p>
              <div class="sp-code-block">${esc((res.recoveryCodes || []).join('\n'))}</div>
              <button type="button" class="btn btn-primary btn-block" style="margin-top:12px" id="close-rec-modal">Done</button>
            `);
            document.getElementById('close-rec-modal').onclick = () => { closeModal(); render(); };
            toast(res.message);
          } catch (err) { toast(err.message, 'error'); }
        };
      } catch (err) { toast(err.message, 'error'); }
    } else {
      openModal('Disable Two-Factor Authentication', `
        <form id="acct-disable-2fa-form">
          <div class="form-group"><label class="control-label">Current Password</label><input class="form-control" type="password" name="password" required/></div>
          <div class="form-group"><label class="control-label">6-Digit 2FA Code (or Recovery Code)</label><input class="form-control" name="code" required/></div>
          <button type="submit" class="btn btn-danger btn-block">Disable 2FA</button>
        </form>
      `);
      const df = document.getElementById('acct-disable-2fa-form');
      if (df) df.onsubmit = async (ev) => {
        ev.preventDefault();
        try {
          const res = await Store.request('/api/account/2fa/disable', Object.fromEntries(new FormData(df)), 'POST');
          closeModal();
          toast(res.message);
          render();
        } catch (err) { toast(err.message, 'error'); }
      };
    }
  });

  // Blog
  root.querySelectorAll('[data-read-blog]').forEach((b) => {
    b.onclick = () => {
      const post = Store.state.blogs.find((x) => x.id === Number(b.dataset.readBlog));
      if (post) openModal(post.title, `<p>${esc(post.content)}</p>`);
    };
  });

  // Admin & Owner Control Center
  bindOwnerSetupEvents({ root, toast, navigate });
  bindOwnerAdminEvents({ root, render, toast, openModal, closeModal });

  const brandForm = document.getElementById('admin-branding-form');
  if (brandForm) brandForm.onsubmit = async (e) => {
    e.preventDefault();
    try { const r = await Store.request('/api/admin/branding', Object.fromEntries(new FormData(brandForm))); toast(r.message); render(); } catch (err) { toast(err.message, 'error'); }
  };
  const addSrvForm = document.getElementById('admin-add-service-form');
  if (addSrvForm) addSrvForm.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await Store.request('/api/admin/services', Object.fromEntries(new FormData(addSrvForm)));
      toast(r.message);
      addSrvForm.reset();
      if (Store.state.user?.role === 'owner') await Store.fetchOwnerOverview();
      render();
    } catch (err) { toast(err.message, 'error'); }
  };
  root.querySelectorAll('[data-admin-credit]').forEach((b) => {
    b.onclick = async () => { try { const r = await Store.request(`/api/admin/users/${b.dataset.adminCredit}/balance`, { amount: 25 }); toast(r.message); render(); } catch (err) { toast(err.message, 'error'); } };
  });
  root.querySelectorAll('[data-admin-ord-status]').forEach((sel) => {
    sel.onchange = async () => { try { const r = await Store.request(`/api/admin/orders/${sel.dataset.adminOrdStatus}/status`, { status: sel.value }); toast(r.message); render(); } catch (err) { toast(err.message, 'error'); } };
  });
}

(async function boot() {
  try {
    await Store.init();
    if (location.pathname === '/owner-setup' && !Store.state.user) {
      await Store.fetchOwnerSetupStatus();
      currentView = 'owner-setup';
    } else if (Store.state.user) {
      currentView = 'neworder';
    }
    render();
  } catch (err) {
    root.innerHTML = `<div style="padding:48px;text-align:center;font-family:system-ui,sans-serif"><h3>Unable to load StarproSMM</h3><p>${esc(err.message)}</p></div>`;
  }
})();
