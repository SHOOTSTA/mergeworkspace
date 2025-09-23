#!/usr/bin/env node

import { Command } from 'commander';
import dotenv from 'dotenv';
import chalk from 'chalk';
import { MigrationOrchestrator } from './migration/migrationOrchestrator';
import { logger } from './utils/logger';

// Load environment variables
dotenv.config();

const program = new Command();

program
  .name('shootsta-merge')
  .description('Shootsta Workspace Merger - Internal tool for senior engineers')
  .version('1.0.0');

program
  .command('migrate')
  .description('Start interactive workspace migration')
  .option('-d, --dry-run', 'Run in dry-run mode (preview changes only)', false)
  .option('-q, --quick-scan', 'Fast dry-run without target validation (first-time assessment)', false)
  .option('--performance <profile>', 'Performance profile: conservative, balanced, aggressive, extreme')
  .option('-b, --batch-size <size>', 'Database batch size', '200')
  .option('-p, --parallel <count>', 'S3 parallel transfers', '20')
  .action(async (options) => {
    try {
      // Override environment variables with CLI options if provided
      if (options.dryRun || options.quickScan) {
        process.env.DRY_RUN = 'true';
      }
      if (options.quickScan) {
        process.env.QUICK_SCAN = 'true';
      }
      if (options.performance) {
        const { PERFORMANCE_PROFILES, applyPerformanceProfile } = await import('./utils/performanceOptimizer');
        const profile = PERFORMANCE_PROFILES[options.performance];
        if (profile) {
          applyPerformanceProfile(profile);
        } else {
          console.log(chalk.red(`Invalid performance profile: ${options.performance}`));
          console.log(chalk.yellow('Available profiles: conservative, balanced, aggressive, extreme'));
          process.exit(1);
        }
      }
      if (options.batchSize) {
        process.env.BATCH_SIZE = options.batchSize;
      }
      if (options.parallel) {
        process.env.S3_PARALLEL_TRANSFERS = options.parallel;
      }

      const orchestrator = new MigrationOrchestrator();
      const result = await orchestrator.executeMigration();

      if (result.success) {
        process.exit(0);
      } else {
        console.log(chalk.red('\n❌ Migration completed with errors. Check logs for details.'));
        process.exit(1);
      }
    } catch (error: any) {
      console.log(chalk.red.bold('\n💥 Fatal error occurred:'));
      console.log(chalk.red(error.message));
      logger.error('Fatal error in migration:', error);
      process.exit(1);
    }
  });

program
  .command('validate-setup')
  .description('Validate AWS credentials and database connection')
  .action(async () => {
    try {
      console.log(chalk.blue('🔍 Validating setup...\n'));

      // Check environment variables
      const requiredEnvVars = ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'];
      const missingVars = requiredEnvVars.filter(varName => !process.env[varName]);
      
      if (missingVars.length > 0) {
        console.log(chalk.red(`❌ Missing environment variables: ${missingVars.join(', ')}`));
        console.log(chalk.yellow('Create a .env file based on .env.example'));
        process.exit(1);
      }

      console.log(chalk.green('✅ Environment variables configured'));

      // Test AWS credentials
      const { S3Service } = await import('./aws/s3Client');
      const s3Service = new S3Service();
      
      const credentialsValid = await s3Service.validateCredentials();
      if (credentialsValid) {
        console.log(chalk.green('✅ AWS credentials valid'));
      } else {
        console.log(chalk.red('❌ AWS credentials invalid'));
        console.log(chalk.yellow('Configure AWS credentials using:'));
        console.log(chalk.yellow('  - AWS CLI: aws configure'));
        console.log(chalk.yellow('  - Environment variables: AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY'));
        console.log(chalk.yellow('  - IAM roles (recommended for EC2/ECS)'));
        process.exit(1);
      }

      // Test database connection
      const { DatabaseConnection } = await import('./database/connection');
      const db = new DatabaseConnection();
      
      try {
        await db.connect();
        console.log(chalk.green('✅ Database connection successful'));
        await db.close();
      } catch (error: any) {
        console.log(chalk.red('❌ Database connection failed'));
        console.log(chalk.yellow('Ensure VPN is connected and database is accessible'));
        console.log(chalk.red(`Error: ${error.message}`));
        process.exit(1);
      }

      console.log(chalk.green.bold('\n🎉 Setup validation completed successfully!'));
      console.log(chalk.blue('You can now run: shootsta-merge migrate'));

    } catch (error: any) {
      console.log(chalk.red.bold('\n💥 Setup validation failed:'));
      console.log(chalk.red(error.message));
      logger.error('Setup validation failed:', error);
      process.exit(1);
    }
  });

program
  .command('vpn')
  .description('Manage VPN connections to AWS resources')
  .option('-w, --write-endpoint', 'Use RDS write endpoint instead of read-only')
  .option('-d, --diagnose', 'Run VPN diagnostics')
  .action(async (options) => {
    if (options.diagnose) {
      const { VPNDiagnostics } = await import('./cli/vpnDiagnostics');
      const diagnostics = new VPNDiagnostics();
      await diagnostics.runDiagnostics();
      return;
    }

    const { CLIInterface } = await import('./cli/interface');
    const cli = new CLIInterface();

    try {
      if (options.writeEndpoint) {
        // Use write endpoint configuration
        const vpnConfig = {
          useWriteEndpoint: true
        };

        await cli.getVPNInterface().establishVPN(vpnConfig);
      } else {
        // Interactive VPN management
        await cli.manageVPN();
      }
    } catch (error: any) {
      console.error(chalk.red(`VPN management failed: ${error.message}`));
      process.exit(1);
    }
  });

program
  .command('performance')
  .description('Display available performance profiles and optimization tips')
  .action(async () => {
    const { displayPerformanceProfiles, recommendProfileForConnection } = await import('./utils/performanceOptimizer');

    console.log(chalk.cyan.bold('\n🚀 Performance Optimization Guide'));
    console.log(chalk.cyan('=' .repeat(50)));

    // Show recommendation for user's connection
    console.log(chalk.blue.bold('\n📡 Connection Speed Recommendations:'));
    console.log(chalk.white('Based on your connection speed:'));
    recommendProfileForConnection(1000, 50); // Example: 1Gbps down, 50Mbps up

    displayPerformanceProfiles();

    console.log(chalk.green.bold('\n🎯 Usage Examples:'));
    console.log(chalk.green('  # Use aggressive profile for high-speed connections'));
    console.log(chalk.white('  shootsta-merge migrate --performance aggressive'));
    console.log(chalk.green('  # Use conservative profile for slower connections'));
    console.log(chalk.white('  shootsta-merge migrate --performance conservative'));
    console.log(chalk.green('  # Custom settings'));
    console.log(chalk.white('  shootsta-merge migrate --parallel 50 --batch-size 500\n'));
  });

program
  .command('info')
  .description('Display tool information and usage guidelines')
  .action(() => {
    console.log(chalk.cyan.bold('\n🔄 Shootsta Workspace Merger'));
    console.log(chalk.cyan('Internal tool for senior engineers with AWS access\n'));
    
    console.log(chalk.white.bold('Purpose:'));
    console.log(chalk.white('Merge one Shootsta workspace into another, including:'));
    console.log(chalk.white('• S3 asset files migration'));
    console.log(chalk.white('• Database records migration'));
    console.log(chalk.white('• Transactional safety with rollback capability\n'));
    
    console.log(chalk.white.bold('Prerequisites:'));
    console.log(chalk.white('• Senior engineer with production access'));
    console.log(chalk.white('• AWS credentials configured (no hardcoded values)'));
    console.log(chalk.white('• VPN connection to production database'));
    console.log(chalk.white('• Recent database backup available\n'));
    
    console.log(chalk.white.bold('Safety Features:'));
    console.log(chalk.white('• Dry-run mode for preview'));
    console.log(chalk.white('• Transactional database operations'));
    console.log(chalk.white('• Comprehensive validation checks'));
    console.log(chalk.white('• Detailed audit logging'));
    console.log(chalk.white('• Automatic VPN reconnection\n'));
    
    console.log(chalk.yellow.bold('⚠️  Important Notes:'));
    console.log(chalk.yellow('• Always run dry-run first (or quick-scan for initial assessment)'));
    console.log(chalk.yellow('• Source workspace will be orphaned (manual cleanup required)'));
    console.log(chalk.yellow('• Cross-region migrations require additional consideration'));
    console.log(chalk.yellow('• This operation cannot be easily undone\n'));
    
    console.log(chalk.blue.bold('Commands:'));
    console.log(chalk.blue('  shootsta-merge validate-setup        - Validate configuration'));
    console.log(chalk.blue('  shootsta-merge migrate               - Start interactive migration'));
    console.log(chalk.blue('  shootsta-merge migrate --quick-scan  - Fast assessment (no target validation)'));
    console.log(chalk.blue('  shootsta-merge vpn                   - Manage VPN connections to AWS resources'));
    console.log(chalk.blue('  shootsta-merge performance           - Show performance optimization guide'));
    console.log(chalk.blue('  shootsta-merge info                  - Show this information\n'));
  });

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  console.log(chalk.red.bold('\n💥 Uncaught Exception:'));
  console.log(chalk.red(error.message));
  logger.error('Uncaught exception:', error);
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  console.log(chalk.red.bold('\n💥 Unhandled Promise Rejection:'));
  console.log(chalk.red(String(reason)));
  logger.error('Unhandled promise rejection:', { reason, promise });
  process.exit(1);
});

// Parse command line arguments
program.parse();

// If no command provided, show help
if (!process.argv.slice(2).length) {
  program.outputHelp();
}
