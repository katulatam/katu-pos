import { useState } from 'react';
import { Alert, ScrollView, Text } from 'react-native';
import { api } from '../../api/client';
import CamposFactura from '../../components/CamposFactura';
import { Aviso, Boton, Campo, Teclado } from '../../components/ui';
import { useSesion } from '../../context/SesionContext';
import { C } from '../../utils/tema';

// Mis datos: nombre, documento y correo para la factura electrónica. El celular no se
// cambia porque es con lo que ingresa. Se copian a su ficha en cada tienda.
export default function DatosScreen({ navigation }) {
  const { cuenta, ponerCuenta } = useSesion();
  const [nombre, setNombre] = useState(cuenta?.nombre || '');
  const [fx, setFx] = useState({ tipoDocumento: cuenta?.tipoDocumento || '', documento: cuenta?.documento || '', correo: cuenta?.correo || '' });
  const [cargando, setCargando] = useState(false);
  if (!cuenta) return null;

  const guardar = async () => {
    setCargando(true);
    const r = await api('/tienda/cuenta/datos', 'PUT', { nombre, ...fx });
    setCargando(false);
    if (!r.success) return Alert.alert('No se guardó', r.error);
    ponerCuenta(r.data);
    navigation.goBack();
  };
  return (
    <Teclado><ScrollView style={{ backgroundColor: C.fondo }} contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      {!cuenta.datosCompletos ? <Aviso>Completa tu documento y correo para recibir la factura electrónica de tus compras.</Aviso> : null}
      <Campo etiqueta="Nombre completo" value={nombre} onChangeText={setNombre} autoComplete="name" />
      <CamposFactura pais={cuenta.pais} valor={fx} cambiar={setFx} />
      <Campo etiqueta="Celular" value={cuenta.telefono} editable={false} style={{ color: C.texto3 }} />
      <Text style={{ color: C.texto3, fontSize: 12.5 }}>El celular es con el que ingresas y no se puede cambiar.</Text>
      <Boton titulo="Guardar" onPress={guardar} cargando={cargando} />
    </ScrollView></Teclado>
  );
}
