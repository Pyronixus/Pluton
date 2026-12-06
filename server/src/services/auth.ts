import { scrypt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import jwt from 'jsonwebtoken';
import { getSettings, updateSettings } from './settings.js';
import { config } from '../config.js';

const scryptAsync = promisify(scrypt);
const KEYLEN = 64;

/** Minimum length for any password set through Pluton (setup and change). */
export const MIN_PASSWORD_LEN = 8;

/** Timing-safe string comparison (for the plaintext recovery password and the setup token). */
function safeEqualStr(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** scrypt$<saltHex>$<hashHex> */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = (await scryptAsync(password, salt, KEYLEN)) as Buffer;
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  const derived = (await scryptAsync(password, salt, KEYLEN)) as Buffer;
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

/**
 * There is NO default password. Until a login password exists, the instance is in
 * "setup required" state and the only way in is the one-time setup token printed to the
 * server log (and stored in `<data>/setup-token`). Setting PLUTON_PASSWORD (or a
 * hand-edited `auth.passwordHash`) counts as configured: no setup step is needed.
 */
export async function isSetupRequired(): Promise<boolean> {
  const s = await getSettings();
  return !s.auth.userPasswordHash && !s.auth.passwordHash && !config.initialPassword;
}

export function setupTokenPath(): string {
  return path.join(config.dataDir, 'setup-token');
}

/**
 * Boot-time security init. When setup is required, make sure a setup token exists.
 * The first time (no token file yet) all existing sessions are invalidated by rotating
 * the JWT secret: installs that ran on the old default password must not keep sessions
 * opened with it. When setup is NOT required, a stale token file is removed.
 */
export async function initAuth(): Promise<void> {
  const file = setupTokenPath();
  if (!(await isSetupRequired())) {
    await fs.rm(file, { force: true });
    return;
  }
  let token = '';
  try {
    token = (await fs.readFile(file, 'utf8')).trim();
  } catch {
    /* none yet */
  }
  if (!token) {
    token = randomBytes(24).toString('base64url');
    await fs.mkdir(config.dataDir, { recursive: true });
    await fs.writeFile(file, token + '\n', { mode: 0o600 });
    await updateSettings((d) => {
      d.auth.jwtSecret = randomBytes(48).toString('hex');
    });
  }
  console.log(
    `[security] First-run setup required. Open Pluton and enter this setup token to choose your password:\n` +
      `[security]   ${token}\n` +
      `[security] (also stored in ${file}; it is deleted once the password is set)`,
  );
}

export class AuthError extends Error {
  constructor(public code: 'setup-not-required' | 'invalid-token' | 'weak-password' | 'bad-current', message: string) {
    super(message);
  }
}

export function validateNewPassword(password: string): void {
  if (password.length < MIN_PASSWORD_LEN) {
    throw new AuthError('weak-password', `Password must be at least ${MIN_PASSWORD_LEN} characters`);
  }
}

/** Store a new user password. */
export async function setUserPassword(password: string): Promise<void> {
  validateNewPassword(password);
  const hash = await hashPassword(password);
  await updateSettings((d) => {
    d.auth.userPasswordHash = hash;
  });
}

/** First-run setup: needs the one-time token. Consumes the token on success. */
export async function completeSetup(token: string, password: string): Promise<void> {
  if (!(await isSetupRequired())) throw new AuthError('setup-not-required', 'Setup already completed');
  let expected = '';
  try {
    expected = (await fs.readFile(setupTokenPath(), 'utf8')).trim();
  } catch {
    /* missing token file → nobody can complete setup until a restart regenerates it */
  }
  if (!expected || !safeEqualStr(token.trim(), expected)) throw new AuthError('invalid-token', 'Invalid setup token');
  await setUserPassword(password);
  await fs.rm(setupTokenPath(), { force: true });
}

/**
 * Check a login password. Accepted:
 *  1) The user password (userPasswordHash).
 *  2) The recovery override: auth.passwordHash (hash, edited by hand) or the
 *     PLUTON_PASSWORD env var (plaintext) — always accepted.
 */
export async function checkPassword(password: string): Promise<boolean> {
  const s = await getSettings();
  if (s.auth.userPasswordHash && (await verifyPassword(password, s.auth.userPasswordHash))) return true;
  if (s.auth.passwordHash && (await verifyPassword(password, s.auth.passwordHash))) return true;
  if (config.initialPassword && safeEqualStr(password, config.initialPassword)) return true;
  return false;
}

/** Change password: verify the current one, then store the new one. */
export async function changePassword(current: string, next: string): Promise<void> {
  if (!(await checkPassword(current))) throw new AuthError('bad-current', 'Current password is incorrect');
  await setUserPassword(next);
}

const TOKEN_TTL = '30d';

export async function issueToken(): Promise<string> {
  const s = await getSettings();
  return jwt.sign({ sub: 'owner' }, s.auth.jwtSecret, {
    expiresIn: TOKEN_TTL,
    algorithm: 'HS256',
  });
}

/**
 * Verify an OWNER session token. Besides a valid signature the token must carry
 * `sub === 'owner'` and use HS256. This stops other tokens signed with the same
 * `jwtSecret` (e.g. a public share's unlock cookie, `sub: 'share'`) from being
 * reused as a full owner session.
 */
export async function verifyToken(token: string): Promise<boolean> {
  try {
    const s = await getSettings();
    const payload = jwt.verify(token, s.auth.jwtSecret, { algorithms: ['HS256'] });
    return typeof payload === 'object' && payload !== null && payload.sub === 'owner';
  } catch {
    return false;
  }
}

/** ---- API keys ----------------------------------------------------------- */

export function hashApiKey(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/** Returns { raw, record-fields }. `raw` is shown to the user exactly once. */
export function generateApiKey(): { raw: string; hash: string; prefix: string } {
  const raw = `plk_${randomBytes(24).toString('base64url')}`;
  return { raw, hash: hashApiKey(raw), prefix: raw.slice(0, 12) };
}
