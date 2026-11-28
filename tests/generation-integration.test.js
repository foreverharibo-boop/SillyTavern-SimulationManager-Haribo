import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { loadModule } from './harness.js';

async function setup() {
    const sim = { id: 'sim-1', promptText: 'Independent scene', responses: ['The scene begins.'], injectPosition: 'bottom' };
    const chat = [{ name: 'Dana', is_user: true, mes: 'Main story stays here.' }];
    const S = { rpDrafts: { '["sim-1",0]': 'Hello' }, currentView: 'detail', currentSimId: sim.id };
    const events = new EventEmitter();
    let failRequest = false, failSave = false, switchChat = false, prompt = '', saved = 0;
    const errors = [];
    const { module: generation } = await loadModule('generation.js', ['generation.js', 'rp-data.js', 'responseData.js', 'constants.js'], {
        'extensions.js': { getContext: () => ({ name1: 'Dana', name2: 'Alex' }) },
        'script.js': {
            chat, main_api: 'openai', isGenerating: () => false,
            substituteParams: text => text.replaceAll('{{char}}', 'Alex').replaceAll('{{user}}', 'Dana'),
            eventSource: events, event_types: { CHAT_CHANGED: 'chat', CHAT_COMPLETION_PROMPT_READY: 'ready' },
            extension_prompt_types: { IN_PROMPT: 0, IN_CHAT: 1 }, extension_prompt_roles: { SYSTEM: 0 },
            generateQuietPrompt: async args => {
                prompt = args.quietPrompt;
                if (switchChat) events.emit('chat');
                if (failRequest) throw new Error('test request failure');
                return 'Character answer';
            },
        },
        'utils.js': { normalizeSimPosition: p => p, applySwap: t => t, getSimAliases: () => ({}) },
        'store.js': { getEffectivePromptText: s => s.promptText, getSimulations: () => [sim], getCurrentChatKey: () => 'room', saveSimulationsVerified: async () => {
            if (failSave) { S.unsavedChatKey = 'room'; throw new Error('test disk failure'); }
            saved++;
        } },
        'preset.js': { withSimulationPreset: async (_a, _b, fn) => fn() },
        'promptPreview.js': { withPromptIntercept: async (_meta, fn) => fn() },
        'state.js': { S },
    }, {
        document: { getElementById: () => null, querySelectorAll: () => [] },
        toastr: { warning() {}, success() {}, info() {}, error: text => errors.push(text) },
        console: { ...console, error() {} },
    });
    return { generation, sim, S, chat, errors, prompt: () => prompt, saved: () => saved,
        failRequest: () => { failRequest = true; }, failSave: () => { failSave = true; }, switchChat: () => { switchChat = true; } };
}
test('RP submits in-character directive, saves paired turn, leaves main chat unchanged', async () => {
    const h = await setup();
    const before = JSON.stringify(h.chat);
    await h.generation.handleContinueSimulation(h.sim, 0, '', { rpInput: 'Hello' });
    assert.match(h.prompt(), /Respond to the latest user's in-character/);
    assert.match(h.prompt(), /<latest_user_turn name="Dana">\nHello/);
    assert.doesNotMatch(h.prompt(), /NOT a regular roleplay turn/);
    assert.equal(h.sim.rpInputs['0'][0].text, 'Hello');
    assert.equal(h.saved(), 1);
    assert.equal(JSON.stringify(h.chat), before);
    assert.equal(Object.keys(h.S.rpDrafts).length, 0);
});
test('failed RP request preserves draft and inserts no half turn', async () => {
    const h = await setup(); h.failRequest();
    await h.generation.handleContinueSimulation(h.sim, 0, '', { rpInput: 'Hello' });
    assert.equal(h.S.rpDrafts['["sim-1",0]'], 'Hello');
    assert.equal(h.sim.continuations, undefined);
    assert.equal(h.saved(), 0);
});
test('failed save preserves completed RP for save retry without generating twice', async () => {
    const h = await setup(); h.failSave();
    await h.generation.handleContinueSimulation(h.sim, 0, '', { rpInput: 'Hello' });
    assert.equal(h.sim.continuations['0'].length, 1);
    assert.equal(h.sim.rpInputs['0'][0].text, 'Hello');
    assert.equal(h.S.unsavedChatKey, 'room');
    assert.match(h.errors[0], /저장 재시도/);
});
test('chat switch during generation cancels without saving to another character', async () => {
    const h = await setup(); h.switchChat();
    await h.generation.handleContinueSimulation(h.sim, 0, '', { rpInput: 'Hello' });
    assert.equal(h.sim.continuations, undefined);
    assert.equal(h.saved(), 0);
});
