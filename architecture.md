# Khushi Kirana Store - Full PWA Architecture (100% Free Tier)

- **Frontend (`frontend/`)**:
  - `index.html` — Mobile-first Hinglish PWA with instant search, date filter, voice input (`hi-IN`), customer ledger modal, and shopkeeper auth modal.
  - `manifest.json` — Installable PWA manifest.
  - `sw.js` — Offline caching service worker.
- **Backend (`kirana-api/`)**:
  - `server.js` — Node.js + Express + MongoDB Atlas (M0 Free) API with bcrypt-hashed PIN auth, forgot-PIN webhook, and phone-keyed customer ledger.
  - `package.json` & `.env.example` — Ready to run locally or deploy on free tier.
- **Free Email Helper (`docs/`)**:
  - `google-apps-script-email.js` — Free `MailApp.sendEmail` webhook for `iamved99@gmail.com` forgot-PIN notifications.
