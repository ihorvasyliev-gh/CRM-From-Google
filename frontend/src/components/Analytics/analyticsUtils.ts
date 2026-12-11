import type { EnrollmentWithRelations } from '../../lib/documentUtils';
import { cleanVariant } from '../../lib/types';
import { formatDateDMY } from '../../lib/dateUtils';
import { downloadBlob } from '../../lib/download';
import { levenshteinDistance } from '../../lib/similarity';

// ─── Location & Geographic Intelligence Types ─────────────────

export interface NormalizedLocation {
    microDistrict: string;
    macroRegion: string;
    isRecognized: boolean;
}

// ─── Cork Districts & Locations Knowledge Base ────────────────

interface DistrictDefinition {
    canonicalName: string;
    macroRegion: string;
    aliases: string[];
    eircodePrefixes?: string[];
}

const DISTRICT_DEFINITIONS: DistrictDefinition[] = [
    // ── 1. Cork City (North) ──
    {
        canonicalName: 'Blackpool',
        macroRegion: 'Cork City (North)',
        aliases: ['blackpool', 'blackpol', 'black pool', 'watercourse rd', 'watercourse road', 'commons rd', 'commons road', 'great william o brien st', 'brocklesby st']
    },
    {
        canonicalName: 'Mayfield',
        macroRegion: 'Cork City (North)',
        aliases: ['mayfield', 'mayfeild', 'may field', 'silversprings', 'silver springs', 'old youghal rd', 'old youghal road', 'boherboy rd', 'lotabeg', 'banduff', 'kerry pike', 'iona park']
    },
    {
        canonicalName: 'Ballyvolane',
        macroRegion: 'Cork City (North)',
        aliases: ['ballyvolane', 'ballyvolan', 'balyvolane', 'fox and hounds', 'fox & hounds', 'ballyhooly rd', 'ballyhooly road', 'dublin hill', 'spring lane']
    },
    {
        canonicalName: 'Gurranabraher',
        macroRegion: 'Cork City (North)',
        aliases: ['gurranabraher', 'gurranebraher', 'guranabraher', 'gurran', 'gurrane', 'st marys rd', 'bakers rd', 'bakers road', 'blarney st', 'blarney street']
    },
    {
        canonicalName: 'Shandon',
        macroRegion: 'Cork City (North)',
        aliases: ['shandon', 'shandon st', 'shandon street', 'cathedral rd', 'cathedral road', 'church st', 'dominick st', 'firkin crane', 'roman st']
    },
    {
        canonicalName: 'Knocknaheeny',
        macroRegion: 'Cork City (North)',
        aliases: ['knocknaheeny', 'knocknaheny', 'knocknaheene', 'knocnaheeny', 'harbour view rd', 'harbour view road', 'kilmore rd', 'faranree park']
    },
    {
        canonicalName: 'Churchfield',
        macroRegion: 'Cork City (North)',
        aliases: ['churchfield', 'church field', 'churchfield ave', 'churchfield green', 'churchfield square']
    },
    {
        canonicalName: 'Fairhill',
        macroRegion: 'Cork City (North)',
        aliases: ['fairhill', 'fair hill', 'fairhill drive', 'fairhill ave']
    },
    {
        canonicalName: 'Farranree',
        macroRegion: 'Cork City (North)',
        aliases: ['farranree', 'faranree', 'farranferris', 'popenloo', 'popes quay']
    },
    {
        canonicalName: 'Hollyhill',
        macroRegion: 'Cork City (North)',
        aliases: ['hollyhill', 'holly hill', 'kilcully', 'apple campus']
    },
    {
        canonicalName: 'Montenotte',
        macroRegion: 'Cork City (North)',
        aliases: ['montenotte', 'montenote', 'middle glanmire rd', 'lovers walk', 'tivoli', 'silversprings']
    },
    {
        canonicalName: "St. Luke's",
        macroRegion: 'Cork City (North)',
        aliases: ['st lukes', 'st. lukes', 'saint lukes', 'summerhill north', 'summerhill', 'wellington rd', 'wellington road', 'military hill', 'dillons cross']
    },
    {
        canonicalName: "Sunday's Well",
        macroRegion: 'Cork City (North)',
        aliases: ['sundays well', "sunday's well", 'shanakiel', 'buena vista', 'wellington square']
    },

    // ── 2. Cork City (South & Centre) ──
    {
        canonicalName: 'Cork City Centre',
        macroRegion: 'Cork City (Centre)',
        aliases: [
            'city centre', 'city center', 'cork city', 'grand parade', 'patrick st', 'patrick street', "st patrick's st",
            'oliver plunkett', 'oliver plunkett st', 'south mall', 'north main st', 'south main st', 'paul st',
            'washington st', 'washington street', 'maccurtain st', 'mccurtain st', 'cornmarket st', 'coal quay',
            'georges quay', 'sullivans quay', 'merchants quay', 'lavitts quay', 'custom house', 'penrose quay',
            'albert quay', 'union quay', 'parliament st', 'princes st', 'marlborough st', 'cook st', 'caroline st',
            'pembroke st', 'academy st', 'maylor st', 'bridge st', 'daunts sq', 'emmet place'
        ]
    },
    {
        canonicalName: 'Douglas',
        macroRegion: 'Cork City (South)',
        aliases: ['douglas', 'duglas', 'dougles', 'douglass', 'grange', 'donnybrook', 'maryborough', 'well road', 'douglas west', 'douglas east', 'douglas rd', 'douglas road', 'woolshed', 'broadale', 'frankfield']
    },
    {
        canonicalName: 'Togher',
        macroRegion: 'Cork City (South)',
        aliases: ['togher', 'toger', 'togher rd', 'togher road', 'clashduv', 'deanrock', 'tramore rd', 'tramore road', 'vicars rd', 'lehenaghmore', 'lehenaghbeg', 'pouladuff']
    },
    {
        canonicalName: 'Ballyphehane',
        macroRegion: 'Cork City (South)',
        aliases: ['ballyphehane', 'ballyfehane', 'bally phehane', 'ballyphehan', 'pearse sq', 'pearse square', 'tory top', 'tory top rd', 'connolly rd', 'lower friars walk', 'friars walk']
    },
    {
        canonicalName: "Turner's Cross",
        macroRegion: 'Cork City (South)',
        aliases: ['turners cross', "turner's cross", 'turnerscross', 'curragh rd', 'curragh road', 'kinsale rd', 'evergreen rd', 'south douglas rd', 'derrynane rd']
    },
    {
        canonicalName: 'The Lough',
        macroRegion: 'Cork City (South)',
        aliases: ['the lough', 'lough', 'lough rd', 'lough road', 'hartlands ave', 'hartland ave', 'greenmount', 'green mount', 'bandon rd', 'barrack st', 'barrack street']
    },
    {
        canonicalName: 'Glasheen',
        macroRegion: 'Cork City (South)',
        aliases: ['glasheen', 'glasheen rd', 'glasheen road', 'florence place', 'magazine rd', 'magazine road', 'college rd', 'college road', 'ucc campus']
    },
    {
        canonicalName: 'Wilton',
        macroRegion: 'Cork City (South)',
        aliases: ['wilton', 'cuh', 'wilton rd', 'wilton road', 'sarsfield rd', 'sarsfield road', 'bishopstown ave', 'wilton gardens', 'cardinal court', 'victoria cross']
    },
    {
        canonicalName: 'Bishopstown',
        macroRegion: 'Cork City (South)',
        aliases: ['bishopstown', 'bishop town', 'curraheen', 'curraheen rd', 'melbourn', 'bishopscourt', 'hawthorn', 'ardrostig', 'model farm', 'model farm rd', 'model farm road', 'mtu', 'cit']
    },
    {
        canonicalName: 'Blackrock',
        macroRegion: 'Cork City (South)',
        aliases: ['blackrock', 'black rock', 'castle rd', 'castle road', 'skehard rd', 'skehard road', 'convent rd', 'blackrock rd', 'blackrock road', 'marina', 'centre park rd', 'monahan rd']
    },
    {
        canonicalName: 'Mahon',
        macroRegion: 'Cork City (South)',
        aliases: ['mahon', 'mahon point', 'mahon drive', 'ringmahon', 'ringmahon rd', 'jacobs island', 'eden', 'carrigmore']
    },
    {
        canonicalName: 'Ballinlough',
        macroRegion: 'Cork City (South)',
        aliases: ['ballinlough', 'balinlough', 'ballinlough rd', 'ballinlough road', 'boreenmanna rd', 'boreenmanna road', 'wallace ave']
    },
    {
        canonicalName: 'Rochestown',
        macroRegion: 'Cork City (South)',
        aliases: ['rochestown', 'rochestown rd', 'rochestown road', 'mount oval', 'monastery hill', 'cinnamon alley', 'clarkes hill']
    },

    // ── 3. Satellite Towns & Greater Cork ──
    {
        canonicalName: 'Ballincollig',
        macroRegion: 'Satellite Towns',
        aliases: ['ballincollig', 'ballincolig', 'balincollig', 'ballincollig town', 'innishmore', 'powdermills', 'muskerry', 'coolroe', 'classis', 'maglin'],
        eircodePrefixes: ['P31']
    },
    {
        canonicalName: 'Blarney',
        macroRegion: 'Satellite Towns',
        aliases: ['blarney', 'tower', 'killeens', 'cloghroe', 'waterloo', 'blarney village', 'station rd blarney']
    },
    {
        canonicalName: 'Carrigaline',
        macroRegion: 'Satellite Towns',
        aliases: ['carrigaline', 'carrigalin', 'carigaline', 'crosshaven', 'crosshaven rd', 'shannonpark', 'herons wood', 'janeville'],
        eircodePrefixes: ['P43']
    },
    {
        canonicalName: 'Passage West / Monkstown',
        macroRegion: 'Satellite Towns',
        aliases: ['passage west', 'passagewest', 'monkstown', 'glenbrook', 'pembroke', 'rockenham']
    },
    {
        canonicalName: 'Cobh',
        macroRegion: 'Satellite Towns',
        aliases: ['cobh', 'cove', 'rushbrooke', 'ballymore', 'great island', 'belvelly', 'custume barracks'],
        eircodePrefixes: ['P85']
    },
    {
        canonicalName: 'Midleton',
        macroRegion: 'Satellite Towns',
        aliases: ['midleton', 'midelton', 'middleton', 'ballinacurra', 'castleredmond', 'broomfield midleton'],
        eircodePrefixes: ['P25']
    },
    {
        canonicalName: 'Carrigtwohill',
        macroRegion: 'Satellite Towns',
        aliases: ['carrigtwohill', 'carrigtwohil', 'carrigtohill', 'barryscourt', 'fota', 'fota island', 'tullagreen']
    },
    {
        canonicalName: 'Glanmire',
        macroRegion: 'Satellite Towns',
        aliases: ['glanmire', 'riverstown', 'sallybrook', 'brooklodge', 'hazelwood', 'glanmire village', 'upper glanmire']
    },
    {
        canonicalName: 'Little Island',
        macroRegion: 'Satellite Towns',
        aliases: ['little island', 'littleisland', 'courtstown', 'harbour point']
    },
    {
        canonicalName: 'Ringaskiddy',
        macroRegion: 'Satellite Towns',
        aliases: ['ringaskiddy', 'shanbally', 'barnahely', 'loughbeg']
    },

    // ── 4. County Cork (East, West, North) ──
    {
        canonicalName: 'Youghal',
        macroRegion: 'East Cork',
        aliases: ['youghal', 'front strand', 'redbarn', 'killeagh', 'castlemartyr', 'cloyne', 'rostellan', 'whitegate', 'aghada', 'ballycotton', 'east cork'],
        eircodePrefixes: ['P36']
    },
    {
        canonicalName: 'Bandon',
        macroRegion: 'West Cork',
        aliases: ['bandon', 'innishannon', 'crossbarry', 'halfway', 'timoleague', 'courtmacsherry'],
        eircodePrefixes: ['P72']
    },
    {
        canonicalName: 'Kinsale',
        macroRegion: 'West Cork',
        aliases: ['kinsale', 'compass hill', 'scilly', 'summercove', 'ballinspittle', 'darrara', 'belgooly'],
        eircodePrefixes: ['P17']
    },
    {
        canonicalName: 'Clonakilty',
        macroRegion: 'West Cork',
        aliases: ['clonakilty', 'clon', 'inchydoney', 'rosscarbery', 'arfield', 'owenahincha']
    },
    {
        canonicalName: 'Skibbereen & West Cork',
        macroRegion: 'West Cork',
        aliases: ['skibbereen', 'bantry', 'dunmanway', 'schull', 'baltimore', 'castletownbere', 'glengarriff', 'coolea', 'macroom', 'west cork'],
        eircodePrefixes: ['P81', 'P75', 'P47', 'P12']
    },
    {
        canonicalName: 'Mallow',
        macroRegion: 'North Cork',
        aliases: ['mallow', 'buttevant', 'doneraile', 'dromahane', 'mourneabbey'],
        eircodePrefixes: ['P51']
    },
    {
        canonicalName: 'Fermoy',
        macroRegion: 'North Cork',
        aliases: ['fermoy', 'rathcormac', 'watergrasshill', 'castlelyons', 'kilworth'],
        eircodePrefixes: ['P61']
    },
    {
        canonicalName: 'Other North Cork',
        macroRegion: 'North Cork',
        aliases: ['mitchelstown', 'charleville', 'kanturk', 'millstreet', 'newmarket', 'ballydesmond', 'north cork'],
        eircodePrefixes: ['P67', 'P56']
    }
];

const OUTSIDE_COUNTIES = [
    'dublin', 'kerry', 'killarney', 'tralee', 'limerick', 'galway', 'waterford', 'tipperary',
    'clare', 'mayo', 'wexford', 'wicklow', 'kildare', 'meath', 'louth', 'kilkenny', 'carlow',
    'laois', 'offaly', 'westmeath', 'longford', 'roscommon', 'sligo', 'leitrim', 'cavan',
    'monaghan', 'donegal'
];

// Clean address string for semantic matching
function sanitizeAddressTokens(addr: string): string[] {
    return addr
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(token => {
            if (!token || token.length < 2) return false;
            // Filter out generic noise words
            return !['cork', 'co', 'ireland', 'road', 'rd', 'street', 'st', 'avenue', 'ave', 'lane', 'ln', 'flat', 'apt', 'apartment', 'house', 'drive', 'drv', 'park', 'pk'].includes(token);
        });
}

// ─── Precompiled Lookup Indexes & Bounded Cache ───────────────

const UNKNOWN_NOT_PROVIDED: NormalizedLocation = {
    microDistrict: 'Unknown / Not Provided',
    macroRegion: 'Other / Unknown',
    isRecognized: false,
};

const OTHER_CORK_LOCATION: NormalizedLocation = {
    microDistrict: 'Other Cork Location',
    macroRegion: 'Other Cork Area',
    isRecognized: false,
};

const UNSPECIFIED_ADDRESS: NormalizedLocation = {
    microDistrict: 'Unspecified Address',
    macroRegion: 'Other / Unknown',
    isRecognized: false,
};

const COMPILED_DISTRICTS: Array<{ regex: RegExp; result: NormalizedLocation }> = DISTRICT_DEFINITIONS.map(def => ({
    regex: new RegExp(
        def.aliases.map(alias => `\\b${alias.replace(/\s+/g, '\\s+')}\\b`).join('|'),
        'i',
    ),
    result: {
        microDistrict: def.canonicalName,
        macroRegion: def.macroRegion,
        isRecognized: true,
    },
}));

const OUTSIDE_COUNTIES_ANY_RE = new RegExp(`\\b(?:${OUTSIDE_COUNTIES.join('|')})\\b`, 'i');
const COMPILED_OUTSIDE_COUNTIES: Array<{ regex: RegExp; result: NormalizedLocation }> = OUTSIDE_COUNTIES.map(county => ({
    regex: new RegExp(`\\b${county}\\b`, 'i'),
    result: {
        microDistrict: `Outside Cork (${county.charAt(0).toUpperCase() + county.slice(1)})`,
        macroRegion: 'Outside Cork',
        isRecognized: true,
    },
}));

const EIRCODE_PREFIX_MAP = new Map<string, NormalizedLocation>();
for (const def of DISTRICT_DEFINITIONS) {
    if (!def.eircodePrefixes) continue;
    const loc: NormalizedLocation = {
        microDistrict: def.canonicalName,
        macroRegion: def.macroRegion,
        isRecognized: true,
    };
    for (const prefix of def.eircodePrefixes) {
        if (!EIRCODE_PREFIX_MAP.has(prefix)) {
            EIRCODE_PREFIX_MAP.set(prefix, loc);
        }
    }
}
const BROAD_EIRCODE_RULES: Array<[string, string, string]> = [
    ['T12', 'Cork City (T12 Area)', 'Cork City (South)'],
    ['T23', 'Cork City (T23 Area)', 'Cork City (North)'],
    ['P25', 'Midleton & East Cork', 'Satellite Towns'],
    ['P85', 'Cobh & Great Island', 'Satellite Towns'],
    ['P31', 'Ballincollig Area', 'Satellite Towns'],
    ['P43', 'Carrigaline Area', 'Satellite Towns'],
    ['P51', 'Mallow Area', 'North Cork'],
    ['P61', 'Fermoy Area', 'North Cork'],
    ['P72', 'West Cork Area', 'West Cork'],
    ['P75', 'West Cork Area', 'West Cork'],
    ['P81', 'West Cork Area', 'West Cork'],
];
for (const [prefix, microDistrict, macroRegion] of BROAD_EIRCODE_RULES) {
    if (!EIRCODE_PREFIX_MAP.has(prefix)) {
        EIRCODE_PREFIX_MAP.set(prefix, { microDistrict, macroRegion, isRecognized: true });
    }
}

interface FuzzyAliasToken {
    token: string;
    result: NormalizedLocation;
}
const FUZZY_TOKENS_BY_LEN = new Map<number, FuzzyAliasToken[]>();
{
    const seenPerToken = new Set<string>();
    for (let dIdx = 0; dIdx < DISTRICT_DEFINITIONS.length; dIdx++) {
        const def = DISTRICT_DEFINITIONS[dIdx];
        const result = COMPILED_DISTRICTS[dIdx].result;
        for (const alias of def.aliases) {
            for (const aToken of alias.split(/\s+/)) {
                if (aToken.length < 5) continue;
                const dedupeKey = `${aToken}\0${def.canonicalName}`;
                if (seenPerToken.has(dedupeKey)) continue;
                seenPerToken.add(dedupeKey);
                let bucket = FUZZY_TOKENS_BY_LEN.get(aToken.length);
                if (!bucket) {
                    bucket = [];
                    FUZZY_TOKENS_BY_LEN.set(aToken.length, bucket);
                }
                bucket.push({ token: aToken, result });
            }
        }
    }
}

const ADDRESS_CACHE_MAX = 4000;
const addressCache = new Map<string, NormalizedLocation>();

function computeNormalizedCorkAddress(rawAddr: string, rawEir: string): NormalizedLocation {
    // 1. Check direct exact match against precompiled Cork district patterns
    if (rawAddr) {
        for (let i = 0; i < COMPILED_DISTRICTS.length; i++) {
            if (COMPILED_DISTRICTS[i].regex.test(rawAddr)) {
                return COMPILED_DISTRICTS[i].result;
            }
        }

        // 2. Fast-path reject + ordered check for explicitly outside Cork counties
        if (OUTSIDE_COUNTIES_ANY_RE.test(rawAddr)) {
            for (let i = 0; i < COMPILED_OUTSIDE_COUNTIES.length; i++) {
                if (COMPILED_OUTSIDE_COUNTIES[i].regex.test(rawAddr)) {
                    return COMPILED_OUTSIDE_COUNTIES[i].result;
                }
            }
        }
    }

    // 3. Check Eircode prefix mapping in O(1)
    if (rawEir.length >= 3) {
        const byPrefix = EIRCODE_PREFIX_MAP.get(rawEir.substring(0, 3));
        if (byPrefix) return byPrefix;
    }

    // 4. Token-level Fuzzy Matching for Cork typos (e.g. "duglas" -> "douglas", "midelton" -> "midleton")
    if (rawAddr) {
        const tokens = sanitizeAddressTokens(rawAddr);
        let bestResult: NormalizedLocation | null = null;
        let minDistance = Infinity;

        outer: for (let t = 0; t < tokens.length; t++) {
            const token = tokens[t];
            const len = token.length;
            if (len < 5) continue; // Skip short tokens for fuzzy safety

            for (let delta = -1; delta <= 1; delta++) {
                const bucket = FUZZY_TOKENS_BY_LEN.get(len + delta);
                if (!bucket) continue;
                for (let b = 0; b < bucket.length; b++) {
                    const entry = bucket[b];
                    const dist = levenshteinDistance(token, entry.token, 1);
                    if (dist <= 1 && dist < minDistance) {
                        minDistance = dist;
                        bestResult = entry.result;
                        if (dist === 0) break outer;
                    }
                }
            }
        }

        if (bestResult && minDistance <= 1) {
            return bestResult;
        }

        // 5. Fallback: Contains "cork"
        if (rawAddr.includes('cork')) {
            return OTHER_CORK_LOCATION;
        }
    }

    return UNSPECIFIED_ADDRESS;
}

// ─── Core Address Normalization Engine ────────────────────────

export function normalizeCorkAddress(address: string | null, eircode: string | null): NormalizedLocation {
    const rawAddr = (address || '').toLowerCase().trim();
    const rawEir = (eircode || '').toUpperCase().replace(/\s+/g, '').trim();

    if (!rawAddr && !rawEir) {
        return UNKNOWN_NOT_PROVIDED;
    }

    const cacheKey = `${rawAddr}\0${rawEir}`;
    const cached = addressCache.get(cacheKey);
    if (cached) return cached;

    const result = computeNormalizedCorkAddress(rawAddr, rawEir);
    if (addressCache.size >= ADDRESS_CACHE_MAX) {
        const oldestKey = addressCache.keys().next().value;
        if (oldestKey !== undefined) addressCache.delete(oldestKey);
    }
    addressCache.set(cacheKey, result);
    return result;
}

// ─── District Classification Helper ──────────────────────────

const UNKNOWN_DISTRICTS = new Set([
    'Unknown / Not Provided',
    'Unspecified Address',
    'Other Cork Location',
]);

export function isUnknownDistrict(district: string | null | undefined): boolean {
    if (!district) return true;
    return UNKNOWN_DISTRICTS.has(district) || district.startsWith('Outside Cork');
}

// ─── Export Helpers ───────────────────────────────────────────

export interface CopyEmailsResult {
    copied: number;
    skippedOptOut: number;
}

export async function copyEmailsToClipboard(
    emails: string[],
    optedOut?: ReadonlySet<string>,
): Promise<CopyEmailsResult> {
    const uniqueValid = Array.from(
        new Set(emails.map(e => e.trim().toLowerCase()).filter(e => Boolean(e) && e.includes('@'))),
    );
    const allowed: string[] = [];
    let skippedOptOut = 0;
    for (const email of uniqueValid) {
        if (optedOut?.has(email)) {
            skippedOptOut++;
        } else {
            allowed.push(email);
        }
    }
    if (allowed.length === 0) {
        return { copied: 0, skippedOptOut };
    }
    await navigator.clipboard.writeText(allowed.join('; '));
    return { copied: allowed.length, skippedOptOut };
}

/** Text that a spreadsheet would run as a formula when it opens the CSV (CWE-1236) */
const CSV_FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One quoted CSV field. Names and addresses come from a public form, so text that starts like a
 * formula gets a leading apostrophe: Excel, Sheets and LibreOffice then show it as plain text.
 */
export function csvField(value: string | null | undefined): string {
    const text = value ?? '';
    const safe = CSV_FORMULA_START.test(text) ? `'${text}` : text;
    return `"${safe.replace(/"/g, '""')}"`;
}

export function exportCustomCSV(enrollments: EnrollmentWithRelations[], filename = 'crm_export.csv') {
    if (enrollments.length === 0) return;
    
    const headers = [
        'Student ID',
        'First Name',
        'Last Name',
        'Email',
        'Phone',
        'Address',
        'Eircode',
        'Normalized District',
        'Macro Region',
        'Date of Birth',
        'Course Name',
        'Course Variant',
        'Status',
        'Priority',
        'Date Registered',
        'Invited Date',
        'Confirmed Date',
        'Completed Date',
        'Notes'
    ];

    const rows = enrollments.map(e => {
        const s = e.students;
        const c = e.courses;
        const norm = normalizeCorkAddress(s?.address || null, s?.eircode || null);
        const variant = cleanVariant(c?.name || '', e.course_variant);

        return [
            s?.id || '',
            csvField(s?.first_name),
            csvField(s?.last_name),
            csvField(s?.email),
            csvField(s?.phone),
            csvField(s?.address),
            csvField(s?.eircode),
            csvField(norm.microDistrict),
            csvField(norm.macroRegion),
            s?.dob ? formatDateDMY(s.dob) : '',
            csvField(c?.name),
            csvField(variant),
            e.status,
            e.is_priority ? 'Yes' : 'No',
            formatDateDMY(e.created_at),
            formatDateDMY(e.invited_date),
            formatDateDMY(e.confirmed_date),
            formatDateDMY(e.completed_date),
            csvField(e.notes)
        ].join(',');
    });

    const csvContent = [headers.join(','), ...rows].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    downloadBlob(blob, filename);
}
