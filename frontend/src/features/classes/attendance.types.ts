export type AttendanceStatus = 'PENDING' | 'PRESENT' | 'ABSENT';
export type AttendanceMark = Exclude<AttendanceStatus, 'PENDING'>;

export interface RosterEntry {
  enrollmentId: number;
  member: { id: number; name: string };
  attendanceStatus: AttendanceStatus;
  attendanceRecordedBy: number | null;
  attendanceRecordedAt: string | null;
}

export interface AttendanceInput {
  items: Array<{ enrollmentId: number; status: AttendanceMark }>;
}
