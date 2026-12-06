/*
 * maze-gen.js — 迷宫生成器（纯逻辑，零 DOM，可独立在 Node 里测试）。
 *
 * 生成思路（先定一条路，再围绕它做迷宫）：
 *   1) 从左上角出发，用 Warnsdorff 启发（优先走「后续可走方向更少」的格子）
 *      做随机自避长行走，得到一条足够长、且终点落在右下角区域的路径 P。
 *      P 就是本局的「保底解」。
 *   2) 以 P 的边为预先打通的边，跑一遍随机 Kruskal：只有连接两个不同连通块
 *      的墙才会打通。得到的是一棵覆盖所有格子的生成树（完美迷宫）。
 *      因为树里两点路径唯一，而 P 已经连通起终点，所以 P 就是唯一解 ——
 *      其余支路都是死胡同，天然带有迷惑性。
 *   3) 困难档额外随机打通若干「贴着主路」的墙，制造绕行环路与假捷径。
 *
 * 同一 seed 完全可复现；存档只需存 seed + 玩家位置。
 */
(function (global) {
  'use strict';

  var DIFFICULTIES = [
    { id: 'easy',   label: '简单 20×20',      w: 20, h: 20, pathMin: 0.24, loops: 0 },
    { id: 'medium', label: '中等 30×30',      w: 30, h: 30, pathMin: 0.32, loops: 0 },
    { id: 'hard',   label: '困难 30×30·进阶', w: 30, h: 30, pathMin: 0.38, loops: 26 }
  ];

  function byId(id) {
    for (var i = 0; i < DIFFICULTIES.length; i++) {
      if (DIFFICULTIES[i].id === id) return DIFFICULTIES[i];
    }
    return null;
  }

  /* 可复现的伪随机数（mulberry32） */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffled(arr, rng) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /* ------------------------------------------------------------------ *
   *  第一步：随机自避长路径（Warnsdorff 启发）
   * ------------------------------------------------------------------ */

  function genSolutionPath(w, h, rng, minFrac) {
    var total = w * h;
    var start = 0;                       // 左上角
    var regionR = Math.floor(h * 0.62);
    var regionC = Math.floor(w * 0.62);
    var best = null;

    for (var attempt = 0; attempt < 700; attempt++) {
      var visited = new Uint8Array(total);
      var path = [start];
      visited[start] = 1;

      while (true) {
        var cur = path[path.length - 1];
        var r = (cur / w) | 0, c = cur % w;
        var cand = [];
        var dr, dc, nb, nr, nc;
        for (var d = 0; d < 4; d++) {
          dr = d === 0 ? -1 : d === 1 ? 1 : 0;
          dc = d === 2 ? -1 : d === 3 ? 1 : 0;
          nr = r + dr; nc = c + dc;
          if (nr < 0 || nr >= h || nc < 0 || nc >= w) continue;
          nb = nr * w + nc;
          if (!visited[nb]) cand.push(nb);
        }
        if (!cand.length) break;

        // 优先选择「后续出路更少」的方向，路径更长更绕
        var scored = [];
        for (var k = 0; k < cand.length; k++) {
          nb = cand[k];
          nr = (nb / w) | 0; nc = nb % w;
          var cnt = 0;
          if (nr > 0 && !visited[nb - w]) cnt++;
          if (nr < h - 1 && !visited[nb + w]) cnt++;
          if (nc > 0 && !visited[nb - 1]) cnt++;
          if (nc < w - 1 && !visited[nb + 1]) cnt++;
          scored.push({ nb: nb, score: cnt + rng() * 1.4 });
        }
        scored.sort(function (a, b) { return a.score - b.score; });

        var pick = scored[0].nb;
        if (scored.length > 1 && rng() < 0.15) {
          pick = scored[Math.min(scored.length - 1, 1 + ((rng() * 2) | 0))].nb;
        }
        visited[pick] = 1;
        path.push(pick);
      }

      var end = path[path.length - 1];
      var er = (end / w) | 0, ec = end % w;
      var inRegion = er >= regionR && ec >= regionC;
      if (inRegion && path.length >= minFrac * total) return path;
      if (!best || path.length > best.length) best = path;
    }
    return best;   // 兜底：最长的一次（可能终点不在目标区，但仍可解）
  }

  /* ------------------------------------------------------------------ *
   *  第二步 + 第三步：补齐完美迷宫，并按需开环路
   * ------------------------------------------------------------------ */

  function generate(diff, seed) {
    seed = (seed >>> 0) || 1;
    var rng = mulberry32(seed);
    var w = diff.w, h = diff.h;

    var vWalls = new Uint8Array((w - 1) * h).fill(1);   // 竖墙： (r,c)-(r,c+1)
    var hWalls = new Uint8Array(w * (h - 1)).fill(1);   // 横墙： (r,c)-(r+1,c)

    function carve(a, b) {
      var ar = (a / w) | 0, ac = a % w;
      var br = (b / w) | 0, bc = b % w;
      if (ar === br && Math.abs(ac - bc) === 1) {
        var c = Math.min(ac, bc);
        vWalls[ar * (w - 1) + c] = 0;
      } else if (ac === bc && Math.abs(ar - br) === 1) {
        var r = Math.min(ar, br);
        hWalls[r * w + ac] = 0;
      }
    }

    var path = genSolutionPath(w, h, rng, diff.pathMin);
    var i, k;

    // 主路先打通
    for (k = 1; k < path.length; k++) carve(path[k - 1], path[k]);

    // 并查集：主路已经是一条连通链
    var parent = new Int32Array(w * h);
    for (i = 0; i < w * h; i++) parent[i] = i;
    function find(x) {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    }
    function union(a, b) {
      a = find(a); b = find(b);
      if (a !== b) parent[a] = b;
    }
    for (k = 1; k < path.length; k++) union(path[k - 1], path[k]);

    // 随机 Kruskal 补成生成树
    var edges = [];
    for (var r = 0; r < h; r++) {
      for (var c = 0; c < w; c++) {
        var idx = r * w + c;
        if (c < w - 1) edges.push([idx, idx + 1, 'v', r, c]);
        if (r < h - 1) edges.push([idx, idx + w, 'h', r, c]);
      }
    }
    edges = shuffled(edges, rng);

    var carved = [];
    for (k = 0; k < edges.length; k++) {
      var e = edges[k];
      if (find(e[0]) !== find(e[1])) {
        union(e[0], e[1]);
        carve(e[0], e[1]);
        carved.push(e);
      }
    }

    // 困难档：制造迷惑性环路。
    // 每个非主路格子都属于「从主路某一点岔出去的死胡同子树」。只在同一个
    // 子树内部开门，会形成让人迷路的环，却不会缩短起点到终点的最优路线；
    // 这样困难档更绕、更有欺骗性，但不会靠「抄近道」变简单。
    if (diff.loops > 0) {
      var label = new Int32Array(w * h).fill(-1);
      var q = [];
      for (k = 0; k < path.length; k++) { label[path[k]] = k; q.push(path[k]); }
      var qh = 0;
      while (qh < q.length) {
        var lc = q[qh++];
        var lr = (lc / w) | 0, lcc = lc % w;
        var around = [];
        if (lr > 0) around.push(lc - w);
        if (lr < h - 1) around.push(lc + w);
        if (lcc > 0) around.push(lc - 1);
        if (lcc < w - 1) around.push(lc + 1);
        for (var ak = 0; ak < around.length; ak++) {
          var an = around[ak];
          if (label[an] !== -1) { continue; }
          var ar2 = (an / w) | 0, ac2 = an % w;
          var cr2 = (lc / w) | 0, cc2 = lc % w;
          var linked = false;
          if (ar2 === cr2 && Math.abs(ac2 - cc2) === 1) linked = vWalls[ar2 * (w - 1) + Math.min(ac2, cc2)] === 0;
          else if (ac2 === cc2 && Math.abs(ar2 - cr2) === 1) linked = hWalls[Math.min(ar2, cr2) * w + ac2] === 0;
          if (!linked) continue;
          label[an] = label[lc];
          q.push(an);
        }
      }

      var sameLabel = [];
      for (k = 0; k < edges.length; k++) {
        var we = edges[k];
        var openEdge = we[2] === 'v'
          ? vWalls[we[3] * (w - 1) + we[4]] === 0
          : hWalls[we[3] * w + we[4]] === 0;
        if (openEdge) continue;
        if (label[we[0]] === label[we[1]]) sameLabel.push(we);
      }
      var loopPool = shuffled(sameLabel, rng);
      var loopCount = Math.min(diff.loops, loopPool.length);
      for (k = 0; k < loopCount; k++) carve(loopPool[k][0], loopPool[k][1]);
    }

    return {
      seed: seed,
      w: w,
      h: h,
      start: path[0],
      exit: path[path.length - 1],
      path: path,
      pathLength: path.length,
      vWalls: vWalls,
      hWalls: hWalls
    };
  }

  /* ------------------------------------------------------------------ *
   *  工具：BFS 求最短路（提示 / 演示 / 测试用）
   * ------------------------------------------------------------------ */

  function isOpen(maze, a, b) {
    var w = maze.w;
    var ar = (a / w) | 0, ac = a % w;
    var br = (b / w) | 0, bc = b % w;
    if (ar === br && Math.abs(ac - bc) === 1) {
      return maze.vWalls[ar * (w - 1) + Math.min(ac, bc)] === 0;
    }
    if (ac === bc && Math.abs(ar - br) === 1) {
      return maze.hWalls[Math.min(ar, br) * w + ac] === 0;
    }
    return false;
  }

  // 返回 from -> to 的最短路径（含两端）；不可达返回 null
  function bfsPath(maze, from, to) {
    var w = maze.w, h = maze.h, total = w * h;
    if (from === to) return [from];
    var prev = new Int32Array(total).fill(-1);
    var seen = new Uint8Array(total);
    var q = [from];
    seen[from] = 1;
    var head = 0;
    while (head < q.length) {
      var cur = q[head++];
      var r = (cur / w) | 0, c = cur % w;
      var nbs = [];
      if (r > 0) nbs.push(cur - w);
      if (r < h - 1) nbs.push(cur + w);
      if (c > 0) nbs.push(cur - 1);
      if (c < w - 1) nbs.push(cur + 1);
      for (var k = 0; k < nbs.length; k++) {
        var nb = nbs[k];
        if (seen[nb] || !isOpen(maze, cur, nb)) continue;
        seen[nb] = 1;
        prev[nb] = cur;
        if (nb === to) {
          var path = [to];
          var p = cur;
          while (p !== -1) { path.push(p); p = prev[p]; }
          path.reverse();
          return path;
        }
        q.push(nb);
      }
    }
    return null;
  }

  global.MazeGen = {
    DIFFICULTIES: DIFFICULTIES,
    byId: byId,
    mulberry32: mulberry32,
    generate: generate,
    isOpen: isOpen,
    bfsPath: bfsPath
  };
})(typeof window !== 'undefined' ? window : globalThis);