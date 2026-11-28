// ── Diseño único de los correos del sistema (no requieren plantillas de SendGrid) ──
// Lo usan la bienvenida, invitaciones y contraseñas, avisos de la prueba, recargas,
// informe semanal, WhatsApp listo y avisos al equipo. Las campañas de marketing
// tienen su propio diseño por comercio (utils/correoDiseno.js).
// Tablas e estilos en línea para que se vea bien en Gmail, Outlook y celulares.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const colorValido = c => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : '#05C3DD');
const sinEtiquetas = h => String(h || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();

/**
 * Arma el correo. Los textos de parrafos, destacado, nota, lista y pie son HTML ya
 * escapado (usa esc() con los datos del usuario); titulo, marca y saludo se escapan aquí.
 * @returns {{ html: string, texto: string }}
 */
function armar({ color, marca = 'Katú POS', titulo, saludo, parrafos = [], destacado, grande, lista = [], boton, nota, enlaces = [], pie, preheader = '' }) {
  const c = colorValido(color);
  const p = h => `<p style="margin:0 0 14px">${h}</p>`;
  const cuerpo = [
    saludo && p(`Hola ${esc(saludo)}:`),
    ...parrafos.map(p),
    grande && `<p style="margin:4px 0 18px;font-size:26px;font-weight:bold;color:${c}">${grande}</p>`,
    destacado && `<p style="margin:0 0 16px;padding:12px 14px;border-radius:12px;background:#EEF6FB;border-left:4px solid ${c}">${destacado}</p>`,
    lista.length && `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 14px">${lista.map(x => `<tr><td style="padding:8px 0;border-bottom:1px solid #EEF2F7;font-size:14px">${x}</td></tr>`).join('')}</table>`,
    boton && `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 20px"><tr><td style="border-radius:10px;background:#0B1729"><a href="${esc(boton.url)}" style="display:inline-block;padding:13px 24px;color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px">${esc(boton.texto)}</a></td></tr></table>`,
    nota && `<p style="margin:0 0 6px;font-size:13px;color:#51637F">${nota}</p>`,
    enlaces.length && `<p style="margin:14px 0 0;font-size:14px">${enlaces.map(([t, u]) => `${esc(t)}: <a href="${esc(u)}" style="color:#0391A6">${esc(u.replace(/^https?:\/\//, ''))}</a>`).join('<br>')}</p>`,
    pie && `<p style="margin:18px 0 0;font-size:12px;color:#7E8FA9">${pie}</p>`,
  ].filter(Boolean).join('\n');
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(titulo)}</title></head>
<body style="margin:0;padding:0;background:#EEF2F7;font-family:Arial,Helvetica,sans-serif;color:#0B1729">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EEF2F7;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%">
<tr><td bgcolor="${c}" style="background:${c};padding:22px 24px;border-radius:14px 14px 0 0;color:#ffffff"><div style="font-size:13px;opacity:.9">${esc(marca)}</div><div style="font-size:21px;font-weight:bold;margin-top:4px;line-height:1.3">${esc(titulo)}</div></td></tr>
<tr><td style="background:#ffffff;border:1px solid #E3E9F2;border-top:0;padding:24px;border-radius:0 0 14px 14px;font-size:15px;line-height:1.55">${cuerpo}</td></tr>
<tr><td style="padding:14px 8px;text-align:center;font-size:11px;color:#8A9BB6">Katú POS · katupos.com</td></tr>
</table></td></tr></table></body></html>`;
  const texto = [
    saludo && `Hola ${saludo}:`,
    ...parrafos.map(sinEtiquetas), grande && sinEtiquetas(grande), destacado && sinEtiquetas(destacado),
    lista.length && lista.map(x => `- ${sinEtiquetas(x)}`).join('\n'),
    boton && `${boton.texto}: ${boton.url}`, nota && sinEtiquetas(nota),
    enlaces.length && enlaces.map(([t, u]) => `${t}: ${u}`).join('\n'),
    pie && sinEtiquetas(pie), '— Katú POS',
  ].filter(Boolean).join('\n\n');
  return { html, texto };
}

module.exports = { armar, esc, colorValido };
