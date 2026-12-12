/*
 * sudoku.js — 数独。
 *
 * 规格：三档难度，默认「简单 4×4」。每档独立的存档与最佳用时。
 *   简单 4×4   —— 2×2 宫，9~10 个已知数。
 *   中等 9×9   —— 3×3 宫，34~38 个已知数。
 *   困难 9×9·进阶 —— 27~30 个已知数，且必须用上比「唯余 / 隐藏单」更进阶的推理。
 *
 * 题目由 SudokuSolver 生成：从完整解挖空并逐格校验唯一解，所以每道题都保证有解。
 * 输入：点选格子后用数字键或屏幕数字键盘填写 · 0 / Backspace 清除 ·
 *       N 切换笔记模式 · 方向键移动选格 · P 暂停 · U 或 Ctrl+Z 撤销。
 * 计时：首次填写起表，切走标签页 / 失焦自动暂停；用时即最佳成绩（精确到 0.1s）。
 * 提示：按当前题目答案填一格；用过提示的局不计入纪录。
 * 暂停 / 撤销规则与数字华容道一致。
 */
(function (global) {
  'use strict';

  var Storage = global.FunGamesStorage;
  var UI = global.FunGamesUI;
  var Solver = global.SudokuSolver;

  var DIFFS = Solver.DIFFICULTIES;
  var DIFF_BY_ID = {};
  DIFFS.forEach(function (d) { DIFF_BY_ID[d.id] = d; });

  var DEFAULT_DIFF = 'easy';

  /* 每个尺寸 / 宫的单元（行、列、宫）缓存，用于判冲突与高亮 */
  var UNITS_CACHE = {};

  function unitsFor(size, boxW, boxH) {
    var key = size + ':' + boxW + 'x' + boxH;
    if (UNITS_CACHE[key]) return UNITS_CACHE[key];
    var units = [];
    var r, c, i, j, cells;
    for (r = 0; r < size; r++) {
      cells = [];
      for (c = 0; c < size; c++) cells.push(r * size + c);
      units.push(cells);
    }
    for (c = 0; c < size; c++) {
      cells = [];
      for (r = 0; r < size; r++) cells.push(r * size + c);
      units.push(cells);
    }
    var boxRows = size / boxH, boxCols = size / boxW;
    for (i = 0; i < boxRows; i++) {
      for (j = 0; j < boxCols; j++) {
        cells = [];
        for (r = i * boxH; r < i * boxH + boxH; r++) {
          for (c = j * boxW; c < j * boxW + boxW; c++) cells.push(r * size + c);
        }
        units.push(cells);
      }
    }
    UNITS_CACHE[key] = units;
    return units;
  }

  var state = {
    diffId: DEFAULT_DIFF,
    size: DIFF_BY_ID[DEFAULT_DIFF].size,
    boxW: DIFF_BY_ID[DEFAULT_DIFF].boxW,
    boxH: DIFF_BY_ID[DEFAULT_DIFF].boxH,
    puzzle: [],
    solution: null,
    values: [],
    notes: [],
    history: [],
    elapsed: 0,
    startedAt: 0,
    started: false,
    running: false,
    over: false,
    usedHint: false,
    paused: false,
    selected: -1,
    notesMode: false,
    hintCell: -1,
    generating: false
  };

  var genToken = 0;

  /* ---------- 页面框架 ---------- */

  
  /*
   * 统一终局 UI：游戏只调用 showOverlay(...)。
   * - 终局（胜/负/通关/平局）显示在底部结算面板，棋盘完整可见，可截图。
   * - 暂停等中间态显示为居中 overlay；Escape / 点击遮罩可关闭。
   */
  var page = UI.createPage({
    title: '数独',
    subtitle: '每行、每列、每宫都填入 1…N 且不重复',
    backHref: '../index.html',
    best: {
      storageKey: function () {
        return 'sudoku:best:' + state.diffId;
      },
      label: '最短用时',
      lowerIsBetter: true,
      format: function (v) {
        return UI.formatClock(v);
      }
    }
  })

  function showOverlay(options) { page.showModal(options); }
  function hideOverlay() { page.hideModal(); }
  function __openPauseOverlay() {
    page.showPauseModal({
      icon: '⏸️',
      title: '已暂停',
      text: '按 P 或点击「继续」回到游戏。',
      actionLabel: '继续',
      onAction: function () { setPaused(false); },
      onClose: function () { setPaused(false); }
    });
  }

  var timeEl = UI.el('strong', { text: '0:00.0' });
  var bestEl = UI.el('strong', { text: '—' });
  var remainEl = UI.el('strong', { text: '—' });
  var statusEl = UI.el('p', { class: 'panel__hint', 'aria-live': 'polite' });
  var ruleEl = UI.el('p', { class: 'panel__hint' });

  /* 难度切换 */
  var diffButtons = {};
  var diffRow = UI.el('div', { class: 'segmented', role: 'group', 'aria-label': '难度' });
  DIFFS.forEach(function (d) {
    var btn = UI.el('button', {
      class: 'segmented__btn',
      type: 'button',
      'aria-pressed': 'false',
      text: d.label
    });
    btn.addEventListener('click', function () { switchDiff(d.id); });
    diffButtons[d.id] = btn;
    diffRow.appendChild(btn);
  });

  var undoBtn = UI.el('button', {
    class: 'btn btn--ghost', type: 'button', text: '↩ 撤销'
  });
  undoBtn.addEventListener('click', undo);

  var pauseBtn = UI.el('button', {
    class: 'btn btn--ghost', type: 'button', text: '⏸ 暂停'
  });
  pauseBtn.addEventListener('click', function () {
    setPaused(!state.paused);
  });

  var notesBtn = UI.el('button', {
    class: 'btn', type: 'button', text: '✏️ 笔记：关', 'aria-pressed': 'false'
  });
  notesBtn.addEventListener('click', toggleNotesMode);

  var hintBtn = UI.el('button', {
    class: 'btn', type: 'button', text: '💡 提示'
  });
  hintBtn.addEventListener('click', showHint);

  var panel = UI.el('section', { class: 'panel' }, [
    UI.el('div', { class: 'stat-row' }, [
      UI.el('div', { class: 'stat' }, ['本局用时 ', timeEl]),
      UI.el('div', { class: 'stat' }, ['本难度最佳 ', bestEl]),
      UI.el('div', { class: 'stat' }, ['剩余 ', remainEl])
    ]),
    UI.el('div', { class: 'stat-row' }, [diffRow]),
    UI.el('div', { class: 'stat-row' }, [undoBtn, pauseBtn]),
    UI.el('div', { class: 'stat-row' }, [notesBtn, hintBtn]),
    ruleEl,
    statusEl
  ]);

  var board = UI.el('div', {
    class: 'sdk__board',
    tabindex: '0',
    role: 'grid',
    'aria-label': '数独棋盘'
  });

  var pad = UI.el('div', { class: 'sdk__pad', role: 'group', 'aria-label': '数字键盘' });
var boardWrap = UI.el('div', { class: 'sdk__board-wrap' }, [board]);
  var stage = UI.el('div', { class: 'sdk__stage' }, [boardWrap, pad]);
  var gameArea = UI.el('div', { class: 'sdk' }, [panel, stage]);
  page.main.appendChild(gameArea);
  document.getElementById('app').appendChild(page.root);

  var cellEls = [];

  /* ---------- 构建棋盘 / 数字键盘 ---------- */

  function buildBoard() {
    var n = state.size;
    board.innerHTML = '';
    board.style.setProperty('--n', String(n));
    board.style.setProperty('--note-cols', String(state.boxW));
    cellEls = [];

    for (var i = 0; i < n * n; i++) {
      var r = Math.floor(i / n), c = i % n;
      var cls = 'sdk__cell';
      if (c === n - 1) cls += ' sdk__cell--nobr';
      if (r === n - 1) cls += ' sdk__cell--nobb';
      if ((c + 1) % state.boxW === 0 && c !== n - 1) cls += ' sdk__cell--boxr';
      if ((r + 1) % state.boxH === 0 && r !== n - 1) cls += ' sdk__cell--boxb';

      var cell = UI.el('button', {
        class: cls,
        type: 'button',
        role: 'gridcell',
        'data-idx': String(i),
        'aria-label': ''
      });
      (function (idx) {
        cell.addEventListener('click', function () {
          if (state.over || state.paused || state.generating) return;
          state.selected = idx;
          state.hintCell = -1;
          paint();
        });
      })(i);
      board.appendChild(cell);
      cellEls.push(cell);
    }

    ruleEl.textContent = '目标：每行、每列、每个 ' + state.boxW + '×' + state.boxH +
      ' 宫都填入 1…' + n + ' 且不重复 · 点选格子后输入 · N 笔记 · P 暂停';
  }

  function buildPad() {
    var n = state.size;
    pad.innerHTML = '';
    for (var d = 1; d <= n; d++) {
      (function (digit) {
        var btn = UI.el('button', {
          class: 'btn sdk__pad-btn', type: 'button', text: String(digit)
        });
        btn.addEventListener('click', function () { setValue(state.selected, digit); });
        pad.appendChild(btn);
      })(d);
    }
    var erase = UI.el('button', {
      class: 'btn btn--ghost sdk__pad-btn', type: 'button', text: '⌫', 'aria-label': '清除'
    });
    erase.addEventListener('click', function () { setValue(state.selected, 0); });
    pad.appendChild(erase);
  }

  function updateDiffButtons() {
    DIFFS.forEach(function (d) {
      diffButtons[d.id].setAttribute('aria-pressed', d.id === state.diffId ? 'true' : 'false');
    });
  }

  /* ---------- 绘制 ---------- */

  function conflictFlags(values) {
    var flags = new Array(state.size * state.size).fill(false);
    var units = unitsFor(state.size, state.boxW, state.boxH);
    for (var u = 0; u < units.length; u++) {
      var unit = units[u];
      var seen = {};
      for (var k = 0; k < unit.length; k++) {
        var idx = unit[k];
        var v = values[idx];
        if (!v) continue;
        if (seen[v] !== undefined) {
          flags[idx] = true;
          flags[seen[v]] = true;
        } else {
          seen[v] = idx;
        }
      }
    }
    return flags;
  }

  function remainingCount() {
    var count = 0;
    for (var i = 0; i < state.values.length; i++) if (!state.values[i]) count++;
    return count;
  }

  function describeCell(i, v) {
    var n = state.size;
    var r = Math.floor(i / n) + 1, c = (i % n) + 1;
    var base = '第 ' + r + ' 行第 ' + c + ' 列，';
    if (state.puzzle[i]) return base + '已知数 ' + v;
    if (v) return base + '已填 ' + v;
    return base + '空格';
  }

  function paint() {
    var n = state.size;
    var total = n * n;
    var sel = state.selected;
    var selVal = sel >= 0 ? state.values[sel] : 0;
    var selR = sel >= 0 ? Math.floor(sel / n) : -1;
    var selC = sel >= 0 ? sel % n : -1;
    var selBox = sel >= 0 ? Solver.boxIndex(selR, selC, n, state.boxW, state.boxH) : -1;
    var flags = conflictFlags(state.values);

    for (var i = 0; i < total; i++) {
      var cell = cellEls[i];
      if (!cell) continue;
      var v = state.values[i];
      var cls = 'sdk__cell';
      if (i % n === n - 1) cls += ' sdk__cell--nobr';
      if (Math.floor(i / n) === n - 1) cls += ' sdk__cell--nobb';
      if ((i % n + 1) % state.boxW === 0 && i % n !== n - 1) cls += ' sdk__cell--boxr';
      if ((Math.floor(i / n) + 1) % state.boxH === 0 && Math.floor(i / n) !== n - 1) cls += ' sdk__cell--boxb';

      if (state.puzzle[i]) cls += ' sdk__cell--given';
      else if (v) cls += ' sdk__cell--user';

      if (sel >= 0 && i === sel) {
        cls += ' sdk__cell--selected';
      } else if (sel >= 0) {
        var r = Math.floor(i / n), c = i % n;
        var related = r === selR || c === selC ||
          Solver.boxIndex(r, c, n, state.boxW, state.boxH) === selBox;
        if (related) cls += ' sdk__cell--related';
        if (selVal && v === selVal) cls += ' sdk__cell--same';
      }

      if (flags[i]) cls += ' sdk__cell--error';
      if (i === state.hintCell) cls += ' sdk__cell--hint';

      cell.className = cls;

      if (v) {
        cell.textContent = String(v);
      } else if (state.notes[i] && state.notes[i].length) {
        cell.innerHTML = '';
        var notesDiv = UI.el('div', { class: 'sdk__notes' });
        var present = {};
        state.notes[i].forEach(function (d) { present[d] = 1; });
        for (var d = 1; d <= n; d++) {
          notesDiv.appendChild(UI.el('span', { text: present[d] ? String(d) : '' }));
        }
        cell.appendChild(notesDiv);
      } else {
        cell.textContent = '';
      }
      cell.setAttribute('aria-label', describeCell(i, v));
    }

    remainEl.textContent = String(remainingCount());
    updateStats();
  }

  function updateStats() {
    timeEl.textContent = UI.formatClock(currentElapsed());
    var best = page.getBest();
    bestEl.textContent = best === null || best === undefined ? '—' : UI.formatClock(best);
  }

  /* ---------- 计时 ---------- */

  function currentElapsed() {
    return state.elapsed + (state.running ? Date.now() - state.startedAt : 0);
  }

  var ticker = null;

  function startTicker() {
    stopTicker();
    var ticks = 0;
    ticker = setInterval(function () {
      if (!state.running) return;
      timeEl.textContent = UI.formatClock(currentElapsed());
      if (++ticks % 10 === 0) save();   // 每秒落盘一次
    }, 100);
  }

  function stopTicker() {
    if (ticker !== null) {
      clearInterval(ticker);
      ticker = null;
    }
  }

  function pauseTimer() {
    if (!state.running) return;
    state.elapsed = currentElapsed();
    state.running = false;
    save();
  }

  function resumeTimer() {
    if (!state.started || state.running || state.over) return;
    state.running = true;
    state.startedAt = Date.now();
    startTicker();
  }

  function ensureStarted() {
    if (state.started) return;
    state.started = true;
    state.running = true;
    state.startedAt = Date.now();
    startTicker();
  }

  function setPaused(paused) {
    if (state.over || state.generating) paused = false;
    if (state.paused === paused) return;
    state.paused = paused;
    pauseBtn.textContent = paused ? '▶ 继续' : '⏸ 暂停';
    if (paused) {
      pauseTimer();
      __openPauseOverlay();
    } else {
      hideOverlay();
      resumeTimer();
    }
  }

  /* ---------- 状态栏 / 遮罩 ---------- */
  function setStatus(text) {
    statusEl.textContent = text || '';
  }

  /* ---------- 存档 ---------- */

  function stateKey() {
    return 'sudoku:state:' + state.diffId;
  }

  /*
   * 存档只存题面与玩家进度，不存答案：读档时用 SudokuSolver 重新解一次
   * （题目保证唯一解），顺带完成「题面是否仍然有效」的校验。
   */

  function save() {
    if (state.over) return;
    Storage.set(stateKey(), {
      diff: state.diffId,
      puzzle: state.puzzle,
      values: state.values,
      notes: state.notes,
      history: state.history,
      elapsed: currentElapsed(),
      started: state.started,
      usedHint: state.usedHint
    });
    Storage.set('sudoku:diff', state.diffId);
  }

  function validGrid(arr, n) {
    if (!Array.isArray(arr) || arr.length !== n * n) return false;
    for (var i = 0; i < arr.length; i++) {
      var v = arr[i];
      if (typeof v !== 'number' || Math.floor(v) !== v || v < 0 || v > n) return false;
    }
    return true;
  }

  function loadState(id) {
    var diff = DIFF_BY_ID[id];
    if (!diff) return false;
    var n = diff.size, bw = diff.boxW, bh = diff.boxH;
    var data = Storage.get('sudoku:state:' + id, null);
    if (!data || typeof data !== 'object') return false;
    if (data.diff !== id) return false;
    if (data.over) return false;

    if (!validGrid(data.puzzle, n) || !validGrid(data.values, n)) return false;

    var i;
    for (i = 0; i < n * n; i++) {
      if (data.puzzle[i] && data.values[i] !== data.puzzle[i]) return false;
    }

    if (!Array.isArray(data.notes) || data.notes.length !== n * n) return false;
    for (i = 0; i < n * n; i++) {
      var nt = data.notes[i];
      if (!Array.isArray(nt)) return false;
      var seen = {};
      for (var k = 0; k < nt.length; k++) {
        var d = nt[k];
        if (typeof d !== 'number' || Math.floor(d) !== d || d < 1 || d > n || seen[d]) return false;
        seen[d] = true;
      }
    }

    // 题面必须合法、且仍然只有唯一解（防损坏）。
    var solution = Solver.solve(data.puzzle, n, bw, bh);
    if (!solution) return false;
    if (Solver.countSolutions(data.puzzle, n, bw, bh, 2) !== 1) return false;

    var history = [];
    if (Array.isArray(data.history)) {
      for (i = 0; i < data.history.length; i++) {
        var h = data.history[i];
        if (!h || typeof h !== 'object') continue;
        if (typeof h.idx !== 'number' || h.idx < 0 || h.idx >= n * n) continue;
        if (typeof h.prev !== 'number' || h.prev < 0 || h.prev > n) continue;
        if (typeof h.next !== 'number' || h.next < 0 || h.next > n) continue;
        history.push({
          idx: h.idx,
          prev: h.prev,
          next: h.next,
          prevNotes: Array.isArray(h.prevNotes) ? h.prevNotes.slice() : [],
          peerNotesRemoved: Array.isArray(h.peerNotesRemoved) ? h.peerNotesRemoved.slice() : []
        });
      }
    }

    state.diffId = id;
    state.size = n;
    state.boxW = bw;
    state.boxH = bh;
    state.puzzle = data.puzzle.slice();
    state.solution = solution;
    state.values = data.values.slice();
    state.notes = data.notes.map(function (nt) { return nt.slice(); });
    state.history = history;
    state.elapsed = typeof data.elapsed === 'number' && data.elapsed >= 0 ? Math.round(data.elapsed) : 0;
    state.started = !!data.started;
    state.usedHint = !!data.usedHint;
    state.running = false;
    state.startedAt = 0;
    state.over = false;
    state.paused = false;
    state.selected = -1;
    state.hintCell = -1;
    state.notesMode = false;
    notesBtn.textContent = '✏️ 笔记：关';
    notesBtn.setAttribute('aria-pressed', 'false');
    pauseBtn.textContent = '⏸ 暂停';
    return true;
  }

  /* ---------- 开新局 ---------- */

  function blankNotes(n) {
    var arr = new Array(n);
    for (var i = 0; i < n; i++) arr[i] = [];
    return arr;
  }

  function startGeneration(id) {
    var diff = DIFF_BY_ID[id];
    if (!diff) return;
    var token = ++genToken;
    var n = diff.size;

    state.diffId = id;
    state.size = n;
    state.boxW = diff.boxW;
    state.boxH = diff.boxH;
    state.puzzle = new Array(n * n).fill(0);
    state.solution = null;
    state.values = new Array(n * n).fill(0);
    state.notes = blankNotes(n * n);
    state.history = [];
    state.elapsed = 0;
    state.started = false;
    state.running = false;
    state.startedAt = 0;
    state.over = false;
    state.usedHint = false;
    state.paused = false;
    state.selected = -1;
    state.hintCell = -1;
    state.notesMode = false;
    state.generating = true;
    notesBtn.textContent = '✏️ 笔记：关';
    notesBtn.setAttribute('aria-pressed', 'false');
    pauseBtn.textContent = '⏸ 暂停';

    hideOverlay();
    setStatus('正在生成题目…');
    updateDiffButtons();
    buildBoard();
    buildPad();
    paint();

    setTimeout(function () {
      if (token !== genToken) return;   // 期间又开了新局 / 切了难度
      var result = Solver.generate(diff);
      state.puzzle = result.puzzle;
      state.solution = result.solution;
      state.values = result.puzzle.slice();
      state.notes = blankNotes(n * n);
      state.history = [];
      state.elapsed = 0;
      state.started = false;
      state.running = false;
      state.startedAt = 0;
      state.usedHint = false;
      state.over = false;
      state.selected = -1;
      state.hintCell = -1;
      state.generating = false;

      page.beginRun();
      page.renderBest(page.getBest());
      setStatus('');
      buildBoard();
      buildPad();
      paint();
      save();
    }, 30);
  }

  function reset() {
    startGeneration(state.diffId);
  }

  function switchDiff(id) {
    if (!DIFF_BY_ID[id]) return;
    if (id === state.diffId && !state.over && !state.generating) return;

    genToken++;   // 取消尚未完成的生成

    if (!state.over && !state.generating && state.puzzle.length) {
      save();     // 各难度进度互相独立，先存好当前这局
    }
    stopTicker();

    var loaded = id !== state.diffId ? loadState(id) : false;
    if (loaded) {
      state.generating = false;
      hideOverlay();
      page.beginRun();
      page.renderBest(page.getBest());
      updateDiffButtons();
      buildBoard();
      buildPad();
      paint();
      if (state.started) resumeTimer();
      setStatus('');
    } else {
      startGeneration(id);
    }
  }

  /* ---------- 操作 ---------- */

  function peersOf(idx) {
    var n = state.size, bw = state.boxW, bh = state.boxH;
    var r = Math.floor(idx / n), c = idx % n;
    var seen = {};
    var k, out = [];
    for (k = 0; k < n; k++) { seen[r * n + k] = 1; seen[k * n + c] = 1; }
    var br = Math.floor(r / bh) * bh, bc = Math.floor(c / bw) * bw;
    for (var i = br; i < br + bh; i++) {
      for (var j = bc; j < bc + bw; j++) seen[i * n + j] = 1;
    }
    delete seen[idx];
    for (k in seen) out.push(Number(k));
    return out;
  }

  function removeDigitFromPeers(idx, digit) {
    var removed = [];
    var peers = peersOf(idx);
    for (var i = 0; i < peers.length; i++) {
      var arr = state.notes[peers[i]];
      var pos = arr.indexOf(digit);
      if (pos >= 0) {
        arr.splice(pos, 1);
        removed.push(peers[i]);
      }
    }
    return removed;
  }

  function setValue(idx, digit) {
    if (idx < 0) {
      // 还没选格子：自动挑第一个可填的空格，省一步操作。
      for (var i = 0; i < state.size * state.size; i++) {
        if (!state.puzzle[i]) { idx = i; state.selected = i; break; }
      }
      if (idx < 0) return;
    }
    if (state.over || state.paused || state.generating) return;
    if (state.puzzle[idx]) {
      setStatus('这是题目给定的数字，不能修改');
      return;
    }

    var n = state.size;

    if (digit > 0 && state.notesMode) {
      if (state.values[idx]) return;
      var arr = state.notes[idx];
      var pos = arr.indexOf(digit);
      if (pos >= 0) arr.splice(pos, 1);
      else { arr.push(digit); arr.sort(function (a, b) { return a - b; }); }
      state.hintCell = -1;
      setStatus('');
      paint();
      save();
      return;
    }

    if (state.values[idx] === digit) return;

    var prevVal = state.values[idx];
    var prevNotes = state.notes[idx].slice();
    state.values[idx] = digit;
    state.notes[idx] = [];
    var peerNotesRemoved = digit > 0 ? removeDigitFromPeers(idx, digit) : [];
    state.history.push({
      idx: idx,
      prev: prevVal,
      next: digit,
      prevNotes: prevNotes,
      peerNotesRemoved: peerNotesRemoved
    });

    state.hintCell = -1;
    state.selected = idx;
    setStatus('');
    ensureStarted();
    paint();
    save();

    if (Solver.isValidComplete(state.values, n, state.boxW, state.boxH)) finish();
  }

  function undo() {
    if (state.over || state.paused || state.generating || !state.history.length) return;
    var h = state.history.pop();
    state.values[h.idx] = h.prev;
    state.notes[h.idx] = Array.isArray(h.prevNotes) ? h.prevNotes.slice() : [];
    if (h.next > 0 && Array.isArray(h.peerNotesRemoved)) {
      for (var i = 0; i < h.peerNotesRemoved.length; i++) {
        var pi = h.peerNotesRemoved[i];
        var arr = state.notes[pi];
        if (arr && !state.values[pi] && arr.indexOf(h.next) === -1) {
          arr.push(h.next);
          arr.sort(function (a, b) { return a - b; });
        }
      }
    }
    state.selected = h.idx;
    state.hintCell = -1;
    setStatus('已撤销一步');
    paint();
    save();
  }

  function toggleNotesMode() {
    if (state.over || state.generating) return;
    state.notesMode = !state.notesMode;
    notesBtn.textContent = state.notesMode ? '✏️ 笔记：开' : '✏️ 笔记：关';
    notesBtn.setAttribute('aria-pressed', state.notesMode ? 'true' : 'false');
  }

  function showHint() {
    if (state.over || state.paused || state.generating) return;
    if (!state.solution) return;

    var idx = -1;
    if (state.selected >= 0 && !state.puzzle[state.selected] &&
        state.values[state.selected] !== state.solution[state.selected]) {
      idx = state.selected;
    } else {
      for (var i = 0; i < state.size * state.size; i++) {
        if (!state.puzzle[i] && state.values[i] !== state.solution[i]) { idx = i; break; }
      }
    }
    if (idx < 0) {
      setStatus('没有可提示的空格了');
      return;
    }

    var digit = state.solution[idx];
    var prevNotes = state.notes[idx].slice();
    var prevVal = state.values[idx];
    state.values[idx] = digit;
    state.notes[idx] = [];
    var peerNotesRemoved = removeDigitFromPeers(idx, digit);
    state.history.push({
      idx: idx,
      prev: prevVal,
      next: digit,
      prevNotes: prevNotes,
      peerNotesRemoved: peerNotesRemoved
    });
    state.usedHint = true;
    state.hintCell = idx;
    state.selected = idx;
    ensureStarted();
    setStatus('已填上 ' + digit + '（本局不再计入最佳用时）');
    paint();
    save();

    if (Solver.isValidComplete(state.values, state.size, state.boxW, state.boxH)) finish();
  }

  /* ---------- 结束 ---------- */

  function finish() {
    state.over = true;
    pauseTimer();
    var ms = currentElapsed();

    var record = false;
    if (!state.usedHint) record = page.setBest(ms);

    Storage.remove(stateKey());   // 已结束的对局不留存档
    paint();

    var lines = ['用时 ' + UI.formatClock(ms) + ' · ' + DIFF_BY_ID[state.diffId].label];
    if (state.usedHint) {
      lines.push('本局使用了提示，未计入最佳用时。');
    } else if (record) {
      lines.push('🎉 刷新了本难度的最短用时！');
    } else {
      var best = page.getBest();
      lines.push('本难度最佳 ' + (best === null || best === undefined ? '—' : UI.formatClock(best)));
    }

    showOverlay({
      icon: '🧩',
      title: '完成！',
      hint: '完成的棋盘保持完整，可直接截图。',
      text: lines.join('　'),
      actionLabel: '再来一局',
      onAction: reset
    });
  }

  /* ---------- 输入 ---------- */

  function moveSelection(dr, dc) {
    var n = state.size;
    var idx = state.selected;
    if (idx < 0) idx = 0;
    var r = Math.min(n - 1, Math.max(0, Math.floor(idx / n) + dr));
    var c = Math.min(n - 1, Math.max(0, (idx % n) + dc));
    state.selected = r * n + c;
    state.hintCell = -1;
    paint();
  }

  global.addEventListener('keydown', function (e) {
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    if (e.key === 'p' || e.key === 'P' || e.key === 'Escape') {
      e.preventDefault();
      setPaused(!state.paused);
      return;
    }

    if (state.paused || state.over || state.generating) return;

    if (e.key === 'n' || e.key === 'N') {
      e.preventDefault();
      toggleNotesMode();
      return;
    }

    if ((e.key === 'z' || e.key === 'Z') && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      undo();
      return;
    }
    if (e.key === 'u' || e.key === 'U') {
      e.preventDefault();
      undo();
      return;
    }

    if (e.key === 'ArrowUp') { e.preventDefault(); moveSelection(-1, 0); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); moveSelection(1, 0); return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); moveSelection(0, -1); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); moveSelection(0, 1); return; }

    if (/^[1-9]$/.test(e.key)) {
      var d = Number(e.key);
      if (d <= state.size) setValue(state.selected, d);
      return;
    }
    if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') {
      e.preventDefault();
      setValue(state.selected, 0);
    }
  });

  // 切走标签页 / 窗口失焦：自动暂停；回来不自动继续。
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) setPaused(true);
  });
  global.addEventListener('blur', function () {
    setPaused(true);
  });

  page.onNewGame(reset);

  /* ---------- 启动 ---------- */

  var initialDiff = Storage.get('sudoku:diff', DEFAULT_DIFF);
  if (!DIFF_BY_ID[initialDiff]) initialDiff = DEFAULT_DIFF;

  if (loadState(initialDiff)) {
    page.beginRun();
    page.renderBest(page.getBest());
    updateDiffButtons();
    buildBoard();
    buildPad();
    paint();
    if (state.started) resumeTimer();
    setStatus('');
  } else {
    startGeneration(initialDiff);
  }
})(window);