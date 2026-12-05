/** Lo que aún debe una remisión de la cuenta */
export const saldoDe = (r) => (r.pagada ? 0 : r.total - (r.abonado ?? 0));

/**
 * Reparte `monto` entre las remisiones (ya ordenadas de la más antigua a la más reciente).
 * `prioridad` es null en automático (por fecha), o los ids elegidos a mano en orden de preferencia.
 * Devuelve cuánto recibe cada una (solo las que reciben algo, en el orden en que se pagan) y lo que queda sin asignar.
 */
export function repartirAbono(ordenadas, monto, prioridad = null) {
  const porId = new Map(ordenadas.map((r) => [r.id, r]));
  const fila = prioridad ? prioridad.map((id) => porId.get(id)).filter(Boolean) : ordenadas;
  const aplicado = new Map();
  let resto = monto;
  for (const r of fila) {
    const parte = Math.min(resto, saldoDe(r));
    if (parte <= 0) continue;
    aplicado.set(r.id, parte);
    resto -= parte;
  }
  return { aplicado, sinAsignar: resto };
}

/**
 * Prioridad que resulta de marcar o desmarcar una remisión a mano. La recién marcada recibe el dinero primero,
 * salvo que aún sobre dinero sin asignar: entonces va al final y toma el sobrante sin quitarle a las demás.
 * Solo quedan las que reciben algo.
 */
export function cambiarSeleccion(ordenadas, monto, prioridad, id, marcada) {
  const { aplicado, sinAsignar } = repartirAbono(ordenadas, monto, prioridad);
  const actuales = [...aplicado.keys()].filter((x) => x !== id);
  if (!marcada) return actuales;
  const nueva = sinAsignar > 0 ? [...actuales, id] : [id, ...actuales];
  return [...repartirAbono(ordenadas, monto, nueva).aplicado.keys()];
}
