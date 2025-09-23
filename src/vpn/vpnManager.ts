import { spawn, ChildProcess } from 'child_process';
import { promises as fs } from 'fs';
import * as net from 'net';
import path from 'path';
import chalk from 'chalk';
import { logger } from '../utils/logger';

export interface VPNConfig {
  useWriteEndpoint?: boolean;
  instanceName?: string;
  sshUser?: string;
  privateKeyPath?: string;
  rdsLocalPort?: number;
  redisLocalPort?: number;
}

export interface TunnelInfo {
  type: 'RDS' | 'Redis';
  localPort: number;
  remoteHost: string;
  remotePort: number;
  pid: number;
  process: ChildProcess;
}

export class VPNManager {
  private tunnels: TunnelInfo[] = [];
  private config: VPNConfig;
  private isConnected = false;

  // Default configuration
  private readonly DEFAULT_CONFIG = {
    instanceName: 'production-ssm-instance',
    sshUser: 'ec2-user',
    privateKeyPath: 'ssh-keys/shootsta_vpn_key',
    rdsLocalPort: 9005,
    redisLocalPort: 9006,
    rdsHost: 'infra-mysql-aurora-defaultp-dbcluster-1lduwwefl41q2.cluster-ro-cpodsdrp9imh.ap-southeast-2.rds.amazonaws.com',
    rdsWriteHost: 'infra-mysql-aurora-defaultp-dbcluster-1lduwwefl41q2.cluster-cpodsdrp9imh.ap-southeast-2.rds.amazonaws.com',
    rdsPort: 3306,
    redisHost: 'inr1cn2c23jys9zi.ydng61.ng.0001.apse2.cache.amazonaws.com',
    redisPort: 6379
  };

  constructor(config: VPNConfig) {
    this.config = { ...this.DEFAULT_CONFIG, ...config };
    
    // Set up cleanup on process exit
    process.on('SIGINT', () => this.cleanup());
    process.on('SIGTERM', () => this.cleanup());
    process.on('exit', () => this.cleanup());
  }

  async connect(): Promise<void> {
    try {
      console.log(chalk.blue.bold('\n🔗 Establishing VPN Connection'));
      console.log(chalk.blue('=' .repeat(40)));

      // AWS credentials are already configured via environment variables, AWS profiles, or IAM roles
      // No need to set them explicitly - they will be used by the AWS CLI commands

      // Verify private key exists
      await this.verifyPrivateKey();

      // Get instance ID
      const instanceId = await this.getInstanceId();
      console.log(chalk.green(`✅ Found SSM instance: ${instanceId}`));

      // Establish RDS tunnel
      await this.createRDSTunnel(instanceId);

      // Establish Redis tunnel
      await this.createRedisTunnel(instanceId);

      this.isConnected = true;
      console.log(chalk.green.bold('\n🎉 VPN Connection Established Successfully!'));
      console.log(chalk.white(`RDS available at: 127.0.0.1:${this.config.rdsLocalPort}`));
      console.log(chalk.white(`Redis available at: 127.0.0.1:${this.config.redisLocalPort}`));

    } catch (error: any) {
      console.error(chalk.red.bold('\n💥 VPN Connection Failed:'));
      console.error(chalk.red(error.message));
      await this.cleanup();
      throw error;
    }
  }

  private async verifyPrivateKey(): Promise<void> {
    const keyPath = path.resolve(this.config.privateKeyPath!);
    try {
      await fs.access(keyPath);
      console.log(chalk.green(`✅ Private key found: ${keyPath}`));
    } catch (error) {
      throw new Error(`Private key not found: ${keyPath}. Please ensure the SSH key exists.`);
    }
  }

  private async getInstanceId(): Promise<string> {
    console.log(chalk.yellow('🔍 Looking up SSM instance...'));
    
    return new Promise((resolve, reject) => {
      const awsProcess = spawn('aws', [
        'ec2', 'describe-instances',
        '--filters', `Name=tag:Name,Values=${this.config.instanceName}`,
        '--output', 'text',
        '--query', 'Reservations[*].Instances[*].InstanceId'
      ]);

      let output = '';
      let error = '';

      awsProcess.stdout.on('data', (data) => {
        output += data.toString();
      });

      awsProcess.stderr.on('data', (data) => {
        error += data.toString();
      });

      awsProcess.on('close', (code) => {
        if (code !== 0) {
          reject(new Error(`Failed to get instance ID: ${error}`));
          return;
        }

        const instanceId = output.trim();
        if (!instanceId) {
          reject(new Error(`No instance found with name: ${this.config.instanceName}`));
          return;
        }

        resolve(instanceId);
      });
    });
  }

  private async createRDSTunnel(instanceId: string): Promise<void> {
    console.log(chalk.yellow(`🔗 Creating RDS tunnel on port ${this.config.rdsLocalPort}...`));
    console.log(chalk.gray(`   This may take 10-15 seconds for SSM tunnels to establish...`));

    const rdsHost = this.config.useWriteEndpoint
      ? this.DEFAULT_CONFIG.rdsWriteHost
      : this.DEFAULT_CONFIG.rdsHost;

    const tunnel = await this.createSSHTunnel({
      type: 'RDS',
      localPort: this.config.rdsLocalPort!,
      remoteHost: rdsHost,
      remotePort: this.DEFAULT_CONFIG.rdsPort,
      instanceId
    });

    this.tunnels.push(tunnel);
    console.log(chalk.green(`✅ RDS tunnel established and tested (PID: ${tunnel.pid})`));
  }

  private async createRedisTunnel(instanceId: string): Promise<void> {
    console.log(chalk.yellow(`🔗 Creating Redis tunnel on port ${this.config.redisLocalPort}...`));
    console.log(chalk.gray(`   This may take 10-15 seconds for SSM tunnels to establish...`));

    const tunnel = await this.createSSHTunnel({
      type: 'Redis',
      localPort: this.config.redisLocalPort!,
      remoteHost: this.DEFAULT_CONFIG.redisHost,
      remotePort: this.DEFAULT_CONFIG.redisPort,
      instanceId
    });

    this.tunnels.push(tunnel);
    console.log(chalk.green(`✅ Redis tunnel established and tested (PID: ${tunnel.pid})`));
  }

  private async createSSHTunnel(params: {
    type: 'RDS' | 'Redis';
    localPort: number;
    remoteHost: string;
    remotePort: number;
    instanceId: string;
  }): Promise<TunnelInfo> {
    return new Promise((resolve, reject) => {
      const sshArgs = [
        '-i', this.config.privateKeyPath!,
        '-N',
        '-L', `${params.localPort}:${params.remoteHost}:${params.remotePort}`,
        '-o', `ProxyCommand=aws ssm start-session --target %h --document-name AWS-StartSSHSession --parameters 'portNumber=%p'`,
        '-o', 'StrictHostKeyChecking no',
        '-o', 'UserKnownHostsFile /dev/null', // Ignore known hosts for SSM
        '-o', 'ServerAliveInterval 60',
        '-o', 'ServerAliveCountMax 3',
        '-o', 'TCPKeepAlive yes',
        '-o', 'ExitOnForwardFailure yes',
        '-o', 'PasswordAuthentication no', // Force key-based auth
        '-o', 'PubkeyAuthentication yes',
        '-o', 'PreferredAuthentications publickey', // Only use public key auth
        '-o', 'GSSAPIAuthentication no', // Disable GSSAPI
        '-o', 'LogLevel ERROR', // Reduce SSH verbosity
        `${this.config.sshUser}@${params.instanceId}`
      ];

      logger.debug(`Starting ${params.type} tunnel: ssh ${sshArgs.join(' ')}`);
      const sshProcess = spawn('ssh', sshArgs);
      let hasResolved = false;
      let stderrOutput = '';

      // Capture stderr for debugging
      sshProcess.stderr?.on('data', (data) => {
        stderrOutput += data.toString();
        logger.debug(`${params.type} tunnel stderr: ${data.toString().trim()}`);
      });

      // Capture stdout for debugging
      sshProcess.stdout?.on('data', (data) => {
        logger.debug(`${params.type} tunnel stdout: ${data.toString().trim()}`);
      });

      // Handle process errors
      sshProcess.on('error', (error) => {
        if (!hasResolved) {
          hasResolved = true;
          reject(new Error(`Failed to start ${params.type} tunnel: ${error.message}`));
        }
      });

      sshProcess.on('exit', (code, signal) => {
        if (!hasResolved && code !== 0) {
          hasResolved = true;
          const errorMsg = stderrOutput ? `\nSSH Error: ${stderrOutput}` : '';
          reject(new Error(`${params.type} tunnel exited with code ${code}, signal ${signal}${errorMsg}`));
        }
      });

      // Give SSM tunnels more time to establish (they can be slow)
      setTimeout(async () => {
        if (!hasResolved && sshProcess.pid) {
          // Test the tunnel connection before considering it successful
          const isConnected = await this.testTunnelConnection(params.localPort, params.type);

          if (isConnected) {
            hasResolved = true;
            resolve({
              type: params.type,
              localPort: params.localPort,
              remoteHost: params.remoteHost,
              remotePort: params.remotePort,
              pid: sshProcess.pid,
              process: sshProcess
            });
          } else {
            hasResolved = true;
            sshProcess.kill('SIGTERM');
            reject(new Error(`${params.type} tunnel established but connection test failed. Check if port ${params.localPort} is accessible.`));
          }
        } else if (!hasResolved) {
          hasResolved = true;
          reject(new Error(`${params.type} tunnel failed to start - no PID received`));
        }
      }, 8000); // Increased timeout for SSM tunnels
    });
  }

  private async testTunnelConnection(port: number, type: string): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = new net.Socket();

      const timeout = setTimeout(() => {
        socket.destroy();
        logger.debug(`${type} tunnel connection test timed out on port ${port}`);
        resolve(false);
      }, 3000);

      socket.connect(port, '127.0.0.1', () => {
        clearTimeout(timeout);
        socket.destroy();
        logger.debug(`${type} tunnel connection test successful on port ${port}`);
        resolve(true);
      });

      socket.on('error', (error) => {
        clearTimeout(timeout);
        socket.destroy();
        logger.debug(`${type} tunnel connection test failed on port ${port}: ${error.message}`);
        resolve(false);
      });
    });
  }

  async cleanup(): Promise<void> {
    if (this.tunnels.length === 0) return;

    console.log(chalk.yellow('\n🧹 Cleaning up VPN connections...'));

    for (const tunnel of this.tunnels) {
      try {
        if (tunnel.process && !tunnel.process.killed) {
          console.log(chalk.yellow(`Terminating ${tunnel.type} tunnel (PID: ${tunnel.pid})`));
          tunnel.process.kill('SIGTERM');
          
          // Give it a moment to terminate gracefully
          await new Promise(resolve => setTimeout(resolve, 1000));
          
          if (!tunnel.process.killed) {
            tunnel.process.kill('SIGKILL');
          }
        }
      } catch (error: any) {
        logger.warn(`Failed to cleanup ${tunnel.type} tunnel: ${error.message}`);
      }
    }

    this.tunnels = [];
    this.isConnected = false;
    console.log(chalk.green('✅ VPN cleanup completed'));
  }

  isVPNConnected(): boolean {
    return this.isConnected && this.tunnels.length > 0;
  }

  getTunnelInfo(): TunnelInfo[] {
    return [...this.tunnels];
  }

  async healthCheck(): Promise<{ rds: boolean; redis: boolean }> {
    const results = { rds: false, redis: false };

    for (const tunnel of this.tunnels) {
      if (tunnel.process && !tunnel.process.killed) {
        // Test actual connection to the tunnel
        const isHealthy = await this.testTunnelConnection(tunnel.localPort, tunnel.type);

        if (tunnel.type === 'RDS') {
          results.rds = isHealthy;
        } else if (tunnel.type === 'Redis') {
          results.redis = isHealthy;
        }
      }
    }

    return results;
  }
}
