import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from '../src/app/App';
import { SessionProvider } from '../src/app/providers/SessionProvider';

const admin = { id: 1, name: 'Admin Demo', email: 'admin@attendance.test', role: 'ADMIN', active: true };
const member = { id: 12, name: 'Socio Demo', email: 'member@attendance.test', role: 'MEMBER', active: true };
const professor = { id: 8, name: 'Ana Profesora', email: 'professor@attendance.test', role: 'PROFESSOR', active: true };
const otherProfessor = { ...professor, id: 9, name: 'Otro Profesor', email: 'other@attendance.test' };
const gymClass = {
  id: 42, activity: { id: 3, name: 'Yoga' }, professor: { id: professor.id, name: professor.name },
  startsAt: '2030-02-03T15:00:00.000Z', endsAt: '2030-02-03T16:00:00.000Z',
  capacity: 5, occupiedSpots: 1, availableSpots: 4, cancelled: false, status: 'IN_PROGRESS',
};
const roster = [{ enrollmentId: 51, member: { id: member.id, name: member.name }, attendanceStatus: 'PENDING', attendanceRecordedBy: null, attendanceRecordedAt: null }];
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => { vi.useRealTimers(); });

function mockFetch(role: typeof admin | typeof professor | typeof otherProfessor | typeof member, options: { futureClass?: boolean; failure?: boolean } = {}) {
  const currentClass = options.futureClass ? { ...gymClass, startsAt: '2030-02-03T15:00:00.000Z', status: 'SCHEDULED' } : gymClass;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/auth/login')) return response({ data: { accessToken: 'fixture', tokenType: 'Bearer', expiresIn: 3600, user: role } });
    if (url.pathname.endsWith('/classes') && init?.method !== 'POST') return response({ data: [currentClass], meta: { page: 1, pageSize: 10, total: 1 } });
    if (url.pathname.endsWith('/classes/42/enrollments')) {
      return options.failure
        ? response({ error: { code: 'INTERNAL_ERROR', message: 'No se pudo cargar la lista.', fields: {} } }, 500)
        : response({ data: roster, meta: { page: 1, pageSize: 20, total: roster.length } });
    }
    if (url.pathname.endsWith('/classes/42/attendance') && init?.method === 'PUT') return response({ data: [{ ...roster[0], attendanceStatus: JSON.parse(String(init.body)).items[0].status, attendanceRecordedBy: role.id, attendanceRecordedAt: '2030-02-03T15:00:00.000Z' }] });
    if (url.pathname.endsWith('/classes/42')) return response({ data: currentClass });
    return response({ data: [], meta: { page: 1, pageSize: 10, total: 0 } });
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

async function openClass(role: typeof admin | typeof professor | typeof otherProfessor | typeof member) {
  const user = userEvent.setup();
  render(<SessionProvider><MemoryRouter initialEntries={['/login']}><AppRoutes /></MemoryRouter></SessionProvider>);
  await user.type(screen.getByLabelText('Correo electrónico'), role.email);
  await user.type(screen.getByLabelText('Contraseña'), 'clave-ficticia-de-prueba');
  await user.click(screen.getByRole('button', { name: 'Ingresar' }));
  await screen.findByRole('heading', { name: `Hola, ${role.name.split(' ')[0]}` });
  const navigation = screen.getByRole('navigation', { name: 'Navegación principal' });
  await user.click(within(navigation).getByRole('link', { name: 'Clases' }));
  await user.click(await screen.findByRole('link', { name: /^Ver\s+Yoga$/ }));
  await screen.findByRole('heading', { name: 'Yoga' });
  return user;
}

describe('lista de inscriptos y asistencia', () => {
  it('ADMIN consulta inscriptos y registra asistencia con el lote exacto', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2030-02-03T15:00:00.000Z'));
    const fetcher = mockFetch(admin);
    const user = await openClass(admin);
    expect(await screen.findByText('Socio Demo')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Asistencia de Socio Demo'), 'PRESENT');
    await user.click(screen.getByRole('button', { name: 'Guardar asistencia' }));
    expect(await screen.findByText('Se guardó la asistencia de 1 inscripción.')).toBeInTheDocument();
    const update = fetcher.mock.calls.find(([input, init]) => new URL(String(input)).pathname.endsWith('/classes/42/attendance') && init?.method === 'PUT');
    expect(JSON.parse(String(update?.[1]?.body))).toEqual({ items: [{ enrollmentId: 51, status: 'PRESENT' }] });
    expect(fetcher.mock.calls.some(([input]) => new URL(String(input)).pathname.includes('member-packages'))).toBe(false);
  });

  it('PROFESSOR asignado puede corregir una asistencia existente', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2030-02-03T15:00:00.000Z'));
    const fetcher = mockFetch(professor);
    const user = await openClass(professor);
    await screen.findByText('Socio Demo');
    await user.selectOptions(screen.getByLabelText('Asistencia de Socio Demo'), 'ABSENT');
    await user.click(screen.getByRole('button', { name: 'Guardar asistencia' }));
    expect(await screen.findByText('Se guardó la asistencia de 1 inscripción.')).toBeInTheDocument();
    expect(fetcher.mock.calls.some(([input, init]) => new URL(String(input)).pathname.endsWith('/classes/42/attendance') && init?.method === 'PUT')).toBe(true);
  });

  it('PROFESSOR no asignado y MEMBER no solicitan el roster ni ven acciones', async () => {
    const unassignedFetch = mockFetch(otherProfessor);
    await openClass(otherProfessor);
    expect(unassignedFetch.mock.calls.some(([input]) => new URL(String(input)).pathname.endsWith('/classes/42/enrollments'))).toBe(false);
    expect(screen.queryByRole('button', { name: 'Guardar asistencia' })).not.toBeInTheDocument();

    cleanup();
    const memberFetch = mockFetch(member);
    await openClass(member);
    expect(memberFetch.mock.calls.some(([input]) => new URL(String(input)).pathname.endsWith('/classes/42/enrollments'))).toBe(false);
    expect(screen.queryByRole('button', { name: 'Guardar asistencia' })).not.toBeInTheDocument();
  });

  it('no habilita asistencia antes del comienzo de la clase', async () => {
    const fetcher = mockFetch(admin, { futureClass: true });
    await openClass(admin);
    await screen.findByText('Socio Demo');
    expect(screen.getByText('La asistencia se habilita desde el inicio de la clase.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Asistencia de Socio Demo')).not.toBeInTheDocument();
    expect(fetcher.mock.calls.some(([input, init]) => new URL(String(input)).pathname.endsWith('/classes/42/attendance') && init?.method === 'PUT')).toBe(false);
  });

  it('muestra error de carga y permite reintentar', async () => {
    let first = true;
    const fetcher = mockFetch(admin);
    fetcher.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/classes/42/enrollments') && first) {
        first = false;
        return response({ error: { code: 'INTERNAL_ERROR', message: 'No se pudo cargar la lista.', fields: {} } }, 500);
      }
      if (url.pathname.endsWith('/auth/login')) return response({ data: { accessToken: 'fixture', tokenType: 'Bearer', expiresIn: 3600, user: admin } });
      if (url.pathname.endsWith('/classes/42')) return response({ data: gymClass });
      if (url.pathname.endsWith('/classes')) return response({ data: [gymClass], meta: { page: 1, pageSize: 10, total: 1 } });
      return response({ data: roster, meta: { page: 1, pageSize: 20, total: roster.length } });
    });
    const user = await openClass(admin);
    expect(await screen.findByText('No se pudo cargar la lista.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.getByText('Socio Demo')).toBeInTheDocument());
    expect(fetcher.mock.calls.filter(([input]) => new URL(String(input)).pathname.endsWith('/classes/42/enrollments'))).toHaveLength(2);
  });
});
