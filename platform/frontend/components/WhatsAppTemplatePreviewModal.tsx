'use client';

import { useEffect, useMemo, useState } from 'react';

export type PreviewTemplateCategory = 'AUTHENTICATION' | 'UTILITY' | 'MARKETING';
export type PreviewButtonType = 'COPY_CODE' | 'URL' | 'QUICK_REPLY';

export interface PreviewTemplateButton {
  type: PreviewButtonType;
  text: string;
  url?: string;
  example?: string;
}

export interface PreviewTemplateData {
  id?: string;
  name: string;
  language: string;
  category: PreviewTemplateCategory;
  status?: string;
  headerText: string | null;
  bodyText: string;
  bodyExamples: string[];
  footerText: string | null;
  codeExpirationMinutes: number | null;
  addSecurityNote: boolean;
  buttons: PreviewTemplateButton[];
}

interface Props {
  template: PreviewTemplateData | null;
  metaConfigured: boolean;
  submitting?: boolean;
  canSubmit?: boolean;
  submitLabel?: string;
  onClose: () => void;
  onSubmit?: () => void;
}

const NAME_RE = /^[a-z0-9_]{1,512}$/;
const LANG_RE = /^[a-z]{2}(_[A-Z]{2})?$/;

function extractIndices(text: string): number[] {
  const re = /\{\{(\d+)\}\}/g;
  const seen = new Set<number>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    seen.add(Number(m[1]));
  }
  return [...seen].sort((a, b) => a - b);
}

function isSafeExternalHttps(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return !(
      h === 'localhost' ||
      h === '127.0.0.1' ||
      h === '::1' ||
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      h === '169.254.169.254' ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(h) ||
      /^127\./.test(h)
    );
  } catch {
    return false;
  }
}

/**
 * Pure React renderer that splits template body text into literal segments and
 * substituted variable chips without using dangerouslySetInnerHTML.
 */
function renderSubstitutedParts(
  text: string,
  values: Record<number, string>,
  highlight: boolean,
) {
  const parts: Array<{ key: string; content: string; isVar: boolean; missing: boolean }> = [];
  const re = /\{\{(\d+)\}\}/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let seg = 0;

  while ((match = re.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push({
        key: `lit-${seg++}`,
        content: text.slice(lastIndex, match.index),
        isVar: false,
        missing: false,
      });
    }
    const idx = Number(match[1]);
    const val = (values[idx] ?? '').trim();
    parts.push({
      key: `var-${seg++}`,
      content: val || `{{${idx}}}`,
      isVar: true,
      missing: !val,
    });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    parts.push({
      key: `lit-${seg++}`,
      content: text.slice(lastIndex),
      isVar: false,
      missing: false,
    });
  }

  return parts.map((part) => {
    if (!part.isVar) return <span key={part.key}>{part.content}</span>;
    if (part.missing) {
      return (
        <span key={part.key} className="wa-var-missing">
          {part.content}
        </span>
      );
    }
    if (highlight) {
      return (
        <span key={part.key} className="wa-var-highlight">
          {part.content}
        </span>
      );
    }
    return <span key={part.key}>{part.content}</span>;
  });
}

export function WhatsAppTemplatePreviewModal({
  template,
  metaConfigured,
  submitting = false,
  canSubmit = false,
  submitLabel = 'Submit to Meta for Review',
  onClose,
  onSubmit,
}: Props) {
  const [testVars, setTestVars] = useState<Record<number, string>>({});
  const [buttonVars, setButtonVars] = useState<Record<number, string>>({});
  const [highlightVars, setHighlightVars] = useState(true);
  const [darkBubble, setDarkBubble] = useState(false);

  const bodyIndices = useMemo(() => {
    if (!template) return [];
    if (template.category === 'AUTHENTICATION') return [1];
    return extractIndices(template.bodyText);
  }, [template]);

  const dynamicUrlButtons = useMemo(() => {
    if (!template) return [];
    return template.buttons
      .map((btn, idx) => ({ btn, idx }))
      .filter(({ btn }) => btn.type === 'URL' && /\{\{1\}\}/.test(btn.url ?? ''));
  }, [template]);

  // Seed inputs whenever a new template is opened in the modal.
  useEffect(() => {
    if (!template) return;
    const seededVars: Record<number, string> = {};
    if (template.category === 'AUTHENTICATION') {
      seededVars[1] = template.bodyExamples?.[0]?.trim() || '482910';
    } else {
      extractIndices(template.bodyText).forEach((num, idx) => {
        seededVars[num] = template.bodyExamples?.[idx]?.trim() || '';
      });
    }
    setTestVars(seededVars);

    const seededBtns: Record<number, string> = {};
    template.buttons.forEach((btn, idx) => {
      if (btn.type === 'URL' && /\{\{1\}\}/.test(btn.url ?? '')) {
        seededBtns[idx] = btn.example?.trim() || '';
      }
    });
    setButtonVars(seededBtns);
    setHighlightVars(true);
  }, [template]);

  // Escape key & scroll lock
  useEffect(() => {
    if (!template) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [template, onClose]);

  const resolvedBodyLength = useMemo(() => {
    if (!template) return 0;
    const raw =
      template.category === 'AUTHENTICATION'
        ? template.bodyText.trim() || '{{1}} is your verification code.'
        : template.bodyText;
    return raw.replace(/\{\{(\d+)\}\}/g, (_, g1) => (testVars[Number(g1)] ?? '').trim() || `{{${g1}}}`).length;
  }, [template, testVars]);

  const checks = useMemo(() => {
    if (!template) return [];
    const nameOk = NAME_RE.test(template.name.trim().toLowerCase());
    const langOk = LANG_RE.test(template.language.trim());
    const isAuth = template.category === 'AUTHENTICATION';
    const sequentialOk = isAuth
      ? true
      : bodyIndices.every((num, idx) => num === idx + 1);
    const bodyTextTrimmed = template.bodyText.trim();
    const bodyLenOk = bodyTextTrimmed.length > 0 && bodyTextTrimmed.length <= 1024;
    const headerFooterOk =
      (template.headerText?.trim().length ?? 0) <= 60 &&
      (template.footerText?.trim().length ?? 0) <= 60;
    const samplesPresentOk =
      bodyIndices.every((num) => Boolean((testVars[num] ?? '').trim())) &&
      dynamicUrlButtons.every(({ idx }) => Boolean((buttonVars[idx] ?? '').trim()));
    const urlsOk = template.buttons
      .filter((b) => b.type === 'URL')
      .every((b) => isSafeExternalHttps((b.url ?? '').replace(/\{\{1\}\}/g, 'sample')));

    return [
      { key: 'name', ok: nameOk, fatal: true, label: 'Name uses Meta snake_case format (a-z, 0-9, _)' },
      { key: 'lang', ok: langOk, fatal: true, label: 'Language code is valid (e.g., en_US, bn_BD)' },
      { key: 'seq', ok: sequentialOk, fatal: true, label: 'Placeholders are sequential starting at {{1}}' },
      { key: 'body', ok: bodyLenOk, fatal: true, label: `Body length within Meta limit (${bodyTextTrimmed.length}/1024)` },
      { key: 'hf', ok: headerFooterOk, fatal: true, label: 'Header and footer within 60 characters' },
      { key: 'url', ok: urlsOk, fatal: true, label: 'All URL buttons use valid external HTTPS URLs' },
      { key: 'samples', ok: samplesPresentOk, fatal: false, label: 'All variable test fields have sample values' },
      {
        key: 'creds',
        ok: metaConfigured,
        fatal: false,
        label: metaConfigured
          ? 'Server Meta credentials configured'
          : 'Meta credentials missing (live submission will be BLOCKED)',
      },
    ];
  }, [template, bodyIndices, dynamicUrlButtons, testVars, buttonVars, metaConfigured]);

  if (!template) return null;

  const hasFatalIssue = checks.some((c) => c.fatal && !c.ok);
  const rawBody =
    template.category === 'AUTHENTICATION'
      ? template.bodyText.trim() || '{{1}} is your verification code.'
      : template.bodyText;

  function applySampleValues() {
    if (!template) return;
    const next: Record<number, string> = {};
    if (template.category === 'AUTHENTICATION') {
      next[1] = template.bodyExamples?.[0]?.trim() || '482910';
    } else {
      bodyIndices.forEach((num, idx) => {
        next[num] = template.bodyExamples?.[idx]?.trim() || `Sample ${num}`;
      });
    }
    setTestVars(next);
    const nextBtns: Record<number, string> = {};
    dynamicUrlButtons.forEach(({ btn, idx }) => {
      nextBtns[idx] = btn.example?.trim() || 'ORD-1042';
    });
    setButtonVars(nextBtns);
  }

  function applyLongTextTest() {
    if (!template) return;
    const next: Record<number, string> = {};
    bodyIndices.forEach((num) => {
      next[num] = template.category === 'AUTHENTICATION'
        ? '849201'
        : `LongCustomerName_${num}_International_Department_Ref`;
    });
    setTestVars(next);
    const nextBtns: Record<number, string> = {};
    dynamicUrlButtons.forEach(({ idx }) => {
      nextBtns[idx] = 'ORDER-2026-LONGTEST-9988';
    });
    setButtonVars(nextBtns);
  }

  function clearTestValues() {
    setTestVars({});
    setButtonVars({});
  }

  return (
    <div
      className="wa-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="wa-modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wa-preview-modal-title"
      >
        <div className="wa-modal-header">
          <div>
            <h3 id="wa-preview-modal-title" style={{ marginBottom: 2 }}>
              Interactive Template Preview
            </h3>
            <div className="muted">
              <span className="mono">{template.name || 'untitled_template'}</span> · {template.language} ·{' '}
              {template.category}
            </div>
          </div>
          <button type="button" className="secondary" onClick={onClose} aria-label="Close preview modal">
            Close
          </button>
        </div>

        <div className="wa-modal-body">
          {/* Left column: Variable testers & checklist */}
          <div className="wa-modal-controls">
            <div className="pipeline-header" style={{ marginBottom: 6 }}>
              <h3 style={{ margin: 0, fontSize: 14 }}>Test Variable Substitution</h3>
              <div className="row">
                <button type="button" className="secondary" style={{ padding: '4px 9px', fontSize: 12 }} onClick={applySampleValues}>
                  Reset Samples
                </button>
                <button type="button" className="secondary" style={{ padding: '4px 9px', fontSize: 12 }} onClick={applyLongTextTest}>
                  Long Text Test
                </button>
                <button type="button" className="secondary" style={{ padding: '4px 9px', fontSize: 12 }} onClick={clearTestValues}>
                  Clear
                </button>
              </div>
            </div>

            {bodyIndices.length === 0 && dynamicUrlButtons.length === 0 ? (
              <p className="muted">This template has no dynamic placeholders. Preview shows exact static text.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {bodyIndices.map((num) => (
                  <div key={`body-var-${num}`}>
                    <label htmlFor={`modal-var-${num}`} style={{ marginTop: 4 }}>
                      {template.category === 'AUTHENTICATION'
                        ? `OTP Code ({{${num}}})`
                        : `Body Variable {{${num}}}`}
                    </label>
                    <input
                      id={`modal-var-${num}`}
                      value={testVars[num] ?? ''}
                      onChange={(e) => setTestVars((prev) => ({ ...prev, [num]: e.target.value }))}
                      placeholder={template.category === 'AUTHENTICATION' ? '482910' : `Enter test value for {{${num}}}`}
                    />
                  </div>
                ))}
                {dynamicUrlButtons.map(({ btn, idx }) => (
                  <div key={`btn-var-${idx}`}>
                    <label htmlFor={`modal-btn-var-${idx}`} style={{ marginTop: 4 }}>
                      Button &ldquo;{btn.text}&rdquo; URL Variable ({'{{1}}'})
                    </label>
                    <input
                      id={`modal-btn-var-${idx}`}
                      value={buttonVars[idx] ?? ''}
                      onChange={(e) => setButtonVars((prev) => ({ ...prev, [idx]: e.target.value }))}
                      placeholder={btn.example || 'ORD-1042'}
                    />
                  </div>
                ))}
              </div>
            )}

            <div className="row" style={{ marginTop: 12 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={highlightVars}
                  onChange={(e) => setHighlightVars(e.target.checked)}
                />
                Highlight substituted values
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={darkBubble}
                  onChange={(e) => setDarkBubble(e.target.checked)}
                />
                Dark phone preview
              </label>
            </div>

            <div className="wa-checklist">
              <div className="muted" style={{ fontWeight: 600, marginBottom: 6 }}>
                Meta Pre-Submission Checklist
              </div>
              {checks.map((c) => (
                <div key={c.key} className="wa-checklist-row">
                  <span
                    className={`badge ${c.ok ? 'ok' : c.fatal ? 'bad' : 'warn'}`}
                    style={{ padding: '1px 7px', fontSize: 11 }}
                  >
                    <span aria-hidden="true">{c.ok ? '✓' : c.fatal ? '×' : '!'}</span>
                    {c.ok ? 'PASS' : c.fatal ? 'FIX' : 'WARN'}
                  </span>
                  <span style={{ fontSize: 12.5 }}>{c.label}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Right column: Realistic WhatsApp Phone Preview */}
          <div className="wa-modal-preview-col">
            <div className={`wa-phone-frame ${darkBubble ? 'dark' : ''}`}>
              <div className="wa-phone-topbar">
                <div className="wa-phone-avatar" aria-hidden="true">A</div>
                <div>
                  <div className="wa-phone-sender">ALO Labs</div>
                  <div className="wa-phone-sub">Official Business Account</div>
                </div>
              </div>

              <div className="wa-phone-chat">
                <div className="wa-phone-bubble">
                  {template.category !== 'AUTHENTICATION' && template.headerText && (
                    <div className="wa-phone-header">{template.headerText}</div>
                  )}
                  <div className="wa-phone-body">
                    {renderSubstitutedParts(rawBody, testVars, highlightVars)}
                  </div>
                  {template.category === 'AUTHENTICATION' && template.addSecurityNote && (
                    <div className="wa-phone-note">For your security, do not share this code.</div>
                  )}
                  {template.category === 'AUTHENTICATION' && (template.codeExpirationMinutes ?? 0) > 0 && (
                    <div className="wa-phone-note">
                      This code expires in {template.codeExpirationMinutes} minutes.
                    </div>
                  )}
                  {template.category !== 'AUTHENTICATION' && template.footerText && (
                    <div className="wa-phone-note">{template.footerText}</div>
                  )}
                  <div className="wa-phone-time">10:37 AM</div>

                  {template.buttons.length > 0 && (
                    <div className="wa-phone-buttons">
                      {template.buttons.map((b, idx) => {
                        const resolvedUrl =
                          b.type === 'URL' && b.url
                            ? b.url.replace(/\{\{1\}\}/g, (buttonVars[idx] ?? '').trim() || '{{1}}')
                            : null;
                        return (
                          <div key={`${b.type}-${idx}`} className="wa-phone-btn">
                            <span>
                              {b.type === 'COPY_CODE' ? '⧉ ' : b.type === 'URL' ? '↗ ' : '↩ '}
                              {b.text || b.type}
                            </span>
                            {resolvedUrl && (
                              <span className="wa-phone-btn-url mono">{resolvedUrl}</span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="wa-phone-meta muted">
                  Rendered length: <strong className="tabular-nums">{resolvedBodyLength}</strong> chars
                  {template.category === 'MARKETING' && ' · Requires marketing opt-in'}
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="wa-modal-footer">
          <button type="button" className="secondary" onClick={onClose}>
            Close Preview
          </button>
          {canSubmit && onSubmit && (
            <button
              type="button"
              disabled={submitting || hasFatalIssue}
              onClick={onSubmit}
              title={hasFatalIssue ? 'Fix failing Meta checklist items before submitting' : undefined}
            >
              {submitting ? 'Submitting…' : submitLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
