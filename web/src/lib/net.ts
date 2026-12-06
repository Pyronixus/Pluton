import { create } from 'zustand';

interface NetState {
  /** Browser-level connectivity (navigator.onLine). */
  online: boolean;
  /** Last request to the Pluton server succeeded. */
  reachable: boolean;
  /** Local changes waiting to reach the server. */
  pending: number;
  syncing: boolean;
  /** Server answered 401: local work continues, sync is paused until sign-in. */
  authRequired: boolean;
  loginOpen: boolean;
}

export const useNet = create<NetState>(() => ({
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  reachable: true,
  pending: 0,
  syncing: false,
  authRequired: false,
  loginOpen: false,
}));

const RETRY_AFTER_MS = 5000;
let nextProbeAt = 0;

/** Circuit breaker: after a failure, skip the network until the next probe window. */
export function canTry(): boolean {
  const s = useNet.getState();
  if (!s.online) return false;
  return s.reachable || Date.now() >= nextProbeAt;
}

export function markDown(): void {
  nextProbeAt = Date.now() + RETRY_AFTER_MS;
  if (useNet.getState().reachable) useNet.setState({ reachable: false });
}

/** Returns true when this call flipped the state from down to up. */
export function markUp(): boolean {
  const was = useNet.getState().reachable;
  if (!was) useNet.setState({ reachable: true });
  return !was;
}

export function resetBreaker(): void {
  nextProbeAt = 0;
}
