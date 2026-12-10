// E-mail no card — o que a tela precisa saber do endereço e da fila de espera.
// O recebimento em si roda nas Edge Functions `inbound-email` e `inbound-decide`.

/** Subdomínio cujo MX aponta para o Resend. Tem de bater com INBOUND_DOMAIN das Functions. */
export const INBOUND_DOMAIN = (import.meta.env.VITE_INBOUND_DOMAIN as string | undefined) || 'in.persontask.com.br';

/** O Resend apaga o e-mail recebido depois disso; aceitar depois não traz mais nada. */
export const INBOUND_RETENTION_DAYS = 30;

export function cardAddress(token: string): string {
  return `card-${token}@${INBOUND_DOMAIN}`;
}

/** Token novo: 16 caracteres hexadecimais, igual ao default do banco. */
export function newMailToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** `"Ana Souza <ana@x.com>"` → `{ name: 'Ana Souza', address: 'ana@x.com' }`. */
export function splitSender(raw: string | null | undefined): { name: string | null; address: string } {
  const s = (raw ?? '').trim();
  const m = s.match(/^(.*?)<\s*([^<>\s]+)\s*>\s*$/);
  if (m) return { name: m[1].trim().replace(/^"+|"+$/g, '') || null, address: m[2] };
  return { name: null, address: s };
}

/** Dias que faltam até o Resend apagar a mensagem (0 = vence hoje ou já venceu). */
export function daysToExpire(receivedAt: string, now = Date.now()): number {
  const end = new Date(receivedAt).getTime() + INBOUND_RETENTION_DAYS * 86_400_000;
  return Math.max(0, Math.ceil((end - now) / 86_400_000));
}
