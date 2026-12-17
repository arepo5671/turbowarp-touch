const DESIGN_WIDTH = 1024;
const DESIGN_HEIGHT = 640;
const STATE_KEY = '__twResponsiveEditorLayout';

export default async function ({ addon, console }) {
  const root = document.documentElement;

  const apply = () => {
    if (addon.self.disabled) {
      // The userstyle is removed by the addon runner when disabled;
      // clearing the variables keeps the DOM tidy for the next enable.
      root.style.removeProperty('--tw-fit');
      root.style.removeProperty('--tw-extra-w');
      root.style.removeProperty('--tw-extra-h');
      return;
    }

    // Step 1: shrink the whole 1024x640 desktop layout until it fits.
    const scale = Math.min(
      window.innerWidth / DESIGN_WIDTH,
      window.innerHeight / DESIGN_HEIGHT
    );

    // Step 2: express the leftover blank area in *design coordinates* and
    // hand it to flex, so (1024 + extraW) * scale === innerWidth, same for
    // height. No scrollbars, no empty margins.
    const extraWidth = Math.max(0, window.innerWidth / scale - DESIGN_WIDTH);
    const extraHeight = Math.max(0, window.innerHeight / scale - DESIGN_HEIGHT);

    root.style.setProperty('--tw-fit', scale);
    root.style.setProperty('--tw-extra-w', `${extraWidth}px`);
    root.style.setProperty('--tw-extra-h', `${extraHeight}px`);
  };

  // The runner may call userscripts again on dynamic enable, so register the
  // listeners once and keep a reference to the freshest apply().
  let state = window[STATE_KEY];
  if (!state) {
    state = { apply, onOrientationChange: () => setTimeout(apply, 120) };
    window[STATE_KEY] = state;
    window.addEventListener('resize', () => state.apply());
    window.addEventListener('orientationchange', state.onOrientationChange);
    // React mounts the GUI asynchronously; re-apply once it settles.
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
