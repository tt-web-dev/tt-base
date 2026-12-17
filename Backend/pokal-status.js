'use strict';

const { pokalRoundLabel } = require('./pokal-rounds');

const FINAL_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

function parseTimestamp(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  // myTT timestamps are naive UTC strings (see time.js on the frontend).
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function isFinalGame(game) {
  return pokalRoundLabel(game && game.roundName).trim().toLowerCase() === 'finale';
}

function computePokalStatus(games, now = Date.now()) {
  const nowMs = Number(now);
  const validGames = (Array.isArray(games) ? games : [])
    .filter(game => game && game.meetingId != null)
    .map(game => ({ game, at: parseTimestamp(game.date) }))
    .filter(entry => entry.at != null);

  if (!validGames.length) {
    return {
      running: false,
      firstMatchAt: null,
      finalCompletedAt: null,
      hideAfter: null
    };
  }

  const firstMatchAt = Math.min(...validGames.map(entry => entry.at));
  const finalGames = validGames.filter(entry => isFinalGame(entry.game));
  const finalDone = finalGames.length > 0 &&
    finalGames.every(entry => String(entry.game.state || '').toLowerCase() === 'done');
  const finalCompletedAt = finalDone
    ? Math.max(...finalGames.map(entry => entry.at))
    : null;
  const hideAfter = finalCompletedAt != null
    ? finalCompletedAt + FINAL_GRACE_MS
    : null;

  const running = nowMs >= firstMatchAt && (hideAfter == null || nowMs <= hideAfter);

  return {
    running,
    firstMatchAt: new Date(firstMatchAt).toISOString(),
    finalCompletedAt: finalCompletedAt != null ? new Date(finalCompletedAt).toISOString() : null,
    hideAfter: hideAfter != null ? new Date(hideAfter).toISOString() : null
  };
}

module.exports = { FINAL_GRACE_MS, computePokalStatus, parseTimestamp };
