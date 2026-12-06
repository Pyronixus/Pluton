# Authentication: first-run setup, migration and recovery

## What changed
Pluton no longer has a default password (`123456` is gone). `GET /auth/status` now returns only `{ "setupRequired": boolean }`.
Passwords set through Pluton must have **at least 8 characters**.

## New installs
1. Start Pluton. The log shows a **one-time setup token** (also saved as `<DATA_DIR>/setup-token`, requested with mode 0600 on POSIX systems):
   ```
   [security] First-run setup required. Open Pluton and enter this setup token to choose your password:
   [security]   <token>
   ```
   Docker: `docker compose logs pluton` or `cat /data/setup-token` inside the container/volume.
2. Open the app, enter the token and choose a password. The token file is deleted. Setup attempts are rate-limited like logins.
3. Alternative: set `PLUTON_PASSWORD`; no setup step is needed and that value is the login password.

## Existing installs (upgrade) — nothing breaks if you already chose a password
| Your install | After upgrading |
|---|---|
| Password already changed (`auth.userPasswordHash` or `auth.passwordHash` set in `data/settings.json`) | Unchanged: same password, same sessions |
| `PLUTON_PASSWORD` set | Unchanged: it is the login password. `123456` no longer works |
| Still on the old default `123456` | `123456` stops working. The first start prints a setup token; use it to choose a password. **All existing sessions are signed out once** (JWT secret rotated), so nobody keeps a session opened with the old default |

No file is deleted or rewritten except the JWT secret in that last case (`settings.json.bak` keeps the previous copy).

## Recovery (forgotten password)
Pick one:
- Set `PLUTON_PASSWORD=<new password>` and restart: it works as a login password immediately (remove it afterwards if you prefer a stored password).
- Edit `data/settings.json`, set both `auth.userPasswordHash` and `auth.passwordHash` to `""` (and unset `PLUTON_PASSWORD`), restart: setup is required again with a fresh token in the log.
- Set a hand-made scrypt hash in `auth.passwordHash` (format `scrypt$<saltHex>$<hashHex>`): always accepted as a recovery password.

## Security notes
- `/auth/status` reveals no account state. `/auth/me` returns only `{ authenticated }`.
- The setup token is compared in constant time; failed attempts do not consume it; a stale token file is removed on any boot where setup is not required.
- On Windows, POSIX file mode bits are not an equivalent to NTFS access control. Restrict access to `DATA_DIR` with Windows ACLs; the unit test that checks mode 0600 is Unix-specific.
- Not changed in this step: JWT lifetime (30 days) and lack of per-session revocation (planned for the reliability/security step).
