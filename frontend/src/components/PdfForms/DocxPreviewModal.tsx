import { useState } from 'react';
import { Download, Eye, Loader2 } from 'lucide-react';
import Modal from '../ui/Modal';
import { Button } from '../ui/Button';
import { calloutCls } from '../ui/styles';
import { downloadBlob } from '../../lib/download';
import { DOCX_MIME } from '../../hooks/usePdfForms';
import DocxPreviewCanvas from './DocxPreviewCanvas';

interface DocxPreviewModalProps {
    open: boolean;
    onClose: () => void;
    title: string;
    fileName: string;
    /** Filled .docx bytes; null while being built */
    bytes: Uint8Array | null;
    warnings?: string[];
    error?: string | null;
}

/** A filled Word (.docx) form, page by page, with zoom and a download button */
export default function DocxPreviewModal({
    open,
    onClose,
    title,
    fileName,
    bytes,
    warnings = [],
    error,
}: DocxPreviewModalProps) {
    const [zoomMode, setZoomMode] = useState<'fit' | 100>('fit');

    return (
        <Modal
            open={open}
            onClose={onClose}
            title={title}
            subtitle={fileName}
            icon={Eye}
            size="3xl"
            footer={
                <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                    <div
                        role="group"
                        aria-label="Preview zoom"
                        className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-surface-elevated border border-border-subtle"
                    >
                        <button
                            type="button"
                            aria-pressed={zoomMode === 'fit'}
                            onClick={() => setZoomMode('fit')}
                            className={`h-7 px-2.5 rounded-md text-xs font-semibold transition-all ${
                                zoomMode === 'fit'
                                    ? 'bg-surface text-primary shadow-xs ring-1 ring-border-subtle'
                                    : 'text-muted hover:text-primary'
                            }`}
                        >
                            Fit
                        </button>
                        <button
                            type="button"
                            aria-pressed={zoomMode === 100}
                            onClick={() => setZoomMode(100)}
                            className={`h-7 px-2.5 rounded-md text-xs font-semibold transition-all tabular-nums ${
                                zoomMode === 100
                                    ? 'bg-surface text-primary shadow-xs ring-1 ring-border-subtle'
                                    : 'text-muted hover:text-primary'
                            }`}
                        >
                            100%
                        </button>
                    </div>
                    <div className="flex items-center gap-2 ml-auto">
                        <Button variant="ghost" onClick={onClose}>Close</Button>
                        <Button
                            variant="primary"
                            disabled={!bytes}
                            onClick={() => bytes && downloadBlob(new Blob([bytes as BlobPart], { type: DOCX_MIME }), fileName)}
                        >
                            <Download size={15} /> Download .docx
                        </Button>
                    </div>
                </div>
            }
        >
            <div className="space-y-4">
                {warnings.length > 0 && (
                    <ul className={`${calloutCls.warning} text-xs p-3 space-y-1`}>
                        {warnings.map(w => <li key={w}>{w}</li>)}
                    </ul>
                )}
                {error && <div className={`${calloutCls.danger} text-sm p-3`}>{error}</div>}
                {!bytes && !error && (
                    <div className="flex items-center justify-center gap-2 text-sm text-muted py-16">
                        <Loader2 size={18} className="animate-spin" /> Filling the Word document…
                    </div>
                )}
                {open && bytes && (
                    <div className={`bg-surface-elevated/60 rounded-xl p-3 max-h-[68vh] overflow-y-auto ${zoomMode === 100 ? 'overflow-x-auto' : 'overflow-x-hidden'}`}>
                        <DocxPreviewCanvas bytes={bytes} zoom={zoomMode} />
                    </div>
                )}
            </div>
        </Modal>
    );
}
