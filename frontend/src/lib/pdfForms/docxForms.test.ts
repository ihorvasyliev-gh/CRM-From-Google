import { describe, expect, it } from 'vitest';
import PizZip from 'pizzip';
import { parseXml, serializeXml, wordTextOf } from './ooxml';
import { inspectDocx } from './docxInspect';
import { autoMapDocxFields, initialDocxFields, remapDocxRevision } from './docxAutoMap';
import { fillDocxRow, generateDocxForms } from './docxFill';
import { tableToSheet } from './excel';
import { planRows, templateColumns } from './plan';
import { matchColumns } from './source';
import { DEFAULT_SETTINGS, type ChoiceField, type TextField } from './types';

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

function makeDocx(bodyInner: string, extraParts: Record<string, string> = {}): Uint8Array {
    const zip = new PizZip();
    const hasHeader = Object.keys(extraParts).some(k => k.includes('header'));
    const rels = hasHeader
        ? '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>'
        : '';
    const sectPr = hasHeader
        ? '<w:sectPr><w:headerReference w:type="default" r:id="rId1"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>'
        : '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>';

    zip.file(
        '[Content_Types].xml',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="xml" ContentType="application/xml"/>' +
            '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
            (hasHeader ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : '') +
            '</Types>',
    );
    zip.file(
        '_rels/.rels',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
            '</Relationships>',
    );
    zip.file(
        'word/_rels/document.xml.rels',
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
    );
    zip.file(
        'word/document.xml',
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W_NS}><w:body>${bodyInner}${sectPr}</w:body></w:document>`,
    );
    for (const [path, content] of Object.entries(extraParts)) {
        zip.file(path, content);
    }
    return zip.generate({ type: 'uint8array' }) as Uint8Array;
}

function readDocxText(bytes: Uint8Array, part = 'word/document.xml'): string {
    const zip = new PizZip(bytes);
    const xml = zip.file(part)?.asText() ?? '';
    return wordTextOf(parseXml(xml).root ?? undefined, { includeWingdingsBox: true });
}

describe('ooxml parser/serializer', () => {
    it('round-trips namespaces, entities, comments, processing instructions and self-closing tags', () => {
        const xml =
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<!-- sample --><w:document xmlns:w="http://example.com"><w:body><w:p><w:r><w:t xml:space="preserve">Tom &amp; Jerry &lt;1&gt;</w:t><w:br/></w:r></w:p></w:body></w:document>';
        const parsed = parseXml(xml);
        expect(serializeXml(parsed)).toBe(xml);
    });
});

describe('Word (.docx) forms with {placeholders}', () => {
    // Includes split XML runs (as Word produces with spellcheck) and spaces/punctuation in tags
    const tpl = makeDocx(
        '<w:p><w:r><w:t>SICAP Participant Registration</w:t></w:r></w:p>' +
            '<w:p><w:r><w:t xml:space="preserve">Name: </w:t></w:r><w:r><w:t>{</w:t></w:r><w:r><w:t>firstName</w:t></w:r><w:r><w:t>} {lastName}</w:t></w:r></w:p>' +
            '<w:p><w:r><w:t>Email: {Email Address}</w:t></w:r></w:p>' +
            '<w:p><w:r><w:t>Phone: {phone}</w:t></w:r></w:p>' +
            '<w:p><w:r><w:t>DOB: {D.O.B.}</w:t></w:r></w:p>' +
            '<w:p><w:r><w:t>Staff: {staffName}</w:t></w:r></w:p>',
    );

    it('detects split placeholders, tags with spaces/dots, and sets smart defaults & aliases', async () => {
        const layout = await inspectDocx(tpl, 'reg.docx');
        expect(layout.hasTags).toBe(true);
        expect(layout.title).toBe('SICAP Participant Registration');
        expect(layout.tags).toEqual(['firstName', 'lastName', 'Email Address', 'phone', 'D.O.B.', 'staffName']);

        const init = initialDocxFields(layout);
        expect(init.fields).toHaveLength(6);
        expect(init.aliases.firstName).toContain('First Name');
        expect(init.aliases.lastName).toContain('Last Name');
        expect(init.fields.find(f => f.name === 'Staff Name')?.source).toBe('{user}');
    });

    it('auto-maps spreadsheet columns, fills Cyrillic & Irish names, and generates separate + combined .docx', async () => {
        const layout = await inspectDocx(tpl, 'reg.docx');
        const init = initialDocxFields(layout);
        const sheet = tableToSheet(
            [
                ['Full Name', 'Email Address', 'Mobile', 'Date of Birth'],
                ['Seán O’Brien', 'sean@example.ie', '871234567', '03/03/2003'],
                ['Олена Коваленко', 'olena@example.ie', '0861112222', '15/08/1995'],
            ],
            'people.xlsx',
        );

        const mapped = autoMapDocxFields(layout, init.fields, sheet, init.aliases);
        expect(mapped.fields.find(f => f.name === 'First Name')?.source).toBe('{Full Name|first}');
        expect(mapped.fields.find(f => f.name === 'Last Name')?.source).toBe('{Full Name|last}');
        expect(mapped.fields.find(f => f.name === 'Phone')?.source).toBe('{Mobile|phone}');
        expect(mapped.fields.find(f => f.name === 'D.O.B.')?.source).toBe('{Date of Birth|date}');

        const settings = { ...DEFAULT_SETTINGS, format: 'docx' as const };
        const cols = matchColumns(templateColumns(mapped.fields, settings), sheet.headers, mapped.aliases);
        const plans = planRows(mapped.fields, settings, sheet, cols, 'Registration', { user: 'Anna Staff' });
        expect(plans.map(p => p.fileName)).toEqual(['Seán O’Brien.docx', 'Олена Коваленко.docx']);

        const out = await generateDocxForms(tpl, mapped.fields, settings, plans, {
            separate: true,
            combined: true,
            baseName: 'Registration 2026-12-10',
        });

        expect(out.files.map(f => f.name)).toEqual([
            'Registration 2026-12-10.zip',
            'Registration 2026-12-10 (all 2).docx',
        ]);

        // Inspect separate files inside ZIP
        const zipBuf = await out.files[0].blob.arrayBuffer();
        const zip = new PizZip(zipBuf);
        const seanBytes = zip.file('Seán O’Brien.docx')!.asUint8Array();
        const seanText = readDocxText(seanBytes);
        expect(seanText).toContain('Name: Seán O’Brien');
        expect(seanText).toContain('Email: sean@example.ie');
        expect(seanText).toContain('Phone: 0871234567');
        expect(seanText).toContain('DOB: 03/03/2003');
        expect(seanText).toContain('Staff: Anna Staff');

        // Inspect combined .docx (contains both people + page break)
        const combinedBytes = new Uint8Array(await out.files[1].blob.arrayBuffer());
        const combinedText = readDocxText(combinedBytes);
        expect(combinedText).toContain('Seán O’Brien');
        expect(combinedText).toContain('Олена Коваленко');
        const combinedXml = new PizZip(combinedBytes).file('word/document.xml')!.asText();
        expect(combinedXml).toContain('<w:br w:type="page"/>');
    });

    it('preserves per-row header placeholders when combining into one .docx', async () => {
        const withHeader = makeDocx(
            '<w:p><w:r><w:t>Body for {Name}</w:t></w:r></w:p>',
            {
                'word/header1.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${W_NS}><w:p><w:r><w:t>Header: {Name}</w:t></w:r></w:p></w:hdr>`,
            },
        );
        const layout = await inspectDocx(withHeader);
        const init = initialDocxFields(layout);
        const sheet = tableToSheet([['Name'], ['Alice'], ['Bob']], 'a.csv');
        const settings = { ...DEFAULT_SETTINGS, format: 'docx' as const };
        const cols = matchColumns(templateColumns(init.fields, settings), sheet.headers, init.aliases);
        const plans = planRows(init.fields, settings, sheet, cols, 'Doc');

        const res = await generateDocxForms(withHeader, init.fields, settings, plans, {
            separate: false,
            combined: true,
            baseName: 'Doc',
        });
        const mergedZip = new PizZip(await res.files[0].blob.arrayBuffer());
        const headerXmls = mergedZip.file(/^word\/.*header.*\.xml$/).map(f => f.asText()).join('\n');
        expect(headerXmls).toContain('Header: Alice');
        expect(headerXmls).toContain('Header: Bob');
    });
});

describe('Plain blank Word (.docx) forms (tables, blanks, SDTs, legacy fields, checkboxes)', () => {
    const blankForm = makeDocx(
        '<w:p><w:r><w:t>Community Group Form</w:t></w:r></w:p>' +
            // Table with label cell + empty answer cell, label + blank paragraph, and checkbox row
            '<w:tbl>' +
            '<w:tr><w:tc><w:p><w:r><w:t>Organisation Name:</w:t></w:r></w:p></w:tc><w:tc><w:p/></w:tc></w:tr>' +
            '<w:tr><w:tc><w:p><w:r><w:t>Address:</w:t></w:r></w:p><w:p/></w:tc><w:tc><w:p><w:r><w:t>Email:</w:t></w:r></w:p></w:tc><w:tc><w:p/></w:tc></w:tr>' +
            '<w:tr><w:tc><w:p><w:r><w:t>Gender (select one):</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>☐ Male   ☐ Female   ☐ Other</w:t></w:r></w:p></w:tc></w:tr>' +
            '</w:tbl>' +
            // Inline underscore & date blanks
            '<w:p><w:r><w:t>Contact Person: _______________   Date: __/__/20__</w:t></w:r></w:p>' +
            // Modern SDT text control & SDT checkbox
            '<w:p><w:sdt><w:sdtPr><w:id w:val="101"/><w:alias w:val="Eircode"/><w:showingPlcHdr/><w:text/></w:sdtPr><w:sdtContent><w:r><w:rPr><w:rStyle w:val="PlaceholderText"/></w:rPr><w:t>Click here</w:t></w:r></w:sdtContent></w:sdt></w:p>' +
            '<w:p><w:sdt><w:sdtPr><w:id w:val="102"/><w:alias w:val="Consent"/><w14:checkbox><w14:checked w14:val="0"/></w14:checkbox></w:sdtPr><w:sdtContent><w:r><w:t>☐</w:t></w:r></w:sdtContent></w:sdt><w:r><w:t> Yes</w:t></w:r></w:p>' +
            // Legacy FORMTEXT + FORMCHECKBOX
            '<w:p><w:r><w:t>Notes: </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="NotesField"/><w:textInput/></w:ffData></w:fldChar></w:r><w:r><w:instrText> FORMTEXT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>     </w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
    );

    it('discovers cells, inline blanks, SDTs, legacy fields and checkboxes and fills them accurately', async () => {
        const layout = await inspectDocx(blankForm, 'group.docx');
        expect(layout.hasTags).toBe(false);
        expect(layout.textSpots.map(s => s.label)).toEqual(
            expect.arrayContaining(['Organisation Name', 'Address', 'Email', 'Contact Person', 'Date', 'Eircode', 'Notes']),
        );
        expect(layout.checkboxSpots.map(c => c.label)).toEqual(
            expect.arrayContaining(['Male', 'Female', 'Other', 'Consent']),
        );

        const init = initialDocxFields(layout);
        const genderField = init.fields.find((f): f is ChoiceField => f.kind === 'choice' && f.options.length === 3)!;
        expect(genderField.single).toBe(true);

        const sheet = tableToSheet(
            [
                ['Organisation Name', 'Address', 'Email', 'Gender', 'Contact Person', 'Date', 'Eircode', 'Notes'],
                ['Men’s Shed', '10 Main St\nCork', 'shed@cork.ie', 'Female', 'Mary Murphy', '12/05/2026', 'T23 TR7A', 'Needs ramp'],
            ],
            'groups.xlsx',
        );
        const mapped = autoMapDocxFields(layout, init.fields, sheet);

        // Also tick the Consent SDT checkbox explicitly via a fixed value
        const consentChoice = mapped.fields.find((f): f is ChoiceField => f.kind === 'choice' && f.options.some(o => o.label === 'Consent'))!;
        consentChoice.source = 'Consent';

        const settings = { ...DEFAULT_SETTINGS, format: 'docx' as const, mark: 'tick' as const };
        const cols = matchColumns(templateColumns(mapped.fields, settings), sheet.headers, mapped.aliases);
        const plan = planRows(mapped.fields, settings, sheet, cols, 'Group')[0];

        const filled = await fillDocxRow(blankForm, mapped.fields, plan.values, settings);
        const text = readDocxText(filled.bytes);
        expect(text).toContain('Men’s Shed');
        expect(text).toContain('10 Main St\nCork');
        expect(text).toContain('shed@cork.ie');
        expect(text).toContain('☐ Male   ☑ Female   ☐ Other');
        expect(text).toContain('Contact Person: Mary Murphy');
        expect(text).toContain('Date: 12/05/2026');
        expect(text).toContain('T23 TR7A');
        expect(text).toContain('Needs ramp');

        // PlaceholderText style & showingPlcHdr removed on filled SDT, and w14:checked flipped to 1
        const xml = new PizZip(filled.bytes).file('word/document.xml')!.asText();
        expect(xml).not.toContain('showingPlcHdr');
        expect(xml).not.toContain('PlaceholderText');
        expect(xml).toContain('w14:val="1"');
    });

    it('keeps inline underscore blanks intact when a row value is empty, and uses cross mark when configured', async () => {
        const layout = await inspectDocx(blankForm);
        const init = initialDocxFields(layout);
        const contactField = init.fields.find((f): f is TextField => f.kind === 'text' && f.name === 'Contact Person')!;
        const genderField = init.fields.find((f): f is ChoiceField => f.kind === 'choice' && f.options.length === 3)!;
        const maleId = genderField.options.find(o => o.label === 'Male')!.id;

        const filled = await fillDocxRow(
            blankForm,
            [contactField, genderField],
            {
                [contactField.id]: { kind: 'text', text: '' },
                [genderField.id]: { kind: 'choice', ticked: [maleId] },
            },
            { ...DEFAULT_SETTINGS, format: 'docx', mark: 'cross' },
        );
        const text = readDocxText(filled.bytes);
        expect(text).toContain('Contact Person: _______________');
        expect(text).toContain('☒ Male   ☐ Female   ☐ Other');
    });

    it('remaps fields across a new revision of a Word template', async () => {
        const v1 = makeDocx('<w:p><w:r><w:t>{firstName} {email}</w:t></w:r></w:p>');
        const v2 = makeDocx('<w:p><w:r><w:t>{firstName} {email} {eircode}</w:t></w:r></w:p>');
        const l1 = await inspectDocx(v1);
        const init1 = initialDocxFields(l1);
        init1.fields[0].source = '{Given Name}';

        const l2 = await inspectDocx(v2);
        const rev = remapDocxRevision(init1.fields, l2);
        expect(rev.kept).toBe(2);
        expect(rev.added).toBe(1);
        expect(rev.missing).toBe(0);
        expect(rev.fields.find(f => f.name === 'First Name')?.source).toBe('{Given Name}');
        expect(rev.fields.some(f => f.name === 'Eircode')).toBe(true);
    });
});
