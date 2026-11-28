import test from 'node:test';
import assert from 'node:assert/strict';
import { setRpInput, getRpInput, responseTranscript } from '../rp-data.js';
import { appendContinuation, appendContinuationRegeneration, appendPartRevision, deleteContinuation, deleteResponse, selectPartVariant } from '../responseData.js';
const scene = () => ({ responses: ['Start'], continuations: {} });
test('RP speech remains a separate user turn in chronological context and exports', () => {
    const sim = scene();
    appendContinuation(sim, 0, 'Reply one');
    setRpInput(sim, 0, 1, 'Hello', 'Dana');
    appendContinuation(sim, 0, 'OOC continuation', 'Next morning');
    appendContinuation(sim, 0, 'Reply two');
    setRpInput(sim, 0, 3, 'Good morning', 'Dana');
    assert.equal(responseTranscript(sim, 0), 'Start\n\nDana: Hello\n\nReply one\n\nOOC continuation\n\nDana: Good morning\n\nReply two');
    assert.equal(responseTranscript(sim, 0, true), 'Start\n\nDana: Hello\n\nReply one\n\nOOC continuation');
});
test('regenerating an RP answer keeps exactly one user turn and selectable old answer', () => {
    const sim = scene();
    appendContinuation(sim, 0, 'Old answer');
    setRpInput(sim, 0, 1, 'Hello', 'Dana');
    appendContinuationRegeneration(sim, 0, 'New answer');
    assert.equal(responseTranscript(sim, 0), 'Start\n\nDana: Hello\n\nNew answer');
    selectPartVariant(sim, 0, 1, 0);
    assert.match(responseTranscript(sim, 0), /Old answer$/);
    assert.equal(getRpInput(sim, 0, 1).text, 'Hello');
});
test('delete/revise/response navigation retain alignment of RP inputs', () => {
    const sim = scene();
    appendContinuation(sim, 0, 'One'); setRpInput(sim, 0, 1, 'Q1', 'Dana');
    appendContinuation(sim, 0, 'Two'); setRpInput(sim, 0, 2, 'Q2', 'Dana');
    appendPartRevision(sim, 0, 0, 'Revised start');
    deleteContinuation(sim, 0, 1);
    assert.equal(getRpInput(sim, 0, 1).text, 'Q2');
    assert.equal(getRpInput(sim, 1, 1).text, 'Q1');
    deleteResponse(sim, 0);
    assert.equal(getRpInput(sim, 0, 1).text, 'Q1');
    assert.match(responseTranscript(sim, 0), /^Revised start/);
});
