// Cor do site: azul (padrão, como o Skoob) ou verde (como a Skeelo).
// Carregado no <head> para aplicar a cor antes de a página aparecer (sem "piscar").
(function () {
  var KEY = 'eg:tema';
  var TEMAS = { azul: 'Azul', verde: 'Verde' };
  function ler() {
    try { return localStorage.getItem(KEY) === 'verde' ? 'verde' : 'azul'; } catch (e) { return 'azul'; }
  }
  function aplicar(tema) {
    document.documentElement.dataset.tema = tema;
    var botoes = document.querySelectorAll('[data-trocar-tema]');
    for (var i = 0; i < botoes.length; i++) {
      var outro = tema === 'verde' ? 'azul' : 'verde';
      botoes[i].querySelector('.theme-label').textContent = TEMAS[tema];
      botoes[i].setAttribute('aria-label', 'Cor do site: ' + TEMAS[tema] + '. Trocar para ' + TEMAS[outro].toLowerCase());
    }
  }
  aplicar(ler());
  document.addEventListener('DOMContentLoaded', function () {
    aplicar(ler());
    document.addEventListener('click', function (e) {
      if (!e.target.closest || !e.target.closest('[data-trocar-tema]')) return;
      var novo = ler() === 'verde' ? 'azul' : 'verde';
      try { localStorage.setItem(KEY, novo); } catch (err) {}
      aplicar(novo);
    });
  });
})();
