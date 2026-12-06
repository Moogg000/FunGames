/*
 * maze.js — 迷宫。
 *
 * 规格：三档难度，非关卡制（结构同数独：每档独立存档与最佳）。
 *   简单 20×20 · 中等 30×30 · 困难 30×30·进阶。
 * 生成：先随机一条足够长的自避主路（Warnsdorff 启发），再用随机 Kruskal
 *   把它补成覆盖全图的完美迷宫（主路即唯一解）；困难档再在主路的同一侧枝内
 *   开若干环路，制造迷惑但不缩短最优路线。详见 maze-gen.js。
 * 输入：方向键 / WASD · 画布滑动 · 屏幕方向盘（可长按连走）· P 暂停。
 * 计时：首次移动起表；走过终点即过关，用时即本难度最佳（精确到 0.1s）。
 * 提示 / 演示：BFS 最短路给一步高亮或自动走完全程；用过不计入最佳。
 */
(function (global) {
  'use strict';

  var Storage = global.FunGamesStorage;
  var UI = global.FunGamesUI;
  var Gen = global.MazeGen;

  var DIFFS = Gen.DIFFICULTIES;
  var DIFF_BY_ID = {};
  DIFFS.forEach(function (d) { DIFF_BY_ID[d.id] = d; });

  var DEFAULT_DIFF = 'easy';
  var DEMO_STEP_MS = 140;
  var HOLD_STEP_MS = 140;

  var state = {
    diffId: DEFAULT_DIFF,
    maze: null,
    player: 0,
    visited: null,
    moves: 0,
    elapsed: 0,
    startedAt: 0,
    started: false,
    running: false,
    over: false,
    paused: false,
    usedHint: false,
    hintNext: -1,
    demo: { active: false, path: [], index: 0, timer: null }
  };

  /* ---------- 页面框架 ---------- */

  var page = UI.createPage({
    title: '迷宫',
    subtitle: '找到出口',
    backHref: '../index.html',
    best: {
      storageKey: function () {
        return 'maze:best:' + state.diffId;
      },
      label: '本难度最佳',
      lowerIsBetter: true,
      recordMessage: '🎉 刷新本难度最佳用时！',
      format: function (v) {
        return UI.formatClock(v);
      }
    }
  });

  var timeEl = UI.el('strong', { text: '0:00.0' });
  var movesEl = UI.el('strong', { text: '0' });
  var bestEl = UI.el('strong', { text: '—' });
  var statusEl = UI.el('p', { class: 'panel__hint', 'aria-live': 'polite' });
  var ruleEl = UI.el('p', { class: 'panel__hint' });

  var diffButtons = {};
  var diffRow = UI.el('div', { class: 'segmented', role: 'group', 'aria-label': '难度' });
  DIFFS.forEach(function (d) {
    var btn = UI.el('button', {
      class: 'segmented__btn', type: 'button', 'aria-pressed': 'false', text: d.label
    });
    btn.addEventListener('click', function () { switchDiff(d.id); });
    diffButtons[d.id] = btn;
    diffRow.appendChild(btn);
  });

  var pauseBtn = UI.el('button', {
    class: 'btn btn--ghost', type: 'button', text: '⏸ 暂停'
  });
  pauseBtn.addEventListener('click', function () { setPaused(!state.paused); });

  var restartBtn = UI.el('button', {
    class: 'btn btn--ghost', type: 'button', text: '↺ 重来'
  });
  restartBtn.addEventListener('click', restartMaze);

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
      UI.el('div', { class: 'stat' }, ['本局用时 ', timeEl]),
      UI.el('div', { class: 'stat' }, ['步数 ', movesEl]),
      UI.el('div', { class: 'stat' }, ['本难度最佳 ', bestEl])
    ]),
    UI.el('div', { class: 'stat-row' }, [diffRow]),
    UI.el('div', { class: 'stat-row' }, [pauseBtn, restartBtn]),
    UI.el('div', { class: 'stat-row' }, [hintBtn, demoBtn]),
    ruleEl,
    statusEl
  ]);

  var canvas = UI.el('canvas', { class: 'mz__canvas', tabindex: '0' });
  var pad = UI.el('div', { class: 'mz__pad', role: 'group', 'aria-label': '方向键盘' });
  [
    { dir: 'up', text: '▲', cls: 'mz__pad-up' },
    { dir: 'left', text: '◀', cls: 'mz__pad-left' },
    { dir: 'down', text: '▼', cls: 'mz__pad-down' },
    { dir: 'right', text: '▶', cls: 'mz__pad-right' }
  ].forEach(function (item) {
    var btn = UI.el('button', {
      class: 'btn mz__pad-btn ' + item.cls, type: 'button', text: item.text,
      'aria-label': '向' + item.dir + '移动'
    });
    var hold = null;
    var lastDownAt = 0;
    btn.addEventListener('click', function () {
      // 鼠标 / 触屏会在 pointerdown 之后补一次 click，避免同一按压实走两格
      if (Date.now() - lastDownAt < 400) return;
      tryMove(item.dir);
    });
    btn.addEventListener('pointerdown', function () {
      lastDownAt = Date.now();
      tryMove(item.dir);
      if (hold !== null) clearInterval(hold);
      hold = setInterval(function () { tryMove(item.dir); }, HOLD_STEP_MS);
    });
    function release() {
      if (hold !== null) { clearInterval(hold); hold = null; }
    }
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointerleave', release);
    btn.addEventListener('pointercancel', release);
    pad.appendChild(btn);
  });

  var overlay = UI.el('div', { class: 'overlay', hidden: 'hidden' });
  var boardWrap = UI.el('div', { class: 'mz__board-wrap' }, [canvas]);
  var stage = UI.el('div', { class: 'mz__stage' }, [boardWrap, pad, overlay]);
  var gameArea = UI.el('div', { class: 'mz' }, [panel, stage]);
  page.main.appendChild(gameArea);
  document.getElementById('app').appendChild(page.root);

  var ctx = null;
  try {
    ctx = canvas.getContext ? canvas.getContext('2d') : null;
  } catch (err) {
    ctx = null;
  }

  /* ---------- 颜色（跟随主题变量） ---------- */

  function cssVar(name, fallback) {
    try {
      if (global.getComputedStyle) {
        var v = global.getComputedStyle(document.documentElement).getPropertyValue(name);
        if (v && v.trim()) return v.trim();
      }
    } catch (err) { /* ignore */ }
    return fallback;
  }

  function palette() {
    return {
      floor: cssVar('--surface', '#ffffff'),
      wall: cssVar('--text-dim', '#5d6779'),
      player: cssVar('--accent', '#3a6de0'),
      exit: cssVar('--success', '#2b9457'),
      trail: cssVar('--accent-soft', 'rgba(58,109,224,0.22)'),
      hint: cssVar('--warning', '#c98a16')
    };
  }

  /* ---------- 尺寸与绘制 ---------- */

  function fitCanvas() {
    if (!canvas || !state.maze) return;
    var cw = 440;
    try {
      if (canvas.clientWidth) cw = canvas.clientWidth;
      else if (boardWrap && boardWrap.clientWidth) cw = boardWrap.clientWidth;
    } catch (err) { /* ignore */ }
    if (!cw || cw < 120) cw = 440;
    cw = Math.min(440, Math.max(160, cw));

    var dpr = 1;
    try { dpr = global.devicePixelRatio || 1; } catch (err) { /* ignore */ }

    canvas.style.aspectRatio = state.maze.w + ' / ' + state.maze.h;
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(cw * state.maze.h / state.maze.w * dpr);
    draw();
  }

  function centerOf(i, cellW, cellH) {
    var w = state.maze.w;
    return {
      x: (i % w + 0.5) * cellW,
      y: (((i / w) | 0) + 0.5) * cellH
    };
  }

  function draw() {
    if (!ctx || !state.maze) return;
    var maze = state.maze;
    var w = maze.w, h = maze.h;
    var cw = canvas.width, ch = canvas.height;
    if (cw < 2 || ch < 2) return;
    var cellW = cw / w, cellH = ch / h;
    var pal = palette();
    var i, r, c;

    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = pal.floor;
    ctx.fillRect(0, 0, cw, ch);

    // 起点 / 终点
    var s = centerOf(maze.start, cellW, cellH);
    ctx.beginPath();
    ctx.arc(s.x, s.y, Math.min(cellW, cellH) * 0.16, 0, Math.PI * 2);
    ctx.fillStyle = pal.trail;
    ctx.fill();

    var e = centerOf(maze.exit, cellW, cellH);
    var er = Math.min(cellW, cellH) * 0.3;
    ctx.globalAlpha = 0.28;
    ctx.fillStyle = pal.exit;
    ctx.fillRect(e.x - er, e.y - er, er * 2, er * 2);
    ctx.globalAlpha = 1;
    ctx.lineWidth = Math.max(1.5, Math.min(cellW, cellH) * 0.08);
    ctx.strokeStyle = pal.exit;
    ctx.strokeRect(e.x - er, e.y - er, er * 2, er * 2);

    // 走过的轨迹
    if (state.visited) {
      ctx.fillStyle = pal.trail;
      for (i = 0; i < w * h; i++) {
        if (!state.visited[i]) continue;
        var p = centerOf(i, cellW, cellH);
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.min(cellW, cellH) * 0.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 提示的下一步
    if (state.hintNext >= 0) {
      var hp = centerOf(state.hintNext, cellW, cellH);
      ctx.lineWidth = Math.max(2, Math.min(cellW, cellH) * 0.1);
      ctx.strokeStyle = pal.hint;
      ctx.beginPath();
      ctx.arc(hp.x, hp.y, Math.min(cellW, cellH) * 0.34, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 墙（内部隔墙 + 外框）
    var wallW = Math.max(2, Math.min(cellW, cellH) * 0.14);
    ctx.strokeStyle = pal.wall;
    ctx.lineWidth = wallW;
    ctx.lineCap = 'square';
    ctx.beginPath();
    for (r = 0; r < h; r++) {
      for (c = 0; c < w - 1; c++) {
        if (maze.vWalls[r * (w - 1) + c]) {
          var x = (c + 1) * cellW;
          ctx.moveTo(x, r * cellH);
          ctx.lineTo(x, (r + 1) * cellH);
        }
      }
    }
    for (r = 0; r < h - 1; r++) {
      for (c = 0; c < w; c++) {
        if (maze.hWalls[r * w + c]) {
          var y = (r + 1) * cellH;
          ctx.moveTo(c * cellW, y);
          ctx.lineTo((c + 1) * cellW, y);
        }
      }
    }
    ctx.stroke();
    ctx.lineWidth = wallW * 1.4;
    ctx.strokeRect(0, 0, cw, ch);

    // 玩家
    var pp = centerOf(state.player, cellW, cellH);
    var pr = Math.min(cellW, cellH) * 0.3;
    ctx.beginPath();
    ctx.arc(pp.x, pp.y, pr, 0, Math.PI * 2);
    ctx.fillStyle = pal.player;
    ctx.fill();
    ctx.lineWidth = Math.max(1.5, pr * 0.22);
    ctx.strokeStyle = pal.floor;
    ctx.stroke();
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

  /* ---------- 关卡（难度）流程 ---------- */

  function buildDiffButtons() {
    DIFFS.forEach(function (d) {
      diffButtons[d.id].setAttribute('aria-pressed', d.id === state.diffId ? 'true' : 'false');
    });
  }

  function startNew(diffId, seed) {
    var diff = DIFF_BY_ID[diffId];
    if (!diff) return;
    stopDemo();
    stopTicker();

    seed = (seed >>> 0) || ((Math.random() * 0xffffffff) >>> 0) || 1;
    var maze = Gen.generate(diff, seed);

    state.diffId = diffId;
    state.maze = maze;
    state.player = maze.start;
    state.visited = new Uint8Array(maze.w * maze.h);
    state.visited[maze.start] = 1;
    state.moves = 0;
    state.elapsed = 0;
    state.started = false;
    state.running = false;
    state.startedAt = 0;
    state.over = false;
    state.paused = false;
    state.usedHint = false;
    state.hintNext = -1;
    pauseBtn.textContent = '⏸ 暂停';

    page.beginRun();
    page.renderBest(page.getBest());

    hideOverlay();
    buildDiffButtons();
    fitCanvas();
    setStatus(diff.label + ' · 新迷宫');
    saveState();
  }

  function restartMaze() {
    if (!state.maze) return;
    stopDemo();
    stopTicker();
    state.player = state.maze.start;
    state.visited = new Uint8Array(state.maze.w * state.maze.h);
    state.visited[state.maze.start] = 1;
    state.moves = 0;
    state.elapsed = 0;
    state.started = false;
    state.running = false;
    state.startedAt = 0;
    state.over = false;
    state.usedHint = false;
    state.hintNext = -1;
    pauseBtn.textContent = '⏸ 暂停';
    page.beginRun();
    page.renderBest(page.getBest());
    hideOverlay();
    draw();
    setStatus('');
    saveState();
  }

  function switchDiff(id) {
    if (!DIFF_BY_ID[id]) return;
    if (id === state.diffId && !state.over) return;
    stopDemo();
    stopTicker();
    var loaded = loadState(id);
    if (!loaded) {
      startNew(id);
      return;
    }
    pauseBtn.textContent = '⏸ 暂停';
    page.beginRun();
    page.renderBest(page.getBest());
    buildDiffButtons();
    hideOverlay();
    fitCanvas();
    setStatus(DIFF_BY_ID[id].label);
    if (state.started && !state.over) resumeTimer();
  }

  function win() {
    state.over = true;
    pauseTimer();
    stopDemo();

    var record = false;
    if (!state.usedHint) record = page.setBest(currentElapsed());

    Storage.remove(stateKey());
    draw();

    var lines = ['用时 ' + UI.formatClock(currentElapsed()) + ' · ' +
      DIFF_BY_ID[state.diffId].label + ' · 步数 ' + state.moves];
    if (state.usedHint) lines.push('本局使用了提示 / 演示，未计入最佳用时。');
    else if (record) lines.push('🎉 刷新了本难度的最佳用时！');

    showOverlay({
      icon: '🏁',
      title: '走出迷宫！',
      text: lines.join('　'),
      actionLabel: '再来一局',
      onAction: function () { startNew(state.diffId); }
    });
    setStatus('完成！');
  }

  /* ---------- 操作 ---------- */

  function tryMove(dir) {
    if (state.over || state.paused || state.demo.active || !state.maze) return;
    var w = state.maze.w, h = state.maze.h;
    var r = (state.player / w) | 0, c = state.player % w;
    var dr = dir === 'up' ? -1 : dir === 'down' ? 1 : 0;
    var dc = dir === 'left' ? -1 : dir === 'right' ? 1 : 0;
    var nr = r + dr, nc = c + dc;
    if (nr < 0 || nr >= h || nc < 0 || nc >= w) return;
    var dest = nr * w + nc;
    if (!Gen.isOpen(state.maze, state.player, dest)) return;

    state.player = dest;
    state.visited[dest] = 1;
    state.moves++;
    state.hintNext = -1;
    ensureStarted();
    setStatus('');
    draw();
    saveState();

    if (state.player === state.maze.exit) win();
  }

  function showHint() {
    if (state.over || state.paused || state.demo.active || !state.maze) return;
    var path = Gen.bfsPath(state.maze, state.player, state.maze.exit);
    if (path && path.length > 1) {
      state.usedHint = true;
      state.hintNext = path[1];
      setStatus('提示：发光处是下一步（本难度不再计入最佳）');
    } else {
      setStatus('已经在出口了');
    }
    draw();
    saveState();
  }

  function startDemo() {
    if (state.over || state.paused || state.demo.active || !state.maze) return;
    var path = Gen.bfsPath(state.maze, state.player, state.maze.exit);
    if (!path || path.length < 2) {
      page.toast('已经在出口附近了');
      return;
    }
    // 演示会代替玩家走，等同于用了提示：不计入最佳
    state.usedHint = true;
    saveState();   // 立即落盘“用过演示”，避免启动瞬间退出造成标记丢失
    state.demo.active = true;
    state.demo.path = path;
    state.demo.index = 1;
    demoBtn.textContent = '⏹ 停止';
    setStatus('正在演示最短路…');
    state.demo.timer = setInterval(demoStep, DEMO_STEP_MS);
  }

  function stopDemo() {
    if (!state.demo.active) return;
    if (state.demo.timer !== null) {
      clearInterval(state.demo.timer);
      state.demo.timer = null;
    }
    state.demo.active = false;
    state.demo.path = [];
    state.demo.index = 0;
    demoBtn.textContent = '▶ 演示';
    saveState();   // 停止演示时保存当前位置与“用过演示”标记
  }

  function demoStep() {
    if (!state.demo.active) return;
    if (state.demo.index >= state.demo.path.length) {
      stopDemo();
      setStatus('演示结束');
      return;
    }
    state.player = state.demo.path[state.demo.index++];
    state.visited[state.player] = 1;
    state.hintNext = -1;
    draw();
    saveState();

    if (state.player === state.maze.exit) {
      stopDemo();
      win();
    }
  }

  /* ---------- 存档 ---------- */

  function stateKey() {
    return 'maze:state:' + state.diffId;
  }

  function saveState() {
    if (state.over || !state.maze) return;
    Storage.set(stateKey(), {
      v: 1,
      diff: state.diffId,
      seed: state.maze.seed,
      player: state.player,
      moves: state.moves,
      elapsed: currentElapsed(),
      started: state.started,
      usedHint: state.usedHint
    });
    Storage.set('maze:diff', state.diffId);
  }

  function loadState(id) {
    var diff = DIFF_BY_ID[id];
    if (!diff) return false;
    var d = Storage.get('maze:state:' + id, null);
    if (!d || d.v !== 1 || d.diff !== id) return false;
    if (typeof d.seed !== 'number' || d.seed < 0) return false;

    var maze = Gen.generate(diff, d.seed >>> 0);
    var total = maze.w * maze.h;
    if (typeof d.player !== 'number' || d.player < 0 || d.player >= total) return false;

    // 防坏档：当前位置必须能到达出口
    if (!Gen.bfsPath(maze, d.player | 0, maze.exit)) return false;

    state.diffId = id;
    Storage.set('maze:diff', id);
    state.maze = maze;
    state.player = d.player | 0;
    state.visited = new Uint8Array(total);
    state.visited[state.player] = 1;
    state.moves = typeof d.moves === 'number' && d.moves >= 0 ? Math.floor(d.moves) : 0;
    state.elapsed = typeof d.elapsed === 'number' && d.elapsed >= 0 ? Math.round(d.elapsed) : 0;
    state.started = !!d.started;
    state.usedHint = !!d.usedHint;
    state.running = false;
    state.startedAt = 0;
    state.over = false;
    state.paused = false;
    state.hintNext = -1;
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
  });

  UI.onSwipe(canvas, function (dir) {
    tryMove(dir);
  });

  global.addEventListener('resize', function () {
    fitCanvas();
  });

  // 切走标签页 / 窗口失焦：自动暂停；回来不自动继续。
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) setPaused(true);
  });
  global.addEventListener('blur', function () {
    setPaused(true);
  });

  page.onNewGame(function () {
    startNew(state.diffId);
  });

  /* ---------- 启动 ---------- */

  var initialDiff = Storage.get('maze:diff', DEFAULT_DIFF);
  if (!DIFF_BY_ID[initialDiff]) initialDiff = DEFAULT_DIFF;

  if (!loadState(initialDiff)) {
    startNew(initialDiff);
  } else {
    page.beginRun();
    page.renderBest(page.getBest());
    buildDiffButtons();
    fitCanvas();
    if (state.started && !state.over) resumeTimer();
  }
})(window);