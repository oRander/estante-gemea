// Testa as rotas do servidor em modo demo (sem acessar o Skoob).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

process.env.SKOOB_DEMO = '1';
// importado depois de ligar o modo demo (o servidor lê a variável ao carregar)
const { app } = require('../src/server') as typeof import('../src/server');

let server: Server;
let base = '';
before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

/** Lê a resposta NDJSON de /api/recommend e devolve o último evento. */
async function lastEvent(res: globalThis.Response) {
  const lines = (await res.text()).split('\n').filter((l) => l.trim());
  return JSON.parse(lines[lines.length - 1]);
}

test('healthz e cabeçalhos de segurança', async () => {
  const res = await fetch(base + '/healthz');
  assert.equal(res.status, 200);
  assert.match(await res.text(), /^ok /);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.match(res.headers.get('content-security-policy') || '', /script-src 'self'/);
});

test('exemplo sem login traz recomendações sem links para o Skoob', async () => {
  const res = await fetch(base + '/api/exemplo');
  assert.equal(res.status, 200);
  const { result } = await res.json();
  assert.equal(result.user.id, 'exemplo');
  assert.ok(result.recommendations.length > 0);
  for (const b of result.recommendations) assert.equal(b.url, null);
  for (const t of result.twins) assert.equal(t.url, null);
});

test('recomendação sem login pede para entrar', async () => {
  const res = await fetch(base + '/api/recommend', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const ev = await lastEvent(res);
  assert.equal(ev.event, 'fail');
  assert.equal(ev.code, 'auth');
});

test('logado: recomenda e, depois de 12 buscas na hora, responde 429 com mensagem', async () => {
  const login = await fetch(base + '/api/auth/password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'demo@exemplo.com', password: 'qualquer' }),
  });
  assert.equal(login.status, 200);
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  assert.match(cookie, /^eg_s=/);

  const ask = () =>
    fetch(base + '/api/recommend', { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: '{}' });
  const first = await lastEvent(await ask());
  assert.equal(first.event, 'done');
  assert.ok(first.result.recommendations.length > 0);

  for (let i = 2; i <= 12; i++) await (await ask()).text();
  const blocked = await ask();
  assert.equal(blocked.status, 429);
  assert.match((await blocked.json()).error, /Muitas buscas/);
});
