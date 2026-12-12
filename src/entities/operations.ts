import { Column, Entity, Index, ManyToOne, OneToMany, Unique, type Relation } from 'typeorm';
import { Base, User, money } from './core.js';
import { AcademicYear, Guardian, SchoolClass, Student, Subject, Term } from './school.js';

export type SheetStatus = 'DRAFT' | 'SUBMITTED' | 'REJECTED' | 'VERIFIED';

/** The two assessments of a term. Subjects marked once per term (nursery, appreciations) only use EXAM. */
export const ASSESSMENTS = ['MIDTERM', 'EXAM'] as const;

/** One assessment (mid-term test or exam) for one class + subject + term, owned by the assigned teacher. */
@Entity('mark_sheets')
@Unique(['schoolClass', 'subject', 'term', 'assessment'])
export class MarkSheet extends Base {
  @ManyToOne(() => SchoolClass, { nullable: false }) schoolClass: Relation<SchoolClass>;
  @ManyToOne(() => Subject, { nullable: false }) subject: Relation<Subject>;
  @ManyToOne(() => Term, { nullable: false }) term: Relation<Term>;
  @ManyToOne(() => User, { nullable: false }) teacher: Relation<User>;
  @Column() assessment: string;
  @Column({ type: 'real', default: 100 }) maxScore: number;
  @Column({ default: 'DRAFT' }) status: SheetStatus;
  @Column({ default: '' }) reviewNote: string;
  @OneToMany(() => Mark, (m) => m.sheet) marks: Relation<Mark[]>;
}

@Entity('marks')
@Unique(['sheet', 'student'])
export class Mark extends Base {
  @ManyToOne(() => MarkSheet, (s) => s.marks, { nullable: false, onDelete: 'CASCADE' }) sheet: Relation<MarkSheet>;
  @ManyToOne(() => Student, { nullable: false, onDelete: 'CASCADE' }) student: Relation<Student>;
  @Column({ type: 'real', nullable: true }) score: number | null;
  @Column({ default: '' }) remark: string;
}

export type ReportStatus = 'GENERATED' | 'SUBMITTED' | 'REJECTED' | 'APPROVED';

/** Report cards for one class + term; `data` is the snapshot shown on the cards. */
@Entity('report_batches')
@Unique(['schoolClass', 'term'])
export class ReportBatch extends Base {
  @ManyToOne(() => SchoolClass, { nullable: false }) schoolClass: Relation<SchoolClass>;
  @ManyToOne(() => Term, { nullable: false }) term: Relation<Term>;
  @Column({ default: 'GENERATED' }) status: ReportStatus;
  @Column({ default: '' }) decisionNote: string;
  @Column({ default: '' }) generatedByName: string;
  @Column({ type: 'jsonb', default: {} }) data: unknown;
  /** When the links to the approved cards were last sent to the parents. */
  @Column({ type: 'timestamptz', nullable: true }) sentAt: Date | null;
  @Column({ default: '' }) sentByName: string;
}

@Entity('student_attendance')
@Unique(['student', 'date', 'lesson', 'schoolClass'])
export class StudentAttendance extends Base {
  @ManyToOne(() => Student, { nullable: false, onDelete: 'CASCADE' }) student: Relation<Student>;
  @ManyToOne(() => SchoolClass, { nullable: false }) schoolClass: Relation<SchoolClass>;
  @ManyToOne(() => Subject, { nullable: false }) subject: Relation<Subject>;
  @ManyToOne(() => User, { nullable: false }) teacher: Relation<User>;
  @Index() @Column({ type: 'date' }) date: string;
  /** Lesson / period number in the day. */
  @Column({ default: 1 }) lesson: number;
  @Column({ default: 'PRESENT' }) status: 'PRESENT' | 'ABSENT' | 'LATE' | 'EXCUSED';
  @Column({ default: '' }) note: string;
}

@Entity('teacher_attendance')
@Unique(['teacher', 'date'])
export class TeacherAttendance extends Base {
  @ManyToOne(() => User, { nullable: false, onDelete: 'CASCADE' }) teacher: Relation<User>;
  @Index() @Column({ type: 'date' }) date: string;
  @Column({ default: 'PRESENT' }) status: 'PRESENT' | 'ABSENT' | 'LATE' | 'PERMISSION';
  @Column({ default: '' }) note: string;
  @Column({ default: '' }) recordedByName: string;
  /** The moment this teacher's status was marked (or last changed). */
  @Column({ type: 'timestamptz', nullable: true }) recordedAt: Date | null;
}

@Entity('fee_structures')
export class FeeStructure extends Base {
  @Column() name: string;
  @Column({ default: 'Tuition' }) category: string;
  @Column(money) amount: number;
  /** Level names this fee applies to, comma separated (e.g. "P4,P5"). Empty means every class. */
  @Column({ default: '' }) section: string;
  /** ONCE (e.g. registration), YEARLY, or TERMLY (charged again each term). */
  @Column({ default: 'YEARLY' }) frequency: 'ONCE' | 'YEARLY' | 'TERMLY';
  @ManyToOne(() => Term, { nullable: true, onDelete: 'SET NULL' }) term: Relation<Term> | null;
}

@Entity('charges')
export class Charge extends Base {
  @ManyToOne(() => Student, { nullable: false, onDelete: 'RESTRICT' }) student: Relation<Student>;
  @ManyToOne(() => Term, { nullable: true, onDelete: 'SET NULL' }) term: Relation<Term> | null;
  @Column() description: string;
  @Column(money) amount: number;
  @Column({ type: 'date', nullable: true }) dueDate: string | null;
  @Column({ default: '' }) createdByName: string;
}

@Entity('payments')
export class Payment extends Base {
  @Index({ unique: true }) @Column() receiptNo: string;
  @ManyToOne(() => Student, { nullable: false, onDelete: 'RESTRICT' }) student: Relation<Student>;
  @Column(money) amount: number;
  @Column({ default: 'CASH' }) method: string;
  @Column({ default: '' }) reference: string;
  /** The school bank account that received the money, when not cash. */
  @Column({ default: '' }) account: string;
  @Column({ type: 'date' }) paidOn: string;
  @Column({ default: '' }) note: string;
  @Column({ default: '' }) receivedByName: string;
  /** Payments are never deleted; a mistake is voided and stays traceable. */
  @Column({ default: false }) voided: boolean;
  @Column({ default: '' }) voidReason: string;
}

@Entity('expenses')
export class Expense extends Base {
  @Column() category: string;
  @Column() description: string;
  @Column(money) amount: number;
  @Column({ type: 'date' }) date: string;
  @Column({ default: '' }) payee: string;
  @Column({ default: '' }) recordedByName: string;
}

@Entity('budgets')
@Unique(['academicYear', 'category'])
export class Budget extends Base {
  @ManyToOne(() => AcademicYear, { nullable: false, eager: true, onDelete: 'CASCADE' }) academicYear: Relation<AcademicYear>;
  @Column() category: string;
  @Column(money) plannedAmount: number;
  @Column({ default: '' }) note: string;
}

@Entity('notices')
export class Notice extends Base {
  @Column() title: string;
  @Column({ type: 'text', default: '' }) body: string;
  @Column({ default: 'ALL STAFF' }) audience: string;
  @Column({ default: 'DRAFT' }) status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  @Column({ default: '' }) createdByName: string;
}

@Entity('messages')
export class Message extends Base {
  @Column({ default: 'INDIVIDUAL' }) type: 'INDIVIDUAL' | 'ANNOUNCEMENT';
  @ManyToOne(() => Student, { nullable: true, onDelete: 'CASCADE' }) student: Relation<Student> | null;
  @ManyToOne(() => Guardian, { nullable: true, onDelete: 'SET NULL' }) guardian: Relation<Guardian> | null;
  @Column({ default: 'GENERAL' }) topic: string;
  @Column() subject: string;
  @Column({ type: 'text' }) body: string;
  @Column({ default: '' }) recipient: string;
  @Column({ default: 'RECORDED' }) deliveryStatus: string;
  @Column({ type: 'varchar', nullable: true }) sentById: string | null;
  @Column({ default: '' }) sentByName: string;
}

@Entity('tasks')
export class Task extends Base {
  @Column() title: string;
  @Column({ type: 'text', default: '' }) description: string;
  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' }) assignedTo: Relation<User> | null;
  @Column({ type: 'date', nullable: true }) dueDate: string | null;
  @Column({ default: 'PENDING' }) status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';
  @Column({ default: 'NORMAL' }) priority: string;
  @Column({ default: '' }) createdByName: string;
}

@Entity('calendar_events')
export class CalendarEvent extends Base {
  @Column() title: string;
  @Column({ type: 'text', default: '' }) description: string;
  @Column({ default: 'EVENT' }) type: string;
  @Column({ type: 'timestamptz' }) startsAt: Date;
  @Column({ type: 'timestamptz', nullable: true }) endsAt: Date | null;
  @Column({ default: '' }) location: string;
}

/** Public-website content managed from the MIS (news, announcements, programs, leadership). */
@Entity('cms_contents')
export class CmsContent extends Base {
  @Index() @Column() type: 'NEWS' | 'ANNOUNCEMENT' | 'PROGRAM' | 'LEADERSHIP' | 'EVENT';
  /** Date and time as shown on the website, e.g. "25th October 2026" and "At 8:00 am". */
  @Column({ default: '' }) dateLabel: string;
  @Column({ default: '' }) timeLabel: string;
  /** Extra pictures (the photo gallery of an event). */
  @Column({ type: 'jsonb', default: () => "'[]'" }) images: string[];
  @Column() title: string;
  @Column({ default: '' }) summary: string;
  @Column({ type: 'text', default: '' }) body: string;
  /** Programs: what the program offers, one point per line. */
  @Column({ type: 'text', default: '' }) details: string;
  @Column({ default: '' }) imageUrl: string;
  @Column({ default: 'en' }) language: string;
  @Column({ default: 'DRAFT' }) status: 'DRAFT' | 'PUBLISHED';
  @Column({ default: 0 }) sortOrder: number;
  @Column({ type: 'timestamptz', nullable: true }) publishedAt: Date | null;
}
