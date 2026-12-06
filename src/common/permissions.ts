/** Permission catalogue. Keys are `<module>.<action>`; roles store a list of keys. */
export const PERMISSION_GROUPS: Record<string, Record<string, string>> = {
  Administration: {
    'users.view': 'View user accounts',
    'users.manage': 'Create, edit, deactivate users',
    'roles.view': 'View roles and permissions',
    'roles.manage': 'Create and edit roles and permissions',
    'settings.manage': 'Change system settings',
    'audit.view': 'View audit logs',
    'cms.manage': 'Manage public website content',
  },
  'Students & Admissions': {
    'students.view': 'View student records',
    'students.manage': 'Register and update students',
    'students.transfer': 'Import and export student records',
    'guardians.view': 'View parent/guardian contact details',
    'admissions.view': 'View applications',
    'admissions.manage': 'Approve, reject, follow up applications',
  },
  Academics: {
    'academics.view': 'View years, terms, classes, subjects',
    'academics.manage': 'Manage academic structure and teacher assignments',
    'timetable.view': 'View timetables',
    'timetable.manage': 'Edit timetables',
    'marks.enter': 'Enter marks for assigned classes/subjects',
    'marks.review': 'Review, verify or reject submitted marks',
    'reportcards.generate': 'Generate report cards and submit them',
    'reportcards.approve': 'Final approval or rejection of report cards',
    'reportcards.view': 'View finalized report cards',
    'performance.view': 'Monitor student performance',
  },
  Attendance: {
    'attendance.record': 'Record student attendance for own lessons',
    'attendance.view': 'View student attendance history and reports',
    'teacher_attendance.manage': 'Mark teacher attendance',
    'teacher_attendance.view': 'View teacher attendance reports',
  },
  Finance: {
    'finance.view': 'View fees, payments, balances and reports',
    'finance.manage': 'Manage fees, charges and payments',
    'expenses.manage': 'Record and manage expenses',
    'budgets.manage': 'Plan budgets',
  },
  'Staff & Documents': {
    'staff.view': 'View staff profiles',
    'staff.manage': 'Manage staff records',
    'documents.view': 'View and download documents',
    'documents.manage': 'Upload and delete documents',
  },
  'Reports & Communication': {
    'reports.view': 'View operational reports',
    'messages.view': 'View parent message history',
    'messages.send': 'Send messages to parents/guardians',
    'notices.view': 'View notice board',
    'notices.manage': 'Publish notices',
    'tasks.view': 'View own tasks',
    'tasks.manage': 'Assign and manage tasks',
    'calendar.view': 'View school calendar',
    'calendar.manage': 'Manage calendar events',
  },
};

export const ALL_PERMISSIONS = Object.values(PERMISSION_GROUPS).flatMap((g) =>
  Object.keys(g),
);

const everyone = [
  'timetable.view',
  'notices.view',
  'tasks.view',
  'calendar.view',
];
const viewAll = ALL_PERMISSIONS.filter((p) => p.endsWith('.view'));

export interface RoleSeed {
  key: string;
  name: string;
  description: string;
  /** Restricts marks review / report generation to one section. */
  scope?: 'LOWER_PRIMARY' | 'UPPER_PRIMARY';
  permissions: string[];
}

const academicAdmin = [
  ...everyone,
  'students.view',
  'guardians.view',
  'academics.view',
  'academics.manage',
  'timetable.manage',
  'marks.review',
  'reportcards.generate',
  'reportcards.view',
  'performance.view',
  'attendance.view',
  'teacher_attendance.view',
  'staff.view',
  'documents.view',
  'reports.view',
  'messages.view',
  'messages.send',
  'notices.manage',
  'tasks.manage',
];

/** Default roles, seeded once. Super Admin can edit permissions afterwards. */
export const ROLE_SEEDS: RoleSeed[] = [
  {
    key: 'SUPER_ADMIN',
    name: 'Super Admin',
    description: 'School IT: users, roles, security, audit logs and backups',
    permissions: ALL_PERMISSIONS,
  },
  {
    key: 'ADMIN',
    name: 'Admin',
    description: 'Admissions, student records, documents, website content',
    permissions: [
      ...everyone,
      'users.view',
      'cms.manage',
      'students.view',
      'students.manage',
      'students.transfer',
      'guardians.view',
      'admissions.view',
      'admissions.manage',
      'academics.view',
      'attendance.view',
      'teacher_attendance.view',
      'teacher_attendance.manage',
      'staff.view',
      'staff.manage',
      'documents.view',
      'documents.manage',
      'reports.view',
      'messages.view',
      'messages.send',
      'notices.manage',
      'tasks.manage',
      'calendar.manage',
    ],
  },
  {
    key: 'DIRECTOR',
    name: 'School Director',
    description: 'Leadership overview, approvals and authorized reports',
    permissions: [...new Set([...viewAll, 'tasks.manage', 'notices.manage'])],
  },
  {
    key: 'HEAD_TEACHER',
    name: 'Head Teacher',
    description: 'Final review of report cards, oversight, direct registration',
    permissions: [
      ...new Set([
        ...viewAll,
        'reportcards.approve',
        'students.manage',
        'admissions.manage',
        'teacher_attendance.manage',
        'messages.send',
        'notices.manage',
        'tasks.manage',
        'calendar.manage',
      ]),
    ],
  },
  {
    key: 'ACADEMIC_ADMIN_LOWER',
    name: 'Academic Administrator (Lower Primary)',
    description: 'Reviews marks and generates reports for Lower Primary',
    scope: 'LOWER_PRIMARY',
    permissions: academicAdmin,
  },
  {
    key: 'ACADEMIC_ADMIN_UPPER',
    name: 'Academic Administrator (Upper Primary)',
    description: 'Reviews marks and generates reports for Upper Primary',
    scope: 'UPPER_PRIMARY',
    permissions: academicAdmin,
  },
  {
    key: 'TEACHER',
    name: 'Teacher',
    description: 'Assigned classes/subjects, attendance, marks, notices, tasks',
    permissions: [
      ...everyone,
      'students.view',
      'academics.view',
      'marks.enter',
      'attendance.record',
      'attendance.view',
      'performance.view',
      'messages.send',
      'messages.view',
      'guardians.view',
    ],
  },
  {
    key: 'ACCOUNTANT',
    name: 'Accountant',
    description: 'Fees, payments, receipts, balances and financial reports',
    permissions: [
      ...everyone,
      'students.view',
      'guardians.view',
      'academics.view',
      'finance.view',
      'finance.manage',
      'expenses.manage',
      'budgets.manage',
      'documents.view',
      'documents.manage',
      'reports.view',
    ],
  },
  {
    key: 'SECRETARY',
    name: 'Secretary',
    description: 'Prepares and collects student registration information',
    permissions: [
      ...everyone,
      'students.view',
      'guardians.view',
      'admissions.view',
      'admissions.manage',
      'academics.view',
      'documents.view',
      'documents.manage',
      'messages.view',
      'messages.send',
    ],
  },
  {
    key: 'OTHER_STAFF',
    name: 'Other Staff',
    description: 'Only modules and tasks assigned to them',
    permissions: everyone,
  },
];
