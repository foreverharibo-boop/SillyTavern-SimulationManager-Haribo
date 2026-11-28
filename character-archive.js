/** Pure character archive model. Names never participate in identity. */
export function emptyArchive() {
    return { version: 1, owners: {}, identities: {}, migrated: {} };
}

export function validateArchive(value) {
    if (!value || value.version !== 1 || !value.owners || !value.identities || !value.migrated) {
        throw new Error('캐릭터 시뮬 저장 파일 형식을 확인할 수 없습니다.');
    }
    for (const owner of Object.values(value.owners)) {
        if (!owner || typeof owner.id !== 'string' || !Array.isArray(owner.simulations)) {
            throw new Error('캐릭터 시뮬 데이터가 손상되었습니다.');
        }
    }
    return value;
}

export function ensureOwner(archive, identity, metadata, uuid) {
    if (!identity) return null;
    let id = archive.identities[identity];
    if (!id) {
        id = uuid();
        archive.identities[identity] = id;
        archive.owners[id] = { id, simulations: [], imported: {} };
    }
    const owner = archive.owners[id];
    if (!owner) throw new Error('캐릭터 UUID에 해당하는 저장소가 없습니다.');
    Object.assign(owner, metadata);
    return owner;
}

function stable(value) {
    if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
    if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
        .filter(k => value[k] !== undefined).map(k => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';
    return JSON.stringify(value);
}

/** Two independent 32-bit hashes; no long RP text in the migration ledger. */
export function fingerprint(sim) {
    const copy = { ...sim };
    delete copy.currentIndex;
    delete copy.originChat;
    const text = stable(copy);
    let a = 2166136261, b = 5381;
    for (let i = 0; i < text.length; i++) {
        a = Math.imul(a ^ text.charCodeAt(i), 16777619);
        b = Math.imul(b, 33) ^ text.charCodeAt(i);
    }
    return `${text.length}:${a >>> 0}:${b >>> 0}`;
}

/** Import each legacy source only once. Preserve changed branch copies with new IDs. */
export function migrateSource(archive, owner, sourceKey, incoming, origin, uuid) {
    const ledgerKey = JSON.stringify([owner.id, sourceKey]);
    if (archive.migrated[ledgerKey]) return 0;
    let added = 0;
    owner.imported ||= {};
    for (const sim of incoming || []) {
        if (!sim || typeof sim.id !== 'string' || typeof sim.promptText !== 'string' || !Array.isArray(sim.responses)) continue;
        const hash = fingerprint(sim);
        if (owner.imported[hash]) continue;
        owner.imported[hash] = true;
        const existing = owner.simulations.find(s => s.id === sim.id);
        if (existing && fingerprint(existing) === hash) continue;
        const copy = structuredClone(sim);
        if (existing) copy.id = `sim_${uuid()}`;
        copy.originChat = structuredClone(origin);
        owner.simulations.push(copy);
        added++;
    }
    archive.migrated[ledgerKey] = true;
    owner.simulations.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    return added;
}

/** Queued, verified snapshots. A failed write never poisons the following retry. */
export function createArchiveWriter(transport, initial = null) {
    let expected = JSON.stringify(initial);
    let queue = Promise.resolve();
    return value => {
        const snapshot = structuredClone(value);
        const next = queue.then(async () => {
            const serialized = JSON.stringify(snapshot);
            const current = JSON.stringify(await transport.read());
            if (current === serialized) { expected = serialized; return; }
            if (current !== expected) throw new Error('다른 창에서 시뮬 저장소가 변경되었습니다. 현재 결과를 백업한 뒤 새로고침해 주세요.');
            await transport.write(snapshot);
            const saved = await transport.read();
            if (JSON.stringify(saved) !== serialized) throw new Error('시뮬 파일 저장을 확인하지 못했습니다. 다시 저장해 주세요.');
            expected = serialized;
        });
        queue = next.catch(() => {});
        return next;
    };
}
