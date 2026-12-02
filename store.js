/** Character UUID archive; old chat metadata remains an untouched recovery copy. */
import { extension_settings, getContext } from '../../../extensions.js';
import { chat_metadata, saveSettingsDebounced, getRequestHeaders } from '../../../../script.js';
import { uuidv4 } from '../../../utils.js';
import { EXTENSION_NAME, DEBUG_PREFIX } from './constants.js';
import { ensureSettings } from './config.js';
import { applySwap, getSimAliases } from './utils.js';
import { S } from './state.js';
import { jsonFileTransport } from './json-data-store.js';
import { emptyArchive, validateArchive, ensureOwner, migrateSource, createArchiveWriter } from './character-archive.js';

let archive;
let scanning;
const transport = jsonFileTransport('sim-manager-character-archive-v1.json', getRequestHeaders);
let writeArchive;
let saveRevision = 0;

export async function initSimulationStorage() {
    ensureSettings();
    const saved = await transport.read();
    const settings = extension_settings[EXTENSION_NAME];
    if (!saved && settings.characterArchiveVersion) throw new Error('캐릭터 시뮬 파일이 없습니다. 백업을 복원해 주세요.');
    writeArchive = createArchiveWriter(transport, saved);
    archive = saved === null ? emptyArchive() : validateArchive(saved);
    settings.globalIndexStale = !settings.characterArchiveScanned;
    getSimulations();
    await persistArchive();
    if (!settings.characterArchiveScanned) {
        const result = await scanAllChatsForSimulations();
        if (!result.complete) toastr.warning('일부 이전 시뮬 기록을 가져오지 못했습니다. 모아보기의 새로고침으로 다시 시도해 주세요.', '시뮬 매니저');
    }
}

async function persistArchive() {
    if (!archive) throw new Error('시뮬 저장소가 아직 준비되지 않았습니다.');
    await writeArchive(archive);
    extension_settings[EXTENSION_NAME].characterArchiveVersion = 1;
    saveSettingsDebounced();
}

function ownerForCharacter(char) {
    return char?.avatar ? ensureOwner(archive, `character:${char.avatar}`, {
        chatName: char.name, avatar: char.avatar, kind: 'character',
    }, uuidv4) : null;
}
function ownerForGroup(group) {
    return group ? ensureOwner(archive, `group:${group.id}`, {
        chatName: group.name || '그룹 채팅', groupId: String(group.id), kind: 'group',
    }, uuidv4) : null;
}
function currentOwner() {
    if (!archive) throw new Error('시뮬 저장소가 아직 준비되지 않았습니다.');
    const context = getContext();
    if (context.groupId != null) return ownerForGroup((context.groups || []).find(g => String(g.id) === String(context.groupId)));
    return ownerForCharacter((context.characters || [])[context.characterId]);
}
export function getCurrentOwnerKey() { return currentOwner()?.id || null; }

// This remains a CHAT identity: changing rooms must still cancel in-flight generation.
export function getCurrentChatKey() {
    const c = getContext();
    if (c.groupId != null) {
        const group = (c.groups || []).find(g => String(g.id) === String(c.groupId));
        return JSON.stringify(['group', String(c.groupId), group?.chat_id || c.chatId || '']);
    }
    const char = (c.characters || [])[c.characterId];
    return char?.avatar ? JSON.stringify(['character', char.avatar, char.chat || c.chatId || '']) : null;
}
export function getCurrentChatDisplayName() { return currentOwner()?.chatName || '캐릭터'; }
export function getSimulations() {
    const owner = currentOwner();
    if (!owner) return [];
    const sourceKey = getCurrentChatKey();
    const legacy = chat_metadata?.[EXTENSION_NAME]?.simulations;
    if (Array.isArray(legacy)) {
        const ledgerKey = JSON.stringify([owner.id, sourceKey]);
        if (!archive.migrated[ledgerKey]) {
            migrateSource(archive, owner, sourceKey, legacy, { key: sourceKey, name: getContext().chatId || '' }, uuidv4);
            saveSimulations();
        }
    }
    return owner.simulations;
}

export function saveSimulations() {
    return saveSimulationsVerified().catch(error => {
        console.error(DEBUG_PREFIX, error);
        toastr.error('시뮬 저장 실패: ' + error.message, '시뮬 매니저');
    });
}
export async function saveSimulationsVerified() {
    const revision = ++saveRevision;
    S.unsavedChatKey = getCurrentChatKey();
    await persistArchive();
    if (saveRevision === revision) S.unsavedChatKey = null;
}
export function syncToGlobal() { getSimulations(); }
export function clearSimCache() { /* Archive is the live editing model. */ }
export function getGlobalIndex() {
    const index = {};
    for (const [key, owner] of Object.entries(archive.owners)) {
        if (!owner.simulations.length) continue;
        index[key] = {
            chatName: owner.chatName, avatar: owner.avatar, groupId: owner.groupId, kind: owner.kind,
            count: owner.simulations.length,
            lastAt: owner.simulations.reduce((latest, sim) => Math.max(latest, Number(sim.createdAt) || 0), 0),
        };
    }
    return index;
}
export function getArchivedSimulations(key) { return archive?.owners[key]?.simulations || []; }
export async function loadSimsForChat(key) { return getArchivedSimulations(key); }

const favoriteWrites = new Map();
let favoriteQueue = Promise.resolve();
export async function setSimulationFavorite(ownerKey, simId, favorite) {
    const key = JSON.stringify([ownerKey, simId]);
    if (favoriteWrites.has(key)) return favoriteWrites.get(key);
    const pending = favoriteQueue.then(async () => {
        const sim = getArchivedSimulations(ownerKey).find(item => item.id === simId);
        if (!sim) throw new Error('찜할 시뮬레이션을 찾지 못했습니다. 목록을 다시 열어 주세요.');
        const hadFavorite = Object.hasOwn(sim, 'favorite');
        const before = sim.favorite;
        sim.favorite = !!favorite;
        try {
            await persistArchive();
        } catch (error) {
            if (hadFavorite) sim.favorite = before;
            else delete sim.favorite;
            throw error;
        }
    }).finally(() => favoriteWrites.delete(key));
    favoriteQueue = pending.catch(() => {});
    favoriteWrites.set(key, pending);
    return pending;
}

export function scanAllChatsForSimulations() {
    if (!scanning) scanning = scanLegacyChats().finally(() => { scanning = null; });
    return scanning;
}
async function scanLegacyChats() {
    const context = getContext();
    let complete = true;
    const post = async (url, body) => {
        const response = await fetch(url, { method: 'POST', headers: getRequestHeaders(), cache: 'no-store', body: JSON.stringify(body) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
    };
    getSimulations();
    for (const char of context.characters || []) {
        if (!char?.avatar) continue;
        const owner = ownerForCharacter(char);
        try {
            const data = await post('/api/characters/chats', { avatar_url: char.avatar, metadata: true });
            const infos = Array.isArray(data) ? data : Object.values(data || {});
            for (const info of infos) {
                const fileName = String(info?.file_name || '').replace(/\.jsonl$/, '');
                if (!fileName) continue;
                const key = JSON.stringify(['character', char.avatar, fileName]);
                if (archive.migrated[JSON.stringify([owner.id, key])]) continue;
                try {
                    let metadata = info.chat_metadata;
                    if (!metadata) {
                        const messages = await post('/api/chats/get', { ch_name: char.name, file_name: fileName, avatar_url: char.avatar });
                        metadata = messages?.[0]?.chat_metadata;
                        if (!metadata) throw new Error('채팅 헤더 없음');
                    }
                    migrateSource(archive, owner, key, metadata[EXTENSION_NAME]?.simulations || [], { key, name: fileName }, uuidv4);
                } catch (error) { complete = false; console.warn(DEBUG_PREFIX, 'Legacy chat read failed', error); }
            }
        } catch (error) { complete = false; console.warn(DEBUG_PREFIX, 'Character scan failed', error); }
    }
    for (const group of context.groups || []) {
        const owner = ownerForGroup(group);
        for (const chatId of group.chats || (group.chat_id ? [group.chat_id] : [])) {
            const key = JSON.stringify(['group', String(group.id), String(chatId)]);
            if (archive.migrated[JSON.stringify([owner.id, key])]) continue;
            try {
                const messages = await post('/api/chats/group/get', { id: String(chatId) });
                const metadata = messages?.[0]?.chat_metadata;
                if (!metadata) throw new Error('그룹 채팅 헤더 없음');
                migrateSource(archive, owner, key, metadata[EXTENSION_NAME]?.simulations || [], { key, name: String(chatId) }, uuidv4);
            } catch (error) { complete = false; console.warn(DEBUG_PREFIX, 'Group scan failed', error); }
        }
    }
    // Older settings-only copies may contain unique edits. Never guess identity from names.
    const settings = extension_settings[EXTENSION_NAME];
    for (const [key, room] of Object.entries(settings.globalSimulations || {})) {
        if (!Array.isArray(room?.simulations) || !room.simulations.length) continue;
        const source = settings.globalIndex?.[key];
        let owner;
        if (source?.avatar) owner = ownerForCharacter({ avatar: source.avatar, name: source.chName || room.chatName });
        else if (source?.groupId) owner = ownerForGroup({ id: source.groupId, name: room.chatName });
        else owner = ensureOwner(archive, `legacy:${key}`, { kind: 'legacy', chatName: `${room.chatName || key} (이전 기록)` }, uuidv4);
        migrateSource(archive, owner, `legacy:${key}`, room.simulations, { key, name: room.chatName || key }, uuidv4);
    }
    try {
        await persistArchive();
        settings.characterArchiveScanned = complete;
        settings.globalIndexStale = !complete;
        saveSettingsDebounced();
        return { total: Object.values(getGlobalIndex()).reduce((n, e) => n + e.count, 0), complete };
    } catch (error) {
        console.error(DEBUG_PREFIX, error);
        return { total: -1, complete: false };
    }
}
export async function cleanupGlobalCache() {
    // Deleted chats/cards do not delete the independently stored simulations.
    const scan = await scanAllChatsForSimulations();
    return { removedEmpty: 0, removedGone: 0, prunedGone: scan.complete };
}

export function getEffectivePromptText(sim) {
    return applySwap(sim?.promptText || '', !!sim?.swapCharUser, !!sim?.swapPronouns, getSimAliases(sim));
}

/**
 * 시뮬 목록/상세에 표시할 제목.
 * 사용자가 직접 지정한 customTitle 이 최우선 (프롬프트 자동 동기화로 덮이지 않음).
 */
export function getSimDisplayTitle(sim) {
    if (sim?.customTitle && sim.customTitle.trim()) return sim.customTitle.trim();
    if (sim?.promptName) return sim.promptName;
    const pt = sim?.promptText || '';
    if (!pt) return '(제목 없음)';
    return pt.length > 80 ? pt.slice(0, 80) + '...' : pt;
}

export async function exportSimBackup() {
    try {
        const scan = await scanAllChatsForSimulations();
        if (!scan.complete || scan.total < 0) throw new Error('일부 채팅을 읽지 못해 백업을 중단했습니다.');
        const { files, simCount } = await buildBackupPayload();
        if (simCount === 0) throw new Error('백업할 시뮬이 없습니다.');

        const JSZip = await loadJSZip();
        const zip = new JSZip();
        for (const [name, json] of files) zip.file(name, json);
        const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
        downloadBlob(`sim-manager-backup_${fileStamp()}.zip`, blob);
        return simCount;
    } catch (e) {
        console.error(DEBUG_PREFIX, 'Export failed:', e);
        toastr.error(e.message, '백업 실패');
        return -1;
    } finally {
        clearSimCache();
    }
}

/**
 * zip 에 넣을 방별 파일 목록. 읽지 못한 방이 있으면 조용히 빼지 않고 throw 한다.
 * @returns {Promise<{files: Map<string, string>, simCount: number}>}
 */
async function buildBackupPayload() {
    const files = new Map();
    const usedNames = new Set();
    const exportedAt = new Date().toISOString();
    let simCount = 0;

    for (const [key, entry] of Object.entries(getGlobalIndex())) {
        const sims = await loadSimsForChat(key);
        if (!sims.length) continue;
        const chatName = entry.chatName || key;
        files.set(uniqueName(usedNames, safeFileName(chatName)) + '.json',
            JSON.stringify(buildRoomPayload(key, chatName, sims, exportedAt), null, 2));
        simCount += sims.length;

    }
    return { files, simCount };
}

/** 방 하나짜리 백업 본문. 1.5.0 이전 전체 백업과 같은 모양(globalSimulations)이라 서로 호환된다. */
function buildRoomPayload(key, chatName, sims, exportedAt = new Date().toISOString()) {
    return {
        type: 'sim-manager-backup',
        version: 1,
        exportedAt,
        chatCount: 1,
        simCount: sims.length,
        globalSimulations: { [key]: { chatName, simulations: sims } },
    };
}

async function loadJSZip() {
    if (!('JSZip' in window)) await import('../../../../lib/jszip.min.js');
    if (!window.JSZip) throw new Error('zip 라이브러리를 불러오지 못했습니다.');
    return window.JSZip;
}

function uniqueName(used, base) {
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base}_${i}`;
    used.add(name);
    return name;
}

// ============================================
// 방 단위 백업 · 가져오기 · 전체 삭제 (현재 채팅만)
// ============================================

/** 현재 방 시뮬만 JSON 으로 내려받는다. */
export function exportCurrentChatBackup() {
    const key = getCurrentOwnerKey();
    const sims = getSimulations();
    if (!key || sims.length === 0) return 0;
    const chatName = getCurrentChatDisplayName();
    const payload = buildRoomPayload(key, chatName, sims);
    downloadBlob(`sim-manager-backup_${safeFileName(chatName)}_${fileStamp()}.json`,
        new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    return sims.length;
}

/**
 * 백업 파일(.json 또는 .zip)에서 방 목록을 꺼낸다.
 * @param {File|Blob} file
 * @returns {Promise<Array<{key: string, chatName: string, simulations: Array}>>}
 */
export async function readBackupFile(file) {
    const name = String(file?.name || '').toLowerCase();
    const isZip = name.endsWith('.zip') || file?.type === 'application/zip' || file?.type === 'application/x-zip-compressed';
    if (!isZip) return parseBackupRooms(JSON.parse(await file.text()));

    const JSZip = await loadJSZip();
    const zip = await JSZip.loadAsync(file);
    const rooms = [];
    for (const entry of Object.values(zip.files)) {
        if (entry.dir || !entry.name.toLowerCase().endsWith('.json')) continue;
        try {
            rooms.push(...parseBackupRooms(JSON.parse(await entry.async('string'))));
        } catch (e) {
            console.warn(DEBUG_PREFIX, 'Skipped zip entry:', entry.name, e);
        }
    }
    if (!rooms.length) throw new Error('zip 안에 시뮬 백업 파일이 없습니다.');
    return rooms;
}

/**
 * 백업 JSON 에서 방 목록을 꺼낸다. 전체 백업·방 백업·시뮬 배열 모두 받는다.
 * @returns {Array<{key: string, chatName: string, simulations: Array}>}
 */
export function parseBackupRooms(data) {
    if (Array.isArray(data)) {
        return [{ key: '', chatName: '시뮬 목록', simulations: data.filter(isValidSim) }];
    }
    const rooms = data?.globalSimulations;
    if (!rooms || typeof rooms !== 'object') throw new Error('시뮬 매니저 백업 파일이 아닙니다.');
    return Object.entries(rooms)
        .map(([key, room]) => ({
            key,
            chatName: room?.chatName || key,
            simulations: (Array.isArray(room?.simulations) ? room.simulations : []).filter(isValidSim),
        }))
        .filter(r => r.simulations.length > 0);
}

function isValidSim(sim) {
    return !!sim && typeof sim === 'object' && typeof sim.id === 'string'
        && typeof sim.promptText === 'string' && Array.isArray(sim.responses);
}

/**
 * 시뮬 목록을 현재 방에 합친다. id 가 같은 건 건너뛴다.
 * @returns {Promise<{added: number, skipped: number}>}
 */
export async function importSimsIntoCurrentChat(incoming) {
    const sims = getSimulations();
    const before = sims.slice();
    const have = new Set(sims.map(s => s.id));
    let added = 0, skipped = 0;
    for (const sim of incoming) {
        if (have.has(sim.id)) { skipped++; continue; }
        sims.push(structuredClone(sim));
        have.add(sim.id);
        added++;
    }
    if (added === 0) return { added, skipped };
    sims.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    try {
        await saveSimulationsVerified();
    } catch (e) {
        sims.splice(0, sims.length, ...before);
        throw e;
    }
    return { added, skipped };
}

/** 현재 방 시뮬을 모두 지운다. 저장 확인이 안 되면 되돌린다. */
export async function deleteAllSimsInCurrentChat() {
    const sims = getSimulations();
    const before = sims.slice();
    const count = before.length;
    if (count === 0) return 0;
    sims.length = 0;
    try {
        await saveSimulationsVerified();
    } catch (e) {
        sims.push(...before);
        throw e;
    }
    return count;
}

function downloadBlob(name, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

function safeFileName(name) {
    return String(name || 'chat').replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 40) || 'chat';
}


function fileStamp() { return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19); }
