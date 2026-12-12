// 2048 核心 v4：行压缩 + 预计算移动表 + nneonneo 启发式（高性能版）
(function (global) {
  'use strict';

  function reverseRow(row) {
    return ((row & 0xF) << 12) | ((row & 0xF0) << 4) | ((row & 0xF00) >> 4) | ((row & 0xF000) >> 12);
  }

  // 行滑动表：L[r]=左移后的行，LG[r]=得分
  var L = new Uint16Array(65536), LG = new Int32Array(65536);
  var R = new Uint16Array(65536), RG = new Int32Array(65536);
  (function initMoveTables() {
    var line = [0,0,0,0], i, row;
    // 第一遍：左移表
    for (row = 0; row < 65536; row++) {
      for (i = 0; i < 4; i++) line[i] = (row >> (4 * i)) & 15;
      var vals = [], out = [0,0,0,0], oi = 0, gain = 0;
      for (i = 0; i < 4; i++) if (line[i]) vals.push(line[i]);
      for (i = 0; i < vals.length; i++) {
        if (i + 1 < vals.length && vals[i + 1] === vals[i]) {
          out[oi++] = Math.min(15, vals[i] + 1); gain += 1 << (vals[i] + 1); i++;
        } else out[oi++] = vals[i];
      }
      var res = 0;
      for (i = 0; i < 4; i++) res |= out[i] << (4 * i);
      L[row] = res; LG[row] = gain;
    }
    // 第二遍：右移表（依赖完整的 L）
    for (row = 0; row < 65536; row++) {
      var rr = reverseRow(row);
      R[row] = reverseRow(L[rr]); RG[row] = LG[rr];
    }
  })();

  /* ---------- 启发式表 ---------- */
  var HEUR = new Float64Array(65536);
  (function initHeur() {
    for (var row = 0; row < 65536; row++) {
      var line = [row & 15, (row >> 4) & 15, (row >> 8) & 15, (row >> 12) & 15];
      var sum = 0, empty = 0, merges = 0, prev = 0, counter = 0, i;
      for (i = 0; i < 4; i++) {
        var rank = line[i];
        sum += Math.pow(rank, 3.5);
        if (rank === 0) empty++;
        else {
          if (prev === rank) counter++;
          else if (counter > 0) { merges += 1 + counter; counter = 0; }
          prev = rank;
        }
      }
      if (counter > 0) merges += 1 + counter;
      var ml = 0, mr = 0;
      for (i = 1; i < 4; i++) {
        if (line[i - 1] > line[i]) ml += Math.pow(line[i - 1], 4) - Math.pow(line[i], 4);
        else mr += Math.pow(line[i], 4) - Math.pow(line[i - 1], 4);
      }
      HEUR[row] = 200000 + 270 * empty + 700 * merges - 47 * Math.min(ml, mr) - 11 * sum;
    }
  })();

  /* board = [row0,row1,row2,row3]，每个 16 位、4 个 nibble=秩(0=空) */

  function extractCol(b, c) {
    return ((b[0] >> (4 * c) & 15)) |
           ((b[1] >> (4 * c) & 15) << 4) |
           ((b[2] >> (4 * c) & 15) << 8) |
           ((b[3] >> (4 * c) & 15) << 12);
  }
  function buildFromCols(cols) {
    var b = [0,0,0,0], c, r;
    for (c = 0; c < 4; c++) {
      for (r = 0; r < 4; r++) {
        b[r] |= ((cols[c] >> (4 * r)) & 15) << (4 * c);
      }
    }
    return b;
  }

  // dir: up/down/left/right
  function move(board, dir) {
    var b = board, nb = [0,0,0,0], gain = 0, changed = false, i;
    if (dir === 'left') {
      for (i = 0; i < 4; i++) { var nr = L[b[i]]; if (nr !== b[i]) changed = true; nb[i] = nr; gain += LG[b[i]]; }
    } else if (dir === 'right') {
      for (i = 0; i < 4; i++) { var nr2 = R[b[i]]; if (nr2 !== b[i]) changed = true; nb[i] = nr2; gain += RG[b[i]]; }
    } else if (dir === 'up' || dir === 'down') {
      var cols = [0,0,0,0], nc = [0,0,0,0];
      for (i = 0; i < 4; i++) cols[i] = extractCol(b, i);
      for (i = 0; i < 4; i++) {
        var cr = dir === 'up' ? L[cols[i]] : R[cols[i]];
        nc[i] = cr;
      }
      nb = buildFromCols(nc);
      for (i = 0; i < 4; i++) {
        var g = 0;
        for (var r = 0; r < 4; r++) {
          var oldRank = (cols[i] >> (4 * r)) & 15;
          var newRank = (nc[i] >> (4 * r)) & 15;
          if (newRank !== oldRank && newRank > oldRank) g += Math.pow(2, newRank);
        }
        gain += g;
      }
      if (String(nb) !== String(b)) changed = true;
    }
    return { board: nb, gain: gain, moved: changed };
  }

  function empties(b) {
    var out = [], r, c;
    for (r = 0; r < 4; r++) for (c = 0; c < 4; c++) if (!((b[r] >> (4 * c)) & 15)) out.push(r * 4 + c);
    return out;
  }
  function canMove(b) {
    if (empties(b).length) return true;
    var r, c;
    for (r = 0; r < 4; r++) for (c = 0; c < 4; c++) {
      var v = (b[r] >> (4 * c)) & 15;
      if (c + 1 < 4 && ((b[r] >> (4 * (c + 1))) & 15) === v) return true;
      if (r + 1 < 4 && ((b[r + 1] >> (4 * c)) & 15) === v) return true;
    }
    return false;
  }
  function distinctTiles(b){ var s={},n=0,r,c; for(r=0;r<4;r++)for(c=0;c<4;c++){var v=(b[r]>>(4*c))&15;if(v&&!s[v]){s[v]=1;n++;}} return n; }

  function evalBoard(b) {
    var s = HEUR[b[0]] + HEUR[b[1]] + HEUR[b[2]] + HEUR[b[3]], c;
    for (c = 0; c < 4; c++) s += HEUR[extractCol(b, c)];
    return s;
  }

  /* ---------- expectimax ---------- */
  var CACHE = new Map();
  var CPROB_THRESH_BASE = 0.0001;
  var CACHE_DEPTH_LIMIT = 15;
  var curdepth = 0, maxdepth = 0, cachehits = 0, movesEvaled = 0;

  function keyOf(b) { return b[0] + ',' + b[1] + ',' + b[2] + ',' + b[3]; }

  function scoreTileChoose(b, cprob, depthLimit, deadline) {
    if (cprob < CPROB_THRESH_BASE || curdepth >= depthLimit || (deadline && Date.now() > deadline)) {
      if (curdepth > maxdepth) maxdepth = curdepth;
      return evalBoard(b);
    }
    if (curdepth < CACHE_DEPTH_LIMIT) {
      var kv = keyOf(b), hit = CACHE.get(kv);
      if (hit !== undefined && hit.d <= curdepth) { cachehits++; return hit.v; }
    }
    var es = empties(b), res = 0, i, e, vi;
    if (!es.length) return evalBoard(b);
    cprob /= es.length;
    for (i = 0; i < es.length; i++) {
      e = es[i];
      var r = (e / 4) | 0, c = e % 4;
      for (vi = 0; vi < 2; vi++) {
        var rank = vi + 1;                 // 秩 1=2, 2=4
        var p = vi === 0 ? 0.9 : 0.1;
        b[r] |= rank << (4 * c);
        res += scoreMoveNode(b, cprob * p, depthLimit, deadline) * p;
        b[r] &= ~(15 << (4 * c));
      }
      if (deadline && Date.now() > deadline) break;
    }
    res /= es.length;
    // 被时间截断的部分结果不写缓存，避免污染本次决策
    if (!(deadline && Date.now() > deadline) && curdepth < CACHE_DEPTH_LIMIT) {
      var kv2 = keyOf(b), old = CACHE.get(kv2);
      if (!old || old.d > curdepth) CACHE.set(kv2, { d: curdepth, v: res });
    }
    return res;
  }

  function scoreMoveNode(b, cprob, depthLimit, deadline) {
    var best = -Infinity, dirs = ['up','left','down','right'];
    curdepth++;
    for (var i = 0; i < 4; i++) {
      var m = move(b, dirs[i]);
      movesEvaled++;
      if (m.moved) {
        var v = scoreTileChoose(m.board, cprob, depthLimit, deadline);
        if (v > best) best = v;
      }
      if (deadline && Date.now() > deadline) break;
    }
    curdepth--;
    return best === -Infinity ? evalBoard(b) : best;
  }

  function bestMove(board, options) {
    options = options || {};
    var deadline = options.timeLimit ? Date.now() + options.timeLimit : null;
    CACHE = new Map(); curdepth = 0; maxdepth = 0; cachehits = 0; movesEvaled = 0;
    var maxK = options.maxDepth ? options.maxDepth : Math.max(3, distinctTiles(board) - 2);
    var dirs = ['up','left','down','right'];
    var best = null, bestScore = -Infinity, reached = 0;
    for (var k = 1; k <= maxK; k++) {
      CACHE = new Map();   // 每层的搜索相互独立，避免浅层值冒充深层
      var iterBest = null, iterVal = -Infinity, completed = true;
      for (var i = 0; i < 4; i++) {
        var m = move(board, dirs[i]);
        if (!m.moved) continue;
        curdepth = 0;
        var v = scoreTileChoose(m.board, 1.0, k, deadline) + 1e-6;
        if (v > iterVal) { iterVal = v; iterBest = dirs[i]; }
        if (deadline && Date.now() > deadline) { completed = false; break; }
      }
      if (completed && iterBest) { best = iterBest; bestScore = iterVal; reached = k; }
      if (!completed || Date.now() > deadline) break;
    }
    // 兜底：预算连一层都跑不完时，退化为按终态启发值贪心
    if (!best) {
      for (var j = 0; j < 4; j++) {
        var mm = move(board, dirs[j]);
        if (!mm.moved) continue;
        var vv = evalBoard(mm.board);
        if (vv > bestScore) { bestScore = vv; best = dirs[j]; }
      }
    }
    return { dir: best, score: bestScore, depth: reached, requested: maxK, maxdepth: maxdepth, nodes: movesEvaled, cacheHits: cachehits };
  }
  var RANK = {};
  for (var rkInit = 1; rkInit <= 20; rkInit++) RANK[1 << rkInit] = rkInit;

  function valuesToBoard(values) {
    var b = [0,0,0,0], i, r, c;
    for (i = 0; i < 16 && i < values.length; i++) {
      var v = values[i] | 0;
      if (v > 0) {
        var rk = Math.min(RANK[v] || 0, 15);
        r = (i / 4) | 0; c = i % 4;
        b[r] |= rk << (4 * c);
      }
    }
    return b;
  }

  global.AI2048 = {
    // values: 长度 16 的数组，元素为方块面值（0=空）。返回方向或 null。
    bestMove: function (values, options) {
      var board = valuesToBoard(values);
      if (!canMove(board)) return null;
      var res = bestMove(board, options || {});
      return res.dir;
    },
    version: 'row-table-expectimax'
  };
})(typeof window!=='undefined'?window:globalThis);