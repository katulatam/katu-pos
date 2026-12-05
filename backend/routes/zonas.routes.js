const Zona = require('../models/Zona');
const Sede = require('../models/Sede');
const geo = require('../utils/geo');
const { ErrorApi } = require('../utils/contexto');

const r = require('../utils/rutasCrud')(require('../utils/crud')(Zona, {
  campos: ['sede', 'nombre', 'tipo', 'centro', 'radioM', 'poligono', 'color', 'tarifaBase', 'kmIncluidos', 'tarifaKm', 'gratisDesde', 'pedidoMinimo', 'minutos', 'dias', 'horaDesde', 'horaHasta', 'prioridad', 'activo'], orden: { prioridad: 1, nombre: 1 },
  validar: async (d, req, doc) => {
    const z = { ...(doc ? doc.toObject() : {}), ...d };
    if (!z.sede || !(await Sede.exists({ _id: z.sede, empresa: req.empresa._id }))) throw new ErrorApi('La sede no existe');
    if (z.tipo === 'poligono') { if (!(z.poligono?.length >= 3) || !z.poligono.every(geo.puntoValido)) throw new ErrorApi('Dibuja al menos 3 puntos del polígono'); }
    else if (!geo.puntoValido(z.centro) || !(z.radioM >= 50 && z.radioM <= 100000)) throw new ErrorApi('Marca el centro y un radio entre 50 m y 100 km');
  },
}), { modulo: 'domicilios' });

// Buscar una dirección para ubicarla en el mapa (cerca de la sede, en el país de la empresa)
const { autorizar } = require('../middleware/auth');
const limitar = require('../middleware/limitar');
const { manejar } = require('../utils/contexto');
const geocodificar = require('../utils/geocodificar');
r.get('/geocodificar', autorizar('admin', 'supervisor'), limitar({ max: 30, clave: req => String(req.usuario._id) }), manejar(async req => {
  const sede = req.query.sede ? await Sede.findOne({ _id: req.query.sede, empresa: req.empresa._id }).select('ciudad ubicacion').lean() : null;
  try { return await geocodificar.buscar(req.query.q, { pais: req.pais.codigo, ciudad: sede?.ciudad, cerca: sede?.ubicacion?.lat ? sede.ubicacion : null }); }
  catch (e) { console.error('[geocodificar]', e.message); throw new ErrorApi('El buscador de direcciones no respondió. Intenta de nuevo o toca el mapa.', 502); }
}));

module.exports = r;
