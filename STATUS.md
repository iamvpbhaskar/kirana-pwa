# Kirana Khata readiness

## Verified locally

- [x] Eight tests passed, including temporary MongoDB isolation, retry safety, switch/logout, pre-login language persistence and CORS with two allowed origins and one unlisted origin.
- [x] Hosted build accepted a test HTTPS origin and rejected missing or localhost configuration. Only the public API URL is added to the static files.
- [x] Three localized email payloads passed a simulated Apps Script test. Wrong secrets were rejected. No real mail was sent.

## Developer support verification

- [x] Local admin page and script served successfully. The running API returned 401 without a key, 200 for authenticated overview and shops, and 204 for the admin preflight. The hosted build includes both dashboard files. The worker bypasses the dashboard and admin API.
- [x] A temporary MongoDB replica set verified wrong/missing keys, bearer-token rejection, reason requirements, phone migration, duplicate-email rollback, retained counts, old-session revocation, disable/re-enable, audit identity, and customer field exclusion. Recovery tests used simulated email delivery for both shop and admin flows and verified fallback for missing addresses.
- [x] Browser storage tests verified that the same shop retains its queued entries after a phone move and a new owner of the old number sees none.
- [ ] After HTTPS deployment open /admin.html in a trusted browser. Verify sign-in, reload within 15 minutes, the expiry prompt, search, the three tabs, mandatory reasons and sign-out. Test phone recovery with a disposable shop. Confirm the audit actor and verify real mail reaches that shop's separate inbox. A stolen phone offline cannot be remotely wiped.

## Next immediate action

- [ ] Follow [deployment instructions](README.md#deploy). Deploy Render first, then the frontend with its public API URL, and allow the final frontend origin on Render. No public URL has been verified yet.

## Post-deploy mobile checklist

Use a test shop and an inbox you control. Use a fresh browser profile or reload after the updated worker activates.

1. [ ] Open the shared HTTPS link on Android Chrome. Before login, try **Hinglish**, **Hindi**, **English** in the header and Account. Refresh and verify the same selection, translated forms and no technical settings.
2. [ ] Choose **Register Shop**. Enter shop name, unique ten-digit phone, email and four-digit PIN. Confirm your shop title and empty list. Refresh to verify login persists.
3. [ ] Use the browser menu to install the app. Open from the home screen, log in if prompted and verify the icon, standalone launch and shop name. Keep it online for the first load.
4. [ ] Tap voice, grant microphone permission and say "do sau rupaye udhaar". Verify UDHAAR / Credit and 200 before saving with a test customer phone. Repeat "pachaas rupaye jama" for JAMA / Payment and 50 on the same customer. Expect a balance of 150. Recognition stays hi-IN in all UI languages.
5. [ ] Turn on Airplane Mode. Add a manual credit of 25 to that customer. Check the local confirmation, reload offline and verify 175 with three entries. Voice recognition may need a connection.
6. [ ] Reconnect with the app open. Allow a cold start and a retry. Sign in from a second browser and confirm the server shows 175 and exactly three entries. Reload twice and verify no duplicates.
7. [ ] Use **Account > Switch Shop / Logout**. Confirm the ledger disappears. Register a different test shop and check the same customer phone cannot reveal the first shop's history.
8. [ ] Log out. Select **Login > Forgot PIN** for the first shop. Request an email, check inbox/spam, open the link and set a new PIN within 20 minutes. Verify the old PIN and reused link fail, then log in with the new PIN and confirm 175.
