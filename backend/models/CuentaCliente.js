const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { capitalizarNombre } = require('../utils/texto');

// Cuenta de la app / tienda en línea. Sirve para varias empresas del mismo
// país: en cada una se enlaza a un Cliente (utils/pedidos.js clienteDeCuenta).
// Con un cliente que YA existe en la tienda se une sola solo si coinciden celular
// y documento, o si coincide el celular y esa ficha no tiene nada que robar
// (puntos, cupo o deuda). Si no, se une en la caja leyendo el QR (`codigo`).
// Los datos de facturación (documento y correo) se piden al registrarse.
const cuentaSchema = new mongoose.Schema({
  pais:     { type: String, required: true, uppercase: true },
  nombre:   { type: String, required: true, trim: true, set: capitalizarNombre },
  telefono: { type: String, required: true, trim: true },
  correo:   { type: String, trim: true, lowercase: true, default: '' },
  tipoDocumento: { type: String, default: '' },
  documento: { type: String, trim: true, default: '' },
  password: { type: String, required: true, select: false },
  // ¿Olvidaste tu contraseña?: código de 6 dígitos al correo (se guarda su hash)
  recuperacion: { type: { hash: String, vence: Date, intentos: Number }, select: false, default: undefined },
  codigo:   { type: String, unique: true },
  direcciones: [{ alias: String, direccion: String, detalle: String, lat: Number, lng: Number }],
  aceptaDatos: { type: Boolean, default: false },
  estado:   { type: Boolean, default: true },
}, { timestamps: true });
cuentaSchema.index({ pais: 1, telefono: 1 }, { unique: true });
cuentaSchema.pre('save', async function (next) {
  if (this.isModified('password')) this.password = await bcrypt.hash(this.password, 12);
  next();
});
cuentaSchema.methods.compararPassword = function (c) { return bcrypt.compare(String(c || ''), this.password); };

module.exports = mongoose.model('CuentaCliente', cuentaSchema);
