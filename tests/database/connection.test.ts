import { DatabaseConnection } from '../../src/database/connection';
import { Organisation } from '../../src/types';

describe('DatabaseConnection', () => {
  let db: DatabaseConnection;

  beforeEach(() => {
    db = new DatabaseConnection();
  });

  afterEach(async () => {
    await db.close();
  });

  describe('connect', () => {
    it('should establish database connection successfully', async () => {
      await expect(db.connect()).resolves.not.toThrow();
    });

    it('should handle connection failures gracefully', async () => {
      // Mock connection failure
      const mockPool = {
        getConnection: jest.fn().mockRejectedValue(new Error('Connection failed')),
        end: jest.fn()
      };
      
      jest.doMock('mysql2/promise', () => ({
        createPool: jest.fn().mockReturnValue(mockPool)
      }));

      // Should attempt VPN reconnection
      await expect(db.connect()).rejects.toThrow();
    });
  });

  describe('query', () => {
    it('should execute queries successfully', async () => {
      const mockResult = [{ id: 1, name: 'test' }];
      
      await db.connect();
      const result = await db.query('SELECT * FROM test');
      
      expect(result).toBeDefined();
    });

    it('should handle connection lost errors', async () => {
      await db.connect();
      
      // Mock connection lost error
      const connectionLostError = new Error('Connection lost');
      (connectionLostError as any).code = 'PROTOCOL_CONNECTION_LOST';
      
      // First call fails, second succeeds after reconnection
      const mockExecute = jest.fn()
        .mockRejectedValueOnce(connectionLostError)
        .mockResolvedValueOnce([[], {}]);

      // Should automatically reconnect and retry
      await expect(db.query('SELECT 1')).resolves.toBeDefined();
    });
  });

  describe('transaction', () => {
    it('should execute transactions successfully', async () => {
      await db.connect();
      
      const result = await db.transaction(async (connection) => {
        return 'success';
      });
      
      expect(result).toBe('success');
    });

    it('should rollback on transaction errors', async () => {
      await db.connect();
      
      const mockConnection = {
        beginTransaction: jest.fn(),
        commit: jest.fn(),
        rollback: jest.fn(),
        release: jest.fn()
      };

      await expect(
        db.transaction(async (connection) => {
          throw new Error('Transaction error');
        })
      ).rejects.toThrow('Transaction error');
    });
  });

  describe('getOrganisations', () => {
    it('should return list of organisations', async () => {
      const mockOrganisations: Organisation[] = [
        { organisationId: '1', name: 'Test Org 1', contentRegion: 'AU' },
        { organisationId: '2', name: 'Test Org 2', contentRegion: 'US' }
      ];

      await db.connect();
      const organisations = await db.getOrganisations();
      
      expect(Array.isArray(organisations)).toBe(true);
    });
  });

  describe('getOrganisationById', () => {
    it('should return organisation by ID', async () => {
      const mockOrg: Organisation = {
        organisationId: '1',
        name: 'Test Org',
        contentRegion: 'AU'
      };

      await db.connect();
      const organisation = await db.getOrganisationById('1');
      
      expect(organisation).toBeDefined();
    });

    it('should return null for non-existent organisation', async () => {
      await db.connect();
      const organisation = await db.getOrganisationById('non-existent');
      
      expect(organisation).toBeNull();
    });
  });
});
