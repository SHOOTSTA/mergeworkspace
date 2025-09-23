import chalk from 'chalk';
import { S3Service } from '../aws/s3Client';
import { DatabaseConnection } from '../database/connection';
import { S3MigrationEngine } from './s3Migration';
import { DatabaseMigrationEngine } from './databaseMigration';
import { CLIInterface } from '../cli/interface';
import { logger, logMigrationStart, logMigrationComplete, logError } from '../utils/logger';
import { Organisation, MigrationConfig, MigrationResult } from '../types';

export class MigrationOrchestrator {
  private s3Service: S3Service;
  private db: DatabaseConnection;
  private s3Migration: S3MigrationEngine;
  private dbMigration: DatabaseMigrationEngine;
  private cli: CLIInterface;

  constructor() {
    this.s3Service = new S3Service();
    this.cli = new CLIInterface();
    // Database connection will be initialized after VPN setup
    this.db = new DatabaseConnection();
    this.s3Migration = new S3MigrationEngine(this.s3Service, this.db);
    this.dbMigration = new DatabaseMigrationEngine(this.db);
  }

  async executeMigration(): Promise<MigrationResult> {
    const startTime = Date.now();
    let s3FilesTransferred = 0;
    let databaseRecordsUpdated = 0;
    const errors: string[] = [];

    try {
      // Display welcome and security warnings
      await this.cli.displayWelcome();

      // Validate AWS credentials first (required for VPN)
      this.cli.displayInfo('Validating AWS credentials...');
      const credentialsValid = await this.s3Service.validateCredentials();
      if (!credentialsValid) {
        throw new Error('AWS credentials validation failed. Please check your AWS configuration.');
      }
      this.cli.displaySuccess('AWS credentials validated successfully');

      // Optional VPN setup (now that AWS credentials are validated)
      const vpnEstablished = await this.cli.promptVPNSetup();

      // Reinitialize database connection with VPN config if established
      if (vpnEstablished) {
        const vpnDbConfig = this.cli.getDatabaseConfig();
        await this.db.close();
        this.db = new DatabaseConnection(vpnDbConfig);
        this.s3Migration = new S3MigrationEngine(this.s3Service, this.db);
        this.dbMigration = new DatabaseMigrationEngine(this.db);
      }

      // Connect to database
      this.cli.displayInfo('Connecting to database...');
      await this.db.connect();
      this.cli.displaySuccess('Database connection established');

      // Get available organisations
      this.cli.displayInfo('Loading available workspaces...');
      const [organisations, counts] = await Promise.all([
        this.db.getOrganisations(),
        this.db.getOrganisationCounts()
      ]);

      if (organisations.length === 0) {
        throw new Error('No active organisations found in database');
      }

      this.cli.displaySuccess(
        `Found ${counts.active} active workspaces (${counts.archived} archived workspaces excluded)`
      );

      // Interactive workspace selection
      const sourceWorkspace = await this.cli.selectSourceWorkspace(organisations);
      const targetWorkspace = await this.cli.selectTargetWorkspace(organisations, sourceWorkspace);

      // Migration options
      const options = await this.cli.selectMigrationOptions();
      
      const config: MigrationConfig = {
        sourceOrganisationId: sourceWorkspace.organisationId,
        targetOrganisationId: targetWorkspace.organisationId,
        dryRun: options.dryRun,
        quickScan: options.quickScan,
        batchSize: options.batchSize,
        s3ParallelTransfers: options.s3ParallelTransfers
      };

      // Pre-migration checklist
      if (!options.dryRun) {
        const checklistPassed = await this.cli.displayPreMigrationChecklist();
        if (!checklistPassed) {
          return {
            success: false,
            s3FilesTransferred: 0,
            databaseRecordsUpdated: 0,
            errors: ['Pre-migration checklist not completed'],
            duration: Date.now() - startTime
          };
        }
      }

      // Final confirmation
      const confirmed = await this.cli.confirmMigration(sourceWorkspace, targetWorkspace, options.dryRun, options.quickScan);
      if (!confirmed) {
        this.cli.displayInfo('Migration cancelled by user');
        return {
          success: false,
          s3FilesTransferred: 0,
          databaseRecordsUpdated: 0,
          errors: ['Migration cancelled by user'],
          duration: Date.now() - startTime
        };
      }

      // Log migration start
      logMigrationStart(sourceWorkspace.organisationId, targetWorkspace.organisationId, options.dryRun);

      // Phase 1: S3 Migration
      console.log(chalk.blue.bold('\n🗂️  Phase 1: S3 Data Migration'));
      console.log(chalk.blue('Migrating asset files between S3 buckets...\n'));

      const s3Result = await this.s3Migration.migrateS3Data(sourceWorkspace, targetWorkspace, config);
      s3FilesTransferred = s3Result.filesTransferred;
      errors.push(...s3Result.errors);

      if (s3Result.errors.length > 0) {
        this.cli.displayWarning(`S3 migration completed with ${s3Result.errors.length} errors`);
        s3Result.errors.forEach(error => logger.error('S3 Migration Error:', error));
      } else {
        this.cli.displaySuccess(`S3 migration completed successfully - ${s3FilesTransferred} files transferred`);
      }

      // Phase 2: Database Migration
      console.log(chalk.green.bold('\n🗄️  Phase 2: Database Migration'));
      console.log(chalk.green('Updating database records...\n'));

      const dbResult = await this.dbMigration.migrateDatabaseRecords(sourceWorkspace, targetWorkspace, config);
      databaseRecordsUpdated = dbResult.recordsUpdated;
      errors.push(...dbResult.errors);

      if (dbResult.errors.length > 0) {
        this.cli.displayWarning(`Database migration completed with ${dbResult.errors.length} errors`);
        dbResult.errors.forEach(error => logger.error('Database Migration Error:', error));
      } else {
        this.cli.displaySuccess(`Database migration completed successfully - ${databaseRecordsUpdated} records updated`);
      }

      // Validation Phase
      if (!options.dryRun) {
        console.log(chalk.yellow.bold('\n🔍 Phase 3: Validation'));
        await this.validateMigration(sourceWorkspace, targetWorkspace, s3FilesTransferred, databaseRecordsUpdated);
      }

      // Migration summary
      const duration = Date.now() - startTime;
      this.displayMigrationSummary(
        sourceWorkspace,
        targetWorkspace,
        s3FilesTransferred,
        databaseRecordsUpdated,
        duration,
        errors,
        options.dryRun
      );

      // Log completion
      logMigrationComplete(sourceWorkspace.organisationId, targetWorkspace.organisationId, {
        s3FilesTransferred,
        databaseRecordsUpdated,
        duration
      });

      return {
        success: errors.length === 0,
        s3FilesTransferred,
        databaseRecordsUpdated,
        errors,
        duration
      };

    } catch (error: any) {
      const duration = Date.now() - startTime;
      this.cli.displayError('Migration failed', error);
      logError('MIGRATION_FAILED', error, { s3FilesTransferred, databaseRecordsUpdated });
      
      return {
        success: false,
        s3FilesTransferred,
        databaseRecordsUpdated,
        errors: [error.message, ...errors],
        duration
      };
    } finally {
      await this.cleanup();
    }
  }

  private async validateMigration(
    sourceWorkspace: Organisation,
    targetWorkspace: Organisation,
    expectedS3Files: number,
    expectedDbRecords: number
  ): Promise<void> {
    try {
      // Validate S3 migration
      const s3Validation = await this.s3Migration.validateS3Migration(
        sourceWorkspace,
        targetWorkspace,
        expectedS3Files
      );

      if (s3Validation.valid) {
        this.cli.displaySuccess(`S3 validation passed - ${s3Validation.actualFiles} files confirmed`);
      } else {
        this.cli.displayWarning(`S3 validation issues: ${s3Validation.errors.join(', ')}`);
      }

      // Validate database migration
      const dbValidation = await this.dbMigration.validateDatabaseMigration(
        sourceWorkspace,
        targetWorkspace,
        expectedDbRecords
      );

      if (dbValidation.valid) {
        this.cli.displaySuccess(`Database validation passed - ${dbValidation.actualRecords} records confirmed`);
      } else {
        this.cli.displayWarning(`Database validation issues: ${dbValidation.errors.join(', ')}`);
      }

    } catch (error: any) {
      this.cli.displayWarning(`Validation failed: ${error.message}`);
      logger.error('Migration validation failed:', error);
    }
  }

  private displayMigrationSummary(
    sourceWorkspace: Organisation,
    targetWorkspace: Organisation,
    s3Files: number,
    dbRecords: number,
    duration: number,
    errors: string[],
    dryRun: boolean
  ): void {
    console.log(chalk.cyan.bold('\n📊 Migration Summary'));
    console.log(chalk.cyan('═'.repeat(50)));
    console.log(chalk.white(`Source Workspace: ${sourceWorkspace.name} (${sourceWorkspace.contentRegion})`));
    console.log(chalk.white(`Target Workspace: ${targetWorkspace.name} (${targetWorkspace.contentRegion})`));
    console.log(chalk.white(`Mode: ${dryRun ? 'DRY RUN' : 'LIVE MIGRATION'}`));
    console.log(chalk.white(`S3 Files ${dryRun ? 'Analyzed' : 'Transferred'}: ${s3Files}`));
    console.log(chalk.white(`Database Records ${dryRun ? 'Analyzed' : 'Updated'}: ${dbRecords}`));
    console.log(chalk.white(`Duration: ${Math.round(duration / 1000)}s`));
    console.log(chalk.white(`Errors: ${errors.length}`));
    
    if (errors.length > 0) {
      console.log(chalk.red('\nErrors encountered:'));
      errors.forEach(error => console.log(chalk.red(`  • ${error}`)));
    }

    if (!dryRun && errors.length === 0) {
      console.log(chalk.green.bold('\n✅ Migration completed successfully!'));
      console.log(chalk.yellow('\n⚠️  Next Steps:'));
      console.log(chalk.yellow('1. Verify the migration results in the target workspace'));
      console.log(chalk.yellow('2. Test critical functionality in the target workspace'));
      console.log(chalk.yellow('3. Consider manually cleaning up the orphaned source organisation record'));
    } else if (dryRun) {
      console.log(chalk.blue.bold('\n📋 Dry run completed successfully!'));
      console.log(chalk.blue('Review the analysis above before running the actual migration.'));
    }
  }

  private async cleanup(): Promise<void> {
    try {
      await this.db.close();
      logger.info('Cleanup completed successfully');
    } catch (error: any) {
      logger.error('Error during cleanup:', error);
    }
  }
}
