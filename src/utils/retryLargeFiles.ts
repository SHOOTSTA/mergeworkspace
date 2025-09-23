import chalk from 'chalk';
import { S3Service } from '../aws/s3Client';
import { DatabaseConnection } from '../database/connection';
import { logger } from './logger';
import { Organisation } from '../types';

export class LargeFileRetryService {
  private s3Service: S3Service;
  public db: DatabaseConnection;

  constructor() {
    this.s3Service = new S3Service();
    this.db = new DatabaseConnection();
  }

  async retryFailedLargeFiles(
    sourceOrg: Organisation,
    targetOrg: Organisation,
    failedFiles: string[]
  ): Promise<{ success: string[]; failed: string[] }> {
    console.log(chalk.cyan.bold('\n🔄 Retrying Failed Large Files'));
    console.log(chalk.cyan('=' .repeat(50)));
    
    const success: string[] = [];
    const failed: string[] = [];

    for (let i = 0; i < failedFiles.length; i++) {
      const sourceKey = failedFiles[i];
      const fileNumber = i + 1;
      
      console.log(chalk.blue(`\n📁 Processing file ${fileNumber}/${failedFiles.length}:`));
      console.log(chalk.white(`   Source: ${sourceKey}`));

      try {
        // Extract asset ID and filename from source key
        const keyParts = sourceKey.split('/');
        if (keyParts.length < 4 || keyParts[0] !== 'organisation' || keyParts[2] !== 'asset') {
          console.log(chalk.red(`   ❌ Invalid key format: ${sourceKey}`));
          failed.push(sourceKey);
          continue;
        }

        const assetId = keyParts[3];
        const filename = keyParts.slice(4).join('/');
        const targetKey = this.s3Service.generateAssetPath(targetOrg.organisationId, assetId, filename);

        console.log(chalk.white(`   Target: ${targetKey}`));

        // Get object size
        const size = await this.s3Service.getObjectSize(sourceOrg.contentRegion, sourceKey);
        console.log(chalk.white(`   Size: ${this.formatBytes(size)} (${size > 5 * 1024 * 1024 * 1024 ? 'Large File' : 'Standard'})`));

        // Check if target already exists
        const targetExists = await this.s3Service.objectExists(targetOrg.contentRegion, targetKey);
        if (targetExists) {
          console.log(chalk.yellow(`   ⚠️  File already exists in target - skipping`));
          success.push(sourceKey);
          continue;
        }

        // Attempt copy with retry logic
        console.log(chalk.blue(`   🚀 Starting copy operation...`));
        const startTime = Date.now();

        await this.copyWithRetry(sourceOrg.contentRegion, sourceKey, targetKey, size);

        const duration = Date.now() - startTime;
        console.log(chalk.green(`   ✅ Successfully copied in ${(duration / 1000).toFixed(1)}s`));
        success.push(sourceKey);

      } catch (error: any) {
        console.log(chalk.red(`   ❌ Failed: ${error.message}`));
        failed.push(sourceKey);
        logger.error(`Failed to retry large file ${sourceKey}:`, error);
      }
    }

    // Summary
    console.log(chalk.cyan.bold('\n📊 Retry Summary'));
    console.log(chalk.cyan('=' .repeat(50)));
    console.log(chalk.green(`✅ Successfully copied: ${success.length} files`));
    console.log(chalk.red(`❌ Still failed: ${failed.length} files`));

    if (success.length > 0) {
      console.log(chalk.green('\n🎉 Successfully copied files:'));
      success.forEach(file => console.log(chalk.green(`   • ${file}`)));
    }

    if (failed.length > 0) {
      console.log(chalk.red('\n💥 Still failing files:'));
      failed.forEach(file => console.log(chalk.red(`   • ${file}`)));
      
      console.log(chalk.yellow('\n💡 Troubleshooting suggestions:'));
      console.log(chalk.yellow('   • Check AWS credentials and permissions'));
      console.log(chalk.yellow('   • Verify source files still exist'));
      console.log(chalk.yellow('   • Check S3 bucket policies and CORS settings'));
      console.log(chalk.yellow('   • Consider manual copy using AWS CLI for persistent failures'));
    }

    return { success, failed };
  }

  private async copyWithRetry(
    region: Organisation['contentRegion'],
    sourceKey: string,
    targetKey: string,
    size: number
  ): Promise<void> {
    const maxRetries = 3;
    let lastError: Error | null = null;
    
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        console.log(chalk.blue(`   📤 Attempt ${attempt}/${maxRetries}...`));
        await this.s3Service.copyObject(region, sourceKey, targetKey, size, (progress) => {
          // Show progress for large file transfers
          console.log(chalk.cyan(`   ${progress.message}`));
        });
        return; // Success
      } catch (error: any) {
        lastError = error;
        
        if (attempt < maxRetries) {
          const delaySeconds = Math.pow(2, attempt); // 2, 4, 8 seconds
          console.log(chalk.yellow(`   ⏳ Attempt ${attempt} failed, retrying in ${delaySeconds}s...`));
          await new Promise(resolve => setTimeout(resolve, delaySeconds * 1000));
        }
      }
    }
    
    throw lastError || new Error('All retry attempts failed');
  }

  private formatBytes(bytes: number): string {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }
}

// CLI interface for retrying specific failed files
export async function retrySpecificFiles(
  sourceOrgId: string,
  targetOrgId: string,
  failedFiles: string[]
): Promise<void> {
  const retryService = new LargeFileRetryService();
  
  try {
    // Connect to database to get organization details
    await retryService.db.connect();
    const orgs = await retryService.db.getOrganisations();
    
    const sourceOrg = orgs.find(org => org.organisationId === sourceOrgId);
    const targetOrg = orgs.find(org => org.organisationId === targetOrgId);
    
    if (!sourceOrg || !targetOrg) {
      throw new Error('Could not find source or target organization');
    }

    console.log(chalk.blue(`Source: ${sourceOrg.name} (${sourceOrg.contentRegion})`));
    console.log(chalk.blue(`Target: ${targetOrg.name} (${targetOrg.contentRegion})`));

    const result = await retryService.retryFailedLargeFiles(sourceOrg, targetOrg, failedFiles);
    
    if (result.failed.length === 0) {
      console.log(chalk.green.bold('\n🎉 All files successfully copied!'));
    } else {
      console.log(chalk.yellow.bold(`\n⚠️  ${result.failed.length} files still need attention`));
    }

  } catch (error: any) {
    console.error(chalk.red.bold('\n💥 Retry operation failed:'));
    console.error(chalk.red(error.message));
    throw error;
  } finally {
    await retryService.db.close();
  }
}
