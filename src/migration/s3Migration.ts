import cliProgress from 'cli-progress';
import chalk from 'chalk';
import { S3Service } from '../aws/s3Client';
import { DatabaseConnection } from '../database/connection';
import { logger, auditLogger, setConsoleLogLevel, restoreConsoleLogLevel } from '../utils/logger';
import { Organisation, Asset, MigrationConfig } from '../types';

export class S3MigrationEngine {
  private s3Service: S3Service;
  private db: DatabaseConnection;
  private progressBar: cliProgress.SingleBar;

  constructor(s3Service: S3Service, db: DatabaseConnection) {
    this.s3Service = s3Service;
    this.db = db;
    this.progressBar = new cliProgress.SingleBar({
      format: chalk.cyan('S3 Migration |{bar}| {percentage}% | {message}'),
      barCompleteChar: '\u2588',
      barIncompleteChar: '\u2591',
      hideCursor: true
    });
  }

  async migrateS3Data(
    sourceOrg: Organisation,
    targetOrg: Organisation,
    config: MigrationConfig
  ): Promise<{ filesTransferred: number; totalSize: number; errors: string[] }> {
    logger.info(`Starting S3 migration from ${sourceOrg.organisationId} to ${targetOrg.organisationId}`);
    
    const errors: string[] = [];
    let filesTransferred = 0;
    let totalSize = 0;

    try {
      // Get all S3 objects for the source organisation
      // Note: We check S3 directly rather than database assets because database migration
      // may have already moved assets to target org, but S3 files remain in source bucket
      const sourceObjects = await this.s3Service.listAssetFiles(
        sourceOrg.contentRegion,
        sourceOrg.organisationId
      );

      logger.info(`Found ${sourceObjects.length} S3 objects to migrate`);

      if (sourceObjects.length === 0) {
        logger.info('No S3 objects found for migration');
        return { filesTransferred: 0, totalSize: 0, errors: [] };
      }

      // For validation purposes, also check what assets exist in target database
      // This helps ensure we're only migrating files for assets that should exist
      const targetAssets = await this.getAssetsForOrganisation(targetOrg.organisationId);
      logger.debug(`Found ${targetAssets.length} assets in target organisation`);

      if (targetAssets.length === 0) {
        logger.warn('No assets found in target organisation - ensure database migration completed first');
        // Continue anyway as S3 files might need to be migrated regardless
      }

      // Quick scan mode: just get source file info without target validation
      if (config.quickScan) {
        return await this.performQuickScan(sourceOrg, sourceObjects);
      }

      const initialMessage = config.dryRun ? 'Preparing validation...' : 'Preparing transfer...';
      this.progressBar.start(sourceObjects.length, 0, { message: initialMessage });

      // Reduce console logging verbosity during transfers
      setConsoleLogLevel('warn');

      // Track different operation types for better reporting
      let filesCopied = 0;
      let filesAlreadyExisted = 0;
      let totalDataToTransfer = 0;
      let totalDataAlreadyTransferred = 0;

      // Add atomic progress counter to avoid race conditions
      let progressCounter = 0;

      // Add timing tracking for accurate progress messaging
      const startTime = Date.now();
      let metadataTime = 0;
      let transferTime = 0;

      // Process objects in batches with progressive metadata fetching for visible progress
      const batchSize = config.s3ParallelTransfers;
      const batches = this.createBatches(sourceObjects, batchSize);

      // Create metadata maps that will be populated progressively
      const sourceMetadata = new Map<string, { size: number; exists: boolean }>();
      const targetMetadata = new Map<string, { size: number; exists: boolean }>();

      for (let i = 0; i < batches.length; i++) {
        const batch = batches[i];
        const batchNumber = i + 1;

        // Update progress message with realistic timing expectations
        const metadataStartTime = Date.now();
        this.progressBar.update(progressCounter, {
          message: `Batch ${batchNumber}/${batches.length}: Fetching source metadata (${batch.length} files)...`
        });

        // Fetch source metadata for this batch
        const batchSourceMetadata = await this.s3Service.getObjectsMetadata(sourceOrg.contentRegion, batch);
        const sourceMetadataTime = Date.now() - metadataStartTime;

        // For both dry run and live migration, fetch target metadata to provide accurate analysis
        const targetKeys = batch.map(sourceKey => {
          const keyParts = sourceKey.split('/');
          if (keyParts.length >= 4) {
            const assetId = keyParts[3];
            const filename = keyParts.slice(4).join('/');
            return this.s3Service.generateAssetPath(targetOrg.organisationId, assetId, filename);
          }
          return '';
        }).filter(key => key);

        const targetMetadataStartTime = Date.now();
        const checkingMessage = config.dryRun ?
          `Batch ${batchNumber}/${batches.length}: Analyzing target files (${targetKeys.length} files)...` :
          `Batch ${batchNumber}/${batches.length}: Checking target files (${targetKeys.length} files)...`;

        this.progressBar.update(progressCounter, { message: checkingMessage });

        const batchTargetMetadata = await this.s3Service.getObjectsMetadata(targetOrg.contentRegion, targetKeys);
        const targetMetadataTime = Date.now() - targetMetadataStartTime;

        // Track total metadata time
        metadataTime += sourceMetadataTime + targetMetadataTime;

        // Store metadata in main maps
        batchSourceMetadata.forEach((value, key) => sourceMetadata.set(key, value));
        batchTargetMetadata.forEach((value, key) => targetMetadata.set(key, value));

        // Show transition to file processing phase
        const processingMessage = config.dryRun ?
          `Batch ${batchNumber}/${batches.length}: Analyzing ${batch.length} files...` :
          `Batch ${batchNumber}/${batches.length}: Processing ${batch.length} files...`;

        this.progressBar.update(progressCounter, { message: processingMessage });

        const batchPromises = batch.map(async (sourceKey) => {
          try {
            const result = await this.migrateObject(
              sourceKey,
              sourceOrg,
              targetOrg,
              config.dryRun,
              sourceMetadata,
              targetMetadata
            );

            // Return result data instead of updating progress here (avoid race conditions)
            return {
              success: result.success,
              size: result.size,
              alreadyExisted: result.alreadyExisted,
              sourceKey,
              error: result.error
            };
          } catch (error: any) {
            // Return error data instead of updating progress here
            return {
              success: false,
              size: 0,
              alreadyExisted: false,
              sourceKey,
              error: error.message
            };
          }
        });

        // Wait for all files in batch to complete
        const batchResults = await Promise.all(batchPromises);

        // Process results sequentially to avoid race conditions in progress updates
        const batchTransferStartTime = Date.now();

        for (const result of batchResults) {
          const fileStartTime = Date.now();

          if (result.success) {
            filesTransferred++;
            progressCounter++;
            totalSize += result.size;

            // Track operation type and data transfer estimates
            if (result.alreadyExisted) {
              filesAlreadyExisted++;
              totalDataAlreadyTransferred += result.size;
            } else {
              filesCopied++;
              totalDataToTransfer += result.size;
            }

            // Enhanced progress messaging with realistic transfer information
            let progressMessage: string;
            if (config.dryRun) {
              const remainingObjects = sourceObjects.length - progressCounter;
              const existingInfo = filesAlreadyExisted > 0 ? ` (${filesAlreadyExisted} exist)` : '';
              progressMessage = `Validated: ${progressCounter}/${sourceObjects.length}${existingInfo} | ${remainingObjects} remaining`;
            } else {
              const filename = result.sourceKey.split('/').pop() || 'unknown';
              const fileSize = this.formatBytes(result.size);
              const elapsedTime = (Date.now() - startTime) / 1000;
              const avgSpeed = totalSize / Math.max(elapsedTime, 1);
              const speedText = avgSpeed > 0 ? ` | ${this.formatBytes(avgSpeed)}/s` : '';

              if (result.alreadyExisted) {
                progressMessage = `Skipped: ${filename} (${fileSize}) | ${filesAlreadyExisted} skipped, ${filesCopied} copied${speedText}`;
              } else {
                // Show more detail for larger files
                if (result.size > 100 * 1024 * 1024) { // >100MB
                  progressMessage = `Transferred: ${filename} (${fileSize}) | ${filesCopied} copied, ${filesAlreadyExisted} skipped${speedText}`;
                } else {
                  progressMessage = `Copied: ${filename} | ${filesCopied} copied, ${filesAlreadyExisted} skipped${speedText}`;
                }
              }
            }

            // Atomic progress update - no race conditions
            this.progressBar.update(progressCounter, { message: progressMessage });
          } else {
            // Even failed files should count toward progress
            progressCounter++;
            const filename = result.sourceKey.split('/').pop() || 'unknown';
            this.progressBar.update(progressCounter, { message: `Failed: ${filename} | ${errors.length + 1} errors` });
            errors.push(`Failed to migrate ${result.sourceKey}: ${result.error}`);
          }

          const fileTime = Date.now() - fileStartTime;
          if (!result.alreadyExisted) {
            transferTime += fileTime;
          }
        }

        const batchTransferTime = Date.now() - batchTransferStartTime;

        // Show batch completion with timing info
        if (!config.dryRun && batchTransferTime > 1000) { // Only show for batches that took >1 second
          const batchSpeed = batch.length / (batchTransferTime / 1000);
          this.progressBar.update(progressCounter, {
            message: `Batch ${batchNumber}/${batches.length} complete | ${batchSpeed.toFixed(1)} files/sec | ${progressCounter}/${sourceObjects.length} total`
          });
        }

        // Brief pause between batches to avoid overwhelming S3
        if (i < batches.length - 1) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }

      // Enhanced completion message with timing breakdown
      const totalTime = (Date.now() - startTime) / 1000;
      const metadataPercent = metadataTime > 0 ? Math.round((metadataTime / (totalTime * 1000)) * 100) : 0;
      const transferPercent = transferTime > 0 ? Math.round((transferTime / (totalTime * 1000)) * 100) : 0;

      let completionMessage: string;
      if (config.dryRun) {
        const newDataSize = this.formatBytes(totalDataToTransfer);
        const existingDataSize = this.formatBytes(totalDataAlreadyTransferred);
        if (filesAlreadyExisted > 0) {
          completionMessage = `Analysis complete! ${filesCopied} new (${newDataSize}), ${filesAlreadyExisted} exist (${existingDataSize}) | ${totalTime.toFixed(1)}s total`;
        } else {
          completionMessage = `Analysis complete! ${filesTransferred} objects validated | ${this.formatBytes(totalSize)} to transfer | ${totalTime.toFixed(1)}s`;
        }
      } else {
        const avgSpeed = totalSize / Math.max(totalTime, 1);
        const timingInfo = metadataPercent > 5 ? ` | ${metadataPercent}% metadata, ${transferPercent}% transfer` : '';
        completionMessage = `Migration complete! ${filesCopied} copied, ${filesAlreadyExisted} skipped | ${this.formatBytes(totalSize)} in ${totalTime.toFixed(1)}s (${this.formatBytes(avgSpeed)}/s)${timingInfo}`;
      }

      this.progressBar.update(sourceObjects.length, { message: completionMessage });
      this.progressBar.stop();

      // Restore console logging level
      restoreConsoleLogLevel();

      // Provide detailed summary information
      if (config.dryRun) {
        if (filesAlreadyExisted > 0) {
          logger.info(`Dry run analysis: ${filesCopied} files need transfer (${this.formatBytes(totalDataToTransfer)}), ${filesAlreadyExisted} already exist (${this.formatBytes(totalDataAlreadyTransferred)})`);
        } else {
          logger.info(`Dry run analysis: All ${filesTransferred} files need transfer (${this.formatBytes(totalSize)})`);
        }
      } else if (filesAlreadyExisted > 0) {
        logger.info(`Migration summary: ${filesCopied} files copied, ${filesAlreadyExisted} files already existed (smart resume)`);
      }

      // Enhanced audit logging with operation breakdown
      auditLogger.info('S3 migration completed', {
        sourceOrganisationId: sourceOrg.organisationId,
        targetOrganisationId: targetOrg.organisationId,
        filesTransferred,
        filesCopied,
        filesAlreadyExisted,
        totalSize,
        totalDataToTransfer,
        totalDataAlreadyTransferred,
        errors: errors.length,
        dryRun: config.dryRun
      });

      return { filesTransferred, totalSize, errors };

    } catch (error: any) {
      this.progressBar.stop();
      // Restore console logging level
      restoreConsoleLogLevel();
      logger.error('S3 migration failed:', error);
      throw error;
    }
  }

  private async migrateObject(
    sourceKey: string,
    sourceOrg: Organisation,
    targetOrg: Organisation,
    dryRun: boolean,
    sourceMetadata: Map<string, { size: number; exists: boolean }>,
    targetMetadata: Map<string, { size: number; exists: boolean }>
  ): Promise<{ success: boolean; size: number; error?: string; alreadyExisted?: boolean }> {
    try {
      // Extract asset ID from the source key
      const keyParts = sourceKey.split('/');
      if (keyParts.length < 4 || keyParts[0] !== 'organisation' || keyParts[2] !== 'asset') {
        return { success: false, size: 0, error: 'Invalid S3 key format' };
      }

      const assetId = keyParts[3];
      const filename = keyParts.slice(4).join('/');

      // Generate target key
      const targetKey = this.s3Service.generateAssetPath(
        targetOrg.organisationId,
        assetId,
        filename
      );

      // Get object size from pre-fetched metadata (optimized - no individual S3 calls)
      const sourceMetadataEntry = sourceMetadata.get(sourceKey);
      if (!sourceMetadataEntry || !sourceMetadataEntry.exists) {
        return { success: false, size: 0, error: 'Source object not found or inaccessible' };
      }

      const sourceSize = sourceMetadataEntry.size;

      // Check if target already exists using pre-fetched metadata (for both dry run and live migration)
      const targetMetadataEntry = targetMetadata.get(targetKey);
      const targetExists = targetMetadataEntry?.exists || false;
      const targetSize = targetMetadataEntry?.size || 0;

      // Enhanced validation: check both existence AND size match
      const isCompleteTransfer = targetExists && (targetSize === sourceSize);

      if (dryRun) {
        // For dry run, analyze what would happen based on target existence and size
        if (isCompleteTransfer) {
          logger.debug(`[DRY RUN] Object already exists with matching size: ${sourceKey} -> ${targetKey} (${sourceSize} bytes)`);
          return { success: true, size: sourceSize, alreadyExisted: true };
        } else if (targetExists) {
          logger.debug(`[DRY RUN] Object exists but size mismatch - would re-copy: ${sourceKey} -> ${targetKey} (source: ${sourceSize}, target: ${targetSize} bytes)`);
          return { success: true, size: sourceSize, alreadyExisted: false };
        } else {
          logger.debug(`[DRY RUN] Would copy ${sourceKey} to ${targetKey} (${sourceSize} bytes)`);
          return { success: true, size: sourceSize, alreadyExisted: false };
        }
      }

      if (isCompleteTransfer) {
        logger.debug(`Target object already exists with matching size: ${targetKey} (${sourceSize} bytes)`);
        return { success: true, size: sourceSize, alreadyExisted: true }; // Smart resume - skip but count as success
      }

      if (targetExists && targetSize !== sourceSize) {
        logger.warn(`Target object exists but size mismatch - re-copying: ${targetKey} (source: ${sourceSize}, target: ${targetSize} bytes)`);
        // Continue with copy operation to overwrite the incomplete/corrupted file
      }

      // Perform the copy with retry logic for large files
      if (sourceOrg.contentRegion === targetOrg.contentRegion) {
        // Same region - use copy operation (with size for large file handling)
        const isLargeFile = sourceSize > (5 * 1024 * 1024 * 1024); // 5GB threshold
        const maxRetries = isLargeFile ? 3 : 1; // More retries for large files

        // For large files, log the start of transfer
        if (isLargeFile) {
          const filename = sourceKey.split('/').pop() || 'unknown';
          logger.info(`Starting large file transfer: ${filename} (${this.formatBytes(sourceSize)})`);
        }

        await this.copyWithRetry(sourceOrg.contentRegion, sourceKey, targetKey, sourceSize, maxRetries, (progress) => {
          // Large file progress callback - DO NOT update main progress bar
          // This is for individual file transfer progress, not overall migration progress
          // Log progress for large files to show activity
          if (isLargeFile) {
            logger.info(`Large file progress: ${progress.message}`);
          }
        });
        logger.debug(`Successfully copied ${sourceKey} to ${targetKey} (${this.formatBytes(sourceSize)})`);
      } else {
        // Cross-region - would need more complex implementation
        // For now, log as unsupported
        logger.debug(`Cross-region migration not fully implemented: ${sourceOrg.contentRegion} -> ${targetOrg.contentRegion}`);
        return { success: false, size: 0, error: 'Cross-region migration not implemented' };
      }

      return { success: true, size: sourceSize, alreadyExisted: false };

    } catch (error: any) {
      const sourceSize = sourceMetadata.get(sourceKey)?.size || 0;
      return { success: false, size: sourceSize, error: error.message };
    }
  }

  private async getAssetsForOrganisation(organisationId: string): Promise<Asset[]> {
    const sql = 'SELECT assetId, organisationId FROM Assets WHERE organisationId = ?';
    return await this.db.query<Asset>(sql, [organisationId]);
  }

  private createBatches<T>(items: T[], batchSize: number): T[][] {
    const batches: T[][] = [];
    for (let i = 0; i < items.length; i += batchSize) {
      batches.push(items.slice(i, i + batchSize));
    }
    return batches;
  }

  private async copyWithRetry(
    region: Organisation['contentRegion'],
    sourceKey: string,
    targetKey: string,
    size: number,
    maxRetries: number,
    progressCallback?: (progress: { completed: number; total: number; message: string }) => void
  ): Promise<void> {
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        await this.s3Service.copyObject(region, sourceKey, targetKey, size, progressCallback);
        return; // Success - exit retry loop
      } catch (error: any) {
        lastError = error;
        const isLargeFile = size > (5 * 1024 * 1024 * 1024);

        if (attempt < maxRetries) {
          // Calculate exponential backoff delay (2^attempt seconds, max 60 seconds)
          const delaySeconds = Math.min(Math.pow(2, attempt), 60);
          const delayMs = delaySeconds * 1000;

          logger.warn(`Copy attempt ${attempt}/${maxRetries} failed for ${sourceKey} (${this.formatBytes(size)}): ${error.message}`);
          logger.info(`Retrying in ${delaySeconds} seconds...`);

          await new Promise(resolve => setTimeout(resolve, delayMs));
        } else {
          // Final attempt failed
          const fileType = isLargeFile ? 'large file' : 'file';
          logger.error(`All ${maxRetries} copy attempts failed for ${fileType} ${sourceKey}: ${error.message}`);
        }
      }
    }

    // If we get here, all retries failed
    throw lastError || new Error('Copy failed after all retry attempts');
  }

  private async performQuickScan(
    sourceOrg: Organisation,
    sourceObjects: string[]
  ): Promise<{ filesTransferred: number; totalSize: number; errors: string[] }> {
    logger.info(`Starting quick scan of ${sourceObjects.length} S3 objects`);

    const initialMessage = 'Quick scan: Analyzing source files...';
    this.progressBar.start(sourceObjects.length, 0, { message: initialMessage });

    // Reduce console logging verbosity during scan
    setConsoleLogLevel('warn');

    try {
      // Process files in batches for better performance and progress visibility
      const batchSize = 50; // Smaller batches for quick scan
      const batches = this.createBatches(sourceObjects, batchSize);

      let totalSize = 0;
      let processedFiles = 0;
      let largeFiles = 0;
      let smallFiles = 0;
      const fileSizeBreakdown: { [key: string]: number } = {
        'Under 100MB': 0,
        '100MB - 1GB': 0,
        '1GB - 5GB': 0,
        'Over 5GB (Large)': 0
      };

      for (let i = 0; i < batches.length; i++) {
        const batch = batches[i];
        const batchNumber = i + 1;

        this.progressBar.update(processedFiles, {
          message: `Quick scan: Batch ${batchNumber}/${batches.length} - Analyzing ${batch.length} files...`
        });

        // Get metadata for this batch
        const batchMetadata = await this.s3Service.getObjectsMetadata(sourceOrg.contentRegion, batch);

        // Process each file in the batch
        for (const sourceKey of batch) {
          const metadata = batchMetadata.get(sourceKey);
          if (metadata?.exists) {
            const size = metadata.size;
            totalSize += size;
            processedFiles++;

            // Categorize file sizes
            if (size < 100 * 1024 * 1024) { // Under 100MB
              fileSizeBreakdown['Under 100MB']++;
              smallFiles++;
            } else if (size < 1024 * 1024 * 1024) { // 100MB - 1GB
              fileSizeBreakdown['100MB - 1GB']++;
              smallFiles++;
            } else if (size < 5 * 1024 * 1024 * 1024) { // 1GB - 5GB
              fileSizeBreakdown['1GB - 5GB']++;
              smallFiles++;
            } else { // Over 5GB
              fileSizeBreakdown['Over 5GB (Large)']++;
              largeFiles++;
            }

            // Update progress with running totals
            if (processedFiles % 10 === 0) {
              this.progressBar.update(processedFiles, {
                message: `Quick scan: ${processedFiles}/${sourceObjects.length} files | ${this.formatBytes(totalSize)} total`
              });
            }
          }
        }
      }

      // Final progress update
      this.progressBar.update(sourceObjects.length, {
        message: `Quick scan complete: ${processedFiles} files analyzed | ${this.formatBytes(totalSize)} total`
      });
      this.progressBar.stop();

      // Restore console logging level
      restoreConsoleLogLevel();

      // Display detailed summary
      console.log(chalk.green.bold('\n📊 Quick Scan Results'));
      console.log(chalk.green('─'.repeat(50)));
      console.log(chalk.white(`Total Files Found: ${processedFiles}`));
      console.log(chalk.white(`Total Size: ${this.formatBytes(totalSize)}`));
      console.log(chalk.white(`Small Files (<5GB): ${smallFiles}`));
      console.log(chalk.white(`Large Files (≥5GB): ${largeFiles}`));

      console.log(chalk.blue.bold('\n📈 Size Distribution:'));
      Object.entries(fileSizeBreakdown).forEach(([category, count]) => {
        if (count > 0) {
          console.log(chalk.white(`  ${category}: ${count} files`));
        }
      });

      console.log(chalk.yellow.bold('\n💡 Quick Scan Notes:'));
      console.log(chalk.yellow('• This scan only analyzed source files'));
      console.log(chalk.yellow('• No target validation was performed'));
      console.log(chalk.yellow('• For detailed migration planning, run a full dry-run'));

      if (largeFiles > 0) {
        console.log(chalk.cyan(`• ${largeFiles} large files detected - these will use multipart transfer`));
      }

      // Log completion
      auditLogger.info('Quick scan completed', {
        sourceOrganisationId: sourceOrg.organisationId,
        filesScanned: processedFiles,
        totalSize,
        largeFiles,
        smallFiles,
        quickScan: true
      });

      return { filesTransferred: processedFiles, totalSize, errors: [] };

    } catch (error: any) {
      this.progressBar.stop();
      restoreConsoleLogLevel();
      logger.error('Quick scan failed:', error);
      throw error;
    }
  }

  private formatBytes(bytes: number): string {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }

  async analyzeTransferStatus(
    sourceOrg: Organisation,
    targetOrg: Organisation
  ): Promise<{
    totalFiles: number;
    needsTransfer: number;
    alreadyTransferred: number;
    sizeMismatches: number;
    missingFiles: number;
    details: Array<{
      sourceKey: string;
      targetKey: string;
      sourceSize: number;
      targetSize: number;
      status: 'missing' | 'size_mismatch' | 'complete';
      reason: string;
    }>;
  }> {
    try {
      // Get all source files
      const sourceObjects = await this.s3Service.listAssetFiles(
        sourceOrg.contentRegion,
        sourceOrg.organisationId
      );

      if (sourceObjects.length === 0) {
        return {
          totalFiles: 0,
          needsTransfer: 0,
          alreadyTransferred: 0,
          sizeMismatches: 0,
          missingFiles: 0,
          details: []
        };
      }

      // Get metadata for all source files
      const sourceMetadata = await this.s3Service.getObjectsMetadata(sourceOrg.contentRegion, sourceObjects);

      // Generate target keys and get their metadata
      const targetKeys = sourceObjects.map(sourceKey => {
        const keyParts = sourceKey.split('/');
        if (keyParts.length >= 4) {
          const assetId = keyParts[3];
          const filename = keyParts.slice(4).join('/');
          return this.s3Service.generateAssetPath(targetOrg.organisationId, assetId, filename);
        }
        return '';
      }).filter(key => key);

      const targetMetadata = await this.s3Service.getObjectsMetadata(targetOrg.contentRegion, targetKeys);

      // Analyze each file
      const details: Array<{
        sourceKey: string;
        targetKey: string;
        sourceSize: number;
        targetSize: number;
        status: 'missing' | 'size_mismatch' | 'complete';
        reason: string;
      }> = [];

      let needsTransfer = 0;
      let alreadyTransferred = 0;
      let sizeMismatches = 0;
      let missingFiles = 0;

      for (const sourceKey of sourceObjects) {
        const keyParts = sourceKey.split('/');
        if (keyParts.length < 4) continue;

        const assetId = keyParts[3];
        const filename = keyParts.slice(4).join('/');
        const targetKey = this.s3Service.generateAssetPath(targetOrg.organisationId, assetId, filename);

        const sourceEntry = sourceMetadata.get(sourceKey);
        const targetEntry = targetMetadata.get(targetKey);

        if (!sourceEntry?.exists) continue;

        const sourceSize = sourceEntry.size;
        const targetExists = targetEntry?.exists || false;
        const targetSize = targetEntry?.size || 0;

        if (!targetExists) {
          details.push({
            sourceKey,
            targetKey,
            sourceSize,
            targetSize: 0,
            status: 'missing',
            reason: 'File does not exist in target'
          });
          needsTransfer++;
          missingFiles++;
        } else if (targetSize !== sourceSize) {
          details.push({
            sourceKey,
            targetKey,
            sourceSize,
            targetSize,
            status: 'size_mismatch',
            reason: `Size mismatch: source ${this.formatBytes(sourceSize)}, target ${this.formatBytes(targetSize)}`
          });
          needsTransfer++;
          sizeMismatches++;
        } else {
          details.push({
            sourceKey,
            targetKey,
            sourceSize,
            targetSize,
            status: 'complete',
            reason: 'File exists with matching size'
          });
          alreadyTransferred++;
        }
      }

      return {
        totalFiles: sourceObjects.length,
        needsTransfer,
        alreadyTransferred,
        sizeMismatches,
        missingFiles,
        details
      };

    } catch (error: any) {
      logger.error('Failed to analyze transfer status:', error);
      throw error;
    }
  }

  async validateS3Migration(
    _sourceOrg: Organisation,
    targetOrg: Organisation,
    expectedFiles: number
  ): Promise<{ valid: boolean; actualFiles: number; errors: string[] }> {
    try {
      const targetObjects = await this.s3Service.listAssetFiles(
        targetOrg.contentRegion,
        targetOrg.organisationId
      );

      const errors: string[] = [];

      if (targetObjects.length !== expectedFiles) {
        errors.push(`Expected ${expectedFiles} files, found ${targetObjects.length}`);
      }

      return {
        valid: errors.length === 0,
        actualFiles: targetObjects.length,
        errors
      };
    } catch (error: any) {
      return {
        valid: false,
        actualFiles: 0,
        errors: [`Validation failed: ${error.message}`]
      };
    }
  }
}
