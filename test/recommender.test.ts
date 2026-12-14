// Roda o algoritmo inteiro com os dados fictícios de src/demo.js (sem acessar o Skoob).
import test from 'node:test';
import assert from 'node:assert/strict';
import { recommend } from '../src/recommender';
import demo from '../src/demo';
import type { Book } from '../src/types';

const USER = '2';

test('recomenda livros que a pessoa ainda não leu', async () => {
  const shelf = await demo.getBookcase(USER);
  const owned = new Set(shelf.map((b) => b.bookId));
  const r = await recommend(demo, USER);
  assert.ok(r.recommendations.length > 0, 'deveria haver recomendações');
  assert.ok(r.twins.length > 0, 'deveria haver gêmeos');
  for (const b of r.recommendations) assert.ok(!owned.has(b.bookId), `${b.title} já está na estante`);
  for (const b of r.recommendations) assert.ok(b.match! >= 55 && b.match! <= 99);
});

test('"Não curti" e "Já li" tiram o livro da lista', async () => {
  const first = await recommend(demo, USER);
  const [a, b] = first.recommendations;
  assert.ok(a && b, 'precisa de pelo menos 2 recomendações para o teste');
  const again = await recommend(demo, USER, {
    dislikedBooks: [{ bookId: a.bookId, editionId: a.editionId, title: a.title, author: a.author }],
    readBooks: [{ bookId: b.bookId, editionId: b.editionId, title: b.title, author: b.author }],
  });
  const ids = again.recommendations.map((x) => x.bookId);
  assert.ok(!ids.includes(a.bookId), 'livro marcado "Não curti" voltou');
  assert.ok(!ids.includes(b.bookId), 'livro marcado "Já li" voltou');
});

test('sem favoritos, explica o que fazer', async () => {
  const book: Book = { bookId: '1', editionId: '1', title: 'Dom Casmurro', author: 'Machado de Assis', rating: 2, cover: null, url: null };
  const empty = { ...demo, getBookcase: async () => [book] };
  await assert.rejects(recommend(empty, USER), /Nenhum livro com nota/);
});
