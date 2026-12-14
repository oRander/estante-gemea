// Tipos compartilhados entre o cliente do Skoob, os dados de exemplo e o algoritmo.

/** Status de um livro na estante do Skoob. */
export type ShelfStatus = 'read' | 'reading' | 'rereading' | 'want_to_read' | 'abandoned' | '';

/** Livro como vem da estante de alguém. */
export interface Book {
  bookId: string;
  editionId: string;
  title: string;
  author: string;
  cover: string | null;
  url: string | null;
  rating: number;
  status?: ShelfStatus;
  finishedAt?: string | null;
}

/** Livro marcado no navegador ("Não curti" ou "Já li"). */
export interface MarkedBook {
  bookId: string;
  editionId: string;
  title: string;
  author: string;
}

/** Quem resenhou um livro, com a nota que deu. */
export interface Rater {
  userId: string;
  rating: number;
  name: string;
  username: string;
  avatar: string | null;
  url: string | null;
}

export interface BookInfo {
  genres: string[];
  avgRating: number | null;
  readers: number;
}

export interface SkoobUser {
  id: string;
  name: string;
  username?: string;
  avatar: string | null;
  books?: number;
  pagesRead?: number;
}

/** De onde vêm os dados: o Skoob de verdade (src/skoob.ts) ou o exemplo (src/demo.ts). */
export interface Source {
  getUser(userId: string): Promise<SkoobUser>;
  getBookcase(userId: string, opts?: { maxPages?: number }): Promise<Book[]>;
  getBookInfo(book: Pick<Book, 'bookId' | 'editionId'>): Promise<BookInfo>;
  getBookRaters(book: Pick<Book, 'bookId' | 'editionId'>): Promise<Rater[]>;
}

export type Progress = (message: string, pct: number) => void;

export interface RecommendOptions {
  minRating?: number;
  tolerance?: number;
  maxSeedBooks?: number;
  maxCandidates?: number;
  maxNeighbors?: number;
  limit?: number;
  dislikedBooks?: MarkedBook[];
  readBooks?: MarkedBook[];
  rankBy?: 'twins' | 'popular';
  center?: boolean;
  recency?: boolean;
  useWishlist?: boolean;
  diversity?: boolean;
}

export interface Recommendation extends Omit<Book, 'rating' | 'status' | 'finishedAt'> {
  score?: number;
  match?: number;
  fans: number;
  avgRating?: number | null;
  skoobAvg?: number | null;
  genres?: string[];
  because?: string[];
  fanIds?: string[];
  onWishlist?: boolean;
  seriesNote?: string | null;
}

export interface Agreement {
  title: string;
  theirs: number;
  mine: number;
}

export interface Twin {
  id: string;
  name: string;
  username: string;
  avatar: string | null;
  url: string | null;
  agreements: Agreement[];
  similarity: number;
  common: number;
  shelfSize: number;
  lovedRecs: string[];
}

export interface RecommendResult {
  user: SkoobUser;
  stats?: { shelf: number; liked: number; neighbors: number; discarded: number; candidates: number };
  taste?: { loves: string[]; avoids: string[] };
  liked?: Pick<Book, 'title' | 'author' | 'rating' | 'cover' | 'url'>[];
  recommendations: Recommendation[];
  twins?: Twin[];
}

/** Resultado completo (o que o site recebe); a linha de base da avaliação devolve só parte. */
export type FullRecommendResult = Required<RecommendResult>;
