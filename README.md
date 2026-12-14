# Estante Gêmea

Plataforma web que lê seu perfil do Skoob e recomenda livros a partir dos seus **leitores gêmeos**:
pessoas que deram as mesmas notas que você aos livros que você mais amou.

**No ar:** https://estante-gemea.onrender.com · o botão **Ver um exemplo** mostra o site funcionando
com uma estante fictícia, sem precisar entrar com a conta do Skoob.

![Recomendações do exemplo com estante fictícia](docs/exemplo.jpg)

> **Status (dez/2026):** o Skoob passou a proteger o site e a API com uma checagem anti-robô (Cloudflare),
> que recusa acessos que não vêm de um navegador. Com isso, **entrar com a conta do Skoob está indisponível**
> no site publicado: o servidor detecta o bloqueio, avisa na página inicial e explica na tela de login, em vez
> de dizer que a conta não existe. Todo o resto pode ser visto de dois jeitos:
>
> - **no ar:** botão **Ver um exemplo** (estante fictícia, sem login);
> - **no computador:** `npm install && npm run demo`, que roda o site inteiro, com login e recomendações,
>   usando dados fictícios e sem falar com o Skoob (qualquer e-mail e senha entram).
>
> O bloqueio não é contornado de propósito: com uma API oficial do Skoob, o login volta a funcionar
> trocando só `src/skoob.ts`.

**Stack:** Node.js + TypeScript + Express no servidor, HTML/CSS/JavaScript sem framework no navegador,
testes com `node:test`, CI no GitHub Actions e deploy no Render.

## Como funciona a recomendação

1. Pega seus favoritos (nota ≥ 4) e os livros que você avaliou mal (≤ 2,5) ou marcou “Não curti”.
2. Nas resenhas dos seus favoritos, encontra quem deu **nota parecida** com a sua (candidatos a gêmeo).
3. Lê a estante de cada candidato e compara com a **sua estante inteira**: concordar soma, discordar
   subtrai, e amar um livro que você detestou pesa muito. Quem fica abaixo de 45% de semelhança é descartado.
4. Junta o que os gêmeos amaram e você não leu, e ajusta a pontuação por:
   - **gêneros** que você costuma avaliar bem ou mal;
   - **autores** que você já avaliou mal;
   - **popularidade**: livro “modinha” vale um pouco menos.
5. O botão **Não curti** tira o livro da lista e ensina o algoritmo (fica salvo no navegador).
6. O botão **Já li** é para livros lidos fora do Skoob: só tira o livro (e conta o volume como lido, se for
   de uma série), sem mudar o seu gosto.

Na lista dá para **filtrar por gênero** e **copiar a lista** como texto para mandar a alguém.
O site segue o **modo escuro** do sistema, e o botão no topo troca a cor entre **azul** e **verde**.

## Avaliação do algoritmo

`POST /api/avaliar` (só para quem está logado, sobre a própria estante) faz uma avaliação offline:
esconde parte dos livros que a pessoa avaliou com 4 ou mais, roda cada versão como se ela não tivesse
lido esses livros e mede quantos voltam nas recomendações (validação cruzada em 3 partes).

Resultado numa estante real (46 favoritos, ~15 escondidos por rodada, dez/2026):

| Versão | Acertos top 10 | Acertos top 24 | Recall@24 | MRR |
|---|---|---|---|---|
| Linha de base (mais amados pelos gêmeos) | 3 | 4 | 8,6% | 0,144 |
| v1 (`src/recommender-v1.js`) | 2 | 5 | 10,7% | 0,161 |
| v2 com notas centradas na média | 0 | 1 | 2,1% | 0,021 |
| v2 com peso de leitura recente | 1 | 3 | 6,4% | 0,086 |
| **v2 (padrão atual)** | 1 | 4 | 8,6% | 0,146 |

Conclusões:
- **Notas centradas na média pioraram muito**: no Skoob a maioria dá notas altas, então 4 e 4,5 viram
  "abaixo da média" e quase tudo é descartado. Ficou desligado (`center: false`).
- **Peso de leitura recente** piorou um pouco; também desligado (`recency: false`).
- **Séries, limite por autor e lista Quero ler** não mudaram os acertos, e deixam a lista mais útil
  (sem 5 volumes da mesma série, sem recomendar o #3 antes do #1). Note que agrupar séries limita
  os acertos por desenho: só um volume de cada série pode aparecer.
- É **uma única estante** e diferenças de 1–2 acertos estão dentro do ruído: v1 e v2 estão empatados.
  Para conclusões firmes, seria preciso avaliar com várias pessoas.

## Rodar no computador

Requer Node.js 20+.

```bash
npm install        # também compila o TypeScript (src/ -> dist/)
npm start          # usa o Skoob de verdade -> http://localhost:3000
npm run demo       # dados fictícios; qualquer e-mail/senha entra
npm test           # compila e roda os testes (algoritmo, séries e rotas do servidor)
npm run typecheck  # só confere os tipos
```

No GitHub, `.github/workflows/testes.yml` roda os testes a cada push e
`.github/workflows/manter-acordado.yml` visita `/healthz` a cada 10 min para o Render não “dormir”.

Variáveis de ambiente (opcionais):

| Variável | Para quê |
|---|---|
| `PORT` | porta (padrão 3000) |
| `SESSION_SECRET` | chave que criptografa as sessões; sem ela, reiniciar o servidor desloga todos |
| `MAX_CONCURRENT_JOBS` | quantas buscas rodam ao mesmo tempo (padrão 2); as outras entram na fila |
| `CACHE_MAX` | quantas respostas do Skoob ficam em cache (padrão 4000) |

## Publicar de graça no Render

1. Crie um repositório no GitHub e envie este projeto (`git push`).
2. Em [render.com](https://render.com), crie uma conta (pode entrar com o GitHub).
3. **New + → Blueprint** → escolha o repositório. O Render lê o `render.yaml`, cria o serviço no
   plano gratuito e gera o `SESSION_SECRET` sozinho.
4. Em poucos minutos o site fica no ar em `https://estante-gemea.onrender.com` (ou parecido), com HTTPS.

No plano gratuito o site “dorme” após ~15 min sem acesso; a primeira visita depois disso leva
~30 a 60 s para acordar. O workflow `manter-acordado.yml` evita isso (um serviço ligado o mês todo usa
~744 das 750 h grátis do Render). O GitHub pausa agendamentos em repositórios sem commits há 60 dias:
se o site voltar a dormir, reative o workflow na aba Actions. As sessões continuam valendo (ficam no
cookie criptografado).

## Login e privacidade

- **E-mail e senha:** a senha vai direto para o Skoob e não é guardada.
- **Link por e-mail** (para quem entra no Skoob com Facebook/Google/Apple): o Skoob envia um link; a
  pessoa copia o endereço e cola na plataforma. Links de rastreamento de e-mail são seguidos sem
  abrir a página final, para não “gastar” o código.
- A chave de acesso do Skoob fica num **cookie httpOnly criptografado** (AES-256-GCM), válido por até 7 dias.
- **Nada é guardado em banco de dados.** “Não curti” e a última lista ficam no navegador da pessoa.
- Há limite de tentativas por IP (login e buscas), cabeçalhos de segurança e página `/privacidade.html`.

## API do Skoob usada

Não há API pública documentada; o projeto usa os endereços que o próprio site usa
(base `https://prd-api.skoob.com.br/api`, mapeados em dez/2026). Se o Skoob mudar algo, ajuste `src/skoob.js`.

| Rota | Login? | Uso |
|---|---|---|
| `GET /v1/user/check-email?email=E` | não | confere se a conta existe |
| `POST /v1/user/signin-by-password` | não | e-mail + senha → token |
| `POST /v2/user/request-token` | não | Skoob envia link de acesso por e-mail |
| `POST /v2/user/signin` | não | código do link → token |
| `GET /v1/user/profile` | sim | quem está logado |
| `GET /v1/user/profile?user_id=ID` | não | dados de um perfil |
| `GET /v1/bookshelf?user_id=ID&limit=100&page=N` | **sim** | estante + nota de cada livro |
| `GET /v1/book/EDITION_ID/reviews?filter_type=most_liked\|recents&page=N&limit=20` | não | quem resenhou e a nota |
| `GET /v1/book/EDITION_ID` | não | gêneros, média e nº de leitores |

Uma busca completa faz ~300 requisições (com cache de 1 h, até 3 simultâneas e pausas entre elas)
e leva de 2 a 3 minutos.

> **Atenção:** é uma API não oficial. Usar em larga escala pode violar os termos de uso do Skoob ou
> fazer o servidor ser bloqueado. Para uso pessoal e com amigos, o risco é bem menor.

## Estrutura

```
src/server.ts          servidor Express: login, sessões, fila, /api/recommend (progresso em NDJSON), /api/exemplo
src/skoob.ts           cliente da API do Skoob (login, estante, resenhas, gêneros)
src/recommender.ts     algoritmo de recomendação (v2)
src/recommender-v1.ts  versão anterior, mantida para a avaliação comparar
src/evaluate.ts        avaliação offline das versões
src/series.ts          reconhece série e volume pelo título
src/demo.ts            dados fictícios (npm run demo, exemplo sem login, testes)
src/types.ts           tipos compartilhados
test/                  testes (node:test)
public/                site (index.html, style.css, app.js, tema.js, privacidade.html)
server.js              ponto de entrada: sobe o servidor compilado em dist/
render.yaml            configuração de deploy no Render
```
