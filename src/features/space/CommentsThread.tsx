import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Send, Pencil, Trash2, Mail } from 'lucide-react';
import type { Comment, SpaceMember } from '@/types';
import { Avatar } from '@/components/Avatar';
import { localeTag } from '@/lib/utils';
import { splitSender } from '@/lib/inbound';

/** E-mail comprido aparece recolhido: uma resposta longa não engole a conversa. */
const EMAIL_FOLD_CHARS = 700;

/** @handle of a member: e-mail local part, else first name (lowercased). */
function handleOf(m: SpaceMember): string {
  const email = m.profile?.email;
  if (email) return email.split('@')[0].toLowerCase();
  return (m.profile?.name ?? '').split(/\s+/)[0].toLowerCase();
}

/** Renders a comment body highlighting @mentions. */
function renderBody(body: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const re = /@([\w.\-+]+)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let k = 0;
  while ((match = re.exec(body))) {
    if (match.index > last) parts.push(body.slice(last, match.index));
    parts.push(
      <span key={k++} className="rounded bg-brand-indigo/15 px-1 font-semibold text-brand-indigo">
        @{match[1]}
      </span>,
    );
    last = match.index + match[0].length;
  }
  if (last < body.length) parts.push(body.slice(last));
  return parts;
}

/** @handles escritos no texto -> ids dos membros mencionados. */
function mentionIdsOf(text: string, members: SpaceMember[]): string[] {
  const tokens = (text.match(/@([\w.\-+]+)/g) ?? []).map((x) => x.slice(1).toLowerCase());
  const ids = members
    .filter(
      (m) =>
        tokens.includes(handleOf(m)) ||
        tokens.includes((m.profile?.name ?? '').split(/\s+/)[0].toLowerCase()),
    )
    .map((m) => m.user_id);
  return Array.from(new Set(ids));
}

/**
 * Textarea com sugestao de @mencao. Existe como componente porque a
 * mesma caixa serve para escrever e para corrigir: antes a mencao estava
 * grudada no campo de escrever, e quem editava nao conseguia marcar
 * ninguem -- tinha de apagar o comentario e escrever outro.
 */
function MentionBox({
  value,
  onChange,
  members,
  rows,
  className,
  placeholder,
  autoFocus,
  above,
}: {
  value: string;
  onChange: (v: string) => void;
  members: SpaceMember[];
  rows: number;
  className?: string;
  placeholder?: string;
  autoFocus?: boolean;
  /** Lista acima da caixa (campo de escrever, que fica no pe da conversa). */
  above?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [query, setQuery] = useState<string | null>(null);

  const suggestions = useMemo(() => {
    if (query == null) return [];
    const q = query.toLowerCase();
    return members
      .filter((m) => m.profile && (m.profile.name.toLowerCase().includes(q) || handleOf(m).includes(q)))
      .slice(0, 5);
  }, [query, members]);

  function handle(v: string) {
    onChange(v);
    const caret = ref.current?.selectionStart ?? v.length;
    const m = v.slice(0, caret).match(/@([\w.\-+]*)$/);
    setQuery(m ? m[1] : null);
  }

  function pick(m: SpaceMember) {
    const caret = ref.current?.selectionStart ?? value.length;
    const before = value.slice(0, caret).replace(/@([\w.\-+]*)$/, `@${handleOf(m)} `);
    onChange(before + value.slice(caret));
    setQuery(null);
    ref.current?.focus();
  }

  return (
    <div className="relative flex-1">
      <textarea
        ref={ref}
        value={value}
        onChange={(e) => handle(e.target.value)}
        rows={rows}
        className={className}
        placeholder={placeholder}
        autoFocus={autoFocus}
      />
      {suggestions.length > 0 && (
        <div
          className={`absolute left-0 z-30 w-64 overflow-hidden rounded-lg border border-line/10 bg-surface-overlay shadow-lift ${
            above ? 'bottom-full mb-1' : 'top-full mt-1'
          }`}
        >
          {suggestions.map((m) => (
            <button
              key={m.user_id}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(m)}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-line/5"
            >
              <Avatar name={m.profile!.name} src={m.profile?.avatar_url} id={m.user_id} size={22} />
              <span className="font-medium">{m.profile!.name}</span>
              <span className="text-xs text-ink-faint">@{handleOf(m)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function CommentsThread({
  comments,
  members,
  canComment,
  locale,
  currentUserId,
  canModerate,
  onSend,
  onEdit,
  onDelete,
}: {
  comments: Comment[];
  members: SpaceMember[];
  canComment: boolean;
  locale: string;
  /** Quem está olhando — só ele pode corrigir os próprios comentários. */
  currentUserId: string | null;
  /** Quem administra pode apagar comentário alheio, mas nunca reescrever. */
  canModerate: boolean;
  onSend: (body: string, mentionIds: string[]) => Promise<void>;
  onEdit: (id: string, body: string, mentionIds: string[]) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set());

  async function send() {
    const text = body.trim();
    if (!text) return;
    setBusy(true);
    try {
      await onSend(text, mentionIdsOf(text, members));
      setBody('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      {comments.length > 0 && (
        <ul className="space-y-2.5">
          {comments.map((c) => {
            // Comentário que chegou pelo endereço do card. Contato de fora
            // não tem `author`: o nome vem do próprio e-mail.
            const viaEmail = c.source === 'email';
            const sender = viaEmail ? splitSender(c.external_from) : null;
            const who = c.author?.name ?? sender?.name ?? sender?.address ?? '—';
            const folded = viaEmail && c.body.length > EMAIL_FOLD_CHARS && !unfolded.has(c.id);
            return (
            <li key={c.id} className="flex gap-2.5">
              <Avatar
                name={c.author?.name ?? sender?.name ?? sender?.address ?? '?'}
                src={c.author?.avatar_url}
                id={c.author_id ?? sender?.address ?? c.id}
                size={28}
              />
              <div className="min-w-0 flex-1 rounded-lg border border-line/10 bg-surface-raised px-3 py-2">
                <div className="flex items-start gap-2">
                  <p className="min-w-0 flex-1 text-xs text-ink-faint">
                    <span className="font-semibold text-ink-soft" title={sender?.address || undefined}>{who}</span>{' '}
                    {viaEmail && (
                      <span
                        className="mr-0.5 inline-flex items-center gap-0.5 rounded bg-brand-indigo/10 px-1 py-px align-middle text-[10px] font-semibold text-brand-indigo"
                        title={sender?.address || undefined}
                      >
                        <Mail size={10} /> {t('inbound.viaEmail')}
                      </span>
                    )}
                    · {new Date(c.created_at).toLocaleString(localeTag(locale), { dateStyle: 'short', timeStyle: 'short' })}
                    {c.edited_at && <span className="italic"> · {t('item.commentEdited')}</span>}
                  </p>

                  {/* Só o autor corrige o que escreveu; quem administra pode apagar. */}
                  <div className="flex shrink-0 gap-0.5">
                    {c.author_id === currentUserId && editingId !== c.id && (
                      <button
                        className="text-ink-faint transition hover:text-brand-indigo"
                        title={t('common.edit')}
                        onClick={() => {
                          setEditingId(c.id);
                          setDraft(c.body);
                        }}
                      >
                        <Pencil size={13} />
                      </button>
                    )}
                    {(c.author_id === currentUserId || canModerate) && (
                      <button
                        className="text-ink-faint transition hover:text-red-500"
                        title={t('common.delete')}
                        onClick={() => confirm(t('item.commentDeleteConfirm')) && onDelete(c.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>

                {editingId === c.id ? (
                  <div className="mt-1.5 space-y-2">
                    <MentionBox
                      value={draft}
                      onChange={setDraft}
                      members={members}
                      rows={3}
                      autoFocus
                      className="field w-full resize-none text-sm"
                    />
                    <div className="flex justify-end gap-2">
                      <button className="btn-secondary px-2.5 py-1 text-xs" onClick={() => setEditingId(null)}>
                        {t('common.cancel')}
                      </button>
                      <button
                        className="btn-primary px-2.5 py-1 text-xs"
                        disabled={!draft.trim() || draft.trim() === c.body}
                        onClick={async () => {
                          const text = draft.trim();
                          await onEdit(c.id, text, mentionIdsOf(text, members));
                          setEditingId(null);
                        }}
                      >
                        {t('common.save')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    {viaEmail && c.email_subject && (
                      <p className="mt-0.5 text-xs font-semibold text-ink-soft">{c.email_subject}</p>
                    )}
                    <p className="mt-0.5 whitespace-pre-wrap text-sm">
                      {c.body ? (
                        renderBody(folded ? `${c.body.slice(0, EMAIL_FOLD_CHARS).trimEnd()}…` : c.body)
                      ) : viaEmail ? (
                        <span className="italic text-ink-faint">{t('inbound.noText')}</span>
                      ) : null}
                    </p>
                    {viaEmail && c.body.length > EMAIL_FOLD_CHARS && (
                      <button
                        className="mt-1 text-xs font-medium text-brand-indigo hover:underline"
                        onClick={() =>
                          setUnfolded((prev) => {
                            const next = new Set(prev);
                            if (next.has(c.id)) next.delete(c.id);
                            else next.add(c.id);
                            return next;
                          })
                        }
                      >
                        {folded ? t('inbound.showMore') : t('inbound.showLess')}
                      </button>
                    )}
                  </>
                )}
              </div>
            </li>
            );
          })}
        </ul>
      )}

      {canComment && (
        <div className="relative">
          <div className="flex items-end gap-2">
            <MentionBox
              value={body}
              onChange={setBody}
              members={members}
              placeholder={t('item.writeComment')}
              rows={2}
              above
              className="field min-h-[56px] w-full resize-none"
            />
            <button className="btn-primary h-10 w-10 rounded-lg p-0" onClick={send} disabled={busy || !body.trim()}>
              <Send size={16} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
