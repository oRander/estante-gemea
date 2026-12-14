// VERSÃO ANTERIOR (v1), mantida só para comparação na avaliação (src/evaluate.js).
// Recomendação por "leitores gêmeos" (filtragem colaborativa) + ajustes de gosto.
//
// 1. Pega os livros que você avaliou bem (favoritos) e os que você avaliou mal
//    (ou marcou "não curti" aqui na plataforma).
// 2. Nos seus favoritos, encontra quem deu nota PARECIDA com a sua (candidatos a gêmeo).
// 3. Lê a estante de cada candidato e compara com a SUA estante inteira:
//    concordar soma, discordar subtrai — e amar um livro que você detestou pesa muito.
//    Quem não se parece de verdade com você é descartado.
// 4. Junta o que os gêmeos amaram e você não leu, e ajusta a pontuação por:
//    - perfil de gêneros (gêneros que você costuma avaliar bem/mal);
//    - autores que você já avaliou mal;
//    - popularidade (livro "modinha" que aparece em toda estante vale menos).

import { mapLimit } from './recommender';
import type { Agreement, Book, BookInfo, FullRecommendResult, Progress, Rater, RecommendOptions, Recommendation, Source, Twin } from './types';

interface Neighbor extends Omit<Rater, 'rating'> {
  seedWeight: number;
  agreements: Agreement[];
  loved: Set<string>;
  shelf?: Book[];
  similarity: number;
  common?: number;
  shelfSize?: number;
  weight?: number;
}

interface Candidate {
  book: Book;
  score: number;
  fans: number;
  ratingSum: number;
  because: Map<string, number>;
  fanIds: string[];
  genres: string[];
  skoobAvg?: number | null;
  genreFit?: number;
  finalScore: number;
}

// Gêneros genéricos demais para dizer algo sobre gosto
const GENERIC_GENRES = new Set(['Literatura Estrangeira', 'Literatura Brasileira', 'Ficção', 'Não-ficção', 'Nacional', 'Estrangeiro']);
const DISLIKE_MAX = 2.5; // nota até 2,5 = não gostou

export async function recommend(source: Source, userId: string, opts: RecommendOptions = {}, onProgress: Progress = () => {}): Promise<FullRecommendResult> {
  const {
    minRating = 4,
    tolerance = 0.5,
    maxSeedBooks = 12,
    maxCandidates = 40, // candidatos a gêmeo cuja estante será lida
    maxNeighbors = 30, // gêmeos usados no fim
    limit = 24,
    dislikedBooks = [], // [{ bookId, editionId, title, author }] marcados "não curti" na plataforma
  } = opts;

  // --------------------------------------------------------------------------
  onProgress('Lendo sua estante no Skoob…', 3);
  const [user, myBooks] = await Promise.all([source.getUser(userId), source.getBookcase(userId)]);
  if (!myBooks.length) throw new Error('Não encontrei livros na estante desse perfil.');

  const owned = new Set(myBooks.map((b) => b.bookId));
  const myRating = new Map<string, number>(myBooks.filter((b) => b.rating > 0).map((b) => [b.bookId, b.rating]));
  for (const d of dislikedBooks) myRating.set(d.bookId, 1); // "não curti" vale como nota 1
  const dislikedIds = new Set(dislikedBooks.map((d) => d.bookId));

  const liked = myBooks
    .filter((b) => b.rating >= minRating)
    .sort((a, b) => b.rating - a.rating)
    .slice(0, maxSeedBooks);
  if (!liked.length) {
    throw new Error(`Nenhum livro com nota ≥ ${String(minRating).replace('.', ',')} na estante. Avalie alguns livros no Skoob e tente de novo.`);
  }
  const disliked = [
    ...myBooks.filter((b) => b.rating > 0 && b.rating <= DISLIKE_MAX),
    ...dislikedBooks.map((d) => ({ ...d, rating: 1 })),
  ];

  // --------------------------------------------------------------------------
  // Passo 2: candidatos a gêmeo (deram nota parecida nos seus favoritos)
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
  // Passo 3: lê a estante de cada candidato e mede a semelhança REAL com você
  done = 0;
  let failed = 0;
  await mapLimit(pool, 3, async (n) => {
    try {
      n.shelf = await source.getBookcase(n.userId, { maxPages: 3 });
    } catch {
      failed++;
    }
    if (n.shelf) {
      let sum = 0;
      let common = 0;
      for (const b of n.shelf) {
        const mine = myRating.get(b.bookId);
        if (!mine || !b.rating) continue;
        common++;
        if (mine <= DISLIKE_MAX && b.rating >= 4) sum -= 1.5; // amou o que você detestou: péssimo sinal
        else if (mine >= 4 && b.rating <= DISLIKE_MAX) sum -= 1; // detestou o que você amou
        else sum += 1 - Math.abs(mine - b.rating) / 2; // mesma nota = +1 · 2 estrelas de diferença = 0
      }
      n.similarity = (sum + 0.5 * 3) / (common + 3); // "encolhe" para 0,5 quando há poucos livros em comum
      n.common = common;
      n.shelfSize = n.shelf.length;
    }
    onProgress(`Comparando a estante de cada leitor com a sua… (${++done}/${pool.length})`, 35 + Math.round((done / pool.length) * 40));
  });
  if (failed === pool.length) throw new Error('Não consegui ler as estantes dos outros leitores. Tente de novo em instantes.');

  const twinsAll = pool
    .filter((n): n is Neighbor & { shelf: Book[] } => Boolean(n.shelf) && n.similarity >= 0.45)
    .map((n) => Object.assign(n, { weight: n.seedWeight * n.similarity ** 2 }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, maxNeighbors);
  if (!twinsAll.length) throw new Error('Os leitores encontrados não se parecem o bastante com você. Tente aceitar uma diferença de nota maior em “Opções”.');

  // --------------------------------------------------------------------------
  // Passo 4: o que os gêmeos amaram
  const candidates = new Map<string, Candidate>();
  for (const n of twinsAll) {
    for (const b of n.shelf) {
      if (owned.has(b.bookId) || dislikedIds.has(b.bookId) || b.rating < minRating) continue;
      n.loved.add(b.bookId);
      const c: Candidate = candidates.get(b.bookId) || { book: b, score: 0, fans: 0, ratingSum: 0, because: new Map(), fanIds: [], genres: [], finalScore: 0 };
      c.score += (n.weight * (b.rating - 3)) / 2; // 4★ → 0,5 · 5★ → 1
      c.fans += 1;
      c.ratingSum += b.rating;
      c.fanIds.push(n.userId);
      n.agreements.forEach((a) => c.because.set(a.title, (c.because.get(a.title) || 0) + 1));
      candidates.set(b.bookId, c);
    }
  }
  const minFans = twinsAll.length >= 5 ? 2 : 1;
  let ranked = [...candidates.values()].filter((c) => c.fans >= minFans).sort((a, b) => b.score - a.score).slice(0, limit * 2 + 10);

  // --------------------------------------------------------------------------
  // Passo 5: perfil de gêneros + autores + popularidade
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
    for (const g of info.get(b.bookId)?.genres || []) {
      if (GENERIC_GENRES.has(g)) continue;
      const s = genreStats.get(g) || { sum: 0, n: 0 };
      s.sum += (b.rating - 3) / 2; // 5★ → +1 · 1★ → −1
      s.n++;
      genreStats.set(g, s);
    }
  }
  const genrePref = (g: string): number => {
    const s = genreStats.get(g);
    return s ? s.sum / (s.n + 1) : 0; // −1 (evita) … +1 (ama)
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
    // gênero: −1 → ×0,35 · 0 → ×1 · +1 → ×1,4
    let factor = c.genreFit >= 0 ? 1 + 0.4 * c.genreFit : 1 + 0.65 * c.genreFit;
    if (badAuthors.has(normAuthor(c.book.author))) factor *= 0.3;
    // "modinha": muito mais lido que a mediana dos candidatos perde um pouco
    const readers = bi.readers || medianReaders;
    factor *= 1 / (1 + 0.35 * Math.max(0, Math.log10(readers / medianReaders)));
    c.finalScore = c.score * factor;
  }
  ranked = ranked.sort((a, b) => b.finalScore - a.finalScore).slice(0, limit);

  const recs: Recommendation[] = ranked.map((c, _i, arr) => ({
    ...c.book,
    score: +c.finalScore.toFixed(2),
    match: Math.max(55, Math.round(99 * Math.sqrt(c.finalScore / arr[0].finalScore))),
    fans: c.fans,
    avgRating: +(c.ratingSum / c.fans).toFixed(1),
    skoobAvg: c.skoobAvg,
    genres: c.genres.slice(0, 3),
    because: [...c.because].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([title]) => title),
    fanIds: c.fanIds,
  }));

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

function normAuthor(a: string): string {
  return String(a || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z ]/g, '').trim();
}
