import { create } from 'zustand';
import { remote } from './remote';

/** Number of workflow proposals waiting for the user (drives the ribbon badge). */
export const usePending = create<{ count: number; refresh: () => Promise<void> }>((set) => ({
  count: 0,
  refresh: async () => {
    try {
      set({ count: (await remote.wfProposals()).proposals.length });
    } catch {
      /* offline: keep last value */
    }
  },
}));

if (typeof window !== 'undefined') {
  window.addEventListener('pluton-workflow', () => void usePending.getState().refresh());
}
