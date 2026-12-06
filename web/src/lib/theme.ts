import { create } from 'zustand';

export type ThemeId = 'pluton' | 'aube';

const KEY = 'pluton:theme';

/** Root class applied to the app shell for each theme. */
export const THEME_CLASS: Record<ThemeId, string> = {
  pluton: 'theme-pluton',
  aube: 'theme-aube',
};

const THEME_COLOR: Record<ThemeId, string> = {
  pluton: '#05080F',
  aube: '#F7FAFD',
};

const ORDER: ThemeId[] = ['pluton', 'aube'];

function readStored(): ThemeId {
  try {
    return localStorage.getItem(KEY) === 'aube' ? 'aube' : 'pluton';
  } catch {
    return 'pluton';
  }
}

function apply(theme: ThemeId): void {
  document.documentElement.style.backgroundColor = THEME_COLOR[theme];
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme]);
}

interface ThemeState {
  theme: ThemeId;
  setTheme: (t: ThemeId) => void;
  cycle: () => void;
}

export const useTheme = create<ThemeState>((set, get) => ({
  theme: readStored(),
  setTheme: (theme) => {
    try {
      localStorage.setItem(KEY, theme);
    } catch {
      /* storage unavailable */
    }
    apply(theme);
    set({ theme });
  },
  cycle: () => get().setTheme(ORDER[(ORDER.indexOf(get().theme) + 1) % ORDER.length]),
}));

apply(useTheme.getState().theme);
