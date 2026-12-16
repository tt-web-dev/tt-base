// Pokal scoring engine (modified Swaythling Cup, 3 players, best-of-5 sets).
//
// This is a SECOND, fully separate scoring system. League/friendly scoring
// lives in ./scoring.js and is deliberately not imported or modified here.
//
// Format assumptions (see POKAL-SCORING.md):
//   - 3 players per team, up to 7 rubbers, first to 4 rubber wins.
//   - Every rubber is best-of-5 sets (first to 3), sets to 11 with a 2-point
//     margin. set4/set5 are 0-0 when a rubber ends early.
//   - Doubles is rubber 4 and is always played; two of the three players play.
//
// Per rubber the engine returns two independent buckets:
//   raw_core  = points + sets + match + sweep/dominance + mental + choke
//   ttr_total = rating-tier adjustment
// Doubles is scored on team totals (average partner TTR vs average opponent
// TTR) and then split 50/50 between the two partners.

'use strict';

//----------Punktetabelle (Pokal)------------
// Same flat-array convention as Punkte in scoring.js. Edit a value here and
// the engine plus the /pokal-punkte endpoint (Punktetabelle) use it everywhere.
// The POKAL_IDX map below keeps the engine readable; indices must stay in sync.
const POKAL_PUNKTE = [
  // 0-5 Grundsätze
  0.5,   // 0  Punkt gemacht
  -0.5,  // 1  Punkt verloren
  8,     // 2  Satz gewonnen
  -3,    // 3  Satz verloren
  25,    // 4  Spiel gewonnen
  -10,   // 5  Spiel verloren
  // 6-10 Dominanz-Bonus
  10,    // 6  3-0 Sieg
  -10,   // 7  0-3 Niederlage
  2,     // 8  3-1 Sieg
  -2,    // 9  1-3 Niederlage
  5,     // 10 Satz 11:0 / 11:1 / 11:2 gewonnen (pro Satz)
  // 11-14 Mental-Bonus
  10,    // 11 Verlängerungssatz gewonnen
  15,    // 12 Fünften Satz gewonnen
  10,    // 13 Comeback (0-2 -> 2-2)
  15,    // 14 Reverse Sweep (0-2 -> 3-2)
  // 15-18 Choke (2-0 -> 2-3) nach TTR-Diff
  -5,    // 15 diff < -50 (Underdog)
  -10,   // 16 -50 <= diff <= 50
  -15,   // 17 50 < diff <= 125
  -25,   // 18 diff > 125
  // 19-26 TTR-Spezifisch (gleiche Reihenfolge wie Punkte[16..23])
  40,    // 19 Sieg (kleiner Underdog)
  100,   // 20 Sieg (großer Underdog)
  15,    // 21 Niederlage (kleiner Underdog)
  20,    // 22 Niederlage (großer Underdog)
  -3,    // 23 Sieg (kleiner Favorit)
  -5,    // 24 Sieg (großer Favorit)
  -15,   // 25 Niederlage (kleiner Favorit)
  -40,   // 26 Niederlage (großer Favorit)
  // 27-30 TTR-Klassen
  50,    // 27 kleiner Underdog
  125,   // 28 großer Underdog
  50,    // 29 kleiner Favorit
  125,   // 30 großer Favorit
  // 31-32 Team-Boni (nur Siegerteam, nach base_score)
  30,    // 31 Team-Bonus 4-0 Sieg
  40,    // 32 Team-Bonus zu null Sätze
  // 33-35 Formel-Gewichte
  0.6,   // 33 Anteil normalisierter Score
  0.4,   // 34 Anteil raw_core_total
  7 / 3, // 35 W_REF (2 Einzel + 1/3 erwarteter Doppelanteil)
];
//^^^^^^^^^^Punktetabelle (Pokal)^^^^^^^^^^^^

const POKAL_IDX = Object.freeze({
  point: 0,
  pointLost: 1,
  setWon: 2,
  setLost: 3,
  matchWon: 4,
  matchLost: 5,
  sweep3_0: 6,
  sweep0_3: 7,
  sweep3_1: 8,
  sweep1_3: 9,
  dominantSet: 10,
  deuceSetWon: 11,
  fifthSetWon: 12,
  comeback0_2: 13,
  reverseSweep0_2: 14,
  chokeUnderdog: 15,
  chokeEven: 16,
  chokeSmallFavourite: 17,
  chokeLargeFavourite: 18,
  ttrSmallUnderdogWin: 19,
  ttrLargeUnderdogWin: 20,
  ttrSmallUnderdogLoss: 21,
  ttrLargeUnderdogLoss: 22,
  ttrSmallFavouriteWin: 23,
  ttrLargeFavouriteWin: 24,
  ttrSmallFavouriteLoss: 25,
  ttrLargeFavouriteLoss: 26,
  thresholdSmallUnderdog: 27,
  thresholdLargeUnderdog: 28,
  thresholdSmallFavourite: 29,
  thresholdLargeFavourite: 30,
  tieSweep4_0: 31,
  tieNoSetLost: 32,
  weightNormalized: 33,
  weightRaw: 34,
  weightExpectedShare: 35,
});

const p = (name) => POKAL_PUNKTE[POKAL_IDX[name]];
const W_REF = p('weightExpectedShare'); // 2 singles + 1/3 expected doubles share
const POKAL_RUBBERS_TO_WIN = 4;
const POKAL_SCORE_VERSION = 'pokal-v1';

function toInt(value) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : 0;
}

function toNum(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

// Shared Pokal detection for writers/readers. An explicit competition always
// wins; otherwise infer from myTT meeting/schedule metadata.
function isPokalMeeting(data, competition) {
  if (competition) return String(competition).toLowerCase() === 'pokal';
  if (!data) return false;
  if (data.competition) return String(data.competition).toLowerCase() === 'pokal';
  if (/^(p\s|pokal\b)/i.test(String(data.season_nickname || data.season || ''))) return true;
  if (/pokal/i.test(String(data.group_name || data.league_name || data.name || ''))) return true;
  if (/swaythling/i.test(String(data.play_mode || ''))) return true;
  return false;
}

// Sets from one side's perspective. set4/set5 stay 0-0 when a best-of-5
// rubber ends early, so both-zero sets are skipped instead of counted.
function readSets(game, side) {
  const sets = [];
  for (let i = 1; i <= 5; i++) {
    let home = toInt(game[`set${i}_home`]);
    let guest = toInt(game[`set${i}_guest`]);
    if (side === 'away') {
      const swap = home;
      home = guest;
      guest = swap;
    }
    if (home === 0 && guest === 0) continue;
    sets.push({ home, guest });
  }
  return sets;
}

function slotRank(player) {
  if (!player) return null;
  return toNum(player.fed_rank);
}

function averageRank(a, b) {
  if (a === null && b === null) return null;
  if (a === null) return b;
  if (b === null) return a;
  // Mirror the league's doubles handling (rounded team average).
  return Math.round((a + b) / 2);
}

// TTR1/TTR2 are always "own side" / "opponent side" after the away swap.
function rubberRatings(game, side) {
  let ttr1;
  let ttr2;
  if (game.game_type === 'double') {
    ttr1 = averageRank(slotRank(game.mm_player11), slotRank(game.mm_player12));
    ttr2 = averageRank(slotRank(game.mm_player21), slotRank(game.mm_player22));
  } else {
    ttr1 = slotRank(game.mm_player11);
    ttr2 = slotRank(game.mm_player21);
  }
  if (side === 'away') {
    const swap = ttr1;
    ttr1 = ttr2;
    ttr2 = swap;
  }
  const diff = (ttr1 !== null && ttr2 !== null) ? ttr1 - ttr2 : null;
  return { ttr1, ttr2, diff };
}

// Pre-match TTR tier adjustment (separate from raw_core).
function ttrAdjustment(diff, won) {
  if (diff === null) return 0; // no rating data -> no tier adjustment
  const smallDog = p('thresholdSmallUnderdog');
  const largeDog = p('thresholdLargeUnderdog');
  const smallFav = p('thresholdSmallFavourite');
  const largeFav = p('thresholdLargeFavourite');
  if (diff < -largeDog) return won ? p('ttrLargeUnderdogWin') : p('ttrLargeUnderdogLoss');
  if (diff < -smallDog) return won ? p('ttrSmallUnderdogWin') : p('ttrSmallUnderdogLoss');
  if (diff <= smallFav) return 0;
  if (diff <= largeFav) return won ? p('ttrSmallFavouriteWin') : p('ttrSmallFavouriteLoss');
  return won ? p('ttrLargeFavouriteWin') : p('ttrLargeFavouriteLoss');
}

// Choke penalty for losing 2-3 after leading 2-0.
function chokePenalty(diff) {
  const d = diff === null ? 0 : diff;
  const smallDog = p('thresholdSmallUnderdog');
  const smallFav = p('thresholdSmallFavourite');
  const largeFav = p('thresholdLargeFavourite');
  if (d < -smallDog) return p('chokeUnderdog');
  if (d <= smallFav) return p('chokeEven');
  if (d <= largeFav) return p('chokeSmallFavourite');
  return p('chokeLargeFavourite');
}

// Per-rubber score from one side's perspective. For doubles the returned
// raw_core/ttr_total are TEAM totals; computePokalTie applies the 50/50 split.
function computePokalRubber(game, side) {
  const isDouble = game.game_type === 'double';
  const sets = readSets(game, side);
  const empty = {
    played: false,
    isDouble,
    won: false,
    sets: [],
    sets_won: 0,
    sets_lost: 0,
    points_won: 0,
    points_lost: 0,
    diff: null,
    raw_core: 0,
    ttr_total: 0,
    breakdown: {
      points: 0, sets: 0, match: 0, sweep: 0, dominance: 0, mental: 0, choke: 0, ttr: 0,
    },
  };
  if (!sets.length) return empty;

  let pointsWon = 0;
  let pointsLost = 0;
  let setsWon = 0;
  let setsLost = 0;
  let dominantSets = 0;
  let deuceSets = 0;

  for (const set of sets) {
    pointsWon += set.home;
    pointsLost += set.guest;
    if (set.home > set.guest) {
      setsWon++;
      if (set.home === 11 && set.guest <= 2) dominantSets++;
      if (set.home > 11) deuceSets++;
    } else if (set.guest > set.home) {
      setsLost++;
    }
  }

  const won = setsWon > setsLost;
  const { diff } = rubberRatings(game, side);

  const pointsPart = (pointsWon - pointsLost) * p('point');
  const setsPart = setsWon * p('setWon') + setsLost * p('setLost');
  const matchPart = won ? p('matchWon') : p('matchLost');

  let sweepPart = 0;
  if (setsWon === 3 && setsLost === 0) sweepPart = p('sweep3_0');
  else if (setsWon === 0 && setsLost === 3) sweepPart = p('sweep0_3');
  else if (setsWon === 3 && setsLost === 1) sweepPart = p('sweep3_1');
  else if (setsWon === 1 && setsLost === 3) sweepPart = p('sweep1_3');

  const dominancePart = dominantSets * p('dominantSet');

  let mentalPart = deuceSets * p('deuceSetWon');
  if (setsWon === 3 && setsLost === 2) mentalPart += p('fifthSetWon');

  const lostFirstTwo = sets.length >= 4
    && sets[0].home < sets[0].guest
    && sets[1].home < sets[1].guest;
  const wonThirdFourth = sets.length >= 4
    && sets[2].home > sets[2].guest
    && sets[3].home > sets[3].guest;
  if (lostFirstTwo && wonThirdFourth) mentalPart += p('comeback0_2');
  if (lostFirstTwo && wonThirdFourth && sets.length >= 5 && sets[4].home > sets[4].guest) {
    mentalPart += p('reverseSweep0_2');
  }

  let chokePart = 0;
  const ledFirstTwo = sets.length >= 3
    && sets[0].home > sets[0].guest
    && sets[1].home > sets[1].guest;
  if (ledFirstTwo && setsWon === 2 && setsLost === 3) {
    chokePart = chokePenalty(diff);
  }

  const rawCore = pointsPart + setsPart + matchPart + sweepPart + dominancePart + mentalPart + chokePart;
  const ttrTotal = ttrAdjustment(diff, won);

  return {
    played: true,
    isDouble,
    won,
    sets,
    sets_won: setsWon,
    sets_lost: setsLost,
    points_won: pointsWon,
    points_lost: pointsLost,
    diff,
    raw_core: rawCore,
    ttr_total: ttrTotal,
    breakdown: {
      points: pointsPart,
      sets: setsPart,
      match: matchPart,
      sweep: sweepPart,
      dominance: dominancePart,
      mental: mentalPart,
      choke: chokePart,
      ttr: ttrTotal,
    },
  };
}

function samePlayer(player, personId) {
  if (!player || personId === null || personId === undefined) return false;
  return player.person_id === personId || player.player_id === personId;
}

function findSide(match, personId) {
  for (const game of match || []) {
    for (const slot of ['mm_player11', 'mm_player12']) {
      if (samePlayer(game[slot], personId)) return 'home';
    }
    for (const slot of ['mm_player21', 'mm_player22']) {
      if (samePlayer(game[slot], personId)) return 'away';
    }
  }
  return null;
}

function playsIn(game, side, personId) {
  const slots = side === 'home'
    ? ['mm_player11', 'mm_player12']
    : ['mm_player21', 'mm_player22'];
  return slots.some(slot => samePlayer(game[slot], personId));
}

// Walk the tie in rubber order and stop as soon as one team reaches 4.
// Returns the rubbers that actually belong to the tie (for per-player
// aggregation) plus the tie result and set totals from `side`'s perspective.
function analyzeTie(match, side, opts = {}) {
  const explicitHome = toNum(opts.tieHome);
  const explicitGuest = toNum(opts.tieGuest);
  const hasExplicit = explicitHome !== null && explicitGuest !== null;

  let own = 0;
  let opp = 0;
  let setsWon = 0;
  let setsLost = 0;
  const played = [];

  for (const game of match || []) {
    const rubber = computePokalRubber(game, side);
    if (!rubber.played) continue;
    played.push({ game, rubber });
    setsWon += rubber.sets_won;
    setsLost += rubber.sets_lost;
    if (!hasExplicit) {
      if (rubber.won) own++;
      else opp++;
      if (own === POKAL_RUBBERS_TO_WIN || opp === POKAL_RUBBERS_TO_WIN) break;
    }
  }

  if (hasExplicit) {
    own = side === 'home' ? explicitHome : explicitGuest;
    opp = side === 'home' ? explicitGuest : explicitHome;
  }
  return { own, opp, setsWon, setsLost, played };
}

// Full Pokal score for one player in one tie.
//
// E                = singles_played + 0.5 * doubles_played
// raw_core_total   = sum of the player's raw_core shares over all rubbers
// ttr_total        = sum of the player's TTR shares over all rubbers
// base_score       = 0.6 * (raw_core_total / E) * W_REF
//                    + 0.4 * raw_core_total
//                    + ttr_total
// final score      = base_score + team_tie_bonus
//
// Doubles raw_core and ttr_total are split 50/50 between the two partners.
// Returns null when the player does not appear in the match. Throws when the
// player appears but E === 0 (a data error).
function computePokalTie(match, personId, opts = {}) {
  const games = match || [];
  const side = opts.side || findSide(games, personId);
  if (!side) return null;

  const tie = analyzeTie(games, side, opts);

  let singlesPlayed = 0;
  let doublesPlayed = 0;
  let rawCoreTotal = 0;
  let ttrTotal = 0;
  const rubbers = [];

  for (const { game, rubber } of tie.played) {
    if (!playsIn(game, side, personId)) continue;
    const share = rubber.isDouble ? 0.5 : 1;
    if (rubber.isDouble) doublesPlayed++;
    else singlesPlayed++;
    rawCoreTotal += rubber.raw_core * share;
    ttrTotal += rubber.ttr_total * share;
    rubbers.push({
      ...rubber,
      share,
      raw_core_share: rubber.raw_core * share,
      ttr_share: rubber.ttr_total * share,
    });
  }

  const E = singlesPlayed + 0.5 * doublesPlayed;
  if (!(E > 0)) {
    throw new Error(`Pokal data error: E == 0 for person ${personId} (no played rubbers)`);
  }

  const baseScore = p('weightNormalized') * (rawCoreTotal / E) * W_REF
    + p('weightRaw') * rawCoreTotal
    + ttrTotal;

  // Tie bonuses only exist for a completed tie (one team reached 4). A
  // one-rubber unit-test match or an unfinished scheduled match has no tie
  // bonus, only the per-rubber base score.
  const tieComplete = tie.own >= POKAL_RUBBERS_TO_WIN || tie.opp >= POKAL_RUBBERS_TO_WIN;
  const wonTie = tie.own > tie.opp;
  let tieBonus = 0;
  if (tieComplete && wonTie) {
    if (tie.own === POKAL_RUBBERS_TO_WIN && tie.opp === 0) {
      tieBonus += p('tieSweep4_0');
    }
    if (tie.setsLost === 0) {
      tieBonus += p('tieNoSetLost');
    }
  }

  const score = baseScore + tieBonus;
  const tieHome = side === 'home' ? tie.own : tie.opp;
  const tieGuest = side === 'home' ? tie.opp : tie.own;

  return {
    personId,
    side,
    singles_played: singlesPlayed,
    doubles_played: doublesPlayed,
    E,
    raw_core_total: rawCoreTotal,
    ttr_total: ttrTotal,
    base_score: baseScore,
    tie_home: tieHome,
    tie_guest: tieGuest,
    tie_complete: tieComplete,
    team_won: wonTie,
    team_sets_won: tie.setsWon,
    team_sets_lost: tie.setsLost,
    tie_bonus: tieBonus,
    score,
    display: Math.round(score),
    rubbers,
  };
}

// Convenience wrapper mirroring scoring.js#getScore. Returns the unrounded
// score (round only for display via `.display` on computePokalTie).
function getPokalScore(match, player, side, opts = {}) {
  const personId = typeof player === 'string'
    ? player
    : (player && (player.person_id || player.player_id));
  const found = findSide(match, personId);
  if (!found) return null;
  if (side && side !== found) return null;
  const tie = computePokalTie(match, personId, { ...opts, side: found });
  return tie ? tie.score : null;
}

// Multiple ties are averaged, never summed (unless a caller explicitly wants
// a different aggregation).
function averagePokalScores(scores) {
  const values = (scores || []).filter(v => Number.isFinite(v));
  if (!values.length) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

module.exports = {
  W_REF,
  POKAL_RUBBERS_TO_WIN,
  POKAL_SCORE_VERSION,
  POKAL_PUNKTE,
  POKAL_IDX,
  ttrAdjustment,
  chokePenalty,
  computePokalRubber,
  getPokalRubber: computePokalRubber,
  computePokalTie,
  getPokalScore,
  averagePokalScores,
  round1,
  isPokalMeeting,
};
