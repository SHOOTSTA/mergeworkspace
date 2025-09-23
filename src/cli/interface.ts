import inquirer from 'inquirer';
import autocomplete from 'inquirer-autocomplete-prompt';
import chalk from 'chalk';
import { Organisation } from '../types';
import { logger } from '../utils/logger';
import { VPNInterface } from './vpnInterface';

// Register the autocomplete plugin
inquirer.registerPrompt('autocomplete', autocomplete);

export class CLIInterface {
  private vpnInterface: VPNInterface;

  constructor() {
    this.vpnInterface = new VPNInterface();
  }

  async displayWelcome(): Promise<void> {
    console.log(chalk.cyan.bold('\n🔄 Shootsta Workspace Merger'));
    console.log(chalk.cyan('Internal tool for senior engineers with AWS access\n'));
    
    console.log(chalk.yellow.bold('⚠️  CRITICAL SECURITY NOTICE:'));
    console.log(chalk.yellow('• Ensure AWS credentials are configured via profiles or environment variables'));
    console.log(chalk.yellow('• Never use hardcoded credentials'));
    console.log(chalk.yellow('• Verify VPN connection to production database\n'));
    
    console.log(chalk.red.bold('🚨 DESTRUCTIVE OPERATION WARNING:'));
    console.log(chalk.red('• This tool will merge one workspace into another'));
    console.log(chalk.red('• Source workspace data will be moved to target workspace'));
    console.log(chalk.red('• Always run in dry-run mode first'));
    console.log(chalk.red('• Ensure you have proper backups before proceeding\n'));
  }

  async selectSourceWorkspace(organisations: Organisation[]): Promise<Organisation> {
    console.log(chalk.gray('💡 Tip: Start typing to search by organisation name, region, or ID'));
    console.log(chalk.gray('   Use arrow keys to navigate, Enter to select\n'));

    const choices = organisations.map(org => ({
      name: `${org.name} (${org.contentRegion}) - ${org.organisationId}`,
      value: org
    }));

    const { sourceWorkspace } = await inquirer.prompt([
      {
        type: 'autocomplete',
        name: 'sourceWorkspace',
        message: chalk.blue('Select SOURCE workspace (to be merged FROM):'),
        source: (_answersSoFar: any, input: string) => {
          const filtered = input
            ? choices.filter(choice =>
                choice.name.toLowerCase().includes(input.toLowerCase())
              )
            : choices;
          return Promise.resolve(filtered);
        },
        pageSize: 15,
        suggestOnly: false
      }
    ]);

    return sourceWorkspace;
  }

  async selectTargetWorkspace(
    organisations: Organisation[],
    sourceWorkspace: Organisation
  ): Promise<Organisation> {
    console.log(chalk.gray('💡 Tip: Start typing to search by organisation name, region, or ID'));
    console.log(chalk.gray('   Use arrow keys to navigate, Enter to select\n'));

    const choices = organisations
      .filter(org => org.organisationId !== sourceWorkspace.organisationId)
      .map(org => ({
        name: `${org.name} (${org.contentRegion}) - ${org.organisationId}`,
        value: org
      }));

    const { targetWorkspace } = await inquirer.prompt([
      {
        type: 'autocomplete',
        name: 'targetWorkspace',
        message: chalk.green('Select TARGET workspace (to be merged INTO):'),
        source: (_answersSoFar: any, input: string) => {
          const filtered = input
            ? choices.filter(choice =>
                choice.name.toLowerCase().includes(input.toLowerCase())
              )
            : choices;
          return Promise.resolve(filtered);
        },
        pageSize: 15,
        suggestOnly: false
      }
    ]);

    return targetWorkspace;
  }

  async confirmMigration(
    sourceWorkspace: Organisation,
    targetWorkspace: Organisation,
    dryRun: boolean,
    quickScan: boolean = false
  ): Promise<boolean> {
    console.log(chalk.yellow.bold('\n📋 Migration Summary:'));
    console.log(chalk.white(`Source: ${chalk.red(sourceWorkspace.name)} (${sourceWorkspace.contentRegion})`));
    console.log(chalk.white(`Target: ${chalk.green(targetWorkspace.name)} (${targetWorkspace.contentRegion})`));

    let modeText: string;
    if (quickScan) {
      modeText = chalk.cyan('QUICK SCAN (Fast Assessment)');
    } else if (dryRun) {
      modeText = chalk.blue('DRY RUN');
    } else {
      modeText = chalk.red('LIVE MIGRATION');
    }
    console.log(chalk.white(`Mode: ${modeText}\n`));

    if (sourceWorkspace.contentRegion !== targetWorkspace.contentRegion) {
      console.log(chalk.yellow.bold('⚠️  CROSS-REGION MIGRATION DETECTED:'));
      console.log(chalk.yellow(`S3 data will be copied from ${sourceWorkspace.contentRegion} to ${targetWorkspace.contentRegion} region\n`));
    }

    const { confirmed } = await inquirer.prompt([
      {
        type: 'confirm',
        name: 'confirmed',
        message: quickScan
          ? 'Proceed with quick scan assessment?'
          : dryRun
            ? 'Proceed with dry run analysis?'
            : chalk.red.bold('Are you absolutely sure you want to proceed with this LIVE migration?'),
        default: false
      }
    ]);

    return confirmed;
  }

  async selectMigrationOptions(): Promise<{ dryRun: boolean; quickScan: boolean; batchSize: number; s3ParallelTransfers: number }> {
    const { options } = await inquirer.prompt([
      {
        type: 'checkbox',
        name: 'options',
        message: 'Select migration options:',
        choices: [
          { name: 'Dry run (preview changes without executing)', value: 'dryRun', checked: true },
          { name: 'Quick scan (fast dry-run without target validation)', value: 'quickScan' },
          { name: 'Performance optimization', value: 'performance' },
          { name: 'Custom batch size', value: 'customBatch' },
          { name: 'Custom S3 parallel transfers', value: 'customS3' }
        ]
      }
    ]);

    let batchSize = parseInt(process.env.BATCH_SIZE || '200');
    let s3ParallelTransfers = parseInt(process.env.S3_PARALLEL_TRANSFERS || '20');

    // Performance optimization
    if (options.includes('performance')) {
      const { PERFORMANCE_PROFILES, displayPerformanceProfiles, applyPerformanceProfile } = await import('../utils/performanceOptimizer');

      displayPerformanceProfiles();

      const { selectedProfile } = await inquirer.prompt([
        {
          type: 'list',
          name: 'selectedProfile',
          message: 'Select performance profile:',
          choices: [
            { name: 'Conservative - Safe for slower connections', value: 'conservative' },
            { name: 'Balanced - Good for most environments (Recommended)', value: 'balanced' },
            { name: 'Aggressive - High-speed connections (1Gbps+)', value: 'aggressive' },
            { name: 'Extreme - Experimental maximum performance', value: 'extreme' }
          ],
          default: 'aggressive' // Default to aggressive for high-speed connections
        }
      ]);

      const profile = PERFORMANCE_PROFILES[selectedProfile];
      applyPerformanceProfile(profile);

      batchSize = profile.batchSize;
      s3ParallelTransfers = profile.s3ParallelTransfers;
    }

    if (options.includes('customBatch')) {
      const { customBatchSize } = await inquirer.prompt([
        {
          type: 'number',
          name: 'customBatchSize',
          message: 'Enter batch size for database operations:',
          default: batchSize,
          validate: (input: number) => input > 0 && input <= 2000 ? true : 'Batch size must be between 1 and 2000'
        }
      ]);
      batchSize = customBatchSize;
    }

    if (options.includes('customS3')) {
      const { customS3Transfers } = await inquirer.prompt([
        {
          type: 'number',
          name: 'customS3Transfers',
          message: 'Enter number of parallel S3 transfers:',
          default: s3ParallelTransfers,
          validate: (input: number) => input > 0 && input <= 100 ? true : 'Parallel transfers must be between 1 and 100'
        }
      ]);
      s3ParallelTransfers = customS3Transfers;
    }

    // Quick scan implies dry run
    const dryRun = options.includes('dryRun') || options.includes('quickScan');
    const quickScan = options.includes('quickScan');

    return {
      dryRun,
      quickScan,
      batchSize,
      s3ParallelTransfers
    };
  }

  async displayPreMigrationChecklist(): Promise<boolean> {
    console.log(chalk.yellow.bold('\n✅ Pre-Migration Checklist:'));
    
    const checklist = [
      'VPN connection to production database is active',
      'AWS credentials are properly configured (no hardcoded values)',
      'Database backup has been taken recently',
      'You have verified the source and target workspaces are correct',
      'You understand this operation cannot be easily undone',
      'You have senior engineer approval for this migration'
    ];

    for (const item of checklist) {
      const { confirmed } = await inquirer.prompt([
        {
          type: 'confirm',
          name: 'confirmed',
          message: chalk.white(`✓ ${item}`),
          default: false
        }
      ]);

      if (!confirmed) {
        console.log(chalk.red('\n❌ Pre-migration checklist not completed. Aborting migration.'));
        return false;
      }
    }

    console.log(chalk.green('\n✅ All pre-migration checks completed successfully!\n'));
    return true;
  }

  displayError(message: string, error?: Error): void {
    console.log(chalk.red.bold(`\n❌ ${message}`));
    if (error) {
      console.log(chalk.red(error.message));
      logger.error(message, error);
    }
  }

  displaySuccess(message: string): void {
    console.log(chalk.green.bold(`\n✅ ${message}`));
  }

  displayWarning(message: string): void {
    console.log(chalk.yellow.bold(`\n⚠️  ${message}`));
  }

  displayInfo(message: string): void {
    console.log(chalk.blue(`ℹ️  ${message}`));
  }

  async manageVPN(): Promise<void> {
    console.log(chalk.blue.bold('\n🔗 VPN Management'));
    console.log(chalk.blue('─'.repeat(30)));

    await this.vpnInterface.interactiveVPNMenu();
  }

  getVPNInterface(): VPNInterface {
    return this.vpnInterface;
  }

  async promptVPNSetup(): Promise<boolean> {
    console.log(chalk.blue.bold('\n🔗 VPN Connection Setup'));
    console.log(chalk.blue('─'.repeat(35)));
    console.log(chalk.yellow('This tool can establish VPN tunnels to AWS resources using your existing AWS credentials.'));
    console.log(chalk.yellow('This is especially useful when running from EC2 instances or when you need database access.'));

    const { setupVPN } = await inquirer.prompt([
      {
        type: 'confirm',
        name: 'setupVPN',
        message: 'Would you like to set up VPN connection?',
        default: false
      }
    ]);

    if (setupVPN) {
      try {
        await this.vpnInterface.establishVPN();
        return true;
      } catch (error: any) {
        console.error(chalk.red(`VPN setup failed: ${error.message}`));

        const { continueWithoutVPN } = await inquirer.prompt([
          {
            type: 'confirm',
            name: 'continueWithoutVPN',
            message: 'Continue without VPN connection?',
            default: true
          }
        ]);

        if (!continueWithoutVPN) {
          throw new Error('Migration cancelled due to VPN setup failure');
        }
      }
    }

    return false;
  }

  getDatabaseConfig(): { host?: string; port?: number } {
    const vpnConfig = this.vpnInterface.getVPNDatabaseConfig();
    if (vpnConfig) {
      console.log(chalk.green(`🔗 Using VPN database connection: ${vpnConfig.host}:${vpnConfig.port}`));
      return vpnConfig;
    }
    return {};
  }
}
