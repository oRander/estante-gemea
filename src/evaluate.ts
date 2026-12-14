// Avaliação offline ("leave-out"): esconde parte dos livros que a pessoa AMOU,
// roda cada versão do algoritmo como se ela nunca tivesse lido esses livros e
// mede quantos deles voltam nas recomendações.
//
//   acertos@K   quantos livros escondidos aparecem no top K
//   precisão@K  acertos / K
//   recall@K    acertos / quantos foram escondidos
//   MRR         1 / posição do primeiro acerto (média) — premia acertar no topo
//
// Cada "rodada" esconde um grupo diferente (validação cruzada em k partes).

import * as v1 from './recommender-v1';
import * as v2 from './recommender';
import { parseSeries } from './series';
import type { Book, Progress, RecommendOptions, Recommendation, Source } from './types';

interface Variant {
  id: string;
  name: string;
  run(s: Source, u: string, o: RecommendOptions, p: Progress): Promise<{ recommendations: Recommendation[] }>;
}

type Round = Record<string, number | string | string[] | null>;

const VARIANTS: Variant[] = [
  { id: 'popular', name: 'Linha de base: mais amados pelos gêmeos', run: (s, u, o, p) => v2.recommend(s, u, { ...o, rankBy: 'popular' }, p) },
  { id: 'v1', name: 'Algoritmo anterior (v1)', run: (s, u, o, p) => v1.recommend(s, u, o, p) },
  { id: 'v2', name: 'Algoritmo novo (v2)', run: (s, u, o, p) => v2.recommend(s, u, o, p) },
  { id: 'v2-com-centro', name: 'v2 com notas centradas', run: (s, u, o, p) => v2.recommend(s, u, { ...o, center: true }, p) },
  { id: 'v2-sem-recencia', name: 'v2 sem peso de leitura recente', run: (s, u, o, p) => v2.recommend(s, u, { ...o, recency: false }, p) },
  { id: 'v2-sem-quero-ler', name: 'v2 sem lista Quero ler', run: (s, u, o, p) => v2.recommend(s, u, { ...o, useWishlist: false }, p) },
  { id: 'v2-sem-series', name: 'v2 sem séries/limite por autor', run: (s, u, o, p) => v2.recommend(s, u, { ...o, diversity: false }, p) },
];

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

export async function evaluate(
  source: Source,
  userId: string,
  { folds = 3, K = [10, 24], seed = 7, only = null as string[] | null } = {},
  onProgress: Progress = () => {}
) {
  const variants = only ? VARIANTS.filter((v) => only.includes(v.id)) : VARIANTS;
  const shelf = await source.getBookcase(userId);
  const positives = shelf.filter((b) => b.rating >= 4);
  if (positives.length < folds * 2) throw new Error('Poucos livros com nota ≥ 4 para avaliar (precisa de pelo menos 6).');

  // embaralha (sempre do mesmo jeito) e divide em partes
  const r = rng(seed);
  const shuffled = positives.map((b): [number, Book] => [r(), b]).sort((a, b) => a[0] - b[0]).map(([, b]) => b);
  const parts = Array.from({ length: folds }, (_, i) => shuffled.filter((_, j) => j % folds === i));

  const results: Record<string, { name: string; rounds: Round[] }> = Object.fromEntries(variants.map((v) => [v.id, { name: v.name, rounds: [] }]));
  const total = folds * variants.length;
  let step = 0;

  for (let f = 0; f < folds; f++) {
    const hidden = new Map(parts[f].map((b) => [b.bookId, b]));
    const hiddenSeries = new Set(parts[f].map((b) => parseSeries(b.title)?.key).filter(Boolean));
    // fonte que "esquece" os livros escondidos só na estante da pessoa avaliada
    const masked: Source = {
      ...source,
      getBookcase: async (id, o) => {
        const list = await source.getBookcase(id, o);
        return id === userId ? list.filter((b) => !hidden.has(b.bookId)) : list;
      },
    };

    for (const v of variants) {
      const label = `Rodada ${f + 1}/${folds} · ${v.name}`;
      onProgress(label + '…', Math.round((step / total) * 100));
      let recs: Recommendation[] = [];
      let error: string | null = null;
      try {
        const out = await v.run(masked, userId, { limit: Math.max(...K) }, () => {});
        recs = out.recommendations;
      } catch (e) {
        error = (e as Error).message;
      }
      step++;
      const round: Round = { hidden: hidden.size, error };
      let firstHit = 0;
      recs.forEach((b, i) => {
        if (!firstHit && hidden.has(b.bookId)) firstHit = i + 1;
      });
      for (const k of K) {
        const top = recs.slice(0, k);
        const hits = top.filter((b) => hidden.has(b.bookId));
        // acerto "de série": recomendou outro volume de uma série escondida
        const seriesHits = top.filter((b) => !hidden.has(b.bookId) && hiddenSeries.has(parseSeries(b.title)?.key));
        round[`hits@${k}`] = hits.length;
        round[`seriesHits@${k}`] = seriesHits.length;
        round[`precision@${k}`] = hits.length / k;
        round[`recall@${k}`] = hits.length / hidden.size;
        if (k === Math.max(...K)) round.hitTitles = hits.map((b) => b.title);
      }
      round.rr = firstHit ? 1 / firstHit : 0;
      results[v.id].rounds.push(round);
    }
  }

  // médias
  const summary = variants.map((v) => {
    const rs = results[v.id].rounds.filter((x) => !x.error);
    const num = (x: Round, key: string) => Number(x[key]) || 0;
    const avg = (key: string) => (rs.length ? rs.reduce((a, x) => a + num(x, key), 0) / rs.length : 0);
    const row: Record<string, unknown> = { id: v.id, name: v.name, rounds: rs.length, errors: results[v.id].rounds.filter((x) => x.error).map((x) => x.error) };
    for (const k of K) {
      row[`hits@${k}`] = rs.reduce((a, x) => a + num(x, `hits@${k}`), 0);
      row[`seriesHits@${k}`] = rs.reduce((a, x) => a + num(x, `seriesHits@${k}`), 0);
      row[`precision@${k}`] = +avg(`precision@${k}`).toFixed(3);
      row[`recall@${k}`] = +avg(`recall@${k}`).toFixed(3);
    }
    row.mrr = +avg('rr').toFixed(3);
    row.hitTitles = [...new Set(rs.flatMap((x) => (x.hitTitles as string[]) || []))];
    return row;
  });

  onProgress('Avaliação concluída.', 100);
  return { positives: positives.length, hiddenPerRound: parts.map((p) => p.length), folds, K, summary };
}
