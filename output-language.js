/** Output language only: leave characterization, story and formatting to the request. */
export const OUTPUT_LANGUAGES = { default: '기존 설정', ko: '한국어', en: 'English' };
export const SIM_LANGUAGE_KEY = 'sim_manager_output_language';

export function normalizeOutputLanguage(value) {
    return Object.hasOwn(OUTPUT_LANGUAGES, value) ? value : 'default';
}

export function buildOutputLanguageInstruction(value) {
    const language = { ko: 'Korean (한국어)', en: 'English' }[normalizeOutputLanguage(value)];
    if (!language) return '';
    return `[SIMULATION OUTPUT LANGUAGE — REQUIRED FOR THIS RESPONSE]
Write the entire visible response in ${language}, including narration, dialogue, headings, labels, and any in-world documents or messages.
For OUTPUT LANGUAGE ONLY, this explicit selection overrides conflicting language preferences in the preset, character card, original simulation request, examples, previous replies, or continuation/edit feedback. The language of the input or conversation history does not change this selection.
Preserve the requested character personality, voice, point of view, style, story, and formatting. Do not translate or repeat the input; perform the requested simulation, RP, continuation, or revision directly in ${language}.
Keep proper names, code, markup, and identifiers intact where needed. Do not add a second-language translation or commentary about this instruction. Before finishing, ensure all generated prose and dialogue use ${language}.
[/SIMULATION OUTPUT LANGUAGE]`;
}
