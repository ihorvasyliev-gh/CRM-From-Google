import { describe, it, expect, vi } from 'vitest';
import { normalizeCorkAddress, copyEmailsToClipboard, isUnknownDistrict, csvField } from './analyticsUtils';

describe('analyticsUtils', () => {
    describe('isUnknownDistrict', () => {
        it('flags unknown, unspecified, and outside-Cork districts', () => {
            expect(isUnknownDistrict(null)).toBe(true);
            expect(isUnknownDistrict('Unknown / Not Provided')).toBe(true);
            expect(isUnknownDistrict('Unspecified Address')).toBe(true);
            expect(isUnknownDistrict('Other Cork Location')).toBe(true);
            expect(isUnknownDistrict('Outside Cork (Dublin)')).toBe(true);
            expect(isUnknownDistrict('Douglas')).toBe(false);
        });
    });

    describe('copyEmailsToClipboard', () => {
        it('excludes opted-out addresses, deduplicates, and joins with semicolons', async () => {
            const writeText = vi.fn().mockResolvedValue(undefined);
            Object.assign(navigator, { clipboard: { writeText } });

            const result = await copyEmailsToClipboard(
                ['Alice@Example.ie', 'bob@example.ie', 'alice@example.ie', 'invalid', ''],
                new Set(['bob@example.ie']),
            );

            expect(result).toEqual({ copied: 1, skippedOptOut: 1 });
            expect(writeText).toHaveBeenCalledWith('alice@example.ie');
        });

        it('does not touch clipboard when every email is opted out or invalid', async () => {
            const writeText = vi.fn().mockResolvedValue(undefined);
            Object.assign(navigator, { clipboard: { writeText } });

            const result = await copyEmailsToClipboard(['bob@example.ie', 'nope'], new Set(['bob@example.ie']));
            expect(result).toEqual({ copied: 0, skippedOptOut: 1 });
            expect(writeText).not.toHaveBeenCalled();
        });
    });

    describe('normalizeCorkAddress', () => {
        it('normalizes exact Cork City districts correctly', () => {
            const res1 = normalizeCorkAddress('12 Grand Parade, City Centre, Cork', null);
            expect(res1.microDistrict).toBe('Cork City Centre');
            expect(res1.macroRegion).toBe('Cork City (Centre)');
            expect(res1.isRecognized).toBe(true);

            const res2 = normalizeCorkAddress('Douglas Road, Cork', null);
            expect(res2.microDistrict).toBe('Douglas');
            expect(res2.macroRegion).toBe('Cork City (South)');
            expect(res2.isRecognized).toBe(true);

            const res3 = normalizeCorkAddress('Watercourse Rd, Blackpool', null);
            expect(res3.microDistrict).toBe('Blackpool');
            expect(res3.macroRegion).toBe('Cork City (North)');

            const res4 = normalizeCorkAddress('Clashduv Road, Togher', null);
            expect(res4.microDistrict).toBe('Togher');
            expect(res4.macroRegion).toBe('Cork City (South)');

            const res5 = normalizeCorkAddress('Silversprings, Mayfield', null);
            expect(res5.microDistrict).toBe('Mayfield');
            expect(res5.macroRegion).toBe('Cork City (North)');
        });

        it('normalizes satellite towns and county Cork locations', () => {
            const res1 = normalizeCorkAddress('Main Street, Ballincollig', null);
            expect(res1.microDistrict).toBe('Ballincollig');
            expect(res1.macroRegion).toBe('Satellite Towns');

            const res2 = normalizeCorkAddress('Midleton, East Cork', null);
            expect(res2.microDistrict).toBe('Midleton');
            expect(res2.macroRegion).toBe('Satellite Towns');

            const res3 = normalizeCorkAddress('Rushbrooke, Cobh', null);
            expect(res3.microDistrict).toBe('Cobh');
            expect(res3.macroRegion).toBe('Satellite Towns');

            const res4 = normalizeCorkAddress('Carrigaline, Janeville', null);
            expect(res4.microDistrict).toBe('Carrigaline');
            expect(res4.macroRegion).toBe('Satellite Towns');

            const res5 = normalizeCorkAddress('Mallow town centre', null);
            expect(res5.microDistrict).toBe('Mallow');
            expect(res5.macroRegion).toBe('North Cork');

            const res6 = normalizeCorkAddress('Bantry, West Cork', null);
            expect(res6.microDistrict).toBe('Skibbereen & West Cork');
            expect(res6.macroRegion).toBe('West Cork');
        });

        it('handles common typos and misspellings via fuzzy matching', () => {
            // "Duglas" -> Douglas
            const res1 = normalizeCorkAddress('Flat 3, Duglas rd', null);
            expect(res1.microDistrict).toBe('Douglas');

            // "Midelton" -> Midleton
            const res2 = normalizeCorkAddress('Midelton co. cork', null);
            expect(res2.microDistrict).toBe('Midleton');

            // "ballincolig" -> Ballincollig
            const res3 = normalizeCorkAddress('innishmore, ballincolig', null);
            expect(res3.microDistrict).toBe('Ballincollig');

            // "ballyfehane" -> Ballyphehane
            const res4 = normalizeCorkAddress('Pearse square, ballyfehane', null);
            expect(res4.microDistrict).toBe('Ballyphehane');

            // "carrigalin" -> Carrigaline
            const res5 = normalizeCorkAddress('herons wood, carrigalin', null);
            expect(res5.microDistrict).toBe('Carrigaline');
        });

        it('identifies areas from Eircodes when address text is absent or ambiguous', () => {
            const resT12 = normalizeCorkAddress(null, 'T12 AB12');
            expect(resT12.macroRegion).toBe('Cork City (South)');

            const resT23 = normalizeCorkAddress(null, 'T23 CD34');
            expect(resT23.macroRegion).toBe('Cork City (North)');

            const resP25 = normalizeCorkAddress(null, 'P25 XY78');
            expect(resP25.macroRegion).toBe('Satellite Towns');

            const resP31 = normalizeCorkAddress(null, 'P31 ZZ99');
            expect(resP31.microDistrict).toBe('Ballincollig');

            const resP85 = normalizeCorkAddress(null, 'P85 AA11');
            expect(resP85.microDistrict).toBe('Cobh');

            const resP51 = normalizeCorkAddress(null, 'P51 BB22');
            expect(resP51.macroRegion).toBe('North Cork');
        });

        it('identifies outside Cork or unknown addresses', () => {
            const resDublin = normalizeCorkAddress('O Connell Street, Dublin 1', null);
            expect(resDublin.macroRegion).toBe('Outside Cork');

            const resUnknown = normalizeCorkAddress(null, null);
            expect(resUnknown.microDistrict).toBe('Unknown / Not Provided');
            expect(resUnknown.isRecognized).toBe(false);
        });
    });
});

describe('csvField', () => {
    it('quotes text and doubles inner quotes', () => {
        expect(csvField('Main St, "The Glen"')).toBe('"Main St, ""The Glen"""');
        expect(csvField(null)).toBe('""');
        expect(csvField(undefined)).toBe('""');
    });

    it('stops text that starts like a formula from running in a spreadsheet', () => {
        expect(csvField('=HYPERLINK("https://x.invalid","Verify")')).toBe('"\'=HYPERLINK(""https://x.invalid"",""Verify"")"');
        expect(csvField('+1+1')).toBe('"\'+1+1"');
        expect(csvField('-2')).toBe('"\'-2"');
        expect(csvField('@SUM(A1)')).toBe('"\'@SUM(A1)"');
        expect(csvField('\tcmd')).toBe('"\'\tcmd"');
    });

    it('leaves ordinary values as they are', () => {
        expect(csvField('087 123 4567')).toBe('"087 123 4567"');
        expect(csvField('Anna-Maria')).toBe('"Anna-Maria"');
    });
});
