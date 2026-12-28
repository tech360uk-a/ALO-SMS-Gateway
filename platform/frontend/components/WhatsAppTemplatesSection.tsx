'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiDelete, apiGet, apiPatch, apiPost } from '@/lib/api';
import { ErrorBox, SuccessBox, formatTime } from '@/lib/ui';
import {
  WhatsAppTemplatePreviewModal,
  type PreviewTemplateData,
} from '@/components/WhatsAppTemplatePreviewModal';

type TemplateCategory = 'AUTHENTICATION' | 'UTILITY' | 'MARKETING';
type TemplateStatus =
  | 'DRAFT'
  | 'SUBMISSION_BLOCKED'
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'PAUSED'
  | 'DISABLED';

type ButtonType = 'COPY_CODE' | 'URL' | 'QUICK_REPLY';

interface TemplateButton {
  type: ButtonType;
  text: string;
  url?: string;
  example?: string;
}

interface WhatsAppTemplateItem {
  id: string;
  organizationId: string;
  name: string;
  language: string;
  category: TemplateCategory;
  status: TemplateStatus;
  headerText: string | null;
  bodyText: string;
  bodyExamples: string[];
  footerText: string | null;
  codeExpirationMinutes: number | null;
  addSecurityNote: boolean;
  buttons: TemplateButton[] | null;
  metaTemplateId: string | null;
  rejectedReason: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  submittedAt: string | null;
  lastSyncedAt: string | null;
  updatedAt: string;
}

interface TemplateListResponse {
  items: WhatsAppTemplateItem[];
  metaConfigured: boolean;
  defaultAuthTemplateName: string | null;
  defaultAuthTemplateLang: string;
  liveStatus: string;
}

interface Props {
  mode: 'org' | 'admin';
  organizationId?: string;
}

function parsePlaceholders(text: string): number[] {
  const re = /\{\{(\d+)\}\}/g;
  const set = new Set<number>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) set.add(Number(m[1]));
  return [...set].sort((a, b) => a - b);
}

function templateStatusBadge(status: TemplateStatus, isPollingPending = false) {
  const cls =
    status === 'APPROVED'
      ? 'ok'
      : status === 'REJECTED' || status === 'DISABLED'
        ? 'bad'
        : status === 'PENDING' || status === 'SUBMISSION_BLOCKED' || status === 'PAUSED'
          ? 'warn'
          : 'info';
  const symbol =
    status === 'APPROVED'
      ? '✓'
      : status === 'REJECTED' || status === 'DISABLED'
        ? '×'
        : status === 'DRAFT'
          ? '○'
          : '!';
  const label =
    status === 'APPROVED'
      ? 'APPROVED'
      : status === 'PENDING'
        ? 'PENDING'
        : status === 'REJECTED'
          ? 'REJECTED'
          : status.replace(/_/g, ' ');
  return (
    <span className={`badge ${cls} wa-status-badge`}>
      {status === 'PENDING' && isPollingPending ? (
        <span className="wa-live-dot warn" aria-hidden="true" />
      ) : (
        <span aria-hidden="true">{symbol}</span>
      )}
      {label}
    </span>
  );
}

export function WhatsAppTemplatesSection({ mode, organizationId }: Props) {
  const basePath = mode === 'admin' ? '/v1/admin/delivery/templates' : '/v1/delivery/templates';

  const [data, setData] = useState<TemplateListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Automatic Meta review polling
  const [autoPollEnabled, setAutoPollEnabled] = useState(true);
  const [pollIntervalSec, setPollIntervalSec] = useState<number>(30);
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);
  const [nextPollSec, setNextPollSec] = useState<number>(30);
  const [pollMessage, setPollMessage] = useState<string | null>(null);
  const [pollTone, setPollTone] = useState<'ok' | 'warn'>('ok');
  const [pollFailed, setPollFailed] = useState(false);
  const [quietSyncing, setQuietSyncing] = useState(false);
  const [tabVisible, setTabVisible] = useState<boolean>(true);
  const [statusChanges, setStatusChanges] = useState<
    Record<string, { from: TemplateStatus; to: TemplateStatus; at: string }>
  >({});
  const syncInFlightRef = useRef(false);
  const pollIntervalRef = useRef<number>(30);
  const prevStatusesRef = useRef<Map<string, TemplateStatus>>(new Map());
  const loadTemplatesRef = useRef<(silent?: boolean, detectTransitions?: boolean) => Promise<void>>(
    async () => undefined,
  );
  const lastAutoPollKeyRef = useRef<string>('');

  // Interactive preview modal target ('draft' = current builder state, or saved item)
  const [previewTarget, setPreviewTarget] = useState<{
    source: 'draft' | 'saved';
    template: PreviewTemplateData;
    savedItem?: WhatsAppTemplateItem;
  } | null>(null);

  // Filters
  const [filterCategory, setFilterCategory] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterSearch, setFilterSearch] = useState('');

  // Form state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [targetOrgId, setTargetOrgId] = useState(organizationId ?? '');
  const [name, setName] = useState('');
  const [language, setLanguage] = useState('en_US');
  const [category, setCategory] = useState<TemplateCategory>('AUTHENTICATION');
  const [headerText, setHeaderText] = useState('');
  const [bodyText, setBodyText] = useState('{{1}} is your verification code.');
  const [bodyExamples, setBodyExamples] = useState<string[]>(['123456']);
  const [footerText, setFooterText] = useState('');
  const [codeExpirationMinutes, setCodeExpirationMinutes] = useState(10);
  const [addSecurityNote, setAddSecurityNote] = useState(true);
  const [copyButtonLabel, setCopyButtonLabel] = useState('Copy code');
  const [buttons, setButtons] = useState<TemplateButton[]>([]);

  useEffect(() => {
    if (organizationId !== undefined) setTargetOrgId(organizationId);
  }, [organizationId]);

  const placeholders = useMemo(() => parsePlaceholders(bodyText), [bodyText]);

  useEffect(() => {
    if (category === 'AUTHENTICATION') return;
    setBodyExamples((prev) => placeholders.map((_, idx) => prev[idx] ?? ''));
  }, [category, placeholders]);

  useEffect(() => {
    pollIntervalRef.current = pollIntervalSec;
  }, [pollIntervalSec]);

  const loadTemplates = useCallback(async (silent = false, detectTransitions = false) => {
    if (!silent) {
      setError(null);
      setLoading(true);
    }
    try {
      const params = new URLSearchParams();
      if (mode === 'admin' && organizationId?.trim()) params.set('organizationId', organizationId.trim());
      if (filterCategory) params.set('category', filterCategory);
      if (filterSearch.trim()) params.set('search', filterSearch.trim());
      const qs = params.toString() ? `?${params.toString()}` : '';
      const res = await apiGet<TemplateListResponse>(`${basePath}${qs}`);

      const nowIso = new Date().toISOString();
      const detected: Record<string, { from: TemplateStatus; to: TemplateStatus; at: string }> = {};
      for (const item of res.items) {
        const previous = prevStatusesRef.current.get(item.id);
        if (detectTransitions && previous && previous !== item.status) {
          detected[item.id] = { from: previous, to: item.status, at: item.lastSyncedAt ?? nowIso };
        }
        prevStatusesRef.current.set(item.id, item.status);
      }
      if (Object.keys(detected).length > 0) {
        setStatusChanges((prev) => ({ ...prev, ...detected }));
      }
      setData(res);
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : 'Failed to load WhatsApp templates');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [basePath, mode, organizationId, filterCategory, filterSearch]);

  useEffect(() => {
    loadTemplatesRef.current = loadTemplates;
  }, [loadTemplates]);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibility = () => setTabVisible(document.visibilityState === 'visible');
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  function resetForm(nextCategory: TemplateCategory = 'AUTHENTICATION') {
    setEditingId(null);
    setName('');
    setLanguage('en_US');
    setCategory(nextCategory);
    setHeaderText('');
    setFooterText('');
    if (nextCategory === 'AUTHENTICATION') {
      setBodyText('{{1}} is your verification code.');
      setBodyExamples(['123456']);
      setCodeExpirationMinutes(10);
      setAddSecurityNote(true);
      setCopyButtonLabel('Copy code');
      setButtons([]);
    } else {
      setBodyText('Hello {{1}}, your order {{2}} status is now {{3}}.');
      setBodyExamples(['Alex', 'ORD-1042', 'Shipped']);
      setButtons([]);
    }
  }

  function loadPreset(kind: 'otp' | 'notification') {
    setError(null);
    setSuccess(null);
    setEditingId(null);
    if (kind === 'otp') {
      setCategory('AUTHENTICATION');
      setName('alo_login_otp');
      setLanguage('en_US');
      setHeaderText('');
      setBodyText('{{1}} is your verification code.');
      setBodyExamples(['482910']);
      setFooterText('');
      setCodeExpirationMinutes(10);
      setAddSecurityNote(true);
      setCopyButtonLabel('Copy code');
      setButtons([]);
    } else {
      setCategory('UTILITY');
      setName('alo_order_notification');
      setLanguage('en_US');
      setHeaderText('Order Update');
      setBodyText('Hi {{1}}, your order {{2}} has been {{3}}.');
      setBodyExamples(['Alex', 'ORD-1042', 'confirmed']);
      setFooterText('ALO Labs Alerts');
      setButtons([{ type: 'URL', text: 'View status', url: 'https://alolabs.net/orders/{{1}}', example: 'ORD-1042' }]);
    }
  }

  function startEdit(item: WhatsAppTemplateItem) {
    setError(null);
    setSuccess(null);
    setEditingId(item.id);
    setTargetOrgId(item.organizationId);
    setName(item.name);
    setLanguage(item.language);
    setCategory(item.category);
    setHeaderText(item.headerText ?? '');
    setBodyText(item.bodyText);
    setBodyExamples(Array.isArray(item.bodyExamples) ? item.bodyExamples : []);
    setFooterText(item.footerText ?? '');
    setCodeExpirationMinutes(item.codeExpirationMinutes ?? 10);
    setAddSecurityNote(item.addSecurityNote);
    const existingButtons = Array.isArray(item.buttons) ? item.buttons : [];
    if (item.category === 'AUTHENTICATION') {
      const copyBtn = existingButtons.find((b) => b.type === 'COPY_CODE');
      setCopyButtonLabel(copyBtn?.text || 'Copy code');
      setButtons([]);
    } else {
      setButtons(existingButtons.filter((b) => b.type !== 'COPY_CODE'));
    }
  }

  function buildPayload() {
    const base: Record<string, unknown> = {
      name: name.trim().toLowerCase(),
      language: language.trim() || 'en_US',
      category,
      bodyText: bodyText.trim(),
    };
    if (mode === 'admin' && targetOrgId.trim()) {
      base.organizationId = targetOrgId.trim();
    }
    if (category === 'AUTHENTICATION') {
      base.codeExpirationMinutes = Number(codeExpirationMinutes);
      base.addSecurityNote = addSecurityNote;
      base.buttons = [{ type: 'COPY_CODE', text: copyButtonLabel.trim() || 'Copy code' }];
    } else {
      base.headerText = headerText.trim() || null;
      base.footerText = footerText.trim() || null;
      base.bodyExamples = placeholders.map((_, idx) => (bodyExamples[idx] ?? '').trim());
      base.buttons = buttons.map((b) => ({
        type: b.type,
        text: b.text.trim(),
        ...(b.type === 'URL' ? { url: (b.url ?? '').trim(), example: (b.example ?? '').trim() || undefined } : {}),
      }));
    }
    return base;
  }

  async function saveTemplate(submitImmediately: boolean) {
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      const payload = buildPayload();
      const saved = editingId
        ? await apiPatch<WhatsAppTemplateItem>(`${basePath}/${encodeURIComponent(editingId)}`, payload)
        : await apiPost<WhatsAppTemplateItem>(basePath, payload);

      if (submitImmediately) {
        const res = await apiPost<{
          template: WhatsAppTemplateItem;
          liveStatus: string;
          submitted: boolean;
        }>(`${basePath}/${encodeURIComponent(saved.id)}/submit`, {});
        if (res.submitted) {
          setSuccess(`Template "${res.template.name}" submitted to Meta (status: ${res.template.status}).`);
        } else {
          setError(
            res.liveStatus === 'BLOCKED_MISSING_CREDENTIALS'
              ? `Saved "${res.template.name}", but Meta submission is BLOCKED: configure WABA ID and Access Token first.`
              : `Meta did not accept "${res.template.name}": ${res.template.lastErrorMessage || res.liveStatus}`,
          );
        }
      } else {
        setSuccess(`Saved draft template "${saved.name}" (${saved.language}).`);
      }
      resetForm(category);
      await loadTemplates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save WhatsApp template');
    } finally {
      setSaving(false);
    }
  }

  async function submitExisting(item: WhatsAppTemplateItem) {
    setError(null);
    setSuccess(null);
    setBusyId(item.id);
    try {
      const res = await apiPost<{
        template: WhatsAppTemplateItem;
        liveStatus: string;
        submitted: boolean;
      }>(`${basePath}/${encodeURIComponent(item.id)}/submit`, {});
      if (res.submitted) {
        setSuccess(`Submitted "${res.template.name}" to Meta (status: ${res.template.status}).`);
      } else if (res.liveStatus === 'BLOCKED_MISSING_CREDENTIALS') {
        setError(`BLOCKED: "${res.template.name}" could not be submitted because Meta WABA ID and Access Token are not configured on the server.`);
      } else {
        setError(res.template.lastErrorMessage || `Meta submission status: ${res.liveStatus}`);
      }
      await loadTemplates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit template to Meta');
    } finally {
      setBusyId(null);
    }
  }

  const syncFromMeta = useCallback(async (quiet = false) => {
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    if (quiet) {
      setQuietSyncing(true);
    } else {
      setError(null);
      setSuccess(null);
      setSyncing(true);
    }
    try {
      const params = new URLSearchParams();
      if (mode === 'admin' && organizationId?.trim()) params.set('organizationId', organizationId.trim());
      if (quiet) params.set('quiet', '1');
      const qs = params.toString() ? `?${params.toString()}` : '';
      const res = await apiPost<{
        synced: boolean;
        updatedCount: number;
        statusChangedCount?: number;
        remoteCount?: number;
        lastSyncedAt?: string;
        liveStatus: string;
        message?: string;
      }>(`${basePath}/sync${qs}`, {});

      const checkedTs = res.lastSyncedAt ?? new Date().toISOString();
      if (res.synced) {
        setPollFailed(false);
        setLastCheckedAt(checkedTs);
        setNextPollSec(pollIntervalRef.current);
        const changed = res.statusChangedCount ?? 0;
        if (quiet) {
          if (changed > 0) {
            setPollTone('ok');
            setPollMessage(`${changed} template review status${changed === 1 ? '' : 'es'} updated from Meta.`);
          } else {
            setPollMessage(null);
          }
          await loadTemplatesRef.current(true, true);
        } else {
          setPollMessage(null);
          setSuccess(
            changed > 0
              ? `Synced ${res.remoteCount ?? 0} template(s) from Meta (${changed} review status change${changed === 1 ? '' : 's'}).`
              : `Synced ${res.remoteCount ?? 0} template(s) from Meta (no status changes).`,
          );
          await loadTemplatesRef.current(false, true);
        }
      } else if (!quiet) {
        setPollFailed(true);
        setError(res.message || `Meta status sync unavailable (${res.liveStatus}).`);
      } else if (res.liveStatus === 'BLOCKED_MISSING_CREDENTIALS') {
        setPollFailed(false);
        setPollTone('warn');
        setPollMessage('Auto-poll paused — Meta credentials not configured.');
      } else {
        setPollFailed(true);
        setPollTone('warn');
        setPollMessage(res.message || `Last poll warning (${res.liveStatus}).`);
      }
    } catch (err) {
      setPollFailed(true);
      if (!quiet) {
        setError(err instanceof Error ? err.message : 'Failed to sync templates from Meta');
      } else {
        setPollTone('warn');
        setPollMessage('Auto-poll check failed; will retry on next cycle.');
      }
    } finally {
      syncInFlightRef.current = false;
      if (quiet) {
        setQuietSyncing(false);
      } else {
        setSyncing(false);
      }
    }
  }, [basePath, mode, organizationId]);

  const statusCounts = useMemo(() => {
    const items = data?.items ?? [];
    return {
      total: items.length,
      approved: items.filter((i) => i.status === 'APPROVED').length,
      pending: items.filter((i) => i.status === 'PENDING').length,
      rejected: items.filter((i) => i.status === 'REJECTED').length,
      blockedOrDraft: items.filter((i) => i.status === 'SUBMISSION_BLOCKED' || i.status === 'DRAFT').length,
    };
  }, [data?.items]);

  const visibleItems = useMemo(() => {
    const items = data?.items ?? [];
    if (!filterStatus) return items;
    return items.filter((i) => i.status === filterStatus);
  }, [data?.items, filterStatus]);

  const hasActiveFilters = Boolean(filterCategory || filterStatus || filterSearch.trim());
  const changedCount = Object.keys(statusChanges).length;
  const hasPendingTemplates = statusCounts.pending > 0;
  const isActivelyPolling = Boolean(
    autoPollEnabled && tabVisible && data?.metaConfigured && hasPendingTemplates,
  );

  useEffect(() => {
    if (!isActivelyPolling) {
      setNextPollSec(pollIntervalSec);
      return;
    }
    setNextPollSec(pollIntervalSec);
    const countdown = window.setInterval(() => {
      setNextPollSec((prev) => (prev <= 1 ? pollIntervalSec : prev - 1));
    }, 1000);
    const poller = window.setInterval(() => {
      void syncFromMeta(true);
    }, pollIntervalSec * 1000);
    return () => {
      window.clearInterval(countdown);
      window.clearInterval(poller);
    };
  }, [isActivelyPolling, pollIntervalSec, syncFromMeta]);

  useEffect(() => {
    const key = `${isActivelyPolling ? 'on' : 'off'}:${basePath}:${organizationId ?? ''}`;
    if (isActivelyPolling && lastAutoPollKeyRef.current !== key) {
      lastAutoPollKeyRef.current = key;
      void syncFromMeta(true);
    } else if (!isActivelyPolling) {
      lastAutoPollKeyRef.current = '';
    }
  }, [isActivelyPolling, basePath, organizationId, syncFromMeta]);

  async function setDefaultAuth(item: WhatsAppTemplateItem) {
    setError(null);
    setSuccess(null);
    setBusyId(item.id);
    try {
      const res = await apiPost<{
        defaultAuthTemplateName: string;
        defaultAuthTemplateLang: string;
        approved: boolean;
        status: string;
      }>(`${basePath}/${encodeURIComponent(item.id)}/set-default-auth`, {});
      setSuccess(
        res.approved
          ? `Set "${res.defaultAuthTemplateName}" (${res.defaultAuthTemplateLang}) as default OTP authentication template.`
          : `Set "${res.defaultAuthTemplateName}" (${res.defaultAuthTemplateLang}) as default OTP template (note: current status is ${res.status}, not yet APPROVED).`,
      );
      await loadTemplates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to set default auth template');
    } finally {
      setBusyId(null);
    }
  }

  async function deleteTemplate(item: WhatsAppTemplateItem) {
    setError(null);
    setSuccess(null);
    setBusyId(item.id);
    try {
      const res = await apiDelete<{ deleted: boolean; note?: string }>(
        `${basePath}/${encodeURIComponent(item.id)}`,
      );
      if (editingId === item.id) resetForm(category);
      setSuccess(res.note || `Deleted "${item.name}".`);
      await loadTemplates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete template');
    } finally {
      setBusyId(null);
    }
  }

  const previewBody = useMemo(() => {
    if (category === 'AUTHENTICATION') {
      const base = bodyText.trim() || '{{1}} is your verification code.';
      return base.replace(/\{\{1\}\}/g, '482910');
    }
    let rendered = bodyText;
    placeholders.forEach((p, idx) => {
      rendered = rendered.replaceAll(`{{${p}}}`, bodyExamples[idx]?.trim() || `[value ${p}]`);
    });
    return rendered;
  }, [category, bodyText, placeholders, bodyExamples]);

  return (
    <div className="card">
      <div className="pipeline-header">
        <div>
          <h3>WhatsApp Template Management (Meta-Approved)</h3>
          <p className="muted">
            Create, preview, submit, and track official Meta authentication (OTP) and utility notification templates directly from the dashboard.
          </p>
        </div>
        <div className="row">
          <button
            type="button"
            className="secondary"
            onClick={() => void syncFromMeta()}
            disabled={syncing}
          >
            {syncing ? 'Syncing…' : 'Sync status from Meta'}
          </button>
        </div>
      </div>

      {data && !data.metaConfigured && (
        <div className="error" role="status">
          <strong>BLOCKED — Direct Meta submission unavailable:</strong> Add the WhatsApp Business Account ID and Access Token in{' '}
          {mode === 'admin' ? 'Server-Side Provider Credentials below' : 'Admin → Delivery administration'} before submitting templates live. Drafts saved here are flagged as <code>SUBMISSION_BLOCKED</code> if you attempt submission.
        </div>
      )}

      {data?.defaultAuthTemplateName && (
        <div className="row" style={{ marginBottom: 10 }}>
          <span className="badge info">
            Default OTP template: <strong style={{ marginLeft: 4 }}>{data.defaultAuthTemplateName}</strong> ({data.defaultAuthTemplateLang})
          </span>
        </div>
      )}

      <ErrorBox error={error} />
      <SuccessBox message={success} />

      {/* Template Builder */}
      <div
        style={{
          background: 'var(--alo-surface-elevated)',
          border: '1px solid var(--alo-border)',
          borderRadius: '10px',
          padding: 16,
          marginTop: 12,
        }}
      >
        <div className="pipeline-header">
          <h3 style={{ marginBottom: 0 }}>
            {editingId ? `Edit Template Draft: ${name}` : 'Create New WhatsApp Template'}
          </h3>
          <div className="row">
            <button type="button" className="secondary" onClick={() => loadPreset('otp')}>
              Use OTP Preset
            </button>
            <button type="button" className="secondary" onClick={() => loadPreset('notification')}>
              Use Notification Preset
            </button>
            {editingId && (
              <button type="button" className="secondary" onClick={() => resetForm(category)}>
                Cancel Edit
              </button>
            )}
          </div>
        </div>

        <div className="grid" style={{ marginTop: 10 }}>
          <div>
            <label htmlFor="wa-tpl-name">Template name (snake_case)</label>
            <input
              id="wa-tpl-name"
              value={name}
              onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))}
              placeholder="alo_login_otp"
            />
          </div>
          <div>
            <label htmlFor="wa-tpl-lang">Language code</label>
            <input
              id="wa-tpl-lang"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              placeholder="en_US"
            />
          </div>
          <div>
            <label htmlFor="wa-tpl-cat">Category</label>
            <select
              id="wa-tpl-cat"
              value={category}
              onChange={(e) => {
                const next = e.target.value as TemplateCategory;
                setCategory(next);
                if (!editingId) {
                  if (next === 'AUTHENTICATION') {
                    setBodyText('{{1}} is your verification code.');
                    setBodyExamples(['123456']);
                    setButtons([]);
                  } else if (bodyText === '{{1}} is your verification code.') {
                    setBodyText('Hello {{1}}, your order {{2}} status is now {{3}}.');
                    setBodyExamples(['Alex', 'ORD-1042', 'Shipped']);
                  }
                }
              }}
            >
              <option value="AUTHENTICATION">Authentication (OTP / Login)</option>
              <option value="UTILITY">Utility (Notification / Transactional)</option>
              <option value="MARKETING">Marketing (Requires marketing opt-in)</option>
            </select>
          </div>
          {mode === 'admin' && (
            <div>
              <label htmlFor="wa-tpl-org">Organization ID (optional)</label>
              <input
                id="wa-tpl-org"
                value={targetOrgId}
                onChange={(e) => setTargetOrgId(e.target.value)}
                placeholder="Defaults to primary org"
              />
            </div>
          )}
        </div>

        {category === 'AUTHENTICATION' ? (
          <div className="grid" style={{ marginTop: 8 }}>
            <div>
              <label htmlFor="wa-tpl-expiry">Code expiration (minutes, 1–90)</label>
              <input
                id="wa-tpl-expiry"
                type="number"
                min={1}
                max={90}
                value={codeExpirationMinutes}
                onChange={(e) => setCodeExpirationMinutes(Number(e.target.value))}
              />
            </div>
            <div>
              <label htmlFor="wa-tpl-copy-lbl">Copy-code button label</label>
              <input
                id="wa-tpl-copy-lbl"
                maxLength={25}
                value={copyButtonLabel}
                onChange={(e) => setCopyButtonLabel(e.target.value)}
                placeholder="Copy code"
              />
            </div>
            <div style={{ alignSelf: 'flex-end', paddingBottom: 8 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, margin: 0 }}>
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={addSecurityNote}
                  onChange={(e) => setAddSecurityNote(e.target.checked)}
                />
                Include Meta security recommendation
              </label>
            </div>
          </div>
        ) : (
          <>
            <div className="grid" style={{ marginTop: 8 }}>
              <div>
                <label htmlFor="wa-tpl-header">Header text (optional, max 60)</label>
                <input
                  id="wa-tpl-header"
                  maxLength={60}
                  value={headerText}
                  onChange={(e) => setHeaderText(e.target.value)}
                  placeholder="Order Update"
                />
              </div>
              <div>
                <label htmlFor="wa-tpl-footer">Footer text (optional, max 60)</label>
                <input
                  id="wa-tpl-footer"
                  maxLength={60}
                  value={footerText}
                  onChange={(e) => setFooterText(e.target.value)}
                  placeholder="ALO Labs"
                />
              </div>
            </div>

            <div style={{ marginTop: 8 }}>
              <label htmlFor="wa-tpl-body">Body text (use sequential placeholders like {'{{1}}'}, {'{{2}}'})</label>
              <textarea
                id="wa-tpl-body"
                maxLength={1024}
                value={bodyText}
                onChange={(e) => setBodyText(e.target.value)}
                placeholder="Hi {{1}}, your request {{2}} has been updated."
              />
            </div>

            {placeholders.length > 0 && (
              <div className="grid" style={{ marginTop: 8 }}>
                {placeholders.map((p, idx) => (
                  <div key={p}>
                    <label htmlFor={`wa-tpl-ex-${p}`}>Sample value for {`{{${p}}}`}</label>
                    <input
                      id={`wa-tpl-ex-${p}`}
                      value={bodyExamples[idx] ?? ''}
                      onChange={(e) => {
                        const next = [...bodyExamples];
                        next[idx] = e.target.value;
                        setBodyExamples(next);
                      }}
                      placeholder={`Example ${p}`}
                    />
                  </div>
                ))}
              </div>
            )}

            <div style={{ marginTop: 12 }}>
              <div className="row" style={{ marginBottom: 6 }}>
                <span className="muted">Optional Buttons ({buttons.length}/3)</span>
                {buttons.length < 3 && (
                  <>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setButtons([...buttons, { type: 'URL', text: 'View details', url: 'https://alolabs.net/' }])}
                    >
                      + URL Button
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setButtons([...buttons, { type: 'QUICK_REPLY', text: 'Confirm' }])}
                    >
                      + Quick Reply
                    </button>
                  </>
                )}
              </div>
              {buttons.map((btn, idx) => (
                <div
                  key={`${btn.type}-${idx}`}
                  className="grid"
                  style={{
                    marginBottom: 8,
                    padding: 10,
                    border: '1px solid var(--alo-border)',
                    borderRadius: 8,
                    background: 'var(--alo-surface)',
                  }}
                >
                  <div>
                    <label>Type</label>
                    <input value={btn.type} readOnly />
                  </div>
                  <div>
                    <label>Label (max 25)</label>
                    <input
                      maxLength={25}
                      value={btn.text}
                      onChange={(e) => {
                        const next = [...buttons];
                        next[idx] = { ...next[idx], text: e.target.value };
                        setButtons(next);
                      }}
                    />
                  </div>
                  {btn.type === 'URL' && (
                    <>
                      <div>
                        <label>HTTPS URL</label>
                        <input
                          type="url"
                          value={btn.url ?? ''}
                          onChange={(e) => {
                            const next = [...buttons];
                            next[idx] = { ...next[idx], url: e.target.value };
                            setButtons(next);
                          }}
                          placeholder="https://alolabs.net/orders/{{1}}"
                        />
                      </div>
                      <div>
                        <label>Sample URL value (if dynamic)</label>
                        <input
                          value={btn.example ?? ''}
                          onChange={(e) => {
                            const next = [...buttons];
                            next[idx] = { ...next[idx], example: e.target.value };
                            setButtons(next);
                          }}
                          placeholder="ORD-1042"
                        />
                      </div>
                    </>
                  )}
                  <div style={{ alignSelf: 'flex-end' }}>
                    <button
                      type="button"
                      className="danger"
                      onClick={() => setButtons(buttons.filter((_, i) => i !== idx))}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {/* Live Preview */}
        <div
          style={{
            marginTop: 14,
            padding: 12,
            borderRadius: 10,
            border: '1px solid var(--alo-border)',
            background: 'var(--alo-surface)',
            maxWidth: 440,
          }}
        >
          <div className="muted" style={{ marginBottom: 6, fontWeight: 600 }}>Live WhatsApp Preview</div>
          {category !== 'AUTHENTICATION' && headerText && (
            <div style={{ fontWeight: 700, color: 'var(--alo-text)', marginBottom: 4 }}>{headerText}</div>
          )}
          <div style={{ color: 'var(--alo-text-body)', whiteSpace: 'pre-wrap' }}>{previewBody}</div>
          {category === 'AUTHENTICATION' && addSecurityNote && (
            <div className="muted" style={{ marginTop: 6 }}>For your security, do not share this code.</div>
          )}
          {category === 'AUTHENTICATION' && codeExpirationMinutes > 0 && (
            <div className="muted" style={{ marginTop: 4 }}>This code expires in {codeExpirationMinutes} minutes.</div>
          )}
          {category !== 'AUTHENTICATION' && footerText && (
            <div className="muted" style={{ marginTop: 6 }}>{footerText}</div>
          )}
          <div className="row" style={{ marginTop: 8 }}>
            {category === 'AUTHENTICATION' ? (
              <span className="badge info">{copyButtonLabel.trim() || 'Copy code'}</span>
            ) : (
              buttons.map((b, i) => (
                <span key={i} className="badge info">{b.text || b.type}</span>
              ))
            )}
          </div>
        </div>

        <div className="row" style={{ marginTop: 14 }}>
          <button
            type="button"
            className="secondary"
            onClick={() =>
              setPreviewTarget({
                source: 'draft',
                template: {
                  id: editingId ?? undefined,
                  name: name.trim().toLowerCase(),
                  language: language.trim() || 'en_US',
                  category,
                  headerText: category === 'AUTHENTICATION' ? null : headerText.trim() || null,
                  bodyText: bodyText.trim(),
                  bodyExamples:
                    category === 'AUTHENTICATION'
                      ? [bodyExamples[0]?.trim() || '482910']
                      : placeholders.map((_, idx) => (bodyExamples[idx] ?? '').trim()),
                  footerText: category === 'AUTHENTICATION' ? null : footerText.trim() || null,
                  codeExpirationMinutes: category === 'AUTHENTICATION' ? Number(codeExpirationMinutes) : null,
                  addSecurityNote: category === 'AUTHENTICATION' ? addSecurityNote : false,
                  buttons:
                    category === 'AUTHENTICATION'
                      ? [{ type: 'COPY_CODE', text: copyButtonLabel.trim() || 'Copy code' }]
                      : buttons,
                },
              })
            }
          >
            Preview &amp; Test Variables
          </button>
          <button
            type="button"
            className="secondary"
            disabled={saving || !name.trim()}
            onClick={() => void saveTemplate(false)}
          >
            {saving ? 'Saving…' : editingId ? 'Save Draft Changes' : 'Save Draft'}
          </button>
          <button
            type="button"
            disabled={saving || !name.trim()}
            onClick={() => void saveTemplate(true)}
          >
            {saving ? 'Submitting…' : 'Save & Submit to Meta'}
          </button>
        </div>
      </div>

      {/* Live Meta Review Status Summary & Auto-Polling */}
      <div className="wa-review-bar" aria-live="polite">
        <div className="wa-review-chips" role="group" aria-label="Quick filter by Meta review status">
          <button
            type="button"
            className={`wa-review-chip ${filterStatus === '' ? 'active' : ''}`}
            onClick={() => setFilterStatus('')}
          >
            All <span className="tabular-nums">{statusCounts.total}</span>
          </button>
          <button
            type="button"
            className={`wa-review-chip tone-ok ${filterStatus === 'APPROVED' ? 'active' : ''}`}
            onClick={() => setFilterStatus(filterStatus === 'APPROVED' ? '' : 'APPROVED')}
          >
            <span aria-hidden="true">✓</span> APPROVED <span className="tabular-nums">{statusCounts.approved}</span>
          </button>
          <button
            type="button"
            className={`wa-review-chip tone-warn ${filterStatus === 'PENDING' ? 'active' : ''}`}
            onClick={() => setFilterStatus(filterStatus === 'PENDING' ? '' : 'PENDING')}
          >
            {isActivelyPolling ? (
              <span className="wa-live-dot warn" aria-hidden="true" />
            ) : (
              <span aria-hidden="true">!</span>
            )}
            PENDING <span className="tabular-nums">{statusCounts.pending}</span>
          </button>
          <button
            type="button"
            className={`wa-review-chip tone-bad ${filterStatus === 'REJECTED' ? 'active' : ''}`}
            onClick={() => setFilterStatus(filterStatus === 'REJECTED' ? '' : 'REJECTED')}
          >
            <span aria-hidden="true">×</span> REJECTED <span className="tabular-nums">{statusCounts.rejected}</span>
          </button>
        </div>

        <div className="wa-poll-controls">
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0, cursor: 'pointer' }}>
            <input
              type="checkbox"
              style={{ width: 'auto' }}
              checked={autoPollEnabled}
              onChange={(e) => setAutoPollEnabled(e.target.checked)}
            />
            Auto-poll Meta
          </label>
          <select
            aria-label="Polling interval"
            className="wa-poll-select"
            value={pollIntervalSec}
            onChange={(e) => {
              const next = Number(e.target.value);
              setPollIntervalSec(next);
              setNextPollSec(next);
            }}
          >
            <option value={15}>Every 15s</option>
            <option value={30}>Every 30s</option>
            <option value={60}>Every 60s</option>
          </select>
          {quietSyncing ? (
            <span className="badge info wa-status-badge">
              <span className="wa-live-dot" aria-hidden="true" />
              Checking Meta…
            </span>
          ) : isActivelyPolling && pollFailed ? (
            <span className="badge warn wa-status-badge">
              <span aria-hidden="true">!</span>
              Retrying in {nextPollSec}s
            </span>
          ) : isActivelyPolling ? (
            <span className="badge ok wa-status-badge">
              <span className="wa-live-dot" aria-hidden="true" />
              Live · next in {nextPollSec}s
            </span>
          ) : !data?.metaConfigured ? (
            <span className="badge warn wa-status-badge">
              <span aria-hidden="true">!</span>
              Paused (no Meta credentials)
            </span>
          ) : !autoPollEnabled ? (
            <span className="badge wa-status-badge">Auto-poll paused</span>
          ) : !tabVisible ? (
            <span className="badge wa-status-badge">Paused (tab hidden)</span>
          ) : (
            <span className="badge info wa-status-badge">
              <span aria-hidden="true">○</span>
              Idle (no pending reviews)
            </span>
          )}
          {data?.metaConfigured && (
            <button
              type="button"
              className="secondary wa-poll-btn"
              disabled={syncing || quietSyncing}
              onClick={() => void syncFromMeta(true)}
            >
              {quietSyncing ? 'Checking…' : 'Check now'}
            </button>
          )}
          {changedCount > 0 && (
            <button
              type="button"
              className="secondary wa-poll-btn"
              onClick={() => setStatusChanges({})}
            >
              Dismiss updates ({changedCount})
            </button>
          )}
          {lastCheckedAt && (
            <span className="muted">Last checked: {formatTime(lastCheckedAt)}</span>
          )}
        </div>
      </div>

      {pollMessage && (
        <div className={pollTone === 'warn' ? 'error' : 'success'} role="status" style={{ marginTop: 10 }}>
          {pollMessage}
        </div>
      )}

      {/* Filters & Registry */}
      <div className="grid" style={{ marginTop: 14 }}>
        <div>
          <label htmlFor="wa-flt-cat">Filter by category</label>
          <select id="wa-flt-cat" value={filterCategory} onChange={(e) => setFilterCategory(e.target.value)}>
            <option value="">All categories</option>
            <option value="AUTHENTICATION">Authentication (OTP)</option>
            <option value="UTILITY">Utility (Notification)</option>
            <option value="MARKETING">Marketing</option>
          </select>
        </div>
        <div>
          <label htmlFor="wa-flt-st">Filter by status</label>
          <select id="wa-flt-st" value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}>
            <option value="">All statuses</option>
            <option value="DRAFT">Draft</option>
            <option value="SUBMISSION_BLOCKED">Submission blocked</option>
            <option value="PENDING">Pending Meta review</option>
            <option value="APPROVED">Approved</option>
            <option value="REJECTED">Rejected</option>
            <option value="PAUSED">Paused</option>
            <option value="DISABLED">Disabled</option>
          </select>
        </div>
        <div>
          <label htmlFor="wa-flt-q">Search</label>
          <input
            id="wa-flt-q"
            value={filterSearch}
            onChange={(e) => setFilterSearch(e.target.value)}
            placeholder="Template name or body"
          />
        </div>
      </div>

      <div style={{ overflowX: 'auto', marginTop: 14 }}>
        {loading ? (
          <p className="muted">Loading WhatsApp templates…</p>
        ) : !data || data.items.length === 0 ? (
          hasActiveFilters ? (
            <div className="wa-empty-state">
              <p className="muted" style={{ margin: 0 }}>
                No WhatsApp templates match the current filters.
              </p>
              <button
                type="button"
                className="secondary wa-poll-btn"
                onClick={() => {
                  setFilterCategory('');
                  setFilterStatus('');
                  setFilterSearch('');
                }}
              >
                Clear filters
              </button>
            </div>
          ) : (
            <p className="muted">No WhatsApp templates created yet. Use a preset above to create your first OTP or notification template.</p>
          )
        ) : visibleItems.length === 0 ? (
          <div className="wa-empty-state">
            <p className="muted" style={{ margin: 0 }}>
              No templates with status <strong>{filterStatus.replace(/_/g, ' ')}</strong>.
            </p>
            <button
              type="button"
              className="secondary wa-poll-btn"
              onClick={() => setFilterStatus('')}
            >
              Show all statuses ({statusCounts.total})
            </button>
          </div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Template</th>
                <th>Category</th>
                <th>Meta Review Status</th>
                <th>Meta ID</th>
                <th>Updated</th>
                <th>Notes / Rejection Reason</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {visibleItems.map((item) => {
                const isDefault =
                  data.defaultAuthTemplateName === item.name &&
                  data.defaultAuthTemplateLang === item.language;
                const transition = statusChanges[item.id];
                const canEdit =
                  item.status === 'DRAFT' ||
                  item.status === 'SUBMISSION_BLOCKED' ||
                  item.status === 'REJECTED';
                const canSubmit = item.status !== 'APPROVED' && item.status !== 'PENDING';
                return (
                  <tr key={item.id} className={transition ? 'wa-row-changed' : undefined}>
                    <td>
                      <div className="mono"><strong>{item.name}</strong></div>
                      <div className="muted">
                        {item.language}
                        {isDefault ? ' · Default OTP' : ''}
                      </div>
                    </td>
                    <td><span className="badge">{item.category}</span></td>
                    <td>
                      {templateStatusBadge(item.status, isActivelyPolling)}
                      {transition && (
                        <div className="wa-transition-pill" role="status">
                          Updated: {transition.from.replace(/_/g, ' ')} → {transition.to.replace(/_/g, ' ')}
                        </div>
                      )}
                      <div className="wa-meta-sync-note">
                        {item.lastSyncedAt
                          ? `Synced ${formatTime(item.lastSyncedAt)}`
                          : item.status === 'PENDING'
                            ? 'Awaiting Meta review'
                            : 'Not synced with Meta'}
                      </div>
                    </td>
                    <td className="mono muted">{item.metaTemplateId ?? '—'}</td>
                    <td className="muted">{formatTime(item.updatedAt)}</td>
                    <td>
                      {item.rejectedReason ? (
                        <div className="wa-rejection-note">
                          <strong>Rejected:</strong> {item.rejectedReason}
                        </div>
                      ) : item.lastErrorMessage ? (
                        <div className="wa-error-note">{item.lastErrorMessage}</div>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      <div className="row">
                        <button
                          type="button"
                          className="secondary"
                          onClick={() =>
                            setPreviewTarget({
                              source: 'saved',
                              savedItem: item,
                              template: {
                                id: item.id,
                                name: item.name,
                                language: item.language,
                                category: item.category,
                                status: item.status,
                                headerText: item.headerText,
                                bodyText: item.bodyText,
                                bodyExamples: Array.isArray(item.bodyExamples) ? item.bodyExamples : [],
                                footerText: item.footerText,
                                codeExpirationMinutes: item.codeExpirationMinutes,
                                addSecurityNote: item.addSecurityNote,
                                buttons: Array.isArray(item.buttons) ? item.buttons : [],
                              },
                            })
                          }
                        >
                          Preview
                        </button>
                        {canEdit && (
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => startEdit(item)}
                            disabled={busyId === item.id}
                          >
                            Edit
                          </button>
                        )}
                        {canSubmit && (
                          <button
                            type="button"
                            onClick={() => void submitExisting(item)}
                            disabled={busyId === item.id}
                          >
                            Submit
                          </button>
                        )}
                        {mode === 'admin' && item.category === 'AUTHENTICATION' && !isDefault && (
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => void setDefaultAuth(item)}
                            disabled={busyId === item.id}
                          >
                            Set Default OTP
                          </button>
                        )}
                        <button
                          type="button"
                          className="danger"
                          onClick={() => void deleteTemplate(item)}
                          disabled={busyId === item.id}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <WhatsAppTemplatePreviewModal
        template={previewTarget?.template ?? null}
        metaConfigured={Boolean(data?.metaConfigured)}
        submitting={
          previewTarget?.source === 'draft'
            ? saving
            : Boolean(previewTarget?.savedItem && busyId === previewTarget.savedItem.id)
        }
        canSubmit={
          previewTarget?.source === 'draft'
            ? true
            : Boolean(
                previewTarget?.savedItem &&
                previewTarget.savedItem.status !== 'APPROVED' &&
                previewTarget.savedItem.status !== 'PENDING',
              )
        }
        submitLabel={
          previewTarget?.source === 'draft'
            ? 'Save & Submit to Meta'
            : 'Submit to Meta for Review'
        }
        onClose={() => setPreviewTarget(null)}
        onSubmit={() => {
          const current = previewTarget;
          setPreviewTarget(null);
          if (!current) return;
          if (current.source === 'draft') {
            void saveTemplate(true);
          } else if (current.savedItem) {
            void submitExisting(current.savedItem);
          }
        }}
      />
    </div>
  );
}
