// Teste de fumaça do inbound-decide com Supabase e Resend falsos (aceitar/recusar).
// Rodar da raiz do projeto:
//   npx --yes deno run --no-lock --allow-net --allow-env --allow-read --no-check supabase/functions/_dev/inbound-decide.smoke.ts supabase/functions/inbound-decide/index.ts
import { resolve, toFileUrl } from 'jsr:@std/path@1';
const MOCK = 'http://localhost:54398';
const log: string[] = [];
const rows = new Map<string, Record<string, unknown>>([
  ['held-1', { id: 'held-1', email_id: 'em_9', item_id: 'item-1', space_id: 'space-1', from_address: 'novo@cliente.com.br', from_name: 'Carlos Novo', status: 'held' }],
  ['held-2', { id: 'held-2', email_id: 'em_old', item_id: 'item-1', space_id: 'space-1', from_address: 'x@y.com', from_name: null, status: 'held' }],
  ['done-1', { id: 'done-1', email_id: 'em_8', item_id: 'item-1', space_id: 'space-1', from_address: 'a@b.com', status: 'done' }],
  ['held-3', { id: 'held-3', email_id: 'em_spam', item_id: 'item-1', space_id: 'space-1', from_address: 'spam@z.com', from_name: null, status: 'held' }],
  ['held-4', { id: 'held-4', email_id: 'em_9', item_id: 'item-1', space_id: 'space-1', from_address: 'leitor@x.com', from_name: 'Leitor', status: 'held', reason: 'no_permission' }],
]);
let contacts: Record<string, unknown>[] = [];

function respond(body: unknown, accept: string, status = 200) {
  let payload = body;
  if (accept.includes('vnd.pgrst.object') && Array.isArray(body)) {
    if (body.length !== 1) return new Response(JSON.stringify({ code: 'PGRST116' }), { status: 406 });
    payload = body[0];
  }
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

Deno.serve({ port: 54398, onListen() {} }, async (req) => {
  const url = new URL(req.url);
  const accept = req.headers.get('accept') ?? '';
  const body = req.method === 'GET' || req.method === 'HEAD' ? '' : await req.text();
  const p = url.pathname;
  const q = url.searchParams;
  log.push(`${req.method} ${p}${url.search ? '?' + decodeURIComponent(url.search.slice(1)) : ''}  [auth=${(req.headers.get('authorization') ?? '').slice(0, 20)}]`);

  if (p === '/auth/v1/user') {
    if (req.headers.get('authorization') !== 'Bearer user-jwt') return new Response('{"msg":"bad jwt"}', { status: 401 });
    return Response.json({ id: 'user-9', aud: 'authenticated', role: 'authenticated', email: 'joabe@x.com' });
  }
  if (p === '/emails/receiving/em_9') {
    return Response.json({ id: 'em_9', created_at: '2026-12-01T09:00:00Z', subject: 'Pedido de orçamento', text: 'Olá, gostaria de um orçamento.\n\n> antigo', headers: {}, authentication: null });
  }
  if (p === '/emails/receiving/em_9/attachments') return Response.json({ object: 'list', has_more: false, data: [] });
  if (p === '/emails/receiving/em_old') return new Response('{"message":"not found"}', { status: 404 });

  if (p === '/rest/v1/inbound_emails') {
    const id = (q.get('id') ?? '').replace('eq.', '');
    if (req.method === 'GET') {
      // RLS de mentira: só quem tem o JWT certo vê.
      const visible = req.headers.get('authorization') === 'Bearer user-jwt';
      return respond(visible && rows.has(id) ? [rows.get(id)] : [], accept);
    }
    if (req.method === 'PATCH') {
      const patch = JSON.parse(body);
      log.push(`   patch ${JSON.stringify(patch)}  status-filter=${q.get('status') ?? '-'}`);
      rows.set(id, { ...rows.get(id)!, ...patch });
      return new Response(null, { status: 204 });
    }
  }
  if (p === '/rest/v1/rpc/inbound_sender') {
    const { p_email } = JSON.parse(body);
    if (p_email === 'leitor@x.com') return respond([{ kind: 'member', user_id: 'user-ro', contact_id: null, name: 'Leitor', can_comment: false }], accept);
    const c = contacts.find((x) => x.email === p_email);
    return respond(c ? [{ kind: 'contact', user_id: null, contact_id: c.id, name: c.name, can_comment: true }] : [], accept);
  }
  if (p === '/rest/v1/contacts') {
    const row = JSON.parse(body);
    log.push(`   contact ${JSON.stringify(row)}`);
    const saved = { ...row, id: `contact-${contacts.length + 1}` };
    contacts.push(saved);
    return respond([{ id: saved.id, name: saved.name }], accept, 201);
  }
  if (p === '/rest/v1/comments') {
    if (req.method === 'GET') return respond([], accept);
    log.push(`   comment ${body}`);
    return respond([{ id: 'comment-77' }], accept, 201);
  }
  return new Response(JSON.stringify({ message: 'mock: rota desconhecida ' + p }), { status: 404 });
});

Deno.env.set('SUPABASE_URL', MOCK);
Deno.env.set('SUPABASE_ANON_KEY', 'anon-test');
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'service-test');
Deno.env.set('RESEND_API_URL', MOCK);
Deno.env.set('RESEND_API_KEY', 're_test');

await import(toFileUrl(resolve(Deno.args[0])).href);
await new Promise((r) => setTimeout(r, 300));

async function call(title: string, body: unknown, jwt = 'user-jwt') {
  log.length = 0;
  const r = await fetch('http://localhost:8000/', {
    method: 'POST',
    headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  console.log(`\n=== ${title}\n→ ${r.status} ${await r.text()}`);
  for (const l of log) console.log('  ' + l);
}

await call('1. login inválido', { id: 'held-1', action: 'approve' }, 'forjado');
await call('2. ação inválida', { id: 'held-1', action: 'delete' });
await call('3. linha que o RLS não mostra', { id: 'nao-existe', action: 'approve' });
await call('4. já decidido', { id: 'done-1', action: 'approve' });
await call('5. ACEITAR desconhecido cadastrando contato', { id: 'held-1', action: 'approve', addContact: true });
await call('6. clique repetido no mesmo', { id: 'held-1', action: 'approve', addContact: true });
await call('7. aceitar e-mail com mais de 30 dias (sai da fila)', { id: 'held-2', action: 'approve' });
await call('7b. clicar de novo no expirado', { id: 'held-2', action: 'approve' });
await call('8. RECUSAR', { id: 'held-3', action: 'reject' });
await call('9. ACEITAR membro só-leitura (autor = o membro)', { id: 'held-4', action: 'approve', addContact: true });
Deno.exit(0);
