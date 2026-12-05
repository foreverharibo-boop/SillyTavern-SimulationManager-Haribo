import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { loadModule } from './harness.js';

test('completion identity is captured before chat changes; repeated delivery cannot duplicate it', async () => {
    const ctx = { characterId: 0, name2: 'Alex', characters: [{ name: 'Alex', avatar: 'Alex.png' }, { name: 'Blake', avatar: 'Blake.png' }] };
    const notices = [];
    const { module } = await loadModule('completion-events.js', ['completion-events.js'], {
        'extensions.js': { getContext: () => ctx }, 'utils.js': { uuidv4: () => 'unique-1' },
    }, { window: { dispatchEvent: event => notices.push(event) }, CustomEvent: class { constructor(type, { detail }) { this.type = type; this.detail = detail; } } });
    const deliver = module.createCompletionNotice('multi-send');
    ctx.characterId = 1; ctx.name2 = 'Blake';
    deliver(); deliver();
    assert.equal(notices.length, 1);
    assert.equal(notices[0].type, 'simulation-manager:response-completed');
    assert.equal(notices[0].detail.name, 'Alex');
    assert.equal(notices[0].detail.avatar, 'Alex.png');
});

for (const failed of [false, true]) test(`multi-send only emits for successfully stored rooms (save failure: ${failed})`, async () => {
    const events = new EventEmitter(), S = {}, notices = [], saves = [];
    const ctx = { characterId: 0, chatId: 'room', name2: 'Alex', characters: [{ name: 'Alex', avatar: 'Alex.png' }, { name: 'Blake', avatar: 'Blake.png' }] };
    ctx.selectCharacterById = async id => { ctx.characterId = id; ctx.name2 = ctx.characters[id].name; events.emit('chat'); };
    const rooms = [[], []];
    let uuid = 0;
    const { module } = await loadModule('multiSend.js', ['multiSend.js', 'completion-events.js'], {
        'extensions.js': { getContext: () => ctx },
        'script.js': { eventSource: events, event_types: { CHAT_CHANGED: 'chat' }, chat: [], substituteParams: x => x },
        'utils.js': { uuidv4: () => `run-${++uuid}`, sleep: async () => {}, applySwap: x => x },
        'state.js': { S },
        'store.js': { getSimulations: () => rooms[ctx.characterId], saveSimulationsVerified: async () => {
            if (failed && ctx.characterId === 1) throw new Error('disk failure');
            saves.push(ctx.characterId);
        } },
        'generation.js': { runSimGeneration: async () => 'Private generated text', withGenerationPreset: (_a, _b, fn) => fn(), withSimIntercept: (_meta, fn) => fn() },
        'responseData.js': { makeChatAnchor: () => ({}), setResponseAnchor() {} },
    }, {
        document: { body: { insertAdjacentHTML() {} }, getElementById: () => null },
        window: { dispatchEvent: e => notices.push(e.detail) },
        CustomEvent: class { constructor(type, { detail }) { this.detail = detail; } },
        toastr: { success() {}, warning() {}, info() {}, error() {} }, console: { ...console, error() {} },
    });
    await module.handleMultiSendSimulation(ctx.characters.map((card, id) => ({ type: 'char', id, ...card, chatId: 'room' })), { rawPrompt: 'Request', noSavePrompt: true });
    assert.deepEqual(saves, failed ? [0] : [0, 1]);
    assert.deepEqual(notices.map(x => x.name), failed ? ['Alex'] : ['Alex', 'Blake']);
    assert.ok(notices.every(x => x.operation === 'multi-send'));
    assert.ok(!JSON.stringify(notices).includes('Private generated text'));
});
