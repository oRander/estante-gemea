// Roda o algoritmo inteiro com os dados fictícios de src/demo.js (sem acessar o Skoob).
const test = require('node:test');
const assert = require('node:assert/strict');
const { recommend } = require('../src/recommender');
const demo = require('../src/demo');

const USER = '2';

test('recomenda livros que a pessoa ainda não leu', async () => {
  const shelf = await demo.getBookcase(USER);
  const owned = new Set(shelf.map((b) => b.bookId));
  const r = await recommend(demo, USER);
  assert.ok(r.recommendations.length > 0, 'deveria haver recomendações');
  assert.ok(r.twins.length > 0, 'deveria haver gêmeos');
  for (const b of r.recommendations) assert.ok(!owned.has(b.bookId), `${b.title} já está na estante`);
  for (const b of r.recommendations) assert.ok(b.match >= 55 && b.match <= 99);
});

test('"Não curti" e "Já li" tiram o livro da lista', async () => {
  const first = await recommend(demo, USER);
  const [a, b] = first.recommendations;
  assert.ok(a && b, 'precisa de pelo menos 2 recomendações para o teste');
  const again = await recommend(demo, USER, {
    dislikedBooks: [{ bookId: a.bookId, editionId: a.bookId, title: a.title, author: a.author }],
    readBooks: [{ bookId: b.bookId, editionId: b.bookId, title: b.title, author: b.author }],
  });
  const ids = again.recommendations.map((x) => x.bookId);
  assert.ok(!ids.includes(a.bookId), 'livro marcado "Não curti" voltou');
  assert.ok(!ids.includes(b.bookId), 'livro marcado "Já li" voltou');
});

test('sem favoritos, explica o que fazer', async () => {
  const empty = { ...demo, getBookcase: async () => [{ bookId: '1', title: 'Dom Casmurro', author: 'Machado de Assis', rating: 2 }] };
  await assert.rejects(recommend(empty, USER), /Nenhum livro com nota/);
});
