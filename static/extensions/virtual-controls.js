/* TurboWarp unsandboxed extension: user-defined virtual buttons and joysticks. */
(function (Scratch) {
  'use strict';

  if (!Scratch.extensions.unsandboxed) {
    throw new Error('Virtual Controls must be run unsandboxed');
  }

  var BlockType = Scratch.BlockType;
  var ArgumentType = Scratch.ArgumentType;

  var DEAD_ZONE = 0.35;

  var KEY_ALIASES = {
    'space': ' ',
    'enter': 'Enter',
    'up': 'ArrowUp', 'up arrow': 'ArrowUp', 'arrow up': 'ArrowUp',
    'down': 'ArrowDown', 'down arrow': 'ArrowDown', 'arrow down': 'ArrowDown',
    'left': 'ArrowLeft', 'left arrow': 'ArrowLeft', 'arrow left': 'ArrowLeft',
    'right': 'ArrowRight', 'right arrow': 'ArrowRight', 'arrow right': 'ArrowRight',
    'shift': 'Shift', 'control': 'Control', 'ctrl': 'Control', 'alt': 'Alt',
    'escape': 'Escape', 'esc': 'Escape', 'backspace': 'Backspace', 'tab': 'Tab'
  };

  var KEY_INFO = {
    ' ': {code: 'Space', keyCode: 32},
    'Enter': {code: 'Enter', keyCode: 13},
    'ArrowUp': {code: 'ArrowUp', keyCode: 38},
    'ArrowDown': {code: 'ArrowDown', keyCode: 40},
    'ArrowLeft': {code: 'ArrowLeft', keyCode: 37},
    'ArrowRight': {code: 'ArrowRight', keyCode: 39},
    'Shift': {code: 'ShiftLeft', keyCode: 16},
    'Control': {code: 'ControlLeft', keyCode: 17},
    'Alt': {code: 'AltLeft', keyCode: 18},
    'Escape': {code: 'Escape', keyCode: 27},
    'Backspace': {code: 'Backspace', keyCode: 8},
    'Tab': {code: 'Tab', keyCode: 9}
  };

  function normalizeKey (value) {
    var s = String(value == null ? '' : value).trim();
    var lower = s.toLowerCase();
    if (KEY_ALIASES[lower]) return KEY_ALIASES[lower];
    if (/^[a-z]$/i.test(s)) return s;
    if (/^[0-9]$/.test(s)) return s;
    return s;
  }

  function keyLabel (key) {
    return key === ' ' ? 'space' : String(key);
  }

  function keyInfo (key) {
    if (KEY_INFO[key]) return KEY_INFO[key];
    if (/^[a-z]$/i.test(key)) return {code: 'Key' + key.toUpperCase(), keyCode: key.toUpperCase().charCodeAt(0)};
    if (/^[0-9]$/.test(key)) return {code: 'Digit' + key, keyCode: key.charCodeAt(0)};
    return {code: String(key), keyCode: 0};
  }

  function clamp (v, lo, hi) {
    if (isNaN(v)) return lo;
    return Math.max(lo, Math.min(hi, v));
  }

  function finite (v, fallback) {
    var n = Number(v);
    return isFinite(n) ? n : fallback;
  }

  function style (el, props) {
    Object.keys(props).forEach(function (k) { el.style[k] = props[k]; });
  }

  function findStageCanvas () {
    var vm = Scratch.vm;
    var runtime = vm && vm.runtime;
    var renderer = (runtime && runtime.renderer) || (vm && vm.renderer);
    var canvas = renderer && (renderer.canvas || renderer._canvas);
    if (canvas && canvas.isConnected !== false) return canvas;
    return document.querySelector('[class*="stage"] canvas, canvas') || null;
  }

  // Scratch coordinate space: origin at the stage center, y increases upward.
  // The renderer's native size is the logical stage size, including custom
  // stage sizes set with TurboWarp's advanced settings.
  function stageSize () {
    var vm = Scratch.vm;
    var runtime = vm && vm.runtime;
    var renderer = (runtime && runtime.renderer) || (vm && vm.renderer);
    if (renderer && typeof renderer.getNativeSize === 'function') {
      try {
        var n = renderer.getNativeSize();
        if (n && n[0] > 0 && n[1] > 0) return {w: n[0], h: n[1]};
      } catch (e) { /* ignore */ }
    }
    if (runtime && runtime.stageWidth > 0 && runtime.stageHeight > 0) {
      return {w: runtime.stageWidth, h: runtime.stageHeight};
    }
    return {w: 480, h: 360};
  }

  class VirtualControls {
    constructor () {
      this.controls = [];
      this.layer = null;
      this.inner = null;
      this.host = null;
      this.baseW = 0;
      this.baseH = 0;
      this.scaleX = 1;
      this.scaleY = 1;
      this.held = {};
      this.joystickKeys = {
        up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight'
      };
      this._syncing = false;
      this._raf = 0;
      this._ro = null;
      this._canvas = null;
      this._last = '';
      this._stageKey = '';
    }

    getInfo () {
      return {
        id: 'virtualcontrols',
        name: 'Virtual Controls',
        color1: '#4C97FF',
        color2: '#3373CC',
        color3: '#2E62B0',
        menuIconURI: null,
        blockIconURI: null,
        blocks: [
          {
            opcode: 'addButton',
            blockType: BlockType.COMMAND,
            text: 'add button [LABEL] key [KEY] at x: [X] y: [Y] size [SIZE]',
            arguments: {
              LABEL: {type: ArgumentType.STRING, defaultValue: 'A'},
              KEY: {type: ArgumentType.STRING, defaultValue: 'space'},
              X: {type: ArgumentType.NUMBER, defaultValue: 170},
              Y: {type: ArgumentType.NUMBER, defaultValue: -90},
              SIZE: {type: ArgumentType.NUMBER, defaultValue: 56}
            }
          },
          {
            opcode: 'addJoystick',
            blockType: BlockType.COMMAND,
            text: 'add joystick at x: [X] y: [Y] size [SIZE]',
            arguments: {
              X: {type: ArgumentType.NUMBER, defaultValue: -170},
              Y: {type: ArgumentType.NUMBER, defaultValue: -90},
              SIZE: {type: ArgumentType.NUMBER, defaultValue: 110}
            }
          },
          {
            opcode: 'setJoystickKey',
            blockType: BlockType.COMMAND,
            text: 'set joystick [DIRECTION] key [KEY]',
            arguments: {
              DIRECTION: {type: ArgumentType.STRING, menu: 'direction', defaultValue: 'up'},
              KEY: {type: ArgumentType.STRING, defaultValue: 'up'}
            }
          },
          '---',
          {
            opcode: 'clearControls',
            blockType: BlockType.COMMAND,
            text: 'clear virtual controls'
          },
          {
            opcode: 'showControls',
            blockType: BlockType.COMMAND,
            text: 'show virtual controls'
          },
          {
            opcode: 'hideControls',
            blockType: BlockType.COMMAND,
            text: 'hide virtual controls'
          }
        ],
        menus: {
          direction: {
            acceptReporters: true,
            items: ['up', 'down', 'left', 'right']
          }
        }
      };
    }

    /* ---------- coordinate conversion ---------- */

    scratchToPercent (x, y) {
      var ss = stageSize();
      return {
        x: clamp((finite(x, 0) + ss.w / 2) / ss.w * 100, -200, 300),
        y: clamp((ss.h / 2 - finite(y, 0)) / ss.h * 100, -200, 300)
      };
    }

    // One Scratch unit, expressed in pixels of the unscaled inner box.
    scratchToPixels (size) {
      var ss = stageSize();
      return size * ((this.baseW || ss.w) / ss.w);
    }

    /* ---------- stage layer ---------- */

    ensureLayer () {
      var canvas = findStageCanvas();
      if (!canvas || !canvas.parentElement) return null;
      var host = canvas.parentElement;
      if (this.layer && this.layer.parentNode === host && this.inner) return this.layer;

      var layer = document.createElement('div');
      layer.setAttribute('data-virtual-controls', '');
      style(layer, {
        position: 'absolute', pointerEvents: 'none', touchAction: 'none',
        zIndex: '5', overflow: 'hidden', userSelect: 'none', webkitUserSelect: 'none',
        fontFamily: 'sans-serif'
      });
      var inner = document.createElement('div');
      style(inner, {
        position: 'absolute', left: '0', top: '0', transformOrigin: '0 0',
        pointerEvents: 'none'
      });
      layer.appendChild(inner);
      if (!host.style.position || host.style.position === 'static') host.style.position = 'relative';
      host.appendChild(layer);

      this.layer = layer;
      this.inner = inner;
      this.host = host;
      this.baseW = 0;
      this.baseH = 0;
      this._last = '';
      this._stageKey = '';
      this.controls.forEach(function (c) { inner.appendChild(c.el); });
      this.sync();
      this.startSync();
      return layer;
    }

    // Mirror the visible stage rectangle. All controls live in a fixed-size
    // inner box that is scaled to whatever size the stage is displayed at.
    sync () {
      var layer = this.layer;
      if (!layer || !layer.parentNode || !this.inner) return;
      var canvas = findStageCanvas();
      if (!canvas) return;
      var cr = canvas.getBoundingClientRect();
      var hr = this.host.getBoundingClientRect();
      if (!(cr.width > 0) || !(cr.height > 0)) return;
      if (canvas !== this._canvas) {
        this._canvas = canvas;
        if (this._ro) {
          try { this._ro.disconnect(); } catch (e) { /* ignore */ }
          try { this._ro.observe(canvas); } catch (e) { /* ignore */ }
        }
      }
      if (!this.baseW) { this.baseW = cr.width; this.baseH = cr.height; }

      var ss = stageSize();
      var stageKey = ss.w + ',' + ss.h;
      if (stageKey !== this._stageKey) {
        this._stageKey = stageKey;
        this.relayout();
      }

      var sx = cr.width / this.baseW;
      var sy = cr.height / this.baseH;
      var left = cr.left - hr.left;
      var top = cr.top - hr.top;
      var key = cr.width + ',' + cr.height + ',' + left + ',' + top;
      if (key === this._last) return;
      this._last = key;
      style(layer, {
        left: left + 'px', top: top + 'px',
        width: cr.width + 'px', height: cr.height + 'px'
      });
      style(this.inner, {
        width: this.baseW + 'px', height: this.baseH + 'px',
        transform: 'scale(' + sx + ',' + sy + ')'
      });
      this.scaleX = sx;
      this.scaleY = sy;
    }

    relayout () {
      this.controls.forEach(function (c) {
        if (c.relayout) c.relayout();
      });
    }

    startSync () {
      if (this._syncing) return;
      var self = this;
      this._syncing = true;
      var canvas = findStageCanvas();
      if (typeof ResizeObserver === 'function' && canvas) {
        try {
          this._ro = new ResizeObserver(function () { self.sync(); });
          this._ro.observe(canvas);
          this._canvas = canvas;
        } catch (e) { this._ro = null; }
      }
      this._onResize = function () { self.sync(); };
      window.addEventListener('resize', this._onResize);
      // getBoundingClientRect also changes when the stage is scaled by a CSS
      // transform, which a ResizeObserver does not report.
      var loop = function () {
        if (!self._syncing || !self.layer || !self.layer.parentNode) {
          self.stopSync();
          return;
        }
        self.sync();
        self._raf = requestAnimationFrame(loop);
      };
      this._raf = requestAnimationFrame(loop);
    }

    stopSync () {
      this._syncing = false;
      if (this._raf) { cancelAnimationFrame(this._raf); this._raf = 0; }
      if (this._onResize) { window.removeEventListener('resize', this._onResize); this._onResize = null; }
      if (this._ro) {
        try { this._ro.disconnect(); } catch (e) { /* ignore */ }
        this._ro = null;
      }
      this._canvas = null;
    }

    // x and y are Scratch coordinates; sizePx is in inner-box pixels.
    place (el, x, y, sizePx) {
      var p = this.scratchToPercent(x, y);
      style(el, {
        position: 'absolute',
        left: p.x + '%', top: p.y + '%',
        transform: 'translate(-50%, -50%)',
        width: sizePx + 'px', height: sizePx + 'px',
        pointerEvents: 'auto', touchAction: 'none', boxSizing: 'border-box'
      });
    }

    /* ---------- keyboard events ---------- */

    fireKey (type, key) {
      if (!key) return;
      var info = keyInfo(key);
      var ev;
      try {
        ev = new window.KeyboardEvent(type, {
          key: key, code: info.code, bubbles: true, cancelable: true
        });
      } catch (e) {
        ev = document.createEvent('Event');
        ev.initEvent(type, true, true);
      }
      try {
        Object.defineProperty(ev, 'keyCode', {get: function () { return info.keyCode; }});
        Object.defineProperty(ev, 'which', {get: function () { return info.keyCode; }});
      } catch (ignored) { /* read-only properties are fine */ }
      document.dispatchEvent(ev);
    }

    press (key) {
      if (!key || this.held[key]) return;
      this.held[key] = true;
      this.fireKey('keydown', key);
    }

    release (key) {
      if (!key || !this.held[key]) return;
      delete this.held[key];
      this.fireKey('keyup', key);
    }

    releaseAll () {
      var self = this;
      Object.keys(this.held).forEach(function (k) { self.release(k); });
    }

    /* ---------- blocks ---------- */

    addButton (args) {
      var layer = this.ensureLayer();
      if (!layer) return;
      var self = this;
      var key = normalizeKey(args.KEY);
      var x = finite(args.X, 0);
      var y = finite(args.Y, 0);
      var size = clamp(Number(args.SIZE), 24, 200) || 56; // Scratch units
      var el = document.createElement('div');
      style(el, {
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        borderRadius: '50%', background: 'rgba(40, 120, 220, 0.55)',
        border: '2px solid rgba(255, 255, 255, 0.85)', color: '#fff',
        fontWeight: 'bold'
      });
      el.textContent = String(args.LABEL == null ? '' : args.LABEL) || keyLabel(key);
      var relayout = function () {
        var px = self.scratchToPixels(size);
        self.place(el, x, y, px);
        el.style.fontSize = Math.round(px / 3.2) + 'px';
      };
      relayout();
      el.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        e.stopPropagation();
        self.press(key);
        var up = function () {
          self.release(key);
          window.removeEventListener('pointerup', up);
          window.removeEventListener('pointercancel', up);
        };
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
      });
      this.inner.appendChild(el);
      this.controls.push({el: el, relayout: relayout, release: function () { self.release(key); }});
    }

    addJoystick (args) {
      var layer = this.ensureLayer();
      if (!layer) return;
      var self = this;
      var x = finite(args.X, 0);
      var y = finite(args.Y, 0);
      var size = clamp(Number(args.SIZE), 40, 220) || 110; // Scratch units
      var baseRadius = 0;
      var base = document.createElement('div');
      style(base, {
        borderRadius: '50%', background: 'rgba(20, 20, 30, 0.35)',
        border: '2px solid rgba(255, 255, 255, 0.7)'
      });
      var knob = document.createElement('div');
      style(knob, {
        position: 'absolute', left: '50%', top: '50%',
        borderRadius: '50%', background: 'rgba(255, 255, 255, 0.8)',
        pointerEvents: 'none'
      });
      base.appendChild(knob);
      this.inner.appendChild(base);

      var relayout = function () {
        var px = self.scratchToPixels(size);
        self.place(base, x, y, px);
        baseRadius = px * 0.5;
        var knobSize = Math.round(px * 0.42);
        style(knob, {
          width: knobSize + 'px', height: knobSize + 'px',
          marginLeft: '-' + Math.round(knobSize / 2) + 'px',
          marginTop: '-' + Math.round(knobSize / 2) + 'px'
        });
      };
      relayout();

      var pointerId = null;
      var down = {};

      function setDir (d, on) {
        var key = self.joystickKeys[d];
        if (!key) return;
        if (on && !down[d]) { down[d] = true; self.press(key); }
        else if (!on && down[d]) { down[d] = false; self.release(key); }
      }

      function end () {
        ['up', 'down', 'left', 'right'].forEach(function (d) { setDir(d, false); });
        knob.style.transform = '';
        pointerId = null;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
      }

      function move (e) {
        if (pointerId !== null && e.pointerId !== undefined && e.pointerId !== pointerId) return;
        var r = base.getBoundingClientRect();
        // Screen-space radius: pointer coordinates are screen coordinates.
        var screenRadius = (r.width || 1) * 0.5;
        var cx = r.left + r.width / 2;
        var cy = r.top + r.height / 2;
        var dx = (e.clientX - cx) / screenRadius;
        var dy = (e.clientY - cy) / screenRadius;
        var len = Math.sqrt(dx * dx + dy * dy);
        if (len > 1) { dx /= len; dy /= len; }
        setDir('up', dy < -DEAD_ZONE);
        setDir('down', dy > DEAD_ZONE);
        setDir('left', dx < -DEAD_ZONE);
        setDir('right', dx > DEAD_ZONE);
        // Knob lives in the scaled inner box, so use the base-space radius.
        knob.style.transform = 'translate(' + (dx * baseRadius * 0.5) + 'px, ' +
          (dy * baseRadius * 0.5) + 'px)';
      }

      base.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        e.stopPropagation();
        pointerId = e.pointerId === undefined ? -1 : e.pointerId;
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', end);
        window.addEventListener('pointercancel', end);
        move(e);
      });
      this.controls.push({el: base, relayout: relayout, release: end});
    }

    setJoystickKey (args) {
      var d = String(args.DIRECTION).toLowerCase();
      if (!this.joystickKeys.hasOwnProperty(d)) return;
      this.joystickKeys[d] = normalizeKey(args.KEY);
    }

    clearControls () {
      this.releaseAll();
      this.controls.forEach(function (c) {
        if (c.el.parentNode) c.el.parentNode.removeChild(c.el);
      });
      this.controls = [];
      this.stopSync();
      if (this.layer && this.layer.parentNode) this.layer.parentNode.removeChild(this.layer);
      this.layer = null;
      this.inner = null;
      this.host = null;
      this.baseW = 0;
      this.baseH = 0;
      this._stageKey = '';
    }

    showControls () {
      var layer = this.ensureLayer();
      if (layer) layer.style.display = '';
    }

    hideControls () {
      var layer = this.ensureLayer();
      if (layer) layer.style.display = 'none';
    }
  }

  Scratch.extensions.register(new VirtualControls());
})(globalThis.Scratch);
