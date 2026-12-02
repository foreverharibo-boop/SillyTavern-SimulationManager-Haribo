import { escapeHtml } from '../utils.js';
import { setSimulationFavorite } from '../store.js';
import { filterSimulationEntries, simulationSearchText } from '../browse.js';

export function simulationBrowseHTML(prefix, state, placeholder = '시뮬 검색 (제목·요청·답변·RP)') {
    return `<div class="sim-browse-toolbar">
        <input type="search" class="sim-prompt-search" id="${prefix}-search" aria-label="${escapeHtml(placeholder)}" placeholder="${escapeHtml(placeholder)}" value="${escapeHtml(state.query || '')}" />
        <button type="button" class="sim-btn sim-favorites-filter" id="${prefix}-favorites" aria-pressed="${!!state.favoritesOnly}"><i class="fa-solid fa-star" aria-hidden="true"></i> 찜만</button>
    </div><div class="sim-browse-results" id="${prefix}-results" aria-live="polite"></div>`;
}

function itemHTML(entry, index) {
    const { sim, title, ownerName = '', itemClass = '' } = entry;
    const favorite = sim.favorite === true;
    return `<div class="sim-item sim-browse-item ${itemClass}" data-sim-id="${escapeHtml(sim.id)}" data-entry-index="${index}">
        <button type="button" class="sim-item-open">
            <span class="sim-item-prompt">${escapeHtml(title)}</span>
            <span class="sim-item-meta">${ownerName ? `<span>${escapeHtml(ownerName)}</span>` : ''}<span>${escapeHtml(new Date(sim.createdAt).toLocaleString())}</span><span>답변 ${sim.responses?.length || 0}개</span></span>
        </button>
        <button type="button" class="sim-favorite-toggle" aria-label="${favorite ? '찜 해제' : '찜하기'}" title="${favorite ? '찜 해제' : '찜하기'}" aria-pressed="${favorite}"><i class="${favorite ? 'fa-solid' : 'fa-regular'} fa-star" aria-hidden="true"></i></button>
    </div>`;
}

/** Re-render only results while typing so the search input keeps focus. */
export function bindSimulationBrowser({ container, prefix, entries, state, onOpen, onFilter, showAll = true, emptyMessage = '저장된 시뮬레이션이 없습니다.' }) {
    const search = container.querySelector(`#${prefix}-search`);
    const favorites = container.querySelector(`#${prefix}-favorites`);
    const results = container.querySelector(`#${prefix}-results`);
    for (const entry of entries) entry.searchText = simulationSearchText(entry.sim, `${entry.title} ${entry.ownerName || ''}`);
    let visible = [];
    const refresh = () => {
        const active = !!state.query?.trim() || !!state.favoritesOnly;
        onFilter?.(active);
        favorites.setAttribute('aria-pressed', String(!!state.favoritesOnly));
        results.hidden = !showAll && !active;
        if (results.hidden) return;
        visible = filterSimulationEntries(entries, state.query, state.favoritesOnly);
        const empty = state.query?.trim() ? '검색 결과가 없습니다.' : state.favoritesOnly ? '찜한 시뮬레이션이 없습니다.' : emptyMessage;
        results.innerHTML = visible.length ? visible.map(itemHTML).join('') : `<div class="sim-empty">${escapeHtml(empty)}</div>`;
    };
    search.addEventListener('input', () => { state.query = search.value; refresh(); });
    favorites.addEventListener('click', () => { state.favoritesOnly = !state.favoritesOnly; refresh(); });
    results.addEventListener('click', async event => {
        const item = event.target.closest('[data-entry-index]');
        const entry = item && visible[Number(item.dataset.entryIndex)];
        if (!entry) return;
        const button = event.target.closest('.sim-favorite-toggle');
        if (!button) { onOpen(entry); return; }
        event.stopPropagation();
        if (button.disabled) return;
        button.disabled = true;
        try {
            await setSimulationFavorite(entry.ownerKey, entry.sim.id, entry.sim.favorite !== true);
        } catch (error) {
            toastr.error(error.message || '찜 상태를 저장하지 못했습니다.', '시뮬 매니저');
        } finally {
            if (results.isConnected) refresh();
        }
    });
    refresh();
}
