const crypto = require('crypto');
const Dispositivo = require('../models/Dispositivo');
const Caja = require('../models/Caja');
const Empresa = require('../models/Empresa');
const Cobro = require('../models/Cobro');
const bold = require('../utils/bold');
const { manejar, ErrorApi, rangoUtc } = require('../utils/contexto');

// En los de domiciliarios, `usuario` solo se muestra si lo tomó hoy (la asignación vence con el día)
exports.listar = manejar(async req => {
  const hoy = rangoUtc(req.empresa).$gte;
  const l = await Dispositivo.find({ empresa: req.empresa._id }).populate('caja', 'nombre').populate('usuario', 'nombre').sort({ nombre: 1 }).lean();
  return l.map(d => (d.domicilios && !(d.tomadoEn >= hoy) ? { ...d, usuario: null } : d));
});
// Un datáfono va en una caja O es para domiciliarios, nunca ambos
exports.liberar = manejar(async req => {
  const d = await Dispositivo.findOneAndUpdate({ _id: req.params.id, empresa: req.empresa._id }, { $unset: { usuario: 1, tomadoEn: 1 } }, { new: true }).lean();
  if (!d) throw new ErrorApi('Equipo no encontrado', 404);
  return { liberado: true };
});

// ── Bold ── La llave y el secreto se escriben, nunca se leen.
const webhookBold = req => `${String(process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '')}/api/v1/bold/webhook/${req.empresa._id}`;
exports.verBold = manejar(async req => {
  const e = await Empresa.findById(req.empresa._id).select('+bold.llave +bold.secreto').lean();
  const b = e.bold || {};
  return { disponible: req.pais.moneda === 'COP', ambiente: b.ambiente || 'produccion', correo: b.correo || '', metodo: b.metodo ?? 'POS', llaveConfigurada: !!b.llave, secretoConfigurado: !!b.secreto, webhook: webhookBold(req) };
});
exports.guardarBold = manejar(async req => {
  if (req.pais.moneda !== 'COP') throw new ErrorApi('Bold solo está disponible en Colombia');
  const { llave, secreto, ambiente, correo, metodo } = req.body;
  if (correo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) throw new ErrorApi('Correo inválido');
  const set = { 'bold.ambiente': ambiente === 'pruebas' ? 'pruebas' : 'produccion', 'bold.correo': String(correo || '').trim().toLowerCase(), 'bold.metodo': ['POS', ''].includes(metodo) ? metodo : 'POS' };
  if (llave) set['bold.llave'] = String(llave).trim();
  if (secreto) set['bold.secreto'] = String(secreto).trim();
  await Empresa.updateOne({ _id: req.empresa._id }, { $set: set });
  // Prueba la llave de una vez
  try { return { guardado: true, terminales: await bold.terminales(req.empresa._id) }; }
  catch (e) { return { guardado: true, error: e.message }; }
});
exports.terminalesBold = manejar(async req => {
  const [terminales, metodos, ya] = await Promise.all([bold.terminales(req.empresa._id), bold.metodos(req.empresa._id).catch(() => []), Dispositivo.find({ empresa: req.empresa._id, proveedor: 'bold' }).select('serial').lean()]);
  const usados = new Set(ya.map(d => d.serial));
  return { terminales: terminales.map(t => ({ ...t, agregado: usados.has(t.serial) })), metodos };
});
exports.aprobadosTarde = manejar(async req => Cobro.find({ empresa: req.empresa._id, aprobadoTarde: true, ventaUuid: { $in: [null, ''] } }).select('referencia monto autorizacion detalle createdAt caja').populate('caja', 'nombre').sort({ createdAt: -1 }).limit(50).lean());
// El secreto se muestra UNA sola vez (al crear o regenerar)
exports.crear = manejar(async req => {
  const { nombre, tipo, caja, proveedor, serial, modelo } = req.body;
  const domicilios = !caja && !!req.body.domicilios;
  if (domicilios && tipo !== 'terminal') throw new ErrorApi('Solo los datáfonos pueden ser para domiciliarios');
  const esBold = proveedor === 'bold';
  if (esBold) {
    if (tipo !== 'terminal') throw new ErrorApi('Bold solo aplica a datáfonos');
    if (!serial) throw new ErrorApi('Elige el datáfono Bold');
    if (await Dispositivo.exists({ empresa: req.empresa._id, proveedor: 'bold', serial })) throw new ErrorApi('Ese datáfono Bold ya está agregado');
  }
  const c = caja ? await Caja.findOne({ _id: caja, empresa: req.empresa._id }).lean() : null;
  if (caja && !c) throw new ErrorApi('La caja no existe');
  const secret = crypto.randomBytes(32).toString('hex');
  const d = await Dispositivo.create({ empresa: req.empresa._id, nombre, tipo, caja: c?._id, domicilios, sede: c?.sede, secret, deviceId: `${esBold ? 'BOLD' : tipo === 'terminal' ? 'TRM' : 'KSK'}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`, ...(esBold && { proveedor: 'bold', serial: String(serial).trim(), modelo: String(modelo || '').trim() }) });
  return esBold ? { _id: d._id, deviceId: d.deviceId } : { _id: d._id, deviceId: d.deviceId, secret };
});
exports.actualizar = manejar(async req => {
  const d = await Dispositivo.findOne({ _id: req.params.id, empresa: req.empresa._id });
  if (!d) throw new ErrorApi('Equipo no encontrado', 404);
  if (req.body.nombre) d.nombre = req.body.nombre;
  if (req.body.activo !== undefined) d.activo = !!req.body.activo;
  if (req.body.caja !== undefined || req.body.domicilios !== undefined) {
    const c = req.body.caja ? await Caja.findOne({ _id: req.body.caja, empresa: req.empresa._id }).lean() : null;
    if (req.body.caja && !c) throw new ErrorApi('La caja no existe');
    const dom = !c && !!req.body.domicilios;
    if (dom && d.tipo !== 'terminal') throw new ErrorApi('Solo los datáfonos pueden ser para domiciliarios');
    d.caja = c?._id; d.sede = c?.sede; d.domicilios = dom;
    if (!dom) { d.usuario = undefined; d.tomadoEn = undefined; }
  }
  await d.save();
  const o = d.toObject(); delete o.secret;
  return o;
});
exports.regenerar = manejar(async req => {
  const secret = crypto.randomBytes(32).toString('hex');
  const d = await Dispositivo.findOneAndUpdate({ _id: req.params.id, empresa: req.empresa._id }, { secret }, { new: true }).lean();
  if (!d) throw new ErrorApi('Equipo no encontrado', 404);
  return { _id: d._id, deviceId: d.deviceId, secret };
});
