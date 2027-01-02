/* TurboWarp addon userscript -- touch zoom, Gandi-style.

   Principle (borrowed from Gandi's "mobile-code-batch-select"):
   never take over the browser's input sequence. No capture-phase swallowing,
   no preventDefault on touch, no stopImmediatePropagation, no synthetic
   touch events, no latches, no timers, no "ignore multi" state machine.

   The blocks workspace is zoomed by hooking Blockly's own WorkspaceDragger
   and calling workspace.zoom() -- the host decides when a drag starts/ends.
   The costume canvas is zoomed/panned by feeding scratch-paint's own wheel
   handler, which already owns zoom bounds, scrollbars and selection boxes.

   Exactly two contacts count. One finger draws, three fingers belong to the
   system: in both cases the addon only resets a few numbers and lets every
   event reach the page untouched, so a WebView input sequence can never be
   left half-consumed. */
export default function (api) {
  'use strict';

  var BLOCKS_ZOOM_GAIN = 0.02;    // Gandi: .01 * (dist - last) * 2
  var PAINT_ZOOM_GAIN = 2.0;      // wheel deltaY per px of pinch distance
  var PAINT_PAN_GAIN = 1.0;
  var HANDLE_HIT_SCREEN_PX = 22;  // selection-handle hit radius, in screen px
  var PAINT_CANVAS_SELECTOR = '[class*="paint-editor"] canvas, [class*="scrollable-canvas"] canvas';

  var MIN_DELTA_PX = 1;
  var MIN_INTERVAL_MS = 16;       // throttle to ~one frame

  function dist (a, b) {
    var dx = a.clientX - b.clientX, dy = a.clientY - b.clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function center (a, b) {
    return {
      x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2,
      sx: (a.screenX + b.screenX) / 2, sy: (a.screenY + b.screenY) / 2
    };
  }

  function isPaintCanvas (el) {
    return !!(el && typeof el.closest === 'function' && el.closest(PAINT_CANVAS_SELECTOR));
  }

  function fitScale () {
    var m = document.querySelector('meta[name="viewport"]');
    var c = (m && m.getAttribute('content')) || '';
    var mm = /initial-scale=([\d.]+)/.exec(c);
    var s = mm ? parseFloat(mm[1]) : 1;
    return (isFinite(s) && s > 0) ? s : 1;
  }

  // ---- scratch-paint hit-test patch (unchanged) --------------------------
  // scratch-paint hit-tests handles and ordinary artwork with the SAME static
  // Tool.TOLERANCE (2). Wrapping hitTest/hitTestAll instead of redefining that
  // getter widens only handle-capable lookups and returns ONLY the handle hits
  // from the wide result, so blank space next to a square stays blank.
  function isHandleCapable (opts) {
    if (!opts) return false;
    if (opts.handles === true) return true;
    var f = opts.match;
    if (typeof f === 'function') {
      try {
        var s = Function.prototype.toString.call(f);
        return s.indexOf('isScaleHandle') !== -1 || s.indexOf('isRotHandle') !== -1;
      } catch (err) { /* opaque match function */ }
    }
    return false;
  }

  function isHandleHit (h) {
    if (!h) return false;
    if (h.type && String(h.type).indexOf('handle') !== -1) return true;
    var d = h.item && h.item.data;
    return !!(d && (d.isScaleHandle || d.isRotHandle));
  }

  function patchHitTests () {
    var p = window.paper;
    if (!p || !p.Project || !p.Project.prototype) return;
    var proto = p.Project.prototype;
    if (proto.__twHitTestPatched) return;
    ['hitTest', 'hitTestAll'].forEach(function (name) {
      var orig = proto[name];
      if (typeof orig !== 'function') return;
      proto[name] = function (point, opts) {
        var res = orig.call(this, point, opts);
        if (!isHandleCapable(opts)) return res;
        var view = this && this.view;
        var zoom = (view && view.zoom) || 1;
        var big = Math.max(2, HANDLE_HIT_SCREEN_PX / fitScale() - 4) / zoom;
        var copy = {};
        for (var k in opts) {
          if (Object.prototype.hasOwnProperty.call(opts, k)) copy[k] = opts[k];
        }
        copy.tolerance = big;
        var wide = orig.call(this, point, copy);
        var list = Array.isArray(wide) ? wide : (wide ? [wide] : []);
        var handles = [];
        for (var i = 0; i < list.length; i++) {
          if (isHandleHit(list[i])) handles.push(list[i]);
        }
        if (!handles.length) return res;
        var base = Array.isArray(res) ? res : (res ? [res] : []);
        var seen = {}, merged = [];
        for (var j = 0; j < base.length; j++) {
          if (base[j] && !seen[base[j].type + ':' + (base[j].item && base[j].item.id)]) {
            seen[base[j].type + ':' + (base[j].item && base[j].item.id)] = 1;
            merged.push(base[j]);
          }
        }
        for (j = 0; j < handles.length; j++) {
          var key = handles[j].type + ':' + (handles[j].item && handles[j].item.id);
          if (!seen[key]) { seen[key] = 1; merged.push(handles[j]); }
        }
        return name === 'hitTestAll' ? merged : (merged[0] || null);
      };
    });
    proto.__twHitTestPatched = true;
  }

  // ---- wheel construction: only ever sent to the paint canvas ------------
  function makeWheel (x, y, sx, sy, deltaY, ctrl, deltaX) {
    var opts = {
      bubbles: true, cancelable: true, view: window, detail: 0,
      clientX: x, clientY: y, screenX: sx, screenY: sy,
      button: 0, buttons: 0,
      ctrlKey: ctrl !== false,
      metaKey: false, shiftKey: false, altKey: false,
      deltaX: deltaX || 0, deltaY: deltaY, deltaZ: 0, deltaMode: 0
    };
    var ev;
    if (typeof WheelEvent === 'function') {
      try { ev = new WheelEvent('wheel', opts); } catch (e) { /* fall through */ }
    }
    if (!ev || ev.type !== 'wheel') {
      if (typeof MouseEvent === 'function') ev = new MouseEvent('wheel', opts);
      else {
        ev = document.createEvent('MouseEvents');
        ev.initMouseEvent('wheel', true, true, window, 0,
          sx, sy, x, y, ctrl !== false, false, false, false, 0, null);
      }
      ['deltaX', 'deltaY', 'deltaZ', 'deltaMode', 'ctrlKey'].forEach(function (k) {
        try { Object.defineProperty(ev, k, {value: opts[k], configurable: true}); }
        catch (e2) { /* read-only property */ }
      });
    }
    return ev;
  }

  // ---- passive observation of touch stream (no event is ever blocked) -----
  var lastTouchEvent = null;
  var pActive = false, pLastDist = 0, pLastCenter = null;
  var pPendingDist = 0, pPendingX = 0, pPendingY = 0, pLastDispatch = 0;

  // These are pure numbers. Resetting them has no effect on the browser's
  // gesture pipeline, so three-finger system gestures cannot leave residue.
  function paintReset () {
    pActive = false; pLastDist = 0; pLastCenter = null;
    pPendingDist = 0; pPendingX = 0; pPendingY = 0;
    pLastDispatch = 0;            // a new gesture must not inherit the old throttle
  }

  function paintCanvasAt (x, y) {
    var el = document.elementFromPoint && document.elementFromPoint(x, y);
    if (!isPaintCanvas(el)) return null;
    return (el.closest && el.closest('canvas')) || el;
  }

  function sendPaintWheel (x, y, sx, sy, deltaY, ctrl, deltaX) {
    var canvas = paintCanvasAt(x, y);
    if (!canvas || !canvas.dispatchEvent) return false;
    canvas.dispatchEvent(makeWheel(x, y, sx, sy, deltaY, ctrl, deltaX));
    return true;
  }

  function observe (e) {
    lastTouchEvent = e;           // always the current event, never a stale one

    // Locked modifiers are pressed before the first finger reaches the costume
    // editor and released when the last finger lifts. No event interception.
    if (e.type === 'touchstart' && e.touches && e.touches.length === 1 &&
        inPaintEditor(e.target)) pressModsDown();
    if ((e.type === 'touchend' || e.type === 'touchcancel') &&
        (!e.touches || e.touches.length === 0)) pressModsUp();

    var n = e.touches ? e.touches.length : 0;
    if (n !== 2) { paintReset(); return; }   // 1 finger = draw, 3+ = system

    var a = e.touches[0], b = e.touches[1];
    var d = dist(a, b), c = center(a, b);
    if (!pActive) {
      pActive = true; pLastDist = d; pLastCenter = c;
      return;
    }
    pPendingDist += d - pLastDist;
    pLastDist = d;
    if (pLastCenter) {
      pPendingX += c.x - pLastCenter.x;
      pPendingY += c.y - pLastCenter.y;
    }
    pLastCenter = c;

    if (e.type !== 'touchmove') return;
    if (Date.now() - pLastDispatch < MIN_INTERVAL_MS) return;
    var fired = false;
    if (Math.abs(pPendingDist) >= MIN_DELTA_PX) {
      var dy = -PAINT_ZOOM_GAIN * pPendingDist;
      pPendingDist = 0;
      fired = sendPaintWheel(c.x, c.y, c.sx, c.sy, dy, true, 0) || fired;
    }
    if (Math.abs(pPendingX) >= MIN_DELTA_PX || Math.abs(pPendingY) >= MIN_DELTA_PX) {
      var dx = -PAINT_PAN_GAIN * pPendingX;
      var dy2 = -PAINT_PAN_GAIN * pPendingY;
      pPendingX = 0; pPendingY = 0;
      fired = sendPaintWheel(c.x, c.y, c.sx, c.sy, dy2, false, dx) || fired;
    }
    if (fired) pLastDispatch = Date.now();
  }

  ['touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach(function (type) {
    document.addEventListener(type, observe, {capture: true, passive: true});
  });

  // ---- blocks workspace: hook the host's own dragger (Gandi's approach) --
  var hooked = false;
  function isTwoTouch (ev) {
    if (!ev || !ev.touches || ev.touches.length !== 2) return false;
    return (typeof TouchEvent !== 'undefined' && ev instanceof TouchEvent) ||
      ev.type === 'touchstart' || ev.type === 'touchmove';
  }
  function currentTouchEvent () {
    var ev = window.event;
    if (ev && /^touch(start|move|end|cancel)$/.test(ev.type || '')) {
      return isTwoTouch(ev) ? ev : null;   // an explicit non-2-finger event wins
    }
    return isTwoTouch(lastTouchEvent) ? lastTouchEvent : null;
  }

  function hookBlocks (Blockly) {
    var Dragger = Blockly && Blockly.WorkspaceDragger;
    var proto = Dragger && Dragger.prototype;
    if (!proto || proto.__twPinchHooked) return;
    var origStart = proto.startDrag, origDrag = proto.drag, origEnd = proto.endDrag;
    if (typeof origDrag !== 'function') return;
    var pinching = false, lastDist = 0;

    proto.startDrag = function () {
      var ev = currentTouchEvent();
      if (ev) { pinching = true; lastDist = dist(ev.touches[0], ev.touches[1]); }
      return origStart.apply(this, arguments);
    };

    proto.drag = function () {
      var ev = currentTouchEvent();
      var ws = this.workspace_;
      if (!ev || !ws || typeof ws.zoom !== 'function' ||
          !Blockly.utils || typeof Blockly.utils.mouseToSvg !== 'function') {
        pinching = false;
        return origDrag.apply(this, arguments);
      }
      if (!pinching) {
        pinching = true;
        lastDist = dist(ev.touches[0], ev.touches[1]);
      }
      var t = ev.touches;
      var nd = dist(t[0], t[1]);
      var amount = BLOCKS_ZOOM_GAIN * (nd - lastDist);
      lastDist = nd;
      if (amount) {
        var mid = {
          clientX: (t[0].clientX + t[1].clientX) / 2,
          clientY: (t[0].clientY + t[1].clientY) / 2
        };
        var p = Blockly.utils.mouseToSvg(mid, ws.getParentSvg(), ws.getInverseScreenCTM());
        ws.zoom(p.x, p.y, amount);
      }
      // Gandi intentionally does not call the original drag while zooming:
      // the host dragger still owns start/end of the sequence.
    };

    proto.endDrag = function () {
      if (pinching) { pinching = false; return; }
      return origEnd.apply(this, arguments);
    };
    proto.__twPinchHooked = true;
  }

  function tryHook () {
    if (hooked) return;
    var B = window.Blockly;
    if (B && B.WorkspaceDragger) { hooked = true; hookBlocks(B); }
  }
  tryHook();
  if (api && api.traps && typeof api.traps.getBlockly === 'function') {
    try {
      api.traps.getBlockly().then(function (B) {
        if (B && !hooked) { hooked = true; hookBlocks(B); }
      }, function () {});
    } catch (err) { /* api unavailable: window.Blockly fallback covers it */ }
  }

  window.addEventListener('resize', function () { patchHitTests(); positionKeybar(); tryHook(); });
  window.addEventListener('orientationchange', function () { patchHitTests(); positionKeybar(); tryHook(); });
  patchHitTests();

  var style = document.createElement('style');
  style.textContent = PAINT_CANVAS_SELECTOR + ' { touch-action: none; }';
  if (document.head) document.head.appendChild(style);
  else document.addEventListener('DOMContentLoaded', function () {
    (document.head || document.documentElement).appendChild(style);
  }, {once: true});

  // ---------- Seven on-screen keys: three latching modifiers + four arrows ----------
  // A locked modifier is NOT held globally: a permanently-down Shift would turn
  // every canvas tap into multi-select and break drawing. Instead the locked
  // keys are pressed just before the first finger touches the paint editor and
  // released when the last finger lifts. paper.js derives ToolEvent.modifiers
  // from document keydown/keyup, so one real drag sees the modifier as held:
  // square/circle, 45-degree snap, center scaling, skew, clone and
  // add-to-selection all behave exactly like a physical keyboard.
  var KEYBAR_ID = 'tw-touch-keys';
  var MOD_KEYS = {shift: 'Shift', ctrl: 'Control', alt: 'Alt'};
  var locked = {shift: false, ctrl: false, alt: false};
  var held = [];

  function fireKey (type, key, opts) {
    var init = {bubbles: true, cancelable: true, key: key};
    if (opts) for (var k in opts) {
      if (Object.prototype.hasOwnProperty.call(opts, k)) init[k] = opts[k];
    }
    var ev = new KeyboardEvent(type, init);
    document.dispatchEvent(ev);
    return ev;
  }

  function lockedKeys () {
    var out = [];
    for (var k in locked) {
      if (locked[k] && Object.prototype.hasOwnProperty.call(MOD_KEYS, k)) out.push(MOD_KEYS[k]);
    }
    return out;
  }

  function pressModsDown () {
    if (held.length) return;
    held = lockedKeys();
    for (var i = 0; i < held.length; i++) fireKey('keydown', held[i]);
  }

  function pressModsUp () {
    if (!held.length) return;
    for (var i = 0; i < held.length; i++) fireKey('keyup', held[i]);
    held = [];
  }

  function isKeybarTarget (el) {
    return !!(el && typeof el.closest === 'function' && el.closest('#' + KEYBAR_ID));
  }

  function inPaintEditor (el) {
    if (isKeybarTarget(el)) return false;
    if (!el || typeof el.closest !== 'function') return false;
    return !!(el.closest('[class*="paint-editor"]') || el.closest('[class*="scrollable-canvas"]'));
  }

  function modOpts () {
    return {shiftKey: locked.shift, ctrlKey: locked.ctrl, altKey: locked.alt};
  }

  // Arrow buttons: briefly hold every locked modifier too, so Shift+arrow is
  // the 15x nudge and Ctrl+arrow keeps its normal editor meaning.
  function pressArrow (key) {
    var keys = lockedKeys();
    var opts = modOpts();
    for (var i = 0; i < keys.length; i++) fireKey('keydown', keys[i]);
    fireKey('keydown', key, opts);
    fireKey('keyup', key, opts);
    for (i = 0; i < keys.length; i++) fireKey('keyup', keys[i]);
  }

  var KEYS = [
    {label: 'Shift', mod: 'shift', title: '按住 Shift：正方形/正圆、45°、多选、大步微移'},
    {label: 'Ctrl', mod: 'ctrl', title: '按住 Ctrl：边中点斜切、Ctrl+滚轮缩放'},
    {label: 'Alt', mod: 'alt', title: '按住 Alt：中心缩放/绘制、拖动克隆'}
  ];
  // Standard keyboard arrow layout: up in the middle of the top row,
  // left/down/right across the bottom row.
  var ARROWS = [
    {label: '↑', key: 'ArrowUp', col: 2, row: 1, title: '向上微移'},
    {label: '←', key: 'ArrowLeft', col: 1, row: 2, title: '向左微移'},
    {label: '↓', key: 'ArrowDown', col: 2, row: 2, title: '向下微移'},
    {label: '→', key: 'ArrowRight', col: 3, row: 2, title: '向右微移'}
  ];

  // Reuse scratch-gui's own button component classes (CSS-module hashed names
  // are read from the live DOM, so they survive webpack rebuilds). The
  // TurboWarp red/white palette below only overrides what needs recoloring.
  var nativeBtnClass = '', nativeHiClass = '';
  function findNativeClasses () {
    if (nativeBtnClass) return;
    var els = document.querySelectorAll('[class*="button_button_"]');
    for (var j = 0; j < els.length; j++) {
      var cs = String(els[j].className || '').split(/\s+/);
      for (var i = 0; i < cs.length; i++) {
        if (!nativeBtnClass && /^button_button_/.test(cs[i])) nativeBtnClass = cs[i];
        if (!nativeHiClass && /^button_highlighted_/.test(cs[i])) nativeHiClass = cs[i];
      }
    }
  }

  function addKeybarStyle () {
    if (document.getElementById('tw-touch-keys-style')) return;
    var s = document.createElement('style');
    s.id = 'tw-touch-keys-style';
    s.textContent =
      '#' + KEYBAR_ID + '{position:absolute;left:63%;right:0;top:0;height:104px;' +
      'display:flex;gap:3px;padding:0;box-sizing:border-box;z-index:5;' +
      'touch-action:manipulation}' +
      '#' + KEYBAR_ID + ' .tw-mods{flex:0 0 27%;display:flex;flex-direction:column;gap:3px}' +
      '#' + KEYBAR_ID + ' .tw-arrows{flex:1;display:grid;' +
      'grid-template-columns:repeat(3,1fr);grid-template-rows:48px 48px;' +
      'column-gap:3px;row-gap:8px}' +
      '#' + KEYBAR_ID + ' button{appearance:none;box-sizing:border-box;padding:0;margin:0;' +
      'display:flex;align-items:center;justify-content:center;' +
      'font:600 24px/1 Arial,Helvetica,sans-serif;' +
      'background:#fff;color:#ff4c4c;border:1px solid rgba(0,0,0,.15);border-radius:4px;' +
      'cursor:pointer;user-select:none;touch-action:manipulation;' +
      '-webkit-tap-highlight-color:transparent}' +
      '#' + KEYBAR_ID + ' button:active{background:rgba(255,77,77,.15)}' +
      '#' + KEYBAR_ID + ' button.on{background:#ff4c4c;color:#fff;border-color:#ff4c4c}' +
      '#' + KEYBAR_ID + ' button.on:active{background:#b74e4e}' +
      '#' + KEYBAR_ID + ' .tw-mods button{flex:1 1 0;min-height:0;' +
      'font-size:16px;font-weight:600}';
    (document.head || document.documentElement).appendChild(s);
  }

  function makeButton (k, isArrow) {
    var b = document.createElement('button');
    b.type = 'button';
    b.title = k.title;
    b.setAttribute('tabindex', '-1');
    b.textContent = k.label;
    b.className = nativeBtnClass || '';
    // The keybar is torn down and rebuilt whenever the costume tab is remounted
    // (switching to Code / another tab and back). `locked` lives in this closure
    // and survives, so rebuild the visual latch state too, otherwise the keys
    // still work but look unpressed.
    if (k.mod && locked[k.mod]) {
      b.classList.add('on');
      if (nativeHiClass) b.classList.add(nativeHiClass);
    }
    if (isArrow) {
      b.style.gridColumn = String(k.col);
      b.style.gridRow = String(k.row);
    }
    ['mousedown', 'touchstart', 'pointerdown'].forEach(function (t) {
      b.addEventListener(t, function (e) { e.stopPropagation(); });
    });
    b.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (k.mod) {
        locked[k.mod] = !locked[k.mod];
        b.classList.toggle('on', locked[k.mod]);
        if (nativeHiClass) b.classList.toggle(nativeHiClass, locked[k.mod]);
      } else {
        pressArrow(k.key);
      }
      if (b.blur) b.blur();
    });
    return b;
  }

  // The toolbar switches between several responsive layouts as the fitted
  // viewport changes, so a fixed percentage would cover the native buttons.
  // Park the bar immediately to the right of the last real toolbar control.
  function positionKeybar () {
    var bar = document.getElementById(KEYBAR_ID);
    var top = document.querySelector('[class*="paint-editor_editor-container-top"]');
    if (!bar || !top) return;
    var tr = top.getBoundingClientRect();
    if (!tr.width) return;
    // Enumerate every control-sized element, not just [title] / button_button_
    // spans: in the collapsed toolbar layout the "More" dropdown is a
    // dropdown_dropdown_* div with no title at all. Full-width row containers
    // are excluded by the width cap.
    var right = 0;
    var els = top.querySelectorAll('*');
    for (var i = 0; i < els.length; i++) {
      if (bar.contains(els[i])) continue;
      var q = els[i].getBoundingClientRect();
      if (q.width > 4 && q.height > 4 && q.width < tr.width * 0.7) {
        right = Math.max(right, q.right - tr.left);
      }
    }
    bar.style.left = Math.max(0, Math.min(tr.width - 40, right + 4)) + 'px';

    // Line the two arrow rows up with the two real toolbar rows: same top,
    // same row heights and the same gap. Keeps the keybar from looking taller
    // or offset from the native controls beside it.
    var rows = [];
    var rowEls = top.querySelectorAll('[class*="paint-editor_row_"]');
    for (var j = 0; j < rowEls.length; j++) {
      var rq = rowEls[j].getBoundingClientRect();
      if (rq.height > 10 && rq.height < tr.height) {
        rows.push({top: rq.top - tr.top, height: rq.height});
      }
    }
    rows.sort(function (a, b) { return a.top - b.top; });
    if (rows.length >= 2 && rows[1].top > rows[0].top) {
      var r0 = rows[0], r1 = rows[1];
      var gap = r1.top - (r0.top + r0.height);
      bar.style.top = r0.top + 'px';
      bar.style.height = (r1.top + r1.height - r0.top) + 'px';
      var arrows = bar.querySelector('.tw-arrows');
      if (arrows) {
        arrows.style.gridTemplateRows = r0.height + 'px ' + r1.height + 'px';
        arrows.style.rowGap = Math.max(0, gap) + 'px';
      }
    }
  }

  function ensureKeybar () {
    var top = document.querySelector('[class*="paint-editor_editor-container-top"]');
    if (!top) return;                         // costume tab not mounted
    if (document.getElementById(KEYBAR_ID)) return;
    findNativeClasses();
    addKeybarStyle();
    if (window.getComputedStyle && getComputedStyle(top).position === 'static') {
      top.style.position = 'relative';
    }
    var bar = document.createElement('div');
    bar.id = KEYBAR_ID;
    var mods = document.createElement('div');
    mods.className = 'tw-mods';
    var arrows = document.createElement('div');
    arrows.className = 'tw-arrows';
    KEYS.forEach(function (k) { mods.appendChild(makeButton(k, false)); });
    ARROWS.forEach(function (k) { arrows.appendChild(makeButton(k, true)); });
    bar.appendChild(mods);
    bar.appendChild(arrows);
    top.appendChild(bar);
    positionKeybar();
  }

  function startKeybarObserver () {
    patchHitTests();
    tryHook();
    var target = document.body || document.documentElement;
    if (target && typeof MutationObserver === 'function') {
      var pendingLayout = false;
      var keybarObserver = new MutationObserver(function () {
        patchHitTests();                       // paper mounts with the costume tab
        ensureKeybar();
        if (!pendingLayout) {
          pendingLayout = true;
          (window.requestAnimationFrame || function (f) { setTimeout(f, 16); })(function () {
            pendingLayout = false;
            positionKeybar();
          });
        }
      });
      keybarObserver.observe(target, {childList: true, subtree: true});
    }
    ensureKeybar();
  }
  if (document.body || document.documentElement) startKeybarObserver();
  else document.addEventListener('DOMContentLoaded', startKeybarObserver, {once: true});

};
