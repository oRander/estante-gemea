const test = require('node:test');
const assert = require('node:assert/strict');
const { parseSeries } = require('../src/series');

test('série no padrão do Skoob: "Título (Série #N)"', () => {
  assert.deepEqual(parseSeries('A Rainha Vermelha (A Rainha Vermelha #1)'), { key: 'a rainha vermelha', name: 'A Rainha Vermelha', n: 1 });
  const s = parseSeries('A Maldição do Titã (Percy Jackson & Os Olimpianos #03)');
  assert.equal(s.n, 3);
  assert.equal(s.key, 'percy jackson e os olimpianos');
});

test('volume no próprio título', () => {
  assert.equal(parseSeries("Why Raeliana Ended Up at the Duke's Mansion, Vol. 8").n, 8);
  assert.equal(parseSeries('Hotaru no Yomeiri #2').n, 2);
});

test('volumes da mesma série têm a mesma chave, com ou sem acento', () => {
  assert.equal(parseSeries('Livro A (Crônicas de Gelo #1)').key, parseSeries('Livro B (Cronicas de Gelo #2)').key);
});

test('não é série', () => {
  assert.equal(parseSeries('Dom Casmurro'), null);
  assert.equal(parseSeries('1984'), null);
  assert.equal(parseSeries('Mundos da Ficção (Coleção #23)'), null); // número alto = coleção
});
