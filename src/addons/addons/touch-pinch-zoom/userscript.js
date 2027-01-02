/* TurboWarp addon userscript: two-finger pinch zoom AND two-finger canvas pan.
   `api` is the addon public API. */
export default function (api) {
  'use strict';
  var GAIN = 2.0;                 // pinch sensitivity; edit this line to tune
  var PAN_GAIN = 1.0;             // two-finger pan sensitivity; edit this line to tune
  var HANDLE_HIT_SCREEN_PX = 22;  // selection-handle hit radius, in screen px
  var BLOCK_SINGLE_POINTER = true;
  var CANCEL_PENDING_STROKE = true;
  var GUARD_PAINT_START = true;   // costume-canvas state machine, always on

  var MOVE_TOLERANCE = 12;        // beyond this distance it is drawing, not a zoom candidate
  var PAINT_CANVAS_SELECTOR = '[class*="paint-editor"] canvas, [class*="scrollable-canvas"] canvas';

  var MIN_DELTA_PX = 1;           // ignore jitter below this distance
  var MIN_INTERVAL_MS = 16;       // throttle to ~one frame to avoid Blockly reflow
  var CLICK_SUPPRESS_MS = 300;    // suppress synthetic mouse events after the gesture
  var MULTI_IGNORE_MS = 1200;     // hard timeout for the 3-finger latch (self-heal)
  var NATIVE_CLEAR_MS = 250;      // throttle for the synthetic touchcancel cleanup

  var active = false;             // a two-finger gesture is in progress
  var lastDist = 0;
  var pendingDist = 0;
  var lastCenter = null;         // midpoint of the two fingers, for panning
  var pendingPanX = 0, pendingPanY = 0;
  var lastDispatch = 0;
  var suppressUntil = 0;
  var firstTouch = null;

  // On the costume canvas a single-finger touchstart is held until one of
  // "drag / second finger / lift" decides what it was. No time limit.
  var pendingStart = null;
  var pendingMoves = [];
  // Draining state: from the second finger down until no finger remains.
  // All remaining single-finger touch events are blocked in the capture phase.
  var draining = false;
  // A third finger is a system gesture (three-finger tap / screenshot /
  // accessibility zoom). We only drop OUR OWN pinch/pan state; the touch
  // events themselves must reach the page. Swallowing a whole 3-finger group
  // in the capture phase breaks Android System WebView's input sequence: the
  // native side keeps waiting for a gesture JS never finishes, so the app
  // freezes (and stays frozen across addon toggles, because the underlying
  // drag state was never cleared). A timeout releases the latch even when the
  // browser drops the final touchend.
  var ignoreMulti = false;
  var multiTimer = null;
  var lastNativeClear = 0;
  // In stage fullscreen the blocks DOM is still in the document (hidden or
  // moved), so a pinch anywhere could once send its wheel to the CODE area's
  // .blocklyWorkspace > rect. That is fixed at dispatch time below (only the
  // costume editor and the blocks workspace may receive zoom wheels); the
  // touch handlers themselves stay permissive so normal pinch always works.

  function inBlocksArea (el) {
    return !!(el && typeof el.closest === 'function' &&
      (el.closest('.blocklyWorkspace') || el.closest('.blocklySvg') ||
       el.closest('.injectionDiv')));
  }

  function isZoomArea (el) {
    return inPaintEditor(el) || inBlocksArea(el);
  }


  function dist (a, b) {
    var dx = a.clientX - b.clientX;
    var dy = a.clientY - b.clientY;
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

  // scratch-paint hit-tests handles and ordinary artwork with the SAME static
  // `Tool.TOLERANCE` (2), often in ONE hitTestAll call (the bounding-box tool's
  // match() accepts both helper handles and normal items). Redefining that
  // getter made handles easy to grab, but it also widened every "did I click a
  // shape?" test to ~22 screen px, so tapping blank space next to a square
  // selected it.
  //
  // Leave the static getter alone. Wrap hitTest/hitTestAll instead: for
  // handle-capable lookups, retry with a large tolerance but return ONLY the
  // handle hits from that wide result. Returning the whole wide result would
  // leak normal artwork selected by the large tolerance -- that is exactly the
  // "I tapped blank space and the square got selected" bug.
  function isHandleCapable (opts) {
    if (!opts) return false;
    if (opts.handles === true) return true;
    var f = opts.match;
    if (typeof f === 'function') {
      try {
        var s = Function.prototype.toString.call(f);
        return s.indexOf('isScaleHandle') !== -1 || s.indexOf('isRotHandle') !== -1;
      } catch (err) { /* opaque match function: treat as ordinary lookup */ }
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
        if (!handles.length) return res;  // no handle nearby: keep native radius
        // Merge with hits already found at native tolerance, de-duplicated.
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

  function cloneTouches (list) {
    var out = [];
    for (var i = 0; i < (list && list.length || 0); i++) {
      var t = list[i];
      out.push({
        identifier: t.identifier || 0,
        clientX: t.clientX, clientY: t.clientY,
        pageX: t.pageX || t.clientX, pageY: t.pageY || t.clientY,
        screenX: t.screenX || t.clientX, screenY: t.screenY || t.clientY,
        target: t.target || null,
        radiusX: t.radiusX || 0, radiusY: t.radiusY || 0,
        force: t.force === undefined ? 1 : t.force,
        rotationAngle: t.rotationAngle || 0
      });
    }
    return out;
  }

  function makeTouchEvent (type, src) {
    var ev = new Event(type, {bubbles: true, cancelable: true});
    Object.defineProperty(ev, 'touches', {value: cloneTouches(src.touches)});
    Object.defineProperty(ev, 'targetTouches', {value: cloneTouches(src.targetTouches || src.touches)});
    Object.defineProperty(ev, 'changedTouches', {value: cloneTouches(src.changedTouches || src.touches)});
    Object.defineProperty(ev, '__twSynthetic', {value: true});
    return ev;
  }

  function dropPendingStart () {
    pendingStart = null;
    pendingMoves = [];
  }

  function snapshot (e) {
    return {
      target: e.target,
      touches: cloneTouches(e.touches),
      targetTouches: cloneTouches(e.targetTouches || e.touches),
      changedTouches: cloneTouches(e.changedTouches || e.touches)
    };
  }

  // Decision = drawing: replay the held touchstart plus buffered touchmoves,
  // then stop intercepting so paper.js keeps drawing normally.
  function flushPendingStart () {
    if (!pendingStart) return;
    var s = pendingStart;
    var moves = pendingMoves.slice();
    dropPendingStart();
    try {
      if (s.target && s.target.dispatchEvent) s.target.dispatchEvent(makeTouchEvent('touchstart', s));
      for (var i = 0; i < moves.length; i++) {
        var m = moves[i];
        if (m.target && m.target.dispatchEvent) m.target.dispatchEvent(makeTouchEvent('touchmove', m));
      }
    } catch (err) { /* replay failure does not affect gesture blocking */ }
  }

  // Decision = tap: no drag, no second finger. Commit one dot at lift time
  // with a synthetic touchstart/touchend pair. paper.js never saw a toolDown.
  function commitTap () {
    if (!pendingStart) return;
    var s = pendingStart;
    dropPendingStart();
    try {
      if (!s.target || !s.target.dispatchEvent) return;
      s.target.dispatchEvent(makeTouchEvent('touchstart', s));
      s.target.dispatchEvent(makeTouchEvent('touchend', {
        touches: [], targetTouches: [], changedTouches: s.changedTouches
      }));
    } catch (err) { /* commit failure does not affect state cleanup */ }
  }

  function makeWheel (x, y, sx, sy, deltaY, ctrl, deltaX) {
    var opts = {
      bubbles: true, cancelable: true, view: window, detail: 0,
      clientX: x, clientY: y, screenX: sx, screenY: sy,
      button: 0, buttons: 0,
      ctrlKey: ctrl !== false, // scratch-blocks uses this to distinguish zoom from pan
      metaKey: false, shiftKey: false, altKey: false,
      deltaX: deltaX || 0, deltaY: deltaY, deltaZ: 0, deltaMode: 0
    };
    var ev;
    if (typeof WheelEvent === 'function') {
      try { ev = new WheelEvent('wheel', opts); } catch (e) { /* fall through to fallback */ }
    }
    if (!ev || ev.type !== 'wheel') {
      if (typeof MouseEvent === 'function') {
        ev = new MouseEvent('wheel', opts);
      } else {
        ev = document.createEvent('MouseEvents');
        ev.initMouseEvent('wheel', true, true, window, 0,
          sx, sy, x, y, ctrl !== false, false, false, false, 0, null);
      }
      ['deltaX', 'deltaY', 'deltaZ', 'deltaMode', 'ctrlKey'].forEach(function (k) {
        try { Object.defineProperty(ev, k, {value: opts[k], configurable: true}); }
        catch (e2) { /* read-only property, ignore */ }
      });
    }
    return ev;
  }

  function pickTarget (x, y) {
    var el = document.elementFromPoint(x, y);
    if (!el) return document.body;
    if (typeof el.closest === 'function' && el.closest('.blocklyWorkspace')) return el;
    var svg = (typeof el.closest === 'function' && el.closest('.blocklySvg')) ||
      (typeof el.closest === 'function' && el.closest('.injectionDiv'));
    if (svg) {
      var bg = svg.querySelector('.blocklyWorkspace > rect') ||
        svg.querySelector('.blocklyWorkspace rect');
      if (bg) return bg;
    }
    return el;
  }

  function dispatchZoom (x, y, sx, sy) {
    if (Math.abs(pendingDist) < MIN_DELTA_PX) return false;
    var ev = makeWheel(x, y, sx, sy, -GAIN * pendingDist);
    pendingDist = 0;
    var target = pickTarget(x, y);
    // Never send a zoom wheel outside the two zoomable areas. In particular,
    // the fallback below must not fire from a stage-fullscreen pinch: the
    // hidden blocks rect would still receive the wheel and zoom the code area.
    if (!isZoomArea(target) && !isPaintCanvas(target)) return false;
    if (target) target.dispatchEvent(ev);
    if (inBlocksArea(target) && !ev.defaultPrevented && document.querySelector) {
      var bg = document.querySelector('.blocklySvg .blocklyWorkspace > rect') ||
        document.querySelector('.blocklyWorkspace > rect');
      if (bg && bg !== target) {
        var rect = bg.getBoundingClientRect ? bg.getBoundingClientRect() : null;
        if (rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
          bg.dispatchEvent(makeWheel(x, y, sx, sy, ev.deltaY));
        }
      }
    }
    return true;
  }

  // scratch-blocks' onMouseWheel_ does `scrollX -= deltaX; scrollY -= deltaY`
  // for a plain wheel (ctrlKey false). Feed it the two-finger midpoint delta
  // with the sign flipped so the workspace follows the fingers.
  function workspaceBg () {
    return document.querySelector('.blocklySvg .blocklyWorkspace > rect') ||
      document.querySelector('.blocklyWorkspace > rect');
  }

  function dispatchPan (x, y, sx, sy) {
    var dx = -PAN_GAIN * pendingPanX;
    var dy = -PAN_GAIN * pendingPanY;
    if (Math.abs(dx) < MIN_DELTA_PX && Math.abs(dy) < MIN_DELTA_PX) return false;
    var target = pickTarget(x, y);
    var inBlocks = target && typeof target.closest === 'function' &&
      target.closest('.blocklySvg, .injectionDiv, .blocklyWorkspace');
    // The costume editor's handleWheel pans on a plain wheel (it divides the
    // deltas by view.zoom itself), so the same negative deltas work for both
    // the blocks workspace and the paint canvas: content follows the fingers.
    var inPaint = isPaintCanvas(target);
    if (!inBlocks && !inPaint) return false;
    pendingPanX = 0; pendingPanY = 0;
    var ev = makeWheel(x, y, sx, sy, dy, false, dx);
    target.dispatchEvent(ev);
    if (inBlocks && !ev.defaultPrevented) {
      var bg = workspaceBg();
      if (bg && bg !== target) {
        var rect = bg.getBoundingClientRect ? bg.getBoundingClientRect() : null;
        if (rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
          bg.dispatchEvent(makeWheel(x, y, sx, sy, dy, false, dx));
        }
      }
    }
    return true;
  }

  function flushPan () {
    if (!lastCenter) return;
    dispatchPan(lastCenter.x, lastCenter.y, lastCenter.sx, lastCenter.sy);
  }

  function reset (suppressClicks) {
    if (active && suppressClicks) suppressUntil = Date.now() + CLICK_SUPPRESS_MS;
    active = false;
    lastDist = 0;
    pendingDist = 0;
    lastCenter = null;
    pendingPanX = 0; pendingPanY = 0;
    firstTouch = null;
  }

  // When the first finger was not on the costume canvas, dispatch a synthetic
  // touchcancel so paper.js clears dragging/mouseDown (belt and braces).
  function cancelPendingStroke (t) {
    if (!CANCEL_PENDING_STROKE || !t || !document.createEvent && typeof Event !== 'function') return;
    try {
      var ev = new Event('touchcancel', {bubbles: true, cancelable: true});
      var point = {
        clientX: t.clientX, clientY: t.clientY,
        pageX: t.pageX || t.clientX, pageY: t.pageY || t.clientY,
        screenX: t.screenX || t.clientX, screenY: t.screenY || t.clientY
      };
      Object.defineProperty(ev, 'touches', {value: []});
      Object.defineProperty(ev, 'targetTouches', {value: []});
      Object.defineProperty(ev, 'changedTouches', {value: [point]});
      Object.defineProperty(ev, '__twSynthetic', {value: true});
      var el = (document.elementFromPoint && document.elementFromPoint(t.clientX, t.clientY)) ||
        document.body;
      el.dispatchEvent(ev);
    } catch (err) { /* fallback failure does not affect later blocking */ }
  }

  function blockSinglePointer (e) {
    if (!BLOCK_SINGLE_POINTER) return;
    if (!active && !draining && Date.now() >= suppressUntil) return;
    if (e.__twSynthetic) return;
    e.preventDefault();
    e.stopPropagation();
  }

  function stopEvent (e) {
    if (e.cancelable) e.preventDefault();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    else e.stopPropagation();
  }

  // Ask the page (paper.js / Blockly / the WebView input pipeline) to drop any
  // drag left over from a half-finished touch group. This is the only way to
  // recover when the addon was OFF during a 3-finger gesture: the native side
  // kept an unpaired mouseDown, and simply enabling the addon cannot clear it.
  function clearNativeGesture (point) {
    var now = Date.now();
    if (now - lastNativeClear < NATIVE_CLEAR_MS) return;
    lastNativeClear = now;
    if (!document.createEvent && typeof Event !== 'function') return;
    try {
      var ev = new Event('touchcancel', {bubbles: true, cancelable: true});
      var p = point || {clientX: 0, clientY: 0};
      var item = {
        clientX: p.clientX, clientY: p.clientY,
        pageX: p.pageX || p.clientX, pageY: p.pageY || p.clientY,
        screenX: p.screenX || p.clientX, screenY: p.screenY || p.clientY
      };
      Object.defineProperty(ev, 'touches', {value: []});
      Object.defineProperty(ev, 'targetTouches', {value: []});
      Object.defineProperty(ev, 'changedTouches', {value: [item]});
      Object.defineProperty(ev, '__twSynthetic', {value: true});
      var el = (document.elementFromPoint && point &&
                document.elementFromPoint(p.clientX, p.clientY)) ||
               document.body || document.documentElement;
      el.dispatchEvent(ev);
    } catch (err) { /* best-effort cleanup must never throw into the handler */ }
  }

  function armMultiIgnore (point) {
    if (multiTimer) { clearTimeout(multiTimer); multiTimer = null; }
    ignoreMulti = true;
    draining = false;                           // reset() does not clear draining
    reset(false);                               // drop half-built pinch/pan only
    suppressUntil = Math.max(suppressUntil, Date.now() + CLICK_SUPPRESS_MS);
    multiTimer = setTimeout(function () {
      multiTimer = null;
      releaseMultiIgnore(point);
    }, MULTI_IGNORE_MS);
  }

  // The latch must end the instant the contact count drops below three.
  // Keeping it alive for the full timeout swallows the user's next pinch
  // (they normally try it right after the 3-finger tap), which looks exactly
  // like "pinch zoom stopped working". The timeout is only a dead-man's
  // fallback for the case where WebView sends no further event at all.
  function multiContactGone (e) {
    if (!ignoreMulti) return false;
    var remaining = (e.touches && e.touches.length) || 0;
    if (remaining >= 3) return false;
    releaseMultiIgnore(e.changedTouches && e.changedTouches[0]);
    return true;
  }

  function releaseMultiIgnore (point) {
    if (multiTimer) { clearTimeout(multiTimer); multiTimer = null; }
    ignoreMulti = false;
    draining = false;
    reset(true);
    suppressUntil = Math.max(suppressUntil, Date.now() + CLICK_SUPPRESS_MS);
    pressModsUp();
    clearNativeGesture(point);
  }

  document.addEventListener('touchstart', function (e) {
    if (e.__twSynthetic) return;
    patchHitTests();

    multiContactGone(e);                      // 3 fingers lifted -> resume immediately
    if (e.touches.length >= 3) {
      dropPendingStart();
      pressModsUp();
      // Only arm once: a continuous 3-finger stream must not keep extending
      // the latch forever. The timeout is the guaranteed exit.
      if (!ignoreMulti) armMultiIgnore(e.touches[0] || firstTouch);
      suppressUntil = Math.max(suppressUntil, Date.now() + CLICK_SUPPRESS_MS);
      return;                                 // let the event reach the page
    }
    // ignoreMulti can still be true here only if multiContactGone found >=3
    // remaining contacts on a touchstart with <3 (inconsistent WebView report).
    // In that case stay passive but do not block the pinch bookkeeping.

    if (draining) { stopEvent(e); return; }   // no new finger may leak through
    if (e.touches.length === 1) {
      if (inPaintEditor(e.target)) pressModsDown();
      firstTouch = {clientX: e.touches[0].clientX, clientY: e.touches[0].clientY};
      if (GUARD_PAINT_START && isPaintCanvas(e.target) && e.cancelable &&
          typeof Event === 'function') {
        // Hold the costume-canvas start: paper.js plots a dot on touchstart.
        // Decide replay / discard / commit after drag, second finger, or lift.
        stopEvent(e);
        pendingStart = snapshot(e);
        pendingMoves = [];
        return;
      }
      return;                                 // single finger passes through
    }

    // Second finger down = zoom mode
    var guarded = !!pendingStart;             // was the start held by the guard?
    dropPendingStart();                       // discard the held start, no replay
    draining = true;
    active = true;
    lastDist = dist(e.touches[0], e.touches[1]);
    pendingDist = 0;
    lastCenter = center(e.touches[0], e.touches[1]);
    pendingPanX = 0; pendingPanY = 0;
    if (!guarded) cancelPendingStroke(firstTouch || e.touches[0]);
    stopEvent(e);
  }, {capture: true, passive: false});

  document.addEventListener('touchmove', function (e) {
    if (e.__twSynthetic) return;
    if (multiContactGone(e)) return;   // contact count dropped: release, pass this move through
    if (ignoreMulti) return;   // never treat 3-finger moves as a pinch; let them through

    if (pendingStart) {
      pendingMoves.push(snapshot(e));
      var t0 = e.touches[0];
      var moved = t0 && firstTouch &&
        (Math.abs(t0.clientX - firstTouch.clientX) > MOVE_TOLERANCE ||
         Math.abs(t0.clientY - firstTouch.clientY) > MOVE_TOLERANCE);
      // Drag = drawing mode: replay start + buffered strokes, then stop guarding
      if (moved) flushPendingStart();
      stopEvent(e);                           // block native; replay already covers it
      return;
    }

    if (draining && e.touches.length < 2) { stopEvent(e); return; }
    if (e.touches.length < 2) return;
    if (e.cancelable) e.preventDefault();
    if (BLOCK_SINGLE_POINTER) stopEvent(e);

    if (!active) {
      active = true;
      lastDist = dist(e.touches[0], e.touches[1]);
      pendingDist = 0;
      lastCenter = center(e.touches[0], e.touches[1]);
      pendingPanX = 0; pendingPanY = 0;
      return;
    }
    var d = dist(e.touches[0], e.touches[1]);
    pendingDist += d - lastDist;
    lastDist = d;
    var c = center(e.touches[0], e.touches[1]);
    if (lastCenter) {
      pendingPanX += c.x - lastCenter.x;
      pendingPanY += c.y - lastCenter.y;
    }
    lastCenter = c;

    if (Date.now() - lastDispatch < MIN_INTERVAL_MS) return;
    var zoomed = dispatchZoom(c.x, c.y, c.sx, c.sy);
    var panned = dispatchPan(c.x, c.y, c.sx, c.sy);
    if (zoomed || panned) lastDispatch = Date.now();
  }, {capture: true, passive: false});

  function onEnd (e) {
    if (e.__twSynthetic) return;

    // Three-or-more fingers: keep the event flowing to the page so the WebView
    // input sequence stays paired. Release the latch as soon as the contact
    // count drops below three (or on touchcancel, when the system took over),
    // so the very next pinch works. If WebView drops the final events entirely,
    // armMultiIgnore's timeout is the guaranteed exit.
    if (ignoreMulti) {
      if (e.type === 'touchcancel') {
        releaseMultiIgnore(e.changedTouches && e.changedTouches[0]);
      } else {
        multiContactGone(e);
      }
      return;
    }
    // A system gesture can cancel a two-finger contact without any touchend.
    // Clear draining here too, otherwise all later touchstarts are swallowed.
    if (draining && e.type === 'touchcancel') {
      stopEvent(e);
      draining = false;
      reset(true);
      suppressUntil = Math.max(suppressUntil, Date.now() + CLICK_SUPPRESS_MS);
      pressModsUp();
      return;
    }

    // A tap replays synthetic touch events in commitTap(); keep the locked
    // modifiers down until that replay has reached paper.js.
    if (!pendingStart && (!e.touches || e.touches.length === 0)) pressModsUp();

    // Decision = tap: commit the single dot now
    if (pendingStart) {
      commitTap();
      stopEvent(e);                           // block native touchend and synthetic mouse events
      pressModsUp();
      return;
    }

    if (draining) {
      if (e.touches && e.touches.length > 0) { stopEvent(e); return; }
      if (Math.abs(pendingDist) >= MIN_DELTA_PX) {
        var t = e.changedTouches && e.changedTouches[0];
        if (t) dispatchZoom(t.clientX, t.clientY, t.screenX, t.screenY);
      }
      flushPan();
      stopEvent(e);
      draining = false;
      reset(true);
      return;
    }

    if (active && e.touches && e.touches.length >= 2) {
      lastDist = dist(e.touches[0], e.touches[1]);
      stopEvent(e);
      return;
    }
    if (active && Math.abs(pendingDist) >= MIN_DELTA_PX) {
      var t2 = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
      if (t2) dispatchZoom(t2.clientX, t2.clientY, t2.screenX, t2.screenY);
    }
    if (active) flushPan();
    if (active && e.cancelable) e.preventDefault();
    reset(true);
  }
  document.addEventListener('touchend', onEnd, {capture: true, passive: false});
  document.addEventListener('touchcancel', onEnd, {capture: true, passive: false});

  ['mousedown', 'mousemove', 'mouseup', 'click', 'dblclick',
    'pointerdown', 'pointermove', 'pointerup', 'pointercancel'].forEach(function (type) {
    document.addEventListener(type, blockSinglePointer, true);
  });

  window.addEventListener('resize', function () { patchHitTests(); positionKeybar(); });
  window.addEventListener('orientationchange', function () { patchHitTests(); positionKeybar(); });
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

  // Enabling the addon after a 3-finger gesture happened while it was OFF:
  // clear the unpaired drag the page/WebView is still holding, once, on the
  // next tick. Harmless when there is nothing to clear (throttled + synthetic).
  setTimeout(function () { clearNativeGesture(null); }, 0);

};
