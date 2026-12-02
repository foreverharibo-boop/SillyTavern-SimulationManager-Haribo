import test from 'node:test';
import assert from 'node:assert/strict';
import { filterSavedPrompts, pickRandomPrompt, simulationSearchText, filterSimulationEntries } from '../browse.js';

test('saved prompt search matches title/content, normalizes case and preserves sorting without mutating storage', () => {
    const prompts = [
        { id: 'a', name: '편지', content: 'A letter from {{char}}' },
        { id: 'b', name: '카페', content: 'Coffee with {{user}}' },
        { id: 'c', name: '후일담', content: 'Another LETTER' },
    ];
    assert.deepEqual(filterSavedPrompts(prompts, ' ｌｅｔｔｅｒ ').map(p => p.id), ['c', 'a']);
    assert.deepEqual(filterSavedPrompts(prompts, '카페').map(p => p.id), ['b']);
    assert.deepEqual(filterSavedPrompts(prompts, 'letter', 'oldest').map(p => p.id), ['a', 'c']);
    assert.deepEqual(filterSavedPrompts(prompts, 'nothing'), []);
    assert.deepEqual(prompts.map(p => p.id), ['a', 'b', 'c']);
});

test('random picks exclude recent items and never immediately repeat when alternatives exist', () => {
    const prompts = ['a', 'b', 'c'].map(id => ({ id, name: id, content: id }));
    assert.equal(pickRandomPrompt(prompts, ['a', 'b'], () => 0).id, 'c');
    assert.equal(pickRandomPrompt(prompts, ['a', 'b', 'c'], () => .999).id, 'b');
    assert.equal(pickRandomPrompt([prompts[0]], ['a'], () => 0).id, 'a');
    assert.equal(pickRandomPrompt([], []), null);
    assert.equal(pickRandomPrompt([{ id: 'blank', content: '  ' }]), null);
});

test('result search includes alternate answers, RP, continuations and translations without changing content', () => {
    const sim = { id: 'same', customTitle: '기억', promptText: 'request', responses: ['첫 답변', '다른 답변'],
        continuations: { 1: ['이어지는 이야기'] }, rpInputs: { 1: [{ text: '내 행동' }] },
        translations: { 0: 'a translated reply' }, partTranslations: { 1: { 1: 'part translation' } },
        partVariants: { 1: [{ texts: ['이전 버전'] }] }, favorite: true };
    const before = structuredClone(sim);
    const entries = [{ sim, ownerKey: 'a', searchText: simulationSearchText(sim, 'Alex') },
        { sim: { id: 'same', responses: ['다른 답변'] }, ownerKey: 'b' }];
    for (const query of ['기억', 'request', '다른 답변', '이어지는', '내 행동', 'TRANSLATED', 'part translation', '이전 버전', 'alex']) {
        assert.equal(filterSimulationEntries(entries, query, true).length, 1, query);
    }
    assert.equal(filterSimulationEntries(entries, '다른 답변').length, 2);
    assert.equal(filterSimulationEntries(entries, '없음').length, 0);
    assert.deepEqual(sim, before);
});
