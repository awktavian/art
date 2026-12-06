/**
 * Visitor Identity & Journey Export
 * ==================================
 *
 * Ephemeral DID per session, track visited patents, "export my journey" as Agent Data Pod.
 * h(x) ≥ 0 always
 */

const AGENT_VOCAB = 'https://awkronos.github.io/web/vocab#';
const DCT = 'http://purl.org/dc/terms/';
const XSD = 'http://www.w3.org/2001/XMLSchema#';

function randomId() {
    const u = typeof crypto !== 'undefined' && crypto.getRandomValues
        ? crypto.getRandomValues(new Uint8Array(16))
        : Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
    return Array.from(u, b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Generate an ephemeral DID for this session (did:key-style placeholder; not a real did:key)
 */
function createEphemeralDid() {
    const hex = randomId() + randomId();
    return `did:ephemeral:museum-${hex}`;
}

function escapeTurtle(s) {
    if (s == null) return '""';
    return '"' + String(s)
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r') + '"';
}

function isNonEmptyString(value) {
    return typeof value === 'string' && value.length > 0;
}

function isPlainObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Per-field sanitisation of the visited-patents store: a corrupt entry
// (null / non-object row, or a non-string patentId) is skipped instead
// of crashing `getVisitedIds` / `exportJourneyAsRDF` or being exported
// verbatim. A non-string timestamp falls back to an empty string, never
// a hostile value interpolated into the Turtle output.
function cleanVisitedPatents(visits) {
    if (!Array.isArray(visits)) return [];
    const out = [];
    for (const entry of visits) {
        if (!isPlainObject(entry) || !isNonEmptyString(entry.patentId)) continue;
        out.push({
            patentId: entry.patentId,
            at: typeof entry.at === 'string' ? entry.at : '',
        });
    }
    return out;
}

/**
 * Visitor identity + journey tracker for Agent Data Pod export
 */
export class VisitorIdentity {
    constructor(options = {}) {
        const opts = isPlainObject(options) ? options : {};
        this.did = isNonEmptyString(opts.did) ? opts.did : createEphemeralDid();
        this.visitedPatents = []; // { patentId, at: ISO date string }
        this.startedAt = new Date().toISOString();
        this._solidPodUrl = isNonEmptyString(opts.solidPodUrl) ? opts.solidPodUrl : null;
    }

    /**
     * Record a patent visit
     * @param {string} patentId
     */
    recordVisit(patentId) {
        if (!isNonEmptyString(patentId)) return;
        const at = new Date().toISOString();
        const existing = this.visitedPatents.find(p => p.patentId === patentId);
        if (existing) existing.at = at;
        else this.visitedPatents.push({ patentId, at });
    }

    /**
     * Get visited patent IDs (e.g. for journey tracker UI)
     */
    getVisitedIds() {
        return cleanVisitedPatents(this.visitedPatents).map(p => p.patentId);
    }

    /**
     * Export "my journey" as RDF/Turtle (Agent Data Pod style).
     * Each visit is an agent:MemoryEpisode with content = "Visited patent {id} at {time}".
     * @param {object[]} [patentLookup] - Optional list of patent objects to enrich episode content
     * @returns {string}
     */
    exportJourneyAsRDF(patentLookup = []) {
        const base = typeof window !== 'undefined' && window.location?.origin
            ? window.location.origin
            : 'https://patent-museum.example';
        const did = isNonEmptyString(this.did) ? this.did : 'did:ephemeral:unknown';
        const startedAt = typeof this.startedAt === 'string' ? this.startedAt : '';
        const lookup = Array.isArray(patentLookup)
            ? patentLookup.filter(p => isPlainObject(p))
            : [];
        const journeyUri = `${base}/journey/${encodeURIComponent(did)}`;
        const lines = [
            `@prefix agent: <${AGENT_VOCAB}> .`,
            `@prefix dct: <${DCT}> .`,
            `@prefix xsd: <${XSD}> .`,
            '',
            `<${journeyUri}>`,
            `    a agent:AIAgent ;`,
            `    dct:identifier ${escapeTurtle(did)} ;`,
            `    dct:created "${startedAt}"^^xsd:dateTime .`,
            ''
        ];
        cleanVisitedPatents(this.visitedPatents).forEach((visit, i) => {
            const patent = lookup.find(p => p.id === visit.patentId);
            const content = patent && typeof patent.name === 'string'
                ? `Visited: ${patent.name} (${visit.patentId}) at ${visit.at}`
                : `Visited patent ${visit.patentId} at ${visit.at}`;
            const episodeUri = `${journeyUri}#episode-${i}`;
            lines.push(
                `<${episodeUri}>`,
                `    a agent:MemoryEpisode ;`,
                `    agent:content ${escapeTurtle(content)} ;`,
                `    dct:created "${visit.at}"^^xsd:dateTime ;`,
                `    agent:memoryType "episodic" ;`,
                `    agent:tag ${escapeTurtle(visit.patentId)} .`,
                ''
            );
        });
        return lines.join('\n');
    }

    /**
     * Trigger download of journey as .ttl file
     * @param {object[]} [patentLookup]
     */
    downloadJourney(patentLookup = []) {
        const ttl = this.exportJourneyAsRDF(patentLookup);
        const blob = new Blob([ttl], { type: 'text/turtle' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const did = isNonEmptyString(this.did) ? this.did : 'unknown';
        a.download = `museum-journey-${did.replace(/:/g, '-')}.ttl`;
        a.click();
        URL.revokeObjectURL(url);
    }

    /** Optional: set Solid Pod URL for future write-back */
    setSolidPodUrl(url) {
        if (url === null) {
            this._solidPodUrl = null;
            return;
        }
        if (!isNonEmptyString(url)) return;
        this._solidPodUrl = url;
    }
}

const defaultInstance = { _instance: null };

/**
 * Get or create singleton visitor identity for this session
 * @returns {VisitorIdentity}
 */
export function getVisitorIdentity() {
    if (!defaultInstance._instance) {
        defaultInstance._instance = new VisitorIdentity();
    }
    return defaultInstance._instance;
}

export default VisitorIdentity;
