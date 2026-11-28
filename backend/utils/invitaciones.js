const sg = require('./correo/sendgrid');
const empresas = require('./empresas');

// Correos con enlace para crear o restablecer la contraseña de un usuario del
// comercio. Se arman aquí (no requieren plantillas de SendGrid). La contraseña
// nunca viaja por correo: el enlace es de un solo uso y, al crearla, la persona
// entra directo a su pantalla según el rol (admin/activar.html).
//  - invitacion: usuario nuevo que nunca ha entrado (72 h)
//  - restablecer: el administrador se lo envía a alguien que ya usaba Katú (24 h)
//  - olvide: lo pidió la misma persona desde "¿Olvidaste tu contraseña?" (2 h)
const HORAS = { invitacion: 72, restablecer: 24, olvide: 2 };
const ROL = {
  admin: ['Administración', 'al panel de administración'],
  supervisor: ['Supervisión', 'al panel de administración'],
  cajero: ['Caja', 'al POS para vender'],
  bodega: ['Bodega', 'al inventario'],
  domiciliario: ['Domicilios', 'a la app de domiciliarios'],
  asesor: ['Asesor de WhatsApp', 'a la bandeja de WhatsApp'],
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const colorValido = c => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : '#05C3DD');

function correo({ tipo, nombre, negocio, rol, url, color }) {
  const [titulo, destino] = ROL[rol] || ROL.cajero;
  const horas = HORAS[tipo];
  const nuevo = tipo === 'invitacion';
  const asunto = nuevo ? `${negocio} te invitó a Katú POS` : `Restablece tu contraseña de Katú POS · ${negocio}`;
  const cabecera = nuevo ? `Te damos la bienvenida a ${esc(negocio)}` : 'Restablece tu contraseña';
  const intro = nuevo
    ? `<b>${esc(negocio)}</b> te creó un usuario de <b>${esc(titulo)}</b> para entrar ${esc(destino)}.`
    : tipo === 'restablecer'
      ? `Tu administrador de <b>${esc(negocio)}</b> te envió este enlace para que crees una contraseña nueva y vuelvas a entrar ${esc(destino)}.`
      : `Recibimos una solicitud para restablecer tu contraseña de <b>${esc(negocio)}</b>.`;
  const boton = nuevo ? 'Crear mi contraseña' : 'Crear contraseña nueva';
  const pie = nuevo ? 'Si no esperabas este correo, ignóralo.' : 'Si no lo pediste, ignora este correo: tu contraseña actual sigue funcionando.';
  const texto = `Hola ${nombre}:\n\n${intro.replace(/<[^>]+>/g, '')}\n\n${boton} aquí (el enlace vence en ${horas} horas):\n${url}\n\n${pie}`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#0B1729;line-height:1.55">
  <div style="background:${colorValido(color)};color:#fff;padding:22px 24px;border-radius:14px 14px 0 0"><div style="font-size:13px;opacity:.9">Katú POS · ${esc(negocio)}</div><div style="font-size:21px;font-weight:bold;margin-top:4px">${cabecera}</div></div>
  <div style="background:#fff;border:1px solid #E3E9F2;border-top:0;padding:24px;border-radius:0 0 14px 14px">
    <p style="margin:0 0 12px">Hola ${esc(nombre)}:</p>
    <p style="margin:0 0 20px">${intro}</p>
    <p style="margin:0 0 22px"><a href="${esc(url)}" style="background:#0B1729;color:#fff;text-decoration:none;padding:13px 24px;border-radius:10px;font-weight:bold;display:inline-block">${boton}</a></p>
    <p style="font-size:13px;color:#51637F;margin:0">El enlace vence en ${horas} horas y sirve una sola vez.${tipo === 'olvide' ? '' : ' Si vence, pídele a tu administrador uno nuevo.'}</p>
    <p style="font-size:12px;color:#7E8FA9;margin:18px 0 0">${pie}</p>
  </div></div>`;
  return { asunto, texto, html };
}

// tipo: invitacion | restablecer | olvide. Sin tipo: invitación si nunca ha
// entrado, restablecer si ya entró. Devuelve el tipo enviado o lanza el motivo.
async function enviarEnlace(usuario, empresa, tipo) {
  if (!usuario.correo) throw new Error('El usuario no tiene correo');
  if (!sg.disponible()) throw new Error('El correo no está configurado en el servidor');
  const t = HORAS[tipo] ? tipo : usuario.ultimoAcceso ? 'restablecer' : 'invitacion';
  const token = await empresas.enlaceClave(usuario._id, { horas: HORAS[t] });
  const url = `${empresas.urlEmpresa(empresa.slug)}/admin/activar.html?t=${token}${t === 'invitacion' ? '' : '&r=1'}`;
  const m = correo({ tipo: t, nombre: String(usuario.nombre || '').split(' ')[0], negocio: empresa.nombre, rol: usuario.rol, url, color: empresa.color });
  const r = await sg.enviar({ a: usuario.correo, ...m, nombreRemitente: empresa.nombre, responderA: t === 'olvide' ? undefined : empresa.correo || undefined, datos: { tipo: t } });
  console.log(`[correo] ${t} enviada a ${usuario.correo} (${empresa.slug}) id=${r.id || '-'}`);
  return t;
}

module.exports = { enviarEnlace, correo, HORAS };
