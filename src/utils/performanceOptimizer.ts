import chalk from 'chalk';
import { logger } from './logger';

export interface PerformanceProfile {
  name: string;
  description: string;
  s3ParallelTransfers: number;
  batchSize: number;
  multipartPartSize: number;
  maxRetries: number;
  retryDelay: number;
}

export const PERFORMANCE_PROFILES: Record<string, PerformanceProfile> = {
  conservative: {
    name: 'Conservative',
    description: 'Safe settings for slower connections or shared environments',
    s3ParallelTransfers: 5,
    batchSize: 100,
    multipartPartSize: 100 * 1024 * 1024, // 100MB
    maxRetries: 3,
    retryDelay: 2000
  },
  balanced: {
    name: 'Balanced',
    description: 'Good balance of speed and stability for most environments',
    s3ParallelTransfers: 20,
    batchSize: 200,
    multipartPartSize: 500 * 1024 * 1024, // 500MB
    maxRetries: 3,
    retryDelay: 1000
  },
  aggressive: {
    name: 'Aggressive',
    description: 'Maximum performance for high-speed connections and powerful machines',
    s3ParallelTransfers: 50,
    batchSize: 500,
    multipartPartSize: 1024 * 1024 * 1024, // 1GB
    maxRetries: 2,
    retryDelay: 500
  },
  extreme: {
    name: 'Extreme',
    description: 'Experimental maximum settings - use with caution',
    s3ParallelTransfers: 100,
    batchSize: 1000,
    multipartPartSize: 2 * 1024 * 1024 * 1024, // 2GB
    maxRetries: 2,
    retryDelay: 250
  }
};

export function detectOptimalProfile(): PerformanceProfile {
  // For now, return balanced as default
  // In the future, this could detect system specs, network speed, etc.
  return PERFORMANCE_PROFILES.balanced;
}

export function recommendProfileForConnection(downloadMbps: number, uploadMbps: number): PerformanceProfile {
  logger.info(`Analyzing connection: ${downloadMbps} Mbps down, ${uploadMbps} Mbps up`);

  if (downloadMbps >= 1000 && uploadMbps >= 50) {
    console.log(chalk.green('🚀 High-speed connection detected - recommending Aggressive profile'));
    return PERFORMANCE_PROFILES.aggressive;
  } else if (downloadMbps >= 500 && uploadMbps >= 25) {
    console.log(chalk.blue('⚡ Fast connection detected - recommending Balanced profile'));
    return PERFORMANCE_PROFILES.balanced;
  } else if (downloadMbps >= 100 && uploadMbps >= 10) {
    console.log(chalk.yellow('📶 Standard connection detected - recommending Balanced profile'));
    return PERFORMANCE_PROFILES.balanced;
  } else {
    console.log(chalk.magenta('🐌 Slower connection detected - recommending Conservative profile'));
    return PERFORMANCE_PROFILES.conservative;
  }
}

export function displayPerformanceProfiles(): void {
  console.log(chalk.blue.bold('\n🎯 Available Performance Profiles:'));
  console.log(chalk.blue('─'.repeat(60)));

  Object.entries(PERFORMANCE_PROFILES).forEach(([, profile]) => {
    console.log(chalk.white.bold(`\n${profile.name.toUpperCase()}:`));
    console.log(chalk.gray(`  ${profile.description}`));
    console.log(chalk.white(`  • S3 Parallel Transfers: ${profile.s3ParallelTransfers}`));
    console.log(chalk.white(`  • Batch Size: ${profile.batchSize}`));
    console.log(chalk.white(`  • Multipart Part Size: ${formatBytes(profile.multipartPartSize)}`));
    console.log(chalk.white(`  • Max Retries: ${profile.maxRetries}`));
  });

  console.log(chalk.yellow.bold('\n💡 Performance Tips:'));
  console.log(chalk.yellow('• Higher parallel transfers = faster but more resource intensive'));
  console.log(chalk.yellow('• Larger multipart sizes = fewer API calls but more memory usage'));
  console.log(chalk.yellow('• Aggressive settings work best on dedicated, high-speed connections'));
  console.log(chalk.yellow('• Start with Balanced and increase if your system handles it well'));
}

export function applyPerformanceProfile(profile: PerformanceProfile): void {
  process.env.S3_PARALLEL_TRANSFERS = profile.s3ParallelTransfers.toString();
  process.env.BATCH_SIZE = profile.batchSize.toString();
  process.env.MULTIPART_PART_SIZE = profile.multipartPartSize.toString();
  process.env.MAX_RETRIES = profile.maxRetries.toString();
  process.env.RETRY_DELAY = profile.retryDelay.toString();

  console.log(chalk.green.bold(`\n✅ Applied ${profile.name} Performance Profile`));
  console.log(chalk.white(`S3 Parallel Transfers: ${profile.s3ParallelTransfers}`));
  console.log(chalk.white(`Batch Size: ${profile.batchSize}`));
  console.log(chalk.white(`Multipart Part Size: ${formatBytes(profile.multipartPartSize)}`));
}

export function getOptimizedSettings(userParallel?: number, userBatch?: number): {
  s3ParallelTransfers: number;
  batchSize: number;
  multipartPartSize: number;
} {
  // Use user settings if provided, otherwise use environment or defaults
  const profile = detectOptimalProfile();
  
  return {
    s3ParallelTransfers: userParallel || parseInt(process.env.S3_PARALLEL_TRANSFERS || profile.s3ParallelTransfers.toString()),
    batchSize: userBatch || parseInt(process.env.BATCH_SIZE || profile.batchSize.toString()),
    multipartPartSize: parseInt(process.env.MULTIPART_PART_SIZE || profile.multipartPartSize.toString())
  };
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

// Performance monitoring utilities
export class PerformanceMonitor {
  private startTime: number = 0;
  private bytesTransferred: number = 0;
  private filesTransferred: number = 0;

  start(): void {
    this.startTime = Date.now();
    this.bytesTransferred = 0;
    this.filesTransferred = 0;
  }

  recordTransfer(bytes: number): void {
    this.bytesTransferred += bytes;
    this.filesTransferred++;
  }

  getStats(): {
    duration: number;
    bytesPerSecond: number;
    filesPerSecond: number;
    mbpsEquivalent: number;
  } {
    const duration = (Date.now() - this.startTime) / 1000;
    const bytesPerSecond = this.bytesTransferred / Math.max(duration, 1);
    const filesPerSecond = this.filesTransferred / Math.max(duration, 1);
    const mbpsEquivalent = (bytesPerSecond * 8) / (1024 * 1024); // Convert to Mbps

    return {
      duration,
      bytesPerSecond,
      filesPerSecond,
      mbpsEquivalent
    };
  }

  displayStats(): void {
    const stats = this.getStats();
    console.log(chalk.cyan.bold('\n📊 Transfer Performance Stats:'));
    console.log(chalk.white(`Duration: ${stats.duration.toFixed(1)}s`));
    console.log(chalk.white(`Files Transferred: ${this.filesTransferred}`));
    console.log(chalk.white(`Data Transferred: ${formatBytes(this.bytesTransferred)}`));
    console.log(chalk.white(`Transfer Speed: ${formatBytes(stats.bytesPerSecond)}/s`));
    console.log(chalk.white(`Effective Bandwidth: ${stats.mbpsEquivalent.toFixed(1)} Mbps`));
    console.log(chalk.white(`Files/Second: ${stats.filesPerSecond.toFixed(2)}`));
  }
}
