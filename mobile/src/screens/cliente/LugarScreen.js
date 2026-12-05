import { useRef, useState } from 'react';
import { Alert, ScrollView, Text } from 'react-native';
import * as Location from 'expo-location';
import Mapa from '../../components/Mapa';
import BuscadorDireccion, { avisoPrecision } from '../../components/BuscadorDireccion';
import { Aviso, Boton, Campo, Teclado } from '../../components/ui';
import { api } from '../../api/client';
import { useSesion } from '../../context/SesionContext';
import { C } from '../../utils/tema';

// ¿Dónde estás? Busca la dirección (Google vía Katú), usa el GPS o toca el mapa, y
// confirma arrastrando el pin hasta la puerta: se guarda el punto confirmado.
// Al mover el pin se propone la dirección de ese punto, salvo que la hayas escrito tú.
export default function LugarScreen({ navigation }) {
  const { lugar, ponerLugar, pais } = useSesion();
  const [p, setP] = useState(lugar ? { lat: lugar.lat, lng: lugar.lng } : null);
  const [centro] = useState(lugar || { lat: 4.65, lng: -74.06 });   // fijo: el pin se mueve sin recargar el mapa
  const [direccion, setDireccion] = useState(lugar?.direccion || '');
  const [detalle, setDetalle] = useState(lugar?.detalle || '');
  const [precision, setPrecision] = useState('');
  const [cargando, setCargando] = useState(false);
  const aMano = useRef(!!lugar?.direccion);

  const proponer = async q => {
    if (aMano.current) return;
    const r = await api(`/geo/publico/inversa?lat=${q.lat}&lng=${q.lng}&pais=${encodeURIComponent(pais || '')}`);
    if (r.success && r.data && !aMano.current) setDireccion(r.data.corta || r.data.nombre);
  };
  const moverPin = q => { setP(q); setPrecision(''); proponer(q); };   // tocado o arrastrado en el mapa
  const ubicar = async () => {
    setCargando(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') return Alert.alert('Ubicación', 'Sin permiso de ubicación puedes buscar tu dirección o tocar el mapa.');
      const g = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      moverPin({ lat: g.coords.latitude, lng: g.coords.longitude });
    } catch { Alert.alert('Ubicación', 'No se pudo obtener. Busca tu dirección o toca el mapa.'); } finally { setCargando(false); }
  };
  const elegida = l => { setP({ lat: l.lat, lng: l.lng }); setPrecision(l.precision); setDireccion(l.corta || l.nombre); aMano.current = false; };
  const guardar = async () => {
    if (!p) return Alert.alert('Falta el punto', 'Busca tu dirección, usa tu ubicación o toca el mapa.');
    if (!direccion.trim()) return Alert.alert('Falta la dirección', 'Escribe la dirección para el domiciliario.');
    await ponerLugar({ ...p, direccion: direccion.trim(), detalle: detalle.trim() });
    navigation.goBack();
  };
  const aviso = avisoPrecision(precision);
  return (
    <Teclado><ScrollView style={{ backgroundColor: C.fondo }} contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <BuscadorDireccion pais={pais} cerca={p || lugar} alElegir={elegida} />
      <Mapa centro={centro} elegir={moverPin} pin={p} alto={300} />
      {aviso ? <Aviso>{aviso}</Aviso> : p ? <Text style={{ color: C.texto2, fontSize: 12.5 }}>Arrastra el pin hasta tu puerta para que el domiciliario llegue exacto.</Text> : <Aviso>Busca tu dirección, usa tu ubicación o toca el mapa para marcar el punto de entrega.</Aviso>}
      <Boton tipo="s" icono="locate" titulo="Usar mi ubicación" onPress={ubicar} cargando={cargando} />
      <Campo etiqueta="Dirección" value={direccion} onChangeText={v => { aMano.current = true; setDireccion(v); }} />
      <Campo etiqueta="Apartamento, torre, indicaciones" value={detalle} onChangeText={setDetalle} />
      <Boton titulo="Confirmar punto" onPress={guardar} />
    </ScrollView></Teclado>
  );
}
