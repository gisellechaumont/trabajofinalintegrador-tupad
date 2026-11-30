import type { Identity } from '../../shared/types.js';
import * as repository from './attendance.repository.js';
import type { AttendanceBatch, RosterQuery } from './attendance.validation.js';

export function listRoster(classId: number, query: RosterQuery, requester: Identity) {
  return repository.listRoster(classId, query, requester);
}

export function updateAttendance(classId: number, batch: AttendanceBatch, requester: Identity) {
  return repository.updateAttendance(classId, batch, requester);
}
