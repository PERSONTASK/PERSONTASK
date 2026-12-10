// Aceitar ou recusar um e-mail que ficou em espera num card.
// Chamada pelo app (api.inbound.decide) com o login de quem decide.
// Body: { id, action: 'approve' | 'reject', addContact?: boolean }
//
// Publicada com --no-verify-jwt como as demais, então a checagem é feita
// AQUI: a linha de `inbound_emails` é lida com o login de quem chamou, e o
// RLS só a mostra para quem tem `item.edit` no Espaço. Quem não pode
// decidir nem enxerga o que decidir.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { adminClient, corsHeaders } from '../_shared/email.ts';
import { KEY_HINT, ResendError, deliverToItem, findSender, getReceivedEmail } from '../_shared/inbound.ts';

const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  try {
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!jwt) return json({ error: 'unauthorized' }, 401);

    const asUser = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { global: { headers: { Authorization: `Bearer ${jwt}` } }, auth: { persistSession: false } },
    );
    const { data: auth } = await asUser.auth.getUser(jwt);
    const user = auth?.user;
    if (!user) return json({ error: 'unauthorized' }, 401);

    const { id, action, addContact } = await req.json();
    if (!id || (action !== 'approve' && action !== 'reject')) return json({ error: 'bad request' }, 400);

    const { data: row, error: rowErr } = await asUser.from('inbound_emails').select('*').eq('id', id).maybeSingle();
    if (rowErr) throw rowErr;
    if (!row) return json({ error: 'not found' }, 404);
    // Outra pessoa já decidiu (ou o clique foi duplo): não refaz.
    if (row.status !== 'held') return json({ ok: true, status: row.status });

    const sb = adminClient();
    const decided = { decided_by: user.id, decided_at: new Date().toISOString() };

    if (action === 'reject') {
      // O texto guardado para a decisão sai junto: recusado não fica no banco.
      const { error } = await sb
        .from('inbound_emails')
        .update({ status: 'rejected', preview: null, ...decided })
        .eq('id', id)
        .eq('status', 'held');
      if (error) throw error;
      return json({ ok: true, status: 'rejected' });
    }

    let email;
    try {
      email = await getReceivedEmail(row.email_id);
    } catch (e) {
      // O Resend guarda o e-mail por 30 dias; depois disso não há o que
      // trazer. Sai da fila (senão ficaria lá para sempre, sem conserto).
      if (e instanceof ResendError && e.status === 404) {
        await sb
          .from('inbound_emails')
          .update({ status: 'ignored', reason: 'expired', preview: null, ...decided })
          .eq('id', id)
          .eq('status', 'held');
        return json({ error: 'expired' }, 410);
      }
      throw e;
    }

    let sender = await findSender(sb, row.space_id, row.from_address);
    let contactCreated = false;
    if (addContact && sender.kind === 'unknown') {
      const { data: c, error } = await sb
        .from('contacts')
        .insert({
          space_id: row.space_id,
          name: row.from_name || row.from_address,
          email: row.from_address,
          created_by: user.id,
        })
        .select('id, name')
        .single();
      if (error) throw error;
      sender = { kind: 'contact', userId: null, contactId: c.id, name: c.name };
      contactCreated = true;
    }

    // Continua 'held' até terminar: se cair no meio, o botão segue lá e o
    // segundo clique completa (a entrega é idempotente).
    const r = await deliverToItem(sb, {
      email: { ...email, id: email.id || row.email_id },
      item: { id: row.item_id, space_id: row.space_id },
      fromAddress: row.from_address,
      displayName: sender.name ?? row.from_name,
      authorId: sender.userId,
    });
    const { error: doneErr } = await sb
      .from('inbound_emails')
      .update({ status: 'done', comment_id: r.commentId, preview: null, ...decided })
      .eq('id', id);
    if (doneErr) throw doneErr;

    return json({ ok: true, status: 'done', attachments: r.imported, tooBig: r.tooBig.length, contactCreated });
  } catch (e) {
    const keyProblem = e instanceof ResendError && (e.status === 401 || e.status === 403);
    const msg = keyProblem ? KEY_HINT : e instanceof Error ? e.message : String(e);
    console.error('inbound-decide:', msg);
    return json({ error: msg }, 500);
  }
});
