import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../config/prisma.js';
import { AppError } from '../../shared/errors.js';
import type { Identity } from '../../shared/types.js';
import type { AttendanceBatch, RosterQuery } from './attendance.validation.js';

type Tx = Prisma.TransactionClient;

const rosterSelect = {
  id: true,
  memberId: true,
  attendanceStatus: true,
  attendanceRecordedBy: true,
  attendanceRecordedAt: true,
  member: { select: { id: true, name: true } },
} satisfies Prisma.EnrollmentSelect;

type RosterRow = Prisma.EnrollmentGetPayload<{ select: typeof rosterSelect }>;
type AttendanceState = 'PENDING' | 'PRESENT' | 'ABSENT';

function attendanceState(value: string): AttendanceState {
  switch (value) {
    case 'PENDING':
    case 'PRESENT':
    case 'ABSENT':
      return value;
    default:
      throw new AppError(500, 'INTERNAL_ERROR', 'La inscripción contiene un estado de asistencia inválido.');
  }
}

function rosterEntry(row: RosterRow) {
  return {
    enrollmentId: row.id,
    member: row.member,
    attendanceStatus: attendanceState(row.attendanceStatus),
    attendanceRecordedBy: row.attendanceRecordedBy,
    attendanceRecordedAt: row.attendanceRecordedAt?.toISOString() ?? null,
  };
}

async function classForAccess(classId: number, requester: Identity) {
  const row = await prisma.class.findUnique({
    where: { id: classId },
    select: { id: true, professorId: true, startsAt: true, cancelled: true },
  });
  if (!row) throw new AppError(404, 'NOT_FOUND', 'No se encontró la clase.');
  if (requester.role === 'PROFESSOR' && row.professorId !== requester.id) {
    throw new AppError(403, 'FORBIDDEN', 'No tenés permisos para consultar inscriptos o registrar asistencia en esta clase.');
  }
  return row;
}

export async function listRoster(classId: number, query: RosterQuery, requester: Identity) {
  const klass = await classForAccess(classId, requester);
  if (klass.cancelled) return { data: [], meta: { page: query.page, pageSize: query.pageSize, total: 0 } };

  const where: Prisma.EnrollmentWhereInput = { classId, cancelled: false };
  const [rows, total] = await prisma.$transaction([
    prisma.enrollment.findMany({
      where,
      select: rosterSelect,
      orderBy: { id: 'asc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.enrollment.count({ where }),
  ], { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });

  return { data: rows.map(rosterEntry), meta: { page: query.page, pageSize: query.pageSize, total } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSerializableConflict(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code === 'P2034') return true;
  if (error.code !== 'P2010') return false;
  const adapter = error.meta?.driverAdapterError;
  if (!isRecord(adapter) || !isRecord(adapter.cause)) return false;
  return adapter.cause.kind === 'TransactionWriteConflict' && adapter.cause.originalCode === '40001';
}

async function serializable<T>(operation: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(operation, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (!isSerializableConflict(error)) throw error;
      if (attempt === 2) {
        throw new AppError(409, 'CONCURRENT_MODIFICATION', 'La asistencia fue modificada simultáneamente. Volvé a intentar la operación.');
      }
    }
  }
  throw new AppError(409, 'CONCURRENT_MODIFICATION', 'La asistencia fue modificada simultáneamente. Volvé a intentar la operación.');
}

async function lockClass(tx: Tx, id: number) { await tx.$queryRaw`SELECT id FROM classes WHERE id = ${id} FOR UPDATE`; }
async function lockMember(tx: Tx, id: number) { await tx.$queryRaw`SELECT id FROM users WHERE id = ${id} FOR UPDATE`; }
async function lockPackage(tx: Tx, id: number) { await tx.$queryRaw`SELECT id FROM member_packages WHERE id = ${id} FOR UPDATE`; }
async function lockEnrollment(tx: Tx, id: number) { await tx.$queryRaw`SELECT id FROM class_reservations WHERE id = ${id} FOR UPDATE`; }

function invalidAttendance() {
  throw new AppError(409, 'INVALID_ATTENDANCE', 'Una o más inscripciones no están activas o no pertenecen a esta clase. No se modificó ninguna asistencia.');
}

export async function updateAttendance(classId: number, batch: AttendanceBatch, requester: Identity) {
  return serializable(async (tx) => {
    await lockClass(tx, classId);
    const klass = await tx.class.findUnique({
      where: { id: classId },
      select: { id: true, professorId: true, startsAt: true, cancelled: true },
    });
    if (!klass) throw new AppError(404, 'NOT_FOUND', 'No se encontró la clase.');
    if (requester.role === 'PROFESSOR' && klass.professorId !== requester.id) {
      throw new AppError(403, 'FORBIDDEN', 'No tenés permisos para registrar asistencia en esta clase.');
    }
    if (klass.cancelled) throw new AppError(409, 'CLASS_CANCELLED', 'No se puede registrar asistencia en una clase cancelada.');
    if (new Date() < klass.startsAt) throw new AppError(409, 'INVALID_ATTENDANCE', 'La asistencia solo puede registrarse desde el inicio de la clase.');

    const requestedIds = batch.items.map(({ enrollmentId }) => enrollmentId);
    const initial = await tx.enrollment.findMany({
      where: { id: { in: requestedIds }, classId, cancelled: false },
      select: { id: true, memberId: true, memberPackageId: true },
    });
    if (initial.length !== requestedIds.length) invalidAttendance();

    const memberIds = [...new Set(initial.map(({ memberId }) => memberId))].sort((a, b) => a - b);
    const packageIds = [...new Set(initial.map(({ memberPackageId }) => memberPackageId))].sort((a, b) => a - b);
    for (const memberId of memberIds) await lockMember(tx, memberId);
    for (const packageId of packageIds) await lockPackage(tx, packageId);
    for (const enrollmentId of [...requestedIds].sort((a, b) => a - b)) await lockEnrollment(tx, enrollmentId);

    const current = await tx.enrollment.findMany({
      where: { id: { in: requestedIds }, classId, cancelled: false },
      select: rosterSelect,
    });
    if (current.length !== requestedIds.length) invalidAttendance();

    const now = new Date();
    for (const item of batch.items) {
      await tx.enrollment.update({
        where: { id: item.enrollmentId },
        data: { attendanceStatus: item.status, attendanceRecordedBy: requester.id, attendanceRecordedAt: now },
        select: { id: true },
      });
    }

    const updated = await tx.enrollment.findMany({
      where: { id: { in: requestedIds }, classId, cancelled: false },
      select: rosterSelect,
      orderBy: { id: 'asc' },
    });
    if (updated.length !== requestedIds.length) invalidAttendance();
    return { data: updated.map(rosterEntry) };
  });
}
