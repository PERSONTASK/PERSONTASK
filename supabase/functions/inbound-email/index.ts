// Webhook do Resend: chegou e-mail em card-<token>@in.persontask.com.br.
//
// Publicar com --no-verify-jwt: quem chama é o Resend, que não tem login no
// Supabase. A porta de entrada é a ASSINATURA do webhook (secret
// RESEND_WEBHOOK_SECRET, o "Signing secret" que o Resend mostra ao criar o
// webhook). Sem ela batendo, nada é lido nem gravado.
//
// Respostas:
//   200 — tratado (gravado, posto em espera, ignorado ou repetido)
//   401 — assinatura inválida
//   500 — falha de verdade: o Resend tenta de novo por ~27 h, e todo o
//         processamento é idempotente, então a nova tentativa só completa
//         o que faltou.
import { adminClient } from '../_shared/email.ts';
import {
  DEFAULT_INBOUND_DOMAIN,
  attachmentVerdict,
  cardTokens,
  domainOf,
  headerValue,
  isAutoReply,
  parseAddress,
  senderVerified,
  verifyWebhookSignature,
} from '../_shared/inbound-parse.ts';
import {
  KEY_HINT,
  ResendError,
  deliverToItem,
  emailBody,
  findSender,
  getReceivedEmail,
  type ReceivedEmail,
} from '../_shared/inbound.ts';
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

/** Teto por card em 24 h: um endereço que vazou não vira enxurrada. */
const MAX_PER_CARD_PER_DAY = 50;

const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });

const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : v ? [String(v)] : []);

interface Ctx {
  sb: SupabaseClient;
  email: ReceivedEmail;
  fromAddress: string;
  headerName: string | null;
  subject: string | null;
  auto: boolean;
  verified: boolean;
  attachmentCount: number;
}

async function handleItem(ctx: Ctx, item: { id: string; space_id: string }) {
  const { sb, email } = ctx;

  const { data: prev, error: prevErr } = await sb
    .from('inbound_emails')
    .select('status')
    .eq('email_id', email.id)
    .eq('item_id', item.id)
    .maybeSingle();
  if (prevErr) throw prevErr;
  // Aviso repetido de algo já resolvido. 'processing' NÃO entra aqui: é uma
  // tentativa anterior que caiu no meio, e esta termina o serviço.
  if (prev && prev.status !== 'processing') return { item: item.id, status: prev.status, repeated: true };

  const base = {
    email_id: email.id,
    item_id: item.id,
    space_id: item.space_id,
    from_address: ctx.fromAddress,
    from_name: ctx.headerName,
    subject: ctx.subject,
    attachment_count: ctx.attachmentCount,
    received_at: email.created_at ?? new Date().toISOString(),
  };
  const record = async (patch: Record<string, unknown>) => {
    const { error } = await sb.from('inbound_emails').upsert({ ...base, ...patch }, { onConflict: 'email_id,item_id' });
    if (error) throw error;
  };

  if (ctx.auto) {
    await record({ status: 'ignored', reason: 'auto_reply' });
    return { item: item.id, status: 'ignored', reason: 'auto_reply' };
  }

  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { count, error: countErr } = await sb
    .from('inbound_emails')
    .select('id', { count: 'exact', head: true })
    .eq('item_id', item.id)
    .in('status', ['done', 'held'])
    .gte('received_at', since);
  if (countErr) throw countErr;
  if ((count ?? 0) >= MAX_PER_CARD_PER_DAY) {
    await record({ status: 'ignored', reason: 'rate_limit' });
    return { item: item.id, status: 'ignored', reason: 'rate_limit' };
  }

  // Só entra direto quem é do Espaço (membro que pode comentar, ou contato
  // cadastrado) E prova que é quem diz ser. O resto espera alguém do card
  // aceitar. "Não verificado" vem primeiro: é o aviso que mais importa a quem
  // decide, e não faz sentido oferecer cadastrar como contato um endereço que
  // talvez nem tenha mandado a mensagem.
  const sender = await findSender(sb, item.space_id, ctx.fromAddress);
  const reason = !ctx.verified
    ? 'unverified'
    : sender.kind === 'unknown'
      ? 'unknown_sender'
      : sender.kind === 'readonly'
        ? 'no_permission'
        : null;
  if (reason) {
    await record({ status: 'held', reason, preview: emailBody(email).slice(0, 600) });
    return { item: item.id, status: 'held', reason };
  }

  await record({ status: 'processing', reason: null });
  const r = await deliverToItem(sb, {
    email,
    item,
    fromAddress: ctx.fromAddress,
    displayName: sender.name ?? ctx.headerName,
    authorId: sender.userId,
  });
  await record({ status: 'done', comment_id: r.commentId });
  return { item: item.id, status: 'done', attachments: r.imported, tooBig: r.tooBig.length };
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  const secret = Deno.env.get('RESEND_WEBHOOK_SECRET');
  if (!secret) {
    console.error('inbound-email: falta o secret RESEND_WEBHOOK_SECRET');
    return json({ error: 'not configured' }, 500);
  }

  const raw = await req.text();
  const valid = await verifyWebhookSignature({
    secret,
    id: req.headers.get('svix-id'),
    timestamp: req.headers.get('svix-timestamp'),
    signature: req.headers.get('svix-signature'),
    body: raw,
  });
  if (!valid) return json({ error: 'invalid signature' }, 401);

  // deno-lint-ignore no-explicit-any
  let event: any;
  try {
    event = JSON.parse(raw);
  } catch {
    return json({ error: 'invalid json' }, 400);
  }
  if (event?.type !== 'email.received') return json({ ok: true, ignored: 'event type' });

  const d = event.data ?? {};
  const emailId = String(d.email_id ?? '');
  const domain = (Deno.env.get('INBOUND_DOMAIN') || DEFAULT_INBOUND_DOMAIN).toLowerCase();
  const tokens = cardTokens([...list(d.to), ...list(d.cc), ...list(d.bcc), ...list(d.received_for)], domain);
  // O subdomínio recebe tudo (catch-all): endereço que não é de card sai aqui,
  // antes de gastar qualquer chamada.
  if (!emailId || tokens.length === 0) return json({ ok: true, ignored: 'no card address' });

  const from = parseAddress(d.from);
  // Nunca processar o que o próprio PERSONTASK mandou (o aviso do app) nem
  // e-mail "de" um endereço de card: uma regra de encaminhamento mal feita
  // fecharia um ciclo.
  const ownSender = parseAddress(Deno.env.get('EMAIL_FROM') ?? '').address;
  if (!from.address || domainOf(from.address) === domain || (ownSender && from.address === ownSender)) {
    return json({ ok: true, ignored: 'own sender' });
  }

  try {
    const sb = adminClient();
    const { data: items, error } = await sb.from('items').select('id, space_id').in('mail_token', tokens);
    if (error) throw error;
    if (!items?.length) return json({ ok: true, ignored: 'unknown card' });

    const email = await getReceivedEmail(emailId);
    const headerFrom = parseAddress(headerValue(email.headers, 'from'));
    const subject = email.subject ?? (d.subject ? String(d.subject) : null);

    const ctx: Ctx = {
      sb,
      email: { ...email, id: email.id || emailId },
      fromAddress: from.address,
      headerName: headerFrom.address === from.address ? headerFrom.name : null,
      subject,
      auto: isAutoReply(email.headers, subject, from.address),
      verified: senderVerified({ auth: email.authentication, fromAddress: from.address, headers: email.headers }),
      // deno-lint-ignore no-explicit-any
      attachmentCount: (Array.isArray(d.attachments) ? d.attachments : []).filter((a: any) => attachmentVerdict(a) !== 'skip_inline').length,
    };

    const results = [];
    for (const item of items) results.push(await handleItem(ctx, item as { id: string; space_id: string }));
    console.log('inbound-email', JSON.stringify({ email: emailId, results }));
    return json({ ok: true, results });
  } catch (e) {
    const keyProblem = e instanceof ResendError && (e.status === 401 || e.status === 403);
    const msg = keyProblem ? KEY_HINT : e instanceof Error ? e.message : String(e);
    console.error('inbound-email:', msg);
    return json({ error: msg }, 500);
  }
});
