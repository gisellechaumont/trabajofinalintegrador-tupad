import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, EmptyState, ErrorState, LoadingState, Pagination } from '../../shared/components/ui';
import { useSession } from '../../app/providers/SessionProvider';
import { errorMessage, isAbort } from '../../shared/services/http';
import { fetchClassRoster, updateClassAttendance } from './classes.api';
import type { AttendanceInput, AttendanceMark, RosterEntry } from './attendance.types';

const PAGE_SIZE = 20;

export function ClassRosterAttendance({ classId, startsAt, cancelled, canEdit }: {
  classId: number;
  startsAt: string;
  cancelled: boolean;
  canEdit: boolean;
}) {
  const { api } = useSession();
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<RosterEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [marks, setMarks] = useState<Record<number, AttendanceMark | ''>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [saveError, setSaveError] = useState('');
  const [clockNow, setClockNow] = useState(() => Date.now());
  const attendanceOpen = !cancelled && clockNow >= Date.parse(startsAt);

  useEffect(() => {
    let timer: number | undefined;
    let stopped = false;
    const updateAtStart = () => {
      if (stopped) return;
      const remaining = Date.parse(startsAt) - Date.now();
      if (remaining <= 0) {
        setClockNow(Date.now());
        return;
      }
      timer = window.setTimeout(updateAtStart, Math.min(remaining, 2_000_000_000));
    };
    updateAtStart();
    return () => { stopped = true; if (timer !== undefined) window.clearTimeout(timer); };
  }, [startsAt]);

  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    fetchClassRoster(api, classId, page, PAGE_SIZE, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setRows(result.data);
        setTotal(result.meta.total);
        setMarks(Object.fromEntries(result.data.map((row) => [row.enrollmentId, row.attendanceStatus === 'PENDING' ? '' : row.attendanceStatus])));
      })
      .catch((failure: unknown) => { if (!isAbort(failure) && !controller.signal.aborted) setError(errorMessage(failure)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, classId, page, revision, cancelled]);

  async function save() {
    if (busy || !attendanceOpen) return;
    const items = rows.flatMap((row) => {
      const status = marks[row.enrollmentId];
      return status && status !== row.attendanceStatus ? [{ enrollmentId: row.enrollmentId, status }] : [];
    });
    if (!items.length) return;
    setBusy(true); setSaveError(''); setNotice('');
    try {
      const result = await updateClassAttendance(api, classId, { items } satisfies AttendanceInput);
      setRows((current) => current.map((row) => result.data.find((updated) => updated.enrollmentId === row.enrollmentId) ?? row));
      setMarks(Object.fromEntries(result.data.map((row) => [row.enrollmentId, row.attendanceStatus === 'PENDING' ? '' : row.attendanceStatus])));
      setNotice(`Se guardó la asistencia de ${result.data.length} ${result.data.length === 1 ? 'inscripción' : 'inscripciones'}.`);
    } catch (failure) {
      setSaveError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return <section className="card" aria-busy={loading || busy}>
    <header><h2>Inscriptos y asistencia</h2><p className="muted">Se muestran únicamente las inscripciones activas.</p></header>
    {notice && <Alert tone="success">{notice}</Alert>}
    {saveError && <Alert>{saveError}</Alert>}
    {cancelled && <Alert tone="info">La clase está cancelada; no se pueden registrar asistencias.</Alert>}
    {!cancelled && !attendanceOpen && <Alert tone="info">La asistencia se habilita desde el inicio de la clase.</Alert>}
    {loading && <LoadingState label="Cargando inscriptos…" />}
    {error && <ErrorState message={error} retry={refresh} />}
    {!loading && !error && rows.length === 0 && <EmptyState title="No hay inscripciones activas">Las inscripciones canceladas no aparecen en esta lista.</EmptyState>}
    {!loading && !error && rows.length > 0 && <>
      <div className="table-scroll"><table>
        <caption className="sr-only">Inscriptos activos de la clase</caption>
        <thead><tr><th scope="col">Socio</th><th scope="col">Asistencia</th>{canEdit && attendanceOpen && <th scope="col">Registrar o corregir</th>}</tr></thead>
        <tbody>{rows.map((row) => <tr key={row.enrollmentId}>
          <td>{row.member.name}</td>
          <td>{row.attendanceStatus === 'PENDING' ? 'Pendiente' : row.attendanceStatus === 'PRESENT' ? 'Presente' : 'Ausente'}</td>
          {canEdit && attendanceOpen && <td><label htmlFor={`attendance-${row.enrollmentId}`} className="sr-only">Asistencia de {row.member.name}</label><select id={`attendance-${row.enrollmentId}`} value={marks[row.enrollmentId] ?? ''} disabled={busy} onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === '' || value === 'PRESENT' || value === 'ABSENT') setMarks((current) => ({ ...current, [row.enrollmentId]: value }));
          }}>
            <option value="">Elegir asistencia</option><option value="PRESENT">Presente</option><option value="ABSENT">Ausente</option>
          </select></td>}
        </tr>)}</tbody>
      </table></div>
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />
      {canEdit && attendanceOpen && <div className="form-actions"><Button disabled={busy || !rows.some((row) => marks[row.enrollmentId] !== '' && marks[row.enrollmentId] !== row.attendanceStatus)} onClick={() => { void save(); }}>{busy ? 'Guardando…' : 'Guardar asistencia'}</Button></div>}
    </>}
  </section>;
}
