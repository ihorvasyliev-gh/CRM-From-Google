import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    getConfig,
    setConfig,
    resetConfig,
    saveConfig,
    resetEmailConfig,
    onConfigUpdated,
    storeServerConfig,
    clearStoredConfig,
    EMAIL_CONFIG_KEYS,
    DEFAULT_CONFIG,
} from './appConfig';
import { supabase } from './supabase';
import { buildEmailBodyHtml, buildEmailSubject, buildStatusEmailBodyHtml, buildStatusEmailSubject, UNSUBSCRIBE_FOOTER_TEXT, hasUnsubscribeText, convertRgbToHex, convertQuillClassesToInlineStyles, replaceColorSpansWithFontTags } from './emailTemplates';

describe('appConfig', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    describe('getConfig', () => {
        it('returns default config when local storage is empty', () => {
            const config = getConfig();
            expect(config).toEqual(DEFAULT_CONFIG);
        });

        it('returns merged config when valid data is in local storage', () => {
            localStorage.setItem('crm_app_config', JSON.stringify({ emailSubjectFormat: 'Custom Subject' }));
            const config = getConfig();
            expect(config.emailSubjectFormat).toBe('Custom Subject');
            expect(config.htmlEmailTemplate).toBe(DEFAULT_CONFIG.htmlEmailTemplate);
        });

        it('recovers corrupted htmlEmailTemplate if missing confirmation tags', () => {
            localStorage.setItem('crm_app_config', JSON.stringify({ htmlEmailTemplate: '{englishWarning}' }));
            const config = getConfig();
            expect(config.htmlEmailTemplate).toBe(DEFAULT_CONFIG.htmlEmailTemplate);
            expect(config.htmlEmailTemplate).toContain('{courseDetails}');
            expect(config.htmlEmailTemplate).toContain('{confirmationButton}');
        });

        it('hands every caller its own copy of the migrated config', () => {
            localStorage.setItem('crm_app_config', JSON.stringify({ htmlEmailTemplate: '{englishWarning}', emailSubjectFormat: 'A' }));
            const first = getConfig();
            first.emailSubjectFormat = 'changed by a caller';
            first.emailStyle.fontSize = 99;

            const second = getConfig();
            expect(second.emailSubjectFormat).toBe('A');
            expect(second.emailStyle.fontSize).not.toBe(99);
            expect(second.htmlEmailTemplate).toBe(DEFAULT_CONFIG.htmlEmailTemplate);
        });

        it('reads a changed stored config instead of the earlier one', () => {
            localStorage.setItem('crm_app_config', JSON.stringify({ emailSubjectFormat: 'A' }));
            expect(getConfig().emailSubjectFormat).toBe('A');
            localStorage.setItem('crm_app_config', JSON.stringify({ emailSubjectFormat: 'B' }));
            expect(getConfig().emailSubjectFormat).toBe('B');
        });
    });

    describe('setConfig', () => {
        it('persists changes to local storage and returns updated config', () => {
            const updated = setConfig({ emailSubjectFormat: 'Test Subject' });
            expect(updated.emailSubjectFormat).toBe('Test Subject');

            const stored = JSON.parse(localStorage.getItem('crm_app_config')!);
            expect(stored.emailSubjectFormat).toBe('Test Subject');
        });
    });

    describe('resetConfig', () => {
        it('clears local storage and returns defaults', () => {
            setConfig({ emailSubjectFormat: 'Custom Subject' });
            const result = resetConfig();
            expect(result).toEqual(DEFAULT_CONFIG);
            expect(localStorage.getItem('crm_app_config')).toBeNull();
        });
    });

    describe('saveConfig', () => {
        it('merges partial patches without overwriting newer excelColumns in localStorage', async () => {
            const customColumns = [{ header: 'PPSN', placeholder: 'ppsn' }];
            setConfig({ excelColumns: customColumns });

            const result = await saveConfig({ emailSubjectFormat: 'Updated Subject' });

            expect(result.synced).toBe(true);
            expect(result.error).toBeUndefined();
            expect(result.config.emailSubjectFormat).toBe('Updated Subject');
            expect(result.config.excelColumns).toEqual(customColumns);
            expect(getConfig().excelColumns).toEqual(customColumns);
        });

        it('awaits Supabase user_settings upsert when signed in', async () => {
            const upsert = vi.fn().mockResolvedValue({ error: null });
            vi.mocked(supabase.auth.getSession).mockResolvedValueOnce({
                data: { session: { user: { id: 'user-123' } } as any },
                error: null,
            });
            vi.mocked(supabase.from).mockReturnValueOnce({ upsert } as any);

            const result = await saveConfig({ includeLogosInEmails: true });

            expect(result.synced).toBe(true);
            expect(result.config.includeLogosInEmails).toBe(true);
            expect(supabase.from).toHaveBeenCalledWith('user_settings');
            expect(upsert).toHaveBeenCalledWith(
                expect.objectContaining({
                    user_id: 'user-123',
                    settings: expect.objectContaining({ includeLogosInEmails: true }),
                }),
                { onConflict: 'user_id' },
            );
        });

        it('persists locally and returns synced: false with error when Supabase sync fails', async () => {
            const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
            const upsert = vi.fn().mockResolvedValue({ error: { message: 'Network unavailable' } });
            vi.mocked(supabase.auth.getSession).mockResolvedValueOnce({
                data: { session: { user: { id: 'user-123' } } as any },
                error: null,
            });
            vi.mocked(supabase.from).mockReturnValueOnce({ upsert } as any);

            const result = await saveConfig({ emailSubjectFormat: 'Saved Locally' });

            expect(result.synced).toBe(false);
            expect(result.error).toBe('Network unavailable');
            expect(result.config.emailSubjectFormat).toBe('Saved Locally');
            expect(getConfig().emailSubjectFormat).toBe('Saved Locally');
            errorSpy.mockRestore();
        });
    });

    describe('resetEmailConfig', () => {
        it('resets only EMAIL_CONFIG_KEYS and preserves excelColumns', async () => {
            expect(EMAIL_CONFIG_KEYS).not.toContain('excelColumns');
            expect(EMAIL_CONFIG_KEYS).toContain('htmlEmailTemplate');
            expect(EMAIL_CONFIG_KEYS).toContain('emailStyle');
            expect(EMAIL_CONFIG_KEYS).toContain('includeLogosInEmails');

            const customColumns = [
                { header: 'Full Name', placeholder: 'fullName' },
                { header: 'Eircode', placeholder: 'eircode' },
            ];
            await saveConfig({
                excelColumns: customColumns,
                emailSubjectFormat: 'Custom Invite {courseName}',
                statusEmailSubjectFormat: 'Custom Survey',
                includeLogosInEmails: true,
                emailStyle: {
                    fontFamily: "Georgia, 'Times New Roman', serif",
                    fontSize: 18,
                    textColor: '#111111',
                    lineHeight: 2,
                },
            });

            const result = await resetEmailConfig();

            expect(result.synced).toBe(true);
            expect(result.config.excelColumns).toEqual(customColumns);
            for (const key of EMAIL_CONFIG_KEYS) {
                expect(result.config[key]).toEqual(DEFAULT_CONFIG[key]);
            }
            expect(getConfig().excelColumns).toEqual(customColumns);
            expect(getConfig().emailSubjectFormat).toBe(DEFAULT_CONFIG.emailSubjectFormat);
        });
    });

    describe('onConfigUpdated', () => {
        it('notifies listeners on storeServerConfig and clearStoredConfig and supports unsubscribe', () => {
            const received: Array<{ subject: string; logos: boolean }> = [];
            const unsubscribe = onConfigUpdated(cfg => {
                received.push({ subject: cfg.emailSubjectFormat, logos: cfg.includeLogosInEmails });
            });

            storeServerConfig({ emailSubjectFormat: 'From Server', includeLogosInEmails: true });
            expect(received).toEqual([{ subject: 'From Server', logos: true }]);

            clearStoredConfig();
            expect(received).toEqual([
                { subject: 'From Server', logos: true },
                { subject: DEFAULT_CONFIG.emailSubjectFormat, logos: DEFAULT_CONFIG.includeLogosInEmails },
            ]);

            unsubscribe();
            storeServerConfig({ emailSubjectFormat: 'After Unsubscribe', includeLogosInEmails: true });
            expect(received).toHaveLength(2);
        });
    });

    describe('buildEmailBodyHtml', () => {
        it('replaces all placeholders correctly', () => {
            const result = buildEmailBodyHtml('Python 101', 'Oct 20');
            expect(result).toContain('Python 101');
            expect(result).toContain('Oct 20');
        });

        it('includes standard confirmation button if provided and requiresEnglish is false', () => {
            const result = buildEmailBodyHtml('Python 101', 'Oct 20', 'https://example.com/confirm', undefined, 7, false);
            expect(result).toContain('https://example.com/confirm');
            expect(result).toContain('Confirm My Place');
            expect(result).not.toContain('Important note before you confirm:');
        });

        it('includes confident confirmation button and warning if requiresEnglish is true', () => {
            const result = buildEmailBodyHtml('Security Guarding', 'Oct 20', 'https://example.com/confirm', undefined, 7, true);
            expect(result).toContain('https://example.com/confirm');
            expect(result).toContain('I Am Confident in English — Confirm My Place');
            expect(result).toContain('Important note before you confirm:');
            expect(result).toContain('feel confident with your English');
        });

        it('always includes the limited places notice without the number of places', () => {
            const result = buildEmailBodyHtml('Python 101', 'Oct 20', 'https://example.com/confirm', undefined, 5, false);
            expect(result).toContain('Limited places');
            expect(result).not.toMatch(/\d+ places/);
            expect(result).toContain('5-day response window');
        });

        it('warns that unannounced no-shows may not be offered the course again', () => {
            const english = buildEmailBodyHtml('Python 101', 'Oct 20', 'https://example.com/confirm', undefined, 5, true);
            const standard = buildEmailBodyHtml('Python 101', 'Oct 20', 'https://example.com/confirm', undefined, 5, false);
            for (const result of [english, standard]) {
                expect(result).toContain("don't attend without letting us know in advance");
                expect(result).toContain('may not be offered a place on this course again');
            }
        });

        it('injects the limited places notice into custom templates without the placeholder', () => {
            setConfig({ htmlEmailTemplateStandard: '<p>Hi</p>{confirmationButton}' });
            const result = buildEmailBodyHtml('Python 101', 'Oct 20', 'https://example.com/confirm');
            expect(result).toContain('Limited places');
            expect(result.indexOf('Limited places')).toBeLessThan(result.indexOf('Confirm My Place'));
        });

        it('upgrades the old "Spaces are limited" sentence in saved templates', () => {
            localStorage.setItem('crm_app_config', JSON.stringify({
                htmlEmailTemplateStandard: '<p>Spaces are limited, so please confirm your attendance within <strong>{responseDays} days</strong> by clicking the button below or replying to this email.</p>{confirmationButton}',
            }));
            expect(getConfig().htmlEmailTemplateStandard).toContain('as soon as possible');
        });

        it('does not include confirmation block if no link provided', () => {
            const result = buildEmailBodyHtml('Python 101', 'Oct 20');
            expect(result).not.toContain('Confirm My Place');
            expect(result).not.toContain('I Feel Confident');
        });
    });

    describe('buildEmailBodyHtml multi-date', () => {
        it('lists every offered date and asks the student to choose', () => {
            const dates = ['Wed, 14 Oct 2026', 'Thu, 15 Oct 2026', 'Fri, 16 Oct 2026'];
            const result = buildEmailBodyHtml('Safe Pass', dates, 'https://example.com/c/abc', undefined, 7, false);
            for (const d of dates) expect(result).toContain(d);
            expect(result).toContain('Choose one of the dates');
            expect(result).toContain('Choose My Date');
            expect(result).not.toContain('Date &amp; Time');
        });

        it('keeps the single-date layout for one date', () => {
            const result = buildEmailBodyHtml('Safe Pass', ['Wed, 14 Oct 2026'], 'https://example.com/c/abc', undefined, 7, false);
            expect(result).toContain('Date &amp; Time');
            expect(result).toContain('Confirm My Place');
        });
    });

    describe('unsubscribe notice', () => {
        const count = (html: string, text: string) => html.split(text).length - 1;

        it('adds the notice to survey emails for graduates and outreach lists', () => {
            expect(count(buildStatusEmailBodyHtml('https://example.com/status'), UNSUBSCRIBE_FOOTER_TEXT)).toBe(1);
            expect(count(buildStatusEmailBodyHtml('https://example.com/status', undefined, 'outreach'), UNSUBSCRIBE_FOOTER_TEXT)).toBe(1);
        });

        it('does not repeat it in invitations that already mention it', () => {
            for (const requiresEnglish of [true, false]) {
                const html = buildEmailBodyHtml('Python 101', 'Oct 20', 'https://example.com/confirm', undefined, 7, requiresEnglish);
                expect(html).toContain('prefer not to receive future emails');
                expect(html).not.toContain(UNSUBSCRIBE_FOOTER_TEXT);
            }
        });

        it('adds it to custom invitation templates without such wording', () => {
            setConfig({ htmlEmailTemplateStandard: '<p>Hi</p>{confirmationButton}' });
            expect(buildEmailBodyHtml('Python 101', 'Oct 20', 'https://example.com/confirm')).toContain(UNSUBSCRIBE_FOOTER_TEXT);
        });

        it('recognises common unsubscribe wording', () => {
            expect(hasUnsubscribeText('<p>To <b>unsubscribe</b>, reply STOP</p>')).toBe(true);
            expect(hasUnsubscribeText('<p>If you don&rsquo;t want to receive these emails…</p>')).toBe(true);
            expect(hasUnsubscribeText('<p>See you soon</p>')).toBe(false);
        });
    });

    describe('buildEmailSubject', () => {
        it('replaces courseName and date placeholders', () => {
            const result = buildEmailSubject('React Native', 'Nov 5');
            expect(result).toBe('You are Invited to join our React Native course which will take place on Nov 5');
        });

        it('uses custom formatting if configured', () => {
            setConfig({ emailSubjectFormat: '[{courseName}] Invitation for {date}' });
            const result = buildEmailSubject('React Native', 'Nov 5');
            expect(result).toBe('[React Native] Invitation for Nov 5');
        });
    });

    describe('convertRgbToHex', () => {
        it('converts rgb colors to hex format', () => {
            const html = '<span style="color: rgb(230, 0, 0);">text</span>';
            const expected = '<span style="color: #e60000;">text</span>';
            expect(convertRgbToHex(html)).toBe(expected);
        });

        it('converts rgba colors to hex format (ignoring alpha)', () => {
            const html = '<span style="background-color: rgba(0, 128, 255, 0.5);">text</span>';
            const expected = '<span style="background-color: #0080ff;">text</span>';
            expect(convertRgbToHex(html)).toBe(expected);
        });

        it('handles spaces within rgb declaration', () => {
            const html = 'rgb(  15,200 ,  80  )';
            const expected = '#0fc850';
            expect(convertRgbToHex(html)).toBe(expected);
        });

        it('ignores standard hex colors', () => {
            const html = 'color: #123456;';
            expect(convertRgbToHex(html)).toBe(html);
        });
    });

    describe('convertQuillClassesToInlineStyles', () => {
        it('converts basic ql-color classes to inline styles', () => {
            const html = '<span class="ql-color-red">text</span>';
            const expected = '<span style="color: #e60000;">text</span>';
            expect(convertQuillClassesToInlineStyles(html)).toBe(expected);
        });

        it('converts ql-bg classes and hex values', () => {
            const html = '<span class="ql-bg-ff9900">text</span>';
            const expected = '<span style="background-color: #ff9900;">text</span>';
            expect(convertQuillClassesToInlineStyles(html)).toBe(expected);
        });

        it('merges with existing style attributes', () => {
            const html = '<span style="font-weight: bold;" class="ql-color-blue ql-font-serif">text</span>';
            const expected = '<span style="font-weight: bold; color: #0066cc; font-family: Georgia, Times New Roman, serif;">text</span>';
            expect(convertQuillClassesToInlineStyles(html)).toBe(expected);
        });

        it('retains unrelated classes', () => {
            const html = '<span class="my-custom-class ql-size-large">text</span>';
            const expected = '<span class="my-custom-class" style="font-size: 1.5em;">text</span>';
            expect(convertQuillClassesToInlineStyles(html)).toBe(expected);
        });
    });

    it('names the course in the reminder header', () => {
        const html = buildEmailBodyHtml('SafePass (English)', 'Wed, 7 Oct 2026', undefined, undefined, undefined, false, 'reminder');
        expect(html).toContain('Reminder about your SafePass (English) course');
    });

    describe('day-before reminder', () => {
        it('says the course is tomorrow in the header, text and subject', () => {
            const html = buildEmailBodyHtml('SafePass (English)', 'Wed, 7 Oct 2026', undefined, undefined, undefined, false, 'reminder_tomorrow');
            expect(html).toContain('See You Tomorrow!');
            expect(html).toContain('Your SafePass (English) course is tomorrow');
            expect(html).toContain('your course is <strong>tomorrow</strong>');
            expect(html).toContain('Wed, 7 Oct 2026');
            expect(html).toContain('Your place is reserved');
            expect(html).not.toContain('See You Soon!');
            expect(buildEmailSubject('SafePass', '07 Oct 2026', undefined, 'reminder_tomorrow'))
                .toBe('Reminder: your SafePass course is tomorrow (07 Oct 2026)');
        });

        it('uses its own saved template and subject, independent of the usual reminder', () => {
            const config = { ...DEFAULT_CONFIG, reminderTomorrowEmailTemplate: '<p>See you tomorrow!</p>{courseDetails}', reminderTomorrowEmailSubjectFormat: 'Tomorrow: {courseName}' };
            const tomorrow = buildEmailBodyHtml('Course', 'Wed, 7 Oct 2026', undefined, config, undefined, false, 'reminder_tomorrow');
            const usual = buildEmailBodyHtml('Course', 'Wed, 7 Oct 2026', undefined, config, undefined, false, 'reminder');
            expect(tomorrow).toContain('See you tomorrow!');
            expect(usual).not.toContain('See you tomorrow!');
            expect(buildEmailSubject('Course', '07 Oct 2026', config, 'reminder_tomorrow')).toBe('Tomorrow: Course');
            expect(buildEmailSubject('Course', '07 Oct 2026', config, 'reminder')).toBe('Reminder: your Course course on 07 Oct 2026');
        });

        it('falls back to the default text when the saved template is empty', () => {
            const config = { ...DEFAULT_CONFIG, reminderTomorrowEmailTemplate: '', reminderTomorrowEmailSubjectFormat: '' };
            expect(buildEmailBodyHtml('Course', 'Wed, 7 Oct 2026', undefined, config, undefined, false, 'reminder_tomorrow')).toContain('your course is <strong>tomorrow</strong>');
            expect(buildEmailSubject('Course', '07 Oct 2026', config, 'reminder_tomorrow')).toBe(DEFAULT_CONFIG.reminderTomorrowEmailSubjectFormat.replace('{courseName}', 'Course').replace('{date}', '07 Oct 2026'));
        });

        it('gives settings saved before it existed the default text', () => {
            localStorage.setItem('crm_app_config', JSON.stringify({ reminderEmailSubjectFormat: 'Custom: {courseName}' }));
            const config = getConfig();
            expect(config.reminderEmailSubjectFormat).toBe('Custom: {courseName}');
            expect(config.reminderTomorrowEmailTemplate).toBe(DEFAULT_CONFIG.reminderTomorrowEmailTemplate);
            expect(config.reminderTomorrowEmailSubjectFormat).toBe(DEFAULT_CONFIG.reminderTomorrowEmailSubjectFormat);
        });
    });

    describe('replaceColorSpansWithFontTags', () => {
        it('replaces color spans with font tags', () => {
            const html = '<span style="color: #e60000;">text</span>';
            const expected = '<font color="#e60000">text</font>';
            expect(replaceColorSpansWithFontTags(html)).toBe(expected);
        });

        it('replaces spans and preserves nested tags', () => {
            const html = '<span style="font-weight: bold; color: #ff9900;"><strong>bold text</strong></span>';
            const expected = '<font color="#ff9900" style="font-weight: bold;"><strong>bold text</strong></font>';
            expect(replaceColorSpansWithFontTags(html)).toBe(expected);
        });

        it('does not match background-color as color', () => {
            const html = '<span style="background-color: #e60000;">text</span>';
            expect(replaceColorSpansWithFontTags(html)).toBe(html);
        });

        it('handles both color and background-color', () => {
            const html = '<span style="color: #ff0000; background-color: #ffff00;">text</span>';
            const expected = '<font color="#ff0000" style="background-color: #ffff00;">text</font>';
            expect(replaceColorSpansWithFontTags(html)).toBe(expected);
        });

        it('leaves pasted non-colour values alone (font color="inherit" renders green)', () => {
            for (const value of ['inherit', 'var(--text)', 'currentColor']) {
                const html = `<span style="color: ${value};">text</span>`;
                expect(replaceColorSpansWithFontTags(html)).toBe(html);
            }
        });
    });

    describe('email text style', () => {
        it('keeps the original look by default (Arial 15px / 23px)', () => {
            const html = buildEmailBodyHtml('Python 101', 'Oct 20', 'https://x.ie');
            expect(html).toContain("font-family: Arial, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, sans-serif; font-size: 15px; line-height: 23px; color: #1e293b;");
            expect(html).toContain("font-family:Arial,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;");
        });

        it('applies a chosen font, size and colour to the email, cards and buttons', () => {
            const emailStyle = { fontFamily: "Georgia, 'Times New Roman', serif", fontSize: 17, textColor: '#111111', lineHeight: 2 };
            setConfig({ emailStyle });
            const html = buildEmailBodyHtml('Python 101', 'Oct 20', 'https://x.ie');
            expect(html).toContain("font-family: Georgia, 'Times New Roman', serif; font-size: 17px; line-height: 34px; color: #111111;");
            expect(html).not.toContain('-apple-system');
            expect(buildStatusEmailBodyHtml('https://x.ie/s')).not.toContain('-apple-system');
        });

        it('ignores a broken saved style', () => {
            localStorage.setItem('crm_app_config', JSON.stringify({ emailStyle: { fontSize: 'big' } }));
            expect(getConfig().emailStyle).toEqual(DEFAULT_CONFIG.emailStyle);
        });
    });

    describe('buildStatusEmailBodyHtml', () => {
        const link = 'https://crm.example.com/status';

        it('uses the invitation look: blue bulletproof button, questions card, no purple', () => {
            const html = buildStatusEmailBodyHtml(link);
            expect(html).toContain(`href="${link}"`);
            expect(html).toContain('bgcolor="#0284c7"');
            expect(html).toContain('What we will ask');
            expect(html).toContain('Full-time, part-time, self-employed, or CE / TUS');
            expect(html).toContain('reply to this email with your answers');
            expect(html).not.toMatch(/#7c3aed|#faf5ff/i);
            expect(html).not.toMatch(/\{status(Details|Button|Link)\}/);
        });

        it('replaces {statusLink} and drops {studentName} in custom templates', () => {
            const html = buildStatusEmailBodyHtml(link, {
                ...DEFAULT_CONFIG,
                statusEmailTemplate: '<p>Hi {studentName},</p><p>Go to {statusLink}</p>',
            });
            expect(html).toContain('<p>Hi,</p>');
            expect(html).toContain(`Go to ${link}`);
        });

        it('uses the outreach template for external lists, without mentioning a course', () => {
            const html = buildStatusEmailBodyHtml(`${link}?list=abc`, undefined, 'outreach');
            expect(html).toContain(`href="${link}?list=abc"`);
            expect(html).toContain('What we will ask');
            expect(html).not.toMatch(/completed a course/i);
            expect(buildStatusEmailSubject(undefined, 'outreach')).toBe(DEFAULT_CONFIG.outreachEmailSubjectFormat);
            expect(buildStatusEmailSubject()).toBe(DEFAULT_CONFIG.statusEmailSubjectFormat);
        });

        it('migrates the old Google Form status template to the new default', () => {
            localStorage.setItem('crm_app_config', JSON.stringify({
                statusEmailTemplate: '<p>Could you take 30 seconds to let us know?</p>{statusButton}',
                statusEmailSubjectFormat: 'Quick Status Update — How are things going?',
            }));
            const config = getConfig();
            expect(config.statusEmailTemplate).toBe(DEFAULT_CONFIG.statusEmailTemplate);
            expect(config.statusEmailSubjectFormat).toBe(DEFAULT_CONFIG.statusEmailSubjectFormat);
        });
    });
});
