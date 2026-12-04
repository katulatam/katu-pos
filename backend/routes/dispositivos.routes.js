const r = require('express').Router();
const c = require('../controllers/dispositivos.controller');
const { proteger, autorizar, requiereEmpresa } = require('../middleware/auth');

r.use(proteger, requiereEmpresa, autorizar('admin'));
r.get('/', c.listar);
r.get('/bold', c.verBold);
r.put('/bold', c.guardarBold);
r.get('/bold/terminales', c.terminalesBold);
r.get('/bold/aprobados-tarde', c.aprobadosTarde);
r.post('/', c.crear);
r.put('/:id', c.actualizar);
r.post('/:id/regenerar', c.regenerar);
r.post('/:id/liberar', c.liberar);

module.exports = r;
