# Customer Manager (web)

React UI + Express API to manage Kong routing customers stored in MongoDB
(`gateway-routing.customers`). Documents match the shape expected by
`scripts/sync-kong-config.py`.

## Setup

Copy `.env.example` → `.env` and set login credentials. Mongo settings fall back
to the repo-root `.env` (`MONGO_URI`, `MONGO_DB`).

```bash
cd web
cp .env.example .env   # edit AUTH_USERNAME / AUTH_PASSWORD
npm install
npm run dev
```

- UI: http://localhost:5173 (login required)
- API: http://localhost:3001

## API

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/login` | `{ username, password }` → `{ token }` |
| GET | `/api/me` | Current session (Bearer token) |
| GET | `/api/customers` | List all customers |
| GET | `/api/customers/:id` | Get one customer |
| POST | `/api/customers` | Create customer |
| PUT | `/api/customers/:id` | Replace customer |
| PATCH | `/api/customers/:id/enabled` | Toggle enabled |
| DELETE | `/api/customers/:id` | Delete customer |

Customer routes require `Authorization: Bearer <token>`.

After changing customers, Kong picks them up on the next
`sync-kong-config.py` / CronJob run.
