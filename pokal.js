import { meetingModal } from './meeting-modal.js'
import { getKnownDone } from './matchstate.js'
import { spinnerEl, showMeetingLoading } from './loading.js'
import { berlinParts } from './time.js'

const API = (typeof window !== 'undefined' && window.TT_API_BASE) || '';
const TSV_CLUB_ID = '22107';
const FALLBACK_LOGO = 'imgs/table-tennis.png';
const STAGE_ORDER = ['1. Runde', 'Achtelfinale', 'Viertelfinale', 'Halbfinale', 'Finale'];

let bracket = null;
let activeStageIndex = 0;
let stageObserver = null;
let resizeObserver = null;
let resizeTimer = null;
let scrollTimer = null;
let connectorAnimationFrame = null;

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
} else {
    start();
}

function start() {
    initModals();
    initStackListeners();
    loadPokal();
}

function initStackListeners() {
    const scrollerEl = document.getElementById('pokal-scroller');
    if (scrollerEl) {
        scrollerEl.addEventListener('scroll', () => {
            updateBracketNav();
            if (scrollTimer) clearTimeout(scrollTimer);
            scrollTimer = setTimeout(updateActiveStage, 70);
        }, { passive: true });
    }

    const prevBtn = document.getElementById('pokal-prev');
    const nextBtn = document.getElementById('pokal-next');
    if (prevBtn) prevBtn.addEventListener('click', () => scrollBracketBy(-1));
    if (nextBtn) nextBtn.addEventListener('click', () => scrollBracketBy(1));

    document.addEventListener('matchday-known-done', (event) => {
        if (!bracket) return;
        const detail = (event && event.detail) || {};
        if (detail.meetingId == null) return;
        for (const stage of bracket.stages) {
            const game = stage.games.find(g => String(g.meetingId) === String(detail.meetingId));
            if (!game || game.state === 'done') continue;
            game.state = 'done';
            game.homeScore = detail.hw;
            game.awayScore = detail.aw;
            replaceGameCard(game, stage);
            break;
        }
    });
}

async function loadPokal() {
    const shell = document.getElementById('pokal-shell');
    const scrollerEl = document.getElementById('pokal-scroller');
    setStatus('Lade Pokal …');
    if (scrollerEl) {
        scrollerEl.replaceChildren();
        const holder = document.createElement('div');
        holder.className = 'kb-liga-loader';
        holder.appendChild(spinnerEl('Lade Pokal …'));
        scrollerEl.appendChild(holder);
    }
    if (shell) shell.hidden = false;

    try {
        const teamsRes = await fetch(`${API}/teams`);
        if (!teamsRes.ok) throw new Error(`Server Error: ${teamsRes.status}`);
        const teams = await teamsRes.json();
        const pokalTeams = (Array.isArray(teams) ? teams : []).filter(
            team => String(team.competition || '').toLowerCase() === 'pokal'
        );
        const team = pokalTeams.find(t => t.active) || pokalTeams[0];
        if (!team) throw new Error('Kein Pokal-Wettbewerb gefunden.');

        const ligaRes = await fetch(`${API}/liga?groupId=${encodeURIComponent(team.groupId)}`);
        if (!ligaRes.ok) throw new Error(`Server Error: ${ligaRes.status}`);
        const data = await ligaRes.json();

        const subtitle = document.getElementById('pokal-subtitle');
        if (subtitle) subtitle.textContent = data.league_name || team.anzeigeName || '';

        const stages = buildStages(data);
        if (!stages.length) throw new Error('Keine Pokal-Spiele gefunden.');
        bracket = buildBracket(stages);
        setStatus('');
        renderBracket(bracket, { initial: true });
    } catch (error) {
        console.error(error);
        if (shell) shell.hidden = true;
        if (scrollerEl) scrollerEl.replaceChildren();
        const message = error && error.message && !/fetch/i.test(error.message)
            ? error.message
            : 'Pokal konnte nicht geladen werden. Läuft der Server auf Port 3000?';
        setStatus(message);
    }
}

function buildStages(data) {
    const stages = [];
    for (const day of (data.matchdays || [])) {
        const stageLabel = day.stage || day.roundName || `Runde ${stages.length + 1}`;
        const games = [];
        for (const group of (day.dateGroups || [])) {
            for (const g of (group.games || [])) {
                if (g.meetingId == null) continue;
                games.push({
                    id: `${stages.length}-${g.meetingId}`,
                    meetingId: String(g.meetingId),
                    date: g.date || '',
                    state: g.state === 'done' ? 'done' : 'scheduled',
                    homeName: g.homeName || '—',
                    awayName: g.awayName || '—',
                    homeTeamId: g.homeTeamId != null ? String(g.homeTeamId) : '',
                    awayTeamId: g.awayTeamId != null ? String(g.awayTeamId) : '',
                    homeClubId: g.homeClubId != null ? String(g.homeClubId) : '',
                    awayClubId: g.awayClubId != null ? String(g.awayClubId) : '',
                    homeScore: g.homeScore,
                    awayScore: g.awayScore,
                    roundName: g.roundName || day.roundName || '',
                    stageLabel,
                    placeholder: false,
                    feeders: [],
                    cardEl: null
                });
            }
        }
        if (!games.length) continue;
        games.sort((a, b) => {
            const diff = new Date(a.date) - new Date(b.date);
            if (diff !== 0) return diff;
            return String(a.meetingId).localeCompare(String(b.meetingId), 'de', { numeric: true });
        });
        stages.push({
            label: stageLabel,
            roundName: day.roundName || '',
            games,
            placeholder: false
        });
    }
    return stages;
}

function buildBracket(stages) {
    linkFeederGames(stages);
    orderStageGames(stages);
    addFuturePlaceholders(stages);
    return { stages };
}

function linkFeederGames(stages) {
    for (let i = 1; i < stages.length; i++) {
        const previous = stages[i - 1].games;
        const byTeam = new Map();
        for (const game of previous) {
            if (game.homeTeamId) byTeam.set(game.homeTeamId, game);
            if (game.awayTeamId) byTeam.set(game.awayTeamId, game);
        }
        for (const game of stages[i].games) {
            const homeFeeder = game.homeTeamId ? byTeam.get(game.homeTeamId) : null;
            const awayFeeder = game.awayTeamId ? byTeam.get(game.awayTeamId) : null;
            if (homeFeeder) game.feeders.push(homeFeeder);
            if (awayFeeder && awayFeeder !== homeFeeder) game.feeders.push(awayFeeder);
        }
    }
}

function orderStageGames(stages) {
    if (!stages.length) return;
    const ordered = new Map();
    const last = stages.length - 1;
    ordered.set(last, stages[last].games.slice());

    for (let i = last; i > 0; i--) {
        const previousSet = new Set(stages[i - 1].games);
        const seen = new Set();
        const out = [];
        for (const parent of ordered.get(i) || stages[i].games) {
            for (const feeder of parent.feeders || []) {
                if (previousSet.has(feeder) && !seen.has(feeder)) {
                    seen.add(feeder);
                    out.push(feeder);
                }
            }
        }
        for (const game of stages[i - 1].games) {
            if (!seen.has(game)) out.push(game);
        }
        ordered.set(i - 1, out);
    }

    stages.forEach((stage, index) => {
        stage.games = ordered.get(index) || stage.games;
    });
}

function addFuturePlaceholders(stages) {
    if (!stages.length) return;
    const last = stages[stages.length - 1];
    let lastOrder = STAGE_ORDER.indexOf(last.label);
    if (lastOrder < 0 && last.roundName) {
        const match = String(last.roundName).match(/^(\d+)\.\s*Runde/i);
        if (match) lastOrder = Number(match[1]) - 1;
    }
    if (lastOrder < 0 || lastOrder >= STAGE_ORDER.length - 1) return;

    let previousStage = last;
    for (let i = lastOrder + 1; i < STAGE_ORDER.length; i++) {
        const label = STAGE_ORDER[i];
        const previousGames = previousStage.games;
        const count = Math.max(1, Math.ceil(previousGames.length / 2));
        const games = [];
        for (let k = 0; k < count; k++) {
            const feeders = [previousGames[k * 2], previousGames[k * 2 + 1]].filter(Boolean);
            games.push({
                id: `placeholder-${i}-${k}`,
                meetingId: null,
                date: '',
                state: 'placeholder',
                homeName: 'Noch offen',
                awayName: 'Noch offen',
                homeTeamId: '',
                awayTeamId: '',
                homeClubId: '',
                awayClubId: '',
                homeScore: null,
                awayScore: null,
                roundName: '',
                stageLabel: label,
                placeholder: true,
                feeders,
                cardEl: null
            });
        }
        const stage = {
            label,
            roundName: '',
            games,
            placeholder: true
        };
        stages.push(stage);
        previousStage = stage;
    }
}

function renderBracket(model, { initial = false, preserveScrollLeft = null } = {}) {
    const scrollerEl = document.getElementById('pokal-scroller');
    if (!scrollerEl || !model) return;

    if (resizeObserver) resizeObserver.disconnect();
    if (stageObserver) stageObserver.disconnect();
    scrollerEl.replaceChildren();

    const trackEl = document.createElement('div');
    trackEl.className = 'pokal-track';

    const headersEl = document.createElement('div');
    headersEl.className = 'pokal-headers';

    const columnsEl = document.createElement('div');
    columnsEl.className = 'pokal-columns';

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'pokal-connectors');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    columnsEl.appendChild(svg);

    model.stages.forEach((stage, stageIndex) => {
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.className = 'pokal-stage-tab';
        tab.dataset.stageIndex = String(stageIndex);
        tab.textContent = stage.label;
        tab.title = stage.label;
        tab.addEventListener('click', () => scrollToStage(stageIndex));
        headersEl.appendChild(tab);

        const stageEl = document.createElement('section');
        stageEl.className = 'pokal-stage';
        stageEl.dataset.stageIndex = String(stageIndex);
        stageEl.setAttribute('aria-label', stage.label);
        stage.stageEl = stageEl;

        stage.games.forEach((game, gameIndex) => {
            const slot = document.createElement('div');
            slot.className = 'pokal-card-slot';
            slot.style.setProperty('--card-i', String(gameIndex));
            const card = buildCard(game, stage);
            game.cardEl = card;
            game.slotEl = slot;
            slot.appendChild(card);
            stageEl.appendChild(slot);
        });

        columnsEl.appendChild(stageEl);
    });

    trackEl.append(headersEl, columnsEl);
    scrollerEl.appendChild(trackEl);

    applyColumnWidth();

    if (initial) {
        scrollToLatestInstant();
    } else if (preserveScrollLeft != null) {
        setScrollLeftInstant(preserveScrollLeft);
    }

    activeStageIndex = getActiveIndexFromScroll();
    applyBracketLayout({ animate: false });

    requestAnimationFrame(() => {
        drawConnectors();
        setupStageObserver();
        syncStageVisibilityInstant();
        syncConnectorVisibility();
        updateActiveTabs();
        drawAfterFonts();
    });

    setupResizeHandling();
}

function buildCard(game, stage) {
    const known = game.meetingId != null ? getKnownDone(game.meetingId) : null;
    if (known && game.state !== 'done') {
        game.state = 'done';
        game.homeScore = known.hw;
        game.awayScore = known.aw;
    }
    const finished = game.state === 'done';
    const isOwn = String(game.homeClubId) === TSV_CLUB_ID || String(game.awayClubId) === TSV_CLUB_ID;

    const card = document.createElement(game.placeholder || game.meetingId == null ? 'div' : 'button');
    if (card.tagName === 'BUTTON') {
        card.type = 'button';
        card.dataset.meetingId = game.meetingId;
        card.addEventListener('click', () => openMeeting(game.meetingId));
    }

    card.className = 'pokal-card' +
        (game.placeholder ? ' is-placeholder' : '') +
        (finished ? ' is-done' : ' is-scheduled') +
        (isOwn ? ' is-own' : '');
    card.setAttribute('aria-label', game.placeholder
        ? `${stage.label}: Noch offen`
        : `${game.homeName} gegen ${game.awayName}${finished && game.homeScore != null ? `, ${displayScore(game.homeScore)} zu ${displayScore(game.awayScore)}` : ''} öffnen`);
    if (game.placeholder || game.meetingId == null) card.setAttribute('aria-disabled', 'true');

    const rows = document.createElement('span');
    rows.className = 'pokal-card-rows';
    rows.append(
        createTeamRow(game.homeName, game.homeClubId, game.placeholder),
        createTeamRow(game.awayName, game.awayClubId, game.placeholder)
    );

    const side = document.createElement('span');
    side.className = 'pokal-card-side';

    if (game.placeholder) {
        const dash = document.createElement('span');
        dash.className = 'pokal-score';
        dash.textContent = '–';
        side.appendChild(dash);
    } else if (finished) {
        const homeScore = document.createElement('span');
        homeScore.className = 'pokal-score';
        homeScore.textContent = displayScore(game.homeScore);
        const awayScore = document.createElement('span');
        awayScore.className = 'pokal-score';
        awayScore.textContent = displayScore(game.awayScore);
        side.append(homeScore, awayScore);
    } else {
        const when = document.createElement('span');
        when.className = 'pokal-when';
        const parts = berlinParts(game.date);
        if (parts) {
            const date = document.createElement('span');
            date.textContent = `${String(parts.day).padStart(2, '0')}.${String(parts.month).padStart(2, '0')}.`;
            const time = document.createElement('strong');
            time.textContent = `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`;
            when.append(date, time);
        } else {
            when.textContent = 'Termin offen';
        }
        side.appendChild(when);
    }

    card.append(rows, side);
    return card;
}

function createTeamRow(name, clubId, placeholder) {
    const row = document.createElement('span');
    row.className = 'pokal-team-row';

    const logo = document.createElement('img');
    logo.className = 'pokal-team-logo';
    logo.alt = '';
    logo.loading = 'lazy';
    logo.decoding = 'async';
    logo.draggable = false;
    if (placeholder) {
        logo.src = FALLBACK_LOGO;
    } else {
        logo.src = clubId ? `./logos/${clubId}.png` : FALLBACK_LOGO;
        attachLogoFallback(logo);
    }

    const label = document.createElement('span');
    label.className = 'pokal-team-name';
    label.textContent = name || '—';
    label.title = name || '';

    row.append(logo, label);
    return row;
}

function attachLogoFallback(img) {
    img.onerror = () => {
        if (!img.dataset.fallback) {
            img.dataset.fallback = 'true';
            img.src = FALLBACK_LOGO;
        } else {
            img.style.visibility = 'hidden';
        }
    };
}

function replaceGameCard(game, stage) {
    if (!game.cardEl) return;
    const nextCard = buildCard(game, stage);
    game.cardEl.replaceWith(nextCard);
    game.cardEl = nextCard;
}

function displayScore(value) {
    if (value == null || value === '') return '–';
    const number = Number(value);
    if (!Number.isFinite(number)) return String(value);
    return String(Math.round(number));
}

function getVisibleCount() {
    const page = document.querySelector('.pokal-page');
    if (!page) return 2;
    const value = parseInt(getComputedStyle(page).getPropertyValue('--pk-visible'), 10);
    return Number.isFinite(value) && value > 0 ? value : 2;
}

function getColumnWidth() {
    const scrollerEl = document.getElementById('pokal-scroller');
    if (!scrollerEl) return 0;
    const value = parseFloat(scrollerEl.style.getPropertyValue('--pk-col-w'));
    if (Number.isFinite(value) && value > 0) return value;
    return scrollerEl.clientWidth / getVisibleCount();
}

function applyColumnWidth() {
    const scrollerEl = document.getElementById('pokal-scroller');
    if (!scrollerEl) return 0;
    const visible = getVisibleCount();
    const width = scrollerEl.clientWidth / visible;
    scrollerEl.style.setProperty('--pk-col-w', `${width}px`);
    return width;
}

function getActiveIndexFromScroll() {
    const scrollerEl = document.getElementById('pokal-scroller');
    if (!scrollerEl || !bracket) return activeStageIndex;
    const width = getColumnWidth();
    if (!width) return activeStageIndex;
    let index = Math.round(scrollerEl.scrollLeft / width);
    index = Math.max(0, Math.min(index, bracket.stages.length - 1));
    return index;
}

function measureBracketMetrics() {
    const page = document.querySelector('.pokal-page');
    const card = document.querySelector('.pokal-card');
    let cardHeight = card ? card.getBoundingClientRect().height : 0;
    let gap = 0;

    if (page) {
        const probe = document.createElement('div');
        probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;height:var(--pk-gap);width:1px;';
        page.appendChild(probe);
        gap = probe.getBoundingClientRect().height;
        probe.remove();
    }

    if (!cardHeight) cardHeight = 96;
    if (!gap) gap = 12;
    return { cardHeight, gap, pitch: cardHeight + gap };
}

function computeBracketLayout(stages, activeIndex, metrics) {
    const { cardHeight, pitch } = metrics;
    const centers = new Map();
    const stageHeights = stages.map(() => cardHeight);
    const active = Math.max(0, Math.min(activeIndex, stages.length - 1));

    const stackFromTop = (stage) => {
        stage.games.forEach((game, index) => {
            centers.set(game, cardHeight / 2 + index * pitch);
        });
    };

    if (stages[active]) stackFromTop(stages[active]);

    for (let i = active + 1; i < stages.length; i++) {
        const games = stages[i].games;
        const allHaveFeeders = games.length > 0 && games.every(game =>
            (game.feeders || []).some(feeder => centers.has(feeder))
        );

        if (!allHaveFeeders) {
            stackFromTop(stages[i]);
            continue;
        }

        for (const game of games) {
            const feederCenters = (game.feeders || [])
                .filter(feeder => centers.has(feeder))
                .map(feeder => centers.get(feeder));
            const center = feederCenters.reduce((sum, value) => sum + value, 0) / feederCenters.length;
            centers.set(game, center);
        }
    }

    for (let i = 0; i < active; i++) {
        stackFromTop(stages[i]);
    }

    stages.forEach((stage, index) => {
        let bottom = 0;
        for (const game of stage.games) {
            const center = centers.get(game);
            if (center != null) bottom = Math.max(bottom, center + cardHeight / 2);
        }
        stageHeights[index] = Math.max(cardHeight, bottom);
    });

    return { centers, stageHeights, activeIndex: active };
}

function applyBracketLayout({ animate = true } = {}) {
    const scrollerEl = document.getElementById('pokal-scroller');
    if (!scrollerEl || !bracket) return;
    const columnsEl = scrollerEl.querySelector('.pokal-columns');
    if (!columnsEl) return;

    const metrics = measureBracketMetrics();
    const layout = computeBracketLayout(bracket.stages, activeStageIndex, metrics);
    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const shouldAnimate = animate && !reduceMotion;

    if (!shouldAnimate) {
        if (connectorAnimationFrame) {
            cancelAnimationFrame(connectorAnimationFrame);
            connectorAnimationFrame = null;
        }
        scrollerEl.classList.remove('pk-layout-animating');
        scrollerEl.classList.add('pk-no-motion');
    }

    bracket.stages.forEach(stage => {
        stage.games.forEach(game => {
            if (!game.slotEl) return;
            const center = layout.centers.get(game);
            if (center == null) return;
            game.slotEl.style.top = `${center}px`;
        });
    });

    let height = metrics.cardHeight;
    for (let i = layout.activeIndex; i < bracket.stages.length; i++) {
        height = Math.max(height, layout.stageHeights[i]);
    }
    // Leave room for the bottom card border/shadow so the scroller does not
    // clip it when the bracket shrinks to its compact height.
    height += 8;
    columnsEl.style.height = `${height}px`;

    if (!shouldAnimate) {
        void columnsEl.offsetHeight;
        scrollerEl.classList.remove('pk-no-motion');
        drawConnectors();
        syncConnectorVisibility();
    } else {
        startConnectorAnimation();
    }
}

function startConnectorAnimation(duration = 620) {
    const scrollerEl = document.getElementById('pokal-scroller');
    if (!scrollerEl) return;
    if (connectorAnimationFrame) cancelAnimationFrame(connectorAnimationFrame);
    scrollerEl.classList.add('pk-layout-animating');
    const started = performance.now();
    const tick = (now) => {
        drawConnectors();
        if (now - started < duration) {
            connectorAnimationFrame = requestAnimationFrame(tick);
        } else {
            connectorAnimationFrame = null;
            drawConnectors();
            syncConnectorVisibility();
            scrollerEl.classList.remove('pk-layout-animating');
        }
    };
    connectorAnimationFrame = requestAnimationFrame(tick);
}

function setScrollLeftInstant(value) {
    const scrollerEl = document.getElementById('pokal-scroller');
    if (!scrollerEl) return;
    const previous = scrollerEl.style.scrollBehavior;
    scrollerEl.style.scrollBehavior = 'auto';
    scrollerEl.scrollLeft = value;
    scrollerEl.style.scrollBehavior = previous;
}

function scrollToLatestInstant() {
    const scrollerEl = document.getElementById('pokal-scroller');
    if (!scrollerEl || !bracket) return;
    const width = getColumnWidth();
    const visible = getVisibleCount();
    const maxStart = Math.max(0, bracket.stages.length - visible);
    const maxScroll = Math.max(0, scrollerEl.scrollWidth - scrollerEl.clientWidth);
    setScrollLeftInstant(Math.min(maxScroll, maxStart * width));
}

function scrollToStage(index) {
    const scrollerEl = document.getElementById('pokal-scroller');
    if (!scrollerEl || !bracket) return;
    const width = getColumnWidth();
    const visible = getVisibleCount();
    const maxStart = Math.max(0, bracket.stages.length - visible);
    const targetIndex = Math.max(0, Math.min(index, maxStart));
    const maxScroll = Math.max(0, scrollerEl.scrollWidth - scrollerEl.clientWidth);
    scrollerEl.scrollTo({
        left: Math.min(maxScroll, targetIndex * width),
        behavior: 'smooth'
    });
}

function scrollBracketBy(direction) {
    if (!bracket) return;
    const visible = getVisibleCount();
    const maxStart = Math.max(0, bracket.stages.length - visible);
    const current = getActiveIndexFromScroll();
    const target = Math.max(0, Math.min(maxStart, current + direction));
    if (target === current) return;
    scrollToStage(target);
}

function updateBracketNav() {
    const scrollerEl = document.getElementById('pokal-scroller');
    const prevBtn = document.getElementById('pokal-prev');
    const nextBtn = document.getElementById('pokal-next');
    if (!scrollerEl || !prevBtn || !nextBtn) return;
    if (!bracket || scrollerEl.scrollWidth <= scrollerEl.clientWidth + 1) {
        prevBtn.disabled = true;
        nextBtn.disabled = true;
        return;
    }
    const maxScroll = Math.max(0, scrollerEl.scrollWidth - scrollerEl.clientWidth);
    prevBtn.disabled = scrollerEl.scrollLeft <= 2;
    nextBtn.disabled = scrollerEl.scrollLeft >= maxScroll - 2;
}

function updateActiveStage({ animateLayout = true } = {}) {
    if (!bracket) return;
    const index = getActiveIndexFromScroll();
    const changed = index !== activeStageIndex;
    activeStageIndex = index;
    updateActiveTabs();
    if (changed) applyBracketLayout({ animate: animateLayout });
}

function updateActiveTabs() {
    document.querySelectorAll('.pokal-stage-tab').forEach((tab, i) => {
        const active = i === activeStageIndex;
        tab.classList.toggle('is-active', active);
        if (active) tab.setAttribute('aria-current', 'true');
        else tab.removeAttribute('aria-current');
    });
    updateBracketNav();
}

function setupStageObserver() {
    const scrollerEl = document.getElementById('pokal-scroller');
    if (!scrollerEl) return;
    const stageEls = [...scrollerEl.querySelectorAll('.pokal-stage')];
    if (!stageEls.length) return;
    if (!('IntersectionObserver' in window)) {
        stageEls.forEach(el => el.classList.add('is-visible'));
        syncConnectorVisibility();
        return;
    }
    stageObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
            entry.target.classList.toggle('is-visible', entry.isIntersecting);
        }
        syncConnectorVisibility();
    }, { root: scrollerEl, threshold: 0.15 });
    stageEls.forEach(el => stageObserver.observe(el));
}

function syncStageVisibilityInstant() {
    const scrollerEl = document.getElementById('pokal-scroller');
    if (!scrollerEl) return;
    if (!('IntersectionObserver' in window)) {
        scrollerEl.querySelectorAll('.pokal-stage').forEach(el => el.classList.add('is-visible'));
    }
}

function syncConnectorVisibility() {
    const visible = new Set(
        [...document.querySelectorAll('.pokal-stage.is-visible')].map(el => el.dataset.stageIndex)
    );
    document.querySelectorAll('.pokal-connector').forEach(path => {
        path.classList.toggle('is-visible', visible.has(path.dataset.stageIndex));
    });
}

function drawConnectors() {
    const scrollerEl = document.getElementById('pokal-scroller');
    if (!scrollerEl || !bracket) return;
    const columnsEl = scrollerEl.querySelector('.pokal-columns');
    const svg = scrollerEl.querySelector('.pokal-connectors');
    if (!columnsEl || !svg) return;

    const baseRect = columnsEl.getBoundingClientRect();
    const width = baseRect.width || columnsEl.offsetWidth;
    const height = baseRect.height || columnsEl.offsetHeight;
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

    const SVG_NS = 'http://www.w3.org/2000/svg';
    svg.replaceChildren();

    bracket.stages.forEach((stage, stageIndex) => {
        if (stageIndex === 0) return;
        for (const game of stage.games) {
            if (!game.cardEl) continue;
            const parentRect = game.cardEl.getBoundingClientRect();
            const parentLeft = parentRect.left - baseRect.left;
            const parentY = parentRect.top - baseRect.top + parentRect.height / 2;

            for (const feeder of game.feeders || []) {
                if (!feeder || !feeder.cardEl) continue;
                const feederRect = feeder.cardEl.getBoundingClientRect();
                const startX = feederRect.left - baseRect.left + feederRect.width;
                const startY = feederRect.top - baseRect.top + feederRect.height / 2;
                const endX = parentLeft;
                if (endX <= startX + 1) continue;

                const pathData = elbowPath(startX, startY, endX, parentY);
                const path = document.createElementNS(SVG_NS, 'path');
                path.setAttribute('class', 'pokal-connector');
                path.setAttribute('d', pathData);
                path.dataset.stageIndex = String(stageIndex);
                svg.appendChild(path);
                try {
                    const length = path.getTotalLength();
                    path.style.setProperty('--len', String(length));
                } catch { /* ignore */ }
            }
        }
    });

    syncConnectorVisibility();
}

function elbowPath(x1, y1, x2, y2) {
    if (Math.abs(y2 - y1) < 1.5) {
        return `M ${x1} ${y1} H ${x2}`;
    }
    const elbowX = x1 + (x2 - x1) * 0.52;
    const direction = y2 > y1 ? 1 : -1;
    const radius = Math.max(0, Math.min(
        14,
        Math.abs(y2 - y1) / 2,
        Math.abs(elbowX - x1) - 1,
        Math.abs(x2 - elbowX) - 1
    ));
    if (radius <= 0.5) {
        return `M ${x1} ${y1} H ${elbowX} V ${y2} H ${x2}`;
    }
    return `M ${x1} ${y1} H ${elbowX - radius} ` +
        `Q ${elbowX} ${y1} ${elbowX} ${y1 + direction * radius} ` +
        `V ${y2 - direction * radius} ` +
        `Q ${elbowX} ${y2} ${elbowX + radius} ${y2} H ${x2}`;
}

function drawAfterFonts() {
    if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => {
            drawConnectors();
            syncConnectorVisibility();
        }).catch(() => {});
    }
}

function setupResizeHandling() {
    const scrollerEl = document.getElementById('pokal-scroller');
    if (!scrollerEl) return;
    const handleResize = () => {
        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            if (!bracket) return;
            const active = activeStageIndex;
            const width = applyColumnWidth();
            const visible = getVisibleCount();
            const maxStart = Math.max(0, bracket.stages.length - visible);
            const targetIndex = Math.min(active, maxStart);
            const maxScroll = Math.max(0, scrollerEl.scrollWidth - scrollerEl.clientWidth);
            setScrollLeftInstant(Math.min(maxScroll, targetIndex * width));
            activeStageIndex = getActiveIndexFromScroll();
            applyBracketLayout({ animate: false });
            requestAnimationFrame(() => {
                drawConnectors();
                syncConnectorVisibility();
                updateActiveTabs();
            });
        }, 80);
    };
    if ('ResizeObserver' in window) {
        resizeObserver = new ResizeObserver(handleResize);
        resizeObserver.observe(scrollerEl);
    } else {
        window.addEventListener('resize', handleResize);
    }
}

async function openMeeting(meetingId) {
    const modalBody = document.getElementById('meeting-modal-body');
    if (modalBody) showMeetingLoading(modalBody, 'Lade Spieldaten …');
    openModal(document.getElementById('meeting-modal'));
    try {
        const res = await fetch(`${API}/meeting/${encodeURIComponent(meetingId)}`);
        if (!res.ok) throw new Error(`Server Error: ${res.status}`);
        const info = await res.json();
        if (modalBody) modalBody.replaceChildren();
        meetingModal(info);
    } catch (error) {
        console.error(error);
        if (modalBody) modalBody.textContent = 'Spieldetails konnten nicht geladen werden.';
    }
}

function initModals() {
    const overlay = document.getElementById('modal-overlay');
    document.addEventListener('click', (event) => {
        const button = event.target.closest('[data-modal-target]');
        if (button) {
            const modal = document.querySelector(button.dataset.modalTarget);
            openModal(modal);
        }
    });
    if (overlay) {
        overlay.addEventListener('click', () => {
            document.querySelectorAll('.modal.active').forEach(closeModal);
        });
    }
    document.querySelectorAll('[data-modal-close-btn]').forEach(button => {
        button.addEventListener('click', () => closeModal(button.closest('.modal')));
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            document.querySelectorAll('.modal.active').forEach(closeModal);
        }
    });
}

function openModal(modal) {
    if (!modal) return;
    modal.classList.add('active');
    document.getElementById('modal-overlay')?.classList.add('active');
}

function closeModal(modal) {
    if (!modal) return;
    modal.classList.remove('active');
    document.getElementById('modal-overlay')?.classList.remove('active');
    if (modal.id === 'meeting-modal') {
        document.getElementById('meeting-modal-body')?.replaceChildren();
    }
    if (modal.id === 'player-modal') {
        document.getElementById('player-modal-body')?.replaceChildren();
    }
}

function setStatus(text) {
    const el = document.getElementById('pokal-status');
    if (!el) return;
    el.textContent = text || '';
    el.style.display = text ? '' : 'none';
}
