import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy, Paperclip, RefreshCw, ShieldAlert } from 'lucide-react';
import type { InboundEmail, Item } from '@/types';
import { api } from '@/lib/api';
import { cardAddress, daysToExpire } from '@/lib/inbound';
import { localeTag } from '@/lib/utils';

/**
 * Endereço de e-mail do card + fila de espera.
 *
 * Quem põe o endereço em cópia numa conversa faz cada mensagem virar
 * comentário (e os anexos irem para Anexos) — isso roda nas Edge Functions.
 * Aqui fica o que a pessoa vê: o endereço para copiar e os e-mails que
 * ficaram esperando decisão (remetente de fora do Espaço, ou que não provou
 * ser quem diz ser).
 */
export function CardEmailBox({
  item,
  canEdit,
  locale,
  onTokenChange,
  onDelivered,
}: {
  item: Item;
  canEdit: boolean;
  locale: string;
  onTokenChange: (token: string) => void;
  /** Um e-mail aceito virou comentário/anexos: a tela recarrega os dois. */
  onDelivered: () => void;
}) {
  const { t } = useTranslation();
  const [held, setHeld] = useState<InboundEmail[]>([]);
  const [copied, setCopied] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const [noContact, setNoContact] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api.inbound.listHeld(item.id).then((rows) => active && setHeld(rows));
    return () => {
      active = false;
    };
  }, [item.id]);

  if (!item.mail_token) return null;
  const address = cardAddress(item.mail_token);

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Sem acesso à área de transferência: o endereço está na tela para copiar à mão.
    }
  }

  async function regenerate() {
    if (!confirm(t('inbound.regenerateConfirm'))) return;
    setRegenerating(true);
    setError(null);
    try {
      onTokenChange(await api.inbound.regenerateToken(item.id));
    } catch (e) {
      console.error('[inbound] não consegui trocar o endereço', e);
      setError(t('inbound.regenerateFailed'));
    } finally {
      setRegenerating(false);
    }
  }

  async function decide(h: InboundEmail, action: 'approve' | 'reject') {
    setBusyId(h.id);
    setError(null);
    try {
      const addContact = action === 'approve' && h.reason === 'unknown_sender' && !noContact.has(h.id);
      await api.inbound.decide(h.id, action, addContact);
      setHeld((prev) => prev.filter((x) => x.id !== h.id));
      if (action === 'approve') onDelivered();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('[inbound] decisão não concluída', e);
      if (msg === 'expired') {
        setHeld((prev) => prev.filter((x) => x.id !== h.id));
        setError(t('inbound.expired'));
      } else {
        setError(t('inbound.decideFailed'));
      }
    } finally {
      setBusyId(null);
    }
  }

  const fmt = (iso: string) =>
    new Date(iso).toLocaleString(localeTag(locale), { dateStyle: 'short', timeStyle: 'short' });

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 rounded-lg border border-line/10 bg-surface-raised px-3 py-2">
        <code className="min-w-0 flex-1 select-all truncate text-xs text-ink-soft" title={address}>
          {address}
        </code>
        <button
          className="shrink-0 text-ink-faint transition hover:text-brand-indigo"
          title={copied ? t('inbound.copied') : t('inbound.copy')}
          onClick={copy}
        >
          {copied ? <Check size={14} className="text-emerald-500" /> : <Copy size={14} />}
        </button>
        {canEdit && (
          <button
            className="shrink-0 text-ink-faint transition hover:text-brand-indigo disabled:opacity-50"
            title={t('inbound.regenerate')}
            onClick={regenerate}
            disabled={regenerating}
          >
            <RefreshCw size={14} className={regenerating ? 'animate-spin' : undefined} />
          </button>
        )}
      </div>
      <p className="text-xs text-ink-faint">{t('inbound.hint')}</p>

      {held.length > 0 && (
        <div className="space-y-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400">
            <ShieldAlert size={14} /> {t('inbound.heldTitle', { count: held.length })}
          </p>
          <ul className="space-y-2">
            {held.map((h) => {
              const days = daysToExpire(h.received_at);
              const busy = busyId === h.id;
              return (
                <li key={h.id} className="space-y-1 rounded-md bg-surface-base/70 px-2.5 py-2 text-xs">
                  <p className="min-w-0 truncate">
                    <span className="font-semibold text-ink-soft">{h.from_name ?? h.from_address}</span>
                    {h.from_name && <span className="text-ink-faint"> &lt;{h.from_address}&gt;</span>}
                  </p>
                  {h.subject && <p className="font-medium text-ink-soft">{h.subject}</p>}
                  {h.preview && <p className="max-h-16 overflow-hidden whitespace-pre-wrap text-ink-faint">{h.preview}</p>}
                  <p className="flex flex-wrap items-center gap-x-1.5 text-ink-faint">
                    <span>{fmt(h.received_at)}</span>
                    {h.attachment_count > 0 && (
                      <span className="inline-flex items-center gap-0.5">
                        · <Paperclip size={11} /> {t('inbound.attachments', { count: h.attachment_count })}
                      </span>
                    )}
                    <span>· {days > 0 ? t('inbound.expiresIn', { count: days }) : t('inbound.expiresToday')}</span>
                  </p>
                  <p className="text-amber-700 dark:text-amber-300">
                    {h.reason === 'unverified'
                      ? t('inbound.reasonUnverified', { email: h.from_address })
                      : h.reason === 'no_permission'
                        ? t('inbound.reasonNoPermission')
                        : t('inbound.reasonUnknown')}
                  </p>
                  {canEdit && h.reason === 'unknown_sender' && (
                    <label className="flex cursor-pointer items-start gap-1.5 text-ink-soft">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={!noContact.has(h.id)}
                        onChange={(e) =>
                          setNoContact((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.delete(h.id);
                            else next.add(h.id);
                            return next;
                          })
                        }
                      />
                      <span>{t('inbound.addContact', { email: h.from_address })}</span>
                    </label>
                  )}
                  {canEdit && (
                    <div className="flex justify-end gap-2 pt-0.5">
                      <button className="btn-secondary px-2.5 py-1 text-xs" disabled={busy} onClick={() => decide(h, 'reject')}>
                        {t('inbound.reject')}
                      </button>
                      <button className="btn-primary px-2.5 py-1 text-xs" disabled={busy} onClick={() => decide(h, 'approve')}>
                        {busy ? t('common.loading') : t('inbound.approve')}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {error && <p className="text-xs text-red-500">{error}</p>}
    </div>
  );
}
