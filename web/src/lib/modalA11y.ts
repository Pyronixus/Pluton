/**
 * Shared keyboard/focus behaviour for every `.modal-bg` dialog (Settings, History, Share, Trash…):
 *  - Escape closes the topmost dialog (by activating its backdrop, i.e. the dialog's own close handler);
 *  - focus moves into the dialog, is kept inside while Tab-ing, and returns to the opener on close;
 *  - the dialog is exposed to assistive technology (role="dialog", aria-modal).
 * Installed once; works for dialogs added later without touching each component.
 */
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

const openers = new WeakMap<Element, Element | null>();

function topModal(): HTMLElement | null {
  const all = document.querySelectorAll<HTMLElement>('.modal-bg');
  return all.length ? all[all.length - 1] : null;
}

function enhance(bg: HTMLElement) {
  if (openers.has(bg)) return;
  openers.set(bg, document.activeElement);
  const dialog = bg.firstElementChild as HTMLElement | null;
  if (dialog) {
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1');
    if (!dialog.contains(document.activeElement)) {
      const first = dialog.querySelector<HTMLElement>(FOCUSABLE);
      (first ?? dialog).focus({ preventScroll: true });
    }
  }
}

export function installModalA11y(): () => void {
  const onKey = (e: KeyboardEvent) => {
    const bg = topModal();
    if (!bg) return;
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault();
      bg.click(); // the dialog's own onClick close handler
      return;
    }
    if (e.key === 'Tab') {
      const dialog = bg.firstElementChild as HTMLElement | null;
      if (!dialog) return;
      const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (!items.length) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !dialog.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !dialog.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  const obs = new MutationObserver((records) => {
    for (const r of records) {
      r.addedNodes.forEach((n) => {
        if (n instanceof HTMLElement) {
          if (n.classList.contains('modal-bg')) enhance(n);
          else n.querySelectorAll<HTMLElement>('.modal-bg').forEach(enhance);
        }
      });
      r.removedNodes.forEach((n) => {
        if (!(n instanceof HTMLElement)) return;
        const gone = n.classList.contains('modal-bg') ? [n] : [...n.querySelectorAll<HTMLElement>('.modal-bg')];
        for (const bg of gone) {
          const opener = openers.get(bg);
          openers.delete(bg);
          if (opener instanceof HTMLElement && document.contains(opener) && !topModal()) opener.focus({ preventScroll: true });
        }
      });
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('keydown', onKey, true);
  document.querySelectorAll<HTMLElement>('.modal-bg').forEach(enhance);
  return () => {
    obs.disconnect();
    window.removeEventListener('keydown', onKey, true);
  };
}
