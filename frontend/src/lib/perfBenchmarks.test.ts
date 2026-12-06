import { describe, it, expect } from 'vitest';
import { normalizeCorkAddress } from '../components/Analytics/analyticsUtils';
import { levenshteinDistance } from './similarity';
import { sortColumn } from '../components/EnrollmentBoard/boardSort';
import { sortOutcomeRows } from './outcomeSort';
import { filterTodos, sortTodos, type AdminTodo } from './todos';
import { matchesSearch } from './searchUtils';
import type { EnrollmentRow } from '../hooks/useEnrollments';

/**
 * Deterministic synthetic micro-benchmarks for hot frontend JS paths (P0-0).
 * Logs elapsed ms so before/after improvements are directly comparable across sprints.
 */
describe('performance micro-benchmarks (5k scale)', () => {
    it('benchmarks normalizeCorkAddress on 2,000 mixed Cork / typo / unknown addresses', () => {
        const samples: Array<[string | null, string | null]> = [
            ['14 Main Street, Douglas, Cork', 'T12 AB34'],
            ['Apt 3, Ballincollig Town Centre', 'P31 XY12'],
            ['22 Oakwood Estate, Duglas', null], // fuzzy typo -> Douglas
            ['99 Unknown Boreen, Somewhere Rural', null], // worst-case miss
            ['5 Riverview, Galway City', 'H91 K123'], // outside county
            ['7 Station Road, Midelton', null], // fuzzy typo -> Midleton
            ['44 Blarney Street, Cork', 'T23 CD56'],
            ['', 'P85 EF78'], // Eircode only
            ['Flat 2, Completely Unrecognized Road Name', null], // worst-case miss
            ['18 Harbour View, Carrigaline, Co. Cork', 'P43 GH90'],
        ];

        const batch: Array<[string | null, string | null]> = [];
        for (let i = 0; i < 2000; i++) {
            const [addr, eir] = samples[i % samples.length];
            // Add slight house-number variance on half the entries to measure both cold & cached hits
            const variedAddr = addr && i % 2 === 0 ? `${i} ${addr}` : addr;
            batch.push([variedAddr, eir]);
        }

        const t0 = performance.now();
        let recognized = 0;
        for (const [addr, eir] of batch) {
            if (normalizeCorkAddress(addr, eir).isRecognized) recognized++;
        }
        const elapsedMs = performance.now() - t0;

        // Warm-cache pass (simulating repeated Analytics/DrillDown filtering on the same cohort)
        const tWarm = performance.now();
        for (const [addr, eir] of batch) {
            normalizeCorkAddress(addr, eir);
        }
        const warmMs = performance.now() - tWarm;
        console.info(
            `[perf-bench] normalizeCorkAddress (2,000 calls): cold=${elapsedMs.toFixed(1)} ms, warm=${warmMs.toFixed(2)} ms (recognized=${recognized})`,
        );

        // Correctness sanity checks
        expect(normalizeCorkAddress('22 Oakwood Estate, Duglas', null).microDistrict).toBe('Douglas');
        expect(normalizeCorkAddress('5 Riverview, Galway City', 'H91 K123').macroRegion).toBe('Outside Cork');
        expect(recognized).toBeGreaterThan(1000);
    });

    it('benchmarks levenshteinDistance on 10,000 token pairs', () => {
        const pairs: Array<[string, string]> = [
            ['douglas', 'duglas'],
            ['ballincollig', 'balincolig'],
            ['carrigaline', 'carrigline'],
            ['bishopstown', 'bishops'],
            ['blackrock', 'blackrock'],
        ];
        const t0 = performance.now();
        let total = 0;
        for (let i = 0; i < 10_000; i++) {
            const [a, b] = pairs[i % pairs.length];
            total += levenshteinDistance(a, b);
        }
        const elapsedMs = performance.now() - t0;
        console.info(`[perf-bench] levenshteinDistance (10,000 pairs): ${elapsedMs.toFixed(1)} ms`);
        expect(total).toBeGreaterThan(0);
    });

    it('benchmarks sortColumn on 3,000 invited enrollments', () => {
        const rows: EnrollmentRow[] = Array.from({ length: 3000 }, (_, i) => ({
            id: `e-${i}`,
            student_id: `s-${i}`,
            course_id: `c-${i % 10}`,
            status: 'invited',
            is_priority: i % 15 === 0,
            created_at: `2026-0${(i % 9) + 1}-${String((i % 28) + 1).padStart(2, '0')}T10:00:00Z`,
            invited_date: `2026-0${(i % 9) + 1}-${String((i % 28) + 1).padStart(2, '0')}`,
            invited_dates: [
                `2026-0${((i + 2) % 9) + 1}-15`,
                `2026-0${(i % 9) + 1}-10`,
            ],
            students: {
                id: `s-${i}`,
                first_name: `First${3000 - i}`,
                last_name: `Last${i % 100}`,
                email: `student${i}@example.ie`,
                phone: `+35387${String(i).padStart(7, '0')}`,
            },
            courses: { id: `c-${i % 10}`, name: `Course ${i % 10}` },
        }) as unknown as EnrollmentRow);

        const t0 = performance.now();
        const byDate = sortColumn(rows, 'invited', 'date-asc');
        const byName = sortColumn(rows, 'invited', 'name');
        const elapsedMs = performance.now() - t0;
        console.info(`[perf-bench] sortColumn (3,000 rows x2): ${elapsedMs.toFixed(1)} ms`);

        expect(byDate).toHaveLength(3000);
        expect(byName).toHaveLength(3000);
        expect(byDate[0].is_priority).toBe(true);
    });

    it('benchmarks sortOutcomeRows on 2,500 graduate records', () => {
        const rows = Array.from({ length: 2500 }, (_, i) => ({
            id: `g-${i}`,
            first_name: `Grad${i}`,
            last_name: `Murphy${2500 - i}`,
            email: `grad${i}@example.ie`,
            courses: ['Safe Pass', `Course ${i % 8}`],
            updated_at: `2026-0${(i % 9) + 1}-${String((i % 28) + 1).padStart(2, '0')}T12:00:00Z`,
            completed_date: `2026-0${(i % 9) + 1}-${String((i % 28) + 1).padStart(2, '0')}`,
            tracking_status: (i % 3 === 0 ? 'responded' : i % 3 === 1 ? 'pending' : 'not_contacted') as 'responded' | 'pending' | 'not_contacted',
            is_working: i % 6 === 0,
            employment_type: i % 6 === 0 ? 'full_time' : null,
            called_no_answer_at: i % 5 === 0 ? '2026-05-01T10:00:00Z' : null,
            sent_at: '2026-04-01T10:00:00Z',
        }));

        const t0 = performance.now();
        const sorted = sortOutcomeRows(rows, { key: 'name', dir: 'asc' }, r => r);
        const byComp = sortOutcomeRows(rows, { key: 'completed', dir: 'desc' }, r => r);
        const elapsedMs = performance.now() - t0;
        console.info(`[perf-bench] sortOutcomeRows (2,500 rows x2): ${elapsedMs.toFixed(1)} ms`);

        expect(sorted).toHaveLength(2500);
        expect(byComp).toHaveLength(2500);
    });

    it('benchmarks filterTodos + sortTodos + matchesSearch on 3,000 items', () => {
        const todos: AdminTodo[] = Array.from({ length: 3000 }, (_, i) => ({
            id: `t-${i}`,
            title: `Book Safe Pass room ${i} for Douglas cohort`,
            description: i % 2 === 0 ? 'Check certificates and attendance sheets' : '',
            status: i % 4 === 0 ? 'done' : i % 4 === 1 ? 'in_progress' : 'open',
            priority: i % 10 === 0 ? 'urgent' : i % 5 === 0 ? 'high' : 'normal',
            category: i % 2 === 0 ? 'booking' : 'course',
            is_pinned: i % 50 === 0,
            due_date: `2026-0${(i % 9) + 1}-${String((i % 28) + 1).padStart(2, '0')}`,
            course_id: null,
            course_date: null,
            student_id: null,
            assignee_id: null,
            created_by: null,
            completed_by: null,
            completed_at: null,
            checklist: [],
            created_at: `2026-01-${String((i % 28) + 1).padStart(2, '0')}T09:00:00Z`,
            updated_at: `2026-01-${String((i % 28) + 1).padStart(2, '0')}T09:00:00Z`,
            courses: { id: 'c-1', name: 'Safe Pass' },
            students: { id: 's-1', first_name: 'Aoife', last_name: 'Byrne' },
            comment_count: 0,
        }));

        const t0 = performance.now();
        const filtered = filterTodos(todos, {
            tab: 'active',
            search: 'douglas safe',
            category: 'all',
            assignee: 'all',
            focus: 'all',
        }, undefined, new Map(), '2026-05-15');
        const sorted = sortTodos(filtered, 'active', '2026-05-15');
        let searchHits = 0;
        for (const item of todos) {
            if (matchesSearch({
                firstName: item.students?.first_name,
                lastName: item.students?.last_name,
                course: item.courses?.name,
                phone: '+353871234567',
            }, 'aoife safe 087')) searchHits++;
        }
        const elapsedMs = performance.now() - t0;
        console.info(`[perf-bench] filterTodos+sortTodos+matchesSearch (3,000 items): ${elapsedMs.toFixed(1)} ms (filtered=${sorted.length})`);

        expect(sorted.length).toBeGreaterThan(0);
        expect(searchHits).toBe(3000);
    });
});
