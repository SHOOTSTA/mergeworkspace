import {
  S3Client,
  ListObjectsV2Command,
  CopyObjectCommand,
  HeadObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCopyCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand
} from '@aws-sdk/client-s3';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { logger } from '../utils/logger';
import { S3BucketMapping } from '../types';

export class S3Service {
  private clients: Map<string, S3Client> = new Map();
  private readonly bucketMapping: S3BucketMapping = {
    AU: 'hubdatastore-shootsta-sydney-defaultp',
    ASIA: 'hubdatastore-shootsta-singapore-defaultp',
    US: 'hubdatastore-shootsta-oregon-defaultp',
    UK: 'hubdatastore-shootsta-london-defaultp'
  };

  // S3 CopyObject has a 5GB limit - files larger than this need multipart copy
  private readonly MULTIPART_COPY_THRESHOLD = 5 * 1024 * 1024 * 1024; // 5GB in bytes
  private readonly DEFAULT_MULTIPART_PART_SIZE = 500 * 1024 * 1024; // 500MB per part (optimized for high-speed connections)

  private readonly regionMapping = {
    AU: 'ap-southeast-2',
    ASIA: 'ap-southeast-1',
    US: 'us-west-2', 
    UK: 'eu-west-2'
  };

  constructor() {
    this.initializeClients();
  }

  private initializeClients(): void {
    Object.entries(this.regionMapping).forEach(([region, awsRegion]) => {
      const client = new S3Client({
        region: awsRegion,
        credentials: fromNodeProviderChain({
          // Use AWS credential chain: environment variables, AWS profiles, IAM roles, etc.
          // This ensures no hardcoded credentials
        })
      });
      this.clients.set(region, client);
    });
  }

  async validateCredentials(): Promise<boolean> {
    try {
      // Test credentials by attempting to list objects in AU bucket (smallest operation)
      const client = this.clients.get('AU');
      if (!client) {
        throw new Error('S3 client not initialized for AU region');
      }

      const command = new ListObjectsV2Command({
        Bucket: this.bucketMapping.AU,
        MaxKeys: 1
      });

      await client.send(command);
      logger.info('AWS credentials validated successfully');
      return true;
    } catch (error: any) {
      logger.error('AWS credential validation failed:', error.message);
      return false;
    }
  }

  getBucketForRegion(region: keyof S3BucketMapping): string {
    return this.bucketMapping[region];
  }

  getClientForRegion(region: keyof S3BucketMapping): S3Client {
    const client = this.clients.get(region);
    if (!client) {
      throw new Error(`S3 client not found for region: ${region}`);
    }
    return client;
  }

  async listAssetFiles(
    region: keyof S3BucketMapping, 
    organisationId: string, 
    assetId?: string
  ): Promise<string[]> {
    const client = this.getClientForRegion(region);
    const bucket = this.getBucketForRegion(region);
    const prefix = assetId 
      ? `organisation/${organisationId}/asset/${assetId}/`
      : `organisation/${organisationId}/asset/`;

    const objects: string[] = [];
    let continuationToken: string | undefined;

    do {
      const command = new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken
      });

      const response = await client.send(command);
      
      if (response.Contents) {
        objects.push(...response.Contents.map(obj => obj.Key!).filter(key => key));
      }

      continuationToken = response.NextContinuationToken;
    } while (continuationToken);

    return objects;
  }

  async copyObject(
    region: keyof S3BucketMapping,
    sourceKey: string,
    targetKey: string,
    objectSize?: number,
    progressCallback?: (progress: { completed: number; total: number; message: string }) => void
  ): Promise<void> {
    // If object size is provided and exceeds 5GB limit, use multipart copy
    if (objectSize && objectSize > this.MULTIPART_COPY_THRESHOLD) {
      logger.info(`Object ${sourceKey} is ${this.formatBytes(objectSize)}, using multipart copy`);
      return await this.copyLargeObject(region, sourceKey, targetKey, objectSize, progressCallback);
    }

    const client = this.getClientForRegion(region);
    const bucket = this.getBucketForRegion(region);

    // For smaller files, show start progress
    if (progressCallback) {
      const filename = sourceKey.split('/').pop() || 'unknown';
      progressCallback({
        completed: 0,
        total: objectSize || 1,
        message: `Copying ${filename} (${this.formatBytes(objectSize || 0)})...`
      });
    }

    const command = new CopyObjectCommand({
      Bucket: bucket,
      CopySource: `${bucket}/${sourceKey}`,
      Key: targetKey
    });

    await client.send(command);

    // For smaller files, show completion
    if (progressCallback) {
      const filename = sourceKey.split('/').pop() || 'unknown';
      progressCallback({
        completed: objectSize || 1,
        total: objectSize || 1,
        message: `Completed ${filename} (${this.formatBytes(objectSize || 0)})`
      });
    }
  }

  private async copyLargeObject(
    region: keyof S3BucketMapping,
    sourceKey: string,
    targetKey: string,
    objectSize: number,
    progressCallback?: (progress: { completed: number; total: number; message: string }) => void
  ): Promise<void> {
    const client = this.getClientForRegion(region);
    const bucket = this.getBucketForRegion(region);
    const copySource = `${bucket}/${sourceKey}`;

    let uploadId: string | undefined;

    try {
      // Step 1: Initiate multipart upload
      const createMultipartCommand = new CreateMultipartUploadCommand({
        Bucket: bucket,
        Key: targetKey
      });

      const createResponse = await client.send(createMultipartCommand);
      uploadId = createResponse.UploadId;

      if (!uploadId) {
        throw new Error('Failed to initiate multipart upload - no upload ID received');
      }

      logger.debug(`Initiated multipart upload for ${targetKey}, uploadId: ${uploadId}`);

      // Step 2: Calculate parts - use dynamic part size based on environment
      const partSize = parseInt(process.env.MULTIPART_PART_SIZE || this.DEFAULT_MULTIPART_PART_SIZE.toString());
      const numParts = Math.ceil(objectSize / partSize);
      const parts: Array<{ ETag: string; PartNumber: number }> = [];

      logger.info(`Copying large file in ${numParts} parts of ${this.formatBytes(partSize)} each`);

      const filename = sourceKey.split('/').pop() || 'unknown';
      const startTime = Date.now();

      // Step 3: Copy each part
      for (let partNumber = 1; partNumber <= numParts; partNumber++) {
        const start = (partNumber - 1) * partSize;
        const end = Math.min(start + partSize - 1, objectSize - 1);

        // Update progress before starting this part
        if (progressCallback) {
          const completedBytes = (partNumber - 1) * partSize;
          const elapsedSeconds = (Date.now() - startTime) / 1000;
          const bytesPerSecond = completedBytes / Math.max(elapsedSeconds, 1);
          const remainingBytes = objectSize - completedBytes;
          const etaSeconds = remainingBytes / Math.max(bytesPerSecond, 1);

          const progressPercent = Math.round((completedBytes / objectSize) * 100);
          const speed = bytesPerSecond > 0 ? `${this.formatBytes(bytesPerSecond)}/s` : 'calculating...';
          const eta = etaSeconds > 0 && etaSeconds < 3600 ? `${Math.round(etaSeconds)}s remaining` : '';

          progressCallback({
            completed: completedBytes,
            total: objectSize,
            message: `Copying ${filename} - Part ${partNumber}/${numParts} (${progressPercent}%) ${speed} ${eta}`.trim()
          });
        }

        const uploadPartCommand = new UploadPartCopyCommand({
          Bucket: bucket,
          Key: targetKey,
          PartNumber: partNumber,
          UploadId: uploadId,
          CopySource: copySource,
          CopySourceRange: `bytes=${start}-${end}`
        });

        const partResponse = await client.send(uploadPartCommand);

        if (!partResponse.CopyPartResult?.ETag) {
          throw new Error(`Failed to copy part ${partNumber} - no ETag received`);
        }

        parts.push({
          ETag: partResponse.CopyPartResult.ETag,
          PartNumber: partNumber
        });

        logger.debug(`Completed part ${partNumber}/${numParts} (${this.formatBytes(end - start + 1)})`);
      }

      // Final progress update
      if (progressCallback) {
        const totalTime = (Date.now() - startTime) / 1000;
        const avgSpeed = objectSize / Math.max(totalTime, 1);
        progressCallback({
          completed: objectSize,
          total: objectSize,
          message: `Completed ${filename} (${this.formatBytes(objectSize)}) in ${Math.round(totalTime)}s - ${this.formatBytes(avgSpeed)}/s`
        });
      }

      // Step 4: Complete multipart upload
      const completeCommand = new CompleteMultipartUploadCommand({
        Bucket: bucket,
        Key: targetKey,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: parts
        }
      });

      await client.send(completeCommand);
      logger.info(`Successfully completed multipart copy of ${targetKey} (${this.formatBytes(objectSize)})`);

    } catch (error: any) {
      // If anything fails, abort the multipart upload to avoid charges
      if (uploadId) {
        try {
          const abortCommand = new AbortMultipartUploadCommand({
            Bucket: bucket,
            Key: targetKey,
            UploadId: uploadId
          });
          await client.send(abortCommand);
          logger.warn(`Aborted multipart upload ${uploadId} due to error`);
        } catch (abortError: any) {
          logger.error(`Failed to abort multipart upload ${uploadId}:`, abortError.message);
        }
      }

      throw new Error(`Multipart copy failed for ${sourceKey}: ${error.message}`);
    }
  }

  private formatBytes(bytes: number): string {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }

  async objectExists(
    region: keyof S3BucketMapping,
    key: string
  ): Promise<boolean> {
    try {
      const client = this.getClientForRegion(region);
      const bucket = this.getBucketForRegion(region);

      const command = new HeadObjectCommand({
        Bucket: bucket,
        Key: key
      });

      await client.send(command);
      return true;
    } catch (error: any) {
      if (error.name === 'NotFound') {
        return false;
      }
      throw error;
    }
  }

  async getObjectSize(
    region: keyof S3BucketMapping,
    key: string
  ): Promise<number> {
    const client = this.getClientForRegion(region);
    const bucket = this.getBucketForRegion(region);

    const command = new HeadObjectCommand({
      Bucket: bucket,
      Key: key
    });

    const response = await client.send(command);
    return response.ContentLength || 0;
  }

  async getObjectsMetadata(
    region: keyof S3BucketMapping,
    keys: string[]
  ): Promise<Map<string, { size: number; exists: boolean }>> {
    const client = this.getClientForRegion(region);
    const bucket = this.getBucketForRegion(region);
    const results = new Map<string, { size: number; exists: boolean }>();

    // Process in batches to avoid overwhelming S3 and respect rate limits
    const batchSize = 10; // Conservative batch size for HeadObject operations
    const batches = this.createBatches(keys, batchSize);

    for (const batch of batches) {
      // Execute HeadObject commands in parallel for each batch
      const batchPromises = batch.map(async (key) => {
        try {
          const command = new HeadObjectCommand({
            Bucket: bucket,
            Key: key
          });

          const response = await client.send(command);
          return {
            key,
            size: response.ContentLength || 0,
            exists: true
          };
        } catch (error: any) {
          if (error.name === 'NotFound') {
            return {
              key,
              size: 0,
              exists: false
            };
          }
          // For other errors, log and treat as non-existent
          logger.warn(`Failed to get metadata for ${key}: ${error.message}`);
          return {
            key,
            size: 0,
            exists: false
          };
        }
      });

      const batchResults = await Promise.all(batchPromises);

      // Store results in the map
      batchResults.forEach(result => {
        results.set(result.key, { size: result.size, exists: result.exists });
      });

      // Brief pause between batches to be respectful to S3
      if (batches.indexOf(batch) < batches.length - 1) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }

    return results;
  }

  private createBatches<T>(items: T[], batchSize: number): T[][] {
    const batches: T[][] = [];
    for (let i = 0; i < items.length; i += batchSize) {
      batches.push(items.slice(i, i + batchSize));
    }
    return batches;
  }

  generateAssetPath(organisationId: string, assetId: string, filename?: string): string {
    const basePath = `organisation/${organisationId}/asset/${assetId}`;
    return filename ? `${basePath}/${filename}` : basePath;
  }
}
