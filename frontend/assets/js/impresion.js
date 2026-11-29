/* impresion.js — plugin de impresión de Windows (el mismo de Katú School).
 * El plugin corre en el computador de la caja (http://localhost:4567) e imprime,
 * sin diálogo, en una impresora instalada en Windows, por su nombre. Recibe una
 * lista de operaciones { accion, datos }: text, fontsize, textaling, feed, qr,
 * cut y cajon (pulso ESC/POS para el cajón monedero).
 * Las líneas de entrada son las mismas del tiquete del POS:
 *   { tx, al:'c'|'l'|'r', b, g } · { d, v, b, g } · { hr } · { qrDato } · { qr } (imagen: se omite)
 */
(function () {
  'use strict';
  const URL_DEFECTO = 'http://localhost:4567';
  const PULSO_CAJON = '1B700019FA'; // ESC p 0 25 250
  // Las térmicas genéricas no traen tildes ni espacios especiales (Intl pone U+00A0 en "$ 15.000")
  const limpiar = s => String(s ?? '').replace(/[  -​ 　﻿]/g, ' ').replace(/[–—]/g, '-').normalize('NFD').replace(/[̀-ͯ]/g, '').normalize('NFC');
  const op = (accion, datos) => ({ accion, datos: String(datos) });
  const base = u => String(u || URL_DEFECTO).trim().replace(/\/+$/, '');

  function operaciones(lineas, { columnas = 48, cajon = false } = {}) {
    const o = [op('textaling', 'left'), op('fontsize', '1')];
    let al = 'left', fs = '1';
    const alinear = a => { if (a !== al) { o.push(op('textaling', a)); al = a; } };
    const tamano = f => { if (f !== fs) { o.push(op('fontsize', f)); fs = f; } };
    for (const l of lineas || []) {
      if (l.qr) continue;
      if (l.hr) { tamano('1'); alinear('left'); o.push(op('text', '-'.repeat(columnas))); continue; }
      if (l.qrDato) { tamano('1'); alinear('center'); o.push(op('qr', l.qrDato)); continue; }
      tamano(l.g ? '2' : '1');
      const c = l.g ? Math.floor(columnas / 2) : columnas;
      if (l.d !== undefined) {
        alinear('left');
        const d = limpiar(l.d), v = limpiar(l.v);
        if (d.length + v.length + 1 <= c) o.push(op('text', d + ' '.repeat(c - d.length - v.length) + v));
        else { o.push(op('text', d)); o.push(op('text', v.padStart(c))); }
        continue;
      }
      if (!l.tx) continue;
      alinear({ c: 'center', r: 'right' }[l.al] || 'left');
      o.push(op('text', limpiar(l.tx)));
    }
    tamano('1');
    o.push(op('feed', '6'), op('cut', '0')); // margen para que el corte no toque el QR
    if (cajon) o.push(op('cajon', PULSO_CAJON));
    return o;
  }

  async function enviar(cfg, ops) {
    if (!cfg?.nombre) throw new Error('Falta el nombre de la impresora en la configuración de la caja');
    // Sin Content-Type: es una petición simple y el plugin no necesita responder CORS previo
    let r;
    try { r = await fetch(base(cfg.pluginUrl) + '/imprimir', { method: 'POST', body: JSON.stringify({ operaciones: ops, nombre_impresora: cfg.nombre }) }); }
    catch { throw new Error('El plugin de impresión no responde. Ábrelo en este computador'); }
    const j = await r.json().catch(() => null);
    if (j !== true) throw new Error(typeof j === 'string' ? j : (j?.message || j?.error || 'El plugin no confirmó la impresión'));
    return true;
  }

  const imprimir = (cfg, lineas, extra) => enviar(cfg, operaciones(lineas, extra));
  const abrirCajon = cfg => enviar(cfg, [op('cajon', PULSO_CAJON)]);
  // Lista las impresoras de Windows, si la versión del plugin lo permite (no todas lo hacen:
  // Katú School escribe el nombre a mano). Acepta lista de textos u objetos con el nombre.
  async function impresoras(url) {
    const r = await fetch(base(url) + '/getprinters').catch(() => null);
    if (!r) throw new Error('El plugin de impresión no responde en este computador. Revisa que esté abierto');
    const NO_LISTA = 'Este plugin no permite listar las impresoras: escribe el nombre a mano, tal como aparece en Configuración → Impresoras de Windows';
    if (!r.ok) throw new Error(NO_LISTA);
    let j; try { j = JSON.parse(await r.text()); } catch { throw new Error(NO_LISTA); }
    const lista = Array.isArray(j) ? j : (j?.impresoras || j?.printers || j?.data || []);
    return (Array.isArray(lista) ? lista : []).map(x => (typeof x === 'string' ? x : x?.nombre || x?.name || x?.Name || '')).filter(Boolean);
  }
  const prueba = (empresa = 'Katú POS') => [
    { tx: empresa, al: 'c', b: 1, g: 1 }, { tx: 'Prueba de impresión', al: 'c' }, { hr: 1 },
    { d: 'Producto de prueba', v: '$1.000' }, { d: 'TOTAL', v: '$1.000', b: 1, g: 1 }, { hr: 1 },
    { tx: new Date().toLocaleString(), al: 'c' }, { tx: 'Si lees esto, la impresora quedó lista.', al: 'c' },
  ];

  window.ImpresionPlugin = { URL_DEFECTO, operaciones, imprimir, abrirCajon, impresoras, prueba, limpiar };
})();
