// Deno / Supabase Edge runtime module (não faz parte do build do Vite).
// E-mail no card — a parte que fala com o Resend e com o banco. As regras
// puras (assinatura, limpeza do texto, autenticação) ficam em
// inbound-parse.ts, que tem testes.
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { attachmentVerdict, cleanBody, htmlToText, isForward, storageSafeName } from './inbound-parse.ts';

// Sobrescrever só serve ao teste local (servidor falso no lugar do Resend).
const RESEND_API = Deno.env.get('RESEND_API_URL') || 'https://api.resend.com';

/** GET /emails/receiving/{id} — só os campos que o app usa. */
export interface ReceivedEmail {
  id: string;
  created_at?: string;
  from?: string;
  subject?: string | null;
  text?: string | null;
  html?: string | null;
  headers?: Record<string, unknown> | null;
  authentication?: { spf?: string | null; dkim?: string | null; dmarc?: string | null } | null;
}

/** GET /emails/receiving/{id}/attachments — o link de download vale 1 hora. */
export interface ReceivedAttachment {
  id: string;
  filename?: string | null;
  size?: number | null;
  content_type?: string | null;
  content_disposition?: string | null;
  download_url: string;
}

export class ResendError extends Error {
  status: number;
  constructor(status: number, detail: string) {
    super(`Resend respondeu HTTP ${status}: ${detail.slice(0, 300)}`);
    this.status = status;
  }
}

/** O que dizer quando o Resend recusa a leitura — quase sempre é a chave. */
export const KEY_HINT =
  'O Resend recusou a leitura do e-mail recebido. A chave em RESEND_API_KEY provavelmente é só de envio ' +
  '("Sending access"): crie no Resend uma chave "Full access" e grave como secret RESEND_INBOUND_KEY.';

function resendKey(): string {
  // Chave própria para leitura, se houver: a de envio pode ser "Sending
  // access", que não lê e-mail recebido.
  const key = Deno.env.get('RESEND_INBOUND_KEY') || Deno.env.get('RESEND_API_KEY');
  if (!key) throw new Error('Nenhuma chave do Resend configurada (RESEND_INBOUND_KEY ou RESEND_API_KEY).');
  return key;
}

async function resendGet<T>(path: string): Promise<T> {
  const res = await fetch(`${RESEND_API}${path}`, { headers: { Authorization: `Bearer ${resendKey()}` } });
  if (!res.ok) throw new ResendError(res.status, await res.text().catch(() => ''));
  return (await res.json()) as T;
}

/** O Resend guarda o e-mail recebido por 30 dias; depois disso, 404. */
export function getReceivedEmail(id: string): Promise<ReceivedEmail> {
  return resendGet<ReceivedEmail>(`/emails/receiving/${encodeURIComponent(id)}`);
}

export async function listReceivedAttachments(id: string): Promise<ReceivedAttachment[]> {
  const out: ReceivedAttachment[] = [];
  let after = '';
  for (let page = 0; page < 20; page++) {
    const qs = new URLSearchParams({ limit: '100' });
    if (after) qs.set('after', after);
    const j = await resendGet<{ data?: ReceivedAttachment[]; has_more?: boolean }>(
      `/emails/receiving/${encodeURIComponent(id)}/attachments?${qs}`,
    );
    const data = j.data ?? [];
    out.push(...data);
    if (!j.has_more || data.length === 0) break;
    after = data[data.length - 1].id;
  }
  return out;
}

export interface Sender {
  /** `readonly` = membro cujo perfil de acesso não permite comentar. */
  kind: 'member' | 'contact' | 'readonly' | 'unknown';
  userId: string | null;
  contactId: string | null;
  name: string | null;
}

/**
 * Membro que pode comentar tem preferência sobre contato (a mesma pessoa
 * pode ser os dois). Membro sem permissão de comentar só cai em `readonly`
 * se também não for contato cadastrado: cadastrar o contato foi decisão
 * explícita de quem edita o Espaço.
 */
export async function findSender(sb: SupabaseClient, spaceId: string, address: string): Promise<Sender> {
  const { data, error } = await sb.rpc('inbound_sender', { p_space: spaceId, p_email: address });
  if (error) throw error;
  const rows = (data ?? []) as Array<{
    kind: string;
    user_id: string | null;
    contact_id: string | null;
    name: string | null;
    can_comment: boolean | null;
  }>;
  const m = rows.find((r) => r.kind === 'member');
  if (m && m.can_comment) return { kind: 'member', userId: m.user_id, contactId: null, name: m.name };
  const c = rows.find((r) => r.kind === 'contact');
  if (c) return { kind: 'contact', userId: null, contactId: c.contact_id, name: c.name };
  if (m) return { kind: 'readonly', userId: m.user_id, contactId: null, name: m.name };
  return { kind: 'unknown', userId: null, contactId: null, name: null };
}

/** O que a pessoa escreveu, sem o histórico citado. A parte de texto tem preferência. */
export function emailBody(email: ReceivedEmail): string {
  const forward = isForward(email.subject);
  if (email.text && email.text.trim()) return cleanBody(email.text, { forward });
  if (email.html) return cleanBody(htmlToText(email.html, { cutQuotes: !forward }), { forward });
  return '';
}

export interface DeliverResult {
  commentId: string;
  imported: number;
  tooBig: string[];
}

/**
 * Grava o e-mail no card: um comentário e os anexos. IDEMPOTENTE — o Resend
 * reenvia o aviso quando a Function falha, e duas entregas podem até correr
 * ao mesmo tempo. Os índices únicos (item_id, external_id) em `comments` e
 * `attachments` garantem que nada entra duas vezes; o caminho no Storage é
 * fixo por anexo, então reenviar só sobrescreve o mesmo arquivo.
 */
export async function deliverToItem(
  sb: SupabaseClient,
  opts: {
    email: ReceivedEmail;
    item: { id: string; space_id: string };
    fromAddress: string;
    displayName: string | null;
    authorId: string | null;
  },
): Promise<DeliverResult> {
  const { email, item } = opts;

  const all = await listReceivedAttachments(email.id);
  const toImport = all.filter((a) => attachmentVerdict(a) === 'import');
  const tooBig = all.filter((a) => attachmentVerdict(a) === 'too_big').map((a) => a.filename || 'anexo');

  // Anexo gigante não some calado: vira aviso no próprio comentário.
  let body = emailBody(email);
  if (tooBig.length) {
    const note = tooBig.map((n) => `📎 ${n} — não importado (maior que 25 MB)`).join('\n');
    body = body ? `${body}\n\n${note}` : note;
  }

  const findComment = async () => {
    const { data, error } = await sb
      .from('comments')
      .select('id')
      .eq('item_id', item.id)
      .eq('external_id', email.id)
      .maybeSingle();
    if (error) throw error;
    return (data?.id as string | undefined) ?? null;
  };

  let commentId = await findComment();
  if (!commentId) {
    const { data, error } = await sb
      .from('comments')
      .insert({
        item_id: item.id,
        space_id: item.space_id,
        author_id: opts.authorId,
        body,
        source: 'email',
        external_from: opts.displayName ? `${opts.displayName} <${opts.fromAddress}>` : opts.fromAddress,
        email_subject: email.subject ?? null,
        external_id: email.id,
        // Data do e-mail, não da gravação: aceito dias depois, ele entra no
        // lugar certo da conversa.
        created_at: email.created_at ?? new Date().toISOString(),
      })
      .select('id')
      .single();
    if (error && error.code !== '23505') throw error;
    // 23505 = a outra entrega gravou primeiro; usa a dela.
    commentId = (data?.id as string | undefined) ?? (await findComment());
    if (!commentId) throw new Error('comentário do e-mail não encontrado depois de gravar');
  }

  let imported = 0;
  for (const a of toImport) {
    const { data: has, error: hasErr } = await sb
      .from('attachments')
      .select('id')
      .eq('item_id', item.id)
      .eq('external_id', a.id)
      .maybeSingle();
    if (hasErr) throw hasErr;
    if (has) continue;

    const res = await fetch(a.download_url);
    if (!res.ok) throw new Error(`Download do anexo "${a.filename}" falhou (HTTP ${res.status})`);
    const blob = await res.blob();
    const name = a.filename || 'anexo';
    const path = `${item.space_id}/${item.id}/email-${a.id}-${storageSafeName(name)}`;

    const up = await sb.storage
      .from('attachments')
      .upload(path, blob, { contentType: a.content_type || 'application/octet-stream', upsert: true });
    if (up.error) throw up.error;

    const ins = await sb.from('attachments').insert({
      item_id: item.id,
      space_id: item.space_id,
      storage_path: path,
      file_name: name,
      mime_type: a.content_type ?? null,
      size_bytes: a.size ?? blob.size,
      uploaded_by: opts.authorId,
      external_id: a.id,
    });
    if (ins.error && ins.error.code !== '23505') throw ins.error;
    imported++;
  }

  return { commentId, imported, tooBig };
}
