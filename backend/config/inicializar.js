const Usuario = require('../models/Usuario');
const Pais = require('../models/Pais');
const { PAISES } = require('../utils/paises');

// En cada arranque: países (solo los que falten, nunca pisa lo editado por
// Katú) y el superusuario de soporte, oculto para las empresas.
module.exports = async () => {
  await require('../utils/suscripciones').sembrarPlanes();
  for (const [codigo, datos] of Object.entries(PAISES)) {
    await Pais.updateOne({ codigo }, { $setOnInsert: { codigo, ...datos } }, { upsert: true });
  }
  // Países creados antes de existir "ofrecida": se ofrece donde ya hay proveedor
  await Pais.updateMany({ 'facturacion.ofrecida': { $exists: false } }, [{ $set: { 'facturacion.ofrecida': { $gt: [{ $strLenCP: { $ifNull: ['$facturacion.proveedor', ''] } }, 0] } } }]);
  // Medios v2 (2026-11-28): Efectivo, Tarjeta (datáfono propio), Fiado y Nequi con
  // KatuPay pendiente. Una sola vez por país (versionMedios): luego manda Admin → Países.
  // Solo toca mediosPago (sin validar el resto del país) y nunca detiene el arranque.
  for (const p of await Pais.find({ $or: [{ versionMedios: { $lt: 2 } }, { versionMedios: { $exists: false } }] }).lean()) {
    try {
      const medios = (p.mediosPago || []).filter(m => !['qr_tarjeta', 'transferencia'].includes(m.codigo)).map(m => {
        const o = { ...m, estado: m.estado || 'activo' };
        if (o.codigo === 'datafono' && o.nombre === 'Datáfono') o.nombre = 'Tarjeta (datáfono)';
        if (o.codigo === 'qr_nequi') Object.assign(o, { nombre: 'Nequi', estado: 'proximamente' });
        return o;
      });
      await Pais.collection.updateOne({ _id: p._id }, { $set: { mediosPago: medios, versionMedios: 2 } });
    } catch (e) { console.error(`[inicializar] medios de ${p.codigo}:`, e.message); }
  }

  const correo = (process.env.KATU_ADMIN_EMAIL || 'katu@katulatam.com').toLowerCase();
  if (await Usuario.exists({ correo })) return;
  if (!process.env.KATU_ADMIN_PASSWORD) {
    console.warn('KATU_ADMIN_PASSWORD no definido: no se creó el superusuario');
    return;
  }
  await Usuario.create({ nombre: 'Katú', correo, password: process.env.KATU_ADMIN_PASSWORD, rol: 'super', oculto: true });
  console.log(`Superusuario creado: ${correo}`);
};
