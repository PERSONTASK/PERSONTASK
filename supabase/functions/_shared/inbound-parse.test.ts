// Testes das funções puras do e-mail no card.
// Rodar: npx deno test supabase/functions/_shared/
import { assert, assertEquals } from 'jsr:@std/assert@1';
import {
  attachmentVerdict,
  cardTokens,
  cleanBody,
  dkimDomains,
  htmlToText,
  isAutoReply,
  isForward,
  parseAddress,
  senderVerified,
  storageSafeName,
  verifyWebhookSignature,
} from './inbound-parse.ts';

// ── assinatura ──

async function sign(secret: string, id: string, ts: string, body: string): Promise<string> {
  const raw = atob(secret.slice(6));
  const key = await crypto.subtle.importKey(
    'raw',
    Uint8Array.from(raw, (c) => c.charCodeAt(0)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${body}`)));
  return btoa(String.fromCharCode(...mac));
}

const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';

Deno.test('assinatura: vetor de teste publicado pelo Svix', async () => {
  const ok = await verifyWebhookSignature({
    secret: SECRET,
    id: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
    timestamp: '1614265330',
    signature: 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
    body: '{"test": 2432232314}',
    nowSeconds: 1614265330,
  });
  assert(ok);
});

Deno.test('assinatura: aceita a válida no meio de várias, recusa adulteração e atraso', async () => {
  const now = 1_800_000_000;
  const body = '{"type":"email.received"}';
  const sig = await sign(SECRET, 'msg_1', String(now), body);
  const base = { secret: SECRET, id: 'msg_1', timestamp: String(now), body, nowSeconds: now };

  assert(await verifyWebhookSignature({ ...base, signature: `v1,AAAA v1,${sig}` }));
  assert(!(await verifyWebhookSignature({ ...base, signature: `v1,${sig}`, body: body + ' ' })));
  assert(!(await verifyWebhookSignature({ ...base, signature: `v1,${sig}`, id: 'msg_2' })));
  assert(!(await verifyWebhookSignature({ ...base, signature: `v2,${sig}` })));
  assert(!(await verifyWebhookSignature({ ...base, signature: `v1,${sig}`, nowSeconds: now + 301 })));
  assert(!(await verifyWebhookSignature({ ...base, signature: null })));
  assert(!(await verifyWebhookSignature({ ...base, signature: `v1,${sig}`, secret: 'whsec_!!!' })));
});

// ── endereços ──

Deno.test('parseAddress: com e sem nome, aspas e maiúsculas', () => {
  assertEquals(parseAddress('Fulano de Tal <Fulano@Cliente.com.br>'), { name: 'Fulano de Tal', address: 'fulano@cliente.com.br' });
  assertEquals(parseAddress('"Silva, Ana" <ana@x.com>'), { name: 'Silva, Ana', address: 'ana@x.com' });
  assertEquals(parseAddress('ana@x.com'), { name: null, address: 'ana@x.com' });
  assertEquals(parseAddress('<ana@x.com>'), { name: null, address: 'ana@x.com' });
  assertEquals(parseAddress(null), { name: null, address: '' });
});

Deno.test('cardTokens: acha os cards, ignora o resto e não repete', () => {
  const d = 'in.persontask.com.br';
  const tokens = cardTokens(
    [
      'Joabe <joabe@techconn.com.br>',
      'card-0123456789abcdef@in.persontask.com.br',
      'CARD-0123456789ABCDEF@IN.PERSONTASK.COM.BR',
      'Projeto X <card-fedcba9876543210@in.persontask.com.br>',
      'card-0123456789abcdef@outro.com',
      'card-0123@in.persontask.com.br',
      'card-0123456789abcdefg@in.persontask.com.br',
      null,
    ],
    d,
  );
  assertEquals(tokens, ['0123456789abcdef', 'fedcba9876543210']);
  // O ponto do domínio não é curinga.
  assertEquals(cardTokens(['card-0123456789abcdef@inXpersontask.com.br'], d), []);
});

// ── resposta automática / encaminhamento ──

Deno.test('isAutoReply: cabeçalhos, devolução e assunto', () => {
  assert(isAutoReply({ 'Auto-Submitted': 'auto-replied' }, 'Re: proposta', 'a@x.com'));
  assert(!isAutoReply({ 'auto-submitted': 'no' }, 'Re: proposta', 'a@x.com'));
  assert(isAutoReply({ 'x-autoreply': 'yes' }, 'Proposta', 'a@x.com'));
  assert(isAutoReply({ precedence: 'bulk' }, 'Proposta', 'a@x.com'));
  assert(isAutoReply({}, 'Undelivered', 'MAILER-DAEMON@x.com'));
  assert(isAutoReply({}, 'Resposta automática: Proposta', 'a@x.com'));
  assert(isAutoReply({}, 'RE: Automatic reply: Proposal', 'a@x.com'));
  assert(isAutoReply({}, 'Ausente: Proposta', 'a@x.com'));
  // E-mail de gente de verdade não some por causa do assunto.
  assert(!isAutoReply({}, 'Férias da equipe em janeiro', 'a@x.com'));
  assert(!isAutoReply({}, 'Ausente na reunião de ontem', 'a@x.com'));
  assert(!isAutoReply(null, 'Proposta comercial', 'a@x.com'));
});

Deno.test('isForward: prefixos em PT, EN, ES', () => {
  for (const s of ['Fwd: x', 'FW: x', 'ENC: x', 'RV: x', 'RE: Fwd: x', 'res: enc: x']) assert(isForward(s), s);
  for (const s of ['RE: x', 'RES: x', 'Encontro amanhã', 'Forward pass', null]) assert(!isForward(s), String(s));
});

// ── autenticação ──

Deno.test('senderVerified: DMARC manda; SPF/DKIM só valem alinhados ao "De:"', () => {
  const from = 'ana@cliente.com.br';
  assert(senderVerified({ auth: { dmarc: 'pass' }, fromAddress: from, headers: {} }));
  assert(!senderVerified({ auth: { dmarc: 'fail', spf: 'pass', dkim: 'pass' }, fromAddress: from, headers: {} }));
  assert(!senderVerified({ auth: null, fromAddress: from, headers: {} }));

  // SPF do próprio domínio do cliente (Return-Path alinhado): vale.
  assert(senderVerified({ auth: { spf: 'pass', dmarc: 'gray' }, fromAddress: from, headers: { 'return-path': '<bounce@mail.cliente.com.br>' } }));
  // SPF que passou para o domínio de outra pessoa: forjado.
  assert(!senderVerified({ auth: { spf: 'pass', dmarc: 'gray' }, fromAddress: from, headers: { 'return-path': '<x@golpe.com>' } }));

  const dkim = 'v=1; a=rsa-sha256; c=relaxed/relaxed; d=cliente.com.br; s=sel; h=from:to; bh=x; b=y';
  assert(senderVerified({ auth: { dkim: 'pass' }, fromAddress: from, headers: { 'DKIM-Signature': dkim } }));
  assert(!senderVerified({ auth: { dkim: 'pass' }, fromAddress: from, headers: { 'dkim-signature': dkim.replace('cliente.com.br', 'golpe.com') } }));
  // "com.br" não é dono de "cliente.com.br" — mas ninguém registra "com.br".
  assertEquals(dkimDomains({ 'dkim-signature': ['d=a.com; s=1', 'v=1; d=b.com.br; s=2'] }), ['a.com', 'b.com.br']);
});

// ── texto ──

Deno.test('cleanBody: resposta do Gmail em PT, atribuição quebrada em duas linhas', () => {
  const raw = [
    'Oi Joabe, segue o contrato assinado.',
    '',
    'Abraço,',
    'Ana',
    '',
    'Em seg., 8 de dez. de 2026 às 14:03, Joabe Reis <',
    'joabe@techconn.com.br> escreveu:',
    '',
    '> Ana, consegue me mandar o contrato?',
  ].join('\n');
  assertEquals(cleanBody(raw), 'Oi Joabe, segue o contrato assinado.\n\nAbraço,\nAna');
});

Deno.test('cleanBody: Outlook em PT (cabeçalho De:/Enviado:) e linha de separação', () => {
  const raw = [
    'Bom dia, aprovado.',
    '',
    '________________________________',
    'De: Joabe Reis <joabe@techconn.com.br>',
    'Enviado: segunda-feira, 8 de dezembro de 2026 14:03',
    'Para: Ana',
    'Assunto: Proposta',
  ].join('\r\n');
  assertEquals(cleanBody(raw), 'Bom dia, aprovado.');

  const semLinha = 'Ok!\n\nDe: Joabe Reis <joabe@techconn.com.br>\nEnviada em: segunda\nPara: Ana\n\ntexto antigo';
  assertEquals(cleanBody(semLinha), 'Ok!');
});

Deno.test('cleanBody: iPhone, assinatura "-- " e "Mensagem original"', () => {
  assertEquals(cleanBody('Fechado.\n\nEnviado do meu iPhone\n\nEm 8 de dez. de 2026, à(s) 14:03, Joabe escreveu:\n> x'), 'Fechado.');
  assertEquals(cleanBody('Valeu\n-- \nAna Silva\nDiretora'), 'Valeu');
  assertEquals(cleanBody('Segue.\n-----Mensagem original-----\nDe: x'), 'Segue.');
  assertEquals(cleanBody('On Mon, Dec 8, 2026 at 2:03 PM Joabe <j@x.com> wrote:\n> antigo'), '');
});

Deno.test('cleanBody: encaminhamento mantém o conteúdo encaminhado', () => {
  const fwd = 'Olha isso.\n\n---------- Forwarded message ---------\nDe: Cliente <c@x.com>\nData: hoje\n\nPedido 123';
  assertEquals(cleanBody(fwd), fwd);
  const outlook = 'Segue.\n\nDe: Cliente <c@x.com>\nEnviado: hoje\nPara: Joabe\n\nPedido 123';
  assertEquals(cleanBody(outlook, { forward: true }), outlook);
});

Deno.test('cleanBody: corta o excesso e arruma brancos', () => {
  assertEquals(cleanBody('a  \n\n\n\n b'), 'a\n\n b');
  assertEquals(cleanBody('x'.repeat(30), { max: 10 }), `${'x'.repeat(10)}\n…`);
  // "Em anexo" não é atribuição de resposta.
  assertEquals(cleanBody('Em anexo a proposta revisada.\nAbs'), 'Em anexo a proposta revisada.\nAbs');
});

Deno.test('htmlToText: entidades, blocos e histórico do Gmail', () => {
  const html =
    '<html><head><style>p{}</style></head><body><div>Ol&aacute;, tudo bem?<br>Segue a <b>proposta</b> &amp; o cronograma.</div>' +
    '<ul><li>item 1</li><li>item 2</li></ul>' +
    '<div class="gmail_quote"><div>Em seg., Joabe escreveu:</div><blockquote>antigo</blockquote></div></body></html>';
  assertEquals(htmlToText(html, { cutQuotes: true }), 'Olá, tudo bem?\nSegue a proposta & o cronograma.\n\n• item 1\n• item 2');
  assert(htmlToText(html).includes('antigo'));
  assertEquals(htmlToText('a&#233;&#x20AC;&nbsp;b &bogus;'), 'aé€ b &bogus;');
});

// ── anexos ──

Deno.test('attachmentVerdict: logo de assinatura fica, documento entra, gigante avisa', () => {
  assertEquals(attachmentVerdict({ content_disposition: 'inline', content_type: 'image/png', size: 8_000 }), 'skip_inline');
  assertEquals(attachmentVerdict({ content_disposition: 'inline', content_type: 'image/png', size: 300_000 }), 'import');
  assertEquals(attachmentVerdict({ content_disposition: 'attachment', content_type: 'image/png', size: 8_000 }), 'import');
  assertEquals(attachmentVerdict({ content_disposition: 'attachment', content_type: 'application/pdf', size: 26 * 1024 * 1024 }), 'too_big');
});

Deno.test('storageSafeName: igual ao do app', () => {
  assertEquals(storageSafeName('Tela de reunião_TOTVS Gestão.png'), 'Tela-de-reuniao_TOTVS-Gestao.png');
  assertEquals(storageSafeName('???'), 'arquivo');
});
