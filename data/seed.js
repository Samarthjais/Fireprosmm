const crypto = require('crypto');

/**
 * Generates a deterministic or random API key for panel users.
 */
function generateApiKey() {
  return 'sps_' + crypto.randomBytes(16).toString('hex');
}

/**
 * Creates the initial seeded database for StarproSMM.
 */
function createInitialDb() {
  const now = new Date().toISOString();

  const categories = [
    { id: 1, name: 'Instagram Followers [Refill Guaranteed]', platform: 'instagram', icon: 'ti-brand-instagram' },
    { id: 2, name: 'Instagram Likes & Views [Instant]', platform: 'instagram', icon: 'ti-brand-instagram' },
    { id: 3, name: 'YouTube Views & Watch Hours', platform: 'youtube', icon: 'ti-brand-youtube' },
    { id: 4, name: 'TikTok Followers, Likes & FYP Views', platform: 'tiktok', icon: 'ti-brand-tiktok' },
    { id: 5, name: 'Telegram Channel Members & Post Views', platform: 'telegram', icon: 'ti-brand-telegram' },
    { id: 6, name: 'Twitter / X Followers & Impressions', platform: 'twitter', icon: 'ti-brand-x' },
    { id: 7, name: 'Facebook Page Likes & Video Views', platform: 'facebook', icon: 'ti-brand-facebook' },
    { id: 8, name: 'Spotify Plays & Monthly Listeners', platform: 'spotify', icon: 'ti-brand-spotify' }
  ];

  const services = [
    { id: 101, categoryId: 1, name: 'Instagram Followers | Real & Active | 30 Days Refill', rate: 0.85, min: 50, max: 100000, speed: '15K/Day', avgTime: '14 mins', refill: true, cancel: true, dripfeed: true, tags: ['Hot', 'Refill'], description: 'High-retention real-looking profiles with automatic 30-day refill button. Keep account public.' },
    { id: 102, categoryId: 1, name: 'Instagram Followers | HQ Non-Drop | Lifetime Refill', rate: 1.45, min: 100, max: 250000, speed: '25K/Day', avgTime: '8 mins', refill: true, cancel: false, dripfeed: true, tags: ['Best Seller', 'Refill'], description: 'Premium lifetime-guaranteed followers with profile pictures and posts. Zero drop stability.' },
    { id: 103, categoryId: 1, name: 'Instagram Targeted Followers [USA / UK / Tier-1]', rate: 2.90, min: 100, max: 50000, speed: '5K/Day', avgTime: '32 mins', refill: true, cancel: true, dripfeed: true, tags: ['Targeted'], description: 'Geo-targeted Tier-1 followers ideal for brand credibility and regional reach.' },

    { id: 201, categoryId: 2, name: 'Instagram Likes | Instant Start | Non-Drop', rate: 0.22, min: 20, max: 100000, speed: '50K/Day', avgTime: '2 mins', refill: true, cancel: false, dripfeed: true, tags: ['Instant', 'Hot'], description: 'Super-fast likes delivered within minutes of order submission. Works on Reels & Posts.' },
    { id: 202, categoryId: 2, name: 'Instagram Reels Views + Reach & Impressions', rate: 0.08, min: 100, max: 5000000, speed: '500K/Day', avgTime: '1 min', refill: false, cancel: false, dripfeed: true, tags: ['Fast'], description: 'Boosts Reels discovery and Explore ranking with organic-style impressions.' },

    { id: 301, categoryId: 3, name: 'YouTube High-Retention Views [Non-Drop]', rate: 1.80, min: 100, max: 1000000, speed: '30K/Day', avgTime: '45 mins', refill: true, cancel: true, dripfeed: true, tags: ['Refill', 'Best Seller'], description: 'Safe external & suggested traffic views with strong retention for monetization growth.' },
    { id: 302, categoryId: 3, name: 'YouTube 4000 Watch Hours [Monetization Package]', rate: 24.50, min: 100, max: 4000, speed: '500 Hrs/Day', avgTime: '3 hrs', refill: true, cancel: false, dripfeed: false, tags: ['Hot'], description: 'Requires video length 60+ minutes. Delivers stable watch hours toward YPP eligibility.' },
    { id: 303, categoryId: 3, name: 'YouTube Subscribers | 30 Days Refill', rate: 7.20, min: 50, max: 20000, speed: '500/Day', avgTime: '2 hrs', refill: true, cancel: false, dripfeed: false, tags: ['Refill'], description: 'Subscriber count must be visible publicly during delivery.' },

    { id: 401, categoryId: 4, name: 'TikTok Followers | HQ Real Profiles | 30D Refill', rate: 1.65, min: 50, max: 100000, speed: '10K/Day', avgTime: '18 mins', refill: true, cancel: true, dripfeed: true, tags: ['Hot', 'Refill'], description: 'Rapid TikTok follower growth with 30-day refill protection.' },
    { id: 402, categoryId: 4, name: 'TikTok Video Views | Instant FYP Boost', rate: 0.04, min: 500, max: 10000000, speed: '1M/Day', avgTime: '1 min', refill: false, cancel: false, dripfeed: true, tags: ['Instant'], description: 'Ultra-cheap TikTok views starting in seconds.' },
    { id: 403, categoryId: 4, name: 'TikTok Likes | Fast Delivery', rate: 0.45, min: 50, max: 200000, speed: '40K/Day', avgTime: '5 mins', refill: true, cancel: false, dripfeed: true, tags: ['Fast'], description: 'High-speed TikTok hearts to improve video engagement ratio.' },

    { id: 501, categoryId: 5, name: 'Telegram Channel / Group Members [Non-Drop]', rate: 1.25, min: 100, max: 200000, speed: '20K/Day', avgTime: '10 mins', refill: true, cancel: true, dripfeed: false, tags: ['Best Seller', 'Refill'], description: 'Works on public channels & groups. Stable non-drop member boost.' },
    { id: 502, categoryId: 5, name: 'Telegram Post Views [Last 5 Posts Auto]', rate: 0.09, min: 100, max: 1000000, speed: '200K/Day', avgTime: '2 mins', refill: false, cancel: false, dripfeed: false, tags: ['Instant'], description: 'Instant post views to increase channel engagement.' },

    { id: 601, categoryId: 6, name: 'X / Twitter Followers | HQ | 30D Refill', rate: 3.10, min: 50, max: 50000, speed: '5K/Day', avgTime: '25 mins', refill: true, cancel: true, dripfeed: true, tags: ['Refill'], description: 'Aged-looking X profiles with bio and avatars.' },
    { id: 602, categoryId: 6, name: 'X / Twitter Post Likes & Reposts', rate: 1.40, min: 20, max: 50000, speed: '15K/Day', avgTime: '7 mins', refill: false, cancel: false, dripfeed: true, tags: ['Fast'], description: 'Boosts tweet visibility and trending score.' },

    { id: 701, categoryId: 7, name: 'Facebook Page Likes + Followers | 30D Refill', rate: 1.95, min: 100, max: 100000, speed: '10K/Day', avgTime: '20 mins', refill: true, cancel: false, dripfeed: true, tags: ['Refill'], description: 'Combined page likes and followers for brand pages.' },

    { id: 801, categoryId: 8, name: 'Spotify Track Plays | USA / Global Mix | Eligible', rate: 0.95, min: 500, max: 1000000, speed: '50K/Day', avgTime: '6 hrs', refill: true, cancel: false, dripfeed: true, tags: ['Hot'], description: 'Safe organic-paced Spotify streams.' }
  ];

  const paymentMethods = [
    { id: 'card', name: 'Credit / Debit Card (Stripe)', min: 5, max: 5000, bonusPct: 0, feePct: 2.5, badge: 'Instant', instructions: 'Instant automated deposit via Visa, Mastercard, or Apple Pay.' },
    { id: 'crypto', name: 'Crypto (USDT TRC20 / BTC / ETH)', min: 10, max: 25000, bonusPct: 5, feePct: 0, badge: '+5% Bonus', instructions: 'Zero fees plus +5% instant wallet bonus on all cryptocurrency deposits.' },
    { id: 'paypal', name: 'PayPal Checkout', min: 10, max: 2500, bonusPct: 0, feePct: 3, badge: 'Popular', instructions: 'Fast PayPal checkout. Account must be verified.' },
    { id: 'upi', name: 'UPI / Paytm / PhonePe (INR)', min: 2, max: 2000, bonusPct: 2, feePct: 0, badge: '+2% Bonus', instructions: 'Instant QR/UPI transfer with +2% deposit bonus.' },
    { id: 'bank', name: 'Manual Bank Transfer / Wise', min: 25, max: 50000, bonusPct: 3, feePct: 0, badge: '+3% Bonus', instructions: 'Enter your transfer reference ID below. Credits automatically in demo or after admin verification.' }
  ];

  const users = [
    {
      id: 1,
      username: 'alex_creator',
      email: 'alex@starprosmm.com',
      firstName: 'Alex',
      lastName: 'Morgan',
      telephone: '+1 555-0192',
      password: 'demo123',
      role: 'user',
      balance: 148.75,
      spent: 412.40,
      tier: 'VIP Reseller (5% Bonus)',
      timezone: 'UTC',
      apiKey: 'sps_demo_8f42c91e7a6b4d20f91e3a12',
      referralCode: 'ALEXSTAR',
      referralClicks: 142,
      referralSignups: 19,
      referralEarnings: 28.50,
      createdAt: '2026-01-12T10:00:00Z'
    },
    {
      id: 2,
      username: 'admin',
      email: 'admin@starprosmm.com',
      firstName: 'Starpro',
      lastName: 'Admin',
      telephone: '+1 555-0100',
      password: 'admin123',
      role: 'admin',
      balance: 999.00,
      spent: 120.00,
      tier: 'Administrator',
      timezone: 'UTC',
      apiKey: 'sps_admin_01a2b3c4d5e6f708192a3b4c',
      referralCode: 'STARADMIN',
      referralClicks: 410,
      referralSignups: 64,
      referralEarnings: 145.00,
      createdAt: '2025-11-01T08:00:00Z'
    }
  ];

  const orders = [
    { id: 48291, userId: 1, serviceId: 102, serviceName: 'Instagram Followers | HQ Non-Drop | Lifetime Refill', link: 'https://instagram.com/starpro.studio', quantity: 5000, startCount: 12450, remains: 0, charge: 7.25, status: 'Completed', dripfeed: false, runs: 1, interval: 0, createdAt: '2026-12-12T14:22:00Z' },
    { id: 48304, userId: 1, serviceId: 301, serviceName: 'YouTube High-Retention Views [Non-Drop]', link: 'https://youtube.com/watch?v=dQw4w9WgXcQ', quantity: 10000, startCount: 4120, remains: 2300, charge: 18.00, status: 'In Progress', dripfeed: false, runs: 1, interval: 0, createdAt: '2026-12-13T19:10:00Z' },
    { id: 48315, userId: 1, serviceId: 402, serviceName: 'TikTok Video Views | Instant FYP Boost', link: 'https://tiktok.com/@creator/video/7419283', quantity: 50000, startCount: 890, remains: 0, charge: 2.00, status: 'Completed', dripfeed: true, runs: 5, interval: 60, createdAt: '2026-12-14T08:40:00Z' },
    { id: 48322, userId: 1, serviceId: 501, serviceName: 'Telegram Channel / Group Members [Non-Drop]', link: 'https://t.me/starpro_alerts', quantity: 2000, startCount: 640, remains: 2000, charge: 2.50, status: 'Pending', dripfeed: false, runs: 1, interval: 0, createdAt: '2026-12-14T11:15:00Z' }
  ];

  const subscriptions = [
    { id: 901, userId: 1, username: '@starpro.studio', serviceName: 'Instagram Auto-Likes [Next 30 Posts]', minQty: 500, maxQty: 750, postsUsed: 12, postsTotal: 30, delayMins: 5, status: 'Active', createdAt: '2026-12-01T09:00:00Z' },
    { id: 902, userId: 1, username: '@creator_daily', serviceName: 'TikTok Auto-Views [Future Uploads]', minQty: 5000, maxQty: 10000, postsUsed: 8, postsTotal: 20, delayMins: 0, status: 'Paused', createdAt: '2026-12-05T16:30:00Z' }
  ];

  const payments = [
    { id: 7001, userId: 1, method: 'Crypto (USDT TRC20 / BTC / ETH)', amount: 100.00, bonus: 5.00, totalCredited: 105.00, txId: 'TXN-USDT-99481A', status: 'Completed', createdAt: '2026-12-10T12:00:00Z' },
    { id: 7002, userId: 1, method: 'Credit / Debit Card (Stripe)', amount: 50.00, bonus: 0.00, totalCredited: 50.00, txId: 'ch_3QStarpro9182', status: 'Completed', createdAt: '2026-12-13T15:45:00Z' }
  ];

  const tickets = [
    {
      id: 301,
      userId: 1,
      subject: 'Order #48304 Speed Inquiry',
      category: 'Order',
      status: 'Answered',
      updatedAt: '2026-12-14T09:20:00Z',
      messages: [
        { sender: 'alex_creator', role: 'user', text: 'Hi team, my YouTube views order #48304 is at 77% completion. Can you confirm estimated finish time?', time: '2026-12-14T09:05:00Z' },
        { sender: 'StarproSMM Support', role: 'admin', text: 'Hello Alex! Your order #48304 is progressing normally at ~30K/day and the remaining 2,300 views will finish within 2 hours.', time: '2026-12-14T09:20:00Z' }
      ]
    }
  ];

  const childPanels = [
    { id: 1, userId: 1, domain: 'growth.alexagency.com', currency: 'USD', price: 15.00, status: 'Active', createdAt: '2026-11-20T10:00:00Z', expiresAt: '2027-01-20T10:00:00Z' }
  ];

  const announcements = [
    { id: 1, badge: 'NEW', title: 'Instagram Lifetime Refill Servers Upgraded', detail: 'Service #102 now starts in under 8 minutes with 25K/day throughput.', date: '2026-12-14' },
    { id: 2, badge: 'BONUS', title: '+5% Instant Bonus on Crypto Deposits', detail: 'Fund your StarproSMM wallet using USDT TRC20, BTC, or ETH and receive 5% extra automatically.', date: '2026-12-12' },
    { id: 3, badge: 'API', title: 'API v2 Batch Refill & Multi-Order Status Live', detail: 'Resellers can now query up to 100 orders in a single POST request.', date: '2026-12-09' }
  ];

  const blogs = [
    { id: 1, slug: 'scale-your-agency-with-starprosmm', title: 'How Agencies Scale Monthly Recurring Revenue with StarproSMM', category: 'Agency Growth', readTime: '4 min read', date: '2026-12-11', excerpt: 'Learn how digital agencies bundle automated SMM delivery, child panels, and API v2 webhooks to boost client retention.', content: 'Digital agencies need predictable delivery speed, reliable refill guarantees, and transparent pricing. With StarproSMM, you can connect your storefront directly via our JSON API v2 or launch a turnkey Child Panel under your own custom domain in minutes.' },
    { id: 2, slug: 'drip-feed-vs-instant-delivery', title: 'Drip-Feed vs. Instant Delivery: Choosing the Right Strategy', category: 'Strategy', readTime: '3 min read', date: '2026-12-06', excerpt: 'Understand when to pace engagement naturally using Drip-Feed runs and when instant bursts improve Explore ranking.', content: 'Drip-Feed lets you split a 10,000 engagement order into 10 hourly batches of 1,000. This creates an organic growth curve on new profiles while instant likes & Reels views help trigger algorithmic discovery.' },
    { id: 3, slug: 'smm-api-v2-reseller-checklist', title: 'SMM API v2 Reseller Integration Checklist', category: 'Developers', readTime: '5 min read', date: '2026-11-29', excerpt: 'Best practices for syncing service catalogs, handling partial refunds, and automating refill triggers.', content: 'Always store your StarproSMM API key securely in environment variables, poll order statuses in batches using the multi-order endpoint, and surface min/max limits dynamically to your customers.' }
  ];

  const faqs = [
    { category: 'General', q: 'What is StarproSMM?', a: 'StarproSMM is an automated Social Media Marketing (SMM) panel providing instant followers, likes, views, watch hours, and reseller API services across Instagram, YouTube, TikTok, Telegram, X, Facebook, and Spotify.' },
    { category: 'General', q: 'Are StarproSMM services safe for my accounts?', a: 'Yes. We never ask for your social media passwords. All deliveries use public profile links or post URLs and follow natural pacing options including Drip-Feed.' },
    { category: 'Pricing', q: 'How do rates and bulk reseller discounts work?', a: 'All listed rates are per 1,000 units. Prices start as low as $0.04/1K. VIP resellers and API partners qualify for automated deposit bonuses and custom pricing tiers.' },
    { category: 'Pricing', q: 'What happens if an order drops or gets partially canceled?', a: 'Services marked with the Refill badge include free automated refill within the guarantee window. Any undelivered portion of a partial or canceled order is refunded straight to your StarproSMM wallet.' },
    { category: 'Dashboard', q: 'Can I place hundreds of orders at once?', a: 'Yes! Use the Mass Order page to paste lines in the format service_id | link | quantity and submit your entire batch in one click.' },
    { category: 'Dashboard', q: 'What is a Child Panel?', a: 'A Child Panel gives you your own branded SMM storefront connected directly to StarproSMM wholesale pricing on your custom domain.' },
    { category: 'API', q: 'Does StarproSMM support standard SMM Panel API v2?', a: 'Yes. StarproSMM exposes POST /api/v2 supporting services, add, status, orders, refill, cancel, and balance actions—compatible with all major SMM reseller scripts.' },
    { category: 'API', q: 'How do I regenerate my API key?', a: 'Visit Account Settings inside your dashboard and click Regenerate API Key at any time.' }
  ];

  return {
    nextIds: { user: 3, order: 48323, payment: 7003, ticket: 302, childPanel: 2, service: 802, subscription: 903 },
    categories,
    services,
    paymentMethods,
    users,
    orders,
    subscriptions,
    payments,
    tickets,
    childPanels,
    announcements,
    blogs,
    faqs,
    sessions: {},
    updatedAt: now
  };
}

module.exports = { createInitialDb, generateApiKey };
