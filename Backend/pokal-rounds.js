// Pokal stage labels. myTT's schedule payload carries the raw round name
// ("1. Runde", "2. Runde", ...). Keep that raw value in the data model and
// translate it only for display.
'use strict';

const POKAL_STAGE_LABELS = {
  '1. Runde': '1. Runde',
  '2. Runde': 'Achtelfinale',
  '3. Runde': 'Viertelfinale',
  '4. Runde': 'Halbfinale',
  '5. Runde': 'Finale'
};

// Returns the display label for a myTT round name. Unknown names pass through
// unchanged so other associations/bracket sizes keep working.
function pokalRoundLabel(roundName) {
  const raw = String(roundName || '').trim();
  if (!raw) return '';
  if (POKAL_STAGE_LABELS[raw]) return POKAL_STAGE_LABELS[raw];
  const numbered = raw.match(/^(\d+)\.\s*Runde$/i);
  if (numbered) {
    const key = `${numbered[1]}. Runde`;
    if (POKAL_STAGE_LABELS[key]) return POKAL_STAGE_LABELS[key];
  }
  return raw;
}

module.exports = { POKAL_STAGE_LABELS, pokalRoundLabel };
