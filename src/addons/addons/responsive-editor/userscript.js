const DESIGN_WIDTH = 1024;
const DESIGN_HEIGHT = 640;
const STATE_KEY = '__twResponsiveEditorLayout';

export default async function ({ addon, console }) {
  const root = document.documentElement;

  const clear = () => {
    for (const key of ['--tw-fit', '--tw-vw', '--tw-vh']) root.style.removeProperty(key);
  };

  // Use the layout viewport (clientWidth/clientHeight), NOT innerWidth/innerHeight:
  // on tablets innerHeight follows the browser chrome while CSS percentages do not.
  const apply = () => {
    if (addon.self.disabled) {
      clear(); // the addon runner removes the userstyle itself
      return;
    }
    const vw = root.clientWidth;
    const vh = root.clientHeight;
    const scale = Math.min(vw / DESIGN_WIDTH, vh / DESIGN_HEIGHT);
    root.style.setProperty('--tw-fit', scale);
    root.style.setProperty('--tw-vw', `${vw}px`);
    root.style.setProperty('--tw-vh', `${vh}px`);
  };

  let state = window[STATE_KEY];
  if (!state) {
    // Chrome hiding its address bar, entering fullscreen/PWA, or a visualViewport
    // change does not reliably fire window.resize on tablets, so poll as a fallback.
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
