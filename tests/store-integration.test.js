import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './harness.js';

async function setup(initialDisk = null) {
    let disk = initialDisk;
    let failWrites = false;
    const EXT = 'simulation_manager';
    const settings = { [EXT]: { globalIndex: {}, globalSimulations: {} } };
    const ctx = { characterId: 0, groupId: null, chatId: 'Room1', characters: [
        { name: 'Alex', avatar: 'A.png', chat: 'Room1' }, { name: 'Alex', avatar: 'B.png', chat: 'Room1' },
    ], groups: [] };
    const sim = (id, answer) => ({ id, promptText: 'Scene', responses: [answer], createdAt: 1 });
    const metadata = { [EXT]: { simulations: [sim('s1', 'A1')] } };
    const warnings = [];
    const headers = () => ({ 'Content-Type': 'application/json' });
    const fetch = async (url, options) => {
        if (url.startsWith('/user/files/')) return { status: disk ? 200 : 404, ok: true, json: async () => structuredClone(disk) };
        const body = JSON.parse(options.body);
        if (url === '/api/files/upload') {
            if (failWrites) throw new Error('simulated write failure');
            disk = JSON.parse(Buffer.from(body.data, 'base64').toString()); return { ok: true };
        }
        if (url === '/api/characters/chats') return { ok: true, json: async () => body.avatar_url === 'A.png'
            ? [{ file_name: 'Room1.jsonl', chat_metadata: metadata }, { file_name: 'Room2.jsonl', chat_metadata: { [EXT]: { simulations: [sim('s2', 'A2')] } } }]
            : [{ file_name: 'Room1.jsonl', chat_metadata: { [EXT]: { simulations: [sim('s1', 'B1')] } } }] };
        throw new Error('Unexpected request ' + url);
    };
    let uid = 0;
    const S = {};
    const { module: store } = await loadModule('store.js', ['store.js', 'character-archive.js', 'json-data-store.js'], {
        'extensions.js': { extension_settings: settings, getContext: () => ctx },
        'script.js': { chat_metadata: metadata, getRequestHeaders: headers, saveSettingsDebounced() {} },
        '../../../utils.js': { uuidv4: () => `uuid-${++uid}` },
        'utils.js': { uuidv4: () => `uuid-${++uid}`, applySwap: t => t, getSimAliases: () => ({}) },
        'constants.js': { EXTENSION_NAME: EXT, DEBUG_PREFIX: '[test]' },
        'config.js': { ensureSettings() {} }, 'state.js': { S },
    }, { fetch, toastr: { error: m => warnings.push(m), warning: m => warnings.push(m) } });
    await store.initSimulationStorage();
    return { store, ctx, metadata, disk: () => disk, warnings, settings, S, failWrites: value => { failWrites = value; } };
}
test('real store migrates all rooms by card, keeps namesakes apart and shares edits across chats', async () => {
    const h = await setup();
    assert.equal(h.store.getSimulations().length, 2);
    const owner = h.store.getCurrentOwnerKey();
    const chat = h.store.getCurrentChatKey();
    h.ctx.characters[0].chat = 'Room2'; h.ctx.chatId = 'Room2';
    assert.equal(h.store.getCurrentOwnerKey(), owner);
    assert.notEqual(h.store.getCurrentChatKey(), chat);
    h.store.getSimulations()[0].customTitle = 'Edited';
    await h.store.saveSimulationsVerified();
    h.ctx.characterId = 1;
    assert.equal(h.store.getSimulations().length, 1);
    assert.notEqual(h.store.getCurrentOwnerKey(), owner);
    assert.equal(h.store.getSimulations()[0].responses[0], 'B1');
    assert.equal(h.disk().owners[owner].simulations[0].customTitle, 'Edited');
    assert.equal(h.metadata.simulation_manager.simulations[0].customTitle, undefined);
});
test('deleting all simulations, rescanning and reloading preserves deletion and UUIDs', async () => {
    const h = await setup();
    const owner = h.store.getCurrentOwnerKey();
    await h.store.deleteAllSimsInCurrentChat();
    await h.store.scanAllChatsForSimulations();
    assert.equal(h.store.getSimulations().length, 0);
    const restored = await setup(h.disk());
    assert.equal(restored.store.getCurrentOwnerKey(), owner);
    assert.equal(restored.store.getSimulations().length, 0);
});
test('removing source chats/cards never deletes independent archive entries', async () => {
    const h = await setup();
    const key = h.store.getCurrentOwnerKey();
    h.ctx.characters = []; h.ctx.characterId = null;
    await h.store.cleanupGlobalCache();
    assert.equal((await h.store.loadSimsForChat(key)).length, 2);
});

test('favorites persist by owner even when two characters have the same simulation ID', async () => {
    const h = await setup();
    const ownerA = h.store.getCurrentOwnerKey();
    h.ctx.characterId = 1;
    const ownerB = h.store.getCurrentOwnerKey();
    await h.store.setSimulationFavorite(ownerA, 's1', true);
    assert.equal(h.store.getArchivedSimulations(ownerA)[0].favorite, true);
    assert.equal(h.store.getArchivedSimulations(ownerB)[0].favorite, undefined);
    assert.equal(h.metadata.simulation_manager.simulations[0].favorite, undefined);
    const restored = await setup(h.disk());
    assert.equal(restored.store.getArchivedSimulations(ownerA)[0].favorite, true);
    await restored.store.setSimulationFavorite(ownerA, 's1', false);
    assert.equal(restored.disk().owners[ownerA].simulations[0].favorite, false);
    assert.equal(restored.store.parseBackupRooms([h.disk().owners[ownerA].simulations[0]])[0].simulations[0].favorite, true);
});

test('failed favorite saves roll back their flag and permit a retry', async () => {
    const h = await setup();
    const key = h.store.getCurrentOwnerKey();
    h.failWrites(true);
    await assert.rejects(h.store.setSimulationFavorite(key, 's1', true), /simulated write failure/);
    assert.equal(h.store.getArchivedSimulations(key)[0].favorite, undefined);
    assert.equal(h.disk().owners[key].simulations[0].favorite, undefined);
    h.failWrites(false);
    await h.store.setSimulationFavorite(key, 's1', true);
    assert.equal(h.disk().owners[key].simulations[0].favorite, true);
});
