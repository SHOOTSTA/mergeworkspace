import { MigrationOrchestrator } from '../../src/migration/migrationOrchestrator';
import { Organisation } from '../../src/types';

// Mock inquirer for automated testing
jest.mock('inquirer', () => ({
  prompt: jest.fn()
}));

describe('MigrationOrchestrator Integration', () => {
  let orchestrator: MigrationOrchestrator;
  const mockInquirer = require('inquirer');

  const mockSourceOrg: Organisation = {
    organisationId: 'source-org-id',
    name: 'Source Organisation',
    contentRegion: 'AU'
  };

  const mockTargetOrg: Organisation = {
    organisationId: 'target-org-id',
    name: 'Target Organisation',
    contentRegion: 'AU'
  };

  beforeEach(() => {
    orchestrator = new MigrationOrchestrator();
    jest.clearAllMocks();
  });

  describe('executeMigration', () => {
    it('should complete dry run migration successfully', async () => {
      // Mock user interactions
      mockInquirer.prompt
        .mockResolvedValueOnce({ sourceWorkspace: mockSourceOrg })
        .mockResolvedValueOnce({ targetWorkspace: mockTargetOrg })
        .mockResolvedValueOnce({ options: ['dryRun'] })
        .mockResolvedValueOnce({ confirmed: true });

      // Mock database methods
      const mockDb = {
        connect: jest.fn().mockResolvedValue(undefined),
        getOrganisations: jest.fn().mockResolvedValue([mockSourceOrg, mockTargetOrg]),
        close: jest.fn().mockResolvedValue(undefined),
        query: jest.fn().mockResolvedValue([]),
        transaction: jest.fn().mockImplementation(async (callback) => {
          const mockConnection = {
            execute: jest.fn().mockResolvedValue([{ affectedRows: 0 }, {}])
          };
          return await callback(mockConnection);
        })
      };

      // Mock S3 service
      const mockS3 = {
        validateCredentials: jest.fn().mockResolvedValue(true),
        listAssetFiles: jest.fn().mockResolvedValue([]),
        copyObject: jest.fn().mockResolvedValue(undefined),
        objectExists: jest.fn().mockResolvedValue(false),
        getObjectSize: jest.fn().mockResolvedValue(1024)
      };

      const result = await orchestrator.executeMigration();

      expect(result.success).toBe(true);
      expect(result.s3FilesTransferred).toBe(0);
      expect(result.databaseRecordsUpdated).toBe(0);
      expect(result.errors).toHaveLength(0);
    });

    it('should handle AWS credential validation failure', async () => {
      // Mock S3 credential validation failure
      const mockS3 = {
        validateCredentials: jest.fn().mockResolvedValue(false)
      };

      const result = await orchestrator.executeMigration();

      expect(result.success).toBe(false);
      expect(result.errors).toContain('AWS credentials validation failed. Please check your AWS configuration.');
    });

    it('should handle database connection failure', async () => {
      // Mock database connection failure
      const mockDb = {
        connect: jest.fn().mockRejectedValue(new Error('Database connection failed'))
      };

      const result = await orchestrator.executeMigration();

      expect(result.success).toBe(false);
      expect(result.errors[0]).toContain('Database connection failed');
    });

    it('should handle user cancellation', async () => {
      // Mock AWS and DB success but user cancellation
      mockInquirer.prompt
        .mockResolvedValueOnce({ sourceWorkspace: mockSourceOrg })
        .mockResolvedValueOnce({ targetWorkspace: mockTargetOrg })
        .mockResolvedValueOnce({ options: [] })
        .mockResolvedValueOnce({ confirmed: false });

      const result = await orchestrator.executeMigration();

      expect(result.success).toBe(false);
      expect(result.errors).toContain('Migration cancelled by user');
    });

    it('should handle S3 migration errors gracefully', async () => {
      // Mock successful setup but S3 migration failure
      mockInquirer.prompt
        .mockResolvedValueOnce({ sourceWorkspace: mockSourceOrg })
        .mockResolvedValueOnce({ targetWorkspace: mockTargetOrg })
        .mockResolvedValueOnce({ options: [] })
        .mockResolvedValueOnce({ confirmed: true });

      // Mock S3 migration with errors
      const mockS3Migration = {
        migrateS3Data: jest.fn().mockResolvedValue({
          filesTransferred: 5,
          totalSize: 5120,
          errors: ['Failed to copy file1.jpg', 'Failed to copy file2.jpg']
        })
      };

      const result = await orchestrator.executeMigration();

      // Should complete but with errors
      expect(result.s3FilesTransferred).toBeGreaterThan(0);
      expect(result.errors.length).toBeGreaterThan(0);
    });

    it('should handle database migration rollback', async () => {
      // Mock successful S3 but database failure
      mockInquirer.prompt
        .mockResolvedValueOnce({ sourceWorkspace: mockSourceOrg })
        .mockResolvedValueOnce({ targetWorkspace: mockTargetOrg })
        .mockResolvedValueOnce({ options: [] })
        .mockResolvedValueOnce({ confirmed: true });

      // Mock database transaction failure
      const mockDb = {
        connect: jest.fn().mockResolvedValue(undefined),
        getOrganisations: jest.fn().mockResolvedValue([mockSourceOrg, mockTargetOrg]),
        close: jest.fn().mockResolvedValue(undefined),
        transaction: jest.fn().mockRejectedValue(new Error('Database transaction failed'))
      };

      const result = await orchestrator.executeMigration();

      expect(result.success).toBe(false);
      expect(result.errors[0]).toContain('Database transaction failed');
    });

    it('should validate migration results correctly', async () => {
      // Mock successful migration with validation
      mockInquirer.prompt
        .mockResolvedValueOnce({ sourceWorkspace: mockSourceOrg })
        .mockResolvedValueOnce({ targetWorkspace: mockTargetOrg })
        .mockResolvedValueOnce({ options: [] })
        .mockResolvedValueOnce({ confirmed: true });

      // Mock successful migrations
      const mockS3Migration = {
        migrateS3Data: jest.fn().mockResolvedValue({
          filesTransferred: 10,
          totalSize: 10240,
          errors: []
        }),
        validateS3Migration: jest.fn().mockResolvedValue({
          valid: true,
          actualFiles: 10,
          errors: []
        })
      };

      const mockDbMigration = {
        migrateDatabaseRecords: jest.fn().mockResolvedValue({
          recordsUpdated: 50,
          tablesProcessed: ['Assets', 'Videos'],
          errors: []
        }),
        validateDatabaseMigration: jest.fn().mockResolvedValue({
          valid: true,
          actualRecords: 50,
          errors: []
        })
      };

      const result = await orchestrator.executeMigration();

      expect(result.success).toBe(true);
      expect(result.s3FilesTransferred).toBe(10);
      expect(result.databaseRecordsUpdated).toBe(50);
      expect(result.errors).toHaveLength(0);
    });
  });

  describe('error handling', () => {
    it('should handle unexpected errors gracefully', async () => {
      // Mock unexpected error during execution
      const mockError = new Error('Unexpected system error');
      
      // Mock method that throws unexpected error
      jest.spyOn(orchestrator as any, 'cli').mockImplementation(() => {
        throw mockError;
      });

      const result = await orchestrator.executeMigration();

      expect(result.success).toBe(false);
      expect(result.errors[0]).toContain('Unexpected system error');
    });

    it('should cleanup resources on error', async () => {
      // Mock error during migration
      const mockDb = {
        connect: jest.fn().mockResolvedValue(undefined),
        close: jest.fn().mockResolvedValue(undefined)
      };

      // Simulate error after connection
      mockInquirer.prompt.mockRejectedValue(new Error('User input error'));

      const result = await orchestrator.executeMigration();

      // Should still attempt cleanup
      expect(result.success).toBe(false);
    });
  });
});
