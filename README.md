# LYNX MARKET

> **Aviso (2026-12-15):** parte de este documento está desactualizada (versiones, variables `TREASURY_SECRET_KEY` / `MANAGED_WALLET_SEED`, registro con correo). La documentación vigente está en [docs/](docs/PROJECT_MASTER.md); empieza por [docs/SESSION_CONTEXT.md](docs/SESSION_CONTEXT.md).

> Decentralized P2P prediction markets and 1v1 duels on Solana.

## Documentation

- **[API.md](API.md)** — Complete REST API reference with examples, authentication, and error handling
- **[DEPLOYMENT.md](DEPLOYMENT.md)** — Production deployment guide with step-by-step instructions
- **[SECURITY.md](SECURITY.md)** — Security hardening, threat model, and incident response procedures
- **[PRODUCTION_READINESS.md](PRODUCTION_READINESS.md)** — Architecture overview and pre-mainnet checklist
- **[AUDIT_REPORT.md](AUDIT_REPORT.md)** — Detailed audit findings and fixes applied
- **[INTEGRATIONS.md](INTEGRATIONS.md)** — Magic Link and MoonPay integration details

---

```
lynx/
├── backend/          Express + Socket.IO API (Node.js / TypeScript)
├── frontend/         React + Vite SPA (TypeScript)
├── cripto/
│   ├── programs/     Anchor smart contract (Rust / Solana)
│   └── scripts/      Deployment & initialization scripts
├── nginx/
│   ├── nginx.conf    Production reverse proxy (TLS, gzip, rate limiting)
│   └── init-certs.sh Let's Encrypt certificate bootstrap
├── docker-compose.yml
└── .env.example      Root env for Docker Compose deployment
```

**Stack:** Node.js 20 · Express · Socket.IO · Prisma · PostgreSQL · React 18 · Vite · Tailwind · Solana / Anchor 0.30.1 · TypeScript E2E

---

## Quick Start (Development)

### Backend
```bash
cd backend
cp .env.example .env      # fill in required values
npm install
npm run prisma:generate
npm run prisma:push
npm run dev               # http://localhost:4000
```

### Frontend
```bash
cd frontend
cp .env.example .env      # set VITE_API_URL=http://localhost:4000
npm install
npm run dev               # http://localhost:3000
```

### Administración (resolving markets)
There is no separate admin app: the two multisig signer wallets see an
**Administración** tab inside the web app. Each wallet unlocks it with its own
password + authenticator code, which you register on the server once per wallet:
```bash
cd backend
npm run configurar-admin  # asks for the wallet, a password, and shows the authenticator QR
```
One wallet proposes a market's result and the other confirms it (the market is
resolved at once and the keeper pays the winners) or rejects it. Both sign with
Phantom; the server holds no admin key.

---

## Production Deployment

For complete deployment instructions, see [DEPLOYMENT.md](DEPLOYMENT.md).

**Quick start:**

```bash
# 1. Configure environment
cp .env.example .env
nano .env              # fill in all required values

# 2. Validate configuration
./scripts/validate-env.sh

# 3. Obtain TLS certificates (first deploy only)
chmod +x nginx/init-certs.sh
DOMAIN=yourdomain.com EMAIL=admin@yourdomain.com ./nginx/init-certs.sh

# 4. Deploy
chmod +x scripts/*.sh
./scripts/deploy.sh up
```

Services: nginx (443/80) → frontend (3000) + backend (4000) + postgres (internal) + redis (internal)

**Useful commands:**
```bash
./scripts/deploy.sh logs       # Watch logs
./scripts/deploy.sh restart    # Restart all services
./scripts/deploy.sh status     # Show service health
docker compose down            # Stop all services
```
Migrations run automatically via the `migrate` service before backend starts.

### 4 — Renew TLS (add to cron)

```bash
0 12 * * * cd /opt/lynx && docker compose run --rm certbot certbot renew --quiet && docker compose exec nginx nginx -s reload
```

---

## Smart Contract

See `cripto/CRYPTO_GUIDE.md` for full deployment and instruction documentation.

The Anchor program is deployed at:
- **Devnet:** `CiKuW8r71WnTLkGAKvFyYhtV2UhuJ4j8swDPDc8PEXvu`
- **Mainnet:** _Set `PROGRAM_ID` in environment after production deploy_

---

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `POSTGRES_PASSWORD` | ✅ | PostgreSQL password |
| `JWT_SECRET` | ✅ | 64+ char hex (access tokens) |
| `REFRESH_SECRET` | ✅ | 64+ char hex (refresh tokens, different from JWT_SECRET) |
| `CORS_ORIGIN` | ✅ | Production domain, e.g. `https://lynxmarket.io` |
| `APP_URL` | ✅ | Same as CORS_ORIGIN (used for email links and HTTPS redirect) |
| `ADMIN_WALLETS` | ✅ | Comma-separated admin Solana wallet addresses |
| `ADMIN_API_TOKEN` | ✅ | Secret for backend admin scripts |
| `TREASURY_WALLET` | ✅ | Solana public key of the protocol treasury |
| `TREASURY_SECRET_KEY` | ✅ | Base58 secret key of treasury (server-only) |
| `MANAGED_WALLET_SEED` | ✅ | Seed for managed wallet derivation |
| `RESEND_API_KEY` | ✅* | Resend API key for email (verification + password reset) |
| `SENTRY_DSN` | Optional | Sentry DSN for backend error tracking |
| `VITE_SENTRY_DSN` | Optional | Sentry DSN for frontend error tracking |

See `.env.example` for the full reference.

---

## Services

### Email (Resend)
Sign up at [resend.com](https://resend.com). Set `RESEND_API_KEY`, `EMAIL_FROM`, and `APP_URL`.

### Error Monitoring (Sentry)
Create two projects at [sentry.io](https://sentry.io) (Node.js + React). Set `SENTRY_DSN` and `VITE_SENTRY_DSN`.

### Administración
Market results are decided inside the web app by the two multisig wallets (see
"Administración" above). Register each wallet's password + authenticator with
`npm run configurar-admin` in `backend/`; the server never holds an admin key.

---

## Security

| Control | Status |
|---------|--------|
| JWT access tokens (15 min) + refresh rotation | ✅ |
| Wallet signature verification (Ed25519) | ✅ |
| Helmet.js: CSP, HSTS, X-Frame-Options | ✅ |
| Rate limiting: auth (10/15min), trading (60/min) | ✅ |
| Zod validation on every endpoint | ✅ |
| bcrypt password hashing (10 rounds) | ✅ |
| On-chain deposit verification | ✅ |
| Market resolution: 2-of-2 multisig signatures (Phantom) + per-wallet password and TOTP | ✅ |
| All Anchor math uses checked arithmetic | ✅ |
| HTTPS TLS 1.2+, OCSP stapling, HSTS preload | ✅ |

---

## License

Apache 2.0
