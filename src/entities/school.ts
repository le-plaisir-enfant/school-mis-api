import { Column, Entity, Index, ManyToOne, OneToMany, Unique, type Relation } from 'typeorm';
import { Base, User } from './core.js';

export const SECTIONS = ['BABY_CARE', 'NURSERY', 'LOWER_PRIMARY', 'UPPER_PRIMARY'] as const;

@Entity('academic_years')
export class AcademicYear extends Base {
  @Column({ unique: true }) name: string;
  @Column({ type: 'date' }) startDate: string;
  @Column({ type: 'date' }) endDate: string;
  @Column({ default: false }) isCurrent: boolean;
}

@Entity('terms')
export class Term extends Base {
  @Column() name: string;
  @ManyToOne(() => AcademicYear, { eager: true, onDelete: 'CASCADE', nullable: false })
  academicYear: Relation<AcademicYear>;
  @Column({ type: 'date' }) startDate: string;
  @Column({ type: 'date' }) endDate: string;
  @Column({ default: false }) isCurrent: boolean;
}

@Entity('levels')
export class Level extends Base {
  @Column({ unique: true }) name: string;
  @Column() section: string;
  @Column({ default: 0 }) sortOrder: number;
}

@Entity('classes')
export class SchoolClass extends Base {
  @Column({ unique: true }) name: string;
  @ManyToOne(() => Level, { eager: true, nullable: false }) level: Relation<Level>;
  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' }) classTeacher: Relation<User> | null;
  @Column({ default: 0 }) capacity: number;
}

@Entity('subjects')
export class Subject extends Base {
  @Column({ unique: true }) name: string;
  @Column({ default: '' }) code: string;
}

@Entity('teacher_assignments')
@Unique(['teacher', 'schoolClass', 'subject', 'academicYear'])
export class TeacherAssignment extends Base {
  @ManyToOne(() => User, { nullable: false, onDelete: 'CASCADE' }) teacher: Relation<User>;
  @ManyToOne(() => SchoolClass, { nullable: false, onDelete: 'CASCADE' }) schoolClass: Relation<SchoolClass>;
  @ManyToOne(() => Subject, { nullable: false, onDelete: 'CASCADE' }) subject: Relation<Subject>;
  @ManyToOne(() => AcademicYear, { nullable: false, onDelete: 'CASCADE' }) academicYear: Relation<AcademicYear>;
}

@Entity('timetable_entries')
export class TimetableEntry extends Base {
  @ManyToOne(() => SchoolClass, { nullable: false, onDelete: 'CASCADE' }) schoolClass: Relation<SchoolClass>;
  @ManyToOne(() => Subject, { nullable: false, onDelete: 'CASCADE' }) subject: Relation<Subject>;
  @ManyToOne(() => User, { nullable: false, onDelete: 'CASCADE' }) teacher: Relation<User>;
  /** 1 = Monday … 5 = Friday */
  @Column() dayOfWeek: number;
  @Column({ type: 'time' }) startTime: string;
  @Column({ type: 'time' }) endTime: string;
  @Column({ default: '' }) room: string;
}

@Entity('students')
export class Student extends Base {
  @Index({ unique: true }) @Column() regNo: string;
  @Column() firstName: string;
  @Column() lastName: string;
  @Column({ default: '' }) gender: string;
  @Column({ type: 'date', nullable: true }) dateOfBirth: string | null;
  @Column({ default: 'Rwandan' }) nationality: string;
  @Column({ default: '' }) address: string;
  @Column({ default: 'ACTIVE' }) status: 'ACTIVE' | 'SUSPENDED' | 'LEFT' | 'GRADUATED';
  @ManyToOne(() => SchoolClass, { nullable: true, onDelete: 'SET NULL' }) currentClass: Relation<SchoolClass> | null;
  /** Who prepared/collected the registration information (e.g. Secretary). */
  @Column({ default: '' }) preparedBy: string;
  /** Who entered the record into the MIS. */
  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' }) enteredBy: Relation<User> | null;
  @Column({ default: '' }) notes: string;
  @OneToMany(() => Guardian, (g) => g.student) guardians: Relation<Guardian[]>;
  @OneToMany(() => Enrollment, (e) => e.student) enrollments: Relation<Enrollment[]>;
}

@Entity('guardians')
export class Guardian extends Base {
  @ManyToOne(() => Student, (s) => s.guardians, { nullable: false, onDelete: 'CASCADE' }) student: Relation<Student>;
  @Column() fullName: string;
  @Column({ default: '' }) relationship: string;
  @Column({ default: '' }) phone: string;
  @Column({ default: '' }) email: string;
  @Column({ default: '' }) address: string;
  @Column({ default: false }) isPrimary: boolean;
}

/** One row per student per academic year: preserves class history. */
@Entity('enrollments')
@Unique(['student', 'academicYear'])
export class Enrollment extends Base {
  @ManyToOne(() => Student, (s) => s.enrollments, { nullable: false, onDelete: 'CASCADE' }) student: Relation<Student>;
  @ManyToOne(() => SchoolClass, { nullable: false }) schoolClass: Relation<SchoolClass>;
  @ManyToOne(() => AcademicYear, { nullable: false }) academicYear: Relation<AcademicYear>;
  @Column({ default: 'ENROLLED' }) status: string;
}

@Entity('applications')
export class Application extends Base {
  @Column() childFirstName: string;
  @Column() childLastName: string;
  @Column({ default: '' }) gender: string;
  @Column({ type: 'date', nullable: true }) dateOfBirth: string | null;
  @Column({ default: '' }) nationality: string;
  @Column({ default: '' }) levelApplied: string;
  @Column() guardianName: string;
  @Column({ default: '' }) relationship: string;
  @Column() guardianPhone: string;
  @Column({ default: '' }) guardianEmail: string;
  @Column({ default: '' }) address: string;
  @Column({ default: '' }) message: string;
  @Column({ default: 'NEW' }) status: 'NEW' | 'FOLLOW_UP' | 'APPROVED' | 'REJECTED';
  @Column({ default: '' }) staffNotes: string;
  @Column({ type: 'varchar', nullable: true }) studentId: string | null;
}

@Entity('documents')
export class DocumentFile extends Base {
  @Column() title: string;
  @Column({ default: 'GENERAL' }) category: string;
  @Index() @Column({ default: 'GENERAL' }) ownerType: 'GENERAL' | 'STUDENT' | 'STAFF' | 'FINANCE';
  @Index() @Column({ type: 'varchar', nullable: true }) ownerId: string | null;
  @Column() fileName: string;
  @Column({ select: false }) storedName: string;
  @Column({ default: '' }) mimeType: string;
  @Column({ default: 0 }) size: number;
  @Column({ default: '' }) uploadedByName: string;
}

@Entity('staff_profiles')
export class StaffProfile extends Base {
  @Index({ unique: true }) @Column() staffNo: string;
  @Column() fullName: string;
  @Column({ default: '' }) position: string;
  @Column({ default: '' }) department: string;
  @Column({ default: '' }) phone: string;
  @Column({ default: '' }) email: string;
  @Column({ type: 'date', nullable: true }) hireDate: string | null;
  @Column({ default: '' }) contractType: string;
  @Column({ default: 'ACTIVE' }) status: string;
  @Column({ default: false }) showOnWebsite: boolean;
  @Column({ default: '' }) bio: string;
  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' }) user: Relation<User> | null;
}
