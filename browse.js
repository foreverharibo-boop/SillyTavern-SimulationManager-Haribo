/** Pure search and selection helpers. No generation or storage side effects. */
export function normalizeSearch(value) {
    return String(value ?? '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
}

export function filterSavedPrompts(prompts, query = '', order = 'newest') {
    const q = normalizeSearch(query);
    const list = prompts.filter(p => !q || normalizeSearch(p.name).includes(q) || normalizeSearch(p.content).includes(q));
    if (order === 'name') return list.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    return order === 'oldest' ? list : list.reverse();
}

export function pickRandomPrompt(prompts, recentIds = [], random = Math.random) {
    const available = prompts.filter(p => p.content.trim());
    if (!available.length) return null;
    let pool = available.filter(p => !recentIds.includes(p.id));
    // A small library may exhaust the recent list; still avoid the last pick.
    if (!pool.length) pool = available.filter(p => p.id !== recentIds.at(-1));
    if (!pool.length) pool = available;
    return pool[Math.min(pool.length - 1, Math.max(0, Math.floor(random() * pool.length)))];
}

function textValues(value) {
    if (typeof value === 'string') return [value];
    if (Array.isArray(value)) return value.flatMap(textValues);
    if (value && typeof value === 'object') return Object.values(value).flatMap(textValues);
    return [];
}

export function simulationSearchText(sim, extra = '') {
    return normalizeSearch([
        extra, sim.customTitle, sim.promptName, sim.promptText,
        ...textValues(sim.responses), ...textValues(sim.continuations),
        ...Object.values(sim.rpInputs || {}).flatMap(inputs => (Array.isArray(inputs) ? inputs : []).map(input => input?.text || '')),
        ...textValues(sim.translations), ...textValues(sim.partTranslations),
        ...Object.values(sim.partVariants || {}).flatMap(parts => (Array.isArray(parts) ? parts : []).flatMap(part => part?.texts || [])),
    ].filter(Boolean).join('\n'));
}

export function filterSimulationEntries(entries, query = '', favoritesOnly = false) {
    const q = normalizeSearch(query);
    return entries.filter(entry => (!favoritesOnly || entry.sim.favorite === true)
        && (!q || (entry.searchText ?? simulationSearchText(entry.sim, entry.title)).includes(q)));
}
