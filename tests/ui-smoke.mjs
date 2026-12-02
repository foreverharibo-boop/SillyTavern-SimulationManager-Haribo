/** Run with the runtime's Playwright installed; no real API calls are made. */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(require.resolve('playwright', { paths: [process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES || '.'] }));
const root = process.cwd();
const real = ['views/detail.js', 'views/global.js', 'views/list.js', 'views/browse.js', 'browse.js', 'utils.js', 'constants.js', 'responseData.js', 'rp-data.js', 'state.js', 'templates.js', 'config.js', 'output-language.js'];
const transformed = new Map(), stubNames = new Map();
for (const file of real) {
    let source = await fs.readFile(file, 'utf8');
    source = source.replace(/import\s*\{([^}]+)\}\s*from\s*(['"])([^'"]+)\2/g, (all, names, _quote, specifier) => {
        const resolved = path.relative(root, path.resolve(root, path.dirname(file), specifier));
        if (real.includes(resolved)) return `import {${names}} from '/real/${resolved}'`;
        const stub = path.basename(resolved);
        const exports = stubNames.get(stub) || new Set();
        names.split(',').map(x => x.trim().split(/\s+as\s+/)[0]).filter(Boolean).forEach(x => exports.add(x));
        stubNames.set(stub, exports);
        return `import {${names}} from '/stub/${stub}'`;
    });
    transformed.set(file, source);
}
const fixture = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css">
<style>body{margin:0;font-family:Arial;background:#222;color:#eee}*{box-sizing:border-box}</style>
<script>
window.sim={id:'s1',promptText:'A quiet cafe scene',responses:['He looks up and smiles.'],currentIndex:0,createdAt:1,continuations:{'0':['Hello, Dana.']},rpInputs:{'0':[{text:'<img src=x onerror=alert(1)> Hi!',name:'Dana'}]}};
window.sim2={id:'s1',promptText:'Another character',responses:['Moonlit harbor'],currentIndex:0,createdAt:2};
window.prompts=[{id:'p1',name:'편지',content:'A letter from {{char}}'},{id:'p2',name:'카페',content:'Coffee with {{user}}'},{id:'p3',name:'<img src=x onerror=alert(1)>',content:'A quiet scene'}];
window.favoriteCalls=[];
window.index={uuidA:{chatName:'Alex',avatar:'A.png',count:1,lastAt:2},uuidB:{chatName:'Alex',avatar:'B.png',count:1,lastAt:1}};
window.toastr={error:console.error,success(){},info(){},warning(){}};
window.calls=[];
window.mocks={
'extensions.js':{extension_settings:{'SillyTavern-SimulationManager':{outputLanguage:'ko'}},getContext:()=>({characters:[],name1:'Dana',name2:'Alex'})},
'script.js':{chat:[]},
'store.js':{getSimDisplayTitle:s=>s.customTitle || s.promptName || s.promptText,getSimulations:()=>[sim],getCurrentChatKey:()=> 'roomA',getCurrentOwnerKey:()=> 'uuidA',getGlobalIndex:()=>index,getArchivedSimulations:key=>key==='uuidA'?[sim]:[sim2],loadSimsForChat:async key=>key==='uuidA'?[sim]:[sim2],setSimulationFavorite:async(key,id,value)=>{favoriteCalls.push([key,id,value]);(key==='uuidA'?sim:sim2).favorite=value;}},
'preset.js':{getCurrentPresetName:()=> 'Default',getAvailablePresetNames:()=>[],getTogglePresetNames:()=>[]},
'prompt-storage.js':{getSavedPrompts:()=>prompts},
'generation.js':{handleSendSimulation:()=>calls.push('send'),handleContinueSimulation:(...args)=>calls.push(args),stopSimGeneration:()=>calls.push('stop')}
};
</script>
<script type="module">import {S} from '/real/state.js';import {buildPopupHTML} from '/real/templates.js';import * as detail from '/real/views/detail.js';import * as global from '/real/views/global.js';import * as list from '/real/views/list.js';document.body.insertAdjacentHTML('beforeend',buildPopupHTML());document.getElementById('sim-manager-popup').classList.add('active');window.S=S;window.detail=detail;window.globalView=global;window.listView=list;S.currentSimId='s1';S.currentView='detail';detail.renderDetailView();window.ready=true;</script>`;
const server = http.createServer(async (req, res) => {
    const url = req.url.split('?')[0];
    if (url === '/') { res.setHeader('Content-Type', 'text/html');res.end(fixture);return; }
    if (url === '/style.css') {res.setHeader('Content-Type','text/css');res.end(await fs.readFile('style.css'));return;}
    if (url.startsWith('/real/')) {res.setHeader('Content-Type','text/javascript');res.end(transformed.get(url.slice(6)));return;}
    if (url.startsWith('/stub/')) {
        const name=url.slice(6);res.setHeader('Content-Type','text/javascript');
        res.end([...stubNames.get(name)].map(key=>`export const ${key}=window.mocks[${JSON.stringify(name)}]?.[${JSON.stringify(key)}] ?? (()=>{});`).join('\n'));return;
    }
    // Missing portraits exercise the initials/icon fallback.
    res.statusCode=404;res.end();
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const browser = await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',args:['--no-sandbox']});
try {
    for (const width of [390, 1280]) {
        const page = await browser.newPage({viewport:{width,height:844}});
        const errors=[];page.on('pageerror',error=>errors.push(error.message));
        await page.goto(`http://127.0.0.1:${server.address().port}`);
        await page.waitForFunction(()=>window.ready);
        assert.equal(await page.locator('#sim-output-language').inputValue(), 'ko');
        assert.equal(await page.locator('#sim-output-language option').count(), 3);
        assert.equal(await page.locator('#sim-footer #sim-rp-input').count(), 1);
        assert.ok((await page.locator('#sim-rp-input').boundingBox()).height <= 36);
        await page.locator('#sim-rp-input').fill('Long action\n'.repeat(20));
        assert.ok((await page.locator('#sim-rp-input').boundingBox()).height <= 96);
        await page.evaluate(()=>{sim.responses[0]='A long scene.\n\n'.repeat(200);detail.renderDetailView();});
        const beforeScroll = await page.locator('#sim-rp-input').boundingBox();
        await page.evaluate(()=>{document.getElementById('sim-content').scrollTop=10000;});
        assert.equal((await page.locator('#sim-rp-input').boundingBox()).y, beforeScroll.y);
        assert.ok(beforeScroll.y + beforeScroll.height <= 844);
        await page.locator('#sim-rp-input').fill('My next action');
        await page.locator('#sim-rp-send').click();
        assert.equal(await page.evaluate(()=>calls[0][3].rpInput),'My next action');
        assert.equal(await page.locator('.sim-rp-user img').count(),0);
        await page.evaluate(()=>{detail.renderDetailView();});
        assert.equal(await page.locator('#sim-rp-input').inputValue(),'My next action');
        await page.screenshot({path:`/tmp/sim-manager-${width}.png`});
        await page.evaluate(()=>{S.simGenerating=true;document.getElementById('sim-rp-send').dataset.simStop='1';});
        await page.locator('#sim-rp-send').click();
        assert.equal(await page.evaluate(()=>calls.at(-1)),'stop');
        await page.evaluate(()=>{S.simGenerating=false;S.currentView='globalList';globalView.renderGlobalListView();});
        assert.equal(await page.locator('.sim-global-chat-item').count(),2);
        await page.locator('.sim-global-chat-item').first().click();
        await page.locator('.sim-global-item').click();
        assert.equal(await page.locator('#sim-global-open-rp').count(),1);
        assert.equal(await page.locator('.sim-rp-user').count(),1);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        // Search result cards appear while typing, with no native select to open.
        await page.evaluate(()=>{S.currentView='create';listView.renderCreateView();});
        await page.locator('.sim-drawer summary').filter({hasText:'저장된 프롬프트 불러오기'}).click();
        await page.locator('#sim-prompt-search').fill('letter');
        assert.equal(await page.locator('.sim-prompt-result').count(),1);
        assert.equal(await page.locator('.sim-prompt-result').isVisible(),true);
        assert.equal(await page.locator('select#sim-load-prompt').count(),0);
        await page.locator('.sim-prompt-result').click();
        assert.equal(await page.locator('#sim-prompt-input').inputValue(),'A letter from {{char}}');
        assert.equal(await page.locator('#sim-title-input').inputValue(),'편지');
        assert.equal(await page.locator('#sim-load-prompt').inputValue(),'p1');
        await page.locator('#sim-prompt-search').fill('없는 검색어');
        assert.equal(await page.locator('.sim-prompt-result').count(),0);
        assert.equal(await page.locator('#sim-load-prompt').inputValue(),'p1');
        await page.locator('#sim-prompt-search').fill('');
        assert.equal(await page.locator('.sim-prompt-result img').count(),0);
        // Sorting/searching never clears the loaded ID or overwrites a draft.
        await page.locator('#sim-prompt-input').fill('Edited draft');
        await page.locator('#sim-prompt-sort').selectOption('name');
        assert.equal(await page.locator('#sim-prompt-input').inputValue(),'Edited draft');
        await page.evaluate(()=>listView.renderCreateView());
        assert.equal(await page.locator('#sim-prompt-input').inputValue(),'Edited draft');
        assert.equal(await page.locator('#sim-load-prompt').inputValue(),'p1');
        await page.locator('.sim-drawer summary').filter({hasText:'저장된 프롬프트 불러오기'}).click();
        const callsBefore=await page.evaluate(()=>calls.length);
        await page.locator('#sim-random-prompt').click();
        const picked=await page.locator('#sim-load-prompt').inputValue();
        await page.locator('#sim-random-prompt').click();
        assert.notEqual(await page.locator('#sim-load-prompt').inputValue(),picked);
        assert.equal(await page.evaluate(()=>calls.length),callsBefore);
        await page.screenshot({path:`/tmp/sim-manager-search-${width}.png`});
        // Current-character body/RP search and favorite persistence without opening.
        await page.evaluate(()=>{S.currentView='list';listView.renderListView();});
        await page.locator('#sim-list-search').fill('Hi!');
        assert.equal(await page.locator('.sim-browse-item').count(),1);
        await page.locator('.sim-favorite-toggle').click();
        assert.equal(await page.evaluate(()=>S.currentView),'list');
        assert.equal(await page.locator('.sim-favorite-toggle').getAttribute('aria-pressed'),'true');
        await page.locator('#sim-list-favorites').click();
        assert.equal(await page.locator('.sim-browse-item').count(),1);
        await page.locator('.sim-favorite-toggle').click();
        await page.waitForFunction(()=>!document.querySelector('.sim-browse-item'));
        await page.locator('#sim-list-favorites').click();
        await page.locator('.sim-favorite-toggle').click();
        // Global results must open/star the matching owner, even with duplicate IDs.
        await page.evaluate(()=>{S.currentView='globalList';globalView.renderGlobalListView();});
        await page.locator('#sim-global-search').fill('harbor');
        assert.equal(await page.locator('.sim-browse-item').count(),1);
        await page.locator('.sim-favorite-toggle').click();
        assert.equal(await page.evaluate(()=>favoriteCalls.at(-1)[0]),'uuidB');
        await page.locator('.sim-item-open').click();
        assert.equal(await page.evaluate(()=>S.globalViewChatKey),'uuidB');
        await page.evaluate(()=>{S.currentView='globalList';globalView.renderGlobalListView();});
        await page.locator('#sim-global-search').fill('');
        await page.locator('#sim-global-favorites').click();
        assert.equal(await page.locator('.sim-browse-item').count(),2);
        await page.screenshot({path:`/tmp/sim-manager-favorites-${width}.png`});
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        assert.deepEqual(errors,[]);
        await page.close();
        console.log('UI passed at '+width+'px: RP, archive navigation, inline prompt search/selection/draft, random preview without generation, favorites, cross-character answer search, no overflow');
    }
} finally {await browser.close();server.close();}
