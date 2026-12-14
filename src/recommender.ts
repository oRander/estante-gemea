// Recomendação por "leitores gêmeos" (filtragem colaborativa) — versão 2.
//
// 1. Lê sua estante: favoritos, livros que você avaliou mal, abandonou ou marcou
//    "não curti", sua lista "Quero ler" e quando você leu cada livro.
// 2. Nos seus favoritos, encontra quem deu nota parecida (candidatos a gêmeo).
// 3. Compara a estante de cada candidato com a sua, com as notas CENTRADAS na média
//    de cada pessoa (um 5 de quem dá 5 para tudo vale menos que um 5 de quem é
//    exigente). Notas recentes pesam mais. Quem não se parece com você sai.
// 4. Pontua os livros que os gêmeos avaliaram ACIMA da própria média.
// 5. Ajusta por gênero, autor, popularidade e lista "Quero ler", e organiza séries
//    (só o próximo volume a ler) e variedade (no máximo 2 por autor).
//
// opts.rankBy = 'popular' gera a linha de base da avaliação (só conta os gêmeos).

import { parseSeries, normalizeText, type Series } from './series';
import type { Agreement, Book, BookInfo, FullRecommendResult, Progress, Rater, RecommendOptions, RecommendResult, Recommendation, Source, Twin } from './types';

/** Candidato a gêmeo enquanto o algoritmo trabalha. */
interface Neighbor extends Omit<Rater, 'rating'> {
  seedWeight: number;
  agreements: Agreement[];
  loved: Set<string>;
  shelf?: Book[];
  mean?: number;
  similarity: number;
  common?: number;
  shelfSize?: number;
  weight?: number;
}

/** Livro candidato a recomendação. */
interface Candidate {
  book: Book;
  score: number;
  fans: number;
  ratingSum: number;
  because: Map<string, number>;
  fanIds: string[];
  genres?: string[];
  skoobAvg?: number | null;
  genreFit?: number;
  onWishlist?: boolean;
  finalScore?: number;
  series?: Series | null;
  seriesNote?: string | null;
}

const GENERIC_GENRES = new Set(['Literatura Estrangeira', 'Literatura Brasileira', 'Ficção', 'Não-ficção', 'Nacional', 'Estrangeiro']);
const DISLIKE_MAX = 2.5; // nota até 2,5 = não gostou
const ABANDONED_RATING = 1.5; // abandonado sem nota vale como 1,5
const OWNED_STATUS = new Set(['read', 'reading', 'rereading', 'abandoned']);
const MAX_PER_AUTHOR = 2;

/** Roda fn em cada item, no máximo `limit` ao mesmo tempo. Erros viram { error }. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, idx: number) => Promise<R>): Promise<(R | { error: unknown })[]> {
  const out: (R | { error: unknown })[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try {
        out[idx] = await fn(items[idx], idx);
      } catch (e) {
        out[idx] = { error: e };
      }
    }
  });
  await Promise.all(workers);
  return out;
}

/** Peso pela data de leitura: gosto recente vale mais. */
function recencyWeight(book: Book, now = Date.now()): number {
  if (!book.finishedAt) return 0.7;
  const years = (now - new Date(book.finishedAt).getTime()) / (365.25 * 24 * 3600 * 1000);
  if (!(years >= 0)) return 0.7;
  return years <= 2 ? 1 : years <= 5 ? 0.75 : 0.55;
}

/** Nota "efetiva": abandonado sem nota conta como nota baixa. */
const effRating = (b: Book): number => (b.rating > 0 ? b.rating : b.status === 'abandoned' ? ABANDONED_RATING : 0);

/** Média encolhida para 3,5 (quem tem poucas notas fica perto da média geral). */
function shrunkMean(ratings: number[], prior = 3.5, k = 2): number {
  const sum = ratings.reduce((a, b) => a + b, 0);
  return (sum + prior * k) / (ratings.length + k);
}

const normAuthor = (a: string) => normalizeText(a).replace(/ /g, '');

export async function recommend(source: Source, userId: string, opts: RecommendOptions & { rankBy: 'popular' }, onProgress?: Progress): Promise<RecommendResult>;
export async function recommend(source: Source, userId: string, opts?: RecommendOptions, onProgress?: Progress): Promise<FullRecommendResult>;
export async function recommend(source: Source, userId: string, opts: RecommendOptions = {}, onProgress: Progress = () => {}): Promise<RecommendResult> {
  const {
    minRating = 4,
    tolerance = 0.5,
    maxSeedBooks = 12,
    maxCandidates = 40,
    maxNeighbors = 30,
    limit = 24,
    dislikedBooks = [],
    readBooks = [], // marcados "Já li" na plataforma (lidos fora do Skoob): só deixam de ser recomendados
    rankBy = 'twins',
    center = false, // notas centradas na média de cada leitor (piorou na avaliação: ver README)
    recency = false, // leituras recentes pesam mais (piorou um pouco na avaliação: desligado)
    useWishlist = true, // livros do 'Quero ler' podem ser recomendados
    diversity = true, // séries (1 volume) e no máximo 2 por autor
  } = opts;

  // --------------------------------------------------------------------------
  // 1. Sua estante
  const rw = (b: Book) => (recency ? recencyWeight(b) : 1);
  onProgress('Lendo sua estante no Skoob…', 3);
  const [user, myBooks] = await Promise.all([source.getUser(userId), source.getBookcase(userId)]);
  if (!myBooks.length) throw new Error('Não encontrei livros na estante desse perfil.');

  const myRating = new Map<string, { r: number; w: number }>(); // nota efetiva e peso de recência
  for (const b of myBooks) {
    const r = effRating(b);
    if (r > 0) myRating.set(b.bookId, { r, w: rw(b) });
  }
  for (const d of dislikedBooks) myRating.set(d.bookId, { r: 1, w: 1 }); // "não curti" = nota 1
  const myMean = shrunkMean([...myRating.values()].map((x) => x.r));

  // "já tenho": lidos, lendo, relendo, abandonados ou avaliados. "Quero ler" pode ser recomendado.
  const owned = new Set(myBooks.filter((b) => OWNED_STATUS.has(b.status || '') || b.rating > 0 || (!b.status && b.bookId)).map((b) => b.bookId));
  const wishlist = new Set(myBooks.filter((b) => b.status === 'want_to_read' && !(b.rating > 0)).map((b) => b.bookId));
  if (useWishlist) for (const id of wishlist) owned.delete(id);
  for (const b of readBooks) owned.add(b.bookId);
  const dislikedIds = new Set(dislikedBooks.map((d) => d.bookId));

  const liked = myBooks
    .filter((b) => b.rating >= minRating)
    .sort((a, b) => b.rating - a.rating || rw(b) - rw(a))
    .slice(0, maxSeedBooks);
  if (!liked.length) {
    throw new Error(`Nenhum livro com nota ≥ ${String(minRating).replace('.', ',')} na estante. Avalie alguns livros no Skoob e tente de novo.`);
  }
  const disliked: (Pick<Book, 'bookId' | 'editionId' | 'title' | 'author' | 'rating'>)[] = [
    ...myBooks.filter((b) => effRating(b) > 0 && effRating(b) <= DISLIKE_MAX).map((b) => ({ ...b, rating: effRating(b) })),
    ...dislikedBooks.map((d) => ({ ...d, rating: 1 })),
  ];

  // séries que você já começou (e as que você não curtiu)
  const mySeries = new Map<string, { read: Set<number>; bad: boolean; name: string }>();
  for (const b of myBooks) {
    const s = parseSeries(b.title);
    if (!s || !(OWNED_STATUS.has(b.status || '') || b.rating > 0)) continue;
    const e = mySeries.get(s.key) || { read: new Set(), bad: false, name: s.name };
    e.read.add(s.n);
    const r = effRating(b);
    if (r > 0 && r <= DISLIKE_MAX) e.bad = true;
    mySeries.set(s.key, e);
  }
  for (const b of readBooks) {
    const s = parseSeries(b.title);
    if (!s) continue;
    const e = mySeries.get(s.key) || { read: new Set(), bad: false, name: s.name };
    e.read.add(s.n);
    mySeries.set(s.key, e);
  }
  for (const d of dislikedBooks) {
    const s = parseSeries(d.title);
    if (s) mySeries.set(s.key, { ...(mySeries.get(s.key) || { read: new Set(), name: s.name }), bad: true });
  }

  // --------------------------------------------------------------------------
  // 2. Candidatos a gêmeo
  const neighbors = new Map<string, Neighbor>();
  let done = 0;
  await mapLimit(liked, 3, async (book) => {
    const raters = await source.getBookRaters(book);
    for (const r of raters) {
      if (r.userId === String(userId)) continue;
      const diff = Math.abs(r.rating - book.rating);
      if (diff > tolerance) continue;
      const n = neighbors.get(r.userId) || {
        userId: r.userId, name: r.name, username: r.username, avatar: r.avatar, url: r.url,
        seedWeight: 0, agreements: [], loved: new Set(), similarity: 0,
      };
      n.seedWeight += 1 - diff / (tolerance + 1);
      n.agreements.push({ title: book.title, theirs: r.rating, mine: book.rating });
      neighbors.set(r.userId, n);
    }
    onProgress(`Encontrando leitores que deram notas parecidas com as suas… (${++done}/${liked.length})`, 5 + Math.round((done / liked.length) * 30));
  });

  const pool = [...neighbors.values()].sort((a, b) => b.seedWeight - a.seedWeight).slice(0, maxCandidates);
  if (!pool.length) throw new Error('Não encontrei outros leitores que deram notas parecidas aos seus livros favoritos.');

  // --------------------------------------------------------------------------
  // 3. Semelhança real, com notas centradas na média de cada um
  done = 0;
  let failed = 0;
  await mapLimit(pool, 3, async (n) => {
    try {
      n.shelf = await source.getBookcase(n.userId, { maxPages: 3 });
    } catch {
      failed++;
    }
    if (n.shelf) {
      const theirRatings = n.shelf.map(effRating).filter((r) => r > 0);
      n.mean = center ? shrunkMean(theirRatings) : 3;
      let sum = 0;
      let wsum = 0;
      let common = 0;
      for (const b of n.shelf) {
        const mine = myRating.get(b.bookId);
        const theirs = effRating(b);
        if (!mine || !theirs) continue;
        common++;
        const w = mine.w;
        if (mine.r <= DISLIKE_MAX && theirs >= 4) sum -= 1.5 * w; // amou o que você detestou
        else if (mine.r >= 4 && theirs <= DISLIKE_MAX) sum -= 1 * w; // detestou o que você amou
        else sum += (1 - Math.abs(center ? mine.r - myMean - (theirs - n.mean!) : mine.r - theirs) / 2) * w; // desvios da média parecidos
        wsum += w;
      }
      n.similarity = (sum + 0.5 * 3) / (wsum + 3);
      n.common = common;
      n.shelfSize = n.shelf.length;
    }
    onProgress(`Comparando a estante de cada leitor com a sua… (${++done}/${pool.length})`, 35 + Math.round((done / pool.length) * 40));
  });
  if (failed === pool.length) throw new Error('Não consegui ler as estantes dos outros leitores. Tente de novo em instantes.');

  const twinsAll: (Neighbor & { shelf: Book[]; weight: number })[] = pool
    .filter((n): n is Neighbor & { shelf: Book[] } => Boolean(n.shelf) && n.similarity >= 0.45)
    .map((n) => Object.assign(n, { weight: n.seedWeight * n.similarity ** 2 }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, maxNeighbors);
  if (!twinsAll.length) throw new Error('Os leitores encontrados não se parecem o bastante com você. Tente aceitar uma diferença de nota maior em “Opções”.');

  // --------------------------------------------------------------------------
  // 4. O que os gêmeos avaliaram acima da própria média
  const candidates = new Map<string, Candidate>();
  for (const n of twinsAll) {
    for (const b of n.shelf) {
      const r = effRating(b);
      if (!r || owned.has(b.bookId) || dislikedIds.has(b.bookId)) continue;
      const dev = center ? r - n.mean! : r >= minRating ? (r - 3) / 2 : 0;
      const c: Candidate = candidates.get(b.bookId) || { book: b, score: 0, fans: 0, ratingSum: 0, because: new Map(), fanIds: [] };
      c.score += n.weight * dev; // abaixo da média da pessoa também conta (negativo)
      if (r >= minRating && dev > 0) {
        n.loved.add(b.bookId);
        c.fans += 1;
        c.ratingSum += r;
        c.fanIds.push(n.userId);
        n.agreements.forEach((a) => c.because.set(a.title, (c.because.get(a.title) || 0) + 1));
      }
      candidates.set(b.bookId, c);
    }
  }
  const minFans = twinsAll.length >= 5 ? 2 : 1;
  let ranked = [...candidates.values()].filter((c) => c.fans >= minFans && (rankBy === 'popular' || c.score > 0));

  if (rankBy === 'popular') {
    // linha de base: só quantos gêmeos amaram, sem pesos nem ajustes
    ranked.sort((a, b) => b.fans - a.fans || b.ratingSum - a.ratingSum);
    return { user, recommendations: ranked.slice(0, limit).map((c) => ({ ...c.book, fans: c.fans })) };
  }
  ranked = ranked.sort((a, b) => b.score - a.score).slice(0, limit * 3 + 10);

  // --------------------------------------------------------------------------
  // 5. Gêneros, autores, popularidade, "Quero ler"
  const profileBooks = [...liked, ...disliked.slice(0, 15)];
  const toFetch = [...profileBooks, ...ranked.map((c) => c.book)];
  const info = new Map<string, BookInfo>();
  done = 0;
  await mapLimit(toFetch, 4, async (b) => {
    if (!info.has(b.bookId)) info.set(b.bookId, await source.getBookInfo(b));
    onProgress(`Analisando gêneros e ajustando ao seu gosto… (${++done}/${toFetch.length})`, 75 + Math.round((done / toFetch.length) * 23));
  });

  const genreStats = new Map<string, { sum: number; n: number }>();
  for (const b of profileBooks) {
    const w = rw(b as Book);
    for (const g of info.get(b.bookId)?.genres || []) {
      if (GENERIC_GENRES.has(g)) continue;
      const s = genreStats.get(g) || { sum: 0, n: 0 };
      s.sum += ((b.rating - 3) / 2) * w;
      s.n += w;
      genreStats.set(g, s);
    }
  }
  const genrePref = (g: string): number => {
    const s = genreStats.get(g);
    return s ? s.sum / (s.n + 1) : 0;
  };
  const badAuthors = new Set(disliked.map((b) => normAuthor(b.author)).filter(Boolean));

  const allReaders = ranked.map((c) => info.get(c.book.bookId)?.readers || 0).filter(Boolean).sort((a, b) => a - b);
  const medianReaders = allReaders[Math.floor(allReaders.length / 2)] || 1;

  for (const c of ranked) {
    const bi: Partial<BookInfo> & { genres: string[] } = info.get(c.book.bookId) || { genres: [] };
    c.genres = bi.genres.filter((g) => !GENERIC_GENRES.has(g));
    c.skoobAvg = bi.avgRating;
    const prefs = c.genres.map(genrePref).filter((p) => p !== 0);
    c.genreFit = prefs.length ? prefs.reduce((a, b) => a + b, 0) / prefs.length : 0;
    let factor = c.genreFit >= 0 ? 1 + 0.4 * c.genreFit : 1 + 0.65 * c.genreFit;
    if (badAuthors.has(normAuthor(c.book.author))) factor *= 0.3;
    const readers = bi.readers || medianReaders;
    factor *= 1 / (1 + 0.35 * Math.max(0, Math.log10(readers / medianReaders)));
    c.onWishlist = wishlist.has(c.book.bookId);
    if (c.onWishlist) factor *= 1.2;
    c.finalScore = c.score * factor;
    c.series = parseSeries(c.book.title);
  }

  // --------------------------------------------------------------------------
  // 6. Séries: um volume por série — o próximo que você deve ler
  const bySeries = new Map<string, (Candidate & { series: Series })[]>();
  const solo: Candidate[] = [];
  for (const c of ranked) {
    if (!diversity || !c.series) {
      solo.push(c);
      continue;
    }
    const mine = mySeries.get(c.series.key);
    if (mine?.bad) continue; // série que você não curtiu
    if (mine?.read.has(c.series.n)) continue;
    const list = bySeries.get(c.series.key) || [];
    list.push(c as Candidate & { series: Series });
    bySeries.set(c.series.key, list);
  }
  for (const [key, list] of bySeries) {
    const mine = mySeries.get(key);
    list.sort((a, b) => a.series.n - b.series.n);
    const rep = list[0]; // menor volume ainda não lido
    let next = 1;
    if (mine) while (mine.read.has(next)) next++;
    rep.finalScore = Math.max(...list.map((c) => c.finalScore!)) + 0.25 * list.slice(1).reduce((a, c) => a + Math.max(0, c.finalScore!), 0);
    rep.fans = Math.max(...list.map((c) => c.fans));
    rep.seriesNote = mine
      ? rep.series.n === next
        ? `Próximo da série ${rep.series.name} (você leu até o #${next - 1})`
        : `Série ${rep.series.name}: antes deste, leia o #${next}`
      : rep.series.n > 1
        ? `Série ${rep.series.name}: comece pelo volume 1`
        : list.length > 1
          ? `Série ${rep.series.name}: seus gêmeos amaram ${list.length} volumes`
          : null;
    solo.push(rep);
  }

  // --------------------------------------------------------------------------
  // 7. Variedade: no máximo MAX_PER_AUTHOR por autor
  solo.sort((a, b) => b.finalScore! - a.finalScore!);
  const perAuthor = new Map<string, number>();
  const final: Candidate[] = [];
  for (const c of solo) {
    const a = normAuthor(c.book.author);
    if (a) {
      const k = perAuthor.get(a) || 0;
      if (diversity && k >= MAX_PER_AUTHOR) continue;
      perAuthor.set(a, k + 1);
    }
    final.push(c);
    if (final.length >= limit) break;
  }

  const recs: Recommendation[] = final.map((c, _i, arr) => {
    const { rating: _r, status: _s, finishedAt: _f, ...book } = c.book;
    return {
    ...book,
    score: +c.finalScore!.toFixed(2),
    match: Math.max(55, Math.round(99 * Math.sqrt(Math.max(0, c.finalScore!) / arr[0].finalScore!))),
    fans: c.fans,
    avgRating: c.ratingSum ? +(c.ratingSum / Math.max(1, c.fanIds.length)).toFixed(1) : null,
    skoobAvg: c.skoobAvg,
    genres: (c.genres || []).slice(0, 3),
    because: [...c.because].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([title]) => title),
    fanIds: c.fanIds,
    onWishlist: c.onWishlist,
    seriesNote: c.seriesNote || null,
    };
  });

  const twins: Twin[] = twinsAll.map((n) => ({
    id: n.userId,
    name: n.name,
    username: n.username,
    avatar: n.avatar,
    url: n.url,
    agreements: n.agreements,
    similarity: Math.round(n.similarity * 100),
    common: n.common || 0,
    shelfSize: n.shelfSize || 0,
    lovedRecs: recs.filter((r) => n.loved.has(r.bookId)).map((r) => r.title),
  }));

  const topGenres = [...genreStats.keys()]
    .map((g): [string, number] => [g, genrePref(g)])
    .filter(([, p]) => Math.abs(p) >= 0.25)
    .sort((a, b) => b[1] - a[1]);

  return {
    user,
    stats: {
      shelf: myBooks.length,
      liked: liked.length,
      neighbors: twins.length,
      discarded: pool.filter((n) => n.shelf && n.similarity < 0.45).length,
      candidates: candidates.size,
    },
    taste: {
      loves: topGenres.filter(([, p]) => p > 0).slice(0, 5).map(([g]) => g),
      avoids: topGenres.filter(([, p]) => p < 0).reverse().slice(0, 4).map(([g]) => g),
    },
    liked: liked.map(({ title, author, rating, cover, url }) => ({ title, author, rating, cover, url })),
    recommendations: recs,
    twins,
  };
}
