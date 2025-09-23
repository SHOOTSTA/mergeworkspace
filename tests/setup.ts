import dotenv from 'dotenv';

// Load test environment variables
dotenv.config({ path: '.env.test' });

// Mock AWS SDK to prevent actual AWS calls during tests
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: jest.fn().mockImplementation(() => ({
    send: jest.fn()
  })),
  ListObjectsV2Command: jest.fn(),
  CopyObjectCommand: jest.fn(),
  HeadObjectCommand: jest.fn()
}));

// Mock mysql2 to prevent actual database connections during tests
jest.mock('mysql2/promise', () => ({
  createPool: jest.fn().mockReturnValue({
    getConnection: jest.fn().mockResolvedValue({
      ping: jest.fn().mockResolvedValue(undefined),
      release: jest.fn(),
      beginTransaction: jest.fn().mockResolvedValue(undefined),
      commit: jest.fn().mockResolvedValue(undefined),
      rollback: jest.fn().mockResolvedValue(undefined),
      execute: jest.fn().mockResolvedValue([[], {}])
    }),
    execute: jest.fn().mockResolvedValue([[], {}]),
    end: jest.fn().mockResolvedValue(undefined)
  })
}));

// Mock child_process for VPN script execution
jest.mock('child_process', () => ({
  exec: jest.fn((command, callback) => {
    // Mock successful VPN connection for any command
    callback(null, { stdout: `VPN connected for: ${command}`, stderr: '' });
  })
}));

// Set test environment variables
process.env.NODE_ENV = 'test';
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '9005';
process.env.DB_USER = 'test_user';
process.env.DB_PASSWORD = 'test_password';
process.env.DB_NAME = 'test_hub';
process.env.LOG_LEVEL = 'error'; // Reduce log noise during tests
