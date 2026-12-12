/*
 * sokoban-solver.js — 推箱子求解器（纯逻辑，零 DOM，可独立在 Node 里测试）。
 *
 * 关卡字符约定：
 *   '#' 墙   ' ' 地面   '.' 目标点
 *   '$' 箱子 '@' 玩家   '*' 箱子在目标上   '+' 玩家在目标上
 *
 * 搜索与数字华容道同源：IDA*（迭代加深）+ 可采纳启发 + 时间 / 节点上限，
 * 失败时退化为贪心单步，保证「提示」永远有反馈。
 *
 * 两个关键设计：
 *   1) 搜索单位是「推动」而不是「行走」。每个节点先用洪泛算出玩家可达区域，
 *      再枚举每个箱子能被推动的方向 —— 走路不占搜索深度，分支因子大幅下降。
 *   2) 启发函数 = 每个箱子到最近目标的最短距离（多点 BFS，绕开墙）之和。
 *      真实解一定是一个「箱子 ↔ 目标」的匹配，其代价 ≥ 各箱各自最近距离之和，
 *      所以该启发是可采纳的，不会高估。
 *
 * 剪枝：非目标的死角格（上下皆墙，或左右皆墙）直接丢弃 —— 箱子进去就出不来。
 */
(function (global) {
  'use strict';

  var DIRS = [
    { dr: -1, dc: 0, name: 'up' },
    { dr: 1, dc: 0, name: 'down' },
    { dr: 0, dc: -1, name: 'left' },
    { dr: 0, dc: 1, name: 'right' }
  ];

  var TIMEOUT = {};

  /* ------------------------------------------------------------------ *
   *  解析关卡
   * ------------------------------------------------------------------ */

  function parse(rows) {
    var h = rows.length;
    var w = 0;
    var i;
    for (i = 0; i < h; i++) w = Math.max(w, rows[i].length);

    var walls = new Array(w * h).fill(false);
    var goalArr = new Array(w * h).fill(false);
    var goals = [];
    var boxes = [];
    var player = -1;

    for (var r = 0; r < h; r++) {
      var line = rows[r];
      for (var c = 0; c < w; c++) {
        var ch = c < line.length ? line.charAt(c) : '#';
        var idx = r * w + c;
        if (ch === '#') { walls[idx] = true; continue; }
        if (ch === '.' || ch === '*' || ch === '+') {
          goalArr[idx] = true;
          goals.push(idx);
        }
        if (ch === '$' || ch === '*') boxes.push(idx);
        if (ch === '@' || ch === '+') player = idx;
      }
    }

    return { w: w, h: h, walls: walls, goalArr: goalArr, goals: goals, boxes: boxes, player: player };
  }

  function validate(st) {
    if (!st || !st.w || !st.h) return '空棋盘';
    if (st.player < 0) return '缺少玩家 (@)';
    if (st.boxes.length !== st.goals.length) {
      return '箱子数与目标数不一致 (' + st.boxes.length + '/' + st.goals.length + ')';
    }
    if (!st.boxes.length) return '没有箱子';
    return null;
  }

  function isSolved(st) {
    for (var i = 0; i < st.boxes.length; i++) {
      if (!st.goalArr[st.boxes[i]]) return false;
    }
    return true;
  }

  /* ------------------------------------------------------------------ *
   *  预计算：最近目标距离 + 死角格
   * ------------------------------------------------------------------ */

  function analyze(st) {
    if (st._prep) return st._prep;
    var w = st.w, h = st.h, n = w * h;
    var i, r, c;

    // 多源 BFS：每个格子到最近目标的最短距离（绕开墙）
    var nearest = new Array(n).fill(Infinity);
    var queue = [];
    for (i = 0; i < st.goals.length; i++) {
      nearest[st.goals[i]] = 0;
      queue.push(st.goals[i]);
    }
    var head = 0;
    while (head < queue.length) {
      var cur = queue[head++];
      r = (cur / w) | 0;
      c = cur % w;
      var d = nearest[cur] + 1;
      if (r > 0)        { var u = cur - w; if (!st.walls[u] && nearest[u] === Infinity) { nearest[u] = d; queue.push(u); } }
      if (r < h - 1)    { var dn = cur + w; if (!st.walls[dn] && nearest[dn] === Infinity) { nearest[dn] = d; queue.push(dn); } }
      if (c > 0)        { var l = cur - 1; if (!st.walls[l] && nearest[l] === Infinity) { nearest[l] = d; queue.push(l); } }
      if (c < w - 1)    { var rr = cur + 1; if (!st.walls[rr] && nearest[rr] === Infinity) { nearest[rr] = d; queue.push(rr); } }
    }

    // 死角：不在目标上，且在竖直方向与水平方向各自至少有一侧被墙挡住（无法沿任一轴推动）
    var dead = new Array(n).fill(false);
    for (r = 0; r < h; r++) {
      for (c = 0; c < w; c++) {
        var idx = r * w + c;
        if (st.walls[idx] || st.goalArr[idx]) continue;
        var up = r === 0 || st.walls[idx - w];
        var down = r === h - 1 || st.walls[idx + w];
        var left = c === 0 || st.walls[idx - 1];
        var right = c === w - 1 || st.walls[idx + 1];
        if ((up || down) && (left || right)) dead[idx] = true;
      }
    }

    var prep = { nearest: nearest, dead: dead };
    st._prep = prep;
    return prep;
  }

  /* ------------------------------------------------------------------ *
   *  玩家可达区域（洪泛，箱子视为障碍）
   * ------------------------------------------------------------------ */

  function reachableFrom(start, mark, st) {
    var w = st.w, h = st.h;
    var seen = new Array(w * h).fill(false);
    if (start < 0 || st.walls[start] || mark[start]) return seen;
    var q = [start];
    seen[start] = true;
    var head = 0;
    while (head < q.length) {
      var cur = q[head++];
      var r = (cur / w) | 0, c = cur % w;
      for (var k = 0; k < 4; k++) {
        var nr = r + DIRS[k].dr, nc = c + DIRS[k].dc;
        if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
        var nb = nr * w + nc;
        if (st.walls[nb] || mark[nb] || seen[nb]) continue;
        seen[nb] = true;
        q.push(nb);
      }
    }
    return seen;
  }

  /* ------------------------------------------------------------------ *
   *  启发值
   * ------------------------------------------------------------------ */

  function heuristic(st, prep) {
    var sum = 0;
    for (var i = 0; i < st.boxes.length; i++) {
      var d = prep.nearest[st.boxes[i]];
      if (d === Infinity) return Infinity;
      sum += d;
    }
    return sum;
  }

  /* ------------------------------------------------------------------ *
   *  合法推动枚举
   * ------------------------------------------------------------------ */

  function legalPushes(st, prep) {
    var w = st.w, h = st.h;
    var mark = new Array(w * h).fill(false);
    var i;
    for (i = 0; i < st.boxes.length; i++) mark[st.boxes[i]] = true;
    var reach = reachableFrom(st.player, mark, st);

    var out = [];
    for (i = 0; i < st.boxes.length; i++) {
      var b = st.boxes[i];
      var r = (b / w) | 0, c = b % w;
      for (var k = 0; k < 4; k++) {
        var dr = DIRS[k].dr, dc = DIRS[k].dc;
        var nr = r + dr, nc = c + dc;
        if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
        var dest = nr * w + nc;
        if (st.walls[dest] || mark[dest] || prep.dead[dest]) continue;

        var pr = r - dr, pc = c - dc;
        if (pr < 0 || pr >= h || pc < 0 || pc >= w) continue;
        var need = pr * w + pc;
        if (st.walls[need] || mark[need]) continue;
        if (!reach[need]) continue;

        out.push({ i: i, from: b, to: dest, dir: k });
      }
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   *  IDA*
   * ------------------------------------------------------------------ */

  function idaStar(st, prep, options) {
    options = options || {};
    var deadline = Date.now() + (options.timeLimit || 1500);
    var nodeLimit = options.nodeLimit || 3000000;

    var boxes = st.boxes.slice();
    var player = st.player;
    var nodes = 0;
    var found = false;
    var path = [];
    var inPath = {};

    function key() {
      var s = boxes.slice().sort(function (a, b) { return a - b; });
      return player + '|' + s.join(',');
    }
    inPath[key()] = true;

    function dfs(g, bound) {
      nodes++;
      if ((nodes & 1023) === 0 && (Date.now() > deadline || nodes > nodeLimit)) {
        throw TIMEOUT;
      }

      var h = 0, i, d;
      for (i = 0; i < boxes.length; i++) {
        d = prep.nearest[boxes[i]];
        if (d === Infinity) return Infinity;
        h += d;
      }
      var f = g + h;
      if (f > bound) return f;
      if (h === 0) { found = true; return 0; }

      var mark = new Array(st.w * st.h).fill(false);
      for (i = 0; i < boxes.length; i++) mark[boxes[i]] = true;
      var reach = reachableFrom(player, mark, st);

      var pushes = [];
      for (i = 0; i < boxes.length; i++) {
        var b = boxes[i];
        var r = (b / st.w) | 0, c = b % st.w;
        for (var k = 0; k < 4; k++) {
          var dr = DIRS[k].dr, dc = DIRS[k].dc;
          var nr = r + dr, nc = c + dc;
          if (nr < 0 || nr >= st.h || nc < 0 || nc >= st.w) continue;
          var dest = nr * st.w + nc;
          if (st.walls[dest] || mark[dest] || prep.dead[dest]) continue;

          var pr = r - dr, pc = c - dc;
          if (pr < 0 || pr >= st.h || pc < 0 || pc >= st.w) continue;
          var need = pr * st.w + pc;
          if (st.walls[need] || mark[need]) continue;
          if (!reach[need]) continue;

          pushes.push({ i: i, from: b, to: dest, dir: k });
        }
      }

      // 优先尝试「离目标更近」的推动，剪枝更快
      pushes.sort(function (A, B) {
        return prep.nearest[A.to] - prep.nearest[B.to];
      });

      var min = Infinity;
      for (var pi = 0; pi < pushes.length; pi++) {
        var p = pushes[pi];
        var oldPos = boxes[p.i];
        var oldPlayer = player;
        boxes[p.i] = p.to;
        player = p.from;

        var kk = key();
        if (inPath[kk]) {
          boxes[p.i] = oldPos;
          player = oldPlayer;
          continue;
        }
        inPath[kk] = true;
        path.push({ from: p.from, to: p.to, dir: DIRS[p.dir].name });

        var t = dfs(g + 1, bound);

        if (found) return 0;

        path.pop();
        delete inPath[kk];
        boxes[p.i] = oldPos;
        player = oldPlayer;

        if (t < min) min = t;
      }
      return min;
    }

    var bound = heuristic(st, prep);
    try {
      while (!found) {
        var t = dfs(0, bound);
        if (found) break;
        if (t === Infinity || t > 1000000) {
          return { found: false, pushes: [], nodes: nodes, complete: false };
        }
        bound = t;
      }
    } catch (err) {
      if (err !== TIMEOUT) throw err;
      return { found: false, pushes: [], nodes: nodes, complete: false, timeout: true };
    }

    return {
      found: true,
      pushes: path.slice(),
      nodes: nodes,
      complete: true,
      optimal: true,
      length: path.length
    };
  }

  /* ------------------------------------------------------------------ *
   *  贪心兜底：挑让启发值最好的单步推动
   * ------------------------------------------------------------------ */

  function greedyPush(st, prep) {
    var pushes = legalPushes(st, prep);
    if (!pushes.length) return null;
    var best = null;
    var bestScore = Infinity;
    for (var i = 0; i < pushes.length; i++) {
      var p = pushes[i];
      var score = prep.nearest[p.to];
      if (score < bestScore) { bestScore = score; best = p; }
    }
    return best;
  }

  /* ------------------------------------------------------------------ *
   *  主接口
   * ------------------------------------------------------------------ */

  function solve(st, options) {
    options = options || {};
    var err = validate(st);
    if (err) return { found: false, pushes: [], error: err };

    var prep = analyze(st);
    if (heuristic(st, prep) === 0) {
      return { found: true, pushes: [], nodes: 0, complete: true, length: 0 };
    }

    var result = idaStar(st, prep, options);
    if (result.found) return result;

    // 超时 / 超限：退化为单步贪心，保证提示始终有反馈
    var g = greedyPush(st, prep);
    if (g) {
      return {
        found: true,
        pushes: [{ from: g.from, to: g.to, dir: DIRS[g.dir].name }],
        nodes: result.nodes,
        complete: false,
        greedy: true,
        length: 1
      };
    }
    return result;
  }

  global.SokobanSolver = {
    DIRS: DIRS,
    parse: parse,
    validate: validate,
    isSolved: isSolved,
    analyze: analyze,
    heuristic: heuristic,
    legalPushes: legalPushes,
    reachableFrom: reachableFrom,
    solve: solve,
    greedyPush: greedyPush
  };
})(typeof window !== 'undefined' ? window : globalThis);