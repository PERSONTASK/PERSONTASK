// Teste de fumaça do webhook inbound-email: sobe um servidor falso que faz
// o papel do Supabase (REST/RPC/Storage) e do Resend, roda a Function de
// verdade e manda avisos assinados (13 cenários). Imprime o que a Function
// pediu e o que respondeu. O SECRET abaixo é o exemplo público da Svix.
// Rodar da raiz do projeto:
//   npx --yes deno run --no-lock --allow-net --allow-env --allow-read --no-check supabase/functions/_dev/inbound-email.smoke.ts supabase/functions/inbound-email/index.ts
import { resolve, toFileUrl } from 'jsr:@std/path@1';
const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
const MOCK = 'http://localhost:54399';
const log: string[] = [];
const state = {
  senderKind: 'member' as 'member' | 'contact' | 'readonly' | 'readonly+contact' | 'none',
  inbound: new Map<string, Record<string, unknown>>(),
  comments: [] as Record<string, unknown>[],
  attachments: [] as Record<string, unknown>[],
  storage: [] as string[],
  auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } as Record<string, string> | null,
  text: 'Oi Joabe, segue a proposta assinada.\n\nEm seg., 8 de dez. de 2026 às 14:03, Joabe <j@x.com> escreveu:\n> manda?',
  subject: 'RE: Proposta TECHCONN',
  returnPath: '<ana@cliente.com.br>',
};

function respond(body: unknown, accept: string, status = 200, extra: Record<string, string> = {}) {
  const wantsObject = accept.includes('vnd.pgrst.object');
  let payload = body;
  if (wantsObject && Array.isArray(body)) {
    if (body.length !== 1) return new Response(JSON.stringify({ code: 'PGRST116', message: 'not single' }), { status: 406 });
    payload = body[0];
  }
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json', ...extra } });
}

Deno.serve({ port: 54399, onListen() {} }, async (req) => {
  const url = new URL(req.url);
  const accept = req.headers.get('accept') ?? '';
  const body = req.method === 'GET' || req.method === 'HEAD' ? '' : await req.text();
  log.push(`${req.method} ${url.pathname}${url.search ? '?' + decodeURIComponent(url.search.slice(1)) : ''}`);
  const p = url.pathname;
  const q = url.searchParams;

  // ── Resend ──
  if (p === '/emails/receiving/em_1') {
    return Response.json({
      object: 'email', id: 'em_1', created_at: '2026-12-09T10:00:00.000Z', from: 'ana@cliente.com.br',
      subject: state.subject, text: state.text, html: null,
      headers: { from: 'Ana Souza <ana@cliente.com.br>', 'return-path': state.returnPath },
      authentication: state.auth,
    });
  }
  if (p === '/emails/receiving/em_1/attachments') {
    return Response.json({ object: 'list', has_more: false, data: [
      { id: 'att_1', filename: 'Proposta comercial — revisão.pdf', size: 12, content_type: 'application/pdf', content_disposition: 'attachment', download_url: `${MOCK}/dl/att_1`, expires_at: 'x' },
      { id: 'att_2', filename: 'logo.png', size: 3000, content_type: 'image/png', content_disposition: 'inline', download_url: `${MOCK}/dl/att_2`, expires_at: 'x' },
      { id: 'att_3', filename: 'video.mp4', size: 30 * 1024 * 1024, content_type: 'video/mp4', content_disposition: 'attachment', download_url: `${MOCK}/dl/att_3`, expires_at: 'x' },
    ] });
  }
  if (p.startsWith('/dl/')) return new Response(new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52, 10, 37, 37, 69]));

  // ── Supabase ──
  if (p === '/rest/v1/items') return respond([{ id: 'item-1', space_id: 'space-1' }], accept);
  if (p === '/rest/v1/rpc/inbound_sender') {
    const args = JSON.parse(body);
    log.push(`   rpc args ${JSON.stringify(args)}`);
    if (state.senderKind === 'member') return respond([{ kind: 'member', user_id: 'user-1', contact_id: null, name: 'Ana (membro)', can_comment: true }], accept);
    if (state.senderKind === 'readonly') return respond([{ kind: 'member', user_id: 'user-2', contact_id: null, name: 'Leitor', can_comment: false }], accept);
    if (state.senderKind === 'readonly+contact') return respond([{ kind: 'member', user_id: 'user-2', contact_id: null, name: 'Leitor', can_comment: false }, { kind: 'contact', user_id: null, contact_id: 'c-9', name: 'Ana (contato)', can_comment: true }], accept);
    if (state.senderKind === 'contact') return respond([{ kind: 'contact', user_id: null, contact_id: 'c-1', name: 'Ana Souza', can_comment: true }], accept);
    return respond([], accept);
  }
  if (p === '/rest/v1/inbound_emails') {
    if (req.method === 'HEAD') return new Response(null, { status: 200, headers: { 'Content-Range': '*/0' } });
    if (req.method === 'GET') {
      const key = `${q.get('email_id')}|${q.get('item_id')}`.replaceAll('eq.', '');
      const row = state.inbound.get(key);
      return respond(row ? [row] : [], accept);
    }
    if (req.method === 'POST') {
      const row = JSON.parse(body);
      log.push(`   upsert ${JSON.stringify({ status: row.status, reason: row.reason, preview: row.preview, attachment_count: row.attachment_count, from_name: row.from_name })}`);
      log.push(`   prefer=${req.headers.get('prefer')} on_conflict=${q.get('on_conflict')}`);
      const key = `${row.email_id}|${row.item_id}`;
      state.inbound.set(key, { ...(state.inbound.get(key) ?? {}), ...row });
      return new Response(null, { status: 201 });
    }
  }
  if (p === '/rest/v1/comments') {
    if (req.method === 'GET') return respond(state.comments.filter((c) => `eq.${c.external_id}` === q.get('external_id')).map((c) => ({ id: c.id })), accept);
    const row = JSON.parse(body);
    log.push(`   comment ${JSON.stringify(row)}`);
    const saved = { ...row, id: `comment-${state.comments.length + 1}` };
    state.comments.push(saved);
    return respond([{ id: saved.id }], accept, 201);
  }
  if (p === '/rest/v1/attachments') {
    if (req.method === 'GET') return respond(state.attachments.filter((a) => `eq.${a.external_id}` === q.get('external_id')).map(() => ({ id: 'a' })), accept);
    const row = JSON.parse(body);
    log.push(`   attachment ${JSON.stringify(row)}`);
    state.attachments.push(row);
    return new Response(null, { status: 201 });
  }
  if (p.startsWith('/storage/v1/object/attachments/')) {
    log.push(`   storage x-upsert=${req.headers.get('x-upsert')} type=${req.headers.get('content-type')}`);
    state.storage.push(p);
    return Response.json({ Key: p.slice('/storage/v1/object/'.length), Id: 'x' });
  }
  return new Response(JSON.stringify({ message: 'mock: rota desconhecida ' + p }), { status: 404 });
});

Deno.env.set('SUPABASE_URL', MOCK);
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'service-test');
Deno.env.set('RESEND_API_URL', MOCK);
Deno.env.set('RESEND_API_KEY', 're_test');
Deno.env.set('RESEND_WEBHOOK_SECRET', SECRET);
Deno.env.set('EMAIL_FROM', 'PERSONTASK <no-reply@persontask.com.br>');

const fnPath = Deno.args[0];
await import(toFileUrl(resolve(fnPath)).href);

async function signed(payload: unknown, opts: { tamper?: boolean } = {}) {
  const body = JSON.stringify(payload);
  const id = 'msg_' + crypto.randomUUID();
  const ts = String(Math.floor(Date.now() / 1000));
  const raw = atob(SECRET.slice(6));
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(raw, (c) => c.charCodeAt(0)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${body}`)));
  const sig = btoa(String.fromCharCode(...mac));
  const res = await fetch('http://localhost:8000/', {
    method: 'POST',
    headers: { 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `v1,${sig}`, 'content-type': 'application/json' },
    body: opts.tamper ? body.replace('ana@', 'eva@') : body,
  });
  return `${res.status} ${await res.text()}`;
}

const event = (to: string[], from = 'ana@cliente.com.br') => ({
  type: 'email.received',
  created_at: '2026-12-09T10:00:01Z',
  data: {
    email_id: 'em_1', created_at: '2026-12-09T10:00:00Z', from, to, cc: [], bcc: [], received_for: [],
    message_id: '<x@y>', subject: 'RE: Proposta TECHCONN',
    attachments: [
      { id: 'att_1', filename: 'Proposta.pdf', content_type: 'application/pdf', content_disposition: 'attachment', content_id: null },
      { id: 'att_2', filename: 'logo.png', content_type: 'image/png', content_disposition: 'inline', content_id: 'img1' },
    ],
  },
});
const CARD = 'Card <card-0123456789abcdef@in.persontask.com.br>';

async function step(title: string, run: () => Promise<string>) {
  log.length = 0;
  const out = await run();
  console.log(`\n=== ${title}\n→ ${out}`);
  for (const l of log) console.log('  ' + l);
}

await new Promise((r) => setTimeout(r, 300));
await step('1. sem assinatura', async () => {
  const r = await fetch('http://localhost:8000/', { method: 'POST', body: '{}' });
  return `${r.status} ${await r.text()}`;
});
await step('2. corpo adulterado', () => signed(event(['joabe@x.com', CARD]), { tamper: true }));
await step('3. outro tipo de evento', () => signed({ type: 'email.sent', data: {} }));
await step('4. sem endereço de card', () => signed(event(['joabe@techconn.com.br'])));
await step('5. vindo do próprio PERSONTASK', () => signed(event([CARD], 'no-reply@persontask.com.br')));
await step('6. MEMBRO autenticado → comentário + anexo', () => signed(event([CARD])));
await step('7. mesmo aviso de novo (Resend reenviando)', () => signed(event([CARD])));

// remetente desconhecido
state.inbound.clear(); state.comments = []; state.attachments = []; state.senderKind = 'none';
await step('8. DESCONHECIDO → espera', () => signed(event([CARD])));

// contato, mas e-mail forjado (SPF passou para outro domínio, sem DMARC)
state.inbound.clear(); state.senderKind = 'contact'; state.auth = { spf: 'pass', dkim: 'fail', dmarc: 'gray' }; state.returnPath = '<bounce@golpe.com>';
await step('9. CONTATO mas não autenticado → espera', () => signed(event([CARD])));

// resposta automática
state.inbound.clear(); state.auth = { spf: 'pass', dkim: 'pass', dmarc: 'pass' }; state.subject = 'Resposta automática: Proposta';
await step('10. resposta automática → ignorado', () => signed(event([CARD])));

// membro cujo perfil não permite comentar
state.inbound.clear(); state.comments = []; state.subject = 'RE: Proposta TECHCONN'; state.returnPath = '<ana@cliente.com.br>'; state.senderKind = 'readonly';
await step('11. MEMBRO SÓ-LEITURA → espera (no_permission)', () => signed(event([CARD])));

// o mesmo endereço também é contato cadastrado → entra como contato
state.inbound.clear(); state.comments = []; state.senderKind = 'readonly+contact';
await step('12. SÓ-LEITURA que é CONTATO → comentário sem autor', () => signed(event([CARD])));

// desconhecido E não verificado → o motivo mostrado é o da verificação
state.inbound.clear(); state.comments = []; state.senderKind = 'none'; state.auth = null;
await step('13. DESCONHECIDO não verificado → espera (unverified)', () => signed(event([CARD])));

Deno.exit(0);
