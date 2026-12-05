import { useEffect, useMemo, useState } from 'react';
import styles from '../../styles/app.module.css';
import ds from '../../styles/ds.module.css';
import { formatEstimatedDate, formatMoney, formatRemisionNumber } from '../../utils/format.js';
import { remisionesService } from '../../services/remisiones.service.js';
import AbonoModal from './AbonoModal.jsx';
import DataTable from './DataTable.jsx';
import { Icon } from './Icon.jsx';
import Modal, { ConfirmModal, useRequestClose } from './Modal.jsx';
import RemisionDetailModal from './RemisionDetailModal.jsx';
import { ariaSort, Field, Segmented, SortHeader } from './controls.jsx';
import { Button, PagoBadge } from './ui.jsx';

/** Cancelar pasa por la ventana, para que pida confirmación igual que la X, Escape y el clic fuera */
function CancelarButton({ onClose, disabled }) {
  const requestClose = useRequestClose(onClose);
  return <Button onClick={requestClose} disabled={disabled}>Cancelar</Button>;
}

/** Remisiones de un cliente en el mes: se marca cuáles están pagadas y se guarda con «Confirmar remisiones» */
export default function CuentaCobroModal({ cuenta, periodo, porMes, saving, onClose, onConfirm, onAbonar, onQuitarAbono, onOpenCase, showToast }) {
  const [abonando, setAbonando] = useState(false);
  const [confirmarPendientes, setConfirmarPendientes] = useState(false);
  const [quitarTarget, setQuitarTarget] = useState(null);
  const [remisionAbierta, setRemisionAbierta] = useState(null);
  const [cargandoId, setCargandoId] = useState(null);
  const [recientesPrimero, setRecientesPrimero] = useState(true);
  const [filtroPago, setFiltroPago] = useState('Todas'); // Todas | Pagadas | Pendientes
  const original = useMemo(() => new Set(cuenta.remisiones.filter((x) => x.pagada).map((x) => x.id)), [cuenta]);
  const [pagadas, setPagadas] = useState(() => new Set(original));
  useEffect(() => setPagadas(new Set(original)), [original]); // tras un abono llegan datos nuevos del servidor
  // El filtro usa el estado que muestra cada fila (incluidas las marcas aún sin confirmar)
  const filas = useMemo(() => {
    const sentido = recientesPrimero ? -1 : 1;
    return cuenta.remisiones
      .filter((x) => filtroPago === 'Todas' || (filtroPago === 'Pagadas') === pagadas.has(x.id))
      .sort((a, b) => sentido * (String(a.fecha).localeCompare(String(b.fecha)) || a.numero - b.numero));
  }, [cuenta.remisiones, recientesPrimero, filtroPago, pagadas]);

  const todas = pagadas.size === cuenta.remisiones.length;
  const cambios = pagadas.size !== original.size || [...pagadas].some((id) => !original.has(id));
  const abonadoDe = (x) => (pagadas.has(x.id) ? 0 : x.abonado);
  const totalPagado = cuenta.remisiones.reduce((a, x) => a + (pagadas.has(x.id) ? x.total : abonadoDe(x)), 0);
  const conSaldo = cuenta.remisiones.some((x) => !x.pagada);
  const vuelvenAPendiente = [...original].filter((id) => !pagadas.has(id)).length;

  const alternar = (id, marcada) => {
    setPagadas((actuales) => {
      const siguiente = new Set(actuales);
      if (marcada) siguiente.add(id);
      else siguiente.delete(id);
      return siguiente;
    });
  };

  /** La cuenta solo trae el resumen de cada remisión: el detalle completo se pide al abrirla */
  const verRemision = async (id) => {
    if (cargandoId !== null) return;
    setCargandoId(id);
    try {
      setRemisionAbierta(await remisionesService.get(id));
    } catch (reason) {
      showToast?.('error', reason.message);
    } finally {
      setCargandoId(null);
    }
  };

  const columnas = [
    {
      key: 'marca', width: 36,
      header: <span className={ds.srOnly}>Pagada</span>,
      render: (x) => (
        <input
          type="checkbox"
          className={styles.checkPago}
          checked={pagadas.has(x.id)}
          onChange={(e) => alternar(x.id, e.target.checked)}
          onClick={(e) => e.stopPropagation()} // marcar como pagada no abre la remisión
          disabled={saving}
          aria-label={`Remisión ${formatRemisionNumber(x)} pagada`}
        />
      ),
    },
    {
      key: 'pagada', width: 132,
      header: 'Estado',
      render: (x) => <PagoBadge estado={pagadas.has(x.id) ? 'Pagada' : abonadoDe(x) > 0 ? 'Pago parcial' : 'Pendiente'} />,
    },
    { key: 'remision', width: 100, header: 'Remisión', render: (x) => (cargandoId === x.id ? 'Abriendo…' : formatRemisionNumber(x)) },
    {
      key: 'fecha', width: 120,
      headerProps: { 'aria-sort': ariaSort(recientesPrimero ? 'desc' : 'asc') },
      header: (
        <SortHeader
          direccion={recientesPrimero ? 'desc' : 'asc'}
          onClick={() => setRecientesPrimero((valor) => !valor)}
          title={recientesPrimero ? 'Más recientes primero. Clic para ordenar de la más antigua' : 'Más antiguas primero. Clic para ordenar de la más reciente'}
        >
          Fecha
        </SortHeader>
      ),
      render: (x) => formatEstimatedDate(x.fecha),
    },
    { key: 'doctor', width: 200, header: 'Doctor', render: (x) => x.doctor || '—' },
    { key: 'paciente', header: 'Paciente', render: (x) => x.paciente || '—' },
    { key: 'orden', width: 100, header: 'Orden', headerProps: { title: 'Orden de trabajo' }, render: (x) => x.ordenTrabajo || x.noOrden || '—' },
    { key: 'valor', width: 130, header: 'Valor', align: 'right', className: styles.moneyCell, render: (x) => formatMoney(x.total) },
    {
      key: 'saldo', width: 160, header: 'Saldo', align: 'right', className: styles.moneyCell,
      render: (x) => (
        <span className={styles.saldoCelda}>
          {abonadoDe(x) > 0 && (
            <button
              type="button"
              className={styles.quitarAbono}
              onClick={(e) => { e.stopPropagation(); setQuitarTarget(x); }}
              disabled={saving || cambios}
              title="Quitar abono"
              aria-label={`Quitar abono de la remisión ${formatRemisionNumber(x)}`}
            >
              <Icon name="close" size={14} />
            </button>
          )}
          {formatMoney(pagadas.has(x.id) ? 0 : x.total - x.abonado)}
        </span>
      ),
    },
  ];

  return (
    <Modal
      title={cuenta.cliente}
      subtitle={`Remisiones de ${periodo}. Marca las que ya están pagadas y confirma.`}
      onClose={onClose}
      busy={saving}
      confirmClose={cambios} // con marcas sin guardar, al salir pregunta «¿Descartar cambios?»
      className={styles.cuentaModal}
    >
      <div className={ds.toolbar} style={{ padding: '0 0 12px', borderBottom: 0 }}>
        <Field label="Mostrar remisiones">
          <Segmented
            label="Filtrar remisiones por estado de pago"
            value={filtroPago}
            onChange={setFiltroPago}
            options={[
              { value: 'Todas', label: 'Todas', count: cuenta.remisiones.length },
              { value: 'Pendientes', label: 'Pendientes', count: cuenta.remisiones.length - pagadas.size },
              { value: 'Pagadas', label: 'Pagadas', count: pagadas.size },
            ]}
          />
        </Field>
        <span style={{ alignSelf: 'flex-end' }} title={cambios ? 'Guarda o descarta primero las marcas de pago' : !conSaldo ? 'No hay saldo pendiente' : undefined}>
          <Button variant="primary" icon="wallet" onClick={() => setAbonando(true)} disabled={saving || cambios || !conSaldo}>
            Abonar
          </Button>
        </span>
        <div className={ds.toolbarEnd} style={{ display: 'inline-flex', alignItems: 'center', gap: 16 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
            <input
              type="checkbox"
              className={styles.checkPago}
              checked={todas}
              onChange={(e) => setPagadas(e.target.checked ? new Set(cuenta.remisiones.map((x) => x.id)) : new Set())}
              disabled={saving}
            />
            Marcar todas como pagadas
          </label>
        </div>
      </div>

      <DataTable
        variant="mini"
        columns={columnas}
        rows={filas}
        onRowClick={(x) => verRemision(x.id)}
        rowLabel={(x) => `Ver remisión ${formatRemisionNumber(x)}`}
        empty={{
          title: `No hay remisiones ${filtroPago.toLowerCase()}`,
          children: <button type="button" className={styles.linkBtn} onClick={() => setFiltroPago('Todas')}>Mostrar todas</button>,
        }}
      />

      <div className={styles.cuentaFooter}>
        <span>
          Pagado <strong>{formatMoney(totalPagado)}</strong> de <strong>{formatMoney(cuenta.total)}</strong>
          {' · '}{pagadas.size} de {cuenta.remisiones.length} {cuenta.remisiones.length === 1 ? 'remisión' : 'remisiones'}
        </span>
        <div className={styles.formActions} style={{ margin: 0 }}>
          <CancelarButton onClose={onClose} disabled={saving} />
          <Button variant="primary" icon="check" onClick={() => (vuelvenAPendiente > 0 ? setConfirmarPendientes(true) : onConfirm([...pagadas]))} disabled={saving || !cambios}>
            {saving ? 'Guardando…' : 'Guardar pagos'}
          </Button>
        </div>
      </div>

      {abonando && (
        <AbonoModal
          cliente={cuenta.cliente}
          remisiones={cuenta.remisiones}
          mes={porMes ? periodo : null}
          saving={saving}
          onClose={() => setAbonando(false)}
          onConfirm={async (monto, ids) => {
            if (await onAbonar(monto, ids)) setAbonando(false);
          }}
        />
      )}

      {confirmarPendientes && (
        <ConfirmModal
          title="Volver a pendiente"
          confirmLabel="Guardar pagos"
          busyLabel="Guardando…"
          busy={saving}
          onCancel={() => setConfirmarPendientes(false)}
          onConfirm={async () => {
            await onConfirm([...pagadas]);
            setConfirmarPendientes(false);
          }}
        >
          <p>
            {vuelvenAPendiente === 1 ? '1 remisión pagada volverá' : `${vuelvenAPendiente} remisiones pagadas volverán`} a deber su valor completo,
            incluidos los abonos que tuviera. ¿Guardar?
          </p>
        </ConfirmModal>
      )}

      {quitarTarget && (
        <ConfirmModal
          title="Quitar abono"
          confirmLabel="Quitar abono"
          busyLabel="Quitando…"
          busy={saving}
          onCancel={() => setQuitarTarget(null)}
          onConfirm={async () => {
            if (await onQuitarAbono(quitarTarget.id)) setQuitarTarget(null);
          }}
        >
          <p>¿Quitar el abono de {formatMoney(quitarTarget.abonado)} a la remisión N° {formatRemisionNumber(quitarTarget)}? Volverá a deber su valor completo.</p>
        </ConfirmModal>
      )}

      {remisionAbierta && (
        <RemisionDetailModal remision={remisionAbierta} onClose={() => setRemisionAbierta(null)} onVerCaso={onOpenCase} showToast={showToast} />
      )}
    </Modal>
  );
}
