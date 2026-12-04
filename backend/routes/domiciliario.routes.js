const r = require('express').Router();
const Pedido = require('../models/Pedido');
const Usuario = require('../models/Usuario');
const Sede = require('../models/Sede');
const Dispositivo = require('../models/Dispositivo');
const Cobro = require('../models/Cobro');
const cobros = require('../utils/cobros');
const pedidos = require('../utils/pedidos');
const geo = require('../utils/geo');
const { paisPublico } = require('../controllers/configuracion.controller');
const { proteger, autorizar, requiereEmpresa, requiereModulo } = require('../middleware/auth');
const limitar = require('../middleware/limitar');
const { manejar, ErrorApi, rangoUtc, mediosDe } = require('../utils/contexto');

r.use(proteger, requiereEmpresa, requiereModulo('domicilios'), autorizar('domiciliario'));
const vista = p => ({ adquiriente: p.adquiriente?.documento ? p.adquiriente : null, _id: p._id, numero: p.numero, estado: p.estado, contacto: p.contacto, entrega: p.entrega, items: p.items.map(i => ({ nombre: i.nombre, cantidad: i.cantidadReal ?? i.cantidad, unidad: i.unidad })), total: p.total, medioPago: p.medioPago, tipoPago: p.tipoPago, pagado: p.pagado, pagaCon: p.pagaCon, sede: p.sede, createdAt: p.createdAt });

r.get('/inicio', manejar(async req => {
  const yo = req.usuario._id;
  const [asignados, libres, hoy] = await Promise.all([
    Pedido.find({ empresa: req.empresa._id, domiciliario: yo, estado: { $in: ['listo', 'en_camino'] } }).sort({ createdAt: 1 }).populate('sede', 'nombre direccion ubicacion').lean(),
    Pedido.find({ empresa: req.empresa._id, tipo: 'domicilio', domiciliario: null, estado: 'listo', ...(req.usuario.sede && { sede: req.usuario.sede }) }).sort({ createdAt: 1 }).populate('sede', 'nombre direccion ubicacion').lean(),
    Pedido.aggregate([{ $match: { empresa: req.empresa._id, domiciliario: yo, estado: 'entregado', updatedAt: rangoUtc(req.empresa) } }, { $group: { _id: null, n: { $sum: 1 }, domicilios: { $sum: '$domicilio' }, estrellas: { $avg: '$calificacion.estrellas' } } }]),
  ]);
  const [efectivo, datafono] = await Promise.all([Pedido.aggregate([{ $match: { empresa: req.empresa._id, domiciliario: yo, estado: 'entregado', liquidado: false, tipoPago: 'efectivo' } }, { $group: { _id: null, t: { $sum: '$total' } } }]), datafonos(req)]);
  // De los pedidos libres no se entrega el contacto del cliente hasta tomarlos
  return { usuario: { nombre: req.usuario.nombre, disponible: req.usuario.disponible }, empresa: req.empresa.nombre, pais: paisPublico(req.pais), asignados: asignados.map(vista), libres: libres.map(p => ({ ...vista(p), contacto: undefined, items: undefined, entrega: { distanciaM: p.entrega?.distanciaM } })), hoy: hoy[0] || { n: 0, domicilios: 0 }, porEntregar: efectivo[0]?.t || 0, datafono, factura: require('../utils/facturacion').activa(req.empresa, req.pais) };
}));
// ── Datáfonos ── El domiciliario toma uno al iniciar el día; vence solo al terminar el día.
const inicioHoy = req => rangoUtc(req.empresa).$gte;
const deDomicilios = req => ({ empresa: req.empresa._id, tipo: 'terminal', domicilios: true, activo: true });
async function datafonos(req) {
  const l = await Dispositivo.find(deDomicilios(req)).select('nombre usuario tomadoEn').lean();
  if (!l.length) return null;                               // la empresa no usa datáfonos en domicilios
  const hoy = inicioHoy(req), yo = String(req.usuario._id);
  const mio = l.find(d => String(d.usuario) === yo && d.tomadoEn >= hoy);
  return { mio: mio ? { _id: mio._id, nombre: mio.nombre } : null, libres: mio ? [] : l.filter(d => !d.usuario || !(d.tomadoEn >= hoy)).map(d => ({ _id: d._id, nombre: d.nombre })) };
}
r.post('/datafono/tomar', manejar(async req => {
  const hoy = inicioHoy(req);
  if (await Dispositivo.exists({ ...deDomicilios(req), usuario: req.usuario._id, tomadoEn: { $gte: hoy } })) throw new ErrorApi('Ya tienes un datáfono: devuélvelo primero', 409);
  const d = await Dispositivo.findOneAndUpdate({ ...deDomicilios(req), _id: req.body.dispositivo, $or: [{ usuario: null }, { tomadoEn: { $lt: hoy } }] }, { usuario: req.usuario._id, tomadoEn: new Date() }, { new: true }).lean();
  if (!d) throw new ErrorApi('Otro domiciliario ya tomó ese datáfono', 409);
  return { _id: d._id, nombre: d.nombre };
}));
r.post('/datafono/devolver', manejar(async req => {
  const d = await Dispositivo.findOne({ ...deDomicilios(req), usuario: req.usuario._id }).lean();
  if (!d) return { devuelto: true };
  if (await Cobro.exists({ dispositivo: d._id, estado: 'pendiente', expiraEn: { $gt: new Date() } })) throw new ErrorApi('Tienes un cobro en curso en ese datáfono', 409);
  await Dispositivo.updateOne({ _id: d._id, usuario: req.usuario._id }, { $unset: { usuario: 1, tomadoEn: 1 } });
  return { devuelto: true };
}));

r.put('/disponible', manejar(async req => { await Usuario.updateOne({ _id: req.usuario._id }, { disponible: !!req.body.disponible }); return { disponible: !!req.body.disponible }; }));
r.post('/pedidos/:id/tomar', manejar(async req => {
  const p = await Pedido.findOneAndUpdate({ _id: req.params.id, empresa: req.empresa._id, estado: 'listo', tipo: 'domicilio', domiciliario: null }, { domiciliario: req.usuario._id }, { new: true }).lean();
  if (!p) throw new ErrorApi('Otro domiciliario ya tomó este pedido', 409);
  return vista(p);
}));
const mio = async req => {
  const p = await Pedido.findOne({ _id: req.params.id, empresa: req.empresa._id, domiciliario: req.usuario._id }).lean();
  if (!p) throw new ErrorApi('El pedido no está asignado a ti', 404);
  return p;
};
r.post('/pedidos/:id/salir', manejar(async req => vista(await pedidos.cambiarEstado({ empresa: req.empresa, pais: req.pais, pedido: await mio(req), estado: 'en_camino', usuario: req.usuario, datos: { domiciliario: req.usuario._id } }))));
r.post('/pedidos/:id/entregar', limitar({ max: 10, clave: req => `${req.usuario._id}|${req.params.id}` }), manejar(async req => {
  let pedido = await mio(req);
  if (!pedido.pagado) {
    const c = await Cobro.findOne({ pedido: pedido._id, estado: 'aprobado', ventaUuid: { $in: [null, ''] } }).lean();
    if (c) { await amarrar(c); pedido = { ...pedido, pagado: true, cobro: c._id, medioPago: c.medio, tipoPago: 'datafono' }; }
  }
  // Factura: el cliente decide en la puerta. consumidorFinal → sin datos; adquiriente → a su nombre;
  // sin nada se respeta lo que pidió al hacer el pedido.
  const a = req.body.adquiriente;
  if (req.body.consumidorFinal) pedido = { ...pedido, adquiriente: undefined };
  else if (a) {
    const ad = { tipoDocumento: String(a.tipoDocumento || '').slice(0, 10), documento: String(a.documento || '').trim().slice(0, 20), nombre: String(a.nombre || '').trim().slice(0, 120), correo: String(a.correo || '').trim().toLowerCase().slice(0, 120) };
    if (!ad.documento || !ad.nombre) throw new ErrorApi('Para la factura a su nombre se necesitan documento y nombre');
    if (ad.correo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ad.correo)) throw new ErrorApi('El correo para la factura no es válido');
    if (!(req.pais.tiposDocumento || []).some(t => t.codigo === ad.tipoDocumento)) throw new ErrorApi('Tipo de documento inválido');
    pedido = { ...pedido, adquiriente: ad };
  }
  const cob = pedido.cobro ? await Cobro.findById(pedido.cobro).select('autorizacion').lean() : null;
  const p = await pedidos.cambiarEstado({ empresa: req.empresa, pais: req.pais, pedido, estado: 'entregado', usuario: req.usuario, datos: { pin: req.body.pin, referencia: req.body.referencia || cob?.autorizacion } });
  if (!(await Pedido.exists({ domiciliario: req.usuario._id, estado: 'en_camino' }))) await Usuario.updateOne({ _id: req.usuario._id }, { $unset: { ubicacion: 1 } });
  return vista(p);
}));
// Cobro en el datáfono que lleva el domiciliario, por el total real del pedido
const suyo = async req => {
  const c = await Cobro.findOne({ _id: req.params.id, empresa: req.empresa._id, creadoPor: req.usuario._id }).lean();
  if (!c?.pedido) throw new ErrorApi('Cobro no encontrado', 404);
  return c;
};
// Al aprobarse queda en el pedido (si se cierra la app, la entrega lo encuentra). Si el cliente
// iba a pagar en efectivo y pagó con tarjeta, el pedido pasa a tarjeta: no cuenta en su efectivo.
const amarrar = async c => { if (c.estado === 'aprobado') await Pedido.updateOne({ _id: c.pedido, pagado: false }, { pagado: true, cobro: c._id, medioPago: c.medio, tipoPago: 'datafono' }); return c; };
// Medio de datáfono de la empresa (el de domicilios; si no, el de la caja)
const medioDatafono = req => {
  for (const canal of ['domicilio', 'caja']) { const m = mediosDe(req.empresa, req.pais, canal).find(x => x.tipo === 'datafono'); if (m) return { m, canal }; }
  throw new ErrorApi('La tarjeta no está activa en los medios de pago');
};
r.post('/pedidos/:id/cobro', manejar(async req => {
  const p = await mio(req);
  if (p.estado !== 'en_camino') throw new ErrorApi('Primero sal con el pedido');
  if (p.pagado) throw new ErrorApi('El pedido ya está pagado', 409);
  if (p.tipoPago === 'qr') throw new ErrorApi('Este pedido se paga por QR');
  const { m, canal } = medioDatafono(req);   // sirve aunque el pedido dijera efectivo: el cliente cambió de idea
  return cobros.crear({ empresa: req.empresa, pais: req.pais, medio: m.codigo, monto: p.total, pedido: p._id, domiciliario: req.usuario._id, usuario: req.usuario._id, canal });
}));
r.get('/cobros/:id', manejar(async req => { const c = await suyo(req); const r = await cobros.consultar(req.empresa._id, c._id); return amarrar({ ...r, pedido: c.pedido }); }));
r.post('/cobros/:id/cancelar', manejar(async req => { const c = await suyo(req); const r = await cobros.cancelar(req.empresa._id, c._id); return amarrar({ ...r, pedido: c.pedido }); }));

// Ubicación: se guarda solo la última y solo si lleva un pedido
r.post('/ubicacion', manejar(async req => {
  if (!geo.puntoValido(req.body)) throw new ErrorApi('Ubicación inválida');
  const activo = await Pedido.exists({ domiciliario: req.usuario._id, estado: 'en_camino' });
  if (activo) await Usuario.updateOne({ _id: req.usuario._id }, { ubicacion: { lat: Number(req.body.lat), lng: Number(req.body.lng), en: new Date() } });
  return { enRuta: !!activo };
}));

module.exports = r;
