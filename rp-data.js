/** RP user turns are indexed alongside continuation replies, never mixed with OOC directions. */
export const RP_INSTRUCTION = `Continue this independent roleplay scene as {{char}} and the supporting cast.
The simulation scene and its conversation below are the active timeline. The main chat is background only; do not resume its current scene.
The original simulation request is background for the scene, not a command to repeat its format or write both sides now.
Respond to the latest user's in-character speech/actions. Do not invent {{user}}'s dialogue, actions, decisions or feelings.
Write only the next character response in the established narrative style and language. No OOC commentary, recap, headings or user-turn repetition.`;

export function getRpInput(sim, responseIndex, partIndex) {
    return sim.rpInputs?.[String(responseIndex)]?.[partIndex - 1] || null;
}
export function setRpInput(sim, responseIndex, partIndex, text, name) {
    const key = String(responseIndex);
    sim.rpInputs ||= {};
    sim.rpInputs[key] ||= [];
    sim.rpInputs[key][partIndex - 1] = { text, name };
}
export function responseTranscript(sim, responseIndex, omitLast = false) {
    const continuations = sim.continuations?.[String(responseIndex)] || [];
    const parts = omitLast ? continuations.slice(0, -1) : continuations;
    const blocks = [sim.responses?.[responseIndex] || ''];
    parts.forEach((text, index) => {
        const input = getRpInput(sim, responseIndex, index + 1);
        if (input) blocks.push(`${input.name || '{{user}}'}: ${input.text}`);
        blocks.push(text);
    });
    return blocks.filter(Boolean).join('\n\n');
}
export function draftKey(sim, responseIndex) { return JSON.stringify([sim.id, responseIndex]); }
