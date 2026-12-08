import { describe, it, expect } from 'vitest';
import { buildStudentSearchFilters, isPhoneMatch, matchesSearch } from './searchUtils';

describe('isPhoneMatch', () => {
    it('matches phone digits when query looks like a phone number', () => {
        expect(isPhoneMatch('+353872890084', '087')).toBe(true);
        expect(isPhoneMatch('+353872890084', '0872890084')).toBe(true);
        expect(isPhoneMatch('+353872890084', '353')).toBe(true);
    });

    it('does NOT match when query has too few digits (e.g. "b1ack" → "1")', () => {
        expect(isPhoneMatch('+353872890084', 'b1ack')).toBe(false);
        expect(isPhoneMatch('+353872890084', 'a1b')).toBe(false);
    });

    it('does NOT match when the query contains letters, even if mostly digits (eircode-like "t23y2y")', () => {
        expect(isPhoneMatch('+353857823299', 't23y2y')).toBe(false);
        expect(isPhoneMatch('+353857823299', 'T23A3C7')).toBe(false);
        expect(matchesSearch({ firstName: 'Alana', phone: '+353857823299', eircode: 'T23A3C7' }, 't23y2y')).toBe(false);
    });

    it('returns false for null/undefined phone', () => {
        expect(isPhoneMatch(null, '087')).toBe(false);
        expect(isPhoneMatch(undefined, '087')).toBe(false);
    });

    it('handles raw substring match on phone string', () => {
        expect(isPhoneMatch('+353 087 289 0084', '087')).toBe(true);
    });

    it('handles leading zero stripping for international format', () => {
        // "087" → digits "087" → strip leading 0 → "87" → matches "+353872890084"
        expect(isPhoneMatch('+353872890084', '087')).toBe(true);
    });
});

describe('matchesSearch', () => {
    const student = {
        firstName: 'John',
        lastName: 'Smith',
        email: 'b1ackporff@gmail.com',
        phone: '+353872890084',
        notes: 'Paid deposit',
    };

    it('matches by first name', () => {
        expect(matchesSearch(student, 'john')).toBe(true);
        expect(matchesSearch(student, 'John')).toBe(true);
    });

    it('matches by last name', () => {
        expect(matchesSearch(student, 'smith')).toBe(true);
    });

    it('matches by full name (multi-word)', () => {
        expect(matchesSearch(student, 'John Smith')).toBe(true);
        expect(matchesSearch(student, 'smith john')).toBe(true);
    });

    it('matches by email substring', () => {
        expect(matchesSearch(student, 'b1ack')).toBe(true);
        expect(matchesSearch(student, 'b1ackporff')).toBe(true);
        expect(matchesSearch(student, 'gmail')).toBe(true);
    });

    it('matches by phone number', () => {
        expect(matchesSearch(student, '087')).toBe(true);
        expect(matchesSearch(student, '0872890084')).toBe(true);
    });

    it('matches by notes', () => {
        expect(matchesSearch(student, 'deposit')).toBe(true);
        expect(matchesSearch(student, 'paid')).toBe(true);
    });

    it('does NOT match random text', () => {
        expect(matchesSearch(student, 'xyz123')).toBe(false);
        expect(matchesSearch(student, 'unknown person')).toBe(false);
    });

    it('does NOT false-positive on phone when query is mostly letters', () => {
        // "b1ack" extracts digit "1", but isPhoneMatch guard rejects it
        const other = {
            firstName: 'Alice',
            lastName: 'Wonder',
            email: 'alice@example.com',
            phone: '+353871234567',
            notes: '',
        };
        expect(matchesSearch(other, 'b1ack')).toBe(false);
    });

    it('returns true for empty query', () => {
        expect(matchesSearch(student, '')).toBe(true);
        expect(matchesSearch(student, '   ')).toBe(true);
    });

    it('handles null/undefined fields gracefully', () => {
        const sparse = { firstName: null, lastName: undefined, email: null, phone: null, notes: null };
        expect(matchesSearch(sparse, 'anything')).toBe(false);
        expect(matchesSearch(sparse, '')).toBe(true);
    });

    it('multi-word: ALL words must match', () => {
        expect(matchesSearch(student, 'john deposit')).toBe(true);  // john in name, deposit in notes
        expect(matchesSearch(student, 'john xyz')).toBe(false);     // xyz matches nothing
    });

    describe('Eircode search matching', () => {
        const studentWithEircode = {
            firstName: 'John',
            lastName: 'Smith',
            email: 'john.smith@example.com',
            phone: '0871234567',
            notes: '',
            eircode: 'T23 Y2Y4',
        };

        it('matches eircode exactly', () => {
            expect(matchesSearch(studentWithEircode, 'T23 Y2Y4')).toBe(true);
        });

        it('matches eircode case-insensitively and space-insensitively', () => {
            expect(matchesSearch(studentWithEircode, 't23 y2y4')).toBe(true);
            expect(matchesSearch(studentWithEircode, 'T23Y2Y4')).toBe(true);
            expect(matchesSearch(studentWithEircode, 't23y2y4')).toBe(true);
        });

        it('matches partial eircode', () => {
            expect(matchesSearch(studentWithEircode, 't23')).toBe(true);
            expect(matchesSearch(studentWithEircode, 'y2y4')).toBe(true);
        });
    });

    describe('Address search matching', () => {
        const studentWithAddress = {
            firstName: 'Ihor',
            lastName: 'Vasyliev',
            email: 'ihor@example.com',
            phone: '0872890084',
            notes: '',
            address: '2 Glen view villas Commons road',
            eircode: 'T23 Y2Y4',
        };

        it('matches address by street name or partial address', () => {
            expect(matchesSearch(studentWithAddress, 'Commons')).toBe(true);
            expect(matchesSearch(studentWithAddress, 'glen view')).toBe(true);
            expect(matchesSearch(studentWithAddress, 'Commons road')).toBe(true);
        });
    });

    describe('IRIS ID search matching', () => {
        const studentWithIris = {
            firstName: 'Olena',
            lastName: 'Kovalenko',
            email: 'olena@example.com',
            phone: '0871234567',
            irisId: '26/17-1/00987',
        };

        it('matches full and partial IRIS ID case-insensitively', () => {
            expect(matchesSearch(studentWithIris, '26/17-1/00987')).toBe(true);
            expect(matchesSearch(studentWithIris, '00987')).toBe(true);
            expect(matchesSearch(studentWithIris, 'olena 00987')).toBe(true);
            expect(matchesSearch(studentWithIris, '99999')).toBe(false);
        });
    });
});

describe('buildStudentSearchFilters', () => {
    it('includes iris_id.ilike by default and omits it when includeIrisId is false', () => {
        const withIris = buildStudentSearchFilters('26/17-1/00987');
        expect(withIris).toHaveLength(1);
        expect(withIris[0]).toContain('iris_id.ilike.%26/17-1/00987%');

        const withoutIris = buildStudentSearchFilters('26/17-1/00987', { includeIrisId: false });
        expect(withoutIris).toHaveLength(1);
        expect(withoutIris[0]).not.toContain('iris_id.ilike');
    });
});

