import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { createObserveModule } from '@nestjs/observe';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ReportTemplatesController, TeacherAssignmentsController } from './academics/assignments.controller.js';
import { MarksController, ReportCardsController } from './academics/marks.controllers.js';
import { AuditController, RolesController, SettingsController, UsersController } from './admin/admin.controllers.js';
import { AttendanceController, TeacherAttendanceController } from './attendance/attendance.controllers.js';
import { AuthController } from './auth/auth.controller.js';
import { AuthService } from './auth/auth.service.js';
import { MailService } from './auth/mail.service.js';
import { DocumentsController, MessagesController, NoticesController, TasksController } from './comms/comms.controllers.js';
import { AuditInterceptor, AuditService } from './common/audit.js';
import { AuthGuard } from './common/auth.js';
import { DashboardController } from './dashboard.controller.js';
import * as core from './entities/core.js';
import * as operations from './entities/operations.js';
import { WebsiteController } from './website/website.controllers.js';
import * as school from './entities/school.js';
import { FinanceController } from './finance/finance.controller.js';
import { RESOURCE_CONTROLLERS } from './resources.js';
import { SeedService } from './seed.service.js';
import { ApplicationsController, StudentsController } from './students/students.controllers.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

// Every exported class in the entity files (except the abstract Base) is a table.
const exported: unknown[] = [...Object.values(core), ...Object.values(school), ...Object.values(operations)];
export const ENTITIES = exported.filter((v): v is new () => object => typeof v === 'function' && v !== core.Base);

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    // Distributed tracing, auto-correlated logs, request/job metrics, error
    // telemetry, alarms, and more — out of the box. Sign up at https://observe.nestjs.com,
    // then run `npx @nestjs/observe link` to write your key pair into .env.
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY ?? 'YOUR_APP_KEY',
      appSecret: process.env.OBSERVE_APP_SECRET ?? 'YOUR_APP_SECRET',
      serviceId: 'mis-backend',
    }),
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        type: 'postgres' as const,
        host: process.env.DB_HOST ?? 'localhost',
        port: Number(process.env.DB_PORT ?? 5432),
        username: process.env.DB_USER ?? 'postgres',
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME ?? 'mis_db',
        entities: ENTITIES,
        // Tables follow the entities automatically in development. Before going
        // live, set DB_SYNC=false and manage schema changes with migrations.
        synchronize: process.env.DB_SYNC !== 'false',
      }),
    }),
    TypeOrmModule.forFeature(ENTITIES),
  ],
  controllers: [
    WebsiteController,
    AuthController,
    UsersController,
    RolesController,
    AuditController,
    SettingsController,
    DashboardController,
    StudentsController,
    ApplicationsController,
    MarksController,
    ReportCardsController,
    TeacherAssignmentsController,
    ReportTemplatesController,
    AttendanceController,
    TeacherAttendanceController,
    FinanceController,
    NoticesController,
    MessagesController,
    TasksController,
    DocumentsController,
    ...RESOURCE_CONTROLLERS,
  ],
  providers: [
    AuthService,
    MailService,
    AuditService,
    SeedService,
    StudentsController,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AppModule {}
