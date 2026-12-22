// Native <dialog> with a fallback for browsers without showModal(), plus the
// phone Back button: every open window or sheet adds a history entry, so Back
// closes it instead of leaving the page.
const openers = new WeakMap();
const layers = [];
let ownBacks = 0;

// Keep background controls out of both keyboard navigation and screen-reader browsing.
// inert also stops fingers, so an area that must still be touched (it holds nothing to
// focus) is only hidden from screen readers.
export function isolateOutside(container, dismissArea, touchArea) {
  const changed = [];
  for (let element = container; element !== document.body; element = element.parentElement) {
    for (const sibling of element.parentElement.children) {
      if (sibling === element || sibling === dismissArea) continue;
      changed.push([sibling, sibling.hasAttribute('inert'), sibling.getAttribute('aria-hidden')]);
      if (sibling !== touchArea) sibling.setAttribute('inert', '');
      sibling.setAttribute('aria-hidden', 'true');
    }
  }
  return () => {
    for (const [element, inert, hidden] of changed) {
      if (!inert) element.removeAttribute('inert');
      if (hidden === null) element.removeAttribute('aria-hidden');
      else element.setAttribute('aria-hidden', hidden);
    }
  };
}

export function keepTabInside(event, container) {
  const controls = Array.from(container.querySelectorAll('summary, button:not(:disabled), input:not(:disabled), a[href]'))
    .filter(control => control.getClientRects().length > 0);
  if (!controls.length) return;
  const first = controls[0];
  const last = controls[controls.length - 1];
  const active = document.activeElement;
  if (!container.contains(active) || active === (event.shiftKey ? first : last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

// Call when a sheet or window opens; close() runs if Back is pressed.
export function pushLayer(close) {
  const layer = {close};
  layers.push(layer);
  try {
    history.pushState({frameLayer: layers.length}, '');
  } catch {
    // Some embedded browsers refuse history changes; Back then just leaves.
  }
  return layer;
}

// Call when a sheet or window closes some other way (a button, Esc, a tap outside).
export function releaseLayer(layer) {
  const index = layers.indexOf(layer);
  if (index < 0) return;
  layers.splice(index, 1);
  if (history.state && history.state.frameLayer) {
    ownBacks++;
    history.back();
  }
}

window.addEventListener('popstate', () => {
  if (ownBacks) {
    ownBacks--;
    return;
  }
  const layer = layers.pop();
  if (layer) layer.close();
});

function restore(dialog) {
  const opener = openers.get(dialog);
  if (opener) opener.focus({preventScroll: true});
  openers.delete(dialog);
}

export function openDialog(dialog, opener = document.activeElement) {
  if (dialog.hasAttribute('open')) return;
  openers.set(dialog, opener);
  dialog.layer = pushLayer(() => closeDialog(dialog));
  if (typeof dialog.showModal === 'function') {
    dialog.showModal();
    return;
  }
  const backdrop = document.createElement('div');
  backdrop.className = 'dialog-fallback-backdrop';
  backdrop.setAttribute('aria-hidden', 'true');
  dialog.parentNode.insertBefore(backdrop, dialog);
  dialog.fallbackBackdrop = backdrop;
  dialog.classList.add('dialog-fallback');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('open', '');
  const first = dialog.querySelector('[autofocus]') || Array.from(dialog.querySelectorAll('button, input, a[href], summary'))
    .find(control => control.getClientRects().length > 0);
  if (first) first.focus();
  dialog.restoreBackground = isolateOutside(dialog, backdrop);
}

export function closeDialog(dialog) {
  if (!dialog.fallbackBackdrop && typeof dialog.close === 'function') {
    if (dialog.open) dialog.close();
    return;
  }
  if (!dialog.hasAttribute('open')) return;
  dialog.removeAttribute('open');
  dialog.fallbackBackdrop.remove();
  dialog.fallbackBackdrop = null;
  dialog.restoreBackground();
  dialog.restoreBackground = null;
  dialog.dispatchEvent(new Event('close'));
}

document.addEventListener('keydown', event => {
  const dialog = document.querySelector('.dialog-fallback[open]');
  if (!dialog) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    closeDialog(dialog);
  } else if (event.key === 'Tab') {
    keepTabInside(event, dialog);
  }
});

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('close', () => {
    releaseLayer(dialog.layer);
    dialog.layer = null;
    restore(dialog);
  });
  for (const form of dialog.querySelectorAll('form[method="dialog"]')) {
    form.addEventListener('submit', event => {
      if (!dialog.fallbackBackdrop) return;
      event.preventDefault();
      closeDialog(dialog);
    });
  }
}
