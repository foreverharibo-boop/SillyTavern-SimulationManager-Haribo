import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyArchive, ensureOwner, migrateSource, createArchiveWriter, validateArchive } from '../character-archive.js';
let next = 0;
const uuid = () => `uuid-${++next}`;
const simulation = (id = 's1', text = 'First response') => ({ id, promptText: 'Scene', responses: [text], currentIndex: 0, createdAt: 1 });

test('same name cards have distinct UUIDs; same card across rooms/restart retains UUID', () => {
    const a = emptyArchive();
    const one = ensureOwner(a, 'character:A.png', { chatName: 'Alex' }, uuid);
    const two = ensureOwner(a, 'character:B.png', { chatName: 'Alex' }, uuid);
    assert.notEqual(one.id, two.id);
    const restored = validateArchive(JSON.parse(JSON.stringify(a)));
    assert.equal(ensureOwner(restored, 'character:A.png', { chatName: 'Renamed' }, uuid).id, one.id);
});
test('legacy rooms merge; identical branch copies deduplicate; changed copies survive', () => {
    const a = emptyArchive();
    const owner = ensureOwner(a, 'character:A.png', {}, uuid);
    const incoming = simulation();
    migrateSource(a, owner, 'chat1', [incoming], { name: 'chat1' }, uuid);
    migrateSource(a, owner, 'chat2', [incoming, simulation('s2')], { name: 'chat2' }, uuid);
    migrateSource(a, owner, 'branch', [simulation('s1', 'Different ending')], {}, uuid);
    assert.equal(owner.simulations.length, 3);
    assert.equal(new Set(owner.simulations.map(s => s.id)).size, 3);
    assert.equal(incoming.originChat, undefined);
});
test('deleting imported simulations then rescanning/restarting never resurrects them', () => {
    const a = emptyArchive();
    const owner = ensureOwner(a, 'character:A.png', {}, uuid);
    migrateSource(a, owner, 'chat1', [simulation()], {}, uuid);
    owner.simulations.length = 0;
    const restored = JSON.parse(JSON.stringify(a));
    const target = restored.owners[owner.id];
    migrateSource(restored, target, 'chat1', [simulation()], {}, uuid);
    migrateSource(restored, target, 'copied-later', [simulation()], {}, uuid);
    assert.equal(target.simulations.length, 0);
});
test('group namespaces and unidentified legacy copies cannot merge with a named card', () => {
    const a = emptyArchive();
    const ids = ['character:A', 'group:A', 'legacy:A'].map(key => ensureOwner(a, key, { chatName: 'A' }, uuid).id);
    assert.equal(new Set(ids).size, 3);
});
test('queued writes snapshot edits and verify each write; failed requests can retry', async () => {
    let disk = null, fail = true;
    const write = createArchiveWriter({ read: async () => disk, write: async value => {
        if (fail) { fail = false; throw new Error('offline'); }
        disk = structuredClone(value);
    } });
    const data = emptyArchive();
    await assert.rejects(write(data), /offline/);
    const first = write(data);
    data.owners.x = { id: 'x', simulations: [simulation()] };
    const second = write(data);
    await Promise.all([first, second]);
    assert.equal(disk.owners.x.simulations.length, 1);
});
test('external file changes block overwrite, and missing/corrupt file is rejected', async () => {
    let disk = emptyArchive();
    const writer = createArchiveWriter({ read: async () => disk, write: async value => { disk = value; } }, disk);
    disk = { ...disk, external: true };
    await assert.rejects(writer(emptyArchive()), /다른 창/);
    assert.equal(disk.external, true);
    assert.throws(() => validateArchive({}), /형식/);
});
