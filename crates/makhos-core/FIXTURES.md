# Thai rules fixtures

`makhos-core` is the reference implementation of Thai Draughts (Makhos 8, TCA 2025). The
`makhos-fixtures` generator dumps what it computes as JSON, so another implementation (the Scala
`Thai` variant in the lidraughts fork) can be tested for exact agreement.

Generated files are committed under `fixtures/thai/` at the repo root.

## Regenerating

```sh
cargo run -p makhos-core --features fixtures --release --bin makhos-fixtures -- fixtures/thai
# options: --seed N --games N --positions N --scale N --perft-budget N --start-depth N --max-plies N
```

Output is a pure function of the options (default seed `0x4D414B484F530001`): running it twice
gives byte-identical files. The `fixtures` feature is off by default, so the core library and the
wasm build do not depend on `serde_json`. Randomness is SplitMix64 (no `rand` dependency), with an
independent stream per section. Any change to the generator, or to the rules in `makhos-core`,
changes the files; regenerate and commit them together.

## Board, squares and FEN

Squares are TCA numbers `1..=32`, shown from Light's side (Light moves up the board):

```
row 7 (Dark back rank)   .  32  .  31  .  30  .  29        <- Light promotes here
row 6                   28   .  27   .  26   .  25  .
row 5                    .  24  .  23  .  22  .  21
row 4                   20   .  19   .  18   .  17  .
row 3                    .  16  .  15  .  14  .  13
row 2                   12   .  11   .  10   .  9   .
row 1                    .   8  .   7  .   6  .   5
row 0 (Light back rank)  4   .   3   .   2   .   1  .       <- Dark promotes here
                       col0 ...                      col7
```

Square `n` is at `row = (n-1) / 4`. Even rows put their four squares at columns 6,4,2,0 and odd
rows at 7,5,3,1, so square 1 is bottom-right and 4 is bottom-left. The long diagonal is
4-8-11-15-18-22-25-29. Light starts on 1-8 and moves first; Dark starts on 25-32.

FEN: `<side>:W<light pieces>:B<dark pieces>[:H<clock>]`

- `<side>` is `W` (Light) or `B` (Dark) to move.
- Pieces are comma-separated square numbers in ascending order; a `K` prefix marks a king
  (`K15`), no prefix is a man. An empty list is allowed (`W:W:B5`).
- `:H<n>` is `king_only_plies`: plies since the last capture or man move. Omitted when 0.
  There is no full-move counter in the FEN.
- Start: `W:W1,2,3,4,5,6,7,8:B25,26,27,28,29,30,31,32`.
- Every `fen` in the fixtures is canonical (the output of `to_fen`). Parsers also accept
  lower case, `L`/`D` for sides, quotes and unsorted lists.

## Rules the fixtures encode (as `makhos-core` implements them)

- Captures are mandatory; any capture route is legal regardless of how many pieces it takes
  (no majority rule). If a capture exists, quiet moves are not listed.
- Men step one square diagonally forward and capture forward only, by jumping an adjacent enemy
  (curated case `man-no-backward-capture`).
- Kings slide any distance on a diagonal; when capturing, a king jumps one enemy piece on the ray
  and lands on the square immediately behind it (king halt).
- Captured pieces are removed immediately, so a later jump of the same turn may cross a square
  that was occupied earlier (tag `recross_emptied_square`), including the mover's own origin.
- A man that reaches the far rank (during a capture too) is promoted and its turn ends.
- Draw clock: a non-capture king move adds one ply to the clock; any capture or man move resets
  it to 0. At 32 plies (16 full moves) the game is drawn.

Game outcome, evaluated after every move and for the initial position, first match wins:

1. side to move has no pieces: other side wins, reason `no_pieces`
2. side to move has no legal move: other side wins, reason `no_legal_moves`
3. current position (pieces + side to move, clock ignored) has occurred 3 times in the game,
   counting the start position: draw, `threefold_repetition`
4. clock >= 32: draw, `sixteen_move_rule`
5. otherwise `ongoing`

Resignation and timeout exist in the API but never appear in the fixtures.

## Notation

Moves use `makhos-core`'s TCA notation:

- quiet move: `8-11`
- capture, short form (TCA Art. 44): `5x30` (origin x final square)
- capture, long form: `5x14x23x30` (every landing square)

`notation` (what a game records) is the short form unless two capture routes share origin and
destination, in which case it is the long form. `long` and `short` are always provided as well.
Both forms are accepted by `resolve_move_notation`; short form on an ambiguous capture is rejected.
Captured squares are in `captures` and landing squares in `path`.

## Files

Every file is `{"meta": {...}, "cases": [ <one JSON object per line> ]}`. `meta` holds
`format_version` (currently 1), `generator`, `seed`, `file` and a `note`. Compare move lists as sets:
they are sorted by `path`, not in generation order.

### perft.json

Case: `{id, fen, side, tags, nodes, divide?}`.

- `nodes[i]` is the number of leaf nodes at depth `i + 1`. The list stops at the first depth over
  the generator's node budget (or at 0). The first case, `start`, goes to depth 8
  (`7, 49, 392, 3136, 26592, 218695, 1820189, 14533014`) and carries `divide`: per-move depth-4
  counts as `[notation, count]` pairs.
- Perft is pure move generation. It does not stop at draws (clock, repetition); a position with
  no legal move simply contributes 0 at the next ply.
- Positions: curated edge cases (promotion by step and by capture, multi-captures, king captures,
  clock values 0/29/30/31/32, blocked and empty sides) plus every 4th randomly placed feature
  position.

### moves.json

Case: `{id, fen, side, tags, initial_outcome, moves}`.

- `moves`: the full legal list for `fen`. Each move is
  `{notation, long, short, path, captures, promotes, after, after_outcome?}`:
  `after` is the FEN after the move, `after_outcome` is present only when that move ends the game.
- `initial_outcome` is the outcome of a fresh game started from the FEN (so no repetition history).
  Where it is already over, `moves` still lists raw move generation (a clock-32 FEN lists moves
  although the game is drawn; a no-moves FEN has an empty list).
- Sources: curated cases, randomly placed positions chosen to hit each feature tag, and positions
  sampled along seeded random games.

### games.json

Top-level extra key `outcome_counts` (map of `win:<winner>:<reason>` / `draw:<reason>` to count).

Case: `{id, kind, policy, start, moves, plies, outcome, final_fen, final_repetitions, truncated?}`.

- `start` is a FEN; `moves` is the list of `notation` strings from `makhos-core`, alternating
  sides from `start`'s side to move. Replay by resolving each against the running legal moves.
- `outcome` is `{result, status, winner?, reason?}`: `result` is the PDN result (`1-0`, `0-1`,
  `1/2-1/2`, `*`), `status` is `win`/`draw`/`ongoing`, `winner` is `light`/`dark`, `reason` is one of
  `no_pieces`, `no_legal_moves`, `threefold_repetition`, `sixteen_move_rule`.
- `final_repetitions` is how often the final position occurred in the game (3 for threefold draws).
- `kind`: `random_from_start`, `random_from_position` (random middlegame/endgame placement),
  `random_kings_endgame` (1-3 kings per side, steered toward repetition) or `scripted`
  (hand-written, pins each end-of-game rule). `policy` is how moves were chosen: uniform random
  or biased (`king_bias`, `promotion_bias`, `capture_bias`, `repeat_bias`); biased policies take
  the preferred move 85-90% of the time and a uniform move otherwise.
- Default run: 3000 random games plus the scripted ones. `truncated: true` would mark a game cut
  off at `--max-plies`; with the defaults none are.

### Tags

`capture`, `multi_capture`, `long_capture` (3+ pieces), `king_capture`, `king_multi_capture`,
`promotion_capture`, `promotion` (quiet), `near_promotion`, `ambiguous_short`,
`recross_emptied_square`, `king_clock` (clock > 0), `draw_clock_edge` (clock >= 30), `has_kings`,
`no_moves`, `no_pieces`. Tags describe the side to move's options.
