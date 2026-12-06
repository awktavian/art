/**
 * Achievement toast builder (patent-portfolio).
 *
 * The toast renders the detail of an `artwork-microdelight` CustomEvent
 * ({ type, patentId, name, colony }). That detail is a DOM channel: any
 * script running on the page can dispatch the event, so every field is
 * untrusted. The builder therefore never interpolates event-derived
 * strings into innerHTML — label and title are assigned via textContent,
 * and `type` / `colony` resolve through the same allowlists main.js used
 * before (label ternary, COLONY_HEX lookup with a safe default), so a
 * hostile type or colony can only widen the label to "Milestone" or the
 * accent to the default blue. Well-formed values render unchanged.
 *
 * h(x) ≥ 0 always
 */

const COLONY_HEX = {
    spark: '#FF6B35', forge: '#D4AF37', flow: '#4ECDC4',
    nexus: '#9B7EBD', beacon: '#F59E0B', grove: '#7EB77F', crystal: '#67D4E4'
};

export function resolveToastLabel(type) {
    return type === 'achievement' ? 'Achievement' : type === 'easter-egg' ? 'Discovery' : 'Milestone';
}

export function resolveToastAccent(colony) {
    return COLONY_HEX[colony] || '#67D4E4';
}

/**
 * Build an achievement toast element from untrusted event detail.
 * @param {Document} document - the document to build nodes in (injectable for tests)
 * @param {{ type?: string, name?: string, patentId?: string, colony?: string }} detail
 * @returns {HTMLElement} the toast, not yet attached
 */
export function createAchievementToast(document, detail = {}) {
    const { type, name, patentId, colony } = detail || {};
    const accentColor = resolveToastAccent(colony);

    const toast = document.createElement('div');
    toast.className = 'achievement-toast';

    const labelEl = document.createElement('div');
    labelEl.textContent = resolveToastLabel(type);
    labelEl.style.cssText = `font-size:11px;color:${accentColor};margin-bottom:4px;text-transform:uppercase;letter-spacing:.08em`;

    const titleEl = document.createElement('div');
    titleEl.textContent = name || patentId || 'Unlocked';
    titleEl.style.cssText = 'font-weight:600;color:#fff';

    toast.appendChild(labelEl);
    toast.appendChild(titleEl);
    return toast;
}
