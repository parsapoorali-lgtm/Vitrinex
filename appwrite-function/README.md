# Secure manager authentication migration

This source updates the existing Appwrite Function without changing its ID or database tables.

## Required Function environment variable

Add this server-side environment variable in Appwrite Console:

- `VITRINEX_ADMIN_EMAIL`: the exact email address used by the primary manager account.

Do not put this value in browser code or commit it to GitHub. Keep the existing database/table environment variables and function scopes.

## Deploy

Deploy `appwrite-function/src/main.js` as the entrypoint of the existing function (ID: `6b298ed80014ee67295f`).

The function keeps `GET /health` and `POST /db-check`. `POST /me` validates the Appwrite user JWT and reports `isManager: true` only when the authenticated account's email exactly matches `VITRINEX_ADMIN_EMAIL` and Appwrite reports that email as verified.

## Manager migration

1. Merge the pull request after reviewing it.
2. Deploy the function source and set `VITRINEX_ADMIN_EMAIL` in Appwrite.
3. Open the website and sign in with the existing manager username `parsa` and its current password.
4. The site asks for the manager's real email. It creates/signs into the Appwrite account and sends an email verification link.
5. Open the verification link, return to the website, and sign in again as `parsa`.
6. The site checks the manager role through the function. Existing local account/workspace records are not deleted.

The manager email is stored only in that browser's local storage to map the existing username to the Appwrite login. The password is never stored by this migration code or sent to ChatGPT.

## Important scope

This change establishes verified manager identity only. It does not yet add database CRUD, server-side store ownership checks, payments, or online order processing. Do not treat browser-local manager data as server-authoritative until those backend routes are implemented.
