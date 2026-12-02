/* BLACKOUT CHRISTMAS — movimento d'apertura con GSAP.
 *
 * Livello OPZIONALE: advent.js lo carica solo quando si apre il calendario. Se GSAP non si carica, se il
 * telefono chiede meno movimento (prefers-reduced-motion) o se qualcosa va storto, resta l'animazione di base
 * già presente in advent.js. Qui dentro non si decide nulla su date, prezzi o contenuti: solo movimento.
 *
 * Due momenti soltanto: la porta che si apre verso l'interno (si accende la luce dentro) e il prezzo che scende
 * da quello pieno a quello scontato. Niente particelle, raggi o bagliori.
 */
(function () {
  'use strict';
  const gsap = window.gsap;
  if (!gsap) return;

  const eur = v => '€' + Number(v).toFixed(2).replace('.', ',');

  /**
   * La porta si apre: si solleva appena, l'anta ruota verso l'interno e dentro si accende la luce.
   * onReveal() viene chiamata UNA volta, quando la scheda deve comparire (o subito, se si salta).
   */
  function door({ btn, layer, onReveal }) {
    const leaf = btn.querySelector('.door__leaf');
    let revealed = false, tl = null;
    const reveal = () => { if (!revealed) { revealed = true; onReveal(); } };

    const ctx = gsap.context(() => {
      tl = gsap.timeline({ defaults: { ease: 'power2.out' } });
      tl.to(btn, { y: -4, scale: 1.05, duration: 0.35 }, 0)
        .call(() => btn.classList.add('is-lit'), null, 0.3)
        .to(leaf, { rotationY: 68, duration: 0.9, ease: 'power3.inOut' }, 0.3)
        .call(reveal, null, 1.45);
    });

    return {
      finish() { ctx.kill(); reveal(); },                                             // «Salta»: mostra subito la scheda
      cancel() { ctx.kill(); layer.replaceChildren(); },                              // il calendario è stato chiuso
    };
  }

  /** La scheda entra con una dissolvenza breve; il prezzo scende dal valore pieno a quello scontato. */
  function card(el) {
    gsap.context(() => {
      const tl = gsap.timeline({ defaults: { ease: 'power3.out' } });
      tl.fromTo(el, { autoAlpha: 0, y: 14 }, { autoAlpha: 1, y: 0, duration: 0.5, clearProps: 'transform' }, 0);
      el.querySelectorAll('.adv-price__new[data-from]').forEach(n => {
        const vis = n.firstChild, from = Number(n.dataset.from), to = Number(n.dataset.to), o = { v: from };
        if (!vis || !isFinite(from) || !isFinite(to)) return;
        vis.textContent = eur(from);                                  // parte dal prezzo pieno: niente lampo del prezzo finale
        tl.to(o, { v: to, duration: 1, ease: 'power3.out', onUpdate: () => { vis.textContent = eur(o.v); }, onComplete: () => { vis.textContent = eur(to); } }, 0.3);
      });
    });
  }

  window.BlackoutAdventFX = { door, card };
})();
