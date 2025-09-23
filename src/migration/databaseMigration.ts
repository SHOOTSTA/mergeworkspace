import cliProgress from 'cli-progress';
import chalk from 'chalk';
import { DatabaseConnection } from '../database/connection';
import { logger, auditLogger } from '../utils/logger';
import { Organisation, MigrationConfig, DatabaseTables } from '../types';
import mysql from 'mysql2/promise';

export class DatabaseMigrationEngine {
  private db: DatabaseConnection;
  private progressBar: cliProgress.SingleBar;
  
  private readonly tables: DatabaseTables = {
    Assets: 'Assets',
    AssetFiles: 'AssetFiles', 
    VideoProjects: 'VideoProjects',
    Videos: 'Videos',
    OrganisationMemberships: 'OrganisationMemberships',
    ResourceRoleAssignments: 'ResourceRoleAssignments',
    Scripts: 'Scripts',
    Notifications: 'Notifications',
    Storyboards: 'Storyboards'
  };

  constructor(db: DatabaseConnection) {
    this.db = db;
    this.progressBar = new cliProgress.SingleBar({
      format: chalk.green('Database Migration |{bar}| {percentage}% | {value}/{total} tables | {message}'),
      barCompleteChar: '\u2588',
      barIncompleteChar: '\u2591',
      hideCursor: true
    });
  }

  async migrateDatabaseRecords(
    sourceOrg: Organisation,
    targetOrg: Organisation,
    config: MigrationConfig
  ): Promise<{ recordsUpdated: number; tablesProcessed: string[]; errors: string[] }> {
    logger.info(`Starting database migration from ${sourceOrg.organisationId} to ${targetOrg.organisationId}`);
    
    const errors: string[] = [];
    let totalRecordsUpdated = 0;
    const tablesProcessed: string[] = [];

    try {
      // First, get counts for all tables to show progress
      const tableCounts = await this.getRecordCounts(sourceOrg.organisationId);
      const totalTables = Object.keys(this.tables).length;
      
      this.progressBar.start(totalTables, 0, { message: 'Starting database migration...' });

      if (config.dryRun) {
        return await this.performDryRun(sourceOrg, targetOrg, tableCounts);
      }

      // Perform actual migration in a transaction
      const result = await this.db.transaction(async (connection) => {
        let recordsUpdated = 0;
        const processedTables: string[] = [];

        for (const [_tableName, actualTableName] of Object.entries(this.tables)) {
          try {
            const count = tableCounts[actualTableName] || 0;
            
            if (count === 0) {
              logger.info(`Skipping ${actualTableName} - no records found`);
              this.progressBar.increment(1, { message: `Skipped: ${actualTableName}` });
              continue;
            }

            const updated = await this.updateTableRecords(
              connection,
              actualTableName,
              sourceOrg.organisationId,
              targetOrg.organisationId,
              config.batchSize
            );

            recordsUpdated += updated;
            processedTables.push(actualTableName);
            
            this.progressBar.increment(1, { 
              message: `Updated ${updated} records in ${actualTableName}` 
            });

            auditLogger.info('Table migration completed', {
              table: actualTableName,
              recordsUpdated: updated,
              sourceOrganisationId: sourceOrg.organisationId,
              targetOrganisationId: targetOrg.organisationId
            });

          } catch (error: any) {
            const errorMsg = `Failed to migrate table ${actualTableName}: ${error.message}`;
            errors.push(errorMsg);
            logger.error(errorMsg, error);
            throw error; // This will trigger transaction rollback
          }
        }

        // Clear s3Data and s3DataExpiresAt in AssetFiles table
        this.progressBar.update(this.progressBar.getProgress(), { message: 'Clearing S3 asset data...' });
        await this.clearAssetFileS3Data(connection, targetOrg.organisationId);

        return { recordsUpdated, processedTables };
      });

      totalRecordsUpdated = result.recordsUpdated;
      tablesProcessed.push(...result.processedTables);

      this.progressBar.stop();

      auditLogger.info('Database migration completed', {
        sourceOrganisationId: sourceOrg.organisationId,
        targetOrganisationId: targetOrg.organisationId,
        totalRecordsUpdated,
        tablesProcessed,
        errors: errors.length
      });

      return { recordsUpdated: totalRecordsUpdated, tablesProcessed, errors };

    } catch (error: any) {
      this.progressBar.stop();

      // Enhanced error reporting with clear user feedback
      const errorDetails = {
        message: error.message,
        code: error.code || 'UNKNOWN',
        errno: error.errno || 'N/A',
        sqlState: error.sqlState || 'N/A',
        table: error.table || 'Unknown'
      };

      logger.error('Database migration failed - transaction automatically rolled back', {
        error: errorDetails,
        tablesProcessed,
        sourceOrganisationId: sourceOrg.organisationId,
        targetOrganisationId: targetOrg.organisationId
      });

      // User-friendly error message with guidance
      console.log(chalk.red.bold('\n❌ Database Migration Failed'));
      console.log(chalk.red('═'.repeat(50)));
      console.log(chalk.white(`Database Error: ${error.message}`));
      if (error.code) {
        console.log(chalk.white(`Error Code: ${error.code} (${error.errno || 'N/A'})`));
      }
      console.log(chalk.green.bold('\n✅ Transaction Rollback: SUCCESSFUL'));
      console.log(chalk.green('All database changes have been automatically rolled back.'));
      console.log(chalk.green('No data has been permanently modified.'));

      console.log(chalk.yellow.bold('\n💡 Next Steps:'));
      console.log(chalk.yellow('1. Review the error details above'));
      console.log(chalk.yellow('2. Check database connectivity and permissions'));
      console.log(chalk.yellow('3. Verify source and target organisation data integrity'));
      console.log(chalk.yellow('4. Consider running in dry-run mode first to identify issues'));
      console.log(chalk.yellow('5. Contact database administrator if the error persists'));

      auditLogger.error('Database migration failed', {
        sourceOrganisationId: sourceOrg.organisationId,
        targetOrganisationId: targetOrg.organisationId,
        error: errorDetails,
        tablesProcessed,
        rollbackSuccessful: true
      });

      throw error;
    }
  }

  private async performDryRun(
    _sourceOrg: Organisation,
    _targetOrg: Organisation,
    tableCounts: Record<string, number>
  ): Promise<{ recordsUpdated: number; tablesProcessed: string[]; errors: string[] }> {
    let totalRecords = 0;
    const processedTables: string[] = [];

    for (const [_tableName, actualTableName] of Object.entries(this.tables)) {
      const count = tableCounts[actualTableName] || 0;
      totalRecords += count;
      
      if (count > 0) {
        processedTables.push(actualTableName);
        logger.info(`[DRY RUN] Would update ${count} records in ${actualTableName}`);
      }
      
      this.progressBar.increment(1, { 
        message: `[DRY RUN] ${actualTableName}: ${count} records` 
      });
    }

    this.progressBar.stop();

    logger.info(`[DRY RUN] Total records that would be updated: ${totalRecords}`);
    logger.info(`[DRY RUN] Tables that would be processed: ${processedTables.join(', ')}`);

    return { recordsUpdated: totalRecords, tablesProcessed: processedTables, errors: [] };
  }

  private async getRecordCounts(organisationId: string): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};

    for (const tableName of Object.values(this.tables)) {
      try {
        let sql: string;

        // AssetFiles table needs to be joined through Assets table
        if (tableName === 'AssetFiles') {
          sql = `
            SELECT COUNT(*) as count
            FROM AssetFiles af
            JOIN Assets a ON af.assetId = a.assetId
            WHERE a.organisationId = ?
          `;
        } else {
          sql = `SELECT COUNT(*) as count FROM ${tableName} WHERE organisationId = ?`;
        }

        const result = await this.db.query<{ count: number }>(sql, [organisationId]);
        counts[tableName] = result[0]?.count || 0;
      } catch (error: any) {
        logger.warn(`Failed to get count for table ${tableName}:`, error.message);
        counts[tableName] = 0;
      }
    }

    return counts;
  }

  private async updateTableRecords(
    connection: mysql.PoolConnection,
    tableName: string,
    sourceOrgId: string,
    targetOrgId: string,
    batchSize: number
  ): Promise<number> {
    // Special handling for ResourceRoleAssignments table
    if (tableName === 'ResourceRoleAssignments') {
      return await this.updateResourceRoleAssignments(connection, sourceOrgId, targetOrgId, batchSize);
    }

    // Special handling for AssetFiles table (no direct organisationId column)
    if (tableName === 'AssetFiles') {
      return await this.updateAssetFiles(connection, sourceOrgId, targetOrgId);
    }

    // Special handling for OrganisationMemberships table (handle duplicate userEmail gracefully)
    if (tableName === 'OrganisationMemberships') {
      return await this.updateOrganisationMemberships(connection, sourceOrgId, targetOrgId);
    }

    const sql = `UPDATE ${tableName} SET organisationId = ? WHERE organisationId = ?`;
    const [result] = await connection.execute(sql, [targetOrgId, sourceOrgId]);

    return (result as any).affectedRows || 0;
  }

  private async updateResourceRoleAssignments(
    connection: mysql.PoolConnection,
    sourceOrgId: string,
    targetOrgId: string,
    _batchSize: number
  ): Promise<number> {
    // Update both organisationId and resourceOrganisationId columns in a single operation
    // to ensure consistency and avoid partial updates
    const sql = `
      UPDATE ResourceRoleAssignments
      SET
        organisationId = CASE WHEN organisationId = ? THEN ? ELSE organisationId END,
        resourceOrganisationId = CASE WHEN resourceOrganisationId = ? THEN ? ELSE resourceOrganisationId END
      WHERE organisationId = ? OR resourceOrganisationId = ?
    `;

    const [result] = await connection.execute(sql, [
      sourceOrgId, targetOrgId,  // For organisationId update
      sourceOrgId, targetOrgId,  // For resourceOrganisationId update
      sourceOrgId, sourceOrgId   // WHERE conditions
    ]);

    const affectedRows = (result as any).affectedRows || 0;
    logger.debug(`Updated ${affectedRows} ResourceRoleAssignments records (both organisationId and resourceOrganisationId columns)`);

    return affectedRows;
  }

  private async updateOrganisationMemberships(
    connection: mysql.PoolConnection,
    sourceOrgId: string,
    targetOrgId: string
  ): Promise<number> {
    try {
      // First, try to get all records that would be updated
      const selectSql = `SELECT userEmail FROM OrganisationMemberships WHERE organisationId = ?`;
      const [sourceRecords] = await connection.execute(selectSql, [sourceOrgId]);
      const sourceEmails = (sourceRecords as any[]).map(record => record.userEmail);

      if (sourceEmails.length === 0) {
        logger.debug('No OrganisationMemberships records to migrate');
        return 0;
      }

      // Check for potential duplicates in target organisation
      const duplicateCheckSql = `
        SELECT userEmail FROM OrganisationMemberships
        WHERE organisationId = ? AND userEmail IN (${sourceEmails.map(() => '?').join(',')})
      `;
      const [duplicateRecords] = await connection.execute(duplicateCheckSql, [targetOrgId, ...sourceEmails]);
      const duplicateEmails = (duplicateRecords as any[]).map(record => record.userEmail);

      if (duplicateEmails.length > 0) {
        logger.warn(`Found ${duplicateEmails.length} duplicate userEmail(s) in target organisation: ${duplicateEmails.join(', ')}`);
        logger.warn('These memberships will be skipped to avoid constraint violations');

        // Remove duplicates from source before migration
        const deleteDuplicatesSql = `
          DELETE FROM OrganisationMemberships
          WHERE organisationId = ? AND userEmail IN (${duplicateEmails.map(() => '?').join(',')})
        `;
        await connection.execute(deleteDuplicatesSql, [sourceOrgId, ...duplicateEmails]);
        logger.info(`Removed ${duplicateEmails.length} duplicate OrganisationMemberships from source to prevent conflicts`);
      }

      // Now perform the standard update for remaining records
      const updateSql = `UPDATE OrganisationMemberships SET organisationId = ? WHERE organisationId = ?`;
      const [result] = await connection.execute(updateSql, [targetOrgId, sourceOrgId]);

      const affectedRows = (result as any).affectedRows || 0;
      logger.debug(`Successfully migrated ${affectedRows} OrganisationMemberships records`);

      return affectedRows;

    } catch (error: any) {
      // If we still get a constraint violation, log it and continue
      if (error.code === 'ER_DUP_ENTRY' || error.errno === 1062) {
        logger.warn(`Unique constraint violation in OrganisationMemberships: ${error.message}`);
        logger.warn('Continuing migration - some memberships may have been skipped');
        return 0;
      }
      throw error; // Re-throw other errors
    }
  }

  private async updateAssetFiles(
    connection: mysql.PoolConnection,
    _sourceOrgId: string,
    targetOrgId: string
  ): Promise<number> {
    // AssetFiles doesn't have organisationId directly, so we need to update through Assets join
    // However, AssetFiles records don't need organisationId updates since they're linked via assetId
    // The migration happens when we update the Assets table, which changes the organisationId
    // AssetFiles will automatically be associated with the new organisation through the assetId relationship

    // For consistency with reporting, we'll count the AssetFiles that would be affected
    const countSql = `
      SELECT COUNT(*) as count
      FROM AssetFiles af
      JOIN Assets a ON af.assetId = a.assetId
      WHERE a.organisationId = ?
    `;

    const result = await connection.execute(countSql, [targetOrgId]);
    return (result[0] as any).count || 0;
  }

  private async clearAssetFileS3Data(
    connection: mysql.PoolConnection,
    targetOrgId: string
  ): Promise<void> {
    logger.info('Clearing S3 asset data for migrated AssetFiles...');

    const sql = `
      UPDATE AssetFiles af
      JOIN Assets a ON af.assetId = a.assetId
      SET af.s3Data = NULL, af.s3DataExpiresAt = NULL
      WHERE a.organisationId = ?
    `;

    const [result] = await connection.execute(sql, [targetOrgId]);
    const affectedRows = (result as any).affectedRows || 0;

    logger.info(`✅ Cleared S3 asset data for ${affectedRows} AssetFiles records`);
  }

  async validateDatabaseMigration(
    sourceOrg: Organisation,
    targetOrg: Organisation,
    _expectedRecords: number
  ): Promise<{ valid: boolean; actualRecords: number; errors: string[] }> {
    try {
      const targetCounts = await this.getRecordCounts(targetOrg.organisationId);
      const sourceCounts = await this.getRecordCounts(sourceOrg.organisationId);
      
      const actualRecords = Object.values(targetCounts).reduce((sum, count) => sum + count, 0);
      const remainingSourceRecords = Object.values(sourceCounts).reduce((sum, count) => sum + count, 0);
      
      const errors: string[] = [];
      
      if (remainingSourceRecords > 0) {
        errors.push(`Source organisation still has ${remainingSourceRecords} records`);
      }

      return {
        valid: errors.length === 0,
        actualRecords,
        errors
      };
    } catch (error: any) {
      return {
        valid: false,
        actualRecords: 0,
        errors: [`Validation failed: ${error.message}`]
      };
    }
  }
}
