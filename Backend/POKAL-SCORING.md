# Pokal scoring (modified Swaythling Cup) — `Backend/scoring-pokal.js`

Pokal is a **second, separate scoring system**. League and friendly matches keep
using `Backend/scoring.js` (`Punkte`, `getEScore`, `getDScore`, `getScore`) and
those values are unchanged. Pokal never uses the league Bilanz-Bonus (+30 all
games / +40 all sets).

## Format

- 3 players per team.
- Up to 7 rubbers: `A1-B2`, `A2-B1`, `A3-B3`, doubles, `A1-B1`, `A3-B2`, `A2-B3`.
- First team to 4 rubber wins; stop immediately. Final scores: 4-0, 4-1, 4-2, 4-3.
- Every rubber (singles and doubles) is best-of-5 **sets** (first to 3), each
  set to 11 with a 2-point margin. `set4/set5` are `0-0` when a rubber ends early.
- Every player plays at least one single; doubles is rubber 4, always played,
  with two of the three players. Max workload is 2 singles + 1 doubles (E=2.5).

## Points array (`POKAL_PUNKTE`)

- All tunable Pokal values live in one flat array `POKAL_PUNKTE` in
  `scoring-pokal.js`, using the same positional-array style as `Punkte` in
  `scoring.js`. The two arrays are intentionally separate (no merging); tweak
  the Pokal values in `POKAL_PUNKTE` and the engine + Punktetabelle both use
  them.
- `POKAL_IDX` maps readable names to indices. Keep it in sync if you reorder
  the array.
- Layout:
  - `0-5` Grundsätze (point, set, match)
  - `6-10` Dominanz-Bonus (sweep + dominant set)
  - `11-14` Mental-Bonus (deuce set, fifth set, comeback, reverse sweep)
  - `15-18` Choke tiers by TTR diff (underdog / even / small fav / large fav)
  - `19-26` TTR adjustment values (same order as league `Punkte[16..23]`)
  - `27-30` TTR thresholds (small/large underdog/favourite)
  - `31-32` Team tie bonuses (`4-0` win / no sets lost)
  - `33-35` formula weights (`0.6`, `0.4`, `W_REF = 7/3`)
- `scoring-pokal.js` exports `POKAL_PUNKTE` (plus `POKAL_IDX`). `server.js`
  serves it to the frontend at `GET /pokal-punkte`, mirroring `GET /punkte`
  for league. `punktetabelle.js` fetches both endpoints and fills Pokal cells
  marked with `data-pokal-index="..."` (optional `data-pokal-prefix` /
  `data-pokal-suffix` for threshold labels).

## Per-rubber engine (`computePokalRubber(game, side)`)

All values are from `side`'s perspective (`"home"` or `"away"`). Returns two
separate buckets:

- `raw_core` — everything except the TTR tier adjustment:
  1. Points: `(points_won - points_lost) * 0.5`
  2. Sets: `+8` per set won, `-3` per set lost
  3. Rubber result: `+25` win, `-10` loss
  4. Sweep/dominance: `3-0 +10`, `0-3 -10`, `3-1 +2`, `1-3 -2`; each set won
     `11-0 / 11-1 / 11-2` gives `+5` (uncapped)
  5. Mental: `+10` per deuce set won (`12-10` or later); `+15` for winning the
     fifth set (3-2); `+10` for comeback `0-2 -> 2-2`; `+15` for reverse sweep
     `0-2 -> 3-2`. Bonuses stack.
  6. Choke (losing 2-3 after leading 2-0), scaled by pre-match TTR diff:
     - `diff < -50`: `-5`
     - `-50 <= diff <= 50`: `-10`
     - `50 < diff <= 125`: `-15`
     - `diff > 125`: `-25`
- `ttr_total` — rating-tier adjustment, using pre-match TTR:
  - `diff < -125` (large underdog): win `+100`, loss `+20`
  - `-125 <= diff < -50` (small underdog): win `+40`, loss `+15`
  - `-50 <= diff <= 50`: `0`
  - `50 < diff <= 125` (small favourite): win `-3`, loss `-15`
  - `diff > 125` (large favourite): win `-5`, loss `-40`

For doubles, the engine runs on team totals: partner TTRs are averaged
(rounded like the league) and compared with the averaged opponent TTRs. The
resulting `raw_core` and `ttr_total` are split **50/50** between the two
partners. Missing rating data (`fed_rank` null on either side) means `diff =
null` and no TTR tier adjustment; for choke it is treated as even (`-10`).

## Per-player-per-tie aggregation (`computePokalTie(match, personId, opts)`)

- `E = singles_played + 0.5 * doubles_played`
- `raw_core_total` = sum of the player's shares over all rubbers in the tie
- `ttr_total` = sum of the player's TTR shares over all rubbers in the tie
- `W_REF = 7 / 3` (2 singles + 1/3 expected doubles share), exact
- `base_score = 0.6 * (raw_core_total / E) * W_REF + 0.4 * raw_core_total + ttr_total`
- Team tie bonus (winning team only, added after `base_score`, not inside
  `raw_core`; same bonus for every player on the winning team, home or away):
  - `+30` if the team won the tie `4-0`
  - `+40` if the team lost `0` sets across all rubbers played in the tie
  - Both stack. Bonus applies only when the tie is complete (a team reached 4).
- `final score = base_score + team_tie_bonus`
- No caps, no floors. `E === 0` for an appearing player throws a data error.
- Scores are stored unrounded; `.display` rounds to whole points for UI display.
- Multiple ties are averaged (`averagePokalScores`), not summed.

`getPokalScore(match, player, side)` is a convenience wrapper returning the
unrounded final score, or `null` when the player did not appear (or the side is
wrong).

## Usage

```js
const { POKAL_PUNKTE, computePokalTie, computePokalRubber, getPokalScore } = require('./scoring-pokal');

// Single source for Pokal point tweaks (also served at GET /pokal-punkte):
console.log(POKAL_PUNKTE[POKAL_PUNKTE.length - 1]); // W_REF

// Per player in one meeting/tie:
const result = computePokalTie(raw.match, personId);
// result.score (unrounded), result.display (whole-rounded), result.base_score,
// result.tie_bonus, result.raw_core_total, result.ttr_total, result.E, ...

// Or just the score (parity with scoring.js#getScore):
const score = getPokalScore(raw.match, { person_id: personId }, 'home');
```

## Data-model assumptions

- A meeting uses the existing myTT shape: `match[]` of rubbers with
  `game_type`, `set1_home`..`set5_guest`, `matches_home`/`matches_guest`, and
  `mm_player11`/`mm_player12`/`mm_player21`/`mm_player22` (each with
  `person_id`, `player_id`, `fed_rank`).
- Rubbers are in play order; a team's rubbers stop at 4 wins. Empty rubbers
  (all sets `0-0`) are ignored.
- Doubles identification is `game_type === 'double'`; anything else is a single.
- `fed_rank` should already be filled point-in-time by
  `resolveMatchRatings` (as for league scoring) before calling this module.
- `computePokalTie` accepts `opts.tieHome` / `opts.tieGuest` for an explicit
  meeting score; otherwise the score is derived rubber-by-rubber.
- The scoring module is pure (no I/O, no DB, no myTT calls).
- `isPokalMeeting(data, competition)` is the shared detection helper: an
  explicit `competition` wins, otherwise it checks `data.competition`,
  `season_nickname` (`P ...` / `Pokal ...`), `group_name`/`league_name`, and
  `play_mode` containing `Swaythling`.

## Integration (wired)

- `appearances.player_score` is `DOUBLE PRECISION` in
  `supabase-schema.sql`; an idempotent
  `ALTER TABLE appearances ALTER COLUMN player_score TYPE DOUBLE PRECISION;`
  migrates databases created with the old `INTEGER` column. League scores
  remain whole numbers. `weekly_mvps.player_score` stays integer (league-only
  MVP scope).
- Writers pass the competition through `computePlayerMeeting`:
  `warm.js`, `rescore.js`, and `mytt-player.js` (`getPlayerSeason`,
  `fillMissingCareer`). `computePlayerMeeting` calls `computePokalTie` for
  Pokal and keeps the untouched league `getScore` path otherwise.
- `server.js:getMatchInfo` / `getMeetingInfo` branch on the competition
  (`pokal`), including live meetings via `isPokalMeeting`. The API returns the
  unrounded `score` plus a whole-rounded `displayScore` for Pokal; `/meeting/:id`
  detects the competition on first open and stores it with the normalized
  season. The meeting payload includes `competition`.
- Display rounding to whole integers happens in every UI surface
  (`meeting-modal.js` uses rounded `score`/`displayScore`; `player-view.js`
  formats per-match scores and aggregates; `scouting.js` and `mvp.js` round
  their point cards). Stored values and scoring math stay unrounded.
- Pokal rubbers that have no sets (unplayed after the tie was decided) are
  ignored by `computePlayerMeeting` and do not count toward wins/losses.
- The season highscore cards still span league + Pokal (existing product
  decision); their `total`/`avg` are rounded to whole points for display when a
  Pokal row is present.
- Punktetabelle (`punktetabelle.html` / `punktetabelle.js`) loads league values
  from `/punkte` and Pokal values from `/pokal-punkte`; Pokal cells use
  `data-pokal-index` so they never collide with league DOM ids.

## Tests

```bash
npm test                       # from repo root
node --test Backend/scoring-pokal.test.js
```

Covers A–K from the Pokal spec plus doubles team-TTR, guest tie bonus, `E == 0`
data error, averaging, competition detection, `computePlayerMeeting` wiring,
and an unchanged league-scoring regression guard (L).
