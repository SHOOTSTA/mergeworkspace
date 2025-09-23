import winston from 'winston';
import path from 'path';
import fs from 'fs';

// Ensure logs directory exists
const logsDir = path.join(process.cwd(), 'logs');
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

const logFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.errors({ stack: true }),
  winston.format.printf(({ timestamp, level, message, stack }) => {
    return `${timestamp} [${level.toUpperCase()}]: ${stack || message}`;
  })
);

const consoleTransport = new winston.transports.Console({
  format: winston.format.combine(
    winston.format.colorize(),
    logFormat
  )
});

export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: logFormat,
  transports: [
    consoleTransport,
    new winston.transports.File({
      filename: path.join(logsDir, 'migration.log'),
      maxsize: 10 * 1024 * 1024, // 10MB
      maxFiles: 5
    }),
    new winston.transports.File({
      filename: path.join(logsDir, 'error.log'),
      level: 'error',
      maxsize: 10 * 1024 * 1024, // 10MB
      maxFiles: 5
    })
  ]
});

export const auditLogger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.json()
  ),
  transports: [
    new winston.transports.File({
      filename: path.join(logsDir, 'audit.log'),
      maxsize: 50 * 1024 * 1024, // 50MB
      maxFiles: 10
    })
  ]
});

export function logMigrationStart(sourceOrgId: string, targetOrgId: string, dryRun: boolean): void {
  auditLogger.info('Migration started', {
    sourceOrganisationId: sourceOrgId,
    targetOrganisationId: targetOrgId,
    dryRun,
    timestamp: new Date().toISOString(),
    action: 'MIGRATION_START'
  });
}

export function logMigrationComplete(
  sourceOrgId: string, 
  targetOrgId: string, 
  result: { s3FilesTransferred: number; databaseRecordsUpdated: number; duration: number }
): void {
  auditLogger.info('Migration completed', {
    sourceOrganisationId: sourceOrgId,
    targetOrganisationId: targetOrgId,
    s3FilesTransferred: result.s3FilesTransferred,
    databaseRecordsUpdated: result.databaseRecordsUpdated,
    duration: result.duration,
    timestamp: new Date().toISOString(),
    action: 'MIGRATION_COMPLETE'
  });
}

export function logError(action: string, error: Error, context?: any): void {
  auditLogger.error('Migration error', {
    action,
    error: error.message,
    stack: error.stack,
    context,
    timestamp: new Date().toISOString()
  });
}

// Helper functions to control console logging verbosity during operations
export function setConsoleLogLevel(level: string): void {
  consoleTransport.level = level;
}

export function restoreConsoleLogLevel(): void {
  consoleTransport.level = process.env.LOG_LEVEL || 'info';
}
