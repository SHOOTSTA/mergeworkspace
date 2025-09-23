import inquirer from 'inquirer';
import chalk from 'chalk';
import { VPNManager, VPNConfig } from '../vpn/vpnManager';

export class VPNInterface {
  private vpnManager?: VPNManager;

  async promptVPNOptions(): Promise<VPNConfig> {
    console.log(chalk.blue.bold('\n⚙️  VPN Configuration'));
    console.log(chalk.blue('─'.repeat(30)));
    console.log(chalk.yellow('VPN will use your existing AWS credentials (environment variables, profiles, or IAM roles)'));

    const options = await inquirer.prompt([
      {
        type: 'confirm',
        name: 'useWriteEndpoint',
        message: 'Use RDS write endpoint? (default: read-only)',
        default: false
      },
      {
        type: 'confirm',
        name: 'customizeSettings',
        message: 'Customize VPN settings? (ports, paths, etc.)',
        default: false
      }
    ]);

    let customSettings = {};
    if (options.customizeSettings) {
      customSettings = await this.promptCustomSettings();
    }

    return {
      useWriteEndpoint: options.useWriteEndpoint,
      ...customSettings
    };
  }

  private async promptCustomSettings(): Promise<Partial<VPNConfig>> {
    console.log(chalk.blue('\n⚙️  Custom VPN Settings'));
    
    const settings = await inquirer.prompt([
      {
        type: 'input',
        name: 'instanceName',
        message: 'SSM Instance Name:',
        default: 'production-ssm-instance'
      },
      {
        type: 'input',
        name: 'sshUser',
        message: 'SSH User:',
        default: 'ec2-user'
      },
      {
        type: 'input',
        name: 'privateKeyPath',
        message: 'Private Key Path:',
        default: 'ssh-keys/shootsta_vpn_key'
      },
      {
        type: 'number',
        name: 'rdsLocalPort',
        message: 'RDS Local Port:',
        default: 9005,
        validate: (input: number) => input > 0 && input < 65536 ? true : 'Port must be between 1 and 65535'
      },
      {
        type: 'number',
        name: 'redisLocalPort',
        message: 'Redis Local Port:',
        default: 9006,
        validate: (input: number) => input > 0 && input < 65536 ? true : 'Port must be between 1 and 65535'
      }
    ]);

    return settings;
  }

  async establishVPN(config?: VPNConfig): Promise<VPNManager> {
    if (!config) {
      config = await this.promptVPNOptions();
    }

    this.vpnManager = new VPNManager(config);
    await this.vpnManager.connect();

    return this.vpnManager;
  }

  async showVPNStatus(): Promise<void> {
    if (!this.vpnManager) {
      console.log(chalk.red('❌ No VPN connection established'));
      return;
    }

    const isConnected = this.vpnManager.isVPNConnected();
    const tunnels = this.vpnManager.getTunnelInfo();
    const health = await this.vpnManager.healthCheck();

    console.log(chalk.blue.bold('\n📊 VPN Connection Status'));
    console.log(chalk.blue('─'.repeat(30)));

    if (isConnected) {
      console.log(chalk.green('✅ VPN Status: Connected'));
      
      tunnels.forEach(tunnel => {
        const status = tunnel.process && !tunnel.process.killed ? '🟢' : '🔴';
        console.log(chalk.white(`${status} ${tunnel.type}: 127.0.0.1:${tunnel.localPort} → ${tunnel.remoteHost}:${tunnel.remotePort} (PID: ${tunnel.pid})`));
      });

      console.log(chalk.blue('\n🏥 Health Check:'));
      console.log(chalk.white(`RDS: ${health.rds ? '✅ Healthy' : '❌ Unhealthy'}`));
      console.log(chalk.white(`Redis: ${health.redis ? '✅ Healthy' : '❌ Unhealthy'}`));
    } else {
      console.log(chalk.red('❌ VPN Status: Disconnected'));
    }
  }

  async disconnectVPN(): Promise<void> {
    if (!this.vpnManager) {
      console.log(chalk.yellow('⚠️  No VPN connection to disconnect'));
      return;
    }

    console.log(chalk.yellow('🔌 Disconnecting VPN...'));
    await this.vpnManager.cleanup();
    this.vpnManager = undefined as any;
    console.log(chalk.green('✅ VPN disconnected successfully'));
  }

  getVPNManager(): VPNManager | undefined {
    return this.vpnManager;
  }

  isVPNConnected(): boolean {
    return this.vpnManager?.isVPNConnected() || false;
  }

  async promptVPNAction(): Promise<'connect' | 'status' | 'disconnect' | 'skip'> {
    const choices = [];

    if (this.isVPNConnected()) {
      choices.push(
        { name: '📊 Show VPN Status', value: 'status' },
        { name: '🔌 Disconnect VPN', value: 'disconnect' },
        { name: '⏭️  Continue without VPN changes', value: 'skip' }
      );
    } else {
      choices.push(
        { name: '🔗 Connect to VPN', value: 'connect' },
        { name: '⏭️  Continue without VPN', value: 'skip' }
      );
    }

    const { action } = await inquirer.prompt([
      {
        type: 'list',
        name: 'action',
        message: 'VPN Management:',
        choices
      }
    ]);

    return action;
  }

  async handleVPNAction(action: string): Promise<void> {
    switch (action) {
      case 'connect':
        await this.establishVPN();
        break;
      case 'status':
        await this.showVPNStatus();
        break;
      case 'disconnect':
        await this.disconnectVPN();
        break;
      case 'skip':
        // Do nothing
        break;
      default:
        console.log(chalk.red(`Unknown VPN action: ${action}`));
    }
  }

  async interactiveVPNMenu(): Promise<void> {
    let continueMenu = true;

    while (continueMenu) {
      const action = await this.promptVPNAction();
      
      if (action === 'skip') {
        continueMenu = false;
      } else {
        await this.handleVPNAction(action);
        
        if (action === 'connect' || action === 'disconnect') {
          // After connect/disconnect, ask if user wants to continue
          const { shouldContinue } = await inquirer.prompt([
            {
              type: 'confirm',
              name: 'shouldContinue',
              message: 'Continue with VPN management?',
              default: false
            }
          ]);
          continueMenu = shouldContinue;
        }
      }
    }
  }

  // Method to update database connection string for VPN
  getVPNDatabaseConfig(): { host: string; port: number } | null {
    if (!this.isVPNConnected()) {
      return null;
    }

    const tunnels = this.vpnManager!.getTunnelInfo();
    const rdsTunnel = tunnels.find(t => t.type === 'RDS');
    
    if (rdsTunnel) {
      return {
        host: '127.0.0.1',
        port: rdsTunnel.localPort
      };
    }

    return null;
  }
}
