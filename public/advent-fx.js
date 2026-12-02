/* BLACKOUT CHRISTMAS — effetti d'apertura con GSAP.
 *
 * Livello OPZIONALE: advent.js lo carica solo quando si apre il calendario. Se GSAP non si carica, se il
 * telefono chiede meno movimento (prefers-reduced-motion) o se qualcosa va storto, resta l'animazione di base
 * già presente in advent.js. Qui dentro non si decide nulla su date, prezzi o contenuti: solo scena e movimento.
 */
(function () {
  'use strict';
  const gsap = window.gsap;
  if (!gsap) return;

  const rnd = (a, b) => a + Math.random() * (b - a);
  const mk = cls => { const e = document.createElement('span'); e.className = cls; return e; };
  const eur = v => '€' + Number(v).toFixed(2).replace('.', ',');
  const COLORS = ['#fff0c4', '#ffd98a', '#f2b24c', '#fff8e6', '#e8913a'];

  /** Polvere d'oro che esce dalla porta: sale, poi cade piano. Un tween per particella, nessun loop manuale. */
  function burst(layer, cx, cy) {
    const n = Math.min(34, Math.max(18, Math.round(window.innerWidth / 12)));
    for (let i = 0; i < n; i++) {
      const kind = i % 7 === 0 ? 'adv-spark adv-spark--star' : i % 5 === 0 ? 'adv-spark adv-spark--ribbon' : 'adv-spark';
      const el = mk(kind);
      el.style.left = cx + 'px'; el.style.top = cy + 'px';
      if (!el.classList.contains('adv-spark--star')) el.style.background = COLORS[i % COLORS.length];
      layer.append(el);
      const dur = rnd(1.4, 2.5), up = rnd(70, 240), dx = rnd(-1, 1) * rnd(60, 190), fall = rnd(10, 170);
      gsap.set(el, { x: 0, y: 0, scale: 0, opacity: 0, rotation: rnd(0, 360) });
      gsap.timeline({ delay: rnd(0, 0.28), onComplete: () => el.remove() })
        .to(el, { scale: rnd(0.7, 1.35), opacity: 1, duration: 0.16, ease: 'power1.out' }, 0)
        .to(el, { x: dx, duration: dur, ease: 'power1.out' }, 0)
        .to(el, { y: -up, duration: dur * 0.42, ease: 'power2.out' }, 0)
        .to(el, { y: fall - up * 0.4, duration: dur * 0.58, ease: 'power2.in' }, dur * 0.42)
        .to(el, { opacity: 0, duration: dur * 0.42, ease: 'power1.in' }, dur * 0.58)
        .to(el, { rotation: '+=' + rnd(-320, 320), duration: dur, ease: 'none' }, 0);
    }
  }

  /**
   * La porta si apre: si solleva, la luce dorata si allarga dietro, l'anta ruota, esce la polvere d'oro.
   * onReveal() viene chiamata UNA volta, quando la scheda deve comparire (o subito, se si salta).
   */
  function door({ btn, layer, onReveal }) {
    const leaf = btn.querySelector('.door__leaf'), glow = btn.querySelector('.door__glow');
    const r = btn.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height * 0.56;
    let revealed = false, tl = null;
    const reveal = () => { if (!revealed) { revealed = true; onReveal(); } };
    const bloom = mk('adv-bloom'), rays = mk('adv-rays');
    for (const e of [bloom, rays]) { e.style.left = cx + 'px'; e.style.top = cy + 'px'; layer.append(e); }

    const ctx = gsap.context(() => {
      tl = gsap.timeline({ defaults: { ease: 'power2.out' } });
      tl.to(btn, { y: -6, scale: 1.07, duration: 0.45 }, 0)
        .to(glow, { opacity: 1, duration: 0.55 }, 0)
        .fromTo(bloom, { scale: 0.2, opacity: 0 }, { scale: 3.4, opacity: 1, duration: 1.5 }, 0.3)
        .to(bloom, { opacity: 0.3, duration: 1.3, ease: 'sine.inOut' }, 1.2)
        .fromTo(rays, { opacity: 0, rotation: -8, scale: 0.6 }, { opacity: 0.7, rotation: 12, scale: 1.05, duration: 2.4, ease: 'power1.out' }, 0.45)
        .to(leaf, { rotationY: -118, filter: 'brightness(0.55)', duration: 1.1, ease: 'power3.inOut' }, 0.45)
        .call(() => btn.classList.add('is-lit'), null, 0.7)
        .call(() => burst(layer, cx, cy), null, 0.95)
        .call(reveal, null, 1.55)
        .to(rays, { opacity: 0, duration: 1.2, ease: 'sine.inOut' }, 2.3)                    // a scheda aperta la luce si spegne piano
        .to(bloom, { opacity: 0, duration: 1.2, ease: 'sine.inOut' }, 2.5)
        .call(() => { bloom.remove(); rays.remove(); }, null, 3.8);
    });

    const fadeOut = () => gsap.to([bloom, rays], { opacity: 0, duration: 0.7, ease: 'power1.in', onComplete: () => { bloom.remove(); rays.remove(); } });
    return {
      finish() { ctx.kill(); fadeOut(); reveal(); },                                  // «Salta»: mostra subito la scheda
      cancel() { ctx.kill(); layer.replaceChildren(); },                              // il calendario è stato chiuso
    };
  }

  /** La scheda entra: leggera profondità, poi le righe una dopo l'altra; il bollino cade come un timbro e il prezzo scende. */
  function card(el) {
    const kids = [...el.children].filter(c => !c.classList.contains('adv-card__close'));
    const stamp = el.querySelector('.adv-price__off'), thumb = el.querySelector('.adv-offer__thumb');
    gsap.context(() => {
      gsap.set(el, { transformPerspective: 900, transformOrigin: '50% 0%' });
      const tl = gsap.timeline({ defaults: { ease: 'power3.out' } });
      tl.fromTo(el, { autoAlpha: 0, y: 40, scale: 0.94, rotationX: 9 }, { autoAlpha: 1, y: 0, scale: 1, rotationX: 0, duration: 0.95 }, 0)
        .from(kids, { autoAlpha: 0, y: 16, duration: 0.6, stagger: 0.085, ease: 'power2.out', clearProps: 'opacity,visibility,transform' }, 0.25);
      if (thumb) tl.from(thumb, { scale: 0.82, rotation: -2.5, duration: 0.9, ease: 'back.out(1.6)', clearProps: 'transform' }, 0.55);
      if (stamp) tl.from(stamp, { scale: 2.4, autoAlpha: 0, rotation: -10, duration: 0.5, ease: 'back.out(2.2)', clearProps: 'transform,opacity,visibility' }, 0.95);
      el.querySelectorAll('.adv-price__new[data-from]').forEach(n => {
        const vis = n.firstChild, from = Number(n.dataset.from), to = Number(n.dataset.to), o = { v: from };
        if (!vis || !isFinite(from) || !isFinite(to)) return;
        vis.textContent = eur(from);                                  // parte dal prezzo pieno: niente lampo del prezzo finale
        tl.to(o, { v: to, duration: 1.1, ease: 'power3.out', onUpdate: () => { vis.textContent = eur(o.v); }, onComplete: () => { vis.textContent = eur(to); } }, 1.0);
      });
    });
  }

  window.BlackoutAdventFX = { door, card };
})();
