/* TurboWarp unsandboxed extension: user-defined virtual buttons and joysticks. */
(function (Scratch) {
  'use strict';
  // Captured while this file is being evaluated as a <script>. Used only to
  // let a saved project load the extension again by URL.
  var SCRIPT_URL = (typeof document !== 'undefined' && document.currentScript &&
    document.currentScript.src) || '';
  var EXT_ID = 'virtualcontrols';
  var STORAGE_VERSION = 1;

  if (!Scratch.extensions.unsandboxed) {
    throw new Error('Virtual Controls must be run unsandboxed');
  }

  var BlockType = Scratch.BlockType;
  var ArgumentType = Scratch.ArgumentType;

  var DEAD_ZONE = 0.35;
  var LONG_PRESS_MS = 500;
  var DRAG_TOLERANCE = 10; // screen pixels
  // Holding a control sends repeated keydowns right away until it is released.
  var REPEAT_INTERVAL_MS = 33;
  // A tap must stay down long enough for the VM to sample at least one frame.
  var MIN_HOLD_MS = 60;
  // Keep the boolean reporter true across several VM ticks after a short tap.
  var MIN_OUTPUT_DISPLAY_MS = 150;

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

  // Localization uses TurboWarp's standard extension API: every visible
  // string is Scratch.translate({id, default, description}) and the
  // translations live in a locale -> {id: message} table registered
  // with Scratch.translate.setup(). English is the `default` message so
  // it needs no entries. Chinese is bundled locally because a URL-loaded
  // extension is not in the official gallery's Transifex catalogue;
  // without it `missingTranslation: 'ignore'` would fall back to English.
  // Chinese strings are escaped to keep this source ASCII-only.
  var ZH_CN = {
    'virtualcontrols.category': '\u865a\u62df\u6309\u952e',
    'virtualcontrols.create.button': '\u521b\u5efa\u6309\u94ae',
    'virtualcontrols.create.joystick': '\u521b\u5efa\u6447\u6746',
    'virtualcontrols.blocks.setPosition': '\u8bbe\u7f6e [CONTROL] x: [X] y: [Y]',
    'virtualcontrols.blocks.setSize': '\u8bbe\u7f6e [CONTROL] \u5927\u5c0f [SIZE]',
    'virtualcontrols.blocks.setButtonKey': '\u8bbe\u7f6e [CONTROL] \u6309\u952e [KEY]',
    'virtualcontrols.blocks.setJoystickKey': '\u8bbe\u7f6e [CONTROL] [DIRECTION] \u65b9\u5411\u6309\u952e [KEY]',
    'virtualcontrols.blocks.angle': '[CONTROL] \u7684\u89d2\u5ea6',
    // The boolean block shows only the control's name, so its text is the
    // same placeholder in every language; no wording is translated here.
    'virtualcontrols.blocks.name': '[CONTROL]',
    'virtualcontrols.blocks.show': '\u663e\u793a [CONTROL]',
    'virtualcontrols.blocks.hide': '\u9690\u85cf [CONTROL]',
    'virtualcontrols.menu.noControls': '\uff08\u5148\u521b\u5efa\u4e00\u4e2a\u63a7\u4ef6\uff09',
    'virtualcontrols.menu.rename': '\u91cd\u547d\u540d\u63a7\u4ef6',
    'virtualcontrols.menu.delete': '\u5220\u9664\u63a7\u4ef6\u300c{name}\u300d',
    'virtualcontrols.dialog.newButton': '\u65b0\u6309\u94ae',
    'virtualcontrols.dialog.newJoystick': '\u65b0\u6447\u6746',
    'virtualcontrols.dialog.rename': '\u91cd\u547d\u540d\u63a7\u4ef6',
    'virtualcontrols.dialog.nameLabel': '\u540d\u79f0\uff1a',
    'virtualcontrols.alert.existsButton': '\u5df2\u7ecf\u5b58\u5728\u540d\u4e3a\u300c{name}\u300d\u7684\u6309\u94ae\u3002',
    'virtualcontrols.alert.existsJoystick': '\u5df2\u7ecf\u5b58\u5728\u540d\u4e3a\u300c{name}\u300d\u7684\u6447\u6746\u3002',
    'virtualcontrols.key.space': '\u7a7a\u683c',
    'virtualcontrols.key.any': '\u4efb\u610f\u952e',
  };
  var TRANSLATIONS = {
    'zh-cn': ZH_CN, 'zh': ZH_CN, 'zh-CN': ZH_CN,
    'en': {}
  };

  // Thin wrapper so a missing/broken translate API cannot break the
  // extension. `default` is always the English source string.
  function T (id, defaultText, description, args) {
    var translate = Scratch.translate;
    if (typeof translate === 'function') {
      try {
        return String(translate({id: id, default: defaultText,
          description: description}, args || {}));
      } catch (e) { /* fall through to the English default */ }
    }
    var text = defaultText;
    if (args) Object.keys(args).forEach(function (k) {
      text = text.split('{' + k + '}').join(args[k]);
    });
    return text;
  }

  // The palette is split into a button section and a joystick section, each
  // led by its own create button, like Scratch's variable / list category.
  // They share one implementation per operation (via `func`), but have their
  // own opcodes, menus and slightly different colours so names never cross.
  var SECTIONS = [
    {
      kind: 'addButton',
      createId: 'virtualcontrols.create.button',
      createDefault: 'Create a Button',
      createDesc: 'Button in the palette that creates a new virtual button',
      callbackKey: 'VIRTUAL_CONTROLS_CREATE_BUTTON',
      menu: 'buttons',
      colours: null, // inherit the category colours
      blocks: {
        label: 'buttonLabel', position: 'setButtonPosition', size: 'setButtonSize',
        key: 'setButtonKey', show: 'showButton', hide: 'hideButton'
      }
    },
    {
      kind: 'addJoystick',
      createId: 'virtualcontrols.create.joystick',
      createDefault: 'Create a Joystick',
      createDesc: 'Button in the palette that creates a new virtual joystick',
      callbackKey: 'VIRTUAL_CONTROLS_CREATE_JOYSTICK',
      menu: 'joysticks',
      // Same blue family, a little deeper, like variables vs lists.
      colours: {color1: '#4C82E0', color2: '#3362B8', color3: '#2E559E'},
      blocks: {
        label: 'joystickLabel', position: 'setJoystickPosition', size: 'setJoystickSize',
        key: 'setJoystickKey', angle: 'joystickAngle',
        show: 'showJoystick', hide: 'hideJoystick'
      }
    }
  ];
  // The create buttons are localized, so their current labels are computed
  // on demand rather than frozen at load time.
  function isCreateButtonText (text) {
    return SECTIONS.some(function (s) {
      return T(s.createId, s.createDefault, s.createDesc) === text;
    });
  }
  var LABEL_TYPES = SECTIONS.map(function (s) { return 'virtualcontrols_' + s.blocks.label; });
  var POSITION_TYPES = SECTIONS.map(function (s) { return 'virtualcontrols_' + s.blocks.position; });

  function pointerIdOf (e) {
    return e && e.pointerId !== undefined && e.pointerId !== null ? e.pointerId : null;
  }

  function isAndroidWebView () {
    var ua = window.navigator && window.navigator.userAgent || '';
    return /Android/i.test(ua) &&
      (/\bwv\b/i.test(ua) || /Version\/[\d.]+.*Chrome\/[\d.]+.*Mobile Safari/i.test(ua));
  }
  var ANDROID_WEBVIEW = isAndroidWebView();

  // Blockly.FlyoutButton sizes itself from its text (Field.getCachedWidth +
  // 2 * MARGIN), so "Create a Button" and "Create a Joystick" would be
  // different widths. Native create buttons ("Make a Variable", "Make a
  // List") all use the same message width. Measure that message with the very
  // same API and use it as one fixed width for both of ours.
  function nativeCreateButtonWidth () {
    var B = window.Blockly;
    var F = B && B.FlyoutButton;
    var text = B && B.Msg && (B.Msg.NEW_VARIABLE || B.Msg.NEW_LIST);
    if (!F || !text || !B.Field || typeof B.Field.getCachedWidth !== 'function' ||
        !document.createElementNS) return 0;
    var probe = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    probe.setAttribute('class', 'blocklyText');
    probe.textContent = B.utils && B.utils.replaceMessageReferences ?
      B.utils.replaceMessageReferences(text) : text;
    var w;
    try { w = B.Field.getCachedWidth(probe); } catch (e) { return 0; }
    return w + 2 * (F.MARGIN || 40);
  }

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

  // Coordinates shown in the code area are always whole Scratch units.
  function fmt (v) {
    var n = Number(v);
    return String(isFinite(n) ? Math.round(n) : 0);
  }

  function style (el, props) {
    Object.keys(props).forEach(function (k) { el.style[k] = props[k]; });
  }

  function near (a, b) {
    return Math.abs(Number(a) - Number(b)) < 0.01;
  }

  function workspace () {
    var B = window.Blockly;
    if (!B) return null;
    if (typeof B.getMainWorkspace === 'function') return B.getMainWorkspace();
    return B.mainWorkspace || null;
  }

  function inputBlock (block, name) {
    var inp = block.getInput && block.getInput(name);
    if (!inp || !inp.connection || !inp.connection.targetBlock) return null;
    return inp.connection.targetBlock();
  }

  function inputNumber (block, name) {
    var sh = inputBlock(block, name);
    if (sh && sh.getFieldValue) {
      var v = sh.getFieldValue('NUM');
      if (v !== null && v !== undefined) return v;
    }
    return block.getFieldValue ? block.getFieldValue(name) : null;
  }

  function inputText (block, name) {
    var sh = inputBlock(block, name);
    if (sh && sh.getFieldValue) {
      var v = sh.getFieldValue('TEXT');
      if (v !== null && v !== undefined) return String(v);
    }
    if (block.getFieldValue) {
      var f = block.getFieldValue(name);
      if (f !== null && f !== undefined) return String(f);
    }
    return '';
  }

  function controlName (value, fallback) {
    var name = String(value == null ? '' : value).trim();
    return name || fallback;
  }

  // A button and a joystick may share the same visible name. A control's
  // identity is its kind plus that name, packed into one XML-safe string so
  // it can be a dropdown value: "b:Jump" and "j:Jump" are distinct controls.
  function slotKey (kind, name) {
    return (kind === 'addButton' ? 'b:' : 'j:') + encodeURIComponent(String(name));
  }
  function slotKind (slot) {
    return String(slot).slice(0, 2) === 'b:' ? 'addButton' : 'addJoystick';
  }
  function slotName (slot) {
    var str = String(slot == null ? '' : slot);
    try { return decodeURIComponent(str.slice(2)); } catch (e) { return str; }
  }

  function setInputNumber (block, name, value) {
    var v = fmt(value);
    var sh = inputBlock(block, name);
    if (sh && sh.getField && sh.getField('NUM') && sh.setFieldValue) {
      sh.setFieldValue(v, 'NUM');
    } else if (block.getField && block.getField(name) && block.setFieldValue) {
      block.setFieldValue(v, name);
    }
  }

  // A Scratch variable ellipse is a FieldVariableGetter, not a FieldDropdown.
  // Subclass that exact field so the renderer, XML serializer and context menu
  // treat our reporter the same way, with the control's slot as its value and
  // the visible name as its text. No post-render patching of a dropdown is
  // involved: the field has no box, arrow, arrow width, argument-type styling
  // or click editor from the moment it is constructed.
  function makeControlNameFieldClass (B) {
    var G = B.FieldVariableGetter;
    var Field = B.Field;
    function C (slot) {
      var value = String(slot == null ? '' : slot);
      G.call(this, slotName(value), '', '');
      this.value_ = value;
      this.text_ = slotName(value);
    }
    C.prototype = Object.create(G.prototype);
    C.prototype.constructor = C;
    C.prototype.init = function () {
      if (this.fieldGroup_) return;
      this.setText(slotName(this.value_));
      Field.prototype.init.call(this);
    };
    C.prototype.getValue = function () { return this.value_; };
    C.prototype.setValue = function (slot) {
      var value = String(slot == null ? '' : slot);
      if (value === this.value_) return;
      // A failed change event must never abort the rename: the field's value
      // and its visible text are the single source of truth for this block.
      try {
        var E = B.Events;
        if (this.sourceBlock_ && E && E.isEnabled && E.isEnabled() &&
            (E.BlockChange || E.Change)) {
          var Change = E.BlockChange || E.Change;
          E.fire(new Change(this.sourceBlock_, 'field', this.name, this.value_, value));
        }
      } catch (e) { /* keep the rename going */ }
      this.value_ = value;
      try { this.setText(slotName(value)); } catch (e) {
        this.text_ = slotName(value);
        if (this.textElement_) this.textElement_.textContent = slotName(value);
      }
    };
    // Serialize as a plain <field name="CONTROL">slot</field>, like any other
    // extension field, instead of looking up a Blockly variable model.
    C.prototype.referencesVariables = function () { return false; };
    C.prototype.getVariable = function () { return null; };
    return C;
  }

  function initFieldOnRenderedBlock (f) {
    if (f && typeof f.init === 'function' && !f.fieldGroup_) {
      try { f.init(); } catch (e) { /* ignore */ }
    }
  }

  // A variable reporter is centered because its block JSON has
  // "lastDummyAlign0": "CENTRE" (blocks_vertical/data.js). Extension
  // reporters have no such alignment, and BlockSvg.render adds a GRID_UNIT
  // offset for isScratchExtension reporters. Reproduce the variable layout.
  function makeVariableStyle (block, align, C) {
    block.isScratchExtension = false;
    if (typeof align === 'number' && block.inputList.length) {
      block.inputList[0].align = align;
    }
    if (!C) return;
    for (var i = 0; i < block.inputList.length; i++) {
      var row = block.inputList[i].fieldRow;
      for (var j = 0; j < row.length; j++) {
        var old = row[j];
        if (!old || old.name !== 'CONTROL' || old instanceof C) continue;
        var f = new C(String(old.getValue ? old.getValue() : old.value_ || ''));
        f.name = 'CONTROL';
        if (f.setSourceBlock) f.setSourceBlock(block);
        else f.sourceBlock_ = block;
        row[j] = f;
      }
    }
  }

  function canvasVisible (c) {
    try {
      var r = c && c.getBoundingClientRect && c.getBoundingClientRect();
      return !!(r && r.width > 0 && r.height > 0);
    } catch (e) { return false; }
  }

  function findStageCanvas () {
    var vm = Scratch.vm;
    var runtime = vm && vm.runtime;
    var renderer = (runtime && runtime.renderer) || (vm && vm.renderer);
    var canvas = renderer && (renderer.canvas || renderer._canvas);
    // Switching to the project page keeps the editor's DOM around but hidden.
    // A detached or zero-sized renderer canvas must not become the host.
    if (canvas && canvas.isConnected !== false && canvasVisible(canvas)) return canvas;
    var list = document.querySelectorAll ?
      document.querySelectorAll('[class*="stage"] canvas, canvas') : [];
    var stale = null;
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c && c.isConnected === false) continue;
      if (canvasVisible(c)) return c;
      if (!stale) stale = c;
    }
    if (stale) return stale;
    return canvas && canvas.isConnected !== false ? canvas : null;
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
      this.controls = {}; // name -> control record
      this.layer = null;
      this.inner = null;
      this.host = null;
      this.baseW = 0;
      this.baseH = 0;
      this.scaleX = 1;
      this.scaleY = 1;
      this.held = {}; // key -> {users, repeat, release, since}
      this._syncing = false;
      this._raf = 0;
      this._ro = null;
      this._canvas = null;
      this._last = '';
      this._stageKey = '';
      this._drag = null;
      this.flyoutValues = {}; // control name -> {x, y}
      this.flyoutHooked = null;
      this.activePointers = {}; // observed pointers, never used to end a session
      this.activeTouches = {}; // touch identifier -> last native touch point
      this.sessions = {}; // pointerId -> {end, move, el, wantsMove, lastX, lastY}
      this._restoring = false;
      this._savedSig = '';
      this._restoredSig = '';
      this._tick = 0;
      this._flyoutDirty = true;
      this._connectReflow = [];
      this._connectReflowRaf = 0;
      var self = this;

      // Block definitions and the first flyout are created as soon as the
      // extension is registered. Install the block/field hooks synchronously;
      // waiting for the first animation frame leaves those blocks with the
      // original dropdown rendering forever.
      this.setupTranslations();
      this.installControlNameField();
      this.installProjectHooks();
      // The toolbox can be rebuilt (and flyout.show called) synchronously
      // right after an extension registers. Install the show hook now, not in
      // the first animation frame, or that initial show slips through and the
      // two create buttons never appear until some later refresh.
      try { this.ensureFlyoutHook(); } catch (e) { /* ignore */ }
      var runtime = Scratch.vm && Scratch.vm.runtime;
      if (runtime && typeof runtime.on === 'function') {
        runtime.on('PROJECT_LOADED', function () { self.restoreFromStorage(); });
      }

      // The flyout may not exist yet, and TurboWarp can rebuild it later.
      // Keep the extension's toolbox hook installed without blocking anything.
      var hookLoop = function () {
        self._tick++;
        try {
          // Second, independent chain: a view switch can unmount the stage
          // host entirely. Re-attach the layer when the canvas comes back.
          if (self._tick % 6 === 0) self.ensureLayer();
          self.ensureFlyoutHook();
          // Block definitions can be registered after this extension loaded.
          try { self.installControlNameField(); } catch (e) { /* ignore */ }
          var sweep = self._tick % 120 === 0;
          if (self._flyoutDirty) {
            self.syncFlyoutDefaults();
            self._flyoutDirty = false;
            self.fixExistingLabelBlocks();
          }
          if (sweep) self.fixExistingLabelBlocks();
          if (sweep) self.removeStaleMonitors();
        } catch (e) { /* keep the loop alive */ }
        self._hookRaf = requestAnimationFrame(hookLoop);
      };
      this._hookRaf = requestAnimationFrame(hookLoop);
      this.installPointerTracker();
      window.addEventListener('blur', function () { self.endAllSessions(); });
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) self.endAllSessions();
      });
      // A project may finish loading after an extension loaded from its own
      // extensionURLs, so try once now and again on PROJECT_LOADED.
      this.restoreFromStorage();
      // The sync loop is permanent: it must survive a project-page view that
      // removes the stage DOM, otherwise nothing restarts it on the way back.
      this.startSync();
    }

    /* ---------- project persistence ---------- */

    // TurboWarp's scratch-vm serializes runtime.extensionStorage into the
    // project's top-level "extensionStorage" field, keyed by extension ID.
    // See src/serialization/sb3.js (serializeExtensionStorage) and
    // src/engine/runtime.js. Only JSON-serializable values are stored.
    projectData () {
      var self = this;
      var controls = Object.keys(this.controls).map(function (slot) {
        var c = self.controls[slot].cfg;
        var out = {
          kind: c.opcode === 'addButton' ? 'button' : 'joystick',
          name: c.name, x: c.x, y: c.y, size: c.size,
          visible: c.visible !== false
        };
        if (c.opcode === 'addButton') {
          out.key = c.key;
          if (self.controls[slot].label) out.label = self.controls[slot].label.textContent;
        } else {
          out.joystickKeys = Object.assign({}, c.joystickKeys);
        }
        return out;
      });
      return {
        v: STORAGE_VERSION,
        controls: controls,
        flyoutValues: Object.assign({}, this.flyoutValues)
      };
    }

    saveState () {
      if (this._restoring) return;
      var data = this.projectData();
      var sig;
      try { sig = JSON.stringify(data); } catch (e) { return; }
      if (sig === this._savedSig) return;
      this._savedSig = sig;
      var runtime = Scratch.vm && Scratch.vm.runtime;
      if (!runtime) return;
      if (!runtime.extensionStorage || typeof runtime.extensionStorage !== 'object') {
        runtime.extensionStorage = {};
      }
      runtime.extensionStorage[EXT_ID] = data;
    }

    // The VM only saves extensionStorage entries whose ID appears in the
    // project's extension list, and only reloads an extension when that list
    // names it. Both are derived from blocks in the project, so a project
    // built only by clicking the two create buttons would otherwise lose all
    // of its controls. Rewrite the serialized JSON to keep our entry and to
    // record the extension URL; this is the same hook point used by
    // vm.saveProjectSb3(), vm.toJSON() and the packager.
    extensionURL () {
      var vm = Scratch.vm;
      try {
        var m = vm && vm.extensionManager && vm.extensionManager.getExtensionURLs;
        var urls = typeof m === 'function' ? m.call(vm.extensionManager) : null;
        if (urls && typeof urls[EXT_ID] === 'string') return urls[EXT_ID];
      } catch (e) { /* ignore */ }
      return SCRIPT_URL;
    }

    // Register the bundled translations through the official extension API.
    // TurboWarp's createTranslate() installs its own LOCALE_CHANGED handler
    // that calls translate.setup({}) and clears the table; ours is registered
    // later, so it runs afterwards and restores the table before the VM's
    // refreshBlocks() rebuilds the block definitions.
    setupTranslations () {
      var translate = Scratch.translate;
      if (!translate || typeof translate.setup !== 'function') return;
      try { translate.setup(TRANSLATIONS); } catch (e) { return; }
      var runtime = Scratch.vm && Scratch.vm.runtime;
      if (!runtime || typeof runtime.on !== 'function' || runtime._vcL10nHooked) return;
      runtime._vcL10nHooked = true;
      var self = this;
      runtime.on('LOCALE_CHANGED', function () {
        try { translate.setup(TRANSLATIONS); } catch (e) { /* ignore */ }
        try { self.refreshToolbox(); } catch (e) { /* ignore */ }
      });
    }

    installProjectHooks () {
      var vm = Scratch.vm;
      var self = this;
      if (!vm || typeof vm.toJSON !== 'function' || vm.toJSON._vcWrapped) return;
      var orig = vm.toJSON;
      var wrapped = function () {
        var str = orig.apply(this, arguments);
        // A single-sprite export has a targetId argument and must stay clean.
        if (arguments.length && arguments[0]) return str;
        try {
          var obj = JSON.parse(str);
          var data = self.projectData();
          var storage = obj.extensionStorage && typeof obj.extensionStorage === 'object' ?
            obj.extensionStorage : (obj.extensionStorage = {});
          if (data.controls.length) {
            storage[EXT_ID] = data;
            var url = self.extensionURL();
            // A blob:/data: URL is not reusable in another session and would
            // make the project fail to load; skip the extension list then.
            if (/^https?:\/\//i.test(url)) {
              if (!Array.isArray(obj.extensions)) obj.extensions = [];
              if (obj.extensions.indexOf(EXT_ID) === -1) obj.extensions.push(EXT_ID);
              var urls = obj.extensionURLs && typeof obj.extensionURLs === 'object' ?
                obj.extensionURLs : (obj.extensionURLs = {});
              urls[EXT_ID] = url;
            }
          } else {
            delete storage[EXT_ID];
            if (Object.keys(storage).length === 0) delete obj.extensionStorage;
          }
          return JSON.stringify(obj);
        } catch (e) { return str; }
      };
      wrapped._vcWrapped = true;
      vm.toJSON = wrapped;
    }

    restoreFromStorage () {
      var runtime = Scratch.vm && Scratch.vm.runtime;
      var storage = runtime && runtime.extensionStorage;
      var data = storage && storage[EXT_ID];
      if (!data || !Array.isArray(data.controls)) return;
      var sig;
      try { sig = JSON.stringify(data); } catch (e) { return; }
      if (sig === this._restoredSig && Object.keys(this.controls).length) return;
      this._restoredSig = sig;
      this._restoring = true;
      try {
        this.clearControls();
        for (var i = 0; i < data.controls.length; i++) {
          var c = data.controls[i];
          var name = controlName(c.name, '');
          if (!name) continue;
          if (c.kind === 'button') {
            this.addButton({NAME: name, LABEL: c.label == null ? name : c.label,
              KEY: c.key == null ? 'space' : c.key, X: c.x, Y: c.y, SIZE: c.size});
          } else if (c.kind === 'joystick') {
            this.addJoystick({NAME: name, X: c.x, Y: c.y, SIZE: c.size});
            var rec = this.controls[slotKey('addJoystick', name)];
            if (rec && c.joystickKeys) {
              Object.assign(rec.cfg.joystickKeys, c.joystickKeys);
            }
          } else continue;
          var slot = slotKey(c.kind === 'button' ? 'addButton' : 'addJoystick', name);
          this.setControlVisible(this.controlId(slot), c.visible !== false);
        }
        var fv = data.flyoutValues;
        this.flyoutValues = (fv && typeof fv === 'object') ? Object.assign({}, fv) : {};
        this.syncFlyoutDefaults();
      } catch (e) { /* keep the editor usable */ }
      this._restoring = false;
      this.refreshToolbox();
      this.saveState();
      // The restored state is now the storage's signature too, so a later
      // PROJECT_LOADED for the same project does not rebuild every control.
      try { this._restoredSig = JSON.stringify(this.projectData()); } catch (e) { /* ignore */ }
    }

    getInfo () {
      var blocks = [];
      SECTIONS.forEach(function (section) {
        var op = section.blocks;
        var colours = section.colours;
        function push (opcode, func, text, args, isReporter, extra) {
          var item = {
            opcode: opcode,
            func: func,
            blockType: isReporter ? BlockType.REPORTER : BlockType.COMMAND,
            text: text,
            hideFromPalette: true,
            arguments: Object.assign({
              CONTROL: {type: ArgumentType.STRING, menu: section.menu}
            }, args || {})
          };
          if (extra) Object.assign(item, extra);
          if (colours) {
            item.color1 = colours.color1;
            item.color2 = colours.color2;
            item.color3 = colours.color3;
          }
          blocks.push(item);
        }
        // A hexagonal boolean reporter: it reports whether this control is
        // currently sending any key. It has no inputs, so TurboWarp's
        // _buildBlockJSON gives it checkboxInFlyout = true (BOOLEAN is
        // included alongside REPORTER there); the checkbox still toggles the
        // control's visibility like a variable monitor checkbox.
        push(op.label, 'controlPressed',
          T('virtualcontrols.blocks.name', '[CONTROL]',
            'Boolean reporter showing only the control name, true while it sends a key'),
          null, true, {blockType: BlockType.BOOLEAN});
        push(op.position, 'setPosition', T('virtualcontrols.blocks.setPosition', 'set [CONTROL] x: [X] y: [Y]', 'Command that sets a control position'), {
          X: {type: ArgumentType.NUMBER, defaultValue: 0},
          Y: {type: ArgumentType.NUMBER, defaultValue: 0}
        });
        push(op.size, 'setSize', T('virtualcontrols.blocks.setSize', 'set [CONTROL] size [SIZE]', 'Command that sets a control size'), {
          SIZE: {type: ArgumentType.NUMBER, defaultValue: 100}
        });
        if (section.kind === 'addButton') {
          push(op.key, 'setButtonKey', T('virtualcontrols.blocks.setButtonKey', 'set [CONTROL] key [KEY]', 'Command that sets the keyboard key sent by a button'), {
            KEY: {type: ArgumentType.STRING, defaultValue: 'space'}
          });
        } else {
          // DIRECTION is a plain dropdown field so it stays editable instead
          // of rendering as an opaque reporter input.
          push(op.key, 'setJoystickKey', T('virtualcontrols.blocks.setJoystickKey', 'set [CONTROL] [DIRECTION] key [KEY]', 'Command that sets one direction key of a joystick'), {
            DIRECTION: {type: ArgumentType.STRING, menu: 'direction', defaultValue: 'up'},
            KEY: {type: ArgumentType.STRING, defaultValue: 'up arrow'}
          });
          // Like "x position of [Sprite v]": a reporter with a square
          // dropdown for the joystick name. disableMonitor keeps the VM's
          // _buildBlockJSON from adding a variable-style checkbox to it.
          push(op.angle, 'joystickAngle', T('virtualcontrols.blocks.angle', 'angle of [CONTROL]', 'Reporter for the angle a joystick is pushed in'), null, true,
            {disableMonitor: true});
        }
        push(op.show, 'showControls', T('virtualcontrols.blocks.show', 'show [CONTROL]', 'Command that shows one control'));
        push(op.hide, 'hideControls', T('virtualcontrols.blocks.hide', 'hide [CONTROL]', 'Command that hides one control'));
      });
      // Scratch's "key pressed?" uses a shadow reporter for its key menu, so
      // the menu is a round ellipse rather than a square dropdown field.
      // Register our own so the option list can be customized.
      blocks.push({
        opcode: 'keyOption',
        func: 'keyOption',
        blockType: BlockType.REPORTER,
        text: '[KEY_OPTION]',
        hideFromPalette: true,
        arguments: {
          KEY_OPTION: {type: ArgumentType.STRING, menu: 'keys', defaultValue: 'space'}
        }
      });
      return {
        id: 'virtualcontrols',
        name: T('virtualcontrols.category', 'Virtual Controls', 'Name of the extension category in the block palette'),
        color1: '#4C97FF',
        color2: '#3373CC',
        color3: '#2E62B0',
        menuIconURI: null,
        blockIconURI: null,
        // The palette is generated dynamically, exactly like the variable
        // category, so every block is hidden from the static toolbox XML.
        blocks: blocks,
        menus: {
          // Dynamic menus, like the variable dropdown in Scratch. Separate
          // menus keep button-only and joystick-only blocks from crossing.
          control: {acceptReporters: false, items: 'controlMenu'},
          buttons: {acceptReporters: false, items: 'buttonMenu'},
          joysticks: {acceptReporters: false, items: 'joystickMenu'},
          direction: {acceptReporters: false, items: 'directionMenu'},
          // The elliptical shadow's field, like the "key pressed?" dropdown.
          keys: {acceptReporters: false, items: 'keyMenu'}
        }
      };
    }

    // Slot keys, sorted by visible name as Blockly.DataCategory does with
    // compareByName. 'kind' is null for all controls, or a kind to filter.
    namesOf (kind) {
      var self = this;
      var slots = Object.keys(this.controls).filter(function (s) {
        return !kind || self.controls[s].opcode === kind;
      });
      slots.sort(function (a, b) {
        return slotName(a).localeCompare(slotName(b), undefined,
          {sensitivity: 'base', numeric: true}) || String(a).localeCompare(String(b));
      });
      return slots;
    }

    menuItems (slots) {
      if (!slots.length) return [{text: T('virtualcontrols.menu.noControls', '(create a control first)', 'Hint shown in a dropdown when no controls exist'), value: ''}];
      return slots.map(function (s) { return {text: slotName(s), value: s}; });
    }

    controlMenu () { return this.menuItems(this.namesOf(null)); }
    buttonMenu () { return this.menuItems(this.namesOf('addButton')); }
    joystickMenu () { return this.menuItems(this.namesOf('addJoystick')); }

    // Direction choices display as arrow glyphs, keeping the internal values
    // used by cfg.joystickKeys.
    directionMenu () {
      return [
        {text: '\u2191', value: 'up'},
        {text: '\u2193', value: 'down'},
        {text: '\u2192', value: 'right'},
        {text: '\u2190', value: 'left'}
      ];
    }

    // Ordered like Scratch's key menu, then the extra keys at the very end.
    // "any" sits between the arrow keys and the digits. Values are Scratch
    // key names; normalizeKey() maps them to DOM KeyboardEvent.key values.
    keyMenu () {
      var B = window.Blockly;
      var anyText = B && B.Msg &&
        (B.Msg.SENSING_KEYOPTION_ANY || B.Msg.SENSING_KEYOPTIONS_ANY) || T('virtualcontrols.key.any', 'any', 'The any-key option in the key dropdown');
      var items = [
        {text: T('virtualcontrols.key.space', 'space', 'The space key option in the key dropdown'), value: 'space'},
        {text: '\u2191', value: 'up arrow'},
        {text: '\u2193', value: 'down arrow'},
        {text: '\u2192', value: 'right arrow'},
        {text: '\u2190', value: 'left arrow'},
        {text: anyText, value: 'any'}
      ];
      for (var i = 0; i <= 9; i++) items.push({text: String(i), value: String(i)});
      for (var c = 97; c <= 122; c++) {
        var ch = String.fromCharCode(c);
        items.push({text: ch, value: ch});
      }
      ['enter', 'shift', 'control', 'alt', 'escape', 'backspace', 'tab'].forEach(function (k) {
        items.push({text: k, value: k});
      });
      return items;
    }

    keyOption (args) { return String((args && args.KEY_OPTION) || ''); }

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

    /* ---------- code area flyout defaults ---------- */

    // Layout dragging is available only when the code area is really on
    // screen. In fullscreen / player mode the editor DOM often stays in the
    // document with a nonzero rect, so hit-testing is required.
    isEditorLayout () {
      if (document.fullscreenElement || document.webkitFullscreenElement) return false;
      var ws = workspace();
      if (!ws) return false;
      var div = (ws.getInjectionDiv && ws.getInjectionDiv()) ||
        (ws.getParentSvg && ws.getParentSvg() && ws.getParentSvg().parentNode);
      if (!div || !div.getBoundingClientRect) return false;
      var r = div.getBoundingClientRect();
      if (!(r.width > 0) || !(r.height > 0)) return false;
      if (r.right <= 0 || r.bottom <= 0 || r.left >= window.innerWidth ||
          r.top >= window.innerHeight) return false;

      // A fullscreen stage covers the whole viewport, including the code area.
      var canvas = findStageCanvas();
      if (canvas && canvas.getBoundingClientRect) {
        var cr = canvas.getBoundingClientRect();
        if (cr.width >= window.innerWidth * 0.9 && cr.height >= window.innerHeight * 0.9) return false;
      }
      if (!document.elementFromPoint) return true;
      var x = r.left + Math.min(r.width / 2, 40);
      var y = r.top + Math.min(r.height / 2, 40);
      var hit = document.elementFromPoint(x, y);
      return !!(hit && (hit === div || (div.contains && div.contains(hit))));
    }

    // The left code area is the flyout of the main workspace. Its blocks are
    // templates; blocks already dragged into the middle are never touched.
    flyoutWorkspace () {
      var ws = workspace();
      var flyout = ws && ws.getFlyout && ws.getFlyout();
      if (!flyout) return null;
      var fws = flyout.getWorkspace ? flyout.getWorkspace() : null;
      fws = fws || flyout.workspace_ || flyout.targetWorkspace_ || null;
      return (fws && typeof fws.getAllBlocks === 'function') ? fws : null;
    }

    // Scratch's variable category is a dynamic flyout: see
    // Blockly.DataCategory in scratch-blocks/core/data_category.js. It sorts
    // names, adds a create button, then adds one reporter per variable and
    // the operation blocks only when at least one variable exists. We mirror
    // that here by replacing our category's section of flyout.show()'s flat
    // xmlList every time the toolbox is rebuilt.
    // Wrap Blockly's flyout prototype once, synchronously. TurboWarp can
    // replace the flyout instance and immediately call show() on it in the
    // same task (refreshBlocks -> toolbox update); an instance-level wrapper
    // installed from a rAF loop always races that and loses intermittently.
    // Hooking the prototype covers every present and future instance.
    installFlyoutPrototypeHook () {
      var B = window.Blockly;
      if (!B) return false;
      var proto = (B.VerticalFlyout && B.VerticalFlyout.prototype) ||
        (B.Flyout && B.Flyout.prototype) || null;
      if (!proto || typeof proto.show !== 'function') return false;
      if (proto.show._vcWrapped) return true;
      var origShow = proto.show;
      var self = this;
      var wrapped = function (xmlList) {
        self._lastXmlList = xmlList ? xmlList.slice() : null;
        self._flyoutDirty = true;
        var result = origShow.call(this, self.addCreateButtons(xmlList, this));
        // Blocks in a freshly populated flyout were just constructed; bring
        // them onto the variable reporter's layout immediately.
        try { self.fixExistingLabelBlocks(); } catch (e) { /* ignore */ }
        return result;
      };
      wrapped._vcWrapped = true;
      proto.show = wrapped;
      return true;
    }

    ensureFlyoutHook () {
      // The prototype hook does not need a live flyout, so install it even if
      // getFlyout() is not ready yet during extension registration.
      var onPrototype = false;
      try { onPrototype = this.installFlyoutPrototypeHook(); } catch (e) { /* ignore */ }
      var ws = workspace();
      var flyout = ws && ws.getFlyout && ws.getFlyout();
      if (!flyout) return;
      var fws = this.flyoutWorkspace();
      var self = this;
      // Fallback for builds where the flyout defines show() as an own
      // property, or Blockly's flyout prototype is unavailable. Nothing else
      // in this method may prevent the create buttons.
      if (!flyout._vcShowWrapped && typeof flyout.show === 'function' &&
          (!onPrototype || Object.prototype.hasOwnProperty.call(flyout, 'show'))) {
        var origShow = flyout.show;
        flyout.show = function (xmlList) {
          self._lastXmlList = xmlList ? xmlList.slice() : null;
          self._flyoutDirty = true;
          var result = origShow.call(this, self.addCreateButtons(xmlList, this));
          try { self.fixExistingLabelBlocks(); } catch (e) { /* ignore */ }
          return result;
        };
        flyout._vcShowWrapped = true;
      }
      if (!this.flyoutHooked || this.flyoutHooked.flyout !== flyout ||
          this.flyoutHooked.ws !== fws) {
        this.registerCallbacks(flyout);
        if (fws && typeof fws.addChangeListener === 'function') {
          fws.addChangeListener(function () {
            // A rebuilt flyout must show the saved coordinates immediately.
            self.syncFlyoutDefaults();
            self._flyoutDirty = false;
          });
        }
        this.flyoutHooked = {flyout: flyout, ws: fws};
      }
      // These are optional enhancements. A version difference that makes
      // either throw must never break the create buttons or the rAF loop.
      // Connecting a freshly built reporter to an input makes the parent
      // compute its connection from the child's previous width. One render
      // of the child bubbles up the parent chain and settles it. This is
      // driven by the move/create event, not a per-frame scan.
      try { this.installConnectionReflow(); } catch (e) { /* ignore */ }
      try { this.installCheckboxHooks(flyout); } catch (e) { /* ignore */ }
      try { this.installButtonWidthHook(); } catch (e) { /* ignore */ }
      try { this.installControlNameField(); } catch (e) { /* ignore */ }
      try { this.installContextMenu(); } catch (e) { /* ignore */ }
    }

    registerCallbacks (flyout) {
      var ws = workspace();
      var targets = [flyout && flyout.targetWorkspace_, ws];
      var self = this;
      for (var t = 0; t < targets.length; t++) {
        var target = targets[t];
        if (!target || typeof target.registerButtonCallback !== 'function') continue;
        target.registerButtonCallback('VIRTUAL_CONTROLS_CREATE_BUTTON', function () {
          self.createButton();
        });
        target.registerButtonCallback('VIRTUAL_CONTROLS_CREATE_JOYSTICK', function () {
          self.createJoystick();
        });
      }
    }

    isOurLabel (x) {
      if (!x || typeof x === 'string' || !x.getAttribute) return false;
      var id = x.getAttribute('id') || '';
      var text = x.getAttribute('text') || '';
      return /virtualcontrols/i.test(id) || /virtual controls/i.test(text) ||
        text === T('virtualcontrols.category', 'Virtual Controls', 'Name of the extension category in the block palette');
    }

    isCategoryLabel (x) {
      return !!x && typeof x !== 'string' && x.getAttribute &&
        (x.getAttribute('category-label') === 'true' || /label/i.test(x.tagName || ''));
    }

    element (tag, attrs, children) {
      var e = document.createElement(tag);
      Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
      (children || []).forEach(function (c) { e.appendChild(c); });
      return e;
    }

    fieldNode (name, value) {
      var f = this.element('field', {name: name});
      f.textContent = String(value);
      return f;
    }

    valueNode (name, shadowType, fieldName, value) {
      return this.element('value', {name: name}, [
        this.element('shadow', {type: shadowType}, [this.fieldNode(fieldName, value)])
      ]);
    }

    buttonNode (text, key) {
      return this.element('button', {text: text, callbackKey: key});
    }

    // One boolean reporter per control, with the id that the flyout's
    // checkbox uses.
    reporterNode (slot, labelOpcode) {
      return this.element('block', {
        type: 'virtualcontrols_' + labelOpcode,
        id: this.controlId(slot),
        gap: '10'
      }, [this.fieldNode('CONTROL', slot)]);
    }

    commandNode (opcode, slot, values, fields) {
      var children = slot === null ? [] : [this.fieldNode('CONTROL', slot)];
      (fields || []).forEach(function (f) {
        children.push(this.fieldNode(f[0], f[1]));
      }, this);
      (values || []).forEach(function (v) {
        children.push(this.valueNode(v[0], v[1], v[2], v[3]));
      }, this);
      return this.element('block', {type: 'virtualcontrols_' + opcode, gap: '10'}, children);
    }

    // Like DataCategory: each section starts with its own create button, then
    // one reporter per name, then its operation blocks. The first name in
    // alphabetical order is the default selected in every dropdown, and only
    // names of that section's kind ever appear in those dropdowns.
    categoryContents () {
      var out = [];
      var self = this;
      SECTIONS.forEach(function (section, index) {
        if (index) out.push(self.element('sep', {gap: '24'}));
        out.push(self.buttonNode(T(section.createId, section.createDefault, section.createDesc), section.callbackKey));
        var op = section.blocks;
        var names = self.namesOf(section.kind);
        if (!names.length) return;
        var i;
        for (i = 0; i < names.length; i++) out.push(self.reporterNode(names[i], op.label));
        out[out.length - 1].setAttribute('gap', '28');
        var first = names[0];
        var rec = self.controls[first];
        var v = self.flyoutValues[first] || (rec && rec.cfg) || {x: 0, y: 0};
        out.push(self.commandNode(op.position, first, [
          ['X', 'math_number', 'NUM', fmt(v.x)],
          ['Y', 'math_number', 'NUM', fmt(v.y)]
        ]));
        out.push(self.commandNode(op.size, first, [
          ['SIZE', 'math_number', 'NUM', rec ? rec.cfg.size : 100]
        ]));
        if (section.kind === 'addButton') {
          out.push(self.commandNode(op.key, first, [
            ['KEY', 'virtualcontrols_keyOption', 'KEY_OPTION', 'space']
          ]));
        } else {
          out.push(self.commandNode(op.key, first, [
            ['KEY', 'virtualcontrols_keyOption', 'KEY_OPTION', 'up arrow']
          ], [['DIRECTION', 'up']]));
          out.push(self.commandNode(op.angle, first));
        }
        out.push(self.commandNode(op.show, first));
        out.push(self.commandNode(op.hide, first));
      });
      return out;
    }

    addCreateButtons (xmlList, flyout) {
      if (!xmlList || !xmlList.length) return xmlList;
      if (typeof flyout !== 'undefined') this.registerCallbacks(flyout);
      var list = [];
      var i;
      for (i = 0; i < xmlList.length; i++) {
        var x = xmlList[i];
        if (typeof x === 'string') { list.push(x); continue; }
        var key = x && x.getAttribute && x.getAttribute('callbackKey');
        if (key && /^VIRTUAL_CONTROLS_/.test(key)) continue;
        list.push(x);
      }
      var labelIndex = -1;
      for (i = 0; i < list.length; i++) {
        if (this.isOurLabel(list[i])) { labelIndex = i; break; }
      }
      // Fallback: put the generated content before our first block.
      if (labelIndex < 0) {
        for (i = 0; i < list.length; i++) {
          var type = list[i] && list[i].getAttribute && list[i].getAttribute('type');
          if (type && /^virtualcontrols_/.test(type)) { labelIndex = i - 1; break; }
        }
      }
      // Every palette block has hideFromPalette: true, so with a dynamic
      // category string there may be neither a label node nor an extension
      // block to anchor to. Recognize the category string itself.
      if (labelIndex < 0) {
        for (i = 0; i < list.length; i++) {
          if (typeof list[i] === 'string' && /virtualcontrols/i.test(list[i].replace(/[^a-z0-9]/gi, ''))) {
            labelIndex = i; break;
          }
        }
      }
      if (labelIndex < 0) return list;
      var end = list.length;
      for (i = labelIndex + 1; i < list.length; i++) {
        if (this.isCategoryLabel(list[i])) { end = i; break; }
      }
      this._vcInjected = true;
      return list.slice(0, labelIndex + 1).concat(this.categoryContents(), list.slice(end));
    }

    // Replay the last flyout xmlList instead of updating the toolbox: it
    // refreshes our category without resetting the selected category.
    refreshToolbox () {
      var ws = workspace();
      var flyout = ws && ws.getFlyout && ws.getFlyout();
      if (flyout && this._lastXmlList && typeof flyout.show === 'function') {
        this._flyoutDirty = true;
        try { flyout.show(this._lastXmlList.slice()); } catch (e) { /* ignore */ }
      }
    }

    controlId (slot) { return 'vc_' + encodeURIComponent(String(slot)); }
    isControlId (id) { return /^vc_/.test(String(id || '')); }
    controlById (id) {
      var slot;
      try { slot = decodeURIComponent(String(id).slice(3)); } catch (e) { return null; }
      return this.controls[slot] || null;
    }

    // A REPORTER or BOOLEAN block with no inputs gets checkboxInFlyout = true
    // from TurboWarp's runtime (see _buildBlockJSON, where BOOLEAN is handled
    // next to REPORTER). Wire that checkbox to the visibility of the matching
    // control, like a variable monitor checkbox.
    installCheckboxHooks (flyout) {
      var B = window.Blockly;
      var VF = B && B.VerticalFlyout;
      var self = this;
      // scratch-gui assigns this static function when it builds the VM's
      // ScratchBlocks object; re-wrap it if that ever happens again.
      if (VF && typeof VF.getCheckboxState === 'function' &&
          !VF.getCheckboxState._vcWrapped) {
        var origGet = VF.getCheckboxState;
        var wrapped = function (blockId) {
          if (self.isControlId(blockId)) {
            var rec = self.controlById(blockId);
            return rec ? rec.cfg.visible !== false : false;
          }
          return origGet ? origGet(blockId) : false;
        };
        wrapped._vcWrapped = true;
        VF.getCheckboxState = wrapped;
      }
      if (flyout && !flyout._vcCheckboxSetHooked && typeof flyout.setCheckboxState === 'function') {
        var origSet = flyout.setCheckboxState;
        flyout.setCheckboxState = function (blockId, value) {
          if (self.isControlId(blockId)) {
            // Do NOT call the original: it fires a Blockly 'checkbox' Change
            // event, which scratch-vm turns into a monitor on the stage
            // (see blocks.js changeBlock -> requestAddMonitor). Update the
            // visual state directly instead.
            var cb = this.checkboxes_ && this.checkboxes_[blockId];
            value = !!value;
            if (cb && cb.clicked !== value) {
              cb.clicked = value;
              if (value && B && B.utils) B.utils.addClass(cb.svgRoot, 'checked');
              else if (B && B.utils) B.utils.removeClass(cb.svgRoot, 'checked');
            }
            self.setControlVisible(blockId, value);
            return;
          }
          return origSet.call(this, blockId, value);
        };
        flyout._vcCheckboxSetHooked = true;
      }
      this.removeStaleMonitors();
    }

    // Remove any monitor that a previous version created for one of our
    // reporter blocks, so nothing is shown in the corner of the stage.
    removeStaleMonitors () {
      var runtime = Scratch.vm && Scratch.vm.runtime;
      var state = runtime && runtime._monitorState;
      if (!state || typeof state.forEach !== 'function' ||
          typeof runtime.requestRemoveMonitor !== 'function') return;
      var self = this;
      var ids = [];
      state.forEach(function (v, k) { if (self.isControlId(k)) ids.push(k); });
      for (var i = 0; i < ids.length; i++) runtime.requestRemoveMonitor(ids[i]);
    }

    setControlVisible (blockId, visible) {
      var rec = this.controlById(blockId);
      if (!rec) return;
      rec.cfg.visible = !!visible;
      rec.el.style.display = rec.cfg.visible ? '' : 'none';
      if (!rec.cfg.visible && rec.release) rec.release();
    }

    // Pin our two create buttons to the native create-button width so the
    // sections line up with the variable / list buttons.
    installButtonWidthHook () {
      var B = window.Blockly;
      var F = B && B.FlyoutButton;
      if (!F || !F.prototype || typeof F.prototype.addTextSvg !== 'function' ||
          F.prototype.addTextSvg._vcWidthWrapped) return;
      var orig = F.prototype.addTextSvg;
      var wrapped = function (isLabel) {
        orig.call(this, isLabel);
        if (isLabel || !isCreateButtonText(this.text_)) return;
        var width = nativeCreateButtonWidth();
        if (!width || !this.svgGroup_) return;
        this.width = width;
        var children = this.svgGroup_.children || [];
        for (var i = 0; i < children.length; i++) {
          var el = children[i];
          var cls = String(el.getAttribute && el.getAttribute('class') || '');
          if (String(el.tagName || '').toLowerCase() === 'text') {
            el.setAttribute('x', width / 2);
          } else if (/blocklyFlyoutButton(Shadow|Background)/.test(cls)) {
            el.setAttribute('width', width);
          }
        }
      };
      wrapped._vcWidthWrapped = true;
      F.prototype.addTextSvg = wrapped;
    }

    // Blockly creates a translucent insertion marker (a cloned block) while
    // a block is dragged, and disposes it on drop. Treat it as transient:
    // never re-init its fields, never render it, never queue a reflow for it.
    isInsertionMarkerBlock (block) {
      return !!(block && block.isInsertionMarker &&
        typeof block.isInsertionMarker === 'function' &&
        block.isInsertionMarker());
    }

    isWorkspaceDragging (ws) {
      if (ws && typeof ws.isDragging === 'function' && ws.isDragging()) return true;
      var B = window.Blockly;
      return !!(B && B.Gesture && B.Gesture.inProgress && B.Gesture.inProgress());
    }

    installConnectionReflow () {
      var ws = workspace();
      var self = this;
      if (!ws || ws._vcConnectReflowHooked ||
          typeof ws.addChangeListener !== 'function') return;
      ws._vcConnectReflowHooked = true;
      ws.addChangeListener(function (event) {
        if (!event || (event.type !== 'move' && event.type !== 'create') ||
            !event.blockId || typeof ws.getBlockById !== 'function') return;
        if (self.isWorkspaceDragging(ws)) return;
        var block = ws.getBlockById(event.blockId);
        if (self.isInsertionMarkerBlock(block)) return;
        if (block) self.queueConnectionReflow(block);
        // A reporter may be connected to a parent whose own block id is the
        // one carried by the event (e.g. an undo/redo create).
        if (block && block.outputConnection &&
            block.outputConnection.targetConnection &&
            block.outputConnection.targetConnection.getSourceBlock) {
          self.queueConnectionReflow(
            block.outputConnection.targetConnection.getSourceBlock());
        }
      });
    }

    queueConnectionReflow (block) {
      if (!block || block._vcConnectReflowDone ||
          this.isInsertionMarkerBlock(block) ||
          this.isWorkspaceDragging(workspace()) ||
          LABEL_TYPES.indexOf(String(block.type || '')) === -1) return;
      var out = block.outputConnection;
      if (!out || !out.targetConnection) return;
      if (this._connectReflow.indexOf(block) === -1) this._connectReflow.push(block);
      if (this._connectReflowRaf) return;
      var self = this;
      this._connectReflowRaf = requestAnimationFrame(function () {
        self._connectReflowRaf = 0;
        self.flushConnectionReflow();
      });
    }

    flushConnectionReflow () {
      if (!this._connectReflow.length) return;
      if (this.isWorkspaceDragging(workspace())) {
        var self = this;
        if (!this._connectReflowRaf) {
          this._connectReflowRaf = requestAnimationFrame(function () {
            self._connectReflowRaf = 0;
            self.flushConnectionReflow();
          });
        }
        return;
      }
      var B = window.Blockly;
      var dd = B && B.DropDownDiv;
      // render() closes an open dropdown without its onHide callback, which
      // leaves another dropdown stuck in its selected state. Wait it out.
      if (dd && typeof dd.isVisible === 'function' && dd.isVisible()) {
        var self = this;
        if (!this._connectReflowRaf) {
          this._connectReflowRaf = requestAnimationFrame(function () {
            self._connectReflowRaf = 0;
            self.flushConnectionReflow();
          });
        }
        return;
      }
      var pending = this._connectReflow.slice();
      this._connectReflow.length = 0;
      for (var i = 0; i < pending.length; i++) {
        var b = pending[i];
        b._vcConnectReflowDone = true;
        if (typeof b.render === 'function') {
          try { b.render(true); } catch (e) { /* ignore */ }
        }
      }
    }

    installControlNameField () {
      var B = window.Blockly;
      if (!B || !B.Blocks) return;
      // The plain-Field init hook must be installed even when the block
      // definitions are not registered yet: the first flyout can be built
      // before any animation frame runs.
      var hasDefs = LABEL_TYPES.some(function (t) { return !!B.Blocks[t]; });
      this.installPlainDropdownInit();
      var C = null;
      if (B.FieldVariableGetter && B.Field && B.Field.prototype.init &&
          !this._controlNameFieldClass) {
        try { this._controlNameFieldClass = makeControlNameFieldClass(B); } catch (e) { /* ignore */ }
      }
      C = this._controlNameFieldClass;
      if (!hasDefs) return;
      var align = B.ALIGN_CENTRE;
      LABEL_TYPES.forEach(function (type) {
        var def = B.Blocks[type];
        if (!def || def._vcNameFieldBlock || typeof def.init !== 'function') return;
        def._vcNameFieldBlock = true;
        var orig = def.init;
        def.init = function () {
          orig.call(this);
          makeVariableStyle(this, align, C);
        };
      });
    }

    installPlainDropdownInit () {
      var B = window.Blockly;
      var F = B && B.FieldDropdown;
      if (!F || !F.prototype || typeof F.prototype.init !== 'function' ||
          F.prototype.init._vcPlainWrapped) return;
      var orig = F.prototype.init;
      var wrapped = function () {
        var block = this.sourceBlock_;
        var isName = block && LABEL_TYPES.indexOf(String(block.type || '')) !== -1 &&
          block.getField && block.getField('CONTROL') === this;
        if (!isName) return orig.call(this);
        if (this.fieldGroup_) return;
        this.EDITABLE = false;
        // updateWidth() only reserves arrow space when positionArrow exists.
        this.positionArrow = undefined;
        this.showEditor_ = function () {};
        this.className_ = 'blocklyText';
        this.argType_ = null;
        B.Field.prototype.init.call(this);
        this._vcPlainField = true;
      };
      wrapped._vcPlainWrapped = true;
      F.prototype.init = wrapped;
    }

    // Bring one reporter block onto the variable reporter's layout path.
    fixLabelBlock (block, align, C) {
      if (!block || block._vcNameFixed || this.isInsertionMarkerBlock(block)) return;
      var f = block.getField && block.getField('CONTROL');
      if (!f) return;
      var replaced = false;
      if (C && !(f instanceof C)) {
        replaced = true;
        var fresh = new C(String(f.getValue ? f.getValue() : f.value_ || ''));
        fresh.name = 'CONTROL';
        if (fresh.setSourceBlock) fresh.setSourceBlock(block);
        else fresh.sourceBlock_ = block;
        for (var i = 0; i < block.inputList.length; i++) {
          var row = block.inputList[i].fieldRow;
          for (var j = 0; j < row.length; j++) if (row[j] === f) row[j] = fresh;
        }
        f = fresh;
      } else {
        // Neutralize a dropdown that was already rendered with its box and
        // arrow; the next render_() centers the text at width / 2.
        if (f.box_) f.box_.style.display = 'none';
        if (f.arrow_) f.arrow_.style.display = 'none';
        f.positionArrow = undefined;
        f.showEditor_ = function () {};
        f.className_ = 'blocklyText';
        f.argType_ = null;
        if (f.textElement_ && f.textElement_.setAttribute) {
          f.textElement_.setAttribute('class', 'blocklyText');
        }
      }
      block.isScratchExtension = false;
      if (typeof align === 'number' && block.inputList.length) {
        block.inputList[0].align = align;
      }
      block._vcNameFixed = true;
      if (replaced) initFieldOnRenderedBlock(f);
      if (typeof f.render_ === 'function') { try { f.render_(); } catch (e) { /* ignore */ } }
      if (typeof block.render === 'function') { try { block.render(); } catch (e) { /* ignore */ } }
    }

    fixExistingLabelBlocks () {
      var B = window.Blockly;
      var align = B && B.ALIGN_CENTRE;
      var C = this._controlNameFieldClass;
      var ws = workspace();
      if (this.isWorkspaceDragging(ws)) return;
      // fixLabelBlock renders the block; render() closes an open dropdown
      // without its onHide callback and can leave another field in its
      // selected state. Wait for a later dirty/sweep pass instead.
      var dd = B && B.DropDownDiv;
      if (dd && typeof dd.isVisible === 'function' && dd.isVisible()) return;
      var targets = [];
      var fws = this.flyoutWorkspace();
      if (fws && typeof fws.getAllBlocks === 'function') targets.push(fws);
      if (ws && ws !== fws && typeof ws.getAllBlocks === 'function') targets.push(ws);
      for (var t = 0; t < targets.length; t++) {
        var blocks = targets[t].getAllBlocks();
        for (var i = 0; i < blocks.length; i++) {
          var b = blocks[i];
          if (b && LABEL_TYPES.indexOf(String(b.type || '')) !== -1) {
            this.fixLabelBlock(b, align, C);
            this.queueConnectionReflow(b);
          }
        }
      }
    }

    // Right-click on the reporter in the flyout offers Rename and Delete,
    // mirroring CUSTOM_CONTEXT_MENU_GET_VARIABLE_MIXIN in scratch-blocks.
    installContextMenu () {
      var B = window.Blockly;
      var self = this;
      LABEL_TYPES.forEach(function (type) {
        var def = B && B.Blocks && B.Blocks[type];
        if (!def || def._vcContextMenu) return;
        def._vcContextMenu = true;
        var kind = /button/i.test(type) ? 'addButton' : 'addJoystick';
        def.customContextMenu = function (options) {
          if (this.isCollapsed && this.isCollapsed()) return;
          var field = this.getField && this.getField('CONTROL');
          if (!field) return;
          var current = String(field.getValue ? field.getValue() : field.value_);
          if (this.isInFlyout) {
            options.push({
              text: T('virtualcontrols.menu.rename', 'Rename Control', 'Right-click menu item that renames a control'), enabled: true,
              callback: function () {
                self.openNameDialog('rename', function (name) {
                  self.renameControl(current, name);
                }, slotName(current));
              }
            });
            options.push({
              text: T('virtualcontrols.menu.delete', 'Delete Control "{name}"', 'Right-click menu item that deletes the named control', {name: slotName(current)}), enabled: true,
              callback: function () {
                // Scratch deletes every use of a variable with it; do the
                // same for blocks already dragged into the workspace.
                self.removeControl(current, true);
                self.refreshToolbox();
              }
            });
          } else {
            // Only names of the same kind, so switching a button reporter
            // can never pick a joystick name.
            var names = self.namesOf(kind);
            for (var i = 0; i < names.length; i++) {
              if (names[i] === current) continue;
              (function (n) {
                options.push({
                  text: slotName(n), enabled: true,
                  callback: function () { if (field.setValue) field.setValue(n); }
                });
              })(names[i]);
            }
          }
        };
      });
    }

    // Show the dragged coordinates on the "set [CONTROL] x: y:" template in
    // the left code area, using the name currently picked in its dropdown.
    // Like Scratch's variable dropdown, each name keeps its own values.
    syncFlyoutDefaults () {
      var fws = this.flyoutWorkspace();
      if (!fws) return;
      var blocks = fws.getAllBlocks();
      for (var i = 0; i < blocks.length; i++) {
        var b = blocks[i];
        if (!b || !b.getInput || !b.getInput('X') || !b.getInput('Y')) continue;
        if (POSITION_TYPES.indexOf(String(b.type || '')) === -1) continue;
        var v = this.flyoutValues[inputText(b, 'CONTROL')];
        if (!v) continue;
        setInputNumber(b, 'X', v.x);
        setInputNumber(b, 'Y', v.y);
      }
    }

    setFlyoutValue (slot, x, y) {
      this.flyoutValues[slot] = {x: x, y: y};
      this.syncFlyoutDefaults();
    }

    /* ---------- stage layer ---------- */

    ensureLayer () {
      var canvas = findStageCanvas();
      if (!canvas || !canvas.parentElement) return null;
      var host = canvas.parentElement;
      if (this.layer && this.layer.parentNode === host && this.inner) return this.layer;
      // Fullscreen and project-page switches replace or unmount the stage
      // canvas. Remove the stale layer but keep the control elements: they
      // are moved into the new inner box below.
      if (this.layer && this.layer.parentNode) this.layer.parentNode.removeChild(this.layer);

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
      var self = this;
      Object.keys(this.controls).forEach(function (n) { inner.appendChild(self.controls[n].el); });
      this.sync();
      return layer;
    }

    // Mirror the visible stage rectangle. All controls live in a fixed-size
    // inner box that is scaled to whatever size the stage is displayed at.
    sync () {
      // Cheap dirty check: the signature only changes when a control's
      // configuration, visibility or code-area coordinate display changes.
      this.saveState();
      var layer = this.layer;
      if (!layer) return;
      if (this._drag && !this.isEditorLayout()) this.endLayoutDrag();
      this.ensureFlyoutHook();
      this.syncFlyoutDefaults();
      if (!layer.parentNode || !this.inner) return;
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
        } else if (typeof ResizeObserver === 'function') {
          try {
            var self = this;
            this._ro = new ResizeObserver(function () { self.sync(); });
            this._ro.observe(canvas);
          } catch (e) { this._ro = null; }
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
      var self = this;
      Object.keys(this.controls).forEach(function (n) {
        if (self.controls[n].relayout) self.controls[n].relayout();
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
        if (!self._syncing) return;
        // Never end this loop because the layer was unmounted: a project-page
        // view does exactly that, and no other code would restart it later.
        try { self.ensureLayer(); } catch (e) { /* keep the loop alive */ }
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

    /* ---------- pointer handling ---------- */

    // Route pointer events by their exact ID at document capture, so control
    // sessions do not depend on which element receives a later move or up.
    installPointerTracker () {
      var self = this;
      var touchFallback = ANDROID_WEBVIEW;
      if (touchFallback) {
        document.addEventListener('touchstart', function (e) {
          var changed = e.changedTouches || [];
          for (var i = 0; i < changed.length; i++) {
            var touch = changed[i];
            self.activeTouches[String(touch.identifier)] = {
              identifier: touch.identifier,
              target: touch.target || e.target,
              x: touch.clientX,
              y: touch.clientY
            };
          }
        }, true);
        document.addEventListener('touchmove', function (e) {
          var changed = e.changedTouches || [];
          for (var i = 0; i < changed.length; i++) {
            var touch = changed[i];
            var active = self.activeTouches[String(touch.identifier)];
            if (!active) continue;
            active.x = touch.clientX;
            active.y = touch.clientY;
          }
        }, true);
      }
      // Exact-id forwarding also handles events whose target moved outside
      // the originating control. An event without a matching ID is ignored.
      function forward (e) {
        var id = pointerIdOf(e);
        var s = id !== null && self.sessions[id];
        if (!s) return;
        e._vcOwner = String(id);
        e._vcDispatched = true;
        if (e.type === 'pointermove' || e.type === 'touchmove') {
          s.lastX = e.clientX || 0;
          s.lastY = e.clientY || 0;
          if (s.move && !e._vcHandled) {
            e._vcHandled = true;
            try { s.move(e); } catch (err) { /* ignore */ }
          }
        } else if (s.end) {
          try { s.end(); } catch (err) { /* ignore */ }
        }
      }
      window.addEventListener('pointerdown', function (e) {
        if (e.pointerType === 'touch' && ANDROID_WEBVIEW) return;
        var target = e.target;
        while (target && !target._vcBeginPointer) target = target.parentNode;
        if (target) target._vcBeginPointer(e);
      }, true);
      ['pointermove', 'pointerup', 'pointercancel'].forEach(function (t) {
        window.addEventListener(t, forward, true);
      });
      function finishTouch (e) {
        var changed = e.changedTouches || [];
        for (var i = 0; i < changed.length; i++) {
          var touch = changed[i];
          var touchId = String(touch.identifier);
          var sessions = Object.keys(self.sessions);
          var matchedById = false;
          if (touchFallback) {
            sessions.forEach(function (id) {
              var s = self.sessions[id];
              if (s.touchId === touchId) {
                matchedById = true;
                s.end();
              }
            });
          }
          if (!matchedById && touch.target) {
            sessions.forEach(function (id) {
              var s = self.sessions[id];
              if (!s || !s.el ||
                  (s.el !== touch.target && !(s.el.contains && s.el.contains(touch.target)))) return;
              if (!touchFallback) {
                s.end();
                return;
              }
              var linkedTouch = s.touchId && self.activeTouches[s.touchId];
              var linkedTarget = linkedTouch && linkedTouch.target;
              var linkedToThisControl = linkedTarget &&
                (s.el === linkedTarget || (s.el.contains && s.el.contains(linkedTarget)));
              var linkedStillDown = false;
              var active = e.touches || [];
              for (var j = 0; linkedToThisControl && j < active.length; j++) {
                if (String(active[j].identifier) === String(linkedTouch.identifier)) {
                  linkedStillDown = true;
                  break;
                }
              }
              if (!linkedStillDown) s.end();
            });
          }
          delete self.activeTouches[touchId];
        }
      }
      // Some mobile browsers lose pointer-up for a captured touch; the native
      // touch end still identifies the control that originally received it.
      window.addEventListener('touchend', finishTouch, true);
      window.addEventListener('touchcancel', finishTouch, true);
    }

    endSession (id) {
      if (id === null || id === undefined) return;
      var key = String(id);
      delete this.activePointers[key];
      var s = this.sessions[key];
      if (!s) return;
      delete this.sessions[key];
      if (s.el) s.el._vcActivePid = undefined;
      if (s.end) {
        try { s.end(); } catch (e) { /* ignore */ }
      }
    }

    // Kept for compatibility with the sync loop; it never ends a session.
    reapSessions () {}

    endAllSessions () {
      var self = this;
      Object.keys(this.sessions).forEach(function (id) { self.endSession(id); });
      this.activePointers = {};
      this.releaseAll();
    }

    // Pressing a control always activates its key immediately. In the editor
    // view an additional long press takes over for layout, cancelling that
    // activation. startActive(e) returns {move, end} for joysticks or {end}
    // for buttons; end(immediate) skips the minimum hold time when cancelling.
    attachControlPointer (el, cfg, relayout, startActive) {
      var self = this;
      el.addEventListener('contextmenu', function (e) {
        if (self.isEditorLayout()) e.preventDefault();
      });
      function beginPointer (down) {
        down.preventDefault();
        down.stopPropagation();
        // A control is driven by exactly one finger. A second finger on the
        // same control, on another control, on the stage or outside the
        // stage cannot create or end any session here.
        if (el._vcActivePid !== undefined) {
          if (!ANDROID_WEBVIEW) return;
          var previous = self.sessions[String(el._vcActivePid)];
          if (!previous || !previous.touchId ||
              self.activeTouches[previous.touchId]) return;
          previous.end();
        }
        var editor = self.isEditorLayout();
        var pid = down.pointerId === undefined ? -1 : down.pointerId;
        var sx = down.clientX || 0;
        var sy = down.clientY || 0;
        var matchedTargetTouch = null;
        var targetDistance = Infinity;
        Object.keys(self.activeTouches).forEach(function (id) {
          var touch = self.activeTouches[id];
          var targetMatches = touch.target &&
            (el === touch.target || (el.contains && el.contains(touch.target)));
          var dx = touch.x - sx;
          var dy = touch.y - sy;
          var distance = Math.sqrt(dx * dx + dy * dy);
          if (targetMatches && distance < targetDistance) {
            matchedTargetTouch = touch;
            targetDistance = distance;
          }
        });
        var matchedTouch = matchedTargetTouch;
        el._vcActivePid = pid;
        if (pid !== -1) self.activePointers[pid] = true;
        var state = 'active';
        var active = startActive(down);
        // A press anywhere on the joystick base is already a direction, not
        // just the knob: apply the down coordinates immediately. Otherwise
        // the knob sits in the center until the first move event, so tapping
        // the wheel appears to do nothing and only dragging from the knob
        // works. The knob has pointer-events: none; the base owns the session.
        if (active && active.move) {
          try { active.move(down); } catch (e) { /* ignore */ }
        }
        var timer = 0;
        var key = String(pid);

        function owned (ev) {
          return pid === -1 ? ev.pointerId === undefined : ev.pointerId === pid;
        }

        function beginDrag () {
          if (state !== 'active') return;
          if (active && active.end) active.end(true);
          active = null;
          state = 'drag';
          var ss = stageSize();
          var r = self.layer && self.layer.getBoundingClientRect();
          self._drag = {
            el: el, cfg: cfg, sx: sx, sy: sy, cx: cfg.x, cy: cfg.y,
            sw: ss.w, sh: ss.h,
            w: r && r.width > 0 ? r.width : 1,
            h: r && r.height > 0 ? r.height : 1
          };
          el.style.outline = '2px dashed #f90';
          el.style.outlineOffset = '2px';
          if (self.sessions[key]) self.sessions[key].wantsMove = true;
          self.setFlyoutValue(cfg.slot, cfg.x, cfg.y);
        }

        function updateDrag (ev) {
          var d = self._drag;
          if (!d) return;
          cfg.x = d.cx + (ev.clientX - d.sx) * d.sw / d.w;
          cfg.y = d.cy - (ev.clientY - d.sy) * d.sh / d.h;
          relayout();
          self.setFlyoutValue(cfg.slot, cfg.x, cfg.y);
        }

        function handleMove (ev) {
          if (state === 'active') {
            if (timer) {
              var dx = (ev.clientX || 0) - sx;
              var dy = (ev.clientY || 0) - sy;
              if (Math.sqrt(dx * dx + dy * dy) > DRAG_TOLERANCE) {
                clearTimeout(timer);
                timer = 0;
              }
            }
            if (active && active.move) active.move(ev);
            return;
          }
          if (state === 'drag') updateDrag(ev);
        }

        function onMove (ev) {
          if (!owned(ev) || ev._vcHandled) return;
          ev._vcHandled = true;
          ev._vcDispatched = true;
          var s = self.sessions[key];
          if (s) { s.lastX = ev.clientX || 0; s.lastY = ev.clientY || 0; }
          handleMove(ev);
        }

        // Only the control's own captured pointer may end its session.
        function finish () {
          if (state === 'done') return;
          if (state === 'active') {
            if (active && active.end) active.end();
          } else if (state === 'drag') {
            var d = self._drag;
            if (d) self.setFlyoutValue(d.cfg.slot, d.cfg.x, d.cfg.y);
            self.endLayoutDrag();
          }
          state = 'done';
          active = null;
          clearTimeout(timer);
          var session = self.sessions[key];
          if (session && session.touchId) delete self.activeTouches[session.touchId];
          delete self.sessions[key];
          delete self.activePointers[pid];
          el._vcActivePid = undefined;
          el.removeEventListener('pointermove', onMove);
          el.removeEventListener('pointerup', onEnd);
          el.removeEventListener('pointercancel', onEnd);
          el.removeEventListener('lostpointercapture', onLost);
          if (!down._vcTouch && pid !== -1 && el.releasePointerCapture) {
            try { el.releasePointerCapture(pid); } catch (e) { /* ignore */ }
          }
        }

        function onEnd (ev) {
          if (!owned(ev)) return;
          ev._vcDispatched = true;
          finish();
        }
        function onLost () { finish(); }

        if (pid !== -1) {
          self.sessions[key] = {
            end: finish, move: handleMove, el: el,
            touchId: down._vcTouch ? String(down.touchIdentifier) :
              (matchedTouch ? String(matchedTouch.identifier) : null),
            touchFallback: !!down._vcTouch,
            wantsMove: !!(active && active.move),
            lastX: sx, lastY: sy
          };
        }
        el.addEventListener('pointermove', onMove);
        el.addEventListener('pointerup', onEnd);
        el.addEventListener('pointercancel', onEnd);
        el.addEventListener('lostpointercapture', onLost);
        if (!down._vcTouch && pid !== -1 && el.setPointerCapture) {
          try { el.setPointerCapture(pid); } catch (e) { /* ignore */ }
        }
        if (editor) timer = setTimeout(beginDrag, LONG_PRESS_MS);
      }

      el._vcBeginPointer = beginPointer;
      if (ANDROID_WEBVIEW) el.addEventListener('touchstart', function (e) {
        var touch = e.changedTouches && e.changedTouches[0];
        if (!touch) return;
        beginPointer({
          _vcTouch: true,
          pointerId: 'touch:' + touch.identifier,
          touchIdentifier: touch.identifier,
          clientX: touch.clientX,
          clientY: touch.clientY,
          preventDefault: function () {},
          stopPropagation: function () {}
        });
      }, {passive: true});
      if (ANDROID_WEBVIEW) el.addEventListener('touchmove', function (e) {
        var changed = e.changedTouches || [];
        for (var i = 0; i < changed.length; i++) {
          var touchId = String(changed[i].identifier);
          Object.keys(self.sessions).some(function (id) {
            var session = self.sessions[id];
            if (session.el !== el || session.touchId !== touchId || !session.touchFallback) return false;
            e.preventDefault();
            session.lastX = changed[i].clientX;
            session.lastY = changed[i].clientY;
            session.move({clientX: changed[i].clientX, clientY: changed[i].clientY});
            return true;
          });
        }
      }, {passive: false});
    }

    endLayoutDrag () {
      if (!this._drag) return;
      var el = this._drag.el;
      if (el && el.style) {
        el.style.outline = '';
        el.style.outlineOffset = '';
      }
      this._drag = null;
    }

    /* ---------- keyboard events ---------- */

    fireKey (type, key, repeat) {
      if (!key) return;
      var info = keyInfo(key);
      var ev;
      try {
        ev = new window.KeyboardEvent(type, {
          key: key, code: info.code, repeat: !!repeat, bubbles: true, cancelable: true
        });
      } catch (e) {
        ev = document.createEvent('Event');
        ev.initEvent(type, true, true);
      }
      try {
        Object.defineProperty(ev, 'keyCode', {get: function () { return info.keyCode; }});
        Object.defineProperty(ev, 'which', {get: function () { return info.keyCode; }});
        if (ev.repeat !== !!repeat) Object.defineProperty(ev, 'repeat', {get: function () { return !!repeat; }});
      } catch (ignored) { /* read-only properties are fine */ }
      document.dispatchEvent(ev);
      // Keep the VM's keyboard device in sync even if a host listener misses
      // the synthetic event. postIOData is idempotent for held keys.
      if (Scratch.vm && typeof Scratch.vm.postIOData === 'function') {
        try {
          // Only key + isDown: the VM's keyCode fix can unpress another key
          // that shares a code, so keep this path keyed by name alone.
          Scratch.vm.postIOData('keyboard', {
            key: key, isDown: type === 'keydown'
          });
        } catch (ignored) { /* ignore */ }
      }
    }

    // Several named controls may share one keyboard key; the key stays down
    // until the last of them is released.
    press (key) {
      if (!key) return;
      var held = this.held[key];
      if (held) {
        if (held.release) {
          // A release is pending the minimum hold. The old holder has already
          // let go, so this is one continuous hold again: cancel the pending
          // keyup and keep a single user. Incrementing users here would leak
          // a reference and the direction key would stay down forever.
          clearTimeout(held.release);
          held.release = 0;
          held.since = Date.now();
        } else {
          // A genuinely second simultaneous holder of the same key.
          held.users++;
        }
        return;
      }
      var self = this;
      var state = {users: 1, repeat: 0, release: 0, since: Date.now()};
      this.held[key] = state;
      this.fireKey('keydown', key, false);
      var tick = function () {
        if (!self.held[key]) return;
        self.fireKey('keydown', key, true);
        state.repeat = setTimeout(tick, REPEAT_INTERVAL_MS);
      };
      state.repeat = setTimeout(tick, REPEAT_INTERVAL_MS);
    }

    release (key, immediate) {
      if (!key || !this.held[key]) return;
      var state = this.held[key];
      if (state.users > 1) {
        state.users--;
        return;
      }
      if (!immediate) {
        var elapsed = Date.now() - state.since;
        if (elapsed < MIN_HOLD_MS) {
          if (state.release) return;
          var self = this;
          var finishRelease = function () { self.release(key, true); };
          state.release = setTimeout(finishRelease, MIN_HOLD_MS - elapsed);
          return;
        }
      }
      clearTimeout(state.repeat);
      clearTimeout(state.release);
      delete this.held[key];
      this.fireKey('keyup', key);
    }

    releaseAll () {
      var self = this;
      Object.keys(this.held).forEach(function (k) {
        self.held[k].users = 1;
        self.release(k, true);
      });
    }

    /* ---------- named controls ---------- */

    // Names work like variable names: adding the same name again updates that
    // control in place instead of creating a second one.
    // Blocks in the main workspace whose CONTROL field names this slot.
    // Flyout templates are rebuilt by refreshToolbox(), so they are excluded.
    blocksReferencing (slot) {
      var ws = workspace();
      if (!ws || typeof ws.getAllBlocks !== 'function') return [];
      var blocks = ws.getAllBlocks();
      var found = [];
      for (var i = 0; i < blocks.length; i++) {
        var b = blocks[i];
        if (!b || b.disposed) continue;
        if (String(b.type || '').indexOf('virtualcontrols_') !== 0) continue;
        if (inputText(b, 'CONTROL') === slot) found.push(b);
      }
      return found;
    }

    // Matches Blockly.VariableMap.deleteVariableInternal_: group the events
    // so one undo restores everything, and dispose(true, false) to heal the
    // stack without leaving a gap.
    deleteControlBlocks (slot) {
      var uses = this.blocksReferencing(slot);
      if (!uses.length) return;
      var B = window.Blockly;
      var E = B && B.Events;
      var existingGroup = false;
      try { existingGroup = !!(E && E.getGroup && E.getGroup()); } catch (e) { /* ignore */ }
      try { if (!existingGroup && E && E.setGroup) E.setGroup(true); } catch (e) { /* ignore */ }
      try {
        for (var i = 0; i < uses.length; i++) {
          var b = uses[i];
          if (b.disposed) continue;
          try { b.dispose(true, false); } catch (e) {
            try { b.dispose(); } catch (e2) { /* ignore */ }
          }
        }
      } finally {
        try { if (!existingGroup && E && E.setGroup) E.setGroup(false); } catch (e) { /* ignore */ }
      }
    }

    // Set the CONTROL field on one block and verify it took. A dropdown may
    // reject a value that is not in its cached option list, and a change event
    // may throw; in both cases fall back to writing the field's value/text
    // directly so a rename never leaves a stale name on the workspace.
    applySlotToBlock (b, newSlot) {
      if (!b || b.disposed) return false;
      var f = b.getField && b.getField('CONTROL');
      if (!f) return false;
      try { if (f.setValue) f.setValue(newSlot); } catch (e) { /* verify below */ }
      if (String(f.getValue ? f.getValue() : f.value_) === newSlot) {
        if (f.text_ !== slotName(newSlot) && f.setText) {
          try { f.setText(slotName(newSlot)); } catch (e) { /* ignore */ }
        }
        return true;
      }
      // FieldDropdown.doClassValidation_ can reject a value absent from its
      // options cache. Update the field directly; the menu is dynamic, so its
      // next open picks up the new name from the control list.
      try {
        f.value_ = newSlot;
        if (f.setText) f.setText(slotName(newSlot));
        else f.text_ = slotName(newSlot);
        if (f.textElement_) f.textElement_.textContent = slotName(newSlot);
        if (typeof f.render_ === 'function') f.render_();
        return true;
      } catch (e) { return false; }
    }

    renameControlBlocks (oldSlot, newSlot) {
      var uses = this.blocksReferencing(oldSlot);
      if (!uses.length) return;
      var B = window.Blockly;
      var E = B && B.Events;
      var existingGroup = false;
      try { existingGroup = !!(E && E.getGroup && E.getGroup()); } catch (e) { /* ignore */ }
      try { if (!existingGroup && E && E.setGroup) E.setGroup(true); } catch (e) { /* ignore */ }
      try {
        for (var i = 0; i < uses.length; i++) this.applySlotToBlock(uses[i], newSlot);
      } finally {
        try { if (!existingGroup && E && E.setGroup) E.setGroup(false); } catch (e) { /* ignore */ }
      }
    }

    // deleteBlocks is only true for an explicit user deletion. Internal
    // replacement (addButton/addJoystick) and project restore must never
    // remove scripts from the workspace.
    removeControl (slot, deleteBlocks) {
      var rec = this.controls[slot];
      if (!rec) return;
      if (this._drag && this._drag.cfg === rec.cfg) this.endLayoutDrag();
      if (rec.release) rec.release();
      if (rec.el.parentNode) rec.el.parentNode.removeChild(rec.el);
      delete this.controls[slot];
      delete this.flyoutValues[slot];
      if (deleteBlocks) this.deleteControlBlocks(slot);
      this.syncFlyoutDefaults();
      this.refreshToolbox();
    }

    // Use Scratch's own prompt modal. scratch-gui assigns
    // ScratchBlocks.prompt = handlePromptStart, which renders the same React
    // Prompt component as the "New Variable" dialog. Passing the broadcast
    // message type makes it hide both the variable scope radios and the cloud
    // option, leaving just the title, label, input and Cancel / OK.
    openNameDialog (kind, onDone, defaultValue) {
      var B = window.Blockly;
      if (!B || typeof B.prompt !== 'function') return;
      var title = kind === 'rename' ?
        T('virtualcontrols.dialog.rename', 'Rename Control',
          'Title of the rename control dialog') :
        (kind === 'joystick' ?
          T('virtualcontrols.dialog.newJoystick', 'New Joystick',
            'Title of the new joystick dialog') :
          T('virtualcontrols.dialog.newButton', 'New Button',
            'Title of the new button dialog'));
      B.prompt(T('virtualcontrols.dialog.nameLabel', 'Name:', 'Label of the name field in the new control dialog'), defaultValue || '', function (input) {
        var name = controlName(input, '');
        if (name) onDone(name);
      }, title, B.BROADCAST_MESSAGE_VARIABLE_TYPE);
    }

    // Renaming stays within the control's own kind, so a button renamed to
    // a joystick's name leaves that joystick completely untouched.
    renameControl (oldSlot, newName) {
      if (!oldSlot || !newName) return;
      var rec = this.controls[oldSlot];
      if (!rec) return;
      var newSlot = slotKey(rec.opcode, newName);
      if (newSlot === oldSlot) return;
      if (this.controls[newSlot]) {
        this.alertNameExists(rec.opcode, newName);
        return;
      }
      delete this.controls[oldSlot];
      rec.cfg.name = newName;
      rec.cfg.slot = newSlot;
      this.controls[newSlot] = rec;
      if (this.flyoutValues[oldSlot]) {
        this.flyoutValues[newSlot] = this.flyoutValues[oldSlot];
        delete this.flyoutValues[oldSlot];
      }
      if (rec.label && rec.cfg.opcode === 'addButton' &&
          rec.label.textContent === slotName(oldSlot)) {
        rec.label.textContent = newName;
      }
      // The dropdown stores the slot key, so references in the workspace
      // must follow a rename just like Scratch's field_variable by ID.
      // Refresh the dynamic menus first so their option cache contains the
      // new slot, then update every block; the next frame is a safety pass
      // for any menu that was rebuilt after this task.
      this.refreshToolbox();
      this.renameControlBlocks(oldSlot, newSlot);
      var self = this;
      try {
        requestAnimationFrame(function () {
          try { self.renameControlBlocks(oldSlot, newSlot); } catch (e) { /* ignore */ }
        });
      } catch (e) { /* ignore */ }
    }

    // Like Scratch's "New Variable": a duplicate name in the same kind is
    // refused with the browser's own alert, and nothing is created or reset.
    controlExists (kind, name) {
      return !!this.controls[slotKey(kind, name)];
    }

    alertNameExists (kind, name) {
      var text = kind === 'addButton' ?
        T('virtualcontrols.alert.existsButton',
          'A button named "{name}" already exists.',
          'Alert shown when a button with that name already exists', {name: name}) :
        T('virtualcontrols.alert.existsJoystick',
          'A joystick named "{name}" already exists.',
          'Alert shown when a joystick with that name already exists', {name: name});
      try { window.alert(text); } catch (e) { /* ignore */ }
    }

    createButton () {
      var self = this;
      this.openNameDialog('button', function (name) {
        if (self.controlExists('addButton', name)) {
          self.alertNameExists('addButton', name);
          return;
        }
        self.addButton({NAME: name, LABEL: name, KEY: 'space', X: 170, Y: -90, SIZE: 100});
      });
    }

    createJoystick () {
      var self = this;
      this.openNameDialog('joystick', function (name) {
        if (self.controlExists('addJoystick', name)) {
          self.alertNameExists('addJoystick', name);
          return;
        }
        self.addJoystick({NAME: name, X: -170, Y: -90, SIZE: 100});
      });
    }

    addButton (args) {
      var layer = this.ensureLayer();
      if (!layer) return;
      var self = this;
      var name = controlName(args.NAME, 'A');
      var slot = slotKey('addButton', name);
      this.removeControl(slot);
      var cfg = {
        name: name, slot: slot, opcode: 'addButton',
        x: finite(args.X, 0), y: finite(args.Y, 0),
        size: clamp(Number(args.SIZE), 24, 200) || 100,
        key: normalizeKey(args.KEY),
        visible: true
      };
      var el = document.createElement('div');
      style(el, {
        borderRadius: '50%', background: 'rgba(20, 20, 30, 0.35)',
        border: '2px solid rgba(255, 255, 255, 0.7)', color: '#fff',
        fontWeight: 'bold', overflow: 'hidden'
      });
      // An absolutely centered label is more reliable than flex centering
      // inside the scaled stage layer on mobile WebViews.
      var label = document.createElement('span');
      style(label, {
        position: 'absolute', left: '50%', top: '50%',
        transform: 'translate(-50%, -50%)',
        lineHeight: '1', whiteSpace: 'nowrap', pointerEvents: 'none'
      });
      label.textContent = String(args.LABEL == null ? '' : args.LABEL) || keyLabel(cfg.key);
      el.appendChild(label);
      var relayout = function () {
        var px = self.scratchToPixels(cfg.size);
        self.place(el, cfg.x, cfg.y, px);
        label.style.fontSize = Math.round(px / 3.2) + 'px';
      };
      relayout();
      var outputs = {};
      var outputKey = '';
      var outputSince = 0;
      var outputRelease = 0;
      function clearOutput () {
        clearTimeout(outputRelease);
        outputRelease = 0;
        if (outputKey) delete outputs[outputKey];
        outputKey = '';
      }
      this.attachControlPointer(el, cfg, relayout, function () {
        clearOutput();
        outputKey = cfg.key;
        outputSince = Date.now();
        outputs[outputKey] = true;
        self.press(cfg.key);
        return {end: function (immediate) {
          self.release(cfg.key, immediate);
          var key = outputKey;
          var remaining = MIN_OUTPUT_DISPLAY_MS - (Date.now() - outputSince);
          if (immediate || remaining <= 0) {
            clearOutput();
          } else {
            outputRelease = setTimeout(function () {
              if (outputKey === key) clearOutput();
            }, remaining);
          }
        }};
      });
      this.inner.appendChild(el);
      this.controls[slot] = {
        el: el, label: label, cfg: cfg, opcode: 'addButton', relayout: relayout,
        outputs: outputs,
        release: function () {
          self.release(cfg.key);
          clearOutput();
        }
      };
      this.refreshToolbox();
    }

    addJoystick (args) {
      var layer = this.ensureLayer();
      if (!layer) return;
      var self = this;
      var name = controlName(args.NAME, 'Joystick');
      var slot = slotKey('addJoystick', name);
      this.removeControl(slot);
      var cfg = {
        name: name, slot: slot, opcode: 'addJoystick',
        x: finite(args.X, 0), y: finite(args.Y, 0),
        size: clamp(Number(args.SIZE), 40, 220) || 100,
        joystickKeys: {
          up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight'
        },
        visible: true
      };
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
        var px = self.scratchToPixels(cfg.size);
        self.place(base, cfg.x, cfg.y, px);
        baseRadius = px * 0.5;
        var knobSize = Math.round(px * 0.42);
        style(knob, {
          width: knobSize + 'px', height: knobSize + 'px',
          marginLeft: '-' + Math.round(knobSize / 2) + 'px',
          marginTop: '-' + Math.round(knobSize / 2) + 'px'
        });
      };
      relayout();

      var down = {};
      // Continuous tilt for the angle reporter, in the same units as update():
      // dx right, dy down, both clamped to the unit circle.
      var tilt = {x: 0, y: 0, active: false};

      function setDir (d, on) {
        var key = cfg.joystickKeys[d];
        if (!key) return;
        if (on && !down[d]) { down[d] = true; self.press(key); }
        else if (!on && down[d]) { down[d] = false; self.release(key); }
      }

      function clearDirs () {
        ['up', 'down', 'left', 'right'].forEach(function (d) { setDir(d, false); });
        tilt.x = 0; tilt.y = 0; tilt.active = false;
        knob.style.transform = '';
      }

      function update (e) {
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
        tilt.x = dx; tilt.y = dy;
        tilt.active = Math.abs(dx) > DEAD_ZONE || Math.abs(dy) > DEAD_ZONE;
        // Knob lives in the scaled inner box, so use the base-space radius.
        knob.style.transform = 'translate(' + (dx * baseRadius * 0.5) + 'px, ' +
          (dy * baseRadius * 0.5) + 'px)';
      }

      this.attachControlPointer(base, cfg, relayout, function () {
        return {move: update, end: clearDirs};
      });
      this.controls[slot] = {
        el: base, cfg: cfg, opcode: 'addJoystick', relayout: relayout,
        // Live direction state for the reporter; cleared by clearDirs().
        directions: down, tilt: tilt,
        release: clearDirs
      };
      this.refreshToolbox();
    }

    // Boolean reporter: true while this control is sending at least one key.
    // Buttons use their short-tap output hold, joysticks their live directions,
    // so both stay true for the same interval the old name reporter showed a
    // key name. Unlike Scratch's "key pressed?" this is per control, so two
    // controls bound to the same key are independent.
    controlPressed (args) {
      var rec = this.controls[String((args && args.CONTROL) || '')];
      if (!rec || rec.cfg.visible === false) return false;
      if (rec.opcode === 'addJoystick') {
        if (!rec.directions) return false;
        return ['up', 'down', 'left', 'right'].some(function (d) {
          return !!(rec.directions[d] && rec.cfg.joystickKeys[d]);
        });
      }
      return !!(rec.outputs && Object.keys(rec.outputs).length);
    }

    // Report the push angle in Scratch's direction convention: 0 = up,
    // 90 = right, 180 = down, -90 = left. Uses the continuous tilt so
    // diagonals get their real angle, not a quantized 45-degree guess.
    joystickAngle (args) {
      var rec = this.controls[String((args && args.CONTROL) || '')];
      if (!rec || rec.opcode !== 'addJoystick' || !rec.tilt || !rec.tilt.active) return '';
      var deg = Math.atan2(rec.tilt.x, -rec.tilt.y) * 180 / Math.PI;
      deg = Math.round(deg);
      if (deg === -180) deg = 180;
      return String(deg);
    }

    // Addressing blocks use dynamic CONTROL dropdowns; button-only and
    // joystick-only blocks have their own menus so the two cannot mix.
    setPosition (args) {
      var rec = this.controls[String(args.CONTROL || '')];
      if (!rec) return;
      rec.cfg.x = finite(args.X, rec.cfg.x);
      rec.cfg.y = finite(args.Y, rec.cfg.y);
      if (rec.relayout) rec.relayout();
      this.setFlyoutValue(rec.cfg.slot, rec.cfg.x, rec.cfg.y);
    }

    setSize (args) {
      var rec = this.controls[String(args.CONTROL || '')];
      if (!rec) return;
      var lo = rec.opcode === 'addJoystick' ? 40 : 24;
      var hi = rec.opcode === 'addJoystick' ? 220 : 200;
      rec.cfg.size = clamp(Number(args.SIZE), lo, hi) || rec.cfg.size;
      if (rec.relayout) rec.relayout();
    }

    setButtonKey (args) {
      var rec = this.controls[String(args.CONTROL || '')];
      if (!rec || rec.opcode !== 'addButton') return;
      if (rec.release) rec.release();
      rec.cfg.key = normalizeKey(args.KEY);
    }

    setJoystickKey (args) {
      var rec = this.controls[String(args.CONTROL || '')];
      if (!rec || rec.opcode !== 'addJoystick') return;
      var d = String(args.DIRECTION).toLowerCase();
      if (!rec.cfg.joystickKeys.hasOwnProperty(d)) return;
      if (rec.release) rec.release();
      rec.cfg.joystickKeys[d] = normalizeKey(args.KEY);
    }

    // Internal reset used when the extension is torn down; it is not a block.
    clearControls () {
      this.releaseAll();
      this.endLayoutDrag();
      var names = Object.keys(this.controls);
      for (var i = 0; i < names.length; i++) {
        var rec = this.controls[names[i]];
        if (rec.el.parentNode) rec.el.parentNode.removeChild(rec.el);
      }
      this.controls = {};
      this.flyoutValues = {};
      this.syncFlyoutDefaults();
      if (this.layer && this.layer.parentNode) this.layer.parentNode.removeChild(this.layer);
      this.layer = null;
      this.inner = null;
      this.host = null;
      this.baseW = 0;
      this.baseH = 0;
      this._stageKey = '';
      this.saveState();
      this.refreshToolbox();
    }

    // Show or hide exactly the control picked in the dropdown, like Scratch's
    // "show variable [v]" / "hide variable [v]". The layer itself is never
    // hidden, so other controls keep their own visibility.
    showControls (args) {
      this.setControlVisible(this.controlId(String(args.CONTROL || '')), true);
      this.refreshToolbox();
    }

    hideControls (args) {
      this.setControlVisible(this.controlId(String(args.CONTROL || '')), false);
      this.refreshToolbox();
    }
  }

  Scratch.extensions.register(new VirtualControls());
})(globalThis.Scratch);
