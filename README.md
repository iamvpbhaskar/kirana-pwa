# Kirana Khata

Each shop uses its own ledger in the shared MongoDB database `kirana_khata`. Shop phone and normalized email are each unique. Customers are unique per shop phone and customer phone. The server uses the signed session for ownership and stores bcrypt PIN hashes.

## Shop onboarding

Open the shared HTTPS link and choose **Register Shop**. Enter the shop name, ten-digit contact phone, email, four-digit PIN and preferred language. For **Login**, use the registered email and PIN only. Login restores the shop’s language. Settings shows the contact number and lets you change language or log out. Offline language changes sync when you reconnect.

The API ignores any phone supplied at login. Five failed PIN attempts lock the account for 15 minutes. Legacy accounts with no email need a verified, unique email added through Admin before signing in. The default recovery address cannot identify a shop.

## Local checks

Use Node 22 or later. Run from the project root in PowerShell. Keep an existing `.env` intact.

```powershell
if (!(Test-Path kirana-api/.env)) { Copy-Item kirana-api/.env.example kirana-api/.env }
npm.cmd --prefix kirana-api ci
npm.cmd --prefix kirana-api test
npm.cmd --prefix kirana-api start
```

Configure MongoDB, the session secret and the local frontend origin before starting. In a second terminal run `python -m http.server 8080 --bind 127.0.0.1 --directory frontend`. Open [the local app](http://localhost:8080/). Localhost uses port 3000 silently. The shopkeeper page has no developer controls. Use Atlas or a MongoDB replica set because entry writes and account migrations use transactions.

The two-shop integration test runs a temporary local database when `mongod` is on PATH. It skips otherwise. Browser tests simulate DOM and storage. See [STATUS.md](STATUS.md) for real-device checks.

## Private shop support

Open [the developer dashboard](http://localhost:8080/admin.html) directly. On the hosted site use the same /admin.html path over HTTPS. If an older cached app opens, refresh the shop homepage once online to activate the new worker, then reopen the dashboard.

- Configure ADMIN_API_KEY only in kirana-api/.env or Render, then restart the API. Use ADMIN_EMAIL=iamved99@gmail.com. With a blank key or a different developer identity the admin API stays locked. The email labels the actor, while the key authenticates access.
- Enter the key once on a trusted device. The browser clears the field and exchanges the key for a fixed 15-minute session. Reload keeps the session. Sign out revokes it immediately. Browsers that block the secure cross-site cookie use a short-lived session token in tab storage. Scripts can still send x-admin-key. Never put keys in URLs, Git, Vercel or shop configuration.
- Search shops by account name, phone or email. The dashboard returns only shop metadata and total customer and entry counts. The admin key cannot authorize shop ledger requests. Each shop uses its own registered email. SHOPKEEPER_DEFAULT_EMAIL is only a missing-address fallback, separate from the developer identity.
- Verify the owner independently before changing contact details. A recovery inbox can reset the shop PIN. For a stolen phone, disable the shop first, verify the replacement number, edit the account, re-enable it and send a reset email. Never put personal details, PINs, keys or codes in a reason. Reset is email-only. A failed delivery still revokes prior sessions once the reset request commits.
- Phone changes move only the tenant key on customers. Account changes, session revocation and the audit entry commit together. Conflicting phone/email or an audit write failure rolls back the transaction. Disable blocks login and sync. Existing tokens stop working at the API immediately. An offline device can still display previously cached data until it reconnects. This is not remote device wiping.
- Error Logs shows up to 50 recent sanitized failures. The error card covers 24 hours. Audit Trail shows the latest 50 recorded operations including directory and overview reads. The adminLogs collection stores operation labels, timestamps, shop IDs when available, HTTP error status or the audit actor, reason and changed field names. No request dumps or ledger records are included.
- For verification run `npm.cmd --prefix kirana-api test` with mongod on PATH. Test actual delivery with a separate test shop and check its inbox, not the developer mailbox.

## Deploy

### 1. Push source

Create an empty GitHub repository. In this downloaded folder, run these commands once. Use a project-specific Git repository, even if a parent directory already belongs to another repository.

```powershell
git init -b main
git add -- .gitignore README.md STATUS.md architecture.md docs/google-apps-script-email.js frontend kirana-api/.env.example kirana-api/package.json kirana-api/package-lock.json kirana-api/render.yaml kirana-api/server.js kirana-api/admin.js kirana-api/test
git diff --cached --name-only
git commit -m "Prepare multilingual Kirana Khata for HTTPS deployment"
git remote add origin (Read-Host "Empty GitHub repository HTTPS URL")
git push -u origin main
```

Only the example environment file belongs in Git. Never upload secrets, local logs, or the workspace directory.

### 2. Render API

Connect the repository in [Render Blueprints](https://render.com/docs/blueprint-spec) and specify `kirana-api/render.yaml` as the Blueprint path. Apply the Blueprint. It selects a free Node web service, root `kirana-api`, build `npm ci`, start `node server.js` and health path `/api/health`. Configure Atlas network access for the service's outbound addresses and a database user with access to the existing database.

| Render setting | Value |
| --- | --- |
| MONGODB_URI | Private Atlas connection string targeting kirana_khata |
| SESSION_SECRET | Supply a private random value of at least 32 bytes in Render. Keep stable between deploys. |
| FRONTEND_ORIGIN | Initially http://localhost:8080. After frontend deployment add the exact public origin separated by a comma, e.g. http://localhost:8080,https://your-project.vercel.app. No paths or wildcards. |
| ADMIN_SESSION_SECRET | Optional separate random secret of at least 32 bytes. The default signing key derives from SESSION_SECRET and the admin key. |
| SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM | Optional SMTP configuration for hosts allowing outbound mail. Use a bare sender email address and port 465 or 587. |
| RESET_WEBHOOK_URL | Apps Script HTTPS web app URL ending in /exec |
| RESET_WEBHOOK_SECRET | Separate random secret shared only with Apps Script |
| ADMIN_EMAIL | iamved99@gmail.com is the sole developer identity and audit actor. This does not grant shop access. |
| ADMIN_API_KEY | Set a separate randomly generated secret in Render. Use a password manager to generate at least 32 random bytes. Never reuse SESSION_SECRET. |
| SHOPKEEPER_DEFAULT_EMAIL | iamved99@gmail.com for testing legacy accounts missing email only. Use a controlled recovery inbox or unset for real shops. |

[Render Free](https://render.com/docs/free) blocks outbound SMTP on 465 and 587. Leave all SMTP variables empty there and configure the two Apps Script settings below. On hosts with outbound SMTP use Node 22+ and configure all five SMTP variables. Any nonempty SMTP setting selects SMTP exclusively. All mail and admin credentials belong on the API server only.

Copy the actual public service origin from Render. Free services may take time to wake. Test health before continuing.

### 3. HTTPS frontend

Use [Vercel CLI](https://vercel.com/docs/cli/deploy) from the project root. Select a new project rooted at the current frontend directory, framework Other. Use the default settings from [vercel.json](frontend/vercel.json). For automatic Git deployments connect the GitHub repository to Vercel, set the project root to `frontend`, production branch to `main`, and set the same public RENDER_API_URL in the Vercel project's build environment. Enable automatic deploys from `main` in Render. Redeploy after changing it.

```powershell
$renderApi = (Read-Host "Public Render HTTPS origin").TrimEnd('/')
Invoke-RestMethod "$renderApi/api/health"
vercel.cmd login
vercel.cmd --cwd frontend --prod --build-env "RENDER_API_URL=$renderApi"
```

Use only the stable public frontend origin in Render's FRONTEND_ORIGIN, alongside localhost if needed. Save and redeploy the API. Use the public frontend link for invites. Test the login preflight from PowerShell.

```powershell
$shopOrigin = (Read-Host "Public frontend HTTPS origin").TrimEnd('/')
$headers = @{Origin=$shopOrigin; 'Access-Control-Request-Method'='POST'; 'Access-Control-Request-Headers'='content-type,authorization'}
$response = Invoke-WebRequest -UseBasicParsing -Method Options -Uri "$renderApi/api/auth/login" -Headers $headers
$response.StatusCode
$response.Headers['Access-Control-Allow-Origin']
```

Expect 204 and the exact frontend origin. [Vercel Hobby](https://vercel.com/pricing) is for personal, non-commercial use. For business use choose an eligible plan or a static host such as [Render Static Sites](https://render.com/docs/static-sites). Use root `frontend`, build `node build.cjs`, publish directory `dist` and the same public RENDER_API_URL. Mirror the cache headers from vercel.json on other hosts.

The hosted build fails without an HTTPS API origin. It publishes only the static assets and generated public config. The service worker skips API requests. Bump its cache version when changing shell assets. Styles are bundled locally. To rebuild after adding Tailwind classes run `npm.cmd exec --yes --package=tailwindcss@3.4.19 -- tailwindcss --content ./frontend/index.html -o ./frontend/app.css --minify`.

## Email PIN reset

1. In [Apps Script](https://developers.google.com/apps-script/guides/web), create a project and paste [the email helper](docs/google-apps-script-email.js). Set Script Property RESET_WEBHOOK_SECRET to the same private value as Render.
2. Select Deploy > New deployment > Web app. Set **Execute as: Me** and **Who has access: Anyone**. Authorize MailApp. Copy the /exec URL into Render RESET_WEBHOOK_URL. Publish a new version after script edits.
3. On an SMTP-capable host you can skip steps 1 and 2. Port 465 uses implicit TLS and port 587 requires STARTTLS. Both require AUTH LOGIN.
4. Use a test shop with an inbox you control. Log out, select Login > Forgot PIN and enter the registered email. The response stays generic even when delivery fails. Check admin Error Logs for email.unconfigured or email.delivery.
5. Open the link from the inbox or spam folder within 20 minutes. Enter and confirm a four-digit PIN. Verify that the old PIN, previous sessions and reused link fail. Sign in with the new PIN. Only a SHA-256 digest of the token is stored.
6. Test Admin > Reset PIN by email. For legacy shops without email, only admin recovery uses the configured fallback. Redeploy the updated Apps Script helper before testing links on Render Free.

## Offline behavior

Sessions last seven days. Logout clears the active view. The browser retains per-shop caches and pending entries keyed by API origin and stable shop ID. Pre-upgrade phone-only queues remain accessible to their existing session. Sync them before signing out. This is local storage, so use separate browser profiles for mutually untrusted operators. Keep the app open after reconnecting. Retries run on login, startup, reconnect and every 30 seconds. Stable entry IDs prevent duplicate charges. Do not clear browser data while offline entries are outstanding.
