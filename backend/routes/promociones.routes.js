const Promocion = require('../models/Promocion');
const { ErrorApi, manejar } = require('../utils/contexto');
const { autorizar } = require('../middleware/auth');
const promos = require('../utils/promociones');

const r = require('../utils/rutasCrud')(require('../utils/crud')(Promocion, {
  campos: ['nombre', 'tipo', 'valor', 'lleva', 'paga', 'alcance', 'objetivos', 'excluirCategorias', 'excluirProductos', 'desde', 'hasta', 'horaDesde', 'horaHasta', 'dias', 'activo'], orden: { createdAt: -1 },
  validar: async d => {
    if (d.tipo === 'nxm' && !(Number(d.lleva) > Number(d.paga) && Number(d.paga) >= 0)) throw new ErrorApi('En "lleva N paga M", N debe ser mayor que M');
    if (d.tipo === 'porcentaje' && !(Number(d.valor) > 0 && Number(d.valor) <= 100)) throw new ErrorApi('El porcentaje va de 1 a 100');
    if (d.alcance && d.alcance !== 'todo' && !(d.objetivos || []).length) throw new ErrorApi('Elige al menos un producto o categoría');
    if (d.horaDesde && d.horaHasta && d.horaDesde >= d.horaHasta) throw new ErrorApi('La hora de inicio debe ser antes de la hora final');
  },
}));

// Antes de guardar: productos que toca y cuáles quedarían por debajo de su costo
r.post('/revisar', autorizar('admin'), manejar(req => promos.revisar(req.empresa, req.body || {})));
// Resultados de una promoción (?desde=AAAA-MM-DD&hasta=AAAA-MM-DD; por defecto los últimos 30 días)
r.get('/:id/resultados', autorizar('admin', 'supervisor'), manejar(async req => {
  if (!/^[a-f\d]{24}$/i.test(req.params.id)) throw new ErrorApi('Promoción no encontrada', 404);
  const p = await Promocion.findOne({ _id: req.params.id, empresa: req.empresa._id }).lean();
  if (!p) throw new ErrorApi('Promoción no encontrada', 404);
  return promos.resultados(req.empresa, p, req.query);
}));

module.exports = r;
