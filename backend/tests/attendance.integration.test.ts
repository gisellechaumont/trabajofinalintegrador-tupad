import { after, afterEach, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/config/prisma.js';
import { env } from '../src/config/env.js';
import { createToken } from '../src/shared/token.js';
import { hashPassword } from '../src/shared/password.js';
import { toDatabaseDate } from '../src/modules/member-packages/member-packages.dates.js';

if (env.NODE_ENV !== 'test' || new URL(env.DATABASE_URL).pathname !== '/gymflow_test') throw new Error('Se requiere la base desechable gymflow_test.');
const app = createApp();
const NOW = new Date('2030-06-15T15:00:00.000Z');
type RoleKey = 'admin' | 'member' | 'professor' | 'otherProfessor';
let ids: Record<RoleKey, number>;
let tokens: Record<RoleKey, string>;
let activityId: number;
const auth = (role: RoleKey = 'admin') => ({ Authorization: `Bearer ${tokens[role]}` });

before(async () => { await prisma.$connect(); });
beforeEach(async (context) => {
  if (!('mock' in context)) throw new Error('Se esperaba el contexto de prueba para fijar el reloj.');
  context.mock.timers.enable({ apis: ['Date'], now: NOW });
  await prisma.$transaction([prisma.enrollment.deleteMany(), prisma.memberPackage.deleteMany(), prisma.class.deleteMany(), prisma.packageType.deleteMany(), prisma.activity.deleteMany(), prisma.user.deleteMany()]);
  const passwordHash = await hashPassword(randomBytes(24).toString('hex'));
  const [admin, member, professor, otherProfessor] = await Promise.all([
    prisma.user.create({ data: { name: 'Admin Asistencia', email: 'admin@attendance.test', role: 'ADMIN', passwordHash } }),
    prisma.user.create({ data: { name: 'Socio Asistencia', email: 'member@attendance.test', role: 'MEMBER', passwordHash } }),
    prisma.user.create({ data: { name: 'Profesora Asignada', email: 'professor@attendance.test', role: 'PROFESSOR', passwordHash } }),
    prisma.user.create({ data: { name: 'Otro Profesor', email: 'other@attendance.test', role: 'PROFESSOR', passwordHash } }),
  ]);
  ids = { admin: admin.id, member: member.id, professor: professor.id, otherProfessor: otherProfessor.id };
  tokens = {
    admin: await createToken(admin.id), member: await createToken(member.id),
    professor: await createToken(professor.id), otherProfessor: await createToken(otherProfessor.id),
  };
  activityId = (await prisma.activity.create({ data: { name: 'Yoga' } })).id;
});
afterEach((context) => { if ('mock' in context) context.mock.timers.reset(); });
after(async () => { await prisma.$disconnect(); });

async function createClass(options: { startsAt?: Date; professorId?: number; cancelled?: boolean } = {}) {
  return prisma.class.create({ data: {
    activityId,
    professorId: options.professorId ?? ids.professor,
    startsAt: options.startsAt ?? new Date(NOW.getTime() - 60_000),
    endsAt: new Date((options.startsAt ?? new Date(NOW.getTime() - 60_000)).getTime() + 3_600_000),
    capacity: 10,
    cancelled: options.cancelled ?? false,
  } });
}

async function addEnrollment(classId: number, name = 'Socio Asistencia', cancelled = false) {
  const member = name === 'Socio Asistencia' ? { id: ids.member } : await prisma.user.create({ data: { name, email: `${randomBytes(5).toString('hex')}@attendance.test`, role: 'MEMBER', passwordHash: 'fixture' } });
  const type = await prisma.packageType.create({ data: { name: `Tipo ${randomBytes(4).toString('hex')}`, classCredits: 5, durationDays: 30 } });
  const memberPackage = await prisma.memberPackage.create({ data: {
    memberId: member.id, packageTypeId: type.id, startsOn: toDatabaseDate('2030-06-01'), expiresOn: toDatabaseDate('2030-06-30'), initialCredits: 5, remainingCredits: 4,
  } });
  const row = await prisma.enrollment.create({ data: { classId, memberId: member.id, memberPackageId: memberPackage.id, cancelled, ...(cancelled ? { cancelledAt: NOW } : {}) } });
  return { row, memberPackage };
}

function expectCode(response: { body: { error?: { code?: string } } }, code: string) { assert.equal(response.body.error?.code, code); }

test('GET /classes/:id/enrollments limita roles y clases asignadas, omite canceladas y ordena/pagina establemente', async () => {
  const klass = await createClass();
  const first = await addEnrollment(klass.id);
  const second = await addEnrollment(klass.id, 'Segundo socio');
  const canceled = await addEnrollment(klass.id, 'Socio cancelado', true);

  await request(app).get(`/api/v1/classes/${klass.id}/enrollments`).set(auth('member')).expect(403).expect(({ body }) => expectCode({ body }, 'FORBIDDEN'));
  await request(app).get(`/api/v1/classes/${klass.id}/enrollments`).set(auth('otherProfessor')).expect(403).expect(({ body }) => expectCode({ body }, 'FORBIDDEN'));
  const page = await request(app).get(`/api/v1/classes/${klass.id}/enrollments?page=1&pageSize=1`).set(auth('professor')).expect(200);
  assert.equal(page.body.meta.total, 2);
  assert.equal(page.body.data.length, 1);
  assert.equal(page.body.data[0].enrollmentId, first.row.id);
  assert.deepEqual(Object.keys(page.body.data[0]).sort(), ['enrollmentId', 'member', 'attendanceStatus', 'attendanceRecordedBy', 'attendanceRecordedAt'].sort());
  assert.equal('availableCredits' in page.body.data[0], false);
  const secondPage = await request(app).get(`/api/v1/classes/${klass.id}/enrollments?page=2&pageSize=1`).set(auth()).expect(200);
  assert.equal(secondPage.body.data[0].enrollmentId, second.row.id);
  assert.equal((await prisma.enrollment.findUniqueOrThrow({ where: { id: canceled.row.id } })).cancelled, true);
});

test('GET /classes/:id/enrollments devuelve lista vacía para clase cancelada y 404 para clase inexistente', async () => {
  const klass = await createClass({ cancelled: true });
  await addEnrollment(klass.id, 'Inscripción histórica', true);
  const response = await request(app).get(`/api/v1/classes/${klass.id}/enrollments`).set(auth()).expect(200);
  assert.deepEqual(response.body.data, []);
  assert.equal(response.body.meta.total, 0);
  await request(app).get('/api/v1/classes/2147483647/enrollments').set(auth()).expect(404);
});

test('PUT /classes/:id/attendance registra y corrige el mismo registro sin modificar créditos', async () => {
  const klass = await createClass();
  const { row, memberPackage } = await addEnrollment(klass.id);
  const present = await request(app).put(`/api/v1/classes/${klass.id}/attendance`).set(auth('professor')).send({ items: [{ enrollmentId: row.id, status: 'PRESENT' }] }).expect(200);
  assert.deepEqual(present.body.data[0], {
    enrollmentId: row.id,
    member: { id: ids.member, name: 'Socio Asistencia' },
    attendanceStatus: 'PRESENT',
    attendanceRecordedBy: ids.professor,
    attendanceRecordedAt: NOW.toISOString(),
  });
  const corrected = await request(app).put(`/api/v1/classes/${klass.id}/attendance`).set(auth()).send({ items: [{ enrollmentId: row.id, status: 'ABSENT' }] }).expect(200);
  assert.equal(corrected.body.data[0].attendanceStatus, 'ABSENT');
  assert.equal(corrected.body.data[0].attendanceRecordedBy, ids.admin);
  assert.equal(await prisma.enrollment.count({ where: { classId: klass.id, memberId: ids.member } }), 1);
  assert.equal((await prisma.memberPackage.findUniqueOrThrow({ where: { id: memberPackage.id } })).remainingCredits, 4);
});

test('PUT /classes/:id/attendance valida todo el lote antes de escribir y rechaza IDs duplicados', async () => {
  const klass = await createClass();
  const otherClass = await createClass({ startsAt: new Date(NOW.getTime() - 120_000) });
  const valid = await addEnrollment(klass.id);
  const wrongClass = await addEnrollment(otherClass.id, 'Socio de otra clase');
  const canceled = await addEnrollment(klass.id, 'Socio cancelado', true);

  for (const invalidId of [wrongClass.row.id, canceled.row.id, 2147483647]) {
    await request(app).put(`/api/v1/classes/${klass.id}/attendance`).set(auth()).send({ items: [
      { enrollmentId: valid.row.id, status: 'PRESENT' }, { enrollmentId: invalidId, status: 'ABSENT' },
    ] }).expect(409).expect(({ body }) => expectCode({ body }, 'INVALID_ATTENDANCE'));
    assert.equal((await prisma.enrollment.findUniqueOrThrow({ where: { id: valid.row.id } })).attendanceStatus, 'PENDING');
  }

  await request(app).put(`/api/v1/classes/${klass.id}/attendance`).set(auth()).send({ items: [
    { enrollmentId: valid.row.id, status: 'PRESENT' }, { enrollmentId: valid.row.id, status: 'ABSENT' },
  ] }).expect(422).expect(({ body }) => expectCode({ body }, 'VALIDATION_ERROR'));
  await request(app).put(`/api/v1/classes/${klass.id}/attendance`).set(auth()).send({ items: [
    { enrollmentId: valid.row.id, status: 'PENDING' },
  ] }).expect(422).expect(({ body }) => expectCode({ body }, 'VALIDATION_ERROR'));
  assert.equal((await prisma.enrollment.findUniqueOrThrow({ where: { id: valid.row.id } })).attendanceStatus, 'PENDING');
});

test('PUT /classes/:id/attendance requiere inicio inclusive y rechaza clases canceladas', async () => {
  const futureClass = await createClass({ startsAt: new Date(NOW.getTime() + 1) });
  const futureEnrollment = await addEnrollment(futureClass.id);
  await request(app).put(`/api/v1/classes/${futureClass.id}/attendance`).set(auth()).send({ items: [{ enrollmentId: futureEnrollment.row.id, status: 'PRESENT' }] }).expect(409).expect(({ body }) => {
    expectCode({ body }, 'INVALID_ATTENDANCE');
    assert.match(body.error.message, /desde el inicio/);
  });
  assert.equal((await prisma.enrollment.findUniqueOrThrow({ where: { id: futureEnrollment.row.id } })).attendanceStatus, 'PENDING');

  const startedAtBoundary = await createClass({ startsAt: NOW });
  const boundaryEnrollment = await addEnrollment(startedAtBoundary.id);
  await request(app).put(`/api/v1/classes/${startedAtBoundary.id}/attendance`).set(auth()).send({ items: [{ enrollmentId: boundaryEnrollment.row.id, status: 'PRESENT' }] }).expect(200);

  const endedClass = await createClass({ startsAt: new Date(NOW.getTime() - 7_200_000) });
  const endedEnrollment = await addEnrollment(endedClass.id);
  await request(app).put(`/api/v1/classes/${endedClass.id}/attendance`).set(auth()).send({ items: [{ enrollmentId: endedEnrollment.row.id, status: 'ABSENT' }] }).expect(200);

  const canceledClass = await createClass({ cancelled: true });
  const canceledClassEnrollment = await addEnrollment(canceledClass.id);
  await request(app).put(`/api/v1/classes/${canceledClass.id}/attendance`).set(auth()).send({ items: [{ enrollmentId: canceledClassEnrollment.row.id, status: 'ABSENT' }] }).expect(409).expect(({ body }) => expectCode({ body }, 'CLASS_CANCELLED'));
  assert.equal((await prisma.enrollment.findUniqueOrThrow({ where: { id: canceledClassEnrollment.row.id } })).attendanceStatus, 'PENDING');
});

test('PROFESSOR no puede cambiar asistencia en clase ajena y ADMIN sí puede en cualquier clase', async () => {
  const assignedElsewhere = await createClass({ professorId: ids.otherProfessor });
  const { row } = await addEnrollment(assignedElsewhere.id);
  const roster = await request(app).get(`/api/v1/classes/${assignedElsewhere.id}/enrollments`).set(auth()).expect(200);
  assert.equal(roster.body.data[0].enrollmentId, row.id);
  await request(app).put(`/api/v1/classes/${assignedElsewhere.id}/attendance`).set(auth('professor')).send({ items: [{ enrollmentId: row.id, status: 'PRESENT' }] }).expect(403).expect(({ body }) => expectCode({ body }, 'FORBIDDEN'));
  const result = await request(app).put(`/api/v1/classes/${assignedElsewhere.id}/attendance`).set(auth()).send({ items: [{ enrollmentId: row.id, status: 'PRESENT' }] }).expect(200);
  assert.equal(result.body.data[0].attendanceStatus, 'PRESENT');
});

test('ADMIN registra un lote válido de forma atómica y devuelve las filas actualizadas', async () => {
  const klass = await createClass();
  const one = await addEnrollment(klass.id);
  const two = await addEnrollment(klass.id, 'Segundo socio');
  const result = await request(app).put(`/api/v1/classes/${klass.id}/attendance`).set(auth()).send({ items: [
    { enrollmentId: one.row.id, status: 'PRESENT' }, { enrollmentId: two.row.id, status: 'ABSENT' },
  ] }).expect(200);
  assert.deepEqual(result.body.data.map((item: { enrollmentId: number; attendanceStatus: string }) => [item.enrollmentId, item.attendanceStatus]), [[one.row.id, 'PRESENT'], [two.row.id, 'ABSENT']]);
  assert.equal(await prisma.enrollment.count({ where: { classId: klass.id, attendanceRecordedBy: ids.admin } }), 2);
});
