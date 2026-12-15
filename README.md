# StarproSMM

Full-stack **StarproSMM** Social Media Marketing (SMM) Panel & Reseller Platform, supporting both **Phone Interface** and **Website Interface** with the classic electro-red panel UI, plus the rebranded PHP + MySQL source in `php-source/`.

## Features
- **Landing, Login & Sign Up** with one-click Demo User & Demo Admin logins
- **New Order & Drip-Feed** with platform icons, category/service selectors, and live charge calculation
- **Services Catalog** with live search, platform filters, detail modals, and multi-currency conversion (`USD`, `INR`, `EUR`, `GBP`, `PKR`, `EGP`)
- **Order History** with progress tracking, **Sync**, **Refill**, and **Cancel** (auto-refund)
- **Mass Order** batch parser (`service_id | link | quantity`) with live cost preview
- **Auto-Subscriptions** (create, pause, resume, stop)
- **Wallet & Add Funds** (Card, Crypto `+5%`, PayPal, UPI `+2%`, Bank `+3%`), **Transfer Funds**, and **Payment History**
- **Affiliates**, **Child Panels**, **API v2 (`POST /api/v2`) + Live Tester**, **Help Desk Tickets**, **Account Settings**, and **Admin Panel**
- **Phone & Website Interface** (`📱 Phone` / `🖥️ Web` toggle + mobile bottom navigation bar)

## Quick Start (Node.js Web App)
```bash
pnpm install
pnpm start
```
Open `http://localhost:3000`.

### Demo Accounts
- **User**: `alex_creator` / `demo123`
- **Admin**: `admin` / `admin123`

## Branding Configuration
Edit `config/site.json` (or update inside the Admin Panel) to change:
- `brandName`
- `domain`
- `supportEmail`
- `logoPath`

## PHP + MySQL Source (`php-source/`)
See `php-source/STARPROSMM_BRANDING.md` for cPanel / PHP hosting setup using `php-source/starprosmm.sql` and `php-source/system/config_database.php`.
