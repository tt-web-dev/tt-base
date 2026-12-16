'use strict';

// Pokal scoring tests (node:test). Run with:
//   node --test Backend/scoring-pokal.test.js
// League scoring tests are intentionally kept separate: scoring.js is not
// touched by this feature and its existing behaviour is guarded by the
// regression test at the bottom.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  computePokalRubber,
  computePokalTie,
  getPokalScore,
  averagePokalScores,
  ttrAdjustment,
  chokePenalty,
  round1,
  isPokalMeeting,
  POKAL_PUNKTE,
  POKAL_IDX,
  W_REF,
} = require('./scoring-pokal');
const { getScore } = require('./scoring');

const EPS = 1e-9;

function closeTo(actual, expected, message) {
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    `${message || 'value'}: expected ${expected}, got ${actual}`
  );
}

function player(id, ttr) {
  return { person_id: id, player_id: id, fed_rank: ttr };
}

// Build a myTT-shaped rubber. `sets` is an array of [home, guest] pairs; the
// remaining best-of-5 set slots stay 0-0 like the real payload.
function game({ type = 'single', sets, home, guest }) {
  const g = { game_type: type, matches_home: 0, matches_guest: 0 };
  for (let i = 1; i <= 5; i++) {
    const set = sets[i - 1] || [0, 0];
    g[`set${i}_home`] = set[0];
    g[`set${i}_guest`] = set[1];
  }
  if (type === 'double') {
    g.mm_player11 = player(home[0].id, home[0].ttr);
    g.mm_player12 = player(home[1].id, home[1].ttr);
    g.mm_player21 = player(guest[0].id, guest[0].ttr);
    g.mm_player22 = player(guest[1].id, guest[1].ttr);
  } else {
    g.mm_player11 = player(home[0].id, home[0].ttr);
    g.mm_player21 = player(guest[0].id, guest[0].ttr);
  }
  let homeSets = 0;
  let guestSets = 0;
  for (const set of sets) {
    if (set[0] > set[1]) homeSets++;
    else if (set[1] > set[0]) guestSets++;
  }
  g.matches_home = homeSets > guestSets ? 1 : 0;
  g.matches_guest = guestSets > homeSets ? 1 : 0;
  return g;
}

const WIN_3_0 = [[11, 7], [11, 7], [11, 7]];
const WIN_3_1 = [[11, 7], [9, 11], [11, 7], [11, 7]];
const LOSE_2_3 = [[11, 9], [11, 9], [9, 11], [9, 11], [9, 11]];
const LOSE_0_3_BADLY = [[3, 11], [4, 11], [2, 11]];

// 4-0 home tie in Swaythling order: A1-B2, A2-B1, A3-B3, doubles.
function fourNilHome(sets, ttr = {}) {
  const rank = (id) => (ttr[id] === undefined ? 1000 : ttr[id]);
  return [
    game({ sets, home: [{ id: 'A1', ttr: rank('A1') }], guest: [{ id: 'B2', ttr: rank('B2') }] }),
    game({ sets, home: [{ id: 'A2', ttr: rank('A2') }], guest: [{ id: 'B1', ttr: rank('B1') }] }),
    game({ sets, home: [{ id: 'A3', ttr: rank('A3') }], guest: [{ id: 'B3', ttr: rank('B3') }] }),
    game({
      type: 'double',
      sets,
      home: [{ id: 'A1', ttr: rank('A1') }, { id: 'A2', ttr: rank('A2') }],
      guest: [{ id: 'B1', ttr: rank('B1') }, { id: 'B2', ttr: rank('B2') }],
    }),
  ];
}

test('A: single 3-0 win at 11-7, E=1 -> 117.0', () => {
  const tie = [
    game({ sets: WIN_3_0, home: [{ id: 'A1', ttr: 1000 }], guest: [{ id: 'B1', ttr: 1000 }] }),
  ];
  const result = computePokalTie(tie, 'A1');
  assert.equal(result.E, 1);
  closeTo(result.raw_core_total, 65, 'raw_core');
  closeTo(result.ttr_total, 0, 'ttr');
  closeTo(result.score, 117);
  assert.equal(result.display, 117.0);
});

test('B: single + doubles, both 3-0, E=1.5 -> 130.0', () => {
  const tie = [
    game({ sets: WIN_3_0, home: [{ id: 'A1', ttr: 1000 }], guest: [{ id: 'B1', ttr: 1000 }] }),
    game({
      type: 'double',
      sets: WIN_3_0,
      home: [{ id: 'A1', ttr: 1000 }, { id: 'A2', ttr: 1000 }],
      guest: [{ id: 'B1', ttr: 1000 }, { id: 'B2', ttr: 1000 }],
    }),
  ];
  const result = computePokalTie(tie, 'A1');
  assert.equal(result.E, 1.5);
  closeTo(result.raw_core_total, 97.5, 'raw_core (doubles split 50/50)');
  closeTo(result.score, 130);
});

test('C: doubles-only 3-0 win, E=0.5 -> 104.0', () => {
  const tie = [
    game({
      type: 'double',
      sets: WIN_3_0,
      home: [{ id: 'A1', ttr: 1000 }, { id: 'A2', ttr: 1000 }],
      guest: [{ id: 'B1', ttr: 1000 }, { id: 'B2', ttr: 1000 }],
    }),
  ];
  const result = computePokalTie(tie, 'A1');
  assert.equal(result.E, 0.5);
  closeTo(result.raw_core_total, 32.5);
  closeTo(result.score, 104);
});

test('D: two 3-0 singles wins, E=2 -> 143.0', () => {
  const tie = [
    game({ sets: WIN_3_0, home: [{ id: 'A1', ttr: 1000 }], guest: [{ id: 'B2', ttr: 1000 }] }),
    game({ sets: WIN_3_0, home: [{ id: 'A1', ttr: 1000 }], guest: [{ id: 'B1', ttr: 1000 }] }),
  ];
  const result = computePokalTie(tie, 'A1');
  assert.equal(result.E, 2);
  closeTo(result.raw_core_total, 130);
  closeTo(result.score, 143);
});

test('E: 4-0 tie, all rubbers 3-0 at 11-7 -> 200.0 / 187.0', () => {
  const tie = fourNilHome(WIN_3_0);
  const doublesPlayer = computePokalTie(tie, 'A1');
  const singlesOnly = computePokalTie(tie, 'A3');

  assert.equal(doublesPlayer.E, 1.5);
  closeTo(doublesPlayer.base_score, 130);
  assert.equal(doublesPlayer.tie_bonus, 70);
  closeTo(doublesPlayer.score, 200);

  assert.equal(singlesOnly.E, 1);
  closeTo(singlesOnly.base_score, 117);
  assert.equal(singlesOnly.tie_bonus, 70);
  closeTo(singlesOnly.score, 187);
});

test('F: 4-0 tie, all rubbers 3-1 -> 136.0 / 125.4', () => {
  const tie = fourNilHome(WIN_3_1);
  const doublesPlayer = computePokalTie(tie, 'A1');
  const singlesOnly = computePokalTie(tie, 'A3');

  closeTo(doublesPlayer.base_score, 106);
  assert.equal(doublesPlayer.tie_bonus, 30);
  closeTo(doublesPlayer.score, 136);

  closeTo(singlesOnly.base_score, 95.4);
  assert.equal(singlesOnly.tie_bonus, 30);
  closeTo(singlesOnly.score, 125.4);
  assert.equal(singlesOnly.display, 125);
});

test('G: 4-3 tie, 2 singles + doubles all 3-0 -> 156.0', () => {
  const tie = [
    game({ sets: WIN_3_0, home: [{ id: 'A1', ttr: 1000 }], guest: [{ id: 'B2', ttr: 1000 }] }),
    game({ sets: [[9, 11], [9, 11], [9, 11]], home: [{ id: 'A2', ttr: 1000 }], guest: [{ id: 'B1', ttr: 1000 }] }),
    game({ sets: [[9, 11], [9, 11], [9, 11]], home: [{ id: 'A3', ttr: 1000 }], guest: [{ id: 'B3', ttr: 1000 }] }),
    game({
      type: 'double',
      sets: WIN_3_0,
      home: [{ id: 'A1', ttr: 1000 }, { id: 'A2', ttr: 1000 }],
      guest: [{ id: 'B1', ttr: 1000 }, { id: 'B2', ttr: 1000 }],
    }),
    game({ sets: WIN_3_0, home: [{ id: 'A1', ttr: 1000 }], guest: [{ id: 'B1', ttr: 1000 }] }),
    game({ sets: [[9, 11], [9, 11], [9, 11]], home: [{ id: 'A3', ttr: 1000 }], guest: [{ id: 'B2', ttr: 1000 }] }),
    game({ sets: WIN_3_0, home: [{ id: 'A2', ttr: 1000 }], guest: [{ id: 'B3', ttr: 1000 }] }),
  ];
  const result = computePokalTie(tie, 'A1');
  assert.equal(result.E, 2.5);
  closeTo(result.raw_core_total, 162.5);
  closeTo(result.ttr_total, 0);
  assert.equal(result.tie_bonus, 0);
  closeTo(result.score, 156);
});

test('H: large underdog single + equal-TTR doubles in 4-0 tie -> 300.0', () => {
  // A1 vs B2 is -150; doubles A1+A2 (avg 1000) vs B1+B2 (avg 1000) is even.
  const tie = fourNilHome(WIN_3_0, {
    A1: 1000, A2: 1000, A3: 1000,
    B1: 850, B2: 1150, B3: 1000,
  });
  const result = computePokalTie(tie, 'A1');
  closeTo(result.raw_core_total, 97.5);
  closeTo(result.ttr_total, 100);
  assert.equal(result.tie_bonus, 70);
  closeTo(result.score, 300);
});

test('I: large favourite loses 2-3 after 2-0 -> -92.2', () => {
  const tie = [
    game({ sets: LOSE_2_3, home: [{ id: 'A1', ttr: 1150 }], guest: [{ id: 'B1', ttr: 1000 }] }),
  ];
  const result = computePokalTie(tie, 'A1');
  closeTo(result.raw_core_total, -29);
  closeTo(result.ttr_total, -40);
  closeTo(result.score, -92.2);
  assert.equal(result.display, -92);
});

test('J: large underdog loses 2-3 after 2-0 -> +3.8', () => {
  const tie = [
    game({ sets: LOSE_2_3, home: [{ id: 'A1', ttr: 1000 }], guest: [{ id: 'B1', ttr: 1150 }] }),
  ];
  const result = computePokalTie(tie, 'A1');
  closeTo(result.raw_core_total, -9);
  closeTo(result.ttr_total, 20);
  closeTo(result.score, 3.8);
  assert.equal(result.display, 4);
});

test('K: large underdog loses 0-3 single and 0-3 doubles -> -52.0', () => {
  const tie = [
    game({ sets: LOSE_0_3_BADLY, home: [{ id: 'A1', ttr: 1000 }], guest: [{ id: 'B1', ttr: 1150 }] }),
    game({
      type: 'double',
      sets: LOSE_0_3_BADLY,
      home: [{ id: 'A1', ttr: 1000 }, { id: 'A2', ttr: 1000 }],
      guest: [{ id: 'B1', ttr: 1150 }, { id: 'B2', ttr: 1150 }],
    }),
  ];
  const result = computePokalTie(tie, 'A1');
  assert.equal(result.E, 1.5);
  closeTo(result.raw_core_total, -61.5);
  closeTo(result.ttr_total, 30);
  closeTo(result.score, -52);
});

test('doubles team TTR uses the average of both partners vs both opponents', () => {
  const g = game({
    type: 'double',
    sets: WIN_3_0,
    home: [{ id: 'A1', ttr: 1000 }, { id: 'A2', ttr: 1200 }],
    guest: [{ id: 'B1', ttr: 1000 }, { id: 'B2', ttr: 1000 }],
  });
  const r = computePokalRubber(g, 'home');
  assert.equal(r.diff, 100); // (1000+1200)/2 - 1000
  assert.equal(r.ttr_total, -3); // small favourite win
});

test('guest team gets the same tie bonus as the home team', () => {
  const homeTie = fourNilHome(WIN_3_0);
  // Mirror every rubber so the guest wins 4-0, but keep the player slots:
  // B2 stays the away player and must receive the identical tie bonus.
  const awayTie = homeTie.map(g => {
    const copy = { ...g };
    for (let i = 1; i <= 5; i++) {
      copy[`set${i}_home`] = g[`set${i}_guest`];
      copy[`set${i}_guest`] = g[`set${i}_home`];
    }
    copy.matches_home = g.matches_guest;
    copy.matches_guest = g.matches_home;
    return copy;
  });
  const result = computePokalTie(awayTie, 'B2');
  assert.equal(result.side, 'away');
  assert.equal(result.tie_home, 0);
  assert.equal(result.tie_guest, 4);
  assert.equal(result.tie_bonus, 70);
  closeTo(result.score, 200); // B2 plays one single + the doubles
});

test('E == 0 for an appearing player is a data error', () => {
  const empty = game({ sets: [], home: [{ id: 'A1', ttr: 1000 }], guest: [{ id: 'B1', ttr: 1000 }] });
  assert.throws(() => computePokalTie([empty], 'A1'), /E == 0/);
});

test('getPokalScore mirrors computePokalTie and returns null for absent players', () => {
  const tie = [
    game({ sets: WIN_3_0, home: [{ id: 'A1', ttr: 1000 }], guest: [{ id: 'B1', ttr: 1000 }] }),
  ];
  closeTo(getPokalScore(tie, { person_id: 'A1' }, 'home'), 117);
  assert.equal(getPokalScore(tie, { person_id: 'NOPE' }, 'home'), null);
});

test('multiple ties average instead of summing', () => {
  closeTo(averagePokalScores([100, 200]), 150);
  assert.equal(averagePokalScores([]), null);
  closeTo(W_REF, 7 / 3);
});

test('mental bonuses stack: deuce + fifth set + comeback + reverse sweep', () => {
  const g = game({
    sets: [[9, 11], [9, 11], [12, 10], [11, 7], [11, 7]],
    home: [{ id: 'A1', ttr: 1000 }],
    guest: [{ id: 'B1', ttr: 1000 }],
  });
  const r = computePokalRubber(g, 'home');
  // points 3 + sets 18 + match 25 + mental (10+15+10+15) + sweep 0
  closeTo(r.raw_core, 96);
  closeTo(r.ttr_total, 0);
});

test('dominance bonus is +5 per 11-0/11-1/11-2 set (uncapped)', () => {
  const g = game({
    sets: [[11, 0], [11, 1], [11, 2]],
    home: [{ id: 'A1', ttr: 1000 }],
    guest: [{ id: 'B1', ttr: 1000 }],
  });
  const r = computePokalRubber(g, 'home');
  // points 15 + sets 24 + match 25 + sweep 10 + dominance 15
  closeTo(r.raw_core, 89);
  const tie = computePokalTie([g], 'A1');
  closeTo(tie.score, 160.2);
});

test('TTR tier boundaries match the Pokal table', () => {
  assert.equal(ttrAdjustment(-126, true), 100);
  assert.equal(ttrAdjustment(-125, true), 40);
  assert.equal(ttrAdjustment(-51, true), 40);
  assert.equal(ttrAdjustment(-50, true), 0);
  assert.equal(ttrAdjustment(50, true), 0);
  assert.equal(ttrAdjustment(51, true), -3);
  assert.equal(ttrAdjustment(125, true), -3);
  assert.equal(ttrAdjustment(126, true), -5);

  assert.equal(ttrAdjustment(-126, false), 20);
  assert.equal(ttrAdjustment(-125, false), 15);
  assert.equal(ttrAdjustment(-51, false), 15);
  assert.equal(ttrAdjustment(-50, false), 0);
  assert.equal(ttrAdjustment(50, false), 0);
  assert.equal(ttrAdjustment(51, false), -15);
  assert.equal(ttrAdjustment(125, false), -15);
  assert.equal(ttrAdjustment(126, false), -40);
});

test('choke penalty tiers by pre-match TTR diff', () => {
  assert.equal(chokePenalty(-51), -5);
  assert.equal(chokePenalty(-50), -10);
  assert.equal(chokePenalty(50), -10);
  assert.equal(chokePenalty(51), -15);
  assert.equal(chokePenalty(125), -15);
  assert.equal(chokePenalty(126), -25);
});

test('POKAL_PUNKTE is a flat exported array like league Punkte', () => {
  assert.ok(Array.isArray(POKAL_PUNKTE));
  assert.equal(POKAL_PUNKTE.length, 36);
  assert.equal(POKAL_PUNKTE[POKAL_IDX.point], 0.5);
  assert.equal(POKAL_PUNKTE[POKAL_IDX.setWon], 8);
  assert.equal(POKAL_PUNKTE[POKAL_IDX.chokeUnderdog], -5);
  assert.equal(POKAL_PUNKTE[POKAL_IDX.tieSweep4_0], 30);
  assert.equal(POKAL_PUNKTE[POKAL_IDX.tieNoSetLost], 40);
  assert.equal(POKAL_PUNKTE[POKAL_IDX.weightExpectedShare], 7 / 3);
  assert.equal(POKAL_PUNKTE[POKAL_IDX.thresholdLargeFavourite], 125);
});

test('isPokalMeeting prefers explicit competition and detects myTT metadata', () => {
  assert.equal(isPokalMeeting({ season_nickname: 'P 26/27' }, 'league'), false);
  assert.equal(isPokalMeeting({ season_nickname: '26/27' }, 'pokal'), true);
  assert.equal(isPokalMeeting({ season_nickname: 'P 26/27' }), true);
  assert.equal(isPokalMeeting({ play_mode: 'Swaythling-Cup-System' }), true);
  assert.equal(isPokalMeeting({ group_name: 'Bezirkspokal Herren' }), true);
  assert.equal(isPokalMeeting({ season_nickname: '26/27', play_mode: 'Bundessystem', group_name: 'Bezirksliga' }), false);
  assert.equal(isPokalMeeting(null), false);
});

test('computePlayerMeeting branches to Pokal scoring when wired', () => {
  const { computePlayerMeeting } = require('./mytt-player');
  const rawGame = {
    game_type: 'single',
    match_name: '1-1',
    set1_home: 11, set1_guest: 7,
    set2_home: 11, set2_guest: 7,
    set3_home: 11, set3_guest: 7,
    set4_home: 0, set4_guest: 0,
    set5_home: 0, set5_guest: 0,
    matches_home: 1, matches_guest: 0,
    mm_player11: { person_id: 'A1', player_id: 'p1', firstname: 'A', lastname: 'One', fed_rank: 1000 },
    mm_player12: null,
    mm_player21: { person_id: 'B1', player_id: 'p2', firstname: 'B', lastname: 'One', fed_rank: 1000 },
    mm_player22: null,
  };
  const pokalRaw = {
    meeting_id: 'm1', start_date: '2026-01-01', matches_home: 1, matches_guest: 0,
    season_nickname: 'P 26/27', play_mode: 'Swaythling-Cup-System', group_name: 'Pokal',
    match: [rawGame],
  };
  const leagueRaw = {
    ...pokalRaw, season_nickname: '26/27', play_mode: 'Bundessystem', group_name: 'Bezirksliga',
  };
  assert.equal(computePlayerMeeting(pokalRaw, 'A1').playerScore, 117);
  assert.equal(computePlayerMeeting(leagueRaw, 'A1', { competition: 'league' }).playerScore, 60);
  assert.equal(computePlayerMeeting(pokalRaw, 'A1', { competition: 'pokal' }).playerScore, 117);
  // display helper rounds only for display; stored score stays unrounded
  assert.equal(round1(125.444), 125.4);
});

// L: league best-of-5 scoring must stay exactly as it was. scoring.js is not
// modified by the Pokal feature; this guard locks the existing league output
// for a 3-0 at 11-7 with equal TTR (65 raw incl. sweep, minus the league's
// existing equal-TTR favourite adjustment of -5 -> 60). The Pokal engine
// deliberately does NOT inherit that quirk: its neutral band is 0.
test('L: existing league scoring is unchanged (3-0 at 11-7, equal TTR -> 60)', () => {
  const g = game({ sets: WIN_3_0, home: [{ id: 'A1', ttr: 1000 }], guest: [{ id: 'B1', ttr: 1000 }] });
  assert.equal(getScore([g], { player_id: 'A1' }, 'home'), 60);
});
