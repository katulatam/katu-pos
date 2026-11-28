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
const { armar, esc } = require('./correo/sistema');

function correo({ tipo, nombre, negocio, rol, url, color }) {
  const [titulo, destino] = ROL[rol] || ROL.cajero;
  const horas = HORAS[tipo];
  const nuevo = tipo === 'invitacion';
  const asunto = nuevo ? `${negocio} te invitó a Katú POS` : `Restablece tu contraseña de Katú POS · ${negocio}`;
  const intro = nuevo
    ? `<b>${esc(negocio)}</b> te creó un usuario de <b>${esc(titulo)}</b> para entrar ${esc(destino)}.`
    : tipo === 'restablecer'
      ? `Tu administrador de <b>${esc(negocio)}</b> te envió este enlace para que crees una contraseña nueva y vuelvas a entrar ${esc(destino)}.`
      : `Recibimos una solicitud para restablecer tu contraseña de <b>${esc(negocio)}</b>.`;
  const m = armar({
    color, marca: `Katú POS · ${negocio}`, titulo: nuevo ? `Te damos la bienvenida a ${negocio}` : 'Restablece tu contraseña',
    preheader: nuevo ? 'Crea tu contraseña para empezar' : 'Crea una contraseña nueva',
    saludo: nombre, parrafos: [intro], boton: { texto: nuevo ? 'Crear mi contraseña' : 'Crear contraseña nueva', url },
    nota: `El enlace vence en ${horas} horas y sirve una sola vez.${tipo === 'olvide' ? '' : ' Si vence, pídele a tu administrador uno nuevo.'}`,
    pie: nuevo ? 'Si no esperabas este correo, ignóralo.' : 'Si no lo pediste, ignora este correo: tu contraseña actual sigue funcionando.',
  });
  return { asunto, ...m };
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
