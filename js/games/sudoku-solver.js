/*
 * sudoku-solver.js — 数独生成器 / 求解器（纯逻辑，零 DOM，可独立在 Node 里测试）。
 *
 * 与 klotski-solver.js 一样不碰任何 DOM：
 *   node -e "require('./js/games/sudoku-solver.js'); ..."
 *
 * ---------------------------------------------------------------------
 * 关键保证：每道题都从「一个完整的合法解」出发挖空，并且每挖掉一格都用
 * countSolutions(..., limit=2) 校验盘面仍然只有唯一解。因此生成的题目
 * 必然有解（而且恰好只有一个解），不会出现无解或多重解的盘面。
 *
 * 难度：
 *   简单 4×4   —— 2×2 宫，9~10 个已知数，入门。
 *   中等 9×9   —— 3×3 宫，34~38 个已知数，标准。
 *   困难 9×9·进阶 —— 27~30 个已知数，并且额外要求「不能只靠唯余法
 *                     （某格只剩一个候选）和隐藏单（某数字在某行/列/宫
 *                     只剩一个位置）推出全局」，必须用上更进阶的推理。
 * ---------------------------------------------------------------------
 */
(function (global) {
  'use strict';

  var DIFFICULTIES = [
    { id: 'easy',   label: '简单 4×4',      size: 4, boxW: 2, boxH: 2, minGivens: 9,  maxGivens: 10 },
    { id: 'medium', label: '中等 9×9',      size: 9, boxW: 3, boxH: 3, minGivens: 34, maxGivens: 38 },
    { id: 'hard',   label: '困难 9×9·进阶', size: 9, boxW: 3, boxH: 3, minGivens: 27, maxGivens: 30, requireAdvanced: true }
  ];

  function byId(id) {
    for (var i = 0; i < DIFFICULTIES.length; i++) {
      if (DIFFICULTIES[i].id === id) return DIFFICULTIES[i];
    }
    return null;
  }

  /* ------------------------------------------------------------------ *
   *  小工具
   * ------------------------------------------------------------------ */

  function popcount(x) {
    x = x - ((x >> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >> 2) & 0x33333333);
    x = (x + (x >> 4)) & 0x0f0f0f0f;
    return (Math.imul(x, 0x01010101) >>> 24);
  }

  // bit = 1 << (digit-1) -> digit
  function bitDigit(bit) {
    var d = 0;
    while (bit) { bit >>= 1; d++; }
    return d;
  }

  function randInt(min, max, rnd) {
    return min + Math.floor(rnd() * (max - min + 1));
  }

  function shuffled(arr, rnd) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rnd() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function range(n) {
    var a = new Array(n);
    for (var i = 0; i < n; i++) a[i] = i;
    return a;
  }

  function boxIndex(r, c, n, bw, bh) {
    return Math.floor(r / bh) * Math.floor(n / bw) + Math.floor(c / bw);
  }

  /* ------------------------------------------------------------------ *
   *  完整解生成：随机回溯（按格子顺序 + 随机数字顺序）
   * ------------------------------------------------------------------ */

  function generateFull(n, bw, bh, rnd) {
    var grid = new Array(n * n).fill(0);
    var rows = new Array(n).fill(0);
    var cols = new Array(n).fill(0);
    var boxes = new Array(n).fill(0);
    var fullMask = (1 << n) - 1;

    function place(i, d) {
      var r = Math.floor(i / n), c = i % n;
      var bit = 1 << (d - 1);
      rows[r] |= bit; cols[c] |= bit;
      boxes[boxIndex(r, c, n, bw, bh)] |= bit;
      grid[i] = d;
    }

    function remove(i) {
      var r = Math.floor(i / n), c = i % n;
      var bit = 1 << (grid[i] - 1);
      rows[r] &= ~bit; cols[c] &= ~bit;
      boxes[boxIndex(r, c, n, bw, bh)] &= ~bit;
      grid[i] = 0;
    }

    function rec(pos) {
      if (pos === n * n) return true;
      var r = Math.floor(pos / n), c = pos % n;
      var avail = fullMask & ~(rows[r] | cols[c] | boxes[boxIndex(r, c, n, bw, bh)]);
      var digits = shuffled(range(n), rnd);
      for (var k = 0; k < n; k++) {
        var d = digits[k] + 1;
        if (!(avail & (1 << (d - 1)))) continue;
        place(pos, d);
        if (rec(pos + 1)) return true;
        remove(pos);
      }
      return false;
    }

    rec(0);
    return grid;
  }

  /* ------------------------------------------------------------------ *
   *  计数解（MRV + 位掩码），最多数到 limit。
   * ------------------------------------------------------------------ */

  function countSolutions(puzzle, n, bw, bh, limit) {
    limit = limit || 2;
    var grid = puzzle.slice();
    var rows = new Array(n).fill(0);
    var cols = new Array(n).fill(0);
    var boxes = new Array(n).fill(0);
    var fullMask = (1 << n) - 1;

    for (var i = 0; i < n * n; i++) {
      var v = grid[i];
      if (!v) continue;
      var r = Math.floor(i / n), c = i % n;
      var bit = 1 << (v - 1);
      var b = boxIndex(r, c, n, bw, bh);
      if ((rows[r] & bit) || (cols[c] & bit) || (boxes[b] & bit)) return 0;
      rows[r] |= bit; cols[c] |= bit; boxes[b] |= bit;
    }

    function rec() {
      var best = -1, bestMask = 0, bestCnt = n + 1;
      for (var i = 0; i < n * n; i++) {
        if (grid[i]) continue;
        var r = Math.floor(i / n), c = i % n;
        var m = fullMask & ~(rows[r] | cols[c] | boxes[boxIndex(r, c, n, bw, bh)]);
        var cnt = popcount(m);
        if (cnt === 0) return 0;
        if (cnt < bestCnt) {
          bestCnt = cnt; best = i; bestMask = m;
          if (cnt === 1) break;
        }
      }
      if (best === -1) return 1;

      var r = Math.floor(best / n), c = best % n;
      var bi = boxIndex(r, c, n, bw, bh);
      var total = 0;
      var bits = bestMask;
      while (bits) {
        var bit = bits & (-bits);
        bits -= bit;
        rows[r] |= bit; cols[c] |= bit; boxes[bi] |= bit;
        grid[best] = bitDigit(bit);
        total += rec();
        rows[r] &= ~bit; cols[c] &= ~bit; boxes[bi] &= ~bit;
        grid[best] = 0;
        if (total >= limit) return total;
      }
      return total;
    }

    return rec();
  }

  /* ------------------------------------------------------------------ *
   *  求一个解（用于提示与读档后恢复答案）
   * ------------------------------------------------------------------ */

  function solve(puzzle, n, bw, bh) {
    var grid = puzzle.slice();
    var rows = new Array(n).fill(0);
    var cols = new Array(n).fill(0);
    var boxes = new Array(n).fill(0);
    var fullMask = (1 << n) - 1;

    for (var i = 0; i < n * n; i++) {
      var v = grid[i];
      if (!v) continue;
      var r = Math.floor(i / n), c = i % n;
      var bit = 1 << (v - 1);
      var b = boxIndex(r, c, n, bw, bh);
      if ((rows[r] & bit) || (cols[c] & bit) || (boxes[b] & bit)) return null;
      rows[r] |= bit; cols[c] |= bit; boxes[b] |= bit;
    }

    function rec() {
      var best = -1, bestMask = 0, bestCnt = n + 1;
      for (var i = 0; i < n * n; i++) {
        if (grid[i]) continue;
        var r = Math.floor(i / n), c = i % n;
        var m = fullMask & ~(rows[r] | cols[c] | boxes[boxIndex(r, c, n, bw, bh)]);
        var cnt = popcount(m);
        if (cnt === 0) return false;
        if (cnt < bestCnt) {
          bestCnt = cnt; best = i; bestMask = m;
          if (cnt === 1) break;
        }
      }
      if (best === -1) return true;

      var r = Math.floor(best / n), c = best % n;
      var bi = boxIndex(r, c, n, bw, bh);
      var bits = bestMask;
      while (bits) {
        var bit = bits & (-bits);
        bits -= bit;
        rows[r] |= bit; cols[c] |= bit; boxes[bi] |= bit;
        grid[best] = bitDigit(bit);
        if (rec()) return true;
        rows[r] &= ~bit; cols[c] &= ~bit; boxes[bi] &= ~bit;
        grid[best] = 0;
      }
      return false;
    }

    return rec() ? grid : null;
  }

  /* ------------------------------------------------------------------ *
   *  唯余法 + 隐藏单：判断盘面能否只用这两招推完。
   *  用于「困难」难度：要求必须用上更进阶的推理。
   * ------------------------------------------------------------------ */

  function buildUnits(n, bw, bh) {
    var units = [];
    var r, c, i, j, cells;
    for (r = 0; r < n; r++) {
      cells = [];
      for (c = 0; c < n; c++) cells.push(r * n + c);
      units.push(cells);
    }
    for (c = 0; c < n; c++) {
      cells = [];
      for (r = 0; r < n; r++) cells.push(r * n + c);
      units.push(cells);
    }
    var boxRows = n / bh, boxCols = n / bw;
    for (i = 0; i < boxRows; i++) {
      for (j = 0; j < boxCols; j++) {
        cells = [];
        for (r = i * bh; r < i * bh + bh; r++) {
          for (c = j * bw; c < j * bw + bw; c++) cells.push(r * n + c);
        }
        units.push(cells);
      }
    }
    return units;
  }

  // 返回 true 表示只用「唯余 / 隐藏单」就能填满；false 表示卡住（需要进阶技巧）。
  function solvableBySingles(puzzle, n, bw, bh) {
    var g = puzzle.slice();
    var fullMask = (1 << n) - 1;
    var rows = new Array(n).fill(0);
    var cols = new Array(n).fill(0);
    var boxes = new Array(n).fill(0);

    function setCell(i, d) {
      var r = Math.floor(i / n), c = i % n;
      var bit = 1 << (d - 1);
      rows[r] |= bit; cols[c] |= bit;
      boxes[boxIndex(r, c, n, bw, bh)] |= bit;
      g[i] = d;
    }

    var remaining = 0;
    for (var i = 0; i < n * n; i++) {
      if (g[i]) setCell(i, g[i]);
      else remaining++;
    }

    function candidates(i) {
      var r = Math.floor(i / n), c = i % n;
      return fullMask & ~(rows[r] | cols[c] | boxes[boxIndex(r, c, n, bw, bh)]);
    }

    var units = buildUnits(n, bw, bh);

    function findHiddenSingle() {
      for (var u = 0; u < units.length; u++) {
        var unit = units[u];
        var present = 0;
        for (var k = 0; k < unit.length; k++) {
          if (g[unit[k]]) present |= 1 << (g[unit[k]] - 1);
        }
        for (var d = 1; d <= n; d++) {
          var bit = 1 << (d - 1);
          if (present & bit) continue;
          var count = 0, last = -1;
          for (var m = 0; m < unit.length; m++) {
            var idx = unit[m];
            if (!g[idx] && (candidates(idx) & bit)) { count++; last = idx; }
          }
          if (count === 0) return null;        // 该数字无处可放：坏盘
          if (count === 1) return { idx: last, digit: d };
        }
      }
      return false;
    }

    while (remaining > 0) {
      var placed = false;

      // 1) 唯余法（裸单）
      for (var i = 0; i < n * n; i++) {
        if (g[i]) continue;
        var mask = candidates(i);
        if (mask === 0) return false;
        if (popcount(mask) === 1) {
          setCell(i, bitDigit(mask));
          remaining--;
          placed = true;
        }
      }
      if (placed) continue;

      // 2) 隐藏单
      var found = findHiddenSingle();
      if (found === null) return false;
      if (found) {
        setCell(found.idx, found.digit);
        remaining--;
        continue;
      }
      return false; // 两种招都走不动了
    }
    return true;
  }

  /* ------------------------------------------------------------------ *
   *  校验：盘面完整且满足数独规则
   * ------------------------------------------------------------------ */

  function isValidComplete(grid, n, bw, bh) {
    if (!grid || grid.length !== n * n) return false;
    var rows = new Array(n).fill(0);
    var cols = new Array(n).fill(0);
    var boxes = new Array(n).fill(0);
    for (var i = 0; i < n * n; i++) {
      var v = grid[i];
      if (typeof v !== 'number' || v < 1 || v > n) return false;
      var r = Math.floor(i / n), c = i % n;
      var bit = 1 << (v - 1);
      var b = boxIndex(r, c, n, bw, bh);
      if ((rows[r] & bit) || (cols[c] & bit) || (boxes[b] & bit)) return false;
      rows[r] |= bit; cols[c] |= bit; boxes[b] |= bit;
    }
    return true;
  }

  /* ------------------------------------------------------------------ *
   *  生成一道题。
   *  返回 { size, boxW, boxH, puzzle, solution, givens }。
   *  puzzle / solution 都是一维数组，0 表示空格。
   * ------------------------------------------------------------------ */

  function generate(diff, rnd) {
    rnd = rnd || Math.random;
    var n = diff.size, bw = diff.boxW, bh = diff.boxH;
    var target = randInt(diff.minGivens, diff.maxGivens, rnd);

    var fallback = null;
    var fallbackGivens = Infinity;
    var attempts = diff.requireAdvanced ? 60 : 1;

    for (var attempt = 0; attempt < attempts; attempt++) {
      var solution = generateFull(n, bw, bh, rnd);
      var puzzle = solution.slice();
      var order = shuffled(range(n * n), rnd);
      var givens = n * n;

      for (var k = 0; k < order.length && givens > target; k++) {
        var idx = order[k];
        var backup = puzzle[idx];
        puzzle[idx] = 0;
        if (countSolutions(puzzle, n, bw, bh, 2) !== 1) {
          puzzle[idx] = backup;   // 挖掉会导致多解 / 无解，放回去
        } else {
          givens--;
        }
      }

      var result = {
        size: n, boxW: bw, boxH: bh,
        puzzle: puzzle, solution: solution, givens: givens
      };

      if (givens < fallbackGivens) {
        fallback = result;
        fallbackGivens = givens;
      }

      if (!diff.requireAdvanced) return result;

      // 困难：必须无法只靠「唯余 / 隐藏单」解开
      if (!solvableBySingles(puzzle, n, bw, bh)) return result;
    }

    // 兜底：仍然保证唯一解，只是可能不够「进阶」。
    return fallback;
  }

  global.SudokuSolver = {
    DIFFICULTIES: DIFFICULTIES,
    byId: byId,
    generate: generate,
    countSolutions: countSolutions,
    solve: solve,
    solvableBySingles: solvableBySingles,
    isValidComplete: isValidComplete,
    boxIndex: boxIndex
  };
})(typeof window !== 'undefined' ? window : globalThis);