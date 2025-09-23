#!/usr/bin/env node

import chalk from 'chalk';
import { spawn } from 'child_process';
import * as net from 'net';
import { promises as fs } from 'fs';
import path from 'path';

export class VPNDiagnostics {
  async runDiagnostics(): Promise<void> {
    console.log(chalk.blue.bold('\n🔍 VPN Connection Diagnostics'));
    console.log(chalk.blue('=' .repeat(40)));

    await this.checkPrerequisites();
    await this.checkAWSCredentials();
    await this.checkSSHKey();
    await this.checkSSMInstance();
    await this.checkPortAvailability();
    await this.testSSMConnection();

    console.log(chalk.green.bold('\n✅ Diagnostics Complete'));
    console.log(chalk.yellow('If issues persist, check the detailed output above for specific problems.'));
  }

  private async checkPrerequisites(): Promise<void> {
    console.log(chalk.yellow('\n📋 Checking Prerequisites'));
    console.log(chalk.blue('─'.repeat(30)));

    // Check AWS CLI
    const awsCliAvailable = await this.checkCommand('aws', ['--version']);
    console.log(`AWS CLI: ${awsCliAvailable ? chalk.green('✅ Available') : chalk.red('❌ Not found')}`);

    // Check SSH
    const sshAvailable = await this.checkCommand('ssh', ['-V']);
    console.log(`SSH: ${sshAvailable ? chalk.green('✅ Available') : chalk.red('❌ Not found')}`);

    // Check Session Manager Plugin
    const sessionManagerAvailable = await this.checkCommand('session-manager-plugin', []);
    console.log(`Session Manager Plugin: ${sessionManagerAvailable ? chalk.green('✅ Available') : chalk.red('❌ Not found')}`);

    if (!awsCliAvailable || !sshAvailable || !sessionManagerAvailable) {
      console.log(chalk.red('\n⚠️  Missing prerequisites detected!'));
      console.log(chalk.yellow('Install missing components:'));
      if (!awsCliAvailable) console.log(chalk.yellow('  • AWS CLI: https://aws.amazon.com/cli/'));
      if (!sshAvailable) console.log(chalk.yellow('  • SSH: sudo apt-get install openssh-client (Ubuntu/Debian)'));
      if (!sessionManagerAvailable) console.log(chalk.yellow('  • Session Manager Plugin: https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html'));
    }
  }

  private async checkAWSCredentials(): Promise<void> {
    console.log(chalk.yellow('\n🔐 Checking AWS Credentials'));
    console.log(chalk.blue('─'.repeat(30)));

    try {
      const result = await this.runCommand('aws', ['sts', 'get-caller-identity']);
      if (result.success) {
        console.log(chalk.green('✅ AWS credentials are valid'));
        try {
          const identity = JSON.parse(result.stdout);
          console.log(chalk.gray(`   Account: ${identity.Account}`));
          console.log(chalk.gray(`   User/Role: ${identity.Arn}`));
        } catch (e) {
          console.log(chalk.gray(`   Raw output: ${result.stdout.trim()}`));
        }
      } else {
        console.log(chalk.red('❌ AWS credentials are invalid'));
        console.log(chalk.red(`   Error: ${result.stderr}`));
      }
    } catch (error: any) {
      console.log(chalk.red('❌ Failed to check AWS credentials'));
      console.log(chalk.red(`   Error: ${error.message}`));
    }
  }

  private async checkSSHKey(): Promise<void> {
    console.log(chalk.yellow('\n🔑 Checking SSH Key'));
    console.log(chalk.blue('─'.repeat(20)));

    const keyPath = path.resolve('ssh-keys/shootsta_vpn_key');
    
    try {
      await fs.access(keyPath);
      console.log(chalk.green(`✅ SSH key found: ${keyPath}`));
      
      // Check permissions
      const stats = await fs.stat(keyPath);
      const mode = (stats.mode & parseInt('777', 8)).toString(8);
      
      if (mode === '600') {
        console.log(chalk.green('✅ SSH key permissions are correct (600)'));
      } else {
        console.log(chalk.yellow(`⚠️  SSH key permissions: ${mode} (should be 600)`));
        console.log(chalk.yellow(`   Fix with: chmod 600 ${keyPath}`));
      }
    } catch (error) {
      console.log(chalk.red(`❌ SSH key not found: ${keyPath}`));
      console.log(chalk.yellow('   Ensure the SSH key exists and is accessible'));
    }
  }

  private async checkSSMInstance(): Promise<void> {
    console.log(chalk.yellow('\n🖥️  Checking SSM Instance'));
    console.log(chalk.blue('─'.repeat(25)));

    try {
      const result = await this.runCommand('aws', [
        'ec2', 'describe-instances',
        '--filters', 'Name=tag:Name,Values=production-ssm-instance',
        '--output', 'json'
      ]);

      if (result.success) {
        const data = JSON.parse(result.stdout);
        const instances = data.Reservations.flatMap((r: any) => r.Instances);
        
        if (instances.length > 0) {
          const instance = instances[0];
          console.log(chalk.green(`✅ SSM instance found: ${instance.InstanceId}`));
          console.log(chalk.gray(`   State: ${instance.State.Name}`));
          console.log(chalk.gray(`   Type: ${instance.InstanceType}`));
          
          if (instance.State.Name !== 'running') {
            console.log(chalk.yellow(`⚠️  Instance is not running (${instance.State.Name})`));
          }
        } else {
          console.log(chalk.red('❌ No SSM instance found with name "production-ssm-instance"'));
        }
      } else {
        console.log(chalk.red('❌ Failed to describe instances'));
        console.log(chalk.red(`   Error: ${result.stderr}`));
      }
    } catch (error: any) {
      console.log(chalk.red('❌ Failed to check SSM instance'));
      console.log(chalk.red(`   Error: ${error.message}`));
    }
  }

  private async checkPortAvailability(): Promise<void> {
    console.log(chalk.yellow('\n🔌 Checking Port Availability'));
    console.log(chalk.blue('─'.repeat(30)));

    const ports = [9005, 9006];
    
    for (const port of ports) {
      const isAvailable = await this.isPortAvailable(port);
      const service = port === 9005 ? 'RDS' : 'Redis';
      
      if (isAvailable) {
        console.log(chalk.green(`✅ Port ${port} (${service}) is available`));
      } else {
        console.log(chalk.red(`❌ Port ${port} (${service}) is in use`));
        console.log(chalk.yellow(`   Kill existing process: lsof -ti:${port} | xargs kill -9`));
      }
    }
  }

  private async testSSMConnection(): Promise<void> {
    console.log(chalk.yellow('\n🔗 Testing SSM Connection'));
    console.log(chalk.blue('─'.repeat(25)));

    try {
      // Get instance ID first
      const instanceResult = await this.runCommand('aws', [
        'ec2', 'describe-instances',
        '--filters', 'Name=tag:Name,Values=production-ssm-instance',
        '--output', 'text',
        '--query', 'Reservations[*].Instances[*].InstanceId'
      ]);

      if (!instanceResult.success || !instanceResult.stdout.trim()) {
        console.log(chalk.red('❌ Cannot get instance ID for SSM test'));
        return;
      }

      const instanceId = instanceResult.stdout.trim();
      console.log(chalk.gray(`   Testing connection to instance: ${instanceId}`));

      // Test SSM connectivity
      const ssmResult = await this.runCommand('aws', [
        'ssm', 'describe-instance-information',
        '--filters', `Key=InstanceIds,Values=${instanceId}`,
        '--output', 'json'
      ], 10000); // 10 second timeout

      if (ssmResult.success) {
        const data = JSON.parse(ssmResult.stdout);
        if (data.InstanceInformationList && data.InstanceInformationList.length > 0) {
          const info = data.InstanceInformationList[0];
          console.log(chalk.green('✅ SSM connection is working'));
          console.log(chalk.gray(`   SSM Agent Version: ${info.AgentVersion}`));
          console.log(chalk.gray(`   Platform: ${info.PlatformName} ${info.PlatformVersion}`));
          console.log(chalk.gray(`   Last Ping: ${info.LastPingDateTime}`));
        } else {
          console.log(chalk.red('❌ Instance not registered with SSM'));
        }
      } else {
        console.log(chalk.red('❌ SSM connection test failed'));
        console.log(chalk.red(`   Error: ${ssmResult.stderr}`));
      }
    } catch (error: any) {
      console.log(chalk.red('❌ SSM connection test failed'));
      console.log(chalk.red(`   Error: ${error.message}`));
    }
  }

  private async checkCommand(command: string, args: string[]): Promise<boolean> {
    try {
      const result = await this.runCommand(command, args, 5000);
      return result.success || result.stderr.includes('version'); // Some commands output version to stderr
    } catch {
      return false;
    }
  }

  private async runCommand(command: string, args: string[], timeout: number = 30000): Promise<{
    success: boolean;
    stdout: string;
    stderr: string;
  }> {
    return new Promise((resolve) => {
      const process = spawn(command, args);
      let stdout = '';
      let stderr = '';

      const timer = setTimeout(() => {
        process.kill('SIGTERM');
        resolve({ success: false, stdout, stderr: 'Command timed out' });
      }, timeout);

      process.stdout?.on('data', (data) => {
        stdout += data.toString();
      });

      process.stderr?.on('data', (data) => {
        stderr += data.toString();
      });

      process.on('close', (code) => {
        clearTimeout(timer);
        resolve({
          success: code === 0,
          stdout: stdout.trim(),
          stderr: stderr.trim()
        });
      });

      process.on('error', (error) => {
        clearTimeout(timer);
        resolve({
          success: false,
          stdout: stdout.trim(),
          stderr: error.message
        });
      });
    });
  }

  private async isPortAvailable(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const server = net.createServer();
      
      server.listen(port, '127.0.0.1', () => {
        server.close(() => {
          resolve(true);
        });
      });

      server.on('error', () => {
        resolve(false);
      });
    });
  }
}

if (require.main === module) {
  const diagnostics = new VPNDiagnostics();
  diagnostics.runDiagnostics().catch(console.error);
}
