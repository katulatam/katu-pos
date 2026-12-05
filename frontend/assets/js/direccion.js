/* direccion.js — buscador de direcciones para admin y tienda (Google vía el servidor de Katú).
 *
 *   const b = BuscadorDireccion(contenedor, {
 *     pedir: url => Promise<data|null>,      // GET a la API (maneja errores)
 *     ruta: '/geo' | '/geo/publico',
 *     contexto: () => ({ sede } | { pais, lat, lng }),
 *     alElegir: lugar => {},                  // { nombre, corta, lat, lng, precision, fuente }
 *   });
 *
 * Mientras se escribe muestra sugerencias; Enter (o "Buscar exactamente") usa la
 * búsqueda exacta, que entiende mejor "Calle 45 # 12-30". El punto elegido es solo
 * el comienzo: la pantalla debe mostrar un pin arrastrable para confirmarlo.
 */
(function () {
  'use strict';
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
  const qs = o => Object.entries(o || {}).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');

  if (!document.getElementById('bd-estilos')) {
    const st = document.createElement('style'); st.id = 'bd-estilos';
    st.textContent = `.bd{position:relative}.bd-in{width:100%;padding-left:36px!important}.bd-ic{position:absolute;left:12px;top:50%;transform:translateY(-50%);opacity:.55;pointer-events:none}
.bd-l{position:absolute;z-index:2000;left:0;right:0;top:calc(100% + 4px);background:#fff;color:#101828;border:1px solid #E5E9F0;border-radius:12px;box-shadow:0 12px 32px rgba(16,24,40,.16);overflow:hidden;max-height:320px;overflow-y:auto}
.bd-o{display:flex;gap:10px;align-items:flex-start;width:100%;text-align:left;padding:10px 12px;border:0;background:none;cursor:pointer;font:inherit;color:inherit;border-bottom:1px solid #F0F2F6}
.bd-o:last-child{border-bottom:0}.bd-o:hover,.bd-o.on{background:#F1FAFC}.bd-o b{display:block;font-size:14px;font-weight:600}.bd-o small{display:block;font-size:12px;color:#566277;margin-top:2px}
.bd-o i{margin-top:3px;color:#05A5BC;width:16px;text-align:center}.bd-x{font-size:12px;color:#566277;padding:10px 12px}.bd-g{font-size:10.5px;color:#8A95A8;text-align:right;padding:4px 10px}`;
    document.head.append(st);
  }

  function BuscadorDireccion(cont, op) {
    cont.innerHTML = `<div class="bd"><i class="fa-solid fa-magnifying-glass bd-ic"></i><input class="in bd-in" type="text" autocomplete="off" placeholder="${esc(op.placeholder || 'Escribe la dirección (ej. Calle 45 # 12-30)')}"><div class="bd-l" hidden></div></div>`;
    const inp = cont.querySelector('input'), L = cont.querySelector('.bd-l');
    let sesion = uuid(), t = null, items = [], sel = -1, pedido = 0;

    const cerrar = () => { L.hidden = true; items = []; sel = -1; };
    const pintar = (lista, { exacta = true, mensaje } = {}) => {
      items = lista; sel = -1;
      const q = inp.value.trim();
      L.innerHTML = (mensaje ? `<div class="bd-x">${esc(mensaje)}</div>` : '')
        + lista.map((s, i) => `<button type="button" class="bd-o" data-i="${i}"><i class="fa-solid ${s.precision === 'exacta' ? 'fa-location-dot' : s.precision === 'calle' ? 'fa-road' : 'fa-map'}"></i><span><b>${esc(s.principal || s.corta || s.nombre)}</b><small>${esc(s.secundario || s.nombre || '')}</small></span></button>`).join('')
        + (exacta && q.length >= 4 ? `<button type="button" class="bd-o" data-e><i class="fa-solid fa-magnifying-glass-location"></i><span><b>Buscar exactamente “${esc(q)}”</b><small>Mejor para direcciones como Calle 45 # 12-30 · Enter</small></span></button>` : '');
      L.hidden = !L.innerHTML;
    };
    async function sugerir() {
      const q = inp.value.trim(); if (q.length < 4) return cerrar();
      const n = ++pedido;
      const r = await op.pedir(`${op.ruta}/sugerir?${qs({ q, sesion, ...op.contexto?.() })}`);
      if (n !== pedido || inp.value.trim() !== q) return;
      pintar(r || [], { mensaje: r && !r.length ? 'Sin sugerencias: prueba la búsqueda exacta' : '' });
    }
    async function exacta() {
      const q = inp.value.trim(); if (q.length < 4) return;
      ++pedido; L.hidden = false; L.innerHTML = '<div class="bd-x">Buscando…</div>';
      const r = await op.pedir(`${op.ruta}/buscar?${qs({ q, ...op.contexto?.() })}`);
      if (!r) return cerrar();
      if (!r.length) return pintar([], { exacta: false, mensaje: 'No encontramos esa dirección. Revísala o ubica el punto en el mapa.' });
      if (r.length === 1) return elegir({ lugar: r[0] });
      pintar(r.map(l => ({ principal: l.corta, secundario: l.nombre, precision: l.precision, lugar: l })), { exacta: false });
    }
    async function elegir(s) {
      let l = s.lugar;
      if (!l) { L.innerHTML = '<div class="bd-x">Ubicando…</div>'; l = await op.pedir(`${op.ruta}/lugar/${encodeURIComponent(s.id)}?${qs({ sesion })}`); }
      sesion = uuid();                    // la sesión de sugerencias termina al elegir
      cerrar(); if (!l) return;
      inp.value = l.corta || l.nombre;
      op.alElegir?.(l);
    }
    inp.addEventListener('input', () => { clearTimeout(t); t = setTimeout(sugerir, 350); });
    inp.addEventListener('keydown', e => {
      const bs = [...L.querySelectorAll('.bd-o')];
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (!bs.length) return; e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length; bs.forEach((b, i) => b.classList.toggle('on', i === sel)); return; }
      if (e.key === 'Escape') return cerrar();
      if (e.key === 'Enter') { e.preventDefault(); clearTimeout(t); if (sel >= 0 && bs[sel]) bs[sel].click(); else exacta(); }
    });
    L.addEventListener('mousedown', e => e.preventDefault());       // no perder el foco al tocar una opción
    L.addEventListener('click', e => { const b = e.target.closest('.bd-o'); if (!b) return; if (b.dataset.e !== undefined) exacta(); else elegir(items[b.dataset.i]); });
    inp.addEventListener('blur', () => setTimeout(cerrar, 150));
    return { input: inp, poner: v => { inp.value = v || ''; }, cerrar };
  }

  // Texto de aviso según la precisión del punto
  BuscadorDireccion.aviso = p => (p === 'exacta' ? '' : p === 'calle' ? 'Ubicación aproximada sobre la calle: arrastra el pin hasta la puerta exacta.' : 'Ubicación aproximada (barrio o ciudad): arrastra el pin hasta el punto exacto.');
  // Punto → dirección (al arrastrar el pin)
  BuscadorDireccion.inversa = (pedir, ruta, lat, lng, extra) => pedir(`${ruta}/inversa?${qs({ lat, lng, ...extra })}`);
  window.BuscadorDireccion = BuscadorDireccion;
})();
