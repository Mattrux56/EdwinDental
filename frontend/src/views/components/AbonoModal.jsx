import { useMemo, useState } from 'react';
import styles from '../../styles/app.module.css';
import ds from '../../styles/ds.module.css';
import { formatEstimatedDate, formatMoney, formatRemisionNumber } from '../../utils/format.js';
import { cambiarSeleccion, repartirAbono, saldoDe } from '../../utils/abonos.js';
import DataTable from './DataTable.jsx';
import Modal, { useRequestClose } from './Modal.jsx';
import { Field } from './controls.jsx';
import { Button } from './ui.jsx';

/** Registrar un abono: se escribe la cantidad y se reparte entre las remisiones con saldo (automático o eligiéndolas) */
export default function AbonoModal({ cliente, remisiones, mes, saving, onClose, onConfirm }) {
  const [texto, setTexto] = useState(''); // solo dígitos
  const [prioridad, setPrioridad] = useState(null); // null = automático (por fecha); si no, ids elegidos en orden de preferencia
  return (
    <Modal
      title={`Abonar · ${cliente}`}
      subtitle="Escribe la cantidad. Se pagan primero las remisiones más antiguas, o elige tú cuáles."
      onClose={onClose}
      busy={saving}
      confirmClose={texto !== '' || prioridad !== null} // solo se pregunta si hay algo que perder
      className={styles.wideModal}
    >
      {mes && (
        <p className={styles.hint}>Solo se muestran las remisiones de {mes}. Para pagar primero las más antiguas del cliente, elige «Todas las cuentas» en el filtro de mes.</p>
      )}
      <AbonoForm
        remisiones={remisiones}
        texto={texto}
        setTexto={setTexto}
        prioridad={prioridad}
        setPrioridad={setPrioridad}
        saving={saving}
        onCancel={onClose}
        onConfirm={onConfirm}
      />
    </Modal>
  );
}

function AbonoForm({ remisiones, texto, setTexto, prioridad, setPrioridad, saving, onCancel, onConfirm }) {
  const requestClose = useRequestClose(onCancel);
  const monto = Number(texto || 0);

  const pendientes = useMemo(
    () => remisiones
      .filter((x) => !x.pagada && saldoDe(x) > 0)
      .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || a.numero - b.numero || a.tipo.localeCompare(b.tipo)),
    [remisiones],
  );
  const saldoTotal = pendientes.reduce((a, x) => a + saldoDe(x), 0);
  const excede = monto > saldoTotal;
  // Marcadas = las que reciben dinero; si la cantidad se pasa del saldo no se reparte nada
  const { aplicado, sinAsignar } = repartirAbono(pendientes, excede ? 0 : monto, prioridad);
  const puedeConfirmar = monto > 0 && !excede && sinAsignar === 0 && !saving;
  const completas = pendientes.filter((x) => aplicado.get(x.id) === saldoDe(x)).length;
  const parciales = aplicado.size - completas;

  const alternar = (id, marcada) => setPrioridad(cambiarSeleccion(pendientes, monto, prioridad, id, marcada));

  const columnas = [
    {
      key: 'marca', width: 44,
      header: <span className={ds.srOnly}>Elegir</span>,
      render: (x) => (
        <input
          type="checkbox"
          className={styles.checkPago}
          checked={aplicado.has(x.id)}
          onChange={(e) => alternar(x.id, e.target.checked)}
          disabled={saving || monto <= 0 || excede}
          aria-label={`Abonar a la remisión ${formatRemisionNumber(x)}`}
        />
      ),
    },
    { key: 'remision', width: 100, header: 'Remisión', render: (x) => formatRemisionNumber(x) },
    { key: 'fecha', width: 120, header: 'Fecha', render: (x) => formatEstimatedDate(x.fecha) },
    { key: 'paciente', header: 'Paciente', render: (x) => x.paciente || '—' },
    { key: 'saldo', width: 120, header: 'Saldo', align: 'right', className: styles.moneyCell, render: (x) => formatMoney(saldoDe(x)) },
    { key: 'abono', width: 120, header: 'Se abona', align: 'right', className: styles.moneyCell, render: (x) => (aplicado.has(x.id) ? formatMoney(aplicado.get(x.id)) : '—') },
    { key: 'queda', width: 120, header: 'Queda', align: 'right', className: styles.moneyCell, render: (x) => formatMoney(saldoDe(x) - (aplicado.get(x.id) ?? 0)) },
  ];

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (puedeConfirmar) onConfirm(monto, [...aplicado.keys()]);
      }}
    >
      <div className={ds.toolbar} style={{ padding: '0 0 12px', borderBottom: 0 }}>
        <Field label="Cantidad a abonar">
          <input
            className={styles.input}
            inputMode="numeric"
            autoComplete="off"
            autoFocus
            value={texto ? formatMoney(monto) : ''}
            // Al pegar «500.000,00» los decimales se descartan en vez de sumarse como cifras
            onChange={(e) => setTexto(e.target.value.replace(/,\d{1,2}\s*$/, '').replace(/\D/g, '').slice(0, 10))}
            placeholder={`Saldo pendiente: ${formatMoney(saldoTotal)}`}
            disabled={saving}
            aria-invalid={excede || undefined}
          />
        </Field>
        <div className={ds.toolbarEnd} style={{ display: 'inline-flex', alignItems: 'center', gap: 12, fontSize: 14 }}>
          <span>{prioridad ? 'Selección manual: la que marques recibe primero' : 'Selección automática por fecha'}</span>
          {prioridad && <Button size="sm" onClick={() => setPrioridad(null)} disabled={saving}>Volver a automático</Button>}
        </div>
      </div>

      {excede && <p className={styles.splitError} role="alert">La cantidad supera el saldo pendiente ({formatMoney(saldoTotal)}).</p>}
      {!excede && monto > 0 && sinAsignar > 0 && (
        <p className={styles.splitError} role="alert">Faltan {formatMoney(sinAsignar)} por asignar: marca otra remisión.</p>
      )}

      <DataTable variant="mini" columns={columnas} rows={pendientes} empty={{ title: 'No hay remisiones con saldo' }} />

      <div className={styles.cuentaFooter}>
        <span>
          Abono <strong>{formatMoney(monto)}</strong>
          {!excede && ` · ${completas} ${completas === 1 ? 'queda pagada' : 'quedan pagadas'}`}
          {parciales > 0 && ` · ${parciales} con abono parcial`}
        </span>
        <div className={styles.formActions} style={{ margin: 0 }}>
          <Button onClick={requestClose} disabled={saving}>Cancelar</Button>
          <Button type="submit" variant="primary" icon="check" disabled={!puedeConfirmar}>
            {saving ? 'Guardando…' : 'Confirmar abono'}
          </Button>
        </div>
      </div>
    </form>
  );
}
