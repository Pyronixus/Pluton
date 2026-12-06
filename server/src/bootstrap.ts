import { loadSettings as _load, getSettings } from './services/settings.js';
import { config } from './config.js';

export { getSettings };

export async function loadSettings() {
  return _load();
}

/**
 * PLUTON_PASSWORD is never written to settings.json: it acts as a recovery
 * (override) password checked directly at login. This only logs that it is active.
 */
export async function setPasswordIfInitial(): Promise<void> {
  if (config.initialPassword) {
    console.log('[boot] PLUTON_PASSWORD active as recovery/override password');
  }
}
