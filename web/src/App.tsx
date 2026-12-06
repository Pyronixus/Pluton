import { memo, useEffect, useState } from 'react';
import { api, ApiError, isNetworkError } from './lib/api';
import { useTheme, THEME_CLASS } from './lib/theme';
import { useNet } from './lib/net';
import { onSyncEvent, resumeAfterLogin, startSync } from './lib/sync';
import { useStore } from './lib/store';
import Login from './components/Login';
import Ribbon from './components/Ribbon';
import Sidebar from './components/Sidebar';
import RightSidebar from './components/RightSidebar';
import Workspace from './components/Workspace';
import CommandPalette from './components/CommandPalette';
import Settings from './components/Settings';
import ShareDialog from './components/ShareDialog';
import VersionHistory from './components/VersionHistory';
import TrashView from './components/TrashView';
import ContextMenu from './components/ContextMenu';
import FolderPicker from './components/FolderPicker';
import { initUrlSync } from './lib/urlsync';
import { useIsMobile } from './lib/useIsMobile';
import { dispatchShortcut } from './lib/shortcuts';
import { bootIndex } from './lib/vaultIndex';
import QuickCapture from './components/QuickCapture';
import ShortcutHelp from './components/ShortcutHelp';

const MemoRibbon = memo(Ribbon);
const MemoSidebar = memo(Sidebar);
const MemoWorkspace = memo(Workspace);
const MemoRightSidebar = memo(RightSidebar);

export default function App() {
  const authed = useStore((s) => s.authed);
  const setAuthed = useStore((s) => s.setAuthed);
  const loadTree = useStore((s) => s.loadTree);
  const leftOpen = useStore((s) => s.leftOpen);
  const rightOpen = useStore((s) => s.rightOpen);
  const mobileDrawer = useStore((s) => s.mobileDrawer);
  const setMobileDrawer = useStore((s) => s.setMobileDrawer);
  const activePath = useStore((s) => s.activePath);
  const isMobile = useIsMobile();
  const focusMode = useStore((s) => s.focusMode);
  const toast = useStore((s) => s.toast);
  const [checking, setChecking] = useState(true);
  const themeId = useTheme((s) => s.theme);
  const cycleTheme = useTheme((s) => s.cycle);
  const theme = THEME_CLASS[themeId];
  const loginOpen = useNet((s) => s.loginOpen);

  useEffect(() => {
    api
      .me()
      .then(() => setAuthed(true))
      .catch((e) => {
        // Server unreachable → run on the local vault; only a real 401 asks for sign-in.
        if (isNetworkError(e)) setAuthed(true);
        else if (!(e instanceof ApiError && e.status === 401)) console.error(e);
      })
      .finally(() => setChecking(false));
  }, [setAuthed]);

  useEffect(() => {
    if (!authed) return;
    loadTree();
    void bootIndex();
    // Deep link (/note/<path>) wins over the restored workspace's active note.
    const deepLink = initUrlSync();
    useStore
      .getState()
      .loadUiState() // restore workspace from server + open note(s)
      .then(() => {
        if (deepLink && deepLink !== useStore.getState().activePath) {
          return useStore.getState().openFile(deepLink);
        }
      })
      .catch(() => {});
    useStore.getState().loadShares(); // badge shared notes in the file tree
    const stopSync = startSync();
    const offSync = onSyncEvent((ev) => {
      const st = useStore.getState();
      if (ev.type === 'synced' || ev.type === 'reconnected') void st.loadTree();
      else if (ev.type === 'conflict') {
        st.notify(`Conflict on ${ev.path} — your version was saved as ${ev.copy}`, 6000);
        void st.loadTree();
        if (!st.dirty) void st.hydrate();
      } else st.notify(ev.message, 6000);
    });
    // websocket live updates (auto-reconnect with backoff)
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let ws: WebSocket | null = null;
    let closed = false;
    let retry = 1000;
    let retryTimer: number | undefined;
    let treeTimer: number | undefined;
    const connect = () => {
      ws = new WebSocket(`${proto}://${location.host}/ws`);
      ws.onopen = () => {
        retry = 1000;
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'fs') {
            // coalesce bursts of fs events into a single tree refresh
            window.clearTimeout(treeTimer);
            treeTimer = window.setTimeout(() => loadTree(), 800);
          } else if (msg.type === 'workflow') {
            window.dispatchEvent(new Event('pluton-workflow'));
          } else if (msg.type === 'uistate') {
            // another tab/device changed the workspace → sync live
            useStore.getState().applyRemoteState(msg.state, msg.originId);
          }
        } catch {
          /* ignore */
        }
      };
      ws.onerror = () => ws?.close();
      ws.onclose = () => {
        if (closed) return;
        retryTimer = window.setTimeout(connect, retry);
        retry = Math.min(retry * 2, 30000);
      };
    };
    connect();
    return () => {
      closed = true;
      window.clearTimeout(treeTimer);
      window.clearTimeout(retryTimer);
      ws?.close();
      stopSync();
      offSync();
    };
  }, [authed, loadTree]);

  useEffect(() => {
    const flush = () => {
      if (document.visibilityState === 'hidden') void useStore.getState().saveAll();
    };
    document.addEventListener('visibilitychange', flush);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', flush);
      window.removeEventListener('pagehide', flush);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dispatchShortcut(e)) return;
      if (e.key === 'Escape') {
        const s = useStore.getState();
        if (s.focusMode && !s.paletteOpen && !s.captureOpen && !s.helpOpen && !s.settingsOpen) s.setFocus(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // Mobile: close the overlay drawer once a note is opened (tap note → read it).
  useEffect(() => {
    if (isMobile && useStore.getState().mobileDrawer) setMobileDrawer(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath]);

  // Mobile: edge-swipe to open/close the drawers.
  useEffect(() => {
    if (!isMobile) return;
    let sx = 0, sy = 0, fromLeftEdge = false, fromRightEdge = false, tracking = false;
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      sx = t.clientX; sy = t.clientY;
      fromLeftEdge = sx <= 28;
      fromRightEdge = sx >= window.innerWidth - 28;
      tracking = true;
    };
    const onEnd = (e: TouchEvent) => {
      if (!tracking) return;
      tracking = false;
      const t = e.changedTouches[0];
      const dx = t.clientX - sx, dy = t.clientY - sy;
      if (Math.abs(dx) < 45 || Math.abs(dy) > Math.abs(dx)) return; // mostly-horizontal only
      const open = useStore.getState().mobileDrawer;
      if (dx > 0) {
        if (open === 'right') setMobileDrawer(null);
        else if (fromLeftEdge && !open) setMobileDrawer('left');
      } else {
        if (open === 'left') setMobileDrawer(null);
        else if (fromRightEdge && !open) setMobileDrawer('right');
      }
    };
    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchend', onEnd, { passive: true });
    return () => {
      window.removeEventListener('touchstart', onStart);
      window.removeEventListener('touchend', onEnd);
    };
  }, [isMobile, setMobileDrawer]);

  if (checking) return <div className={theme} style={{ height: '100%' }} />;
  if (!authed) return <div className={theme}><Login onAuthed={() => setAuthed(true)} /></div>;

  // On mobile the sidebars are overlay drawers (always mounted, slid in/out by
  // CSS), driven by the device-local `mobileDrawer` state — not the persisted
  // leftOpen/rightOpen that sync across desktops.
  const showLeft = isMobile || leftOpen;
  const showRight = isMobile || rightOpen;
  const appCls = [
    'app',
    leftOpen ? '' : 'left-closed',
    rightOpen ? '' : 'right-closed',
    isMobile ? 'mobile' : '',
    focusMode ? 'focus-mode' : '',
    isMobile && mobileDrawer === 'left' ? 'drawer-left-open' : '',
    isMobile && mobileDrawer === 'right' ? 'drawer-right-open' : '',
  ].filter(Boolean).join(' ');

  return (
    <div className={theme}>
      <div className={appCls}>
        <MemoRibbon onTheme={cycleTheme} />
        {showLeft && <MemoSidebar />}
        <MemoWorkspace />
        {showRight && <MemoRightSidebar />}
        {isMobile && mobileDrawer && (
          <div className="drawer-backdrop" onClick={() => setMobileDrawer(null)} />
        )}
      </div>
      <CommandPalette />
      <QuickCapture />
      <ShortcutHelp />
      <Settings />
      <ShareDialog />
      <VersionHistory />
      <TrashView />
      <ContextMenu />
      <FolderPicker />
      {toast && <div className="toast">{toast}</div>}
      {loginOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000 }}>
          <Login onAuthed={resumeAfterLogin} />
          <button
            style={{ position: 'fixed', top: 12, right: 12 }}
            onClick={() => useNet.setState({ loginOpen: false })}
          >
            Continue offline
          </button>
        </div>
      )}
    </div>
  );
}
