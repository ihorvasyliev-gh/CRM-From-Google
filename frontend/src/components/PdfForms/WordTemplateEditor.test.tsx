import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PizZip from 'pizzip';
import WordTemplateEditor from './WordTemplateEditor';

const saveMutate = vi.fn();

vi.mock('../../hooks/usePdfForms', async importOriginal => {
    const actual = await importOriginal<typeof import('../../hooks/usePdfForms')>();
    return {
        ...actual,
        downloadTemplatePdf: vi.fn(),
        useFormUserName: () => 'Anna Staff',
        useSavePdfFormTemplate: () => ({ mutate: saveMutate, isPending: false }),
    };
});

// docx-preview relies on full browser layout APIs; replace with a lightweight placeholder in jsdom
vi.mock('./DocxPreviewCanvas', () => ({
    default: ({ bytes }: { bytes: Uint8Array | null }) => (
        <div data-testid="docx-preview">{bytes ? `docx:${bytes.length}` : 'empty'}</div>
    ),
}));

function makeDocxFile(bodyXml: string, name = 'registration.docx'): File {
    const zip = new PizZip();
    zip.file(
        '[Content_Types].xml',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="xml" ContentType="application/xml"/>' +
            '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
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
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>',
    );
    zip.file(
        'word/document.xml',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
            bodyXml +
            '<w:sectPr/></w:body></w:document>',
    );
    const bytes = zip.generate({ type: 'uint8array' }) as Uint8Array;
    return new File([bytes.slice().buffer], name, {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
}

describe('WordTemplateEditor', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('inspects a Word template with placeholders, lets user skip spreadsheet and save with format=docx', async () => {
        const file = makeDocxFile(
            '<w:p><w:r><w:t>Participant Intake</w:t></w:r></w:p>' +
                '<w:p><w:r><w:t>Name: {firstName} {lastName}</w:t></w:r></w:p>' +
                '<w:p><w:r><w:t>Email: {email}</w:t></w:r></w:p>',
        );

        render(
            <WordTemplateEditor
                template={null}
                initialFile={file}
                onBack={vi.fn()}
                onChooseAnother={vi.fn()}
                onSaved={vi.fn()}
            />,
        );

        expect(await screen.findByText(/3 placeholders found/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /Skip: use the placeholders as they are/ }));

        expect(await screen.findByDisplayValue('Participant Intake')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /First Name/ })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Last Name/ })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Email/ })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
        await waitFor(() => expect(saveMutate).toHaveBeenCalledTimes(1));
        const payload = saveMutate.mock.calls[0][0];
        expect(payload.pdf).toBe(file);
        expect(payload.draft.name).toBe('Participant Intake');
        expect(payload.draft.settings.format).toBe('docx');
        expect(payload.draft.fields).toHaveLength(3);
    });

    it('auto-maps a blank Word form (table cells + checkboxes) from an uploaded CSV spreadsheet', async () => {
        const file = makeDocxFile(
            '<w:p><w:r><w:t>Referral Form</w:t></w:r></w:p>' +
                '<w:tbl>' +
                '<w:tr><w:tc><w:p><w:r><w:t>Full Name:</w:t></w:r></w:p></w:tc><w:tc><w:p/></w:tc></w:tr>' +
                '<w:tr><w:tc><w:p><w:r><w:t>Status:</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>☐ Employed  ☐ Unemployed</w:t></w:r></w:p></w:tc></w:tr>' +
                '</w:tbl>',
            'referral.docx',
        );

        render(
            <WordTemplateEditor
                template={null}
                initialFile={file}
                onBack={vi.fn()}
                onSaved={vi.fn()}
            />,
        );

        expect(await screen.findByText(/1 blank found · 2 checkboxes/)).toBeInTheDocument();
        const csv = new File(['Full Name,Employment\nMary Kelly,Employed\nJohn Murphy,Unemployed\n'], 'people.csv', {
            type: 'text/csv',
        });
        const input = document.querySelector('input[type=file]') as HTMLInputElement;
        fireEvent.change(input, { target: { files: [csv] } });

        expect(await screen.findByText(/Matched 1 text field and 1 checkbox question/)).toBeInTheDocument();
        expect(screen.getByText(/Live preview \(filled with example row\)/)).toBeInTheDocument();
    });
});
