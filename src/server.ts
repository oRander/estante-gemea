import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import crypto from 'node:crypto';
import { recommend } from './recommender';
import { evaluate } from './evaluate';
import * as skoob from './skoob';
import demo from './demo';
import type { FullRecommendResult, MarkedBook, SkoobUser } from './types';

/** O que vai criptografado no cookie de sessão. */
interface Session {
  token: string;
  user: SkoobUser;
  expires: number;
}

// a pasta public/ fica na raiz do projeto; este arquivo roda de dist/src/
const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');

const DEMO = process.env.SKOOB_DEMO === '1';
const PORT = process.env.PORT || 3000;
const MAX_CONCURRENT_JOBS = Number(process.env.MAX_CONCURRENT_JOBS) || 2;

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // atrás do proxy HTTPS do Render: req.secure e req.ip corretos
app.use(express.json({ limit: '64kb' }));

// Cabeçalhos de segurança básicos
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
  });
  next();
});
// HTML sempre revalida (para a versão nova chegar na hora); JS e CSS levam ?v= no endereço e podem ficar em cache
app.use(
  express.static(PUBLIC_DIR, {
    maxAge: '1h',
    setHeaders: (res, file) => {
      if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  })
);

app.get('/healthz', (_req, res) => res.send('ok ' + (process.env.RENDER_GIT_COMMIT || 'local').slice(0, 7)));

// ---------------------------------------------------------------------------
// Sessão: o token do Skoob + dados básicos do usuário vão CRIPTOGRAFADOS
// (AES-256-GCM) num cookie httpOnly. Assim o login sobrevive a reinícios do
// servidor (ex.: plano grátis do Render "dormindo"), sem banco de dados.
// Defina SESSION_SECRET no ambiente; sem ele, uma chave aleatória é gerada a
// cada início (e todo mundo é deslogado quando o servidor reinicia).
// ---------------------------------------------------------------------------
const COOKIE = 'eg_s';
const MAX_AGE = 1000 * 60 * 60 * 24 * 7; // 7 dias
if (!process.env.SESSION_SECRET && !DEMO) console.warn('[aviso] SESSION_SECRET não definido: sessões serão perdidas ao reiniciar.');
const KEY = crypto.createHash('sha256').update(process.env.SESSION_SECRET || crypto.randomBytes(32)).digest();

// ---------------------------------------------------------------------------
// Estatísticas anônimas: uma linha "[stats] {...}" no log para cada evento.
// Nada de nome, e-mail ou IP: só um código embaralhado (HMAC com a chave
// secreta), que não dá para reverter. O visitante muda de código a cada dia.
// ---------------------------------------------------------------------------
const anon = (v: unknown) => crypto.createHmac('sha256', KEY).update(String(v)).digest('hex').slice(0, 8);
const stat = (e: string, data: Record<string, unknown> = {}) => console.log('[stats] ' + JSON.stringify({ e, ...data }));
const visitorId = (req: Request) => anon(`${req.ip}|${req.get('user-agent') || ''}|${new Date().toISOString().slice(0, 10)}`);

function seal(obj: Session): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64url');
}
function unseal(str: string): Session | null {
  try {
    const buf = Buffer.from(str, 'base64url');
    const d = crypto.createDecipheriv('aes-256-gcm', KEY, buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'));
  } catch {
    return null;
  }
}
function cookieAttrs(req: Request, maxAgeSec: number): string {
  return `HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${req.secure ? '; Secure' : ''}`;
}
function readSession(req: Request): Session | null {
  const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
  const s = raw && unseal(raw);
  return s && s.expires > Date.now() ? s : null;
}
function startSession(req: Request, res: Response, token: string, user: SkoobUser): void {
  const tokenExp = DEMO ? null : skoob.auth.expiresAt(token);
  const expires = Math.min(Date.now() + MAX_AGE, tokenExp || Infinity);
  res.setHeader('Set-Cookie', `${COOKIE}=${seal({ token, user, expires })}; ${cookieAttrs(req, Math.floor((expires - Date.now()) / 1000))}`);
}
function endSession(req: Request, res: Response): void {
  res.setHeader('Set-Cookie', `${COOKIE}=; ${cookieAttrs(req, 0)}`);
}

// ---------------------------------------------------------------------------
// Limite simples por IP (em memória)
// ---------------------------------------------------------------------------
function rateLimit({
  windowMs,
  max,
  message,
  key = (req) => req.ip,
}: {
  windowMs: number;
  max: number;
  message: string;
  key?: (req: Request) => string | undefined;
}) {
  const hits = new Map<string, { n: number; reset: number }>();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
  }, windowMs).unref();
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const id = key(req);
    if (!id) return next(); // sem chave (ex.: sem login): a própria rota recusa
    const h = hits.get(id) || { n: 0, reset: now + windowMs };
    if (h.reset < now) Object.assign(h, { n: 0, reset: now + windowMs });
    h.n++;
    hits.set(id, h);
    if (h.n > max) return res.status(429).json({ error: message });
    next();
  };
}
const authLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 20, message: 'Muitas tentativas de login. Espere alguns minutos.' });
// buscas contam por usuário logado (amigos na mesma rede não dividem a cota; chamada sem login não gasta)
const recLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 12,
  message: 'Muitas buscas em pouco tempo. Tente de novo daqui a pouco.',
  key: (req) => readSession(req)?.user.id,
});

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>, etapa?: string) => (req: Request, res: Response) =>
  fn(req, res).catch((e: Error) => {
    console.error(e.message);
    if (etapa) stat('login_falhou', { etapa, v: visitorId(req), motivo: e.message.slice(0, 60) });
    res.status(e instanceof skoob.SkoobError ? 400 : 502).json({ error: e instanceof skoob.SkoobError ? e.message : 'Não consegui falar com o Skoob agora. Tente de novo.' });
  });
const validEmail = (e: unknown): e is string => typeof e === 'string' && e.length < 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
const DEMO_USER: SkoobUser = { id: '2', name: 'Leitora Demo', username: '@demo', avatar: null, books: 11 };

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------
app.get('/api/config', (_req, res) => res.json({ demo: DEMO }));

// O Skoob está bloqueando acessos de fora (Cloudflare)? Pergunta no máximo a cada 10 min.
let skoobStatus: { t: number; blocked: boolean } | null = null;
app.get('/api/skoob-status', async (_req, res) => {
  if (DEMO) return res.json({ blocked: false });
  if (!skoobStatus || Date.now() - skoobStatus.t > 10 * 60 * 1000) {
    let blocked = false;
    try {
      await skoob.auth.emailExists('status@example.com');
    } catch (e) {
      blocked = /bloqueando/i.test((e as Error).message);
    }
    skoobStatus = { t: Date.now(), blocked };
  }
  res.json({ blocked: skoobStatus.blocked });
});

app.get('/api/me', (req, res) => {
  const s = readSession(req);
  stat('visita', { v: visitorId(req), ...(s ? { u: anon(s.user.id) } : {}) }); // a página chama /api/me a cada abertura
  s ? res.json({ user: s.user }) : res.status(401).json({ user: null });
});

app.post('/api/auth/check-email', authLimit, wrap(async (req, res) => {
  const { email } = req.body || {};
  if (!validEmail(email)) return res.status(400).json({ error: 'Digite um e-mail válido.' });
  res.json({ exists: DEMO ? true : await skoob.auth.emailExists(email.trim()) });
}, "email"));

app.post('/api/auth/password', authLimit, wrap(async (req, res) => {
  const { email, password } = req.body || {};
  if (!validEmail(email) || !password || typeof password !== 'string') return res.status(400).json({ error: 'Informe e-mail e senha.' });
  let token = 'demo';
  let user = DEMO_USER;
  if (!DEMO) {
    token = await skoob.auth.loginWithPassword(email.trim(), password); // a senha vai direto ao Skoob e não é guardada
    user = await skoob.auth.me(token);
  }
  stat('login', { m: 'senha', u: anon(user.id) });
  startSession(req, res, token, user);
  res.json({ user });
}, "senha"));

app.post('/api/auth/email-link', authLimit, wrap(async (req, res) => {
  const { email } = req.body || {};
  if (!validEmail(email)) return res.status(400).json({ error: 'Digite um e-mail válido.' });
  if (!DEMO) await skoob.auth.requestEmailLink(email.trim());
  res.json({ sent: true });
}, "pedir_link"));

app.post('/api/auth/email-token', authLimit, wrap(async (req, res) => {
  const { link } = req.body || {};
  let token = 'demo';
  let user = DEMO_USER;
  if (!DEMO) {
    if (typeof link !== 'string' || link.length > 4000) return res.status(400).json({ error: 'Link inválido.' });
    token = await skoob.auth.loginWithEmailLink(link);
    user = await skoob.auth.me(token);
  }
  stat('login', { m: 'link', u: anon(user.id) });
  startSession(req, res, token, user);
  res.json({ user });
}, "link"));

// ---------------------------------------------------------------------------
// Exemplo sem login: recomendações com os dados fictícios de src/demo.js, para
// quem quer ver o site funcionando sem entrar com a conta do Skoob.
// Calculado uma vez e guardado (os dados não mudam).
// ---------------------------------------------------------------------------
let exemplo: Promise<FullRecommendResult> | null = null;
app.get('/api/exemplo', async (req, res) => {
  try {
    // links vazios: os IDs fictícios apontariam para livros e perfis errados no Skoob
    exemplo ||= recommend(demo, '2').then((r) => ({
      ...r,
      recommendations: r.recommendations.map((b) => ({ ...b, url: null })),
      liked: r.liked.map((b) => ({ ...b, url: null })),
      twins: r.twins.map((t) => ({ ...t, url: null })),
      user: { id: 'exemplo', name: 'Leitora de exemplo', username: 'dados fictícios', avatar: null, books: r.stats.shelf } as SkoobUser,
    }));
    const result = await exemplo;
    stat('exemplo', { v: visitorId(req) });
    res.set('Cache-Control', 'public, max-age=3600').json({ result });
  } catch (e) {
    exemplo = null;
    console.error((e as Error).message);
    res.status(500).json({ error: 'Não consegui montar o exemplo agora.' });
  }
});

app.post('/api/auth/logout', (req, res) => {
  endSession(req, res);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Fila: no máximo MAX_CONCURRENT_JOBS buscas ao mesmo tempo (cada uma faz
// centenas de chamadas ao Skoob). As outras esperam a vez.
// ---------------------------------------------------------------------------
let running = 0;
const waiting: (() => void)[] = [];
function acquireSlot(onQueue: (position: number) => void): Promise<void> {
  if (running < MAX_CONCURRENT_JOBS) {
    running++;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    waiting.push(resolve);
    onQueue(waiting.length);
  });
}
function releaseSlot() {
  const next = waiting.shift();
  if (next) next();
  else running--;
}

// "Não curti" e "Já li" chegam do navegador (guardados lá). Só aceitamos o necessário.
function cleanBooks(list: unknown): MarkedBook[] {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 300).filter((b) => b && /^\w{1,40}$/.test(String(b.bookId))).map((b): MarkedBook => ({
    bookId: String(b.bookId),
    editionId: /^\w{1,40}$/.test(String(b.editionId)) ? String(b.editionId) : String(b.bookId),
    title: String(b.title || '').slice(0, 200),
    author: String(b.author || '').slice(0, 200),
  }));
}

// ---------------------------------------------------------------------------
// Recomendação — POST { profile?, minRating?, tolerance?, disliked?, read? }
// Resposta em NDJSON: várias linhas {event:"progress"} e no fim "done" ou "fail".
// ---------------------------------------------------------------------------
app.post('/api/recommend', recLimit, async (req, res) => {
  res.set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const send = (event: string, data: object) => res.write(JSON.stringify({ event, ...data }) + '\n');

  const session = readSession(req);
  if (!session) {
    send('fail', { message: 'Entre com sua conta do Skoob para receber recomendações.', code: 'auth' });
    return res.end();
  }

  const body = req.body || {};
  let userId = session.user.id;
  if (body.profile) {
    const parsed = (DEMO ? demo : skoob).parseUserId(body.profile);
    if (!parsed) {
      send('fail', { message: 'Não reconheci esse perfil. Cole o link do perfil no Skoob (ex.: https://www.skoob.com.br/pt/profile/67bd2080…).' });
      return res.end();
    }
    userId = parsed;
  }

  const opts = {
    minRating: clamp(parseFloat(body.minRating) || 4, 1, 5),
    tolerance: clamp(Number.isFinite(parseFloat(body.tolerance)) ? parseFloat(body.tolerance) : 0.5, 0, 2),
    // só valem para você mesmo
    dislikedBooks: userId === session.user.id ? cleanBooks(body.disliked) : [],
    readBooks: userId === session.user.id ? cleanBooks(body.read) : [],
  };

  let closed = false;
  res.on('close', () => (closed = true));
  await acquireSlot((pos) => send('progress', { message: `Muita gente buscando agora. Você é o ${pos}º da fila…`, pct: 1 }));
  if (closed) return releaseSlot();

  // mantém a conexão viva enquanto o servidor trabalha
  const ping = setInterval(() => res.write('\n'), 15000);
  const started = Date.now();
  const u = anon(session.user.id);
  try {
    const source = DEMO ? demo : skoob.createSkoobClient(session.token);
    const result = await recommend(source, userId, opts, (message, pct) => void (!closed && send('progress', { message, pct })));
    send('done', { result });
    stat('recomendacao', {
      u,
      outroPerfil: userId !== session.user.id,
      s: Math.round((Date.now() - started) / 1000),
      recs: result.recommendations.length,
      gemeos: result.twins.length,
      naoCurti: opts.dislikedBooks.length,
      jaLi: opts.readBooks.length,
    });
  } catch (err) {
    const e = err as Error & { denied?: boolean };
    console.error(e.message);
    stat('recomendacao_falhou', { u, motivo: e.message.slice(0, 80) });
    // O Skoob recusou: sessão vencida ou perfil privado? Pergunta ao Skoob quem é o dono do token.
    // Só desloga (code "auth": o navegador chama /api/auth/logout) se a sessão de fato venceu.
    let message = e instanceof skoob.SkoobError || !/HTTP|fetch/i.test(e.message) ? e.message : `Erro ao consultar o Skoob: ${e.message}`;
    let expired = false;
    if (e.denied && !DEMO) {
      expired = !(await skoob.auth.me(session.token).then(() => true, () => false));
      if (expired) message = 'Sua sessão do Skoob expirou. Entre de novo.';
      else if (userId !== session.user.id) message = 'O Skoob não deixou ler a estante desse perfil. Ele pode ser privado.';
      else message = 'O Skoob não deixou ler sua estante agora. Tente de novo em instantes.';
    }
    send('fail', { message, code: expired ? 'auth' : undefined });
  } finally {
    clearInterval(ping);
    releaseSlot();
    res.end();
  }
});

// ---------------------------------------------------------------------------
// Avaliação do algoritmo (POST /api/avaliar) — só sobre a estante de quem está
// logado. Compara linha de base, v1 e v2 escondendo parte dos seus favoritos.
// Demora alguns minutos; responde em NDJSON como /api/recommend.
// ---------------------------------------------------------------------------
app.post('/api/avaliar', recLimit, async (req, res) => {
  res.set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const send = (event: string, data: object) => res.write(JSON.stringify({ event, ...data }) + '\n');
  const session = readSession(req);
  if (!session) {
    send('fail', { message: 'Entre com sua conta do Skoob.', code: 'auth' });
    return res.end();
  }
  let closed = false;
  res.on('close', () => (closed = true));
  await acquireSlot((pos) => send('progress', { message: `Na fila (${pos}º)…`, pct: 0 }));
  if (closed) return releaseSlot();
  const ping = setInterval(() => res.write('\n'), 15000);
  try {
    const source = DEMO ? demo : skoob.createSkoobClient(session.token);
    const folds = clamp(parseInt(req.body?.folds, 10) || 3, 2, 5);
    const only: string[] | null = Array.isArray(req.body?.only) ? req.body.only.map(String).slice(0, 10) : null;
    const result = await evaluate(source, session.user.id, { folds, only }, (message, pct) => void (!closed && send('progress', { message, pct })));
    send('done', { result });
    stat('avaliacao', { u: anon(session.user.id), resumo: result.summary.map((r) => [r.id, r['recall@24'], r.mrr]) });
  } catch (err) {
    const e = err as Error;
    console.error(e.message);
    send('fail', { message: e.message });
  } finally {
    clearInterval(ping);
    releaseSlot();
    res.end();
  }
});

function clamp(v: number, a: number, b: number): number {
  return Math.min(b, Math.max(a, v));
}

/** Sobe o servidor. Os testes importam `app` sem chamar isto e escolhem a própria porta. */
export function start(port: number | string = PORT) {
  return app.listen(port, () => {
    console.log(`Estante Gêmea rodando em http://localhost:${port}${DEMO ? '  (MODO DEMO)' : ''}`);
  });
}

export { app };

if (require.main === module) start();
