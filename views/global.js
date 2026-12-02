import { getContext } from '../../../../extensions.js';
import { getCurrentOwnerKey } from '../store.js';
import { switchToTargetChat } from '../multiSend.js';
import { openPopupToSim } from '../popup.js';
import { getSavedPrompts } from '../prompt-storage.js';
import { simulationBrowseHTML, bindSimulationBrowser } from './browse.js';
/**
 * 모아보기: 캐릭터 목록 → 캐릭터별 시뮬 목록 → 시뮬 상세.
 *
 * 보관된 기록을 조회하고, RP 버튼으로 해당 캐릭터의 편집 화면을 연다.
 */
import {
    escapeHtml,
    normalizePromptText,
    copyTextToClipboard,
} from '../utils.js';
import { ensureSettings } from '../config.js';
import { S } from '../state.js';
import {
    getSimDisplayTitle,
    getGlobalIndex,
    getArchivedSimulations,
    loadSimsForChat,
    scanAllChatsForSimulations,
    exportSimBackup,
    cleanupGlobalCache,
} from '../store.js';
import { maybeResetContentScroll } from '../popup.js';
import {
    getPartText,
    renderResponseParts,
    renderAnchorRow,
} from './detail.js';


function simulationEntries(key, sims, ownerName = '') {
    const prompts = getSavedPrompts();
    return [...sims].reverse().map(sim => {
        const found = prompts.find(p => p.content === sim.promptText);
        return { sim, ownerKey: key, ownerName, itemClass: 'sim-global-item',
            title: getSimDisplayTitle(found && !sim.customTitle ? { ...sim, promptName: found.name } : sim) };
    });
}


function avatarMarkup(entry) {
    const image = entry.avatar ? `<img class="sim-character-avatar" src="/thumbnail?type=avatar&amp;file=${escapeHtml(encodeURIComponent(entry.avatar))}" alt="" loading="lazy">` : '';
    return `<span class="sim-avatar-wrap"><i class="fa-solid ${entry.kind === 'group' ? 'fa-users' : 'fa-user'}"></i>${image}</span>`;
}
function bindAvatarFallback(container) {
    container.querySelectorAll('.sim-character-avatar').forEach(img => {
        img.addEventListener('error', () => img.remove(), { once: true });
    });
}
async function openForRp(key, sim, responseIndex) {
    if (S.simGenerating || S.multiSendRunning || S.isTranslating) return;
    const entry = getGlobalIndex()[key];
    if (!entry) return;
    try {
        if (getCurrentOwnerKey() !== key) {
            const ctx = getContext();
            if (entry.avatar) {
                const index = (ctx.characters || []).findIndex(c => c.avatar === entry.avatar);
                if (index < 0) throw new Error('원래 캐릭터 카드를 찾을 수 없습니다. 기록은 보관되어 있습니다.');
                await switchToTargetChat({ type: 'char', id: index, avatar: entry.avatar, name: entry.chatName });
            } else if (entry.groupId) {
                await switchToTargetChat({ type: 'group', id: entry.groupId, name: entry.chatName });
            } else throw new Error('캐릭터를 확인할 수 없는 이전 기록입니다. 백업 후 원하는 캐릭터에서 가져와 주세요.');
        }
        if (getCurrentOwnerKey() !== key) throw new Error('캐릭터가 변경되어 RP 열기를 중단했습니다.');
        sim.currentIndex = responseIndex;
        openPopupToSim(sim.id);
        document.getElementById('sim-rp-input')?.focus();
    } catch (error) { toastr.error(error.message, '시뮬 RP'); }
}

/**
 * 지금 펼쳐 놓은 방의 시뮬 본문. 목록 → 상세를 오갈 때 매번 다시 읽지 않으려고 붙들어 둔다.
 * 방을 벗어나면 버린다 (설정에는 절대 안 들어간다).
 */
let viewSims = [];
let viewSimsKey = null;

function releaseViewSims() {
    viewSims = [];
    viewSimsKey = null;
}

function renderLoading(message) {
    const container = document.getElementById('sim-content');
    if (container) {
        container.innerHTML = `
            <div class="sim-empty">
                <i class="fa-solid fa-spinner fa-spin" style="font-size:28px; margin-bottom:12px; opacity:0.5;"></i>
                <br>${escapeHtml(message)}
            </div>`;
    }
    const footer = document.getElementById('sim-footer');
    if (footer) { footer.innerHTML = ''; footer.classList.add('hidden'); }
}

function withBusyButton(id, label, fn) {
    const btn = document.getElementById(id);
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${label}`;
    }
    return fn();
}

/**
 * 스캔 한 번 돌리고 결과를 알린다. 모아보기의 새로고침 버튼과 설정 패널의 첫 진입이
 * 같은 문구를 써야 해서 여기 모아 둔다.
 * 일부 채팅을 못 읽었으면 그 사실을 알린다 — 조용히 넘기면 방이 비어 보이는 이유를 알 수 없다.
 */
export async function rescanWithFeedback() {
    const { total, complete } = await scanAllChatsForSimulations();
    if (typeof toastr === 'undefined') return;

    if (total < 0) {
        toastr.error('스캔에 실패했습니다.', '시뮬 매니저');
    } else if (complete) {
        toastr.info(`${total}개의 시뮬레이션을 캐릭터별로 보관하고 있습니다.`, '시뮬 매니저');
    } else {
        toastr.warning(`${total}개를 찾았지만 일부 채팅을 읽지 못했습니다. 새로고침으로 다시 시도해 주세요.`, '시뮬 매니저');
    }
}

// ============================================
// 1단계: 채팅방 목록
// ============================================
export function renderGlobalListView() {
    const container = document.getElementById('sim-content');
    if (!container) return;
    maybeResetContentScroll('globalList');
    releaseViewSims();

    const index = getGlobalIndex();
    // 각 방의 가장 최근 시뮬 시각 기준 최신순
    const chatKeys = Object.keys(index)
        .filter(k => (index[k]?.count || 0) > 0)
        .sort((a, b) => (index[b]?.lastAt || 0) - (index[a]?.lastAt || 0));

    let html = `<div class="sim-global-list-view">`;
    html += `<div class="sim-global-title">
        <span><i class="fa-solid fa-layer-group"></i> 전체 시뮬레이션 모아보기</span>
        <span class="sim-global-actions">
            <button class="sim-btn sim-btn-sm" id="sim-global-export" title="전체 시뮬을 캐릭터별 JSON 으로 나눠 zip 백업"><i class="fa-solid fa-download"></i> 백업</button>
            <button class="sim-btn sim-btn-sm" id="sim-global-cleanup" title="이전 채팅 기록 다시 확인"><i class="fa-solid fa-broom"></i> 정리</button>
            <button class="sim-btn sim-btn-sm" id="sim-global-rescan" title="다시 스캔"><i class="fa-solid fa-arrows-rotate"></i> 새로고침</button>
        </span>
    </div>`;

    html += simulationBrowseHTML('sim-global', S.globalSimulationFilter, '전체 검색 (캐릭터·제목·요청·답변·RP)');
    html += '<div class="sim-global-owners" id="sim-global-owners">';
    if (chatKeys.length === 0) {
        html += `<div class="sim-empty"><i class="fa-solid fa-inbox" style="font-size:32px; margin-bottom:12px; opacity:0.3;"></i><br>저장된 시뮬레이션이 없습니다.</div>`;
    } else {
        for (const key of chatKeys) {
            const data = index[key];
            html += `
            <div class="sim-global-chat-item" data-chat-key="${escapeHtml(key)}">
                <div class="sim-global-chat-name">
                    ${avatarMarkup(data)} <span>${escapeHtml(data.chatName || key)}<small class="sim-character-id">${escapeHtml(key.slice(0, 8))}</small></span>
                </div>
                <div class="sim-global-chat-meta">
                    <span class="sim-global-chat-count">${data.count}개</span>
                    <i class="fa-solid fa-chevron-right"></i>
                </div>
            </div>`;
        }
    }
    html += `</div></div>`;
    container.innerHTML = html;
    bindAvatarFallback(container);
    const entries = chatKeys.flatMap(key => simulationEntries(key, getArchivedSimulations(key), index[key].chatName));
    entries.sort((a, b) => (b.sim.createdAt || 0) - (a.sim.createdAt || 0));
    bindSimulationBrowser({ container, prefix: 'sim-global', entries, state: S.globalSimulationFilter, showAll: false,
        onFilter: active => { document.getElementById('sim-global-owners').hidden = active; },
        onOpen: ({ sim, ownerKey }) => {
            S.globalViewChatKey = ownerKey;
            S.globalViewSimId = sim.id;
            S.globalViewSimIndex = 0;
            viewSims = getArchivedSimulations(ownerKey);
            viewSimsKey = ownerKey;
            S.currentView = 'globalDetail';
            renderGlobalDetailView();
        },
    });


    const footer = document.getElementById('sim-footer');
    if (footer) { footer.innerHTML = ''; footer.classList.add('hidden'); }

    // 새로고침 버튼
    document.getElementById('sim-global-rescan')?.addEventListener('click', () =>
        withBusyButton('sim-global-rescan', '스캔 중...', async () => {
            await rescanWithFeedback();
            renderGlobalListView();
        }));

    // 백업(내보내기) 버튼
    document.getElementById('sim-global-export')?.addEventListener('click', () =>
        withBusyButton('sim-global-export', '백업 중...', async () => {
            const count = await exportSimBackup();
            if (typeof toastr !== 'undefined') {
                if (count >= 0) toastr.success(`${count}개 시뮬을 백업 파일로 내보냈습니다.`, '시뮬 매니저');
                else toastr.error('백업에 실패했습니다.', '시뮬 매니저');
            }
            renderGlobalListView();
        }));

    // 정리(인덱스 클린업) 버튼
    document.getElementById('sim-global-cleanup')?.addEventListener('click', () =>
        withBusyButton('sim-global-cleanup', '정리 중...', async () => {
            const { removedEmpty, removedGone, prunedGone } = await cleanupGlobalCache();
            if (typeof toastr !== 'undefined') {
                const total = removedEmpty + removedGone;
                if (total === 0) {
                    toastr.info('기록 확인을 마쳤습니다. 채팅이나 캐릭터가 삭제되어도 보관된 시뮬은 유지됩니다.', '시뮬 매니저');
                } else {
                    let msg = `${total}개 항목 정리됨 (빈 항목 ${removedEmpty}, 삭제된 채팅 ${removedGone})`;
                    if (!prunedGone) msg += ' · 일부 채팅 목록을 못 읽어 유령 항목 정리는 건너뜀';
                    toastr.success(msg, '시뮬 매니저');
                }
            }
            renderGlobalListView();
        }));

    // 채팅방 클릭 → 해당 채팅의 시뮬 목록
    container.querySelectorAll('.sim-global-chat-item').forEach(el => {
        el.addEventListener('click', () => {
            S.globalViewChatKey = el.dataset.chatKey;
            S.currentView = 'globalSimList';
            renderGlobalSimListView();
        });
    });
}

// ============================================
// 2단계: 방별 시뮬 목록 (여기서 본문을 읽어 온다)
// ============================================
export async function renderGlobalSimListView() {
    const container = document.getElementById('sim-content');
    if (!container) return;

    const chatKey = S.globalViewChatKey;
    const entry = getGlobalIndex()[chatKey];
    if (!entry) {
        S.currentView = 'globalList';
        renderGlobalListView();
        return;
    }

    if (viewSimsKey !== chatKey) {
        renderLoading(`${entry.chatName || chatKey} 불러오는 중...`);
        const sims = await loadSimsForChat(chatKey);
        // 로딩 도중 사용자가 다른 데로 갔으면 그 화면을 덮지 않는다.
        if (S.globalViewChatKey !== chatKey || S.currentView !== 'globalSimList') return;
        viewSims = sims;
        viewSimsKey = chatKey;
    }

    maybeResetContentScroll('globalSimList', chatKey);

    let html = `<div class="sim-global-list-view">`;
    html += `<button class="sim-btn" id="sim-back-to-global-list" style="align-self:flex-start;">
        <i class="fa-solid fa-arrow-left"></i> 캐릭터 목록으로
    </button>`;
    html += `<div class="sim-global-chat-badge">
        ${avatarMarkup(entry)} ${escapeHtml(entry.chatName || chatKey)}
    </div>`;

    const filter = S.simulationFilters[chatKey] ||= { query: '', favoritesOnly: false };
    html += simulationBrowseHTML('sim-global-character', filter);
    html += `</div>`;
    container.innerHTML = html;
    bindAvatarFallback(container);

    const footer = document.getElementById('sim-footer');
    if (footer) { footer.innerHTML = ''; footer.classList.add('hidden'); }

    // 뒤로가기
    document.getElementById('sim-back-to-global-list')?.addEventListener('click', () => {
        S.currentView = 'globalList';
        renderGlobalListView();
    });

    bindSimulationBrowser({ container, prefix: 'sim-global-character', entries: simulationEntries(chatKey, viewSims), state: filter,
        onOpen: ({ sim }) => {
            S.globalViewSimId = sim.id;
            S.globalViewSimIndex = 0;
            S.currentView = 'globalDetail';
            renderGlobalDetailView();
        },
    });
}

// ============================================
// 3단계: 시뮬 상세 (읽기 전용)
// ============================================
export function renderGlobalDetailView() {
    const container = document.getElementById('sim-content');
    if (!container) return;

    const chatKey = S.globalViewChatKey;
    const entry = getGlobalIndex()[chatKey];
    if (!entry || viewSimsKey !== chatKey) {
        S.currentView = 'globalList';
        renderGlobalListView();
        return;
    }

    const sim = viewSims.find(s => s.id === S.globalViewSimId);
    if (!sim) {
        S.currentView = 'globalSimList';
        renderGlobalSimListView();
        return;
    }
    maybeResetContentScroll('globalDetail', sim.id);

    const responseCount = sim.responses ? sim.responses.length : 0;
    const currentIdx = S.globalViewSimIndex || 0;

    const html = `
    <div class="sim-detail-view">
        <button class="sim-btn" id="sim-back-to-global-simlist" style="align-self:flex-start;">
            <i class="fa-solid fa-arrow-left"></i> 시뮬 목록으로
        </button>

        <div class="sim-global-chat-badge">
            ${avatarMarkup(entry)} ${escapeHtml(entry.chatName || chatKey)}
        </div>

        <div class="sim-detail-prompt-box">
            <details class="sim-prompt-toggle">
                <summary class="sim-detail-prompt-header">
                    <div class="sim-detail-prompt-label"><i class="fa-solid fa-chevron-right sim-prompt-arrow"></i> 시뮬 요청</div>
                </summary>
                <div class="sim-detail-prompt-text">${escapeHtml(normalizePromptText(sim.promptText))}</div>
            </details>
        </div>

        <div class="sim-response-area">
            <div class="sim-response-header">
                <span style="font-size:12px; font-weight:600; color:var(--SmartThemeQuoteColor, #7c83ff);">응답</span>
                ${responseCount > 0 ? `
                <div class="sim-response-nav">
                    <button id="sim-gv-prev" ${currentIdx <= 0 ? 'disabled' : ''}><i class="fa-solid fa-chevron-left"></i></button>
                    <span class="sim-response-counter">${currentIdx + 1} / ${responseCount}</span>
                    <button id="sim-gv-next" ${currentIdx >= responseCount - 1 ? 'disabled' : ''}><i class="fa-solid fa-chevron-right"></i></button>
                </div>
                ` : ''}
            </div>
            ${renderAnchorRow(sim, currentIdx)}
            <div class="sim-response-text mes_text ${responseCount === 0 ? 'loading' : ''}" id="sim-gv-response-display">
                ${responseCount === 0 ? '응답 없음' : renderResponseParts(sim, currentIdx, null, true)}
            </div>
        </div>

        <div class="sim-readonly-note">
            <button class="sim-btn sim-btn-primary" id="sim-global-open-rp"><i class="fa-solid fa-comments"></i> 이 시뮬에서 RP 하기</button>
            <p>해당 캐릭터를 열어 RP 입력창으로 이동합니다. 시뮬 대화는 본편과 별도로 저장됩니다.</p>
        </div>
    </div>`;

    container.innerHTML = html;
    bindAvatarFallback(container);

    const footer = document.getElementById('sim-footer');
    if (footer) { footer.innerHTML = ''; footer.classList.add('hidden'); }

    document.getElementById('sim-global-open-rp')?.addEventListener('click', () => openForRp(chatKey, sim, currentIdx));

    // 이벤트
    document.getElementById('sim-back-to-global-simlist')?.addEventListener('click', () => {
        S.currentView = 'globalSimList';
        renderGlobalSimListView();
    });

    document.getElementById('sim-gv-prev')?.addEventListener('click', () => {
        if (S.globalViewSimIndex > 0) {
            S.globalViewSimIndex--;
            renderGlobalDetailView();
        }
    });

    document.getElementById('sim-gv-next')?.addEventListener('click', () => {
        if (S.globalViewSimIndex < responseCount - 1) {
            S.globalViewSimIndex++;
            renderGlobalDetailView();
        }
    });

    // 읽기 전용 — 복사와, 이미 저장돼 있는 번역문 보기만.
    document.getElementById('sim-gv-response-display')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        const partIdx = parseInt(btn.dataset.part, 10);

        switch (btn.dataset.action) {
            case 'part-copy':
                copyTextToClipboard(getPartText(sim, currentIdx, partIdx));
                break;
            case 'part-view-translation':
                // 저장된 번역문 ↔ 원문 전환. 새로 번역하지는 않는다.
                S.showTranslated = !S.showTranslated;
                renderGlobalDetailView();
                break;
        }
    });
}
