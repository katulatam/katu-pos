/* orden-despacho.js — la orden que viaja con el domicilio (caja y /admin → Pedidos).
 * No es la factura (se emite al entregar) y nunca lleva el PIN del cliente.
 *
 *   OrdenDespacho.lineas(pedido, { empresa, pais })  → líneas de tiquete
 *   OrdenDespacho.imprimir(lineas, impresora)        → plugin de Windows o diálogo del navegador
 *     impresora = { modo: 'plugin'|'navegador'|'ninguna', nombre, pluginUrl, ancho: 58|80 }
 * Necesita motor.js (y impresion.js para el modo plugin).
 */
(function () {
  'use strict';
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function lineas(p, { empresa: e, pais }) {
    const din = n => Motor.dinero(n, pais);
    const cant = (n, peso) => (peso ? Number(n).toLocaleString(pais.locale, { minimumFractionDigits: 3, maximumFractionDigits: 3 }) : Number(n).toLocaleString(pais.locale));
    const f = d => new Date(d).toLocaleString(pais.locale, { timeZone: e.zonaHoraria, dateStyle: 'short', timeStyle: 'short' });
    const L = [];
    L.push({ tx: p.tipo === 'recoger' ? 'PEDIDO PARA RECOGER' : 'ORDEN DE DOMICILIO', al: 'c', b: 1, g: 1 }, { tx: e.nombre, al: 'c' }, { hr: 1 });
    L.push({ d: 'Pedido', v: p.numero, b: 1 }, { d: 'Fecha', v: f(p.createdAt) });
    if (p.domiciliario?.nombre) L.push({ d: 'Domiciliario', v: p.domiciliario.nombre });
    L.push({ hr: 1 }, { tx: 'CLIENTE', b: 1 }, { tx: p.contacto?.nombre || '' });
    if (p.contacto?.telefono) L.push({ d: 'Tel.', v: p.contacto.telefono });
    if (p.entrega?.direccion) { L.push({ tx: p.entrega.direccion, b: 1 }); if (p.entrega.detalle) L.push({ tx: p.entrega.detalle }); }
    if (p.entrega?.notas) L.push({ tx: 'Indicaciones: ' + p.entrega.notas });
    if (p.tipo === 'domicilio' && p.entrega?.lat && p.entrega?.lng) L.push({ qrDato: `https://www.google.com/maps/dir/?api=1&destination=${p.entrega.lat},${p.entrega.lng}`, qrImg: p.qrRuta }, { tx: 'Escanea para abrir la ruta', al: 'c' });
    L.push({ hr: 1 });
    (p.items || []).filter(i => (i.cantidadReal ?? i.cantidad) > 0).forEach(i => {
      const q = i.cantidadReal ?? i.cantidad;
      L.push({ tx: i.nombre }, { d: `  ${cant(q, i.porPeso)}${i.porPeso ? ' ' + i.unidad : ''} x ${din(i.precioUnitario)}`, v: din(i.total) });
      if (i.nota) L.push({ tx: '  Nota: ' + i.nota });
    });
    L.push({ hr: 1 }, { d: 'Productos', v: din(p.totalProductos) });
    if (p.domicilio) L.push({ d: 'Domicilio', v: din(p.domicilio) });
    L.push({ d: 'TOTAL', v: din(p.total), b: 1, g: 1 }, { hr: 1 });
    if (p.pagado) L.push({ tx: 'PAGADO - no cobrar', al: 'c', b: 1, g: 1 });
    else if (p.tipoPago === 'efectivo') { L.push({ d: 'COBRAR EN EFECTIVO', v: din(p.total), b: 1 }); if (p.pagaCon > p.total) L.push({ d: 'Paga con', v: din(p.pagaCon) }, { d: 'Llevar cambio', v: din(p.pagaCon - p.total), b: 1 }); }
    else L.push({ d: 'COBRAR CON ' + (p.tipoPago === 'datafono' ? 'DATAFONO' : String(p.medioPago || '').toUpperCase()), v: din(p.total), b: 1 });
    const a = p.adquiriente?.documento ? p.adquiriente : null;
    L.push({ d: 'Factura', v: a ? 'A su nombre' : 'Consumidor final' }); if (a) L.push({ tx: `${a.nombre} - ${a.documento}` });
    L.push({ hr: 1 }, { tx: 'Pide al cliente su PIN de entrega.', al: 'c' }, { tx: 'Este documento no es factura: la factura se emite al entregar.', al: 'c' });
    return L;
  }

  // Diálogo de impresión del navegador, en formato de tiquete (58 u 80 mm). El QR viene ya
  // dibujado por el servidor (qrRuta); el plugin lo imprime él mismo.
  function navegador(L, ancho) {
    const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;width:0;height:0;border:0;left:-9999px';
    document.body.append(f);
    const html = L.map(l => l.hr ? '<hr>' : l.qrDato ? (String(l.qrImg || '').startsWith('data:image/png;base64,') ? `<div class="c"><img src="${l.qrImg}"></div>` : '') : l.d !== undefined ? `<div class="f${l.b ? ' b' : ''}${l.g ? ' g' : ''}"><span>${esc(l.d)}</span><span>${esc(l.v)}</span></div>` : `<div class="${l.al || 'l'}${l.b ? ' b' : ''}${l.g ? ' g' : ''}">${esc(l.tx)}</div>`).join('');
    const d = f.contentDocument; d.open();
    d.write(`<style>@page{margin:2mm;size:${ancho === 58 ? 58 : 80}mm auto}body{font:12px/1.35 'Courier New',monospace;margin:0;color:#000;width:${ancho === 58 ? 50 : 72}mm}.c{text-align:center}.r{text-align:right}.b{font-weight:700}.g{font-size:16px}.f{display:flex;justify-content:space-between;gap:8px}hr{border:0;border-top:1px dashed #000;margin:4px 0}img{width:34mm}div{word-break:break-word}</style>${html}`);
    d.close();
    const ir = () => { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => f.remove(), 60000); };
    const img = d.querySelector('img');
    if (img && !img.complete) { img.onload = img.onerror = () => setTimeout(ir, 50); setTimeout(() => img.complete || ir(), 3000); } else setTimeout(ir, 150);
  }

  async function imprimir(L, im = {}) {
    const ancho = Number(im.ancho) === 58 ? 58 : 80;
    if (im.modo === 'plugin') return window.ImpresionPlugin.imprimir(im, L, { columnas: ancho === 58 ? 32 : 48 });
    navegador(L, ancho);   // 'navegador' o sin impresora configurada
    return true;
  }

  window.OrdenDespacho = { lineas, imprimir };
})();
