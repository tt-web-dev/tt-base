// myTT API timestamps are UTC. The venue/app is in Germany, so display them
// in Europe/Berlin local time. Intl applies CET/CEST dynamically for the
// timestamp's date (no fixed +1/+2 offset), independent of the viewer's
// browser timezone.
const BERLIN_PARTS = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
});

function parseApiUtc(datestring) {
    const m = String(datestring || '').match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
    if (!m) return null;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
    return Number.isNaN(d.getTime()) ? null : d;
}

export function berlinParts(datestring) {
    const d = parseApiUtc(datestring);
    if (!d) return null;
    const out = {};
    for (const part of BERLIN_PARTS.formatToParts(d)) {
        if (part.type !== 'literal') out[part.type] = Number(part.value);
    }
    return {
        year: out.year,
        month: out.month,
        day: out.day,
        hour: out.hour,
        minute: out.minute
    };
}

// 'YYYY-MM-DDTHH:mm...' (UTC) -> 'HH:MM' in Europe/Berlin ('' if unparseable)
export function formatBerlinTime(datestring) {
    const p = berlinParts(datestring);
    if (!p) return '';
    return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

// Europe/Berlin calendar date of a UTC API timestamp, as a local Date at
// midnight (for date formatting without day rollover).
export function berlinDate(datestring) {
    const p = berlinParts(datestring);
    if (!p) return null;
    return new Date(p.year, p.month - 1, p.day);
}
