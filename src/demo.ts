// Fonte de dados FALSA, para testar a plataforma sem acessar o Skoob.
// Usada por SKOOB_DEMO=1 (npm run demo), pelo exemplo sem login (/api/exemplo) e pelos testes.
// Mesma interface de ./skoob.ts.

import type { Book, BookInfo, Rater, SkoobUser, Source } from './types';

const catalog: Omit<Book, 'rating'>[] = [
  ['1', 'Dom Casmurro', 'Machado de Assis'],
  ['2', 'Memórias Póstumas de Brás Cubas', 'Machado de Assis'],
  ['3', 'Grande Sertão: Veredas', 'Guimarães Rosa'],
  ['4', 'A Hora da Estrela', 'Clarice Lispector'],
  ['5', 'Vidas Secas', 'Graciliano Ramos'],
  ['6', 'Capitães da Areia', 'Jorge Amado'],
  ['7', 'O Cortiço', 'Aluísio Azevedo'],
  ['8', 'Torto Arado', 'Itamar Vieira Junior'],
  ['9', 'Duna', 'Frank Herbert'],
  ['10', 'Fundação', 'Isaac Asimov'],
  ['11', '1984', 'George Orwell'],
  ['12', 'Admirável Mundo Novo', 'Aldous Huxley'],
  ['13', 'O Senhor dos Anéis', 'J.R.R. Tolkien'],
  ['14', 'Cem Anos de Solidão', 'Gabriel García Márquez'],
  ['15', 'Ensaio Sobre a Cegueira', 'José Saramago'],
  ['16', 'A Paixão Segundo G.H.', 'Clarice Lispector'],
  ['17', 'São Bernardo', 'Graciliano Ramos'],
  ['18', 'Neuromancer', 'William Gibson'],
  ['19', 'Fahrenheit 451', 'Ray Bradbury'],
  ['20', 'O Hobbit', 'J.R.R. Tolkien'],
].map(([bookId, title, author]) => ({
  bookId,
  editionId: bookId,
  title,
  author,
  cover: null,
  url: `https://www.skoob.com.br/livro/${bookId}`,
}));

const isBrazilian = (bookId: string) => Number(bookId) <= 8 || ['16', '17'].includes(bookId);

/** Gerador de números "aleatórios" sempre igual para a mesma semente. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

// 60 leitores com "gostos": clássicos BR ou ficção científica/fantasia
const shelves = new Map<string, Book[]>();
for (let u = 1; u <= 60; u++) {
  const r = rng(u * 97);
  const likesBR = u % 2 === 0;
  const shelf: Book[] = [];
  for (const b of catalog) {
    if (r() < 0.45) continue;
    const base = isBrazilian(b.bookId) === likesBR ? 4 : 2;
    const rating = Math.max(1, Math.min(5, base + Math.round(r() * 2 - 0.5)));
    shelf.push({ ...b, rating });
  }
  shelves.set(String(u), shelf);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const demo: Source & { parseUserId(s: unknown): string | null } = {
  parseUserId: (s) => (String(s).match(/(\d+)/) || [])[1] || null,
  async getUser(id): Promise<SkoobUser> {
    return { id, name: `Leitor demo #${id}`, avatar: null };
  },
  async getBookcase(id): Promise<Book[]> {
    await sleep(60);
    const shelf = shelves.get(String(id));
    if (!shelf) throw new Error('Perfil demo inexistente — use um ID de 1 a 60.');
    return shelf;
  },
  async getBookInfo({ bookId }): Promise<BookInfo> {
    return {
      genres: isBrazilian(bookId) ? ['Clássico', 'Drama'] : ['Ficção Científica', 'Fantasia'],
      avgRating: 4,
      readers: 1000 * Number(bookId),
    };
  },
  async getBookRaters({ bookId }): Promise<Rater[]> {
    await sleep(60);
    const out: Rater[] = [];
    for (const [userId, shelf] of shelves) {
      const b = shelf.find((x) => x.bookId === bookId);
      if (b) out.push({ userId, rating: b.rating, name: `Leitor demo #${userId}`, username: `@demo${userId}`, avatar: null, url: '#' });
    }
    return out;
  },
};

export default demo;
