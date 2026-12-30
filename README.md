# SFH Nexus

Production-oriented Express 5 and PostgreSQL REST API for Surya Food Hub.

## Setup

1. Copy `.env.example` to `.env` and configure the local PostgreSQL settings (or `DATABASE_URL`) and JWT secrets.
2. Create the PostgreSQL database.
3. Run `npm install`.
4. Start with `npm run dev` or `npm start`; the server applies pending database migrations before listening.

For browser push subscriptions, configure `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`,
and `VAPID_SUBJECT`. Generate a separate 32-byte encryption key for `PUSH_ENCRYPTION_KEY`:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Keep `PUSH_ENCRYPTION_KEY` stable after subscriptions are stored; changing it makes their
encrypted endpoint and authentication secrets unreadable.

## Location and geocoding configuration

Configure these variables when location detection is enabled:

- `GEOCODING_PROVIDER=nominatim` (default) or `google`
- `GOOGLE_GEOCODING_API_KEY=<Google Maps Geocoding API key>` when using Google
- `GEOCODING_USER_AGENT=SuryaFoodHub/1.0` for the Nominatim provider

Reverse-geocoding failures are non-blocking; customers can still enter a manual address.

For cross-origin frontend requests, set `CORS_ORIGINS` to a comma-separated list of allowed
origins, or set `FRONTEND_URL` for a single frontend origin. Set these in the API service's
environment (for example, Render's service settings); a local `.env` file is not deployed
automatically. Credentialed requests are enabled for configured origins.

Unresolved stock and production alerts are also pushed again once per hour while the recipient
has an active push subscription. Repeats reuse the existing in-app notification and mark it unread
again; resolving the alert stops further reminders.

The migration ledger and guard allow exactly the 31 approved application tables and never use `sequelize.sync()`.

## Commands

- `npm start` - start the API
- `npm run dev` - start with nodemon
- `npm run db:migrate` - manually apply pending migrations with table-count validation
- `npm run db:status` - show migration and table status
- `npm run seed:admin` - create an active Admin account from `ADMIN_FIRST_NAME`, `ADMIN_LAST_NAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` environment variables, and assign missing `SFH-ADM-NNN` employee IDs to existing Admins (password must be at least 8 characters)
- `npm test` - run tests

See [API_ENDPOINTS.md](API_ENDPOINTS.md) for the endpoint list and [database-schema-review.md](database-schema-review.md) for the approved schema.

## Logging

The backend writes structured, timestamped JSON logs to `logs/`, rotating files daily:

- `application-YYYY-MM-DD.log` - application events
- `error-YYYY-MM-DD.log` - application and API exceptions
- `api-access-YYYY-MM-DD.log` - request method, endpoint, status, duration, IP, and request ID
- `api-error-YYYY-MM-DD.log` - failed requests and exception details
- `database-YYYY-MM-DD.log` - database and transaction errors

Set `LOG_LEVEL` (`error`, `warn`, `info`, or `debug`), `LOG_RETENTION_DAYS` (1–365),
`LOG_MAX_SIZE` (for example `20m`), and optionally `LOG_DIRECTORY` in `.env`.
`DB_LOGGING=true` enables query timing metadata without logging SQL or parameter values.
Request payloads are logged only for failed requests, with credentials and personal fields redacted;
authorization headers and successful response bodies are never logged.

View current logs in the project’s `logs/` directory. Rotation removes files older than the configured
retention period automatically. Keep this directory private; it is excluded from version control.
