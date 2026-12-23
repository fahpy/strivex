# STRIVEX storefront

A single Node.js process serves the customer storefront, form/API endpoints and protected admin CMS. SQLite is initialized locally by the app. No separate frontend build or database server is needed.

## Folder structure

```text
strivex\
|-- .env.example
|-- .gitignore
|-- package.json
|-- package-lock.json
|-- README.md
|-- server.js
|-- src\                  Focused config, database, auth, validation, mail and route modules.
|-- test\                  Node's built-in security and auth integration tests.
|-- public\
|   |-- app.js
|   `-- style.css
|-- uploads\              Created automatically; product photos live here.
`-- strivex.db            Created by the database initialization command.
```

## Zero-Experience Launch Checklist (Windows PowerShell)

Use Node.js 22.13 or newer. The launch uses one app process for the complete website and admin dashboard.

1. Open PowerShell and enter the project folder:

   ```powershell
   cd "$HOME\Desktop\PLAYGROUND\strivex"
   ```

2. Install the project dependencies:

   ```powershell
   npm install
   ```

3. Optional but recommended: create the local environment file and set an admin password before initializing the database:

   ```powershell
   Copy-Item .env.example .env
   notepad .env
   ```

   Set `ADMIN_PASS` to a unique password of at least 16 characters. Keep `.env` private. If you leave it blank for local testing, the database initializer generates a random admin password and prints it once; save it.

4. Initialize the database and starter catalog:

   ```powershell
   npm run db:init
   ```

5. Start the website (keep this PowerShell window open):

   ```powershell
   npm start
   ```

6. Open a second PowerShell window and open the storefront:

   ```powershell
   Start-Process "http://localhost:3000"
   ```

   Admin dashboard: `http://localhost:3000/admin`

The database and starter products are created on the first initialization. Running `npm run db:init` again does not erase existing content.

Without a `.env` file, development mode binds to `127.0.0.1`; a new local admin account receives a random password printed once at startup. Production requires `NODE_ENV=production`, an HTTPS `SITE_URL`, and an `ADMIN_PASS` of at least 16 characters. Production binds to all interfaces unless `HOST` is explicitly set. `TRUST_PROXY` defaults to false; set it only to the exact proxy IP/CIDR or Express preset that matches your network, and configure that proxy to overwrite forwarded-IP headers. Keep the app behind the HTTPS reverse proxy described below.

`DB_PATH` and `UPLOAD_DIR` optionally select absolute paths for the SQLite database and uploaded media; the defaults are `strivex.db` and `uploads\` in the project folder. Use separate persistent paths for production and temporary paths for tests. SQLite is configured for foreign keys, WAL journaling, and a 5-second busy timeout. `npm run db:init` initializes/seeds the selected database without overwriting existing catalog or inbox data.

`GET /health` checks database availability and returns a minimal status with an `X-Request-Id` response header. The server logs structured errors with that request ID and closes the HTTP server and SQLite connection on `SIGINT` or `SIGTERM`.

## Google Authenticator setup

1. Open `http://localhost:3000/admin`.
2. Sign in with `ADMIN_USER` (default `admin`) and the password saved during setup.
3. On the first successful password sign-in, scan the displayed QR code in Google Authenticator (tap **+**, then **Scan a QR code**). If scanning is unavailable, enter the displayed secret manually.
4. Enter the current six-digit code from the app and submit it.
5. Save all displayed one-time backup codes somewhere private. They are shown only during setup. Each backup code works once.
6. You are redirected into the admin dashboard. Later sign-ins require both the password and a current authenticator or unused backup code. Use **Back to password login** on the authenticator screen to cancel the pending 2FA step and return to password sign-in.

Authenticator codes are time-based. Set the phone clock to automatic if a code is rejected.

Admin password and 2FA submissions are limited to one attempt per minute per client IP, tracked in the SQLite database. A blocked request responds with HTTP 429 and a `Retry-After` header. The password and 2FA steps have separate limits, so the first authenticator code can be entered immediately after the password. In production, configure the HTTPS reverse proxy to set a trustworthy client IP and overwrite untrusted forwarded-IP headers; otherwise IP-based limits may not identify clients correctly. A proxy/CDN firewall adds protection against attacks distributed across many IP addresses.

### Credential exposure and authenticator rotation

Treat credentials and authentication state from any database copy shared outside the trusted operations team as exposed. Remove the exposed copy from public/shared locations and rotate any credentials that may have been disclosed.

1. Sign in to `/admin`; change the admin password and sign in again.
2. In the dashboard, use **Rotate authenticator** and re-enter the current password plus the current authenticator or unused backup code.
3. This resets the TOTP secret and backup-code hashes and revokes every admin session. Sign in again, enroll the newly displayed authenticator key, and save the newly issued one-time backup codes. Revoke the old authenticator entry and destroy old backup-code copies.
4. If you need a newly seeded database instead of retaining existing content, stop the app and point `DB_PATH` and `UPLOAD_DIR` in `.env` at new, empty paths. Run `npm run db:init`, then `npm start`. This creates the default admin and sample catalog in the new database; it does not migrate the old catalog, inbox or uploads. Keep any retained old database offline and access-controlled, and do not commit it.

The project ignores `.env`, all `strivex.db*` files (including WAL/journal sidecars), and files under `uploads\`. Ignoring files does not remove copies already tracked by a Git repository; verify repository history and rotate credentials if any such copy was committed.

Run the auth and security integration suite with `node --test`. It exercises unauthenticated admin/IDOR rejection, Origin/Fetch-Site/CSRF checks, first-time TOTP enrollment, one-time backup use, authenticator rotation, submission idempotency, upload magic-byte rejection, CSV formula escaping, and `/health`.

Other admin POST actions are limited to 120 requests per IP per 15 minutes. Public request forms include a one-use submission token so browser resubmits do not create duplicate leads or send duplicate notifications. The app adds this token column and index to existing SQLite databases at startup without dropping existing inbox data.

## Configure notification email

Edit `.env` and set `NOTIFY_EMAIL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `SMTP_FROM` using the values supplied by your email provider. Restart `npm start` after editing. Without SMTP configuration, form submissions are still saved in the admin inbox and the terminal logs that email was not sent; it does not print the customer's message or contact details. Test delivery before relying on notifications.

## Admin CMS

From `/admin`, manage products and product photos, categories, header/footer navigation, custom content pages, orders and inquiries. The dashboard also includes lead status updates and email replies, CSV export, low-stock alerts, audit history, password change and unused-media cleanup. Forms are stored in the local SQLite database. Product and page changes are reflected in the storefront immediately.

The public order form captures orders and quote requests for follow-up; this starter does not take card payments or calculate shipping/tax at checkout.

## Before publishing

- Set `NODE_ENV=production` and `SITE_URL` to the final public HTTPS URL in `.env`.
- Set a unique `ADMIN_PASS` of at least 16 characters in the production environment before starting the server. Do not publish `.env`.
- Put the Node app behind a maintained HTTPS reverse proxy and allow only the public web ports.
- Configure and test SMTP, use a durable backup for `strivex.db` and `uploads\`, and verify restore before launch.
- Use a persistent disk: this app stores its SQLite database and uploads locally.
- Run `npm audit` and review dependency updates before deployment.

The server enables Helmet headers, production secure cookies, rate limits, CSRF checks, parameterized SQLite statements, scrypt password hashes, TOTP 2FA, server-side form validation, and image size/type checks. Keep Node.js and dependencies patched and restrict access to the server, database, uploads and environment file.
