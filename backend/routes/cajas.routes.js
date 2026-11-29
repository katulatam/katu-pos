const Caja = require('../models/Caja');
const Sede = require('../models/Sede');
const Turno = require('../models/Turno');
const { ErrorApi } = require('../utils/contexto');

module.exports = require('../utils/rutasCrud')(require('../utils/crud')(Caja, {
  campos: ['nombre', 'tipo', 'sede', 'bascula', 'impresora', 'agenteUrl', 'activo'], poblar: { path: 'sede', select: 'nombre' },
  validar: async (d, req) => {
    if (d.sede && !(await Sede.exists({ _id: d.sede, empresa: req.empresa._id }))) throw new ErrorApi('La sede no existe');
    if (d.agenteUrl && !/^wss?:\/\//i.test(d.agenteUrl)) throw new ErrorApi('La dirección del agente empieza por ws:// o wss://');
    if (d.bascula?.expresion) { try { new RegExp(d.bascula.expresion); } catch { throw new ErrorApi('La expresión de la báscula no es válida'); } }
    if (d.impresora?.modo === 'plugin') {
      if (!String(d.impresora.nombre || '').trim()) throw new ErrorApi('Escribe el nombre de la impresora tal como aparece en Windows');
      if (d.impresora.pluginUrl && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/i.test(d.impresora.pluginUrl)) throw new ErrorApi('El plugin de impresión debe estar en este equipo: http://localhost:4567');
    }
  },
  enUso: async (id) => (await Turno.exists({ caja: id }) ? 'La caja tiene turnos registrados: desactívala en lugar de eliminarla' : null),
}));
