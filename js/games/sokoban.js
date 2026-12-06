/*
 * sokoban.js — 推箱子。
 *
 * 规格：6 个固定关卡（数据结构、进度推进、续玩方式与打砖块一致）。
 *   目标：把所有箱子推到目标点；箱子只能推、不能拉，别堵死角。
 *   输入：方向键 / WASD 移动 · 棋盘滑动 · 屏幕方向盘 · Z 撤销 · P 暂停。
 *   计时：首次移动起表，切走标签页 / 失焦自动暂停。
 *   提示 / 演示：由 SokobanSolver（IDA*，思路同数字华容道求解器）给出；
 *   用过提示或演示的关不计入「本关最少步数」。
 * 存档：每次移动后立即落盘；过关后记「续玩点」，退出再进入从下一关继续。
 */
(function (global) {
  'use strict';

  var Storage = global.FunGamesStorage;
  var UI = global.FunGamesUI;
  var Solver = global.SokobanSolver;

  var BEST_KEY = 'sokoban:maxLevel';   // 徽章：最远到达的关卡（1 起）
  var CLEAR_KEY = 'sokoban:cleared';   // 通关次数
  var SAVE_KEY = 'sokoban:state';

  /*
   * 关卡数据：每行一个字符串。
   *   '#' 墙   ' ' 地面   '.' 目标点
   *   '$' 箱子  '@' 玩家   '*' 箱子在目标上   '+' 玩家在目标上
   * 关卡为固定数据，全部经过 SokobanSolver 验证：可解且最优推动数递增。
   */
  var LEVELS = [
    {
      name: '第 1 关',
      hint: '把箱子推到目标点上',
      rows: [
        '#####',
        '# . #',
        '# $ #',
        '# @ #',
        '#####'
      ]
    },
    {
      name: '第 2 关',
      hint: '两个箱子，先想清楚顺序',
      rows: [
        '######',
        '#. $@#',
        '# $  #',
        '#    #',
        '# .  #',
        '######'
      ]
    },
    {
      name: '第 3 关',
      hint: '三个箱子，注意别堵死角',
      rows: [
        '#######',
        '#   . #',
        '#.  $ #',
        '#$$  .#',
        '#@    #',
        '#######'
      ]
    },
    {
      name: '第 4 关',
      hint: '四个箱子，规划推动路线',
      rows: [
        '#######',
        '#.    #',
        '# $.  #',
        '# $$ .#',
        '#$.   #',
        '#@    #',
        '#######'
      ]
    },
    {
      name: '第 5 关',
      hint: '五个箱子，有些已经就位',
      rows: [
        '########',
        '# * .  #',
        '#. $   #',
        '# $    #',
        '# . $  #',
        '#  . $@#',
        '########'
      ]
    },
    {
      name: '第 6 关',
      hint: '六个箱子，最后的综合考验',
      rows: [
        '########',
        '#    . #',
        '# . $  #',
        '#  $   #',
        '# * .$ #',
        '#   $$.#',
        '#  .@  #',
        '########'
      ]
    }
  ];

  function bestKey(level) {
    return 'sokoban:best:' + level;
  }

  var state = {
    level: 0,
    st: null,             // SokobanSolver.parse 的结果
    moves: 0,
    pushes: 0,
    history: [],          // { player, boxes, moves, pushes }
    elapsed: 0,
    startedAt: 0,
    started: false,
    running: false,
    over: false,          // 本关已完成（等待进入下一关）
    paused: false,
    usedHint: false,
    hintPush: null,       // { from, to }
    demo: { active: false, pushes: [], index: 0, timer: null },
    advanceTimer: null,
    maxLevel: 0,
    cleared: 0
  };

  var HISTORY_LIMIT = 300;
  var DEMO_STEP_MS = 220;
  var ADVANCE_DELAY_MS = 1600;

  /* ---------- 页面框架 ---------- */

  var page = UI.createPage({
    title: '推箱子',
    subtitle: '把所有箱子推到目标点',
    backHref: '../index.html',
    best: {
      storageKey: BEST_KEY,
      label: '最远关卡',
      recordMessage: '🎉 推进到更远的关卡！',
      format: function (v) {
        return '第 ' + Number(v) + ' 关';
      }
    }
  });

  var timeEl = UI.el('strong', { text: '0:00.0' });
  var levelEl = UI.el('strong', { text: '1' });
  var movesEl = UI.el('strong', { text: '0' });
  var bestLevelEl = UI.el('strong', { text: '—' });
  var maxLevelEl = UI.el('strong', { text: '—' });
  var clearedEl = UI.el('strong', { text: '0' });
  var statusEl = UI.el('p', { class: 'panel__hint', 'aria-live': 'polite' });
  var ruleEl = UI.el('p', { class: 'panel__hint' });

  var undoBtn = UI.el('button', {
    class: 'btn btn--ghost', type: 'button', text: '↩ 撤销'
  });
  undoBtn.addEventListener('click', undo);

  var pauseBtn = UI.el('button', {
    class: 'btn btn--ghost', type: 'button', text: '⏸ 暂停'
  });
  pauseBtn.addEventListener('click', function () { setPaused(!state.paused); });

  var replayBtn = UI.el('button', {
    class: 'btn btn--ghost', type: 'button', text: '↺ 重玩'
  });
  replayBtn.addEventListener('click', function () { startLevel(state.level); });

  var hintBtn = UI.el('button', {
    class: 'btn', type: 'button', text: '💡 提示'
  });
  hintBtn.addEventListener('click', showHint);

  var demoBtn = UI.el('button', {
    class: 'btn', type: 'button', text: '▶ 演示'
  });
  demoBtn.addEventListener('click', function () {
    if (state.demo.active) stopDemo();
    else startDemo();
  });

  var panel = UI.el('section', { class: 'panel' }, [
    UI.el('div', { class: 'stat-row' }, [
      UI.el('div', { class: 'stat' }, ['关卡 ', levelEl]),
      UI.el('div', { class: 'stat' }, ['步数 ', movesEl]),
      UI.el('div', { class: 'stat' }, ['本关最佳 ', bestLevelEl])
    ]),
    UI.el('div', { class: 'stat-row' }, [
      UI.el('div', { class: 'stat' }, ['用时 ', timeEl]),
      UI.el('div', { class: 'stat' }, ['最远关卡 ', maxLevelEl]),
      UI.el('div', { class: 'stat' }, ['通关次数 ', clearedEl])
    ]),
    UI.el('div', { class: 'stat-row' }, [undoBtn, pauseBtn, replayBtn]),
    UI.el('div', { class: 'stat-row' }, [hintBtn, demoBtn]),
    ruleEl,
    statusEl
  ]);

  var board = UI.el('div', {
    class: 'skb__board',
    tabindex: '0',
    role: 'application',
    'aria-label': '推箱子棋盘'
  });

  var pad = UI.el('div', { class: 'skb__pad', role: 'group', 'aria-label': '方向键盘' });
  [
    { dir: 'up', text: '▲', cls: 'skb__pad-up' },
    { dir: 'left', text: '◀', cls: 'skb__pad-left' },
    { dir: 'down', text: '▼', cls: 'skb__pad-down' },
    { dir: 'right', text: '▶', cls: 'skb__pad-right' }
  ].forEach(function (item) {
    var btn = UI.el('button', {
      class: 'btn skb__pad-btn ' + item.cls, type: 'button', text: item.text,
      'aria-label': '向' + item.dir + '移动'
    });
    btn.addEventListener('click', function () { tryMove(item.dir); });
    pad.appendChild(btn);
  });

  var overlay = UI.el('div', { class: 'overlay', hidden: 'hidden' });
  var boardWrap = UI.el('div', { class: 'skb__board-wrap' }, [board]);
  var stage = UI.el('div', { class: 'skb__stage' }, [boardWrap, pad, overlay]);
  var gameArea = UI.el('div', { class: 'skb' }, [panel, stage]);
  page.main.appendChild(gameArea);
  document.getElementById('app').appendChild(page.root);

  var cellEls = [];

  /* ---------- 构建棋盘 / 绘制 ---------- */

  function buildBoard() {
    var st = state.st;
    board.innerHTML = '';
    board.style.setProperty('--w', String(st.w));
    board.style.setProperty('--h', String(st.h));
    cellEls = [];

    for (var i = 0; i < st.w * st.h; i++) {
      var cell = UI.el('div', { class: 'skb__cell', role: 'gridcell' });
      cell.appendChild(UI.el('i', { class: 'skb__goal' }));
      cell.appendChild(UI.el('i', { class: 'skb__box' }));
      cell.appendChild(UI.el('i', { class: 'skb__player' }));
      board.appendChild(cell);
      cellEls.push(cell);
    }

    ruleEl.textContent = '目标：把所有箱子推到目标点 · 方向键 / WASD 移动 · 推箱子 · Z 撤销 · P 暂停';
  }

  function paint() {
    var st = state.st;
    if (!st) return;
    var boxSet = {};
    var i;
    for (i = 0; i < st.boxes.length; i++) boxSet[st.boxes[i]] = 1;

    for (i = 0; i < st.w * st.h; i++) {
      var cell = cellEls[i];
      if (!cell) continue;
      var cls = 'skb__cell';
      if (st.walls[i]) {
        cls += ' skb__cell--wall';
      } else {
        cls += ' skb__cell--floor';
        if (st.goalArr[i]) cls += ' skb__cell--goal';
        if (boxSet[i]) cls += ' skb__cell--box';
        if (st.player === i) cls += ' skb__cell--player';
      }
      if (state.hintPush) {
        if (state.hintPush.from === i) cls += ' skb__cell--hint-from';
        if (state.hintPush.to === i) cls += ' skb__cell--hint-to';
      }
      cell.className = cls;
    }
    updateStats();
  }

  function updateStats() {
    timeEl.textContent = UI.formatClock(currentElapsed());
    levelEl.textContent = String(state.level + 1);
    movesEl.textContent = String(state.moves);
    var best = Storage.get(bestKey(state.level), null);
    bestLevelEl.textContent = best === null || best === undefined ? '—' : (best + ' 步');
    maxLevelEl.textContent = state.maxLevel > 0 ? ('第 ' + state.maxLevel + ' 关') : '—';
    clearedEl.textContent = String(state.cleared);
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
      if (++ticks % 10 === 0) saveState();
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
    saveState();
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
    if (state.over) paused = false;
    if (state.paused === paused) return;
    state.paused = paused;
    pauseBtn.textContent = paused ? '▶ 继续' : '⏸ 暂停';

    if (paused) {
      stopDemo();
      pauseTimer();
      showOverlay({
        icon: '⏸️',
        title: '已暂停',
        text: '计时已停止。按 P 或点击「继续」回到游戏。',
        actionLabel: '继续',
        onAction: function () { setPaused(false); }
      });
    } else {
      hideOverlay();
      resumeTimer();
    }
  }

  /* ---------- 状态栏 / 遮罩 ---------- */

  function setStatus(text) {
    statusEl.textContent = text || '';
  }

  function showOverlay(options) {
    overlay.innerHTML = '';
    overlay.hidden = false;

    var primary = UI.el('button', {
      class: 'btn' + (options.danger ? ' btn--danger' : ''),
      type: 'button',
      text: options.actionLabel || '继续'
    });
    primary.addEventListener('click', function () {
      if (options.onAction) options.onAction();
    });

    overlay.appendChild(UI.el('div', {
      class: 'overlay__icon', 'aria-hidden': 'true', text: options.icon || '🎯'
    }));
    overlay.appendChild(UI.el('h2', { class: 'overlay__title', text: options.title || '' }));
    overlay.appendChild(UI.el('p', { class: 'overlay__text', text: options.text || '' }));
    overlay.appendChild(UI.el('div', { class: 'overlay__actions' }, [primary]));
  }

  function hideOverlay() {
    overlay.hidden = true;
    overlay.innerHTML = '';
  }

  /* ---------- 关卡流程 ---------- */

  function startLevel(index) {
    var lvl = LEVELS[index];
    if (!lvl) return;
    if (state.advanceTimer !== null) {
      clearTimeout(state.advanceTimer);
      state.advanceTimer = null;
    }
    stopDemo();
    stopTicker();

    state.level = index;
    state.st = Solver.parse(lvl.rows);
    state.moves = 0;
    state.pushes = 0;
    state.history = [];
    state.elapsed = 0;
    state.started = false;
    state.running = false;
    state.startedAt = 0;
    state.over = false;
    state.paused = false;
    var tainted = state.usedHint;   // 进入新关前记录：本关是否用过提示 / 演示
    state.usedHint = false;
    state.hintPush = null;
    pauseBtn.textContent = '⏸ 暂停';

    var reached = index + 1;
    if (!tainted && reached > state.maxLevel) {
      state.maxLevel = reached;
      page.setBest(reached);
    }

    page.beginRun();
    page.renderBest(page.getBest());

    hideOverlay();
    buildBoard();
    paint();
    setStatus(lvl.hint ? ('提示：' + lvl.hint) : '');
    saveState();
  }

  function levelClear() {
    state.over = true;
    pauseTimer();
    stopDemo();

    // 每关最少步数（用过提示 / 演示的关不计）
    var record = false;
    if (!state.usedHint) {
      var key = bestKey(state.level);
      var prev = Storage.get(key, null);
      if (prev === null || prev === undefined || state.moves < prev) {
        Storage.set(key, state.moves);
        record = true;
      }
    }

    paint();

    if (state.level >= LEVELS.length - 1) {
      allCleared();
      return;
    }

    // 棋盘已到终态，无法原样恢复：记「续玩点」，下次从下一关继续
    Storage.set(SAVE_KEY, { v: 1, resumeAfter: state.level });

    var best = Storage.get(bestKey(state.level), null);
    var lines = [
      '步数 ' + state.moves + ' · 推动 ' + state.pushes,
      state.usedHint ? '本关使用了提示 / 演示，未计入最少步数。'
        : (record ? '🎉 刷新了本关最少步数！'
          : '本关最佳 ' + (best === null || best === undefined ? '—' : best + ' 步'))
    ];

    showOverlay({
      icon: '🎯',
      title: LEVELS[state.level].name + ' 完成！',
      text: lines.join('　'),
      actionLabel: '下一关',
      onAction: nextLevel
    });
    setStatus('过关！');

    // 与打砖块一致：短暂展示后自动进入下一关
    state.advanceTimer = setTimeout(function () {
      state.advanceTimer = null;
      nextLevel();
    }, ADVANCE_DELAY_MS);
  }

  function nextLevel() {
    if (state.advanceTimer !== null) {
      clearTimeout(state.advanceTimer);
      state.advanceTimer = null;
    }
    if (state.level < LEVELS.length - 1) startLevel(state.level + 1);
  }

  function allCleared() {
    Storage.remove(SAVE_KEY);
    var counted = !state.usedHint;   // 用过提示 / 演示的通关不计入通关次数与最远关卡
    var reached = LEVELS.length;
    if (counted) {
      state.cleared = (Storage.get(CLEAR_KEY, 0) | 0) + 1;
      Storage.set(CLEAR_KEY, state.cleared);
      if (reached > state.maxLevel) {
        state.maxLevel = reached;
        page.setBest(reached);
      }
    }
    paint();
    showOverlay({
      icon: '🏆',
      title: '通关！',
      text: '六关全部完成 · 最后一关步数 ' + state.moves + (counted
        ? ' · 累计通关 ' + state.cleared + ' 次'
        : ' · 本局使用提示 / 演示，未计入通关次数与最远关卡'),
      actionLabel: '再来一轮',
      onAction: resetGame
    });
    setStatus('通关！');
  }

  function resetGame() {
    if (state.advanceTimer !== null) {
      clearTimeout(state.advanceTimer);
      state.advanceTimer = null;
    }
    state.cleared = Storage.get(CLEAR_KEY, 0) | 0;
    startLevel(0);
  }

  /* ---------- 操作 ---------- */

  function tryMove(dir) {
    if (state.over || state.paused || state.demo.active || !state.st) return;
    var d = null;
    if (dir === 'up') d = { dr: -1, dc: 0 };
    else if (dir === 'down') d = { dr: 1, dc: 0 };
    else if (dir === 'left') d = { dr: 0, dc: -1 };
    else if (dir === 'right') d = { dr: 0, dc: 1 };
    else return;

    var st = state.st;
    var w = st.w, h = st.h;
    var pr = (st.player / w) | 0, pc = st.player % w;
    var nr = pr + d.dr, nc = pc + d.dc;
    if (nr < 0 || nr >= h || nc < 0 || nc >= w) return;
    var dest = nr * w + nc;
    if (st.walls[dest]) return;

    var boxIndex = st.boxes.indexOf(dest);
    var nextPlayer = dest;

    if (boxIndex >= 0) {
      var br = nr + d.dr, bc = nc + d.dc;
      if (br < 0 || br >= h || bc < 0 || bc >= w) return;
      var beyond = br * w + bc;
      if (st.walls[beyond] || st.boxes.indexOf(beyond) >= 0) return;

      state.history.push({
        player: st.player,
        boxes: st.boxes.slice(),
        moves: state.moves,
        pushes: state.pushes
      });
      if (state.history.length > HISTORY_LIMIT) state.history.shift();

      st.boxes[boxIndex] = beyond;
      st.player = nextPlayer;
      state.pushes++;
    } else {
      state.history.push({
        player: st.player,
        boxes: st.boxes.slice(),
        moves: state.moves,
        pushes: state.pushes
      });
      if (state.history.length > HISTORY_LIMIT) state.history.shift();
      st.player = nextPlayer;
    }
    state.moves++;

    state.hintPush = null;
    ensureStarted();
    setStatus('');
    paint();
    saveState();

    if (Solver.isSolved(st)) levelClear();
  }

  function undo() {
    if (state.over || state.paused || state.demo.active || !state.history.length) return;
    var snap = state.history.pop();
    state.st.player = snap.player;
    state.st.boxes = snap.boxes.slice();
    state.moves = snap.moves;
    state.pushes = snap.pushes;
    state.hintPush = null;
    setStatus('已撤销一步');
    paint();
    saveState();
  }

  function showHint() {
    if (state.over || state.paused || state.demo.active || !state.st) return;
    if (Solver.isSolved(state.st)) {
      setStatus('已经完成啦');
      return;
    }
    var res = Solver.solve(state.st, { timeLimit: 800, nodeLimit: 600000 });
    if (res.found && res.pushes && res.pushes.length) {
      state.usedHint = true;
      state.hintPush = { from: res.pushes[0].from, to: res.pushes[0].to };
      setStatus('提示：把发光的箱子推向目标格（本关不再计入最少步数）');
      page.toast('💡 已用提示，本关不计入最少步数');
    } else {
      setStatus('这一关暂时求不出提示');
    }
    paint();
    saveState();
  }

  function startDemo() {
    if (state.over || state.paused || state.demo.active || !state.st) return;
    if (Solver.isSolved(state.st)) {
      setStatus('已经完成啦');
      return;
    }
    var res = Solver.solve(state.st, { timeLimit: 1500, nodeLimit: 2000000 });
    if (!res.found || !res.pushes || !res.pushes.length) {
      page.toast('这一关暂时求不出解法');
      setStatus('这一关暂时求不出解法');
      return;
    }
    // 演示会直接改盘面，等同于用了提示：不计入本关最少步数
    state.usedHint = true;
    state.demo.active = true;
    state.demo.pushes = res.pushes;
    state.demo.index = 0;
    demoBtn.textContent = '⏹ 停止';
    setStatus('正在演示解法…');
    state.demo.timer = setInterval(demoStep, DEMO_STEP_MS);
    saveState();
  }

  function stopDemo() {
    if (!state.demo.active) return;
    if (state.demo.timer !== null) {
      clearInterval(state.demo.timer);
      state.demo.timer = null;
    }
    state.demo.active = false;
    state.demo.pushes = [];
    state.demo.index = 0;
    demoBtn.textContent = '▶ 演示';
    saveState();   // 立即落盘：位置 + “用过演示”标记
  }

  function demoStep() {
    if (!state.demo.active) return;
    if (state.demo.index >= state.demo.pushes.length) {
      stopDemo();
      setStatus('演示结束');
      return;
    }
    var push = state.demo.pushes[state.demo.index++];
    var bi = state.st.boxes.indexOf(push.from);
    if (bi < 0) {
      stopDemo();
      setStatus('演示中断：盘面已变化');
      return;
    }
    state.st.boxes[bi] = push.to;
    state.st.player = push.from;   // 玩家移到箱子原来的一侧（只统计步数由玩家自己决定）
    paint();
    saveState();

    if (Solver.isSolved(state.st)) {
      stopDemo();
      levelClear();
    }
  }

  /* ---------- 存档 ---------- */

  function saveState() {
    if (state.over || !state.st) return;
    Storage.set(SAVE_KEY, {
      v: 1,
      level: state.level,
      player: state.st.player,
      boxes: state.st.boxes.slice(),
      moves: state.moves,
      pushes: state.pushes,
      history: state.history.slice(-HISTORY_LIMIT),
      elapsed: currentElapsed(),
      started: state.started,
      usedHint: state.usedHint
    });
  }

  function validCell(v, st) {
    return typeof v === 'number' && v >= 0 && v < st.w * st.h && !st.walls[v];
  }

  function loadState() {
    var d = Storage.get(SAVE_KEY, null);
    if (!d || d.v !== 1) return false;

    // 情况一：上次在过关遮罩处退出 —— 直接从下一关继续
    if (typeof d.resumeAfter === 'number') {
      var next = d.resumeAfter + 1;
      if (next < 0 || next >= LEVELS.length) return false;
      startLevel(next);
      return true;
    }

    if (typeof d.level !== 'number' || d.level < 0 || d.level >= LEVELS.length) return false;
    var st = Solver.parse(LEVELS[d.level].rows);
    var n = st.w * st.h;
    var i;

    if (!Array.isArray(d.boxes) || d.boxes.length !== st.boxes.length) return false;
    var seen = {};
    for (i = 0; i < d.boxes.length; i++) {
      var b = d.boxes[i];
      if (!validCell(b, st) || seen[b]) return false;
      seen[b] = true;
    }
    if (typeof d.player !== 'number' || !validCell(d.player, st) || seen[d.player]) return false;

    var history = [];
    if (Array.isArray(d.history)) {
      for (i = 0; i < d.history.length; i++) {
        var h = d.history[i];
        if (!h || typeof h !== 'object') continue;
        if (typeof h.player !== 'number' || !validCell(h.player, st)) continue;
        if (!Array.isArray(h.boxes) || h.boxes.length !== st.boxes.length) continue;
        var hSeen = {};
        var ok = true;
        for (var k = 0; k < h.boxes.length; k++) {
          if (!validCell(h.boxes[k], st) || hSeen[h.boxes[k]]) { ok = false; break; }
          hSeen[h.boxes[k]] = 1;
        }
        if (!ok) continue;
        history.push({
          player: h.player,
          boxes: h.boxes.slice(),
          moves: typeof h.moves === 'number' ? h.moves : 0,
          pushes: typeof h.pushes === 'number' ? h.pushes : 0
        });
      }
    }

    stopDemo();
    stopTicker();
    state.level = d.level;
    state.st = st;
    state.st.boxes = d.boxes.slice();
    state.st.player = d.player;
    state.moves = typeof d.moves === 'number' && d.moves >= 0 ? Math.floor(d.moves) : 0;
    state.pushes = typeof d.pushes === 'number' && d.pushes >= 0 ? Math.floor(d.pushes) : 0;
    state.history = history;
    state.elapsed = typeof d.elapsed === 'number' && d.elapsed >= 0 ? Math.round(d.elapsed) : 0;
    state.started = !!d.started;
    state.usedHint = !!d.usedHint;
    state.running = false;
    state.startedAt = 0;
    state.over = false;
    state.paused = false;
    state.hintPush = null;
    pauseBtn.textContent = '⏸ 暂停';

    page.beginRun();
    page.renderBest(page.getBest());

    hideOverlay();
    buildBoard();
    paint();
    setStatus('');
    if (state.started) resumeTimer();
    return true;
  }

  /* ---------- 输入 ---------- */

  global.addEventListener('keydown', function (e) {
    var tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    if (e.key === 'p' || e.key === 'P' || e.key === 'Escape') {
      e.preventDefault();
      setPaused(!state.paused);
      return;
    }

    if (state.paused || state.over || state.demo.active) return;

    var key = e.key;
    if (key === 'ArrowUp' || key === 'w' || key === 'W') { e.preventDefault(); tryMove('up'); }
    else if (key === 'ArrowDown' || key === 's' || key === 'S') { e.preventDefault(); tryMove('down'); }
    else if (key === 'ArrowLeft' || key === 'a' || key === 'A') { e.preventDefault(); tryMove('left'); }
    else if (key === 'ArrowRight' || key === 'd' || key === 'D') { e.preventDefault(); tryMove('right'); }
    else if (key === 'z' || key === 'Z' || key === 'u' || key === 'U') { e.preventDefault(); undo();
    }
  });

  UI.onSwipe(board, function (dir) {
    tryMove(dir);
  });

  // 切走标签页 / 窗口失焦：自动暂停；回来不自动继续。
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) setPaused(true);
  });
  global.addEventListener('blur', function () {
    setPaused(true);
  });

  page.onNewGame(resetGame);

  /* ---------- 启动 ---------- */

  state.maxLevel = Storage.get(BEST_KEY, 0) | 0;
  state.cleared = Storage.get(CLEAR_KEY, 0) | 0;

  if (!loadState()) {
    startLevel(0);
  }
})(window);