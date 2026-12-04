# Nonogram Solver — make.fun bounty

A solver for the make.fun competition **"Build the best nonogram solver,
2 December 2026"** (slug `nonogram-solver-01-run-20261202`). One program
answers a whole drawn set of nonogram puzzles; each answer is scored
0–1,000 points and the entry score is 1,000 × the mean (max 1,000,000).

## How the harness runs it

```
node main.ts
```

- Runtime: **Node 22** (plain JavaScript with erasable TypeScript syntax;
  no dependencies, no build step, no network).
- Input: for every instance id, `/input/<id>/puzzle.txt`:
  line 0 is `"W H"`, then H row-clue lines (top to bottom), then W
  column-clue lines (left to right). An empty clue is `"0"`.
- Output: for every instance, `/output/<id>/solution.txt` — one line per
  row, exactly W characters of `#` (filled) / `.` (empty), newline after
  each line. The program creates `/output/<id>/` itself.
- Local override (from the kit's starter): `MAKEFUN_INPUT_DIR` and
  `MAKEFUN_OUTPUT_DIR` stand in for `/input` and `/output`.
- Deterministic: no clock, no randomness, no environment input. All
  limits are work counters (line-solve calls, probe trials, search
  nodes), so two runs produce byte-identical output.
- Budget: the whole set runs in ~3.4 s on the dev machine (Node 24),
  well inside the competition's 60 s wall budget for 10 instances.

## Algorithm

Own implementation (standard algorithm ideas, written from scratch):

1. **Exact per-line DP.** Forward/backward tables over clue blocks give,
   for every cell, which values (filled/empty) occur in *some* placement
   consistent with the known cells. Boundary handling is exact: a block
   starting at `s` needs the first j blocks to fit in `[0, s)` with cell
   `s-1` empty, and the rest to fit in `[s+len, L)` with cell `s+len`
   empty.
2. **Constraint propagation.** A worklist re-solves only the lines
   touched by a change, to a fixed point. Search trials seed the
   worklist with just the changed cell's row and column.
3. **Probing (agreement-based).** Every unknown cell is tried both ways;
   a contradicting value is ruled out *and* the whole surviving trial's
   forced cells are kept; when neither trial contradicts, cells both
   trials force to the same value are kept. Repeats until a full pass
   moves nothing.
4. **Backtracking search.** Probing at every node; the branch is the line
   with the fewest unknown cells, inside it the cell whose placement
   count is closest to even (most informative), values tried in the
   order the line's placements favour (placement-counting DP).

Work budgets scale with puzzle size (`budgetsFor` in `main.ts`).

## Practice-set results

Measured on the kit's practice set (10 puzzles, Node 24, dev machine).
The kit's own reference solver was also run for comparison.

| Instance | Size | Result | Time |
|----------|------|--------|------|
| i001 | 22x17 | solved, valid | 0.0 s |
| i002 | 23x20 | solved, valid | 0.1 s |
| i003 | 30x24 | solved, valid | 0.0 s |
| i004 | 26x21 | solved, valid | 0.0 s |
| i005 | 44x43 | solved, valid | 1.3 s |
| i006 | 49x40 | solved, valid | 0.4 s |
| i007 | 61x66 | not solved | 0.8 s (fail-fast budget) |
| i008 | 60x67 | not solved | 0.8 s (fail-fast budget) |
| i009 | 65x69 | not solved | 0.6 s (fail-fast budget) |
| i010 | 65x68 | not solved | 0.7 s (fail-fast budget) |

**Practice score: 600,000 / 1,000,000 (6 of 10 solved).**

The 60–70 tier is genuinely hard for this class of solver: the puzzles
are uniformly random planted grids at ~50% density, line solving leaves
~all cells unknown, and single-cell probing propagates almost nothing
there. The kit's own reference solver also fails all four of them even
with a 2,000,000 line-solve budget (74–108 s each, 0 solutions), and the
house baseline (line solving + 100 shallow guesses) cannot solve them
either. So the 6 solved instances are the ones this approach can win,
and they are solved fast and exactly.

## Testing

The `test/` directory (kept outside the entry repo) holds the harnesses
used during development:

- `test/linetest.mjs` — brute-force-checks the per-line DP against
  enumeration on 300 random small lines (300/300 pass).
- `test/run.mjs` — runs the solver on the practice set and scores it
  with checker-identical rules.
- `test/profile2.mjs` — per-puzzle timing / work / validity profile.

## Files

- `main.ts` — the whole solver (entry point).
- `LICENSE` — MIT (from the competition kit's starter).
- `README.md` — this file.

## License

MIT — see `LICENSE`. Copyright (c) 2026 make.fun.
