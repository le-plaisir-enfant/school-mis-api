import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  type Relation,
} from 'typeorm';

export abstract class Base {
  @PrimaryGeneratedColumn('uuid') id: string;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

/** numeric columns come back from pg as strings; convert to numbers. */
export const money = {
  type: 'numeric' as const,
  precision: 14,
  scale: 2,
  default: 0,
  transformer: { to: (v: unknown) => v, from: (v: string | null) => (v == null ? null : Number(v)) },
};

@Entity('roles')
export class Role extends Base {
  @Column({ unique: true }) key: string;
  @Column() name: string;
  @Column({ default: '' }) description: string;
  @Column({ type: 'varchar', nullable: true }) scope: string | null;
  @Column({ type: 'jsonb', default: [] }) permissions: string[];
  @Column({ default: false }) isSystem: boolean;
}

export type UserStatus = 'INVITED' | 'ACTIVE' | 'INACTIVE';

@Entity('users')
export class User extends Base {
  @Column() fullName: string;
  @Index({ unique: true }) @Column() username: string;
  @Index({ unique: true }) @Column() email: string;
  @Column({ default: '' }) phone: string;
  @Column({ default: '' }) department: string;
  @Column({ type: 'varchar', nullable: true, select: false }) passwordHash: string | null;
  @ManyToOne(() => Role, { eager: true, nullable: false }) role: Relation<Role>;
  @Column({ default: 'INVITED' }) status: UserStatus;
  @Column({ default: 0 }) failedLogins: number;
  @Column({ type: 'timestamptz', nullable: true }) lockedUntil: Date | null;
  @Column({ type: 'timestamptz', nullable: true }) lastLoginAt: Date | null;
  /** Bumped on password change / deactivation to invalidate old sessions. */
  @Column({ default: 0 }) tokenVersion: number;
}

@Entity('auth_tokens')
export class AuthToken extends Base {
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) user: Relation<User>;
  @Column() type: 'INVITE' | 'OTP' | 'RESET';
  @Index() @Column() tokenHash: string;
  @Column({ type: 'timestamptz' }) expiresAt: Date;
  @Column({ type: 'timestamptz', nullable: true }) usedAt: Date | null;
  @Column({ default: 0 }) attempts: number;
}

@Entity('audit_logs')
export class AuditLog {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @Column({ type: 'varchar', nullable: true }) userId: string | null;
  @Column({ default: '' }) userName: string;
  @Index() @Column() module: string;
  @Column() action: string;
  @Column({ default: '' }) entityId: string;
  @Column({ default: '' }) details: string;
  @Column({ default: '' }) ip: string;
}

@Entity('settings')
export class Setting {
  @Column({ primary: true }) key: string;
  @Column({ type: 'jsonb', nullable: true }) value: unknown;
}

/** History of marks / report-card workflow transitions. */
@Entity('workflow_events')
export class WorkflowEvent {
  @PrimaryGeneratedColumn('uuid') id: string;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @Index() @Column() entityType: 'MARKSHEET' | 'REPORT' | 'APPLICATION';
  @Index() @Column() entityId: string;
  @Column() action: string;
  @Column({ default: '' }) fromStatus: string;
  @Column({ default: '' }) toStatus: string;
  @Column({ default: '' }) note: string;
  @Column({ type: 'varchar', nullable: true }) actorId: string | null;
  @Column({ default: '' }) actorName: string;
}
