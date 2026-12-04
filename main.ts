// Nonogram solver — my own implementation for the make.fun bounty
// "Build the best nonogram solver, 2 December 2026".
//
// Method (standard algorithm ideas, written from scratch):
//   1. Exact per-line solver: forward/backward dynamic programming over the
//      clue blocks, giving every cell's possible values (filled / empty) over
//      all placements consistent with the cells known so far.
//   2. Propagation: a worklist that re-solves only lines touched by a change,
//      to a fixed point (contradiction / solved / stuck). Trials and search
//      nodes seed the worklist with just the changed cell's row and column,
//      so a trial costs a fraction of a full propagation.
//   3. Probing: every unknown cell tried both ways with propagation; a value
//      that contradicts is ruled out, until nothing moves.
//   4. Depth-first search with propagation at every node (and probing at
//      shallow nodes). The branch line is the one with the fewest unknown
//      cells; inside it, the branch cell is the one whose placement count is
//      closest to even (most informative), and values are tried in the order
//      the line's placements favour (placement counting DP, capped).
//
// The program is deterministic: no clock, no randomness, no environment
// input besides /input. All search limits are counts of work, so two runs
// on the same set produce byte-identical output.
//
// Usage (as the grader runs it): node main.ts, reading /input/<id>/puzzle.txt
// and writing /output/<id>/solution.txt. For local runs the directories can
// be overridden with MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const UNKNOWN = 0;
export const FILLED = 1;
export const EMPTY = 2;

// Deterministic work counters (never the clock).
export const stats = { lineSolves: 0, nodes: 0, probes: 0 };

// ---- reusable scratch (solvers below are never re-entrant) ----
const SB = 257; // max line length / block count + 1
const fwdT = new Uint8Array(SB * SB);
const bwdT = new Uint8Array(SB * SB);
const canFT = new Uint8Array(SB);
const canET = new Uint8Array(SB);
const diffT = new Int32Array(SB);
const ePref = new Int32Array(SB);
const fPref = new Int32Array(SB);
const colBuf = new Int8Array(SB);
const outBuf = new Int8Array(SB);
// Counting DP scratch (capped counts, for branch choice).
const CNT_CAP = 1000000000;
const cntF = new Float64Array(SB * SB);
const cntB = new Float64Array(SB * SB);
const fillCnt = new Float64Array(SB);

/**
 * Solve one line exactly.
 * `cells`: Int8Array of length L (UNKNOWN/FILLED/EMPTY).
 * `clue`: array of block lengths (empty array = no blocks).
 * `out`: Int8Array of length L, receives the forced value per cell
 *   (FILLED/EMPTY where forced, UNKNOWN where both values stay possible).
 * Returns false when no placement of the blocks fits the known cells.
 */
export function solveLine(cells, clue, out) {
  const L = cells.length;
  const k = clue.length;
  const W = L + 1;
  for (let i = 0; i < L; i++) {
    ePref[i + 1] = ePref[i] + (cells[i] === EMPTY ? 1 : 0);
    fPref[i + 1] = fPref[i] + (cells[i] === FILLED ? 1 : 0);
  }
  // Range helpers: [a, b) can be all empty (no FILLED) / all filled (no EMPTY).
  const noFill = (a, b) => fPref[b] - fPref[a] === 0;
  const noEmpty = (a, b) => ePref[b] - ePref[a] === 0;
  const canEmptyCell = (i) => cells[i] !== FILLED;

  // fwd[j][i]: first j blocks fit in cells [0, i).
  for (let i = 0; i <= L; i++) fwdT[i] = noFill(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const row = j * W;
    const prev = (j - 1) * W;
    fwdT[row] = 0;
    for (let i = 1; i <= L; i++) {
      let v = 0;
      if (canEmptyCell(i - 1) && fwdT[row + i - 1]) v = 1;
      else if (i >= len && noEmpty(i - len, i)) {
        if (i - len === 0) {
          if (j === 1) v = 1;
        } else if (canEmptyCell(i - len - 1) && fwdT[prev + (i - len - 1)]) v = 1;
      }
      fwdT[row + i] = v;
    }
  }
  if (!fwdT[k * W + L]) return false;

  // bwd[j][i]: blocks j..k-1 fit in cells [i, L).
  for (let i = 0; i <= L; i++) bwdT[k * W + i] = noFill(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const row = j * W;
    const next = (j + 1) * W;
    bwdT[row + L] = 0;
    for (let i = L - 1; i >= 0; i--) {
      let v = 0;
      if (canEmptyCell(i) && bwdT[row + i + 1]) v = 1;
      else if (i + len <= L && noEmpty(i, i + len)) {
        if (i + len === L) {
          if (j + 1 === k) v = 1;
        } else if (canEmptyCell(i + len) && bwdT[next + (i + len + 1)]) v = 1;
      }
      bwdT[row + i] = v;
    }
  }

  // A block may start at s only with a clean boundary on both sides:
  // first j blocks in [0, s) with cell s-1 empty (or s == 0), and the rest
  // in [s+len, L) with cell s+len empty (or s+len == L).
  for (let i = 0; i <= L; i++) diffT[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    const frow = j * W;
    const brow = (j + 1) * W;
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      // Left boundary: blocks 0..j-1 in [0, s) with cell s-1 empty.
      if (s > 0 && !(fwdT[frow + (s - 1)] && canEmptyCell(s - 1))) continue;
      if (s === 0 && j !== 0) continue;
      // Right boundary: blocks j+1.. in [s+len, L) with cell s+len empty.
      const e = s + len;
      if (e < L && !(bwdT[brow + (e + 1)] && canEmptyCell(e))) continue;
      if (e === L && j + 1 !== k) continue;
      diffT[s]++;
      diffT[e]--;
    }
  }
  let run = 0;
  for (let i = 0; i < L; i++) {
    run += diffT[i];
    canFT[i] = run > 0 ? 1 : 0;
  }

  // Cell x may be empty when some split of the blocks leaves it as the gap.
  for (let x = 0; x < L; x++) {
    let ok = 0;
    if (canEmptyCell(x)) {
      for (let j = 0; j <= k; j++) {
        if (fwdT[j * W + x] && bwdT[j * W + x + 1]) {
          ok = 1;
          break;
        }
      }
    }
    canET[x] = ok;
  }

  for (let i = 0; i < L; i++) {
    if (!canFT[i] && !canET[i]) return false;
    out[i] = canFT[i] && !canET[i] ? FILLED : !canFT[i] && canET[i] ? EMPTY : UNKNOWN;
  }
  return true;
}

/**
 * Count a line's placements (capped at CNT_CAP) and, per cell, how many of
 * them fill that cell. Returns the total count, or 0 when no placement fits.
 * `fill` (Float64Array length L) receives the per-cell filled counts.
 */
export function countLine(cells, clue, fill) {
  const L = cells.length;
  const k = clue.length;
  const W = L + 1;
  for (let i = 0; i < L; i++) {
    ePref[i + 1] = ePref[i] + (cells[i] === EMPTY ? 1 : 0);
    fPref[i + 1] = fPref[i] + (cells[i] === FILLED ? 1 : 0);
  }
  const noFill = (a, b) => fPref[b] - fPref[a] === 0;
  const noEmpty = (a, b) => ePref[b] - ePref[a] === 0;
  const canEmptyCell = (i) => cells[i] !== FILLED;
  const cap = (v) => (v > CNT_CAP ? CNT_CAP : v);

  // cntF[j][i]: placements of the first j blocks in [0, i).
  for (let i = 0; i <= L; i++) cntF[i] = noFill(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const row = j * W;
    const prev = (j - 1) * W;
    cntF[row] = 0;
    for (let i = 1; i <= L; i++) {
      let v = 0;
      if (canEmptyCell(i - 1)) v += cntF[row + i - 1];
      if (i >= len && noEmpty(i - len, i)) {
        if (i - len === 0) {
          if (j === 1) v += 1;
        } else if (canEmptyCell(i - len - 1)) v += cntF[prev + (i - len - 1)];
      }
      cntF[row + i] = cap(v);
    }
  }
  const total = cntF[k * W + L];
  if (total === 0) return 0;

  // cntB[j][i]: placements of blocks j..k-1 in [i, L).
  for (let i = 0; i <= L; i++) cntB[k * W + i] = noFill(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const row = j * W;
    const next = (j + 1) * W;
    cntB[row + L] = 0;
    for (let i = L - 1; i >= 0; i--) {
      let v = 0;
      if (canEmptyCell(i)) v += cntB[row + i + 1];
      if (i + len <= L && noEmpty(i, i + len)) {
        if (i + len === L) {
          if (j + 1 === k) v += 1;
        } else if (canEmptyCell(i + len)) v += cntB[next + (i + len + 1)];
      }
      cntB[row + i] = cap(v);
    }
  }

  for (let i = 0; i < L; i++) fill[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    const frow = j * W;
    const brow = (j + 1) * W;
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      let left;
      if (s === 0) {
        if (j !== 0) continue;
        left = 1;
      } else {
        if (!canEmptyCell(s - 1)) continue;
        left = cntF[frow + (s - 1)];
      }
      if (left === 0) continue;
      const e = s + len;
      let right;
      if (e === L) {
        if (j + 1 !== k) continue;
        right = 1;
      } else {
        if (!canEmptyCell(e)) continue;
        right = cntB[brow + (e + 1)];
      }
      if (right === 0) continue;
      const w = cap(left * right);
      for (let x = s; x < e; x++) fill[x] = cap(fill[x] + w);
    }
  }
  return total;
}

/**
 * Propagate exact line solving over the grid to a fixed point.
 * `seeds` (optional): line ids to start the worklist from (rows 0..H-1,
 * columns H..H+W-1); with none, every line is queued. Seeding is safe:
 * only lines holding a changed cell can gain new information.
 * Returns 0 = contradiction, 1 = solved, 2 = stuck.
 */
export function lineSolve(puzzle, grid, seeds, changed) {
  stats.lineSolves++;
  const W = puzzle.width;
  const H = puzzle.height;
  let unknowns = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) unknowns++;
  if (unknowns === 0) return 1;
  const rowQ = new Uint8Array(H);
  const colQ = new Uint8Array(W);
  const stack = [];
  const enqueueRow = (y) => {
    if (!rowQ[y]) {
      rowQ[y] = 1;
      stack.push(y);
    }
  };
  const enqueueCol = (x) => {
    if (!colQ[x]) {
      colQ[x] = 1;
      stack.push(H + x);
    }
  };
  if (seeds) {
    for (const id of seeds) {
      if (id < H) enqueueRow(id);
      else enqueueCol(id - H);
    }
  } else {
    for (let y = 0; y < H; y++) enqueueRow(y);
    for (let x = 0; x < W; x++) enqueueCol(x);
  }
  while (stack.length > 0) {
    const id = stack.pop();
    if (id < H) {
      const y = id;
      rowQ[y] = 0;
      const cells = grid.subarray(y * W, (y + 1) * W);
      if (!solveLine(cells, puzzle.rows[y], outBuf)) return 0;
      for (let x = 0; x < W; x++) {
        const v = outBuf[x];
        if (v !== UNKNOWN && cells[x] === UNKNOWN) {
          cells[x] = v;
          unknowns--;
          if (changed) changed.push(y * W + x);
          enqueueCol(x);
        }
      }
    } else {
      const x = id - H;
      colQ[x] = 0;
      for (let y = 0; y < H; y++) colBuf[y] = grid[y * W + x];
      const cells = colBuf.subarray(0, H);
      if (!solveLine(cells, puzzle.cols[x], outBuf)) return 0;
      for (let y = 0; y < H; y++) {
        const v = outBuf[y];
        if (v !== UNKNOWN && cells[y] === UNKNOWN) {
          grid[y * W + x] = v;
          unknowns--;
          if (changed) changed.push(y * W + x);
          enqueueRow(y);
        }
      }
    }
  }
  return unknowns === 0 ? 1 : 2;
}

/**
 * Full probing: try every unknown cell both ways with propagation.
 * A value that contradicts is ruled out — and the whole surviving trial's
 * forced cells are kept. When neither trial contradicts, the cells both
 * trials force to the same value are kept (they hold in every solution).
 * Repeats until a full pass moves nothing.
 * Budget: at most `maxExtra` extra lineSolve calls, or until the absolute
 * `workLimit` (stats.lineSolves) is reached when given. Deterministic.
 * `seeds` (optional) seeds the first propagation with just the changed
 * cell's row and column (a trial/search node); without it, every line.
 * Returns 0 = contradiction, 1 = solved, 2 = stuck (or budget spent).
 */
export function probe(puzzle, grid, maxExtra, workLimit, seeds) {
  const W = puzzle.width;
  const H = puzzle.height;
  let r = lineSolve(puzzle, grid, seeds);
  if (r !== 2) return r;
  const start = stats.lineSolves;
  const over = () =>
    workLimit !== undefined
      ? stats.lineSolves >= workLimit
      : stats.lineSolves - start > maxExtra;
  for (let moved = true; moved; ) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (over()) return 2;
      stats.probes++;
      const y = Math.floor(cell / W);
      const x = cell % W;
      const cseeds = [y, H + x];
      const t1 = grid.slice();
      t1[cell] = FILLED;
      const ch1 = [];
      const r1 = lineSolve(puzzle, t1, cseeds, ch1);
      if (r1 === 1) {
        grid.set(t1);
        return 1;
      }
      const t2 = grid.slice();
      t2[cell] = EMPTY;
      const ch2 = [];
      const r2 = lineSolve(puzzle, t2, cseeds, ch2);
      if (r2 === 1) {
        grid.set(t2);
        return 1;
      }
      if (r1 === 0 && r2 === 0) return 0;
      // One side contradicts: the cell takes the other value, and every
      // cell the surviving trial forced is forced too.
      if (r1 === 0) {
        grid.set(t2);
        moved = true;
        continue;
      }
      if (r2 === 0) {
        grid.set(t1);
        moved = true;
        continue;
      }
      // Both trials stalled: keep what they agree on.
      let changed = false;
      for (const i of ch1) {
        if (grid[i] === UNKNOWN && t2[i] === t1[i]) {
          grid[i] = t1[i];
          changed = true;
        }
      }
      if (changed) {
        moved = true;
        r = lineSolve(puzzle, grid);
        if (r !== 2) return r;
      }
    }
  }
  return 2;
}

// Pick the branch (cell index, value order) for a stuck grid: the line with
// the fewest unknown cells; inside it, the unknown cell whose placement
// count is closest to even; values tried in the order the placements favour.
export function chooseBranch(puzzle, grid) {
  const W = puzzle.width;
  const H = puzzle.height;
  // Find the line (row first, then column) with the fewest unknowns.
  let bestLine = -1; // <H: row, >=H: column
  let bestCount = Infinity;
  let bestCells = null;
  let bestClue = null;
  for (let y = 0; y < H; y++) {
    let c = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) c++;
    if (c > 0 && c < bestCount) {
      bestCount = c;
      bestLine = y;
      bestCells = grid.subarray(y * W, (y + 1) * W);
      bestClue = puzzle.rows[y];
    }
  }
  for (let x = 0; x < W; x++) {
    let c = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) c++;
    if (c > 0 && c < bestCount) {
      bestCount = c;
      bestLine = H + x;
      for (let y = 0; y < H; y++) colBuf[y] = grid[y * W + x];
      bestCells = colBuf.subarray(0, H);
      bestClue = puzzle.cols[x];
    }
  }
  if (bestLine < 0) return null;
  const total = countLine(bestCells, bestClue, fillCnt);
  const L = bestCells.length;
  // Most balanced unknown cell in that line.
  let bestIdx = -1;
  let bestBalance = Infinity;
  let bestFillFirst = true;
  for (let i = 0; i < L; i++) {
    if (bestCells[i] !== UNKNOWN) continue;
    const f = fillCnt[i];
    const balance = Math.abs(total - 2 * f);
    if (balance < bestBalance) {
      bestBalance = balance;
      bestIdx = i;
      bestFillFirst = f * 2 >= total;
    }
  }
  if (bestIdx < 0) return null;
  const idx =
    bestLine < H ? bestLine * W + bestIdx : bestIdx * W + (bestLine - H);
  return { idx, order: bestFillFirst ? [FILLED, EMPTY] : [EMPTY, FILLED] };
}

/**
 * Depth-first search with full probing at every node (when st.probing), or
 * plain propagation (when false — for puzzles where probing is fruitless).
 * Returns 0 = dead end, 1 = solved, 2 = node or work budget spent.
 */
export function search(puzzle, grid, depth, st) {
  if (++st.nodes > st.nodeLimit) return 2;
  stats.nodes++;
  const W = puzzle.width;
  const H = puzzle.height;
  const r = st.probing
    ? probe(puzzle, grid, Infinity, st.workLimit, st.seeds)
    : lineSolve(puzzle, grid, st.seeds);
  if (r === 0) return 0;
  if (r === 1) return 1;
  if (st.probing && stats.lineSolves >= st.workLimit) return 2;
  const branch = chooseBranch(puzzle, grid);
  if (!branch) return 1;
  for (const v of branch.order) {
    const t = grid.slice();
    t[branch.idx] = v;
    const y = Math.floor(branch.idx / W);
    const x = branch.idx % W;
    // Reuse the same state object (shared node counter and work limit);
    // only the seeds change per recursion, restored afterwards.
    const prevSeeds = st.seeds;
    st.seeds = [y, H + x];
    const rr = search(puzzle, t, depth + 1, st);
    st.seeds = prevSeeds;
    if (rr === 1) {
      grid.set(t);
      return 1;
    }
    if (rr === 2) return 2;
  }
  return 0;
}

/** Solve one puzzle in place. Returns 0/1/2 like lineSolve (2 = gave up). */
export function solvePuzzle(puzzle, grid, budgets) {
  let r = lineSolve(puzzle, grid);
  if (r !== 2) return r;
  if (budgets.probing) {
    r = probe(puzzle, grid, budgets.probe);
    if (r !== 2) return r;
  }
  const st = {
    nodes: 0,
    nodeLimit: budgets.nodes,
    workLimit: stats.lineSolves + budgets.work,
    probing: budgets.probing,
    seeds: null,
  };
  return search(puzzle, grid, 0, st);
}

function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let s = '';
    for (let x = 0; x < puzzle.width; x++) {
      s += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    }
    out.push(s);
  }
  return out.join('\n') + '\n';
}

// Work budgets per puzzle, scaled by size (counts of work, never the clock).
// `probe`: root probe's extra lineSolve calls. `nodes`: search nodes.
// `work`: total extra lineSolve calls the search phase may spend.
function budgetsFor(puzzle) {
  const cells = puzzle.width * puzzle.height;
  if (cells < 1200) return { probe: 8000, nodes: 3000, work: 40000, probing: true };
  if (cells < 2500) return { probe: 15000, nodes: 5000, work: 80000, probing: true };
  // 60-70 tier: line solving + probing barely move these (the kit's own
  // reference solver fails them too). Pure DFS with a small budget fails
  // fast so the whole set stays well inside the 60 s wall budget.
  return { probe: 0, nodes: 500, work: 20000, probing: false };
}

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
    const grid = new Int8Array(puzzle.width * puzzle.height);
    solvePuzzle(puzzle, grid, budgetsFor(puzzle));
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
  }
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();
