#!/usr/bin/env node

import chalk from 'chalk';
import { Command } from 'commander';
import { DatabaseConnection } from '../database/connection';
import { S3MigrationEngine } from '../migration/s3Migration';
import { S3Service } from '../aws/s3Client';
import { Organisation } from '../types';

interface AnalysisOptions {
  sourceOrgId: string;
  targetOrgId: string;
  showDetails?: boolean;
  filterStatus?: 'missing' | 'size_mismatch' | 'complete';
  quickScan?: boolean;
}

async function analyzeTransferStatus(options: AnalysisOptions): Promise<void> {
  const db = new DatabaseConnection();
  const s3Service = new S3Service();
  const s3Migration = new S3MigrationEngine(s3Service, db);

  try {
    console.log(chalk.blue.bold('\n🔍 Analyzing S3 Transfer Status'));
    console.log(chalk.blue('=' .repeat(50)));

    // Validate AWS credentials
    const credentialsValid = await s3Service.validateCredentials();
    if (!credentialsValid) {
      throw new Error('AWS credentials validation failed');
    }

    // Get organisation details
    const sourceOrg = await getOrganisation(db, options.sourceOrgId);
    const targetOrg = await getOrganisation(db, options.targetOrgId);

    if (!sourceOrg) {
      throw new Error(`Source organisation ${options.sourceOrgId} not found`);
    }
    if (!targetOrg) {
      throw new Error(`Target organisation ${options.targetOrgId} not found`);
    }

    console.log(chalk.white(`\nSource: ${sourceOrg.name} (${sourceOrg.contentRegion})`));
    console.log(chalk.white(`Target: ${targetOrg.name} (${targetOrg.contentRegion})`));

    console.log(chalk.yellow('\n⏳ Analyzing files...'));

    // Perform analysis - use quick scan if requested
    if (options.quickScan) {
      console.log(chalk.cyan('Running quick scan (source files only)...'));
      const quickScanResult = await s3Migration.migrateS3Data(sourceOrg, targetOrg, {
        sourceOrganisationId: sourceOrg.organisationId,
        targetOrganisationId: targetOrg.organisationId,
        dryRun: true,
        quickScan: true,
        batchSize: 100,
        s3ParallelTransfers: 5
      });

      console.log(chalk.green.bold('\n✅ Quick scan completed!'));
      console.log(chalk.white(`Files found: ${quickScanResult.filesTransferred}`));
      console.log(chalk.white(`Total size: ${formatBytes(quickScanResult.totalSize)}`));
      return;
    }

    const analysis = await s3Migration.analyzeTransferStatus(sourceOrg, targetOrg);

    // Display summary
    console.log(chalk.green.bold('\n📊 Transfer Status Summary'));
    console.log(chalk.green('─'.repeat(40)));
    console.log(chalk.white(`Total Files: ${analysis.totalFiles}`));
    console.log(chalk.green(`✅ Already Transferred: ${analysis.alreadyTransferred}`));
    console.log(chalk.yellow(`⚠️  Need Transfer: ${analysis.needsTransfer}`));
    console.log(chalk.red(`❌ Missing Files: ${analysis.missingFiles}`));
    console.log(chalk.magenta(`🔄 Size Mismatches: ${analysis.sizeMismatches}`));

    if (analysis.needsTransfer === 0) {
      console.log(chalk.green.bold('\n🎉 All files are already transferred!'));
    } else {
      console.log(chalk.yellow.bold(`\n⚠️  ${analysis.needsTransfer} files need attention`));
    }

    // Show details if requested
    if (options.showDetails) {
      console.log(chalk.blue.bold('\n📋 Detailed File Analysis'));
      console.log(chalk.blue('─'.repeat(50)));

      const filteredDetails = options.filterStatus 
        ? analysis.details.filter(d => d.status === options.filterStatus)
        : analysis.details;

      if (filteredDetails.length === 0) {
        console.log(chalk.gray('No files match the filter criteria.'));
      } else {
        filteredDetails.forEach((detail, index) => {
          const statusIcon = detail.status === 'complete' ? '✅' : 
                           detail.status === 'missing' ? '❌' : '⚠️';
          const statusColor = detail.status === 'complete' ? chalk.green : 
                            detail.status === 'missing' ? chalk.red : chalk.yellow;

          console.log(chalk.white(`\n${index + 1}. ${statusIcon} ${detail.sourceKey}`));
          console.log(chalk.gray(`   Target: ${detail.targetKey}`));
          console.log(statusColor(`   Status: ${detail.reason}`));
          
          if (detail.status !== 'missing') {
            console.log(chalk.gray(`   Source Size: ${formatBytes(detail.sourceSize)}`));
            if (detail.targetSize > 0) {
              console.log(chalk.gray(`   Target Size: ${formatBytes(detail.targetSize)}`));
            }
          }
        });
      }
    }

    // Provide recommendations
    if (analysis.needsTransfer > 0) {
      console.log(chalk.yellow.bold('\n💡 Recommendations:'));
      
      if (analysis.missingFiles > 0) {
        console.log(chalk.yellow(`   • ${analysis.missingFiles} files are completely missing - run migration to transfer them`));
      }
      
      if (analysis.sizeMismatches > 0) {
        console.log(chalk.yellow(`   • ${analysis.sizeMismatches} files have size mismatches - likely incomplete transfers`));
        console.log(chalk.yellow('   • These will be automatically re-transferred when you run the migration'));
      }

      console.log(chalk.cyan('\n🚀 To fix these issues, run:'));
      console.log(chalk.cyan(`   npm run migrate -- --source ${options.sourceOrgId} --target ${options.targetOrgId}`));
      console.log(chalk.cyan('   (Add --dry-run to preview changes first)'));
    }

  } catch (error: any) {
    console.error(chalk.red.bold('\n💥 Analysis failed:'));
    console.error(chalk.red(error.message));
    throw error;
  } finally {
    await db.close();
  }
}

async function getOrganisation(db: DatabaseConnection, organisationId: string): Promise<Organisation | null> {
  const sql = 'SELECT organisationId, name, contentRegion FROM Organisations WHERE organisationId = ?';
  const results = await db.query<Organisation>(sql, [organisationId]);
  return results.length > 0 ? results[0] : null;
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

// CLI setup
const program = new Command();

program
  .name('analyze-transfer')
  .description('Analyze S3 transfer status between organizations')
  .requiredOption('-s, --source <orgId>', 'Source organisation ID')
  .requiredOption('-t, --target <orgId>', 'Target organisation ID')
  .option('-d, --details', 'Show detailed file analysis')
  .option('-f, --filter <status>', 'Filter by status: missing, size_mismatch, complete')
  .option('-q, --quick-scan', 'Quick scan of source files only (no target validation)')
  .action(async (options) => {
    try {
      await analyzeTransferStatus({
        sourceOrgId: options.source,
        targetOrgId: options.target,
        showDetails: options.details,
        filterStatus: options.filter,
        quickScan: options.quickScan
      });
    } catch (error) {
      process.exit(1);
    }
  });

if (require.main === module) {
  program.parse();
}

export { analyzeTransferStatus };
