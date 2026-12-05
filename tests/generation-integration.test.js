import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { loadModule } from './harness.js';

async function setup(language = 'default') {
    const sim = { id: 'sim-1', promptText: 'Independent scene', responses: ['The scene begins.'], injectPosition: 'bottom' };
    const chat = [{ name: 'Dana', is_user: true, mes: 'Main story stays here.' }];
    const S = { createDrafts: {}, rpDrafts: { '["sim-1",0]': 'Hello' }, currentView: 'detail', currentSimId: sim.id };
    const events = new EventEmitter();
    let failRequest = false, failSave = false, switchChat = false, prompt = '', saved = 0;
    const errors = [], requests = [], notices = [];
    let noticeId = 0;
    const ctx = { name1: 'Dana', name2: 'Alex', characterId: 0, characters: [{name:'Alex',avatar:'Alex.png'}] };
    const prompts = new Map();
    const dialogHandlers = {};
    const overlay = { innerHTML: '', className: '', remove() {}, addEventListener() {}, querySelector: selector => ({addEventListener: (event, fn) => { dialogHandlers[selector+':'+event] = fn; }}) };
    const { module: generation } = await loadModule('generation.js', ['generation.js', 'rp-data.js', 'responseData.js', 'constants.js', 'output-language.js', 'completion-events.js'], {
        'extensions.js': { getContext: () => ctx },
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
        '../../../utils.js': { uuidv4: () => `notice-${++noticeId}` },
        'prompt-storage.js': { getSavedPrompts: () => [], updateSavedPrompts: async () => {} },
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
        window: { dispatchEvent: e => { notices.push(e.detail); } },
        CustomEvent: class { constructor(type, opts) { this.type=type; this.detail=opts.detail; } },
        document: { getElementById: id => id==='sim-part-revision-feedback'?{value:'Make it warmer'}:null, querySelectorAll: () => [], createElement: () => overlay, body:{appendChild() {}} },
        toastr: { warning() {}, success() {}, info() {}, error: text => errors.push(text) },
        console: { ...console, error() {} },
    });
    return { generation, sim, S, chat, ctx, notices, dialogHandlers, errors, prompts, requests, prompt: () => prompt, saved: () => saved,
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

for (const [operation,options,direction] of [
 ['continue',{},''],['directed-continue',{},'Go outside'],['rp',{rpInput:'Hello'},''],
 ['part-regenerate',{regenerate:true},'']
]) test(`${operation} emits exactly one content-free completion after verified save`,async()=>{
 const h=await setup();
 if(options.regenerate)h.sim.continuations={'0':['Previous continuation']};
 await h.generation.handleContinueSimulation(h.sim,0,direction,options);
 assert.equal(h.saved(),1);assert.equal(h.notices.length,1);
 assert.equal(h.notices[0].operation,operation);
 assert.equal(h.notices[0].name,'Alex');assert.equal(h.notices[0].avatar,'Alex.png');
 assert.ok(!JSON.stringify(h.notices).includes('Character answer'));
});
test('new, slash and unsaved temporary responses notify without depending on popup toasts',async()=>{
 for(const opts of [{ui:true},{ui:false,notify:false},{ui:false,noSave:true}]){
  const h=await setup();
  const result=await h.generation.sendSimulation({rawPrompt:'Test',...opts});
  assert.ok(result);assert.equal(h.notices.length,1);assert.equal(h.notices[0].operation,'new');
  assert.equal(h.saved(),opts.noSave?0:1);
 }
});
test('whole response regeneration emits once after storing its new variant',async()=>{
 const h=await setup();await h.generation.handleRegenerateSimulation(h.sim);
 assert.equal(h.sim.responses.length,2);assert.equal(h.saved(),1);
 assert.equal(h.notices.length,1);assert.equal(h.notices[0].operation,'regenerate');
});
for(const failure of ['failRequest','failSave','switchChat'])test(`${failure} cannot send a successful simulation completion`,async()=>{
 for(const operation of ['new','regenerate','continue']){
  const h=await setup();h[failure]();
  if(operation==='new')await h.generation.sendSimulation({rawPrompt:'Test',ui:false});
  else if(operation==='regenerate')await h.generation.handleRegenerateSimulation(h.sim);
  else await h.generation.handleContinueSimulation(h.sim,0);
  assert.equal(h.notices.length,0);
 }
});

test('part revision only notifies after a successful saved revision',async()=>{
 for(const failure of [null,'failRequest','failSave','switchChat']){
  const h=await setup();if(failure)h[failure]();
  h.generation.showPartRevisionDialog(h.sim,0,0);
  await h.dialogHandlers['#sim-part-revision-send:click']();
  assert.equal(h.notices.length,failure?0:1);
  if(!failure)assert.equal(h.notices[0].operation,'revision');
 }
});
