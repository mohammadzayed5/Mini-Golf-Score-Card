// A small, deliberately strict reader for OSM `opening_hours` values.
//
// Full syntax: https://wiki.openstreetmap.org/wiki/Key:opening_hours
// We only understand the common weekly forms ("Mo-Fr 10:00-22:00; Sa,Su
// 09:00-23:00", "24/7", "Su off", times past midnight). Anything else
// (seasons/months, sunset, comments, "+", fallback rules) makes
// parseOpeningHours return null, and the UI then shows only the formatted
// text, never a guessed "Open now".

const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const DAY_LABEL = { Mo: 'Mon', Tu: 'Tue', We: 'Wed', Th: 'Thu', Fr: 'Fri', Sa: 'Sat', Su: 'Sun' };
const DAY_RE = '(?:Mo|Tu|We|Th|Fr|Sa|Su)';
const SEL_RE = new RegExp(`^(${DAY_RE}(?:-${DAY_RE})?(?:,${DAY_RE}(?:-${DAY_RE})?)*)(?:\\s+|$)`);
const TIME = '(\\d{1,2}):(\\d{2})';
const RANGE_RE = new RegExp(`^${TIME}\\s*-\\s*${TIME}$`);

function parseDays(sel) {
    const days = new Set();
    for (const part of sel.split(',')) {
        const [a, b] = part.split('-');
        const i = DAYS.indexOf(a);
        if (b === undefined) { days.add(i); continue; }
        const j = DAYS.indexOf(b);
        // Wraps, e.g. Fr-Mo
        for (let k = i; ; k = (k + 1) % 7) {
            days.add(k);
            if (k === j) break;
        }
    }
    return [...days];
}

function parseTimes(text) {
    const ranges = [];
    for (const part of text.split(',')) {
        const m = part.trim().match(RANGE_RE);
        if (!m) return null;
        const start = Number(m[1]) * 60 + Number(m[2]);
        let end = Number(m[3]) * 60 + Number(m[4]);
        if (start > 24 * 60 || end > 48 * 60 || Number(m[2]) > 59 || Number(m[4]) > 59) return null;
        if (end <= start) end += 24 * 60; // runs past midnight
        ranges.push([start, end]);
    }
    return ranges;
}

/**
 * Returns a week schedule: array of 7 (Mon..Sun), each an array of
 * [startMin, endMin] (endMin may exceed 1440 for past-midnight), or null if
 * the value uses syntax we don't handle reliably.
 */
export function parseOpeningHours(value) {
    if (!value || typeof value !== 'string') return null;
    const v = value.trim();
    if (v === '24/7') return DAYS.map(() => [[0, 24 * 60]]);
    if (v.includes('||') || v.includes('"')) return null;

    const week = DAYS.map(() => []);
    const rules = v.split(';').map(s => s.trim()).filter(Boolean);
    if (!rules.length) return null;

    for (const rule of rules) {
        // Public holiday rules: we can't know holidays, so we ignore them.
        if (/^PH\b/.test(rule)) continue;

        let days = [0, 1, 2, 3, 4, 5, 6];
        let rest = rule;
        const sel = rule.match(SEL_RE);
        if (sel) {
            days = parseDays(sel[1]);
            rest = rule.slice(sel[0].length).trim();
        }
        // Days followed by ",PH" etc. would leave junk; anything left that
        // isn't times/off makes the whole value unreliable.
        let ranges;
        if (/^(off|closed)$/i.test(rest)) ranges = [];
        else if (rest === '' && sel) return null; // "Mo-Fr" with no times
        else {
            ranges = parseTimes(rest);
            if (!ranges) return null;
        }
        // Later rules replace earlier ones for the days they name.
        for (const d of days) week[d] = ranges;
    }
    return week;
}

const mondayIndex = (date) => (date.getDay() + 6) % 7;

/**
 * { open: boolean, until: minutes|null, next: minutes|null } for `now`, or
 * null if the schedule couldn't be parsed.
 */
export function openStatus(value, now = new Date()) {
    const week = parseOpeningHours(value);
    if (!week) return null;
    const d = mondayIndex(now);
    const mins = now.getHours() * 60 + now.getMinutes();
    const yesterday = (d + 6) % 7;

    for (const [s, e] of week[d]) {
        if (mins >= s && mins < e) {
            // Open through midnight into a day that starts at 00:00 (24/7 and
            // friends): no meaningful closing time to show.
            const rollsOver = e === 24 * 60 && week[(d + 1) % 7].some(([ns]) => ns === 0);
            return { open: true, until: rollsOver ? null : e % (24 * 60) };
        }
    }
    for (const [s, e] of week[yesterday]) {
        if (e > 24 * 60 && mins < e - 24 * 60 && mins + 24 * 60 >= s) {
            return { open: true, until: e - 24 * 60 };
        }
    }
    const later = week[d].filter(([s]) => s > mins).sort((a, b) => a[0] - b[0])[0];
    return { open: false, next: later ? later[0] : null };
}

export function formatMinutes(m) {
    const h24 = Math.floor(m / 60) % 24;
    const mm = m % 60;
    const ampm = h24 < 12 ? 'AM' : 'PM';
    const h = h24 % 12 === 0 ? 12 : h24 % 12;
    return mm ? `${h}:${String(mm).padStart(2, '0')} ${ampm}` : `${h} ${ampm}`;
}

/**
 * Human-friendly lines for any opening_hours value. Readable even when we
 * can't parse it: each rule on its own line, day codes spelled out, 24h
 * times shown as 12h.
 */
export function formatOpeningHours(value) {
    if (!value) return [];
    const v = value.trim();
    if (v === '24/7') return ['Open 24 hours, every day'];
    return v
        .split(';')
        .map(s => s.trim())
        .filter(Boolean)
        .map(rule =>
            rule
                .replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su)\b/g, (d) => DAY_LABEL[d])
                .replace(/\bPH\b/g, 'Holidays')
                .replace(/\bSH\b/g, 'School holidays')
                .replace(/\b(off|closed)\b/gi, 'Closed')
                .replace(/(\d{1,2}):(\d{2})/g, (_, h, m) => formatMinutes(Number(h) * 60 + Number(m)))
                .replace(/\s*-\s*/g, '–')
                .replace(/,(?=\S)/g, ', ')
        );
}
