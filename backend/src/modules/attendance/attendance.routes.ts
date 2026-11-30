import { Router } from 'express';
import { allowRoles, identity } from '../../middlewares/auth.js';
import { emptyQuery, parse } from '../../shared/validation.js';
import { listRoster, updateAttendance } from './attendance.service.js';
import { attendanceBatchSchema, attendanceParamsSchema, rosterQuerySchema } from './attendance.validation.js';

export const attendanceRouter = Router({ mergeParams: true });

attendanceRouter.get('/enrollments', allowRoles('ADMIN', 'PROFESSOR'), async (req, res) => {
  const classId = parse(attendanceParamsSchema, req.params, 400).id;
  const query = parse(rosterQuerySchema, req.query, 400);
  res.json(await listRoster(classId, query, identity(req)));
});

attendanceRouter.put('/attendance', allowRoles('ADMIN', 'PROFESSOR'), async (req, res) => {
  parse(emptyQuery, req.query, 400);
  const classId = parse(attendanceParamsSchema, req.params, 400).id;
  const batch = parse(attendanceBatchSchema, req.body);
  res.json(await updateAttendance(classId, batch, identity(req)));
});
