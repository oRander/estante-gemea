// Descobre série e número do volume a partir do título, no padrão do Skoob:
//   "A Rainha Vermelha (A Rainha Vermelha #1)"
//   "A Maldição do Titã (Percy Jackson & Os Olimpianos #03)"
//   "Why Raeliana Ended Up at the Duke's Mansion, Vol. 8 (...)"
//   "Hotaru no Yomeiri #2"

function normalize(s: unknown): string {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' e ')
    .replace(/\b(serie|saga|trilogia|duologia|colecao|livro|vol|volume)\b/g, ' ')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface Series {
  key: string;
  name: string;
  n: number;
}

/** { key, name, n } ou null. Números altos (coleções tipo "Mundos da Ficção #23") são ignorados. */
export function parseSeries(title: unknown): Series | null {
  const t = String(title || '');
  let name: string | undefined;
  let n: number | undefined;
  let m = t.match(/\(([^()]*?)\s*#\s*(\d{1,3})(?:[.,]\d+)?\s*\)\s*$/);
  if (m) {
    name = m[1];
    n = Number(m[2]);
  } else {
    m = t.match(/^(.*?)[\s,:–-]*(?:#|\bvol\.?|\bvolume)\s*(\d{1,3})\b/i);
    if (m) {
      name = m[1];
      n = Number(m[2]);
    }
  }
  if (!name || !n || n > 15) return null;
  const key = normalize(name);
  if (key.length < 2) return null;
  return { key, name: name.trim(), n };
}

export { normalize as normalizeText };
