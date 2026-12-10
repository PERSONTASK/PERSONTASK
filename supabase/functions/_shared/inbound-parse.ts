// Funções PURAS do recebimento de e-mail nos cards — sem rede, sem banco,
// sem nada do Deno. Rodam igual na Edge Function e nos testes
// (`npx deno test supabase/functions/_shared/`).

/** Subdomínio que recebe os e-mails dos cards (MX apontando para o Resend). */
export const DEFAULT_INBOUND_DOMAIN = 'in.persontask.com.br';

/** Mesmo teto do anexo enviado pelo app (`MAX_UPLOAD_BYTES` em src/lib/utils.ts). */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** Imagem embutida menor que isto é logo de assinatura, não documento. */
export const INLINE_IMAGE_SKIP_BYTES = 40 * 1024;

// ── Assinatura do webhook ──────────────────────────────────────────
// O Resend assina pelo padrão do Svix: HMAC-SHA256 sobre
// "<svix-id>.<svix-timestamp>.<corpo cru>", com a chave em base64 depois do
// prefixo "whsec_". O cabeçalho svix-signature traz uma ou mais assinaturas
// "v1,<base64>" separadas por espaço (há mais de uma durante a troca de
// segredo). O timestamp vale 5 minutos para cada lado: sem isso, um aviso
// capturado poderia ser reenviado para sempre.

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** Comparação em tempo constante — não entrega, pelo tempo, quantos caracteres bateram. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyWebhookSignature(opts: {
  secret: string;
  id: string | null;
  timestamp: string | null;
  signature: string | null;
  /** Corpo CRU, exatamente como chegou — reserializar o JSON muda os bytes. */
  body: string;
  nowSeconds?: number;
  toleranceSeconds?: number;
}): Promise<boolean> {
  const { secret, id, timestamp, signature, body } = opts;
  if (!secret || !id || !timestamp || !signature) return false;

  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > (opts.toleranceSeconds ?? 300)) return false;

  let keyBytes: Uint8Array;
  try {
    keyBytes = base64ToBytes(secret.startsWith('whsec_') ? secret.slice(6) : secret);
  } catch {
    return false;
  }
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  const expected = bytesToBase64(new Uint8Array(mac));

  for (const part of signature.split(' ')) {
    const [version, sig] = part.split(',');
    if (version === 'v1' && sig && timingSafeEqual(sig, expected)) return true;
  }
  return false;
}

// ── Endereços ─────────────────────────────────────────────────────

/** `Fulano <a@b.com>` → `{ name: 'Fulano', address: 'a@b.com' }`. Endereço sempre minúsculo. */
export function parseAddress(raw: string | null | undefined): { name: string | null; address: string } {
  const s = String(raw ?? '').trim();
  const m = s.match(/^(.*?)<\s*([^<>\s]+)\s*>\s*$/);
  if (m) {
    const name = m[1].trim().replace(/^"+|"+$/g, '').trim();
    return { name: name || null, address: m[2].toLowerCase() };
  }
  return { name: null, address: s.toLowerCase() };
}

/** Domínio de um endereço (`a@b.com` → `b.com`). */
export function domainOf(address: string): string {
  const at = address.lastIndexOf('@');
  return at >= 0 ? address.slice(at + 1).toLowerCase() : '';
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Tokens dos cards endereçados, sem repetição. O mesmo e-mail pode ir para
 * mais de um card (dois endereços em cópia) — cada um recebe o seu.
 */
export function cardTokens(recipients: Array<string | null | undefined>, domain: string): string[] {
  const re = new RegExp(`^card-([a-f0-9]{16})@${escapeRegExp(domain.toLowerCase())}$`);
  const out = new Set<string>();
  for (const r of recipients) {
    const m = parseAddress(r).address.match(re);
    if (m) out.add(m[1]);
  }
  return [...out];
}

// ── Cabeçalhos ────────────────────────────────────────────────────

/** Lê um cabeçalho sem depender de maiúsculas; lista vira texto. */
export function headerValue(headers: Record<string, unknown> | null | undefined, name: string): string | null {
  if (!headers) return null;
  const wanted = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== wanted || v == null) continue;
    return Array.isArray(v) ? v.map(String).join('\n') : String(v);
  }
  return null;
}

// Só frases que nenhum humano usa para abrir um assunto: "Férias da equipe"
// é e-mail de verdade e não pode sumir. O robô de férias do Gmail marca o
// cabeçalho Auto-Submitted, que é o teste principal — o assunto é reserva.
const AUTO_SUBJECT =
  /^(auto(matic)?[\s-]?reply|autoreply|out of (the )?office|resposta autom[aá]tica|ausente\s*:|fora do escrit[oó]rio\s*:|respuesta autom[aá]tica|fuera de la oficina|abwesenheitsnotiz)/i;

/**
 * Resposta automática (férias, "fora do escritório") e aviso de devolução
 * não viram comentário. Sem este filtro, um card com o endereço em cópia
 * poderia entrar em ciclo com o robô de férias de alguém.
 */
export function isAutoReply(headers: Record<string, unknown> | null | undefined, subject: string | null | undefined, fromAddress: string): boolean {
  const auto = headerValue(headers, 'auto-submitted');
  if (auto && auto.trim().toLowerCase() !== 'no') return true;
  for (const h of ['x-autoreply', 'x-autorespond', 'x-autoresponse']) {
    if (headerValue(headers, h) != null) return true;
  }
  const prec = (headerValue(headers, 'precedence') ?? '').trim().toLowerCase();
  if (['bulk', 'junk', 'list', 'auto_reply'].includes(prec)) return true;

  const local = fromAddress.split('@')[0] ?? '';
  if (/^(mailer-daemon|postmaster)$/i.test(local)) return true;

  const subj = String(subject ?? '').replace(/^\s*((re|res|ref|aw|sv|fwd?|enc|rv|tr|wg)\s*:\s*)+/i, '');
  return AUTO_SUBJECT.test(subj.trim());
}

/** "Fwd:", "Fw:", "ENC:", "RV:", "TR:", "WG:" — mesmo atrás de "RE:". */
export function isForward(subject: string | null | undefined): boolean {
  return /^\s*((re|res|ref|aw|sv)\s*:\s*)*(fwd?|enc|rv|tr|wg)\s*:/i.test(String(subject ?? ''));
}

// ── Quem mandou é quem diz ser? ────────────────────────────────────
// O "De:" de um e-mail é texto livre: qualquer um escreve ali o endereço de
// um contato. O que prova a origem é a autenticação do domínio — e ela só
// vale se estiver ALINHADA com o domínio do "De:". SPF que passou para o
// domínio do próprio golpista (Return-Path dele) não prova nada sobre o
// cliente; por isso não basta olhar `spf === 'pass'`.

export interface MailAuthentication {
  spf?: string | null;
  dkim?: string | null;
  dmarc?: string | null;
}

/** Alinhamento "relaxado": mesmo domínio ou um é subdomínio do outro. */
function aligned(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

/** Domínios que assinaram por DKIM (`d=` de cada DKIM-Signature). */
export function dkimDomains(headers: Record<string, unknown> | null | undefined): string[] {
  const raw = headerValue(headers, 'dkim-signature');
  if (!raw) return [];
  return [...raw.matchAll(/(?:^|[;\s])d=([^;\s]+)/gi)].map((m) => m[1].toLowerCase());
}

export function senderVerified(opts: {
  auth: MailAuthentication | null | undefined;
  fromAddress: string;
  headers: Record<string, unknown> | null | undefined;
}): boolean {
  const { auth, fromAddress, headers } = opts;
  if (!auth) return false;
  if (auth.dmarc === 'fail') return false;
  if (auth.dmarc === 'pass') return true; // DMARC já exige o alinhamento

  const fromDomain = domainOf(fromAddress);
  if (auth.spf === 'pass') {
    const rp = parseAddress(headerValue(headers, 'return-path')).address;
    if (aligned(domainOf(rp), fromDomain)) return true;
  }
  if (auth.dkim === 'pass' && dkimDomains(headers).some((d) => aligned(d, fromDomain))) return true;
  return false;
}

// ── Texto do e-mail ───────────────────────────────────────────────

const ENTITIES: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—',
  hellip: '…', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  bull: '•', middot: '·', copy: '©', reg: '®', euro: '€', ordf: 'ª', ordm: 'º', deg: '°',
  aacute: 'á', agrave: 'à', acirc: 'â', atilde: 'ã', auml: 'ä', eacute: 'é', egrave: 'è',
  ecirc: 'ê', iacute: 'í', igrave: 'ì', icirc: 'î', oacute: 'ó', ograve: 'ò', ocirc: 'ô',
  otilde: 'õ', ouml: 'ö', uacute: 'ú', ugrave: 'ù', ucirc: 'û', uuml: 'ü', ccedil: 'ç', ntilde: 'ñ',
  Aacute: 'Á', Agrave: 'À', Acirc: 'Â', Atilde: 'Ã', Eacute: 'É', Ecirc: 'Ê', Iacute: 'Í',
  Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ', Uacute: 'Ú', Uuml: 'Ü', Ccedil: 'Ç', Ntilde: 'Ñ',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code] ?? whole;
  });
}

/**
 * HTML → texto simples. Só é usado quando o e-mail não traz a parte de
 * texto. Com `cutQuotes`, corta onde os clientes de e-mail penduram o
 * histórico (Gmail, Apple Mail, Outlook web).
 */
export function htmlToText(html: string, opts: { cutQuotes?: boolean } = {}): string {
  let h = String(html ?? '');
  h = h.replace(/<!--[\s\S]*?-->/g, '');
  h = h.replace(/<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi, '');
  if (opts.cutQuotes) {
    const cut = h.search(/<div[^>]*class="[^"]*gmail_quote|<blockquote\b|<div[^>]*id="(appendonsend|divRplyFwdMsg)"/i);
    if (cut >= 0) h = h.slice(0, cut);
  }
  h = h.replace(/<br\s*\/?>/gi, '\n');
  h = h.replace(/<li\b[^>]*>/gi, '\n• ');
  // O </li> não quebra linha: o próximo <li> já abre a sua.
  h = h.replace(/<\/(p|div|tr|h[1-6]|blockquote|table|ul|ol)\s*>/gi, '\n');
  h = h.replace(/<(p|div|tr|h[1-6]|table)\b[^>]*>/gi, '\n');
  h = h.replace(/<[^>]+>/g, '');
  h = decodeEntities(h);
  return tidy(h);
}

/** Espaços aparados por linha e no máximo uma linha em branco seguida. */
function tidy(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const WROTE =
  /^(on|em|el|le|am|il)\b.{0,400}\b(wrote|escreveu|escribi[oó]|a [ée]crit|schrieb|ha scritto)\s*:\s*$/i;
const FORWARD_SEP =
  /^-{2,}\s*(forwarded message|mensagem encaminhada|mensaje reenviado|message transf[ée]r[ée]|weitergeleitete nachricht)\s*-*\s*$/i;
const ORIGINAL_SEP =
  /^-{2,}\s*(original message|mensagem original|mensaje original|message d'origine|urspr[üu]ngliche nachricht)\s*-{2,}\s*$/i;
const HEADER_FROM = /^\*?(de|from|von|da)\*?\s*:\s*\S/i;
const HEADER_NEXT = /^\*?(enviad[oa]( em)?|sent|data|date|fecha|gesendet|para|to|assunto|subject|asunto)\*?\s*:/i;
const MOBILE_SIG =
  /^(enviado do meu|enviado de meu|enviado a partir d[oe]|sent from my|get outlook for|obter o outlook para|obtener outlook para|enviado desde mi)\b/i;

/**
 * O que a pessoa escreveu, sem o histórico citado que todo cliente de e-mail
 * pendura embaixo — senão cada resposta repetiria a conversa inteira no card.
 * Encaminhamento é o contrário: o conteúdo de interesse é justamente o
 * encaminhado, então fica tudo.
 */
export function cleanBody(raw: string, opts: { forward?: boolean; max?: number } = {}): string {
  const text = tidy(String(raw ?? ''));
  const max = opts.max ?? 20000;
  const lines = text.split('\n');
  const forward = opts.forward || lines.some((l) => FORWARD_SEP.test(l.trim()));

  let cut = lines.length;
  if (!forward) {
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i].trim();
      if (!l) continue;
      if (l.startsWith('>') || ORIGINAL_SEP.test(l) || /^_{8,}$/.test(l) || /^--\s?$/.test(l) || MOBILE_SIG.test(l)) {
        cut = i;
        break;
      }
      // "Em seg., 8 de dez. de 2026 às 10:00, Fulano <x@y.com> escreveu:" — o
      // Gmail quebra essa linha em duas ou três quando o nome é comprido.
      if (/^(on|em|el|le|am|il)\b/i.test(l)) {
        const two = `${l} ${(lines[i + 1] ?? '').trim()}`;
        const three = `${two} ${(lines[i + 2] ?? '').trim()}`;
        if (WROTE.test(l) || WROTE.test(two.trim()) || WROTE.test(three.trim())) {
          cut = i;
          break;
        }
      }
      // Cabeçalho do Outlook: "De: …" seguido de "Enviado: …"/"Para: …".
      if (HEADER_FROM.test(l) && lines.slice(i + 1, i + 5).some((n) => HEADER_NEXT.test(n.trim()))) {
        cut = i;
        break;
      }
    }
  }

  let out = tidy(lines.slice(0, cut).join('\n'));
  if (out.length > max) out = `${out.slice(0, max).trimEnd()}\n…`;
  return out;
}

// ── Anexos ────────────────────────────────────────────────────────

export type AttachmentVerdict = 'import' | 'skip_inline' | 'too_big';

export function attachmentVerdict(a: {
  content_disposition?: string | null;
  content_type?: string | null;
  size?: number | null;
}): AttachmentVerdict {
  const size = a.size ?? 0;
  const inlineImage =
    (a.content_disposition ?? '').toLowerCase() === 'inline' && (a.content_type ?? '').toLowerCase().startsWith('image/');
  if (inlineImage && size < INLINE_IMAGE_SKIP_BYTES) return 'skip_inline';
  if (size > MAX_ATTACHMENT_BYTES) return 'too_big';
  return 'import';
}

/**
 * Nome seguro para a chave do Storage — CÓPIA de `storageSafeName` em
 * src/lib/api.ts (o Deno não enxerga o código do app). Acento, espaço e
 * símbolo derrubam o upload com "Invalid key"; corta pela frente para a
 * extensão sobreviver.
 */
export function storageSafeName(name: string): string {
  const semAcento = name.normalize('NFD').replace(/[̀-ͯ]/g, '');
  const limpo = semAcento
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  return limpo.slice(-120) || 'arquivo';
}
