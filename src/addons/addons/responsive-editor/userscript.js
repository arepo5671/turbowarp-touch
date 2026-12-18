const DESIGN_WIDTH = 1024;
const DESIGN_HEIGHT = 640;
const STATE_KEY = '__twResponsiveEditorLayout';
const GATE = 'data-tw-responsive';

// Last-resort copy of the layout rules. Normally the addon runner injects
// userstyle.css; if that injection is lost on a customized WebView but the
// userscript does run, we insert the same rules ourselves (idempotently).
const FALLBACK_CSS = `
html[data-tw-responsive], html[data-tw-responsive] body {
  overflow: hidden !important; width: 100% !important; height: 100% !important; margin: 0 !important;
}
html[data-tw-responsive] [class*="gui_page-wrapper"] {
  width: var(--tw-page-w, 1024px) !important; height: var(--tw-page-h, 640px) !important;
  min-width: 0 !important; min-height: 0 !important;
  position: absolute !important; top: 0 !important; left: 0 !important;
  transform: scale(var(--tw-fit, 1)) !important; transform-origin: top left !important;
}
html[data-tw-responsive] [class*="gui_body-wrapper"] { flex-grow: 1 !important; min-height: 0 !important; }
html[data-tw-responsive] [class*="gui_flex-wrapper"] { width: 100% !important; height: 100% !important; }
html[data-tw-responsive] [class*="gui_editor-wrapper"] {
  flex-basis: 0 !important; flex-grow: 1 !important; flex-shrink: 1 !important; min-width: 0 !important;
}
html[data-tw-responsive] [class*="gui_tab-list"] { width: 100% !important; }
html[data-tw-responsive] [class*="blocks_blocks"] { min-width: 0 !important; }
html[data-tw-responsive] [class*="gui_menu-bar-position"] { width: 100% !important; }
html[data-tw-responsive] [class*="menu-bar_main-menu"] { flex-wrap: nowrap !important; }
`;

export default async function ({ addon, console }) {
  const root = document.documentElement;

  const clear = () => {
    for (const key of ['--tw-fit', '--tw-page-w', '--tw-page-h']) root.style.removeProperty(key);
    root.removeAttribute(GATE);
  };

  const ensureStyle = () => {
    const wrapper = document.querySelector('[class*="gui_page-wrapper"]');
    if (!wrapper) return;
    // If the userstyle is present, the computed transform already reflects scale().
    if (getComputedStyle(wrapper).transform !== 'none') return;
    if (!document.getElementById('tw-responsive-fallback')) {
      const style = document.createElement('style');
      style.id = 'tw-responsive-fallback';
      style.textContent = FALLBACK_CSS;
      document.head.appendChild(style);
    }
  };

  // Use the layout viewport (clientWidth/clientHeight), NOT innerWidth/innerHeight:
  // on tablets/phones innerHeight follows the browser chrome while CSS does not.
  const apply = () => {
    if (addon.self.disabled) {
      clear(); // the addon runner removes the userstyle itself
      return;
    }
    const vw = root.clientWidth;
    const vh = root.clientHeight;
    const scale = Math.min(vw / DESIGN_WIDTH, vh / DESIGN_HEIGHT);
    // Concrete pixels: (page size) * scale === viewport, so no blank margins.
    root.style.setProperty('--tw-fit', scale);
    root.style.setProperty('--tw-page-w', `${vw / scale}px`);
    root.style.setProperty('--tw-page-h', `${vh / scale}px`);
    // Enable the userstyle only once the variables are in place.
    root.setAttribute(GATE, '');
    ensureStyle();
  };

  let state = window[STATE_KEY];
  if (!state) {
    // Chrome hiding its address bar, entering fullscreen/PWA, or a visualViewport
    // change does not reliably fire window.resize on mobile, so poll as a fallback.
    state = { apply, last: '' };
    window[STATE_KEY] = state;
    window.addEventListener('resize', () => state.apply());
    window.addEventListener('orientationchange', () => setTimeout(state.apply, 120));
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', () => state.apply());
      window.visualViewport.addEventListener('scroll', () => state.apply());
    }
    let timer = setInterval(() => {
      if (!window[STATE_KEY]) { clearInterval(timer); return; }
      const key = `${root.clientWidth}x${root.clientHeight}`;
      if (key !== state.last) {
        state.last = key;
        state.apply();
      }
    }, 200);
    const observer = new MutationObserver(() => {
      if (document.querySelector('[class*="gui_page-wrapper"]')) state.apply();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(() => {
      observer.disconnect();
      state.apply();
    }, 8000);
  }
  state.apply = apply;
  apply();
}
