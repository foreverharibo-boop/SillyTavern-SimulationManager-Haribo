import { getContext } from '../../../extensions.js';
import { uuidv4 } from '../../../utils.js';

// A completion describes the originating character, never the chat selected later.
// No prompt or response text crosses this notification-only event boundary.
export function createCompletionNotice(operation) {
    const ctx = getContext();
    const groupId = ctx.groupId ?? ctx.group_id;
    const group = groupId == null ? null : ctx.groups?.find(item => String(item.id) === String(groupId));
    const card = ctx.characters?.[ctx.characterId];
    const detail = {
        version: 1,
        source: 'SimulationManager-Haribo',
        id: uuidv4(),
        operation,
        name: String(group?.name || card?.name || ctx.name2 || 'SillyTavern'),
        avatar: String(group ? (group.avatar_url || '') : (card?.avatar || '')),
        avatarKind: group ? 'url' : 'file',
    };
    let emitted = false;
    return () => {
        if (emitted) return;
        emitted = true;
        try {
            window.dispatchEvent(new CustomEvent('simulation-manager:response-completed', { detail }));
        } catch (_) { /* Notification delivery must never turn a saved answer into a failure. */ }
    };
}
