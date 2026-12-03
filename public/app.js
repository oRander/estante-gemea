const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const starStr = (n) => '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n));
const br = (n) => String(n).replace('.', ',');
const firstName = (n) => String(n || '').trim().split(/\s+/)[0].replace(/^./, (c) => c.toUpperCase());

async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Algo deu errado. Tente de novo.');
  return data;
}

// ================= sessão =================
let me = null;
let disliked = [];

function setUser(user) {
  me = user;
  $('#landing').hidden = Boolean(user);
  $('#app').hidden = !user;
  $('#navLogin').hidden = Boolean(user);
  $('#navMe').hidden = !user;
  if (!user) return;
  $('#navName').textContent = firstName(user.name);
  $('#sideName').textContent = user.name;
  $('#sideUser').textContent = [user.username, user.books ? `${user.books} livros` : ''].filter(Boolean).join(' · ');
  for (const img of [$('#navAvatar'), $('#sideAvatar')]) {
    img.hidden = !user.avatar;
    if (user.avatar) img.src = user.avatar;
  }
  loadDisliked();
  restoreLastResult();
  window.scrollTo({ top: 0 });
}

api('/api/me').then((d) => setUser(d.user)).catch(() => setUser(null));

$('#logout').addEventListener('click', async () => {
  await api('/api/auth/logout', {}).catch(() => {});
  $('#result').hidden = true;
  current = null;
  setUser(null);
});

// ================= login =================
const modal = $('#loginModal');
let loginEmail = '';

function openLogin() {
  showStep('email');
  modal.hidden = false;
  setTimeout(() => $('[data-step="email"] input').focus(), 50);
}
function closeLogin() { modal.hidden = true; }
function showStep(step) {
  $$('.step', modal).forEach((f) => (f.hidden = f.dataset.step !== step));
  $$('[data-email]', modal).forEach((el) => (el.textContent = loginEmail));
  loginError('');
  const input = $(`[data-step="${step}"] input`, modal);
  if (input && step !== 'email') setTimeout(() => input.focus(), 50);
}
function loginError(msg) {
  $('#loginError').textContent = msg;
  $('#loginError').hidden = !msg;
}
async function busy(form, fn) {
  const btn = $('button[type=submit]', form);
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Aguarde…';
  loginError('');
  try { await fn(); } catch (e) { loginError(e.message); } finally { btn.disabled = false; btn.textContent = label; }
}

$$('[data-open-login]').forEach((b) => b.addEventListener('click', openLogin));
$$('[data-close]', modal).forEach((b) => b.addEventListener('click', closeLogin));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) closeLogin(); });
$$('[data-goto]', modal).forEach((b) => b.addEventListener('click', () => showStep(b.dataset.goto)));

$('[data-step="email"]').addEventListener('submit', (e) => {
  e.preventDefault();
  busy(e.target, async () => {
    loginEmail = e.target.email.value.trim();
    const { exists } = await api('/api/auth/check-email', { email: loginEmail });
    if (!exists) throw new Error('Não achamos uma conta no Skoob com esse e-mail. Confira se digitou certo. Se você entra pelo Facebook, use o e-mail da sua conta do Facebook.');
    showStep('method');
  });
});

$('[data-step="password"]').addEventListener('submit', (e) => {
  e.preventDefault();
  busy(e.target, async () => {
    const { user } = await api('/api/auth/password', { email: loginEmail, password: e.target.password.value });
    e.target.password.value = '';
    closeLogin();
    setUser(user);
  });
});

$$('[data-send-link]', modal).forEach((b) =>
  b.addEventListener('click', async () => {
    b.disabled = true;
    b.classList.add('sending');
    loginError('');
    try {
      await api('/api/auth/email-link', { email: loginEmail });
      showStep('link');
    } catch (err) {
      // mesmo sem novo envio, deixa colar um link que já chegou antes
      if (/limite/i.test(err.message)) showStep('link');
      loginError(err.message);
    } finally {
      b.disabled = false;
      b.classList.remove('sending');
    }
  })
);

// abas computador / celular (abre na certa conforme o aparelho)
function showTab(name) {
  $$('.tab', modal).forEach((t) => t.classList.toggle('on', t.dataset.tab === name));
  $$('[data-pane]', modal).forEach((p) => (p.hidden = p.dataset.pane !== name));
}
$$('.tab', modal).forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));
if (matchMedia('(pointer: coarse)').matches) showTab('cel');

// Confere o que foi colado antes de mandar, com uma explicação para cada engano comum
function linkProblem(s) {
  s = s.trim();
  if (!s) return 'Cole o link que o Skoob mandou por e-mail.';
  if (/^[^\s@]+@[^\s@]+$/.test(s)) return 'Isso é um e-mail. Aqui vai o link do botão de entrar que está dentro do e-mail do Skoob.';
  if (/skoob\.com\.br\/(pt\/)?(profile|usuario|user)\//i.test(s)) {
    return 'Esse é o link de um perfil do Skoob, não o link de acesso. Abra o e-mail que o Skoob mandou e copie o link do botão de entrar.';
  }
  if (/^(https?:\/\/)?(www\.)?skoob\.com\.br\/?(pt|en|es)?\/?(login|auth)?\/?$/i.test(s)) {
    return 'Esse é o endereço do site do Skoob: parece que o botão do e-mail foi clicado, e isso gasta o link. Peça um novo link e, dessa vez, copie o endereço do botão sem clicar nele.';
  }
  return '';
}

async function submitLink(form) {
  const value = form.link.value;
  const problem = linkProblem(value);
  if (problem) return loginError(problem);
  await busy(form, async () => {
    const { user } = await api('/api/auth/email-token', { link: value });
    form.link.value = '';
    closeLogin();
    setUser(user);
  });
}

const linkForm = $('[data-step="link"]');
linkForm.addEventListener('submit', (e) => {
  e.preventDefault();
  submitLink(e.target);
});
// colou um link que parece certo? entra sozinho
linkForm.link.addEventListener('paste', () => setTimeout(() => {
  if (/^https?:\/\//i.test(linkForm.link.value.trim()) && !linkProblem(linkForm.link.value)) submitLink(linkForm);
}, 50));

$('#pasteBtn').addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    linkForm.link.value = text.trim();
    if (text.trim()) submitLink(linkForm);
  } catch {
    linkForm.link.focus();
    loginError('Não consegui ler a área de transferência. Toque e segure no campo e escolha “Colar”.');
  }
});

// ================= recomendação =================
let controller;
$('#recForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  controller?.abort();
  controller = new AbortController();

  $('#error').hidden = true;
  setProgress('Começando…', 1);
  $('#progress').hidden = false;
  const btn = $('#recBtn');
  btn.disabled = true;
  btn.textContent = 'Analisando…';

  try {
    const res = await fetch('/api/recommend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profile: $('#profile').value.trim() || undefined,
        minRating: $('#minRating').value,
        tolerance: $('#tolerance').value,
        disliked,
      }),
      signal: controller.signal,
    });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) handle(JSON.parse(line));
      }
    }
  } catch (err) {
    if (err.name !== 'AbortError') showError('Não consegui falar com o servidor. Ele está rodando?');
  } finally {
    $('#progress').hidden = true;
    btn.disabled = false;
    btn.textContent = 'Gerar de novo';
  }
});

function handle(msg) {
  if (msg.event === 'progress') setProgress(msg.message, msg.pct);
  else if (msg.event === 'fail') {
    showError(msg.message);
    if (msg.code === 'auth') {
      api('/api/auth/logout', {}).catch(() => {});
      setUser(null);
      openLogin();
      loginError(msg.message);
    }
  } else if (msg.event === 'done') {
    if (msg.result.user?.id === me?.id) store.set('last', { at: Date.now(), result: msg.result });
    render(msg.result);
  }
}

function setProgress(text, pct) {
  $('#progressText').textContent = text;
  if (pct == null) return;
  $('#progressPct').textContent = pct + '%';
  $('#progressBar').style.width = pct + '%';
}

function showError(msg) {
  $('#error').textContent = msg;
  $('#error').hidden = false;
}

// ================= render =================
const palette = ['#0372c6', '#00823b', '#536471', '#1d9bf0', '#7c410b', '#520013'];
const colorFor = (s) => palette[[...String(s)].reduce((a, c) => a + c.charCodeAt(0), 0) % palette.length];

function cover(b) {
  if (b.cover) return `<img class="cv" src="${esc(b.cover)}" alt="Capa de ${esc(b.title)}" loading="lazy" referrerpolicy="no-referrer">`;
  return `<div class="cv ph" style="background:${colorFor(b.title)}">${esc(b.title)}</div>`;
}
function avatar(p) {
  if (p?.avatar) return `<img class="av" src="${esc(p.avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
  return `<span class="av" style="background:${colorFor(p?.name || '?')}">${esc((p?.name || '?').trim().charAt(0).toUpperCase())}</span>`;
}

let current = null; // último resultado
let showAllTwins = false;

function render(data, { scroll = true } = {}) {
  current = data;
  const s = data.stats;
  const isMe = data.user.id === me?.id;
  $('#subtitle').textContent = isMe
    ? `Com base nos ${s.liked} livros que você mais amou e em ${s.neighbors} leitores gêmeos.`
    : `Recomendações para ${data.user.name}.`;

  $('#stats').innerHTML = [
    ['Livros na estante', s.shelf],
    ['Favoritos analisados', s.liked],
    ['Leitores gêmeos', s.neighbors],
    ['Falsos gêmeos descartados', s.discarded],
  ].map(([l, n]) => `<div class="box"><small>${l}</small><b>${n}</b></div>`).join('');

  const t = data.taste || { loves: [], avoids: [] };
  $('#sec-taste').innerHTML = (t.loves.length || t.avoids.length)
    ? `${t.loves.length ? `<span>♥ Você curte: <b>${t.loves.map(esc).join(', ')}</b></span>` : ''}
       ${t.loves.length && t.avoids.length ? '<span class="sep">|</span>' : ''}
       ${t.avoids.length ? `<span>✕ Costuma não curtir: <b>${t.avoids.map(esc).join(', ')}</b></span>` : ''}`
    : '<span>Ainda estamos aprendendo seu gosto por gênero. Use “Não curti” para ajudar.</span>';
  $('#sec-taste').hidden = false;

  $('#liked').innerHTML = data.liked.map((b) => `
    <a href="${esc(b.url || '#')}" target="_blank" rel="noopener" title="${esc(b.title)}">
      ${cover(b)}<small>${esc(b.title)}</small><span class="stars">${starStr(b.rating)}</span>
    </a>`).join('');

  showAllTwins = false;
  renderRecs();
  renderTwins();
  $('#cntTwins').textContent = data.twins.length;
  $('#twinsCount').textContent = `(${data.twins.length})`;
  $('#result').hidden = false;
  if (scroll) $('#sec-recs').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderRecs() {
  const byId = new Map(current.twins.map((t) => [t.id, t]));
  const hidden = new Set(disliked.map((d) => d.bookId));
  const recs = current.recommendations.filter((b) => !hidden.has(b.bookId));
  $('#cntRecs').textContent = recs.length;
  $('#recsCount').textContent = `(${recs.length})`;
  $('#recs').innerHTML = recs.length
    ? recs.map((b, i) => {
      const fans = (b.fanIds || []).map((id) => byId.get(id)).filter(Boolean);
      return `
      <article class="book" data-id="${esc(b.bookId)}">
        <a class="cover-link" href="${esc(b.url)}" target="_blank" rel="noopener">
          ${cover(b)}
          <span class="match">${b.match}% afinidade</span>
          ${i === 0 ? '<span class="rank1">Top 1</span>' : ''}
        </a>
        <h3><a href="${esc(b.url)}" target="_blank" rel="noopener">${esc(b.title)}</a></h3>
        <div class="author">${esc(b.author)}</div>
        <div class="rate-row">
          ${b.skoobAvg ? `<span class="badge" title="Média no Skoob">${b.skoobAvg.toFixed(1)}</span>` : ''}
          ${b.avgRating ? `<span><span class="stars">${starStr(b.avgRating)}</span><br>${br(b.avgRating)} dos gêmeos</span>` : ''}
        </div>
        ${b.onWishlist ? '<p class="flag wish">★ Está na sua lista “Quero ler”</p>' : ''}
        ${b.seriesNote ? `<p class="flag series">${esc(b.seriesNote)}</p>` : ''}
        ${b.genres?.length ? `<div class="chips">${b.genres.map((g) => `<span class="chip">${esc(g)}</span>`).join('')}</div>` : ''}
        ${b.because.length ? `<p class="why">Quem concordou com você em <i>${esc(b.because[0])}</i> amou este.</p>` : ''}
        ${fans.length ? `<div class="fans" title="${esc(fans.map((f) => f.name).join(', '))}">${fans.slice(0, 4).map(avatar).join('')}<small>${b.fans} ${b.fans === 1 ? 'gêmeo amou' : 'gêmeos amaram'}</small></div>` : ''}
        <div class="book-actions">
          <a class="btn" href="${esc(b.url)}" target="_blank" rel="noopener">Ver no Skoob</a>
          <button class="btn btn-gray btn-dislike" data-dislike="${esc(b.bookId)}" title="Não recomendar este nem parecidos">Não curti</button>
        </div>
      </article>`;
    }).join('')
    : '<p class="muted">Sem recomendações no momento. Tente “Gerar de novo” ou aceite uma diferença de nota maior em Opções.</p>';
}

const TWINS_VISIBLE = 6;
function renderTwins() {
  const hiddenTitles = new Set(current.recommendations.filter((r) => disliked.some((d) => d.bookId === r.bookId)).map((r) => r.title));
  const twins = current.twins.map((t) => ({ ...t, lovedRecs: t.lovedRecs.filter((x) => !hiddenTitles.has(x)) }));
  const list = showAllTwins ? twins : twins.slice(0, TWINS_VISIBLE);
  $('#twins').innerHTML = list.map((t) => `
    <article class="twin">
      ${avatar(t)}
      <div>
        <div class="twin-name"><a href="${esc(t.url)}" target="_blank" rel="noopener">${esc(t.name)}</a><span class="sim">${t.similarity}% parecido</span></div>
        <div class="meta">${esc(t.username)}${t.common ? ` · ${t.common} livros em comum com você` : ''}</div>
        <ul class="agree">
          ${t.agreements.slice(0, 3).map((a) => `<li><span title="${esc(a.title)}">${esc(a.title)}</span><span class="st"><b>★</b> ${br(a.theirs)}${a.theirs === a.mine ? '' : ` (você ${br(a.mine)})`}</span></li>`).join('')}
          ${t.agreements.length > 3 ? `<li class="muted">e mais ${t.agreements.length - 3}…</li>` : ''}
        </ul>
        ${t.lovedRecs.length ? `<p class="loved">Também amou <b>${t.lovedRecs.slice(0, 2).map(esc).join('</b> e <b>')}</b>${t.lovedRecs.length > 2 ? ` e mais ${t.lovedRecs.length - 2}` : ''}.</p>` : ''}
      </div>
    </article>`).join('');
  const more = $('#moreTwins');
  more.hidden = twins.length <= TWINS_VISIBLE;
  more.textContent = showAllTwins ? 'Mostrar menos' : `Ver todos (${twins.length})`;
}
$('#moreTwins').addEventListener('click', () => { showAllTwins = !showAllTwins; renderTwins(); });

// ================= armazenamento local (por usuário, neste navegador) =================
const store = {
  key: (name) => `eg:${name}:${me?.id || 'anon'}`,
  get(name, fallback) {
    try {
      const v = localStorage.getItem(this.key(name));
      return v ? JSON.parse(v) : fallback;
    } catch {
      return fallback;
    }
  },
  set(name, value) {
    try {
      value == null ? localStorage.removeItem(this.key(name)) : localStorage.setItem(this.key(name), JSON.stringify(value));
    } catch {}
  },
};

function restoreLastResult() {
  const last = store.get('last', null);
  if (!last?.result || last.result.user?.id !== me?.id) return;
  render(last.result, { scroll: false });
  const when = new Date(last.at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  $('#subtitle').textContent = `Sua última lista, gerada em ${when}. Clique em “Gerar de novo” para atualizar.`;
  $('#recBtn').textContent = 'Gerar de novo';
}

// ================= "não curti" =================
function loadDisliked() {
  disliked = store.get('disliked', []);
  renderDisliked();
}

function renderDisliked() {
  $('#cntDisliked').textContent = disliked.length;
  $('#dislikedCount').textContent = `(${disliked.length})`;
  $('#sec-disliked').hidden = !disliked.length;
  $('#disliked').innerHTML = disliked.map((d) => `
    <div><span><b>${esc(d.title)}</b> · <span class="muted">${esc(d.author)}</span></span>
    <button class="btn-link" data-undo="${esc(d.bookId)}">desfazer</button></div>`).join('');
}

async function setDislike(book, undo) {
  disliked = disliked.filter((d) => d.bookId !== book.bookId);
  if (!undo) disliked.push({ bookId: book.bookId, editionId: book.editionId, title: book.title, author: book.author, at: Date.now() });
  store.set('disliked', disliked);
  renderDisliked();
  if (current) { renderRecs(); renderTwins(); }
}

let toastTimer;
function toast(text, onUndo) {
  $('#toastText').textContent = text;
  $('#toast').hidden = false;
  $('#toastUndo').onclick = () => { $('#toast').hidden = true; onUndo(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('#toast').hidden = true), 6000);
}

document.addEventListener('click', async (e) => {
  const dis = e.target.closest('[data-dislike]');
  if (dis && current) {
    const book = current.recommendations.find((b) => b.bookId === dis.dataset.dislike);
    if (!book) return;
    dis.closest('.book').classList.add('gone');
    await new Promise((r) => setTimeout(r, 250));
    try {
      await setDislike(book, false);
      toast(`“${book.title}” não será mais recomendado. A próxima lista já leva isso em conta.`, () => setDislike(book, true));
    } catch (err) {
      showError(err.message);
      renderRecs();
    }
  }
  const undo = e.target.closest('[data-undo]');
  if (undo) {
    const book = disliked.find((d) => d.bookId === undo.dataset.undo);
    if (book) setDislike(book, true).catch((err) => showError(err.message));
  }
});
