const mongoose = require('mongoose');

// Equipo de cobro autónomo que habla con la nube firmando cada petición (HMAC,
// mismo esquema de los kioscos de recarga de Katú).
const dispositivoSchema = new mongoose.Schema({
  empresa:  { type: mongoose.Schema.Types.ObjectId, ref: 'Empresa', required: true, index: true },
  sede:     { type: mongoose.Schema.Types.ObjectId, ref: 'Sede' },
  caja:     { type: mongoose.Schema.Types.ObjectId, ref: 'Caja' },
  // Datáfonos para domiciliarios (en vez de una caja): cada domiciliario toma uno al iniciar
  // el día desde su app; la asignación vence sola al terminar el día o al devolverlo.
  domicilios: { type: Boolean, default: false },
  usuario:  { type: mongoose.Schema.Types.ObjectId, ref: 'Usuario' },
  tomadoEn: Date,
  nombre:   { type: String, required: true, trim: true },
  tipo:     { type: String, enum: ['kiosco_efectivo', 'terminal'], required: true },
  deviceId: { type: String, required: true, unique: true, uppercase: true },
  secret:   { type: String, required: true, select: false },   // 32 bytes hex
  // katu: el equipo habla con /dispositivo/v1 · bold: datáfono Bold, Katú le envía el cobro por la API de Bold
  proveedor: { type: String, enum: ['katu', 'bold'], default: 'katu' },
  serial:   { type: String, default: '', trim: true },          // bold: terminal_serial
  modelo:   { type: String, default: '', trim: true },          // bold: terminal_model (N86…)
  ultimaConexion: Date,
  activo:   { type: Boolean, default: true },
}, { timestamps: true });

module.exports = mongoose.model('Dispositivo', dispositivoSchema);
