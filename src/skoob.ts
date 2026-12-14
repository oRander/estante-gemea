// Cliente do Skoob (plataforma nova, API em prd-api.skoob.com.br).
//
// O Skoob NÃO tem API pública documentada. Estes são os endereços que o
// próprio site usa (mapeados em dez/2026):
//
//   GET /v1/user/profile?user_id=ID                           público   -> dados do perfil
//   GET /v1/bookshelf?user_id=ID&limit=100&page=N             LOGIN     -> estante + nota de cada livro
//   GET /v1/book/EDITION_ID/reviews?filter_type=..&page&limit público   -> resenhas (leitor + nota)
//
// A estante exige o token de sessão do Skoob no cabeçalho Authorization
// (o valor do cookie "tokenClient" de quem está logado em skoob.com.br).
// Se o Skoob mudar algo, ajuste só este arquivo.

import type { Book, BookInfo, Rater, ShelfStatus, SkoobUser, Source } from './types';

const API = 'https://prd-api.skoob.com.br/api';
const SITE = 'https://www.skoob.com.br/pt';

/** Resposta JSON do Skoob: o formato não é documentado, então lemos com cuidado. */
type Json = any;

const cache = new Map<string, { t: number; v: Json }>();
const CACHE_TTL = 1000 * 60 * 60; // 1h
const CACHE_MAX = Number(process.env.CACHE_MAX) || 4000; // limite de respostas guardadas (memória do plano grátis é pequena)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Erro com mensagem pronta para mostrar à pessoa. */
export class SkoobError extends Error {
  /** a falha não melhora tentando de novo */
  fatal?: boolean;
  /** o Skoob recusou (401/403): sessão vencida ou estante privada */
  denied?: boolean;
}

const withFlags = (e: SkoobError | Error, flags: { fatal?: boolean; denied?: boolean }) => Object.assign(e, flags);

/** O Skoob (Cloudflare) recusou por não ser um navegador: não é problema de conta nem de sessão. */
const BLOCKED_MSG =
  'O Skoob está bloqueando o acesso de outros sites agora (proteção anti-robô deles), então não dá para entrar por aqui no momento. Não é problema na sua conta. Tente de novo mais tarde.';
function isBlocked(res: Response): boolean {
  return res.status === 403 && (res.headers.get('cf-mitigated') === 'challenge' || !(res.headers.get('content-type') || '').includes('json'));
}

export function createSkoobClient(rawToken?: string): Source & { hasToken(): boolean } {
  const token = (rawToken || process.env.SKOOB_TOKEN || '').trim().replace(/^Bearer\s+/i, '');

  async function get(path: string, { auth = false } = {}): Promise<Json> {
    if (auth && !token) {
      throw new SkoobError('Para ler estantes, o Skoob exige login: informe seu token de acesso do Skoob.');
    }
    const url = API + path;
    const key = (auth ? 'A:' : '') + url; // respostas não dependem de quem pede, mas separamos por garantia
    const hit = cache.get(key);
    if (hit && Date.now() - hit.t < CACHE_TTL) return hit.v;

    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(url, {
          headers: {
            Accept: 'application/json',
            'User-Agent': 'Mozilla/5.0 (EstanteGemea)',
            ...(auth ? { Authorization: token } : {}),
          },
          signal: AbortSignal.timeout(20000),
        });
        if (isBlocked(res)) throw withFlags(new SkoobError(BLOCKED_MSG), { fatal: true });
        if (res.status === 401 || res.status === 403) {
          // token vencido OU estante que o Skoob não deixa ler (perfil privado): quem chama decide qual foi
          throw withFlags(new SkoobError('O Skoob não deixou ler esses dados. Sua sessão pode ter expirado: entre de novo.'), {
            fatal: true,
            denied: true,
          });
        }
        if (res.status === 404) throw withFlags(new SkoobError('Perfil ou livro não encontrado no Skoob.'), { fatal: true });
        if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
        if (!res.ok) throw withFlags(new Error(`HTTP ${res.status} em ${path}`), { fatal: true });
        const v = await res.json();
        cache.set(key, { t: Date.now(), v });
        // remove os mais antigos (Map mantém a ordem de inserção) sem copiar todas as chaves
        while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
        await sleep(200); // educação com o servidor do Skoob
        return v;
      } catch (e) {
        lastErr = e;
        if ((e as SkoobError).fatal) break;
        await sleep(1000 * (attempt + 1));
      }
    }
    throw lastErr;
  }

  return {
    hasToken: () => Boolean(token),

    async getUser(userId): Promise<SkoobUser> {
      const data = await get(`/v1/user/profile?user_id=${encodeURIComponent(userId)}`);
      const u = data?.user || {};
      return { id: userId, name: u.name || `Leitor ${userId}`, username: u.username, avatar: u.photo_filename || null, books: u.books };
    },

    /** Estante completa (todas as prateleiras), com a nota que o usuário deu. */
    async getBookcase(userId, { maxPages = 10 } = {}): Promise<Book[]> {
      const books: Book[] = [];
      for (let page = 1; page <= maxPages; page++) {
        const data = await get(`/v1/bookshelf?user_id=${encodeURIComponent(userId)}&limit=100&page=${page}`, { auth: true });
        books.push(...(data?.items || []).map(normalizeShelfItem).filter((b: Book) => b.bookId));
        if (!data?.total_pages || page >= data.total_pages) break;
      }
      return books;
    },

    /** Gêneros, média e popularidade de um livro (público). */
    async getBookInfo(book): Promise<BookInfo> {
      try {
        const j = await get(`/v1/book/${book.editionId}`);
        const genres = [...new Set<string>((j?.genres?.items || []).map((g: Json) => g.name).filter(Boolean))];
        return {
          genres,
          avgRating: Number(j?.ratings?.average_rating) || null,
          readers: Number(j?.readers?.read?.value) || 0,
        };
      } catch {
        return { genres: [], avgRating: null, readers: 0 };
      }
    },

    /** Leitores que resenharam o livro (a edição), com a nota de cada um. */
    async getBookRaters(book, { maxPages = 5 }: { maxPages?: number } = {}): Promise<Rater[]> {
      const found = new Map<string, Rater>();
      for (const filter of ['most_liked', 'recents']) {
        for (let page = 1; page <= maxPages; page++) {
          const data = await get(`/v1/book/${book.editionId}/reviews?filter_type=${filter}&page=${page}&limit=20`);
          for (const r of data?.items || []) {
            const rating = Number(r.rating);
            if (r.user?.id && rating > 0 && !found.has(r.user.id)) {
              found.set(r.user.id, {
                userId: r.user.id,
                rating,
                name: (r.user.name || '').trim() || r.user.username || 'Leitor do Skoob',
                username: r.user.username || '',
                avatar: r.user.photo_filename || null,
                url: `${SITE}/profile/${r.user.id}`,
              });
            }
          }
          if (!data?.total_pages || page >= data.total_pages) break;
        }
      }
      return [...found.values()];
    },
  };
}

function normalizeShelfItem(it: Json): Book {
  return {
    bookId: String(it.book_id ?? ''),
    editionId: String(it.edition_id ?? it.book_id ?? ''),
    title: it.title || 'Sem título',
    author: it.author || '',
    cover: it.cover_filename || null,
    url: `${SITE}/book/${it.edition_id ?? it.book_id}`,
    rating: Number(it.rating) || 0,
    status: (it.status || '') as ShelfStatus,
    finishedAt: it.finished_at || null,
  };
}

// ---------------------------------------------------------------------------
// Login no Skoob (mesmo fluxo da tela de login do skoob.com.br)
//
//   GET  /v1/user/check-email?email=E          200 se a conta existe
//   POST /v1/user/signin-by-password {email,password}  -> { token }
//   POST /v2/user/request-token {email}        Skoob envia um link de acesso por e-mail
//   POST /v2/user/signin {token: emailToken}   troca o código do link por { token }
//   GET  /v1/user/profile  (com Authorization)  -> dados de quem está logado
// ---------------------------------------------------------------------------

async function authCall(path: string, { method = 'GET', body, token }: { method?: string; body?: object; token?: string } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'platform-origin-login': 'web',
      ...(token ? { Authorization: token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  if (isBlocked(res)) throw new SkoobError(BLOCKED_MSG);
  const data: Json = (res.headers.get('content-type') || '').includes('json') ? await res.json().catch(() => ({})) : {};
  return { ok: res.ok, status: res.status, data };
}

function findCode(s: string): string {
  const m = String(s).match(/[?&#](?:emailToken|email_token|token)=([^&#\s"'<>]+)/i);
  return m ? m[1] : '';
}

/**
 * Segue os redirecionamentos de um link de rastreamento (SendGrid, Mailchimp…) SEM abrir a
 * página final do Skoob — assim o código de acesso não é "gasto". Para no primeiro endereço
 * que já traz o código.
 */
async function followRedirects(url: string): Promise<string> {
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    let res: Response;
    try {
      res = await fetch(current, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15000) });
    } catch {
      return '';
    }
    let next: string | null | undefined = res.headers.get('location');
    if (!next && res.status === 200 && !/skoob\.com\.br/i.test(new URL(current).hostname)) {
      // alguns rastreadores redirecionam via <meta refresh> ou JavaScript
      const html = await res.text().catch(() => '');
      next = (html.match(/url=['"]?([^'">\s]+)/i) || html.match(/location(?:\.href)?\s*=\s*['"]([^'"]+)/i) || [])[1];
    }
    if (!next) return '';
    next = new URL(next.replace(/&amp;/g, '&'), current).toString();
    let decoded = next;
    try { decoded = decodeURIComponent(next); } catch {}
    const code = findCode(next) || findCode(decoded);
    if (code) return code;
    current = next;
  }
  return '';
}

/** Descreve o link sem revelar valores (para diagnóstico). */
function describeLink(s: string): string {
  try {
    const u = new URL(s);
    const params = [...u.searchParams.keys()].map((k) => `${k}(${(u.searchParams.get(k) || '').length})`);
    return `${u.hostname}${u.pathname.replace(/[A-Za-z0-9_-]{16,}/g, '<id>')} params=[${params.join(', ')}]`;
  } catch {
    return `texto de ${s.length} caracteres`;
  }
}

export const auth = {
  async emailExists(email: string): Promise<boolean> {
    const r = await authCall(`/v1/user/check-email?email=${encodeURIComponent(email)}`);
    return r.ok;
  },

  async loginWithPassword(email: string, password: string): Promise<string> {
    const r = await authCall('/v1/user/signin-by-password', { method: 'POST', body: { email, password } });
    if (!r.data?.token) {
      throw new SkoobError(
        r.ok || [400, 401, 403, 404].includes(r.status)
          ? 'E-mail ou senha incorretos. Se você entra no Skoob com Google, Apple ou Facebook, use “Receber um link de acesso por e-mail”.'
          : 'O Skoob não aceitou o login agora. Tente de novo em instantes.'
      );
    }
    return r.data.token;
  },

  async requestEmailLink(email: string): Promise<void> {
    const r = await authCall('/v2/user/request-token', { method: 'POST', body: { email } });
    if (!r.ok) {
      throw new SkoobError(r.status === 404 ? 'Não existe conta no Skoob com esse e-mail.' : 'Não consegui pedir o link ao Skoob.');
    }
    // O Skoob responde 200 mesmo quando NÃO envia: { action: "reach_limit" } = limite de links atingido
    if (/limit/i.test(String(r.data?.action || ''))) {
      throw new SkoobError(
        'O Skoob limita quantos links de acesso podem ser pedidos em pouco tempo, e esse limite foi atingido. Use o último link que chegou no seu e-mail (veja também o spam) ou tente de novo mais tarde.'
      );
    }
    if (r.data?.action) console.log('[login] request-token action:', r.data.action);
  },

  /** Aceita o link inteiro recebido por e-mail ou só o código. */
  async loginWithEmailLink(linkOrCode: string): Promise<string> {
    // O link pode vir "embrulhado" por rastreadores de e-mail (redirecionamentos com a URL codificada).
    let s = String(linkOrCode || '').trim();
    for (let i = 0; i < 3; i++) {
      try {
        const d = decodeURIComponent(s);
        if (d === s) break;
        s = d;
      } catch {
        break;
      }
    }
    let code = findCode(s);
    if (!code && /^https?:/i.test(s)) code = await followRedirects(s); // link de rastreamento do e-mail
    if (!code && !/^https?:/i.test(s)) code = s; // sem URL: aceita o código puro
    if (!code) console.log('[login] link sem código. Formato:', describeLink(s));
    if (!code) {
      throw new SkoobError(
        'Não encontrei o código de acesso nesse link. Copie o endereço do botão de entrar do e-mail do Skoob (botão direito → Copiar endereço do link), sem clicar nele.'
      );
    }
    const r = await authCall('/v2/user/signin', { method: 'POST', body: { token: code } });
    if (!r.data?.token) {
      throw new SkoobError(
        'Esse link já foi usado ou expirou. Isso costuma acontecer quando o botão do e-mail é clicado antes de copiar. Peça um novo link e copie o endereço do botão sem clicar.'
      );
    }
    return r.data.token;
  },

  /** Quem é o dono do token. */
  async me(token: string): Promise<SkoobUser> {
    const r = await authCall('/v1/user/profile', { token });
    const u = r.data?.user;
    if (!r.ok || !u?.id) throw new SkoobError('Sua sessão do Skoob expirou. Entre de novo.');
    return { id: u.id, name: u.name, username: u.username, avatar: u.photo_filename || null, books: u.books, pagesRead: u.pages_read };
  },

  /** Validade do token (é um JWT com "exp"). */
  expiresAt(token: string): number | null {
    try {
      const p = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
      return p.exp ? p.exp * 1000 : null;
    } catch {
      return null;
    }
  },
};

/** Aceita "https://www.skoob.com.br/pt/profile/67bd2080...", ".../user/67bd.../bookshelf" ou o ID puro. */
export function parseUserId(input: unknown): string | null {
  const m = String(input || '').match(/\b([0-9a-f]{24})\b/i);
  return m ? m[1].toLowerCase() : null;
}
