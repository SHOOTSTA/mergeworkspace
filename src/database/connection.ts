import mysql from 'mysql2/promise';
import { exec } from 'child_process';
import { promisify } from 'util';
import { logger } from '../utils/logger';
import { Organisation } from '../types';

const execAsync = promisify(exec);

export class DatabaseConnection {
  private pool: mysql.Pool | null = null;
  private readonly config: mysql.PoolOptions;
  private readonly vpnScriptPath: string;

  constructor(vpnConfig?: { host?: string; port?: number }) {
    this.config = {
      host: vpnConfig?.host || process.env.DB_HOST || '127.0.0.1',
      port: vpnConfig?.port || parseInt(process.env.DB_PORT || '9005'),
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || 'x92OgF02e7Z06Acq3LKD7wzfb',
      database: process.env.DB_NAME || 'hub',
      connectionLimit: 10,
      charset: 'utf8mb4'
    };
    
    this.vpnScriptPath = process.env.VPN_SCRIPT_PATH || '~/shootsta/hub3infra/shootsta_vpn/prod-vpn-connection.sh';
  }

  async connect(): Promise<void> {
    try {
      if (this.pool) {
        await this.pool.end();
      }

      this.pool = mysql.createPool(this.config);
      await this.testConnection();
      logger.info('Database connection established successfully');
    } catch (error) {
      logger.error('Database connection failed:', error);
      await this.handleConnectionFailure();
    }
  }

  private async testConnection(): Promise<void> {
    if (!this.pool) {
      throw new Error('Database pool not initialized');
    }

    const connection = await this.pool.getConnection();
    try {
      await connection.ping();
      logger.info('Database connection test successful');
    } finally {
      connection.release();
    }
  }

  private async handleConnectionFailure(): Promise<void> {
    logger.info('Attempting to reconnect VPN...');
    
    try {
      const { stdout, stderr } = await execAsync(`${this.vpnScriptPath} -w`);
      logger.info('VPN script output:', stdout);
      
      if (stderr) {
        logger.warn('VPN script stderr:', stderr);
      }

      // Wait for VPN to establish
      await this.waitForConnection();
      
      // Retry database connection
      await this.connect();
    } catch (error) {
      logger.error('Failed to reconnect VPN:', error);
      throw new Error('Unable to establish database connection after VPN retry');
    }
  }

  private async waitForConnection(maxAttempts: number = 30): Promise<void> {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        if (this.pool) {
          await this.pool.end();
        }
        this.pool = mysql.createPool(this.config);
        await this.testConnection();
        logger.info(`Database connection established on attempt ${attempt}`);
        return;
      } catch (error) {
        logger.info(`Connection attempt ${attempt}/${maxAttempts} failed, retrying in 2 seconds...`);
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
    }
    throw new Error('Failed to establish database connection after maximum attempts');
  }

  async query<T = any>(sql: string, params?: any[]): Promise<T[]> {
    if (!this.pool) {
      await this.connect();
    }

    try {
      const [rows] = await this.pool!.execute(sql, params);
      return rows as T[];
    } catch (error: any) {
      if (error.code === 'PROTOCOL_CONNECTION_LOST' || error.code === 'ECONNRESET') {
        logger.warn('Database connection lost, attempting to reconnect...');
        await this.handleConnectionFailure();
        const [rows] = await this.pool!.execute(sql, params);
        return rows as T[];
      }
      throw error;
    }
  }

  async transaction<T>(callback: (connection: mysql.PoolConnection) => Promise<T>): Promise<T> {
    if (!this.pool) {
      await this.connect();
    }

    const connection = await this.pool!.getConnection();
    
    try {
      await connection.beginTransaction();
      const result = await callback(connection);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async getOrganisations(): Promise<Organisation[]> {
    const sql = 'SELECT organisationId, name, contentRegion FROM Organisations WHERE archivedAt IS NULL ORDER BY name';
    return await this.query<Organisation>(sql);
  }

  async getOrganisationCounts(): Promise<{ active: number; archived: number; total: number }> {
    const activeSql = 'SELECT COUNT(*) as count FROM Organisations WHERE archivedAt IS NULL';
    const totalSql = 'SELECT COUNT(*) as count FROM Organisations';

    const [activeResult] = await this.query<{ count: number }>(activeSql);
    const [totalResult] = await this.query<{ count: number }>(totalSql);

    const active = activeResult.count;
    const total = totalResult.count;
    const archived = total - active;

    return { active, archived, total };
  }

  async getOrganisationById(organisationId: string): Promise<Organisation | null> {
    const sql = 'SELECT organisationId, name, contentRegion FROM Organisations WHERE organisationId = ?';
    const results = await this.query<Organisation>(sql, [organisationId]);
    return results.length > 0 ? results[0] : null;
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
      logger.info('Database connection closed');
    }
  }
}
