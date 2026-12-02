import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { loadModule } from './harness.js';

async function setup(language = 'default') {
    const sim = { id: 'sim-1', promptText: 'Independent scene', responses: ['The scene begins.'], injectPosition: 'bottom' };
    const chat = [{ name: 'Dana', is_user: true, mes: 'Main story stays here.' }];
    const S = { rpDrafts: { '["sim-1",0]': 'Hello' }, currentView: 'detail', currentSimId: sim.id };
    const events = new EventEmitter();
    let failRequest = false, failSave = false, switchChat = false, prompt = '', saved = 0;
    const errors = [], requests = [];
    const prompts = new Map();
    const { module: generation } = await loadModule('generation.js', ['generation.js', 'rp-data.js', 'responseData.js', 'constants.js', 'output-language.js'], {
        'extensions.js': { getContext: () => ({ name1: 'Dana', name2: 'Alex' }) },
        'script.js': {
            chat, main_api: 'openai', isGenerating: () => false,
            substituteParams: text => text.replaceAll('{{char}}', 'Alex').replaceAll('{{user}}', 'Dana'),
            eventSource: events, event_types: { CHAT_CHANGED: 'chat', CHAT_COMPLETION_PROMPT_READY: 'ready' },
            extension_prompt_types: { IN_PROMPT: 0, IN_CHAT: 1 }, extension_prompt_roles: { SYSTEM: 0 },
            setExtensionPrompt: (key, text, type, depth, scan, role) => prompts.set(key, { text, type, depth, scan, role }),
            generateQuietPrompt: async args => {
                prompt = args.quietPrompt;
                requests.push({ quietPrompt: prompt, prompts: new Map(prompts) });
                events.emit('ready', {});
                if (switchChat) events.emit('chat');
                if (failRequest) throw new Error('test request failure');
                return 'Character answer';
            },
        },
        'utils.js': { normalizeSimPosition: p => p, applySwap: t => t, getSimAliases: () => ({}) },
        'config.js': { getOutputLanguage: () => language },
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
    return { generation, sim, S, chat, errors, prompts, requests, prompt: () => prompt, saved: () => saved,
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

for (const language of ['ko', 'en']) {
    for (const position of ['depth_0', 'depth_1', 'temp_message', 'bottom']) {
        test(`language ${language} reaches system and final prompt at ${position}, then cleans up`, async () => {
            const h = await setup(language);
            const before = JSON.stringify(h.chat);
            await h.generation.runSimGeneration('Simulation directive', 'Original request', position);
            const request = h.requests[0];
            const instruction = request.prompts.get('sim_manager_output_language');
            assert.match(instruction.text, language === 'ko' ? /Korean \(한국어\)/ : /in English/);
            assert.equal(instruction.type, 1);
            assert.equal(instruction.depth, 0);
            assert.equal(instruction.role, 0);
            assert.ok(request.quietPrompt.endsWith(instruction.text));
            assert.match(instruction.text, /For OUTPUT LANGUAGE ONLY/);
            assert.equal(h.prompts.get('sim_manager_output_language').text, '');
            assert.equal(JSON.stringify(h.chat), before);
            assert.equal(h.requests.length, 1);
        });
    }
}

test('default language leaves the original prompt intact', async () => {
    const h = await setup();
    await h.generation.runSimGeneration('Directive', 'Request', 'bottom');
    assert.equal(h.prompt(), 'Directive\n\nRequest');
    assert.equal(h.requests[0].prompts.has('sim_manager_output_language'), false);
});

test('language instructions and ghost messages are removed after API failure', async () => {
    const h = await setup('ko'); h.failRequest();
    const before = JSON.stringify(h.chat);
    await assert.rejects(h.generation.runSimGeneration('Directive', 'Request', 'temp_message'));
    assert.equal(h.prompts.get('sim_manager_output_language').text, '');
    assert.equal(JSON.stringify(h.chat), before);
});

test('RP uses the selected language; cancelling does not leak it into the main chat', async () => {
    const h = await setup('en'); h.switchChat();
    await h.generation.handleContinueSimulation(h.sim, 0, '', { rpInput: '안녕' });
    assert.match(h.prompt(), /Respond to the latest user's in-character/);
    assert.match(h.prompt(), /in English/);
    assert.equal(h.prompts.get('sim_manager_output_language').text, '');
    assert.equal(h.saved(), 0);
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
