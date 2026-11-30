import { z } from 'zod';
import { paginationSchema } from '../../shared/validation.js';

const positiveId = z.number().int().positive().max(2147483647);

export const attendanceParamsSchema = z.object({
  id: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(positiveId),
}).strict();

export const rosterQuerySchema = paginationSchema.strict();

export const attendanceBatchSchema = z.object({
  items: z.array(z.object({
    enrollmentId: positiveId,
    status: z.enum(['PRESENT', 'ABSENT']),
  }).strict()).min(1),
}).strict().superRefine(({ items }, context) => {
  const ids = new Set<number>();
  items.forEach((item, index) => {
    if (ids.has(item.enrollmentId)) {
      context.addIssue({ code: 'custom', path: ['items', index, 'enrollmentId'], message: 'La inscripción no puede repetirse en el lote.' });
    }
    ids.add(item.enrollmentId);
  });
});

export type RosterQuery = z.infer<typeof rosterQuerySchema>;
export type AttendanceBatch = z.infer<typeof attendanceBatchSchema>;
