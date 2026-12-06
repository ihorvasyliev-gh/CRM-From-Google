#!/usr/bin/env node
/**
 * Production bundle size & static-import leak report for CCP CRM.
 * Run via `npm run build:report` (or `node scripts/bundle-report.mjs [--strict]`).
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const DIST_ASSETS = path.resolve(process.cwd(), 'dist/assets');
const strict = process.argv.includes('--strict');

if (!fs.existsSync(DIST_ASSETS)) {
    console.error(`[bundle-report] ${DIST_ASSETS} not found. Run "npm run build" first.`);
    process.exit(1);
}

const files = fs.readdirSync(DIST_ASSETS).filter(f => f.endsWith('.js') || f.endsWith('.css'));

const stats = files.map(file => {
    const full = path.join(DIST_ASSETS, file);
    const buf = fs.readFileSync(full);
    const gzip = zlib.gzipSync(buf, { level: 9 }).length;
    const text = file.endsWith('.js') ? buf.toString('utf8') : '';
    const staticImports = file.endsWith('.js')
        ? [...text.matchAll(/from"\.\/([^"]+\.js)"/g)].map(m => m[1])
        : [];
    return {
        file,
        ext: path.extname(file),
        raw: buf.length,
        gzip,
        staticImports,
    };
});

const byFile = new Map(stats.map(s => [s.file, s]));

function findChunk(prefix) {
    return stats.find(s => s.ext === '.js' && s.file.startsWith(`${prefix}-`));
}

function transitiveDeps(entryFile) {
    const visited = new Set();
    const stack = [entryFile];
    while (stack.length > 0) {
        const cur = stack.pop();
        if (!cur || visited.has(cur)) continue;
        visited.add(cur);
        const node = byFile.get(cur);
        if (!node) continue;
        for (const dep of node.staticImports) {
            if (!visited.has(dep)) stack.push(dep);
        }
    }
    return [...visited];
}

function fmtKb(bytes) {
    return `${(bytes / 1024).toFixed(1)} kB`;
}

const jsChunks = stats.filter(s => s.ext === '.js');
const cssChunks = stats.filter(s => s.ext === '.css');
const totalJsRaw = jsChunks.reduce((a, b) => a + b.raw, 0);
const totalJsGzip = jsChunks.reduce((a, b) => a + b.gzip, 0);
const totalCssRaw = cssChunks.reduce((a, b) => a + b.raw, 0);
const totalCssGzip = cssChunks.reduce((a, b) => a + b.gzip, 0);

console.log('\n=== CCP CRM Bundle Report ===');
console.log(`JS chunks: ${jsChunks.length} (${fmtKb(totalJsRaw)} raw / ${fmtKb(totalJsGzip)} gzip)`);
console.log(`CSS files: ${cssChunks.length} (${fmtKb(totalCssRaw)} raw / ${fmtKb(totalCssGzip)} gzip)`);

const keyRoutes = ['index', 'App', 'Dashboard', 'EnrollmentBoard', 'StudentList', 'OutcomesList', 'OutreachLists', 'CourseList', 'Analytics', 'Settings', 'PdfForms', 'ChequeRequisitions', 'DocumentGenerator'];

console.log('\nKey route chunks (own size + static transitive closure):');
const rows = [];
for (const name of keyRoutes) {
    const chunk = findChunk(name);
    if (!chunk) continue;
    const deps = transitiveDeps(chunk.file);
    const closureRaw = deps.reduce((sum, f) => sum + (byFile.get(f)?.raw ?? 0), 0);
    const closureGzip = deps.reduce((sum, f) => sum + (byFile.get(f)?.gzip ?? 0), 0);
    rows.push({
        route: name,
        ownRaw: fmtKb(chunk.raw),
        ownGzip: fmtKb(chunk.gzip),
        staticDeps: deps.length - 1,
        closureRaw: fmtKb(closureRaw),
        closureGzip: fmtKb(closureGzip),
    });
}
console.table(rows);

// Known code-splitting leak checks (tracked from PERFORMANCE_PLAN.md P2-1)
const leakRules = [
    { route: 'App', forbiddenPrefix: 'documentUtils-', note: 'App statically imports documentUtils (P2-1: extract staffNameOf)' },
    { route: 'EnrollmentBoard', forbiddenPrefix: 'StudentDetail-', note: 'EnrollmentBoard statically imports StudentDetail (P2-1)' },
    { route: 'StudentList', forbiddenPrefix: 'StudentDetail-', note: 'StudentList statically imports StudentDetail (P2-1)' },
    { route: 'CourseList', forbiddenPrefix: 'editor-', note: 'CourseList statically pulls TipTap editor chunk (P2-1)' },
    { route: 'Settings', forbiddenPrefix: 'editor-', note: 'Settings statically pulls TipTap editor chunk (P2-1)' },
    { route: 'PdfForms', forbiddenPrefix: 'zip-', note: 'PdfForms statically pulls pizzip chunk before file drop (P2-1)' },
];

const detectedLeaks = [];
for (const rule of leakRules) {
    const chunk = findChunk(rule.route);
    if (!chunk) continue;
    const deps = transitiveDeps(chunk.file);
    const hit = deps.find(f => f.startsWith(rule.forbiddenPrefix));
    if (hit) {
        detectedLeaks.push({ ...rule, hit, size: fmtKb(byFile.get(hit)?.gzip ?? 0) });
    }
}

if (detectedLeaks.length > 0) {
    console.log('\nStatic-import leaks detected:');
    for (const leak of detectedLeaks) {
        console.log(`  [LEAK] ${leak.route} -> ${leak.hit} (${leak.size} gzip): ${leak.note}`);
    }
    if (strict) {
        process.exitCode = 1;
    }
} else {
    console.log('\nStatic-import leak check: PASS (0 tracked leaks)');
}
