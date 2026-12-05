import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { api } from '../api/client';
import { Campo } from './ui';
import { C } from '../utils/tema';

// Datos para la factura electrónica a nombre del cliente: tipo y número de documento
// y correo. Los tipos de documento salen del país (GET /tienda/paises).
let paises = null;
export function useTiposDocumento(pais) {
  const [tipos, setTipos] = useState([]);
  useEffect(() => {
    let vivo = true;
    paises = paises || api('/tienda/paises').then(r => (r.success ? r.data : [])).catch(() => []);
    paises.then(l => { if (vivo) setTipos(l.find(p => p.codigo === pais)?.tiposDocumento || []); });
    return () => { vivo = false; };
  }, [pais]);
  return tipos;
}

export default function CamposFactura({ pais, valor, cambiar }) {
  const tipos = useTiposDocumento(pais);
  const set = k => v => cambiar({ ...valor, [k]: v });
  useEffect(() => { if (tipos.length && !tipos.some(t => t.codigo === valor.tipoDocumento)) cambiar({ ...valor, tipoDocumento: tipos[0].codigo }); }, [tipos]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <View style={{ gap: 14 }}>
      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: 13, fontWeight: '600', color: C.texto2 }}>Tipo de documento</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {tipos.map(t => {
            const on = t.codigo === valor.tipoDocumento;
            return (
              <Pressable key={t.codigo} onPress={() => set('tipoDocumento')(t.codigo)} accessibilityRole="radio" accessibilityState={{ selected: on }}
                style={{ paddingHorizontal: 14, paddingVertical: 9, borderRadius: 999, borderWidth: 1, borderColor: on ? C.cian : C.linea, backgroundColor: on ? '#E6F7FA' : C.blanco }}>
                <Text style={{ color: on ? C.cian : C.texto, fontWeight: on ? '700' : '500' }}>{t.nombre}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      <Campo etiqueta="Número de documento" value={valor.documento} onChangeText={set('documento')} keyboardType="default" autoCapitalize="characters" autoCorrect={false} />
      <Campo etiqueta="Correo (te llega la factura electrónica)" value={valor.correo} onChangeText={set('correo')} autoCapitalize="none" keyboardType="email-address" autoComplete="email" />
    </View>
  );
}
