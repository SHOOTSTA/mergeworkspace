import { S3Service } from '../../src/aws/s3Client';

describe('S3Service', () => {
  let s3Service: S3Service;

  beforeEach(() => {
    s3Service = new S3Service();
  });

  describe('validateCredentials', () => {
    it('should validate AWS credentials successfully', async () => {
      const mockSend = jest.fn().mockResolvedValue({});
      
      jest.doMock('@aws-sdk/client-s3', () => ({
        S3Client: jest.fn().mockImplementation(() => ({
          send: mockSend
        })),
        ListObjectsV2Command: jest.fn()
      }));

      const result = await s3Service.validateCredentials();
      expect(result).toBe(true);
    });

    it('should handle credential validation failures', async () => {
      const mockSend = jest.fn().mockRejectedValue(new Error('Access denied'));
      
      jest.doMock('@aws-sdk/client-s3', () => ({
        S3Client: jest.fn().mockImplementation(() => ({
          send: mockSend
        })),
        ListObjectsV2Command: jest.fn()
      }));

      const result = await s3Service.validateCredentials();
      expect(result).toBe(false);
    });
  });

  describe('getBucketForRegion', () => {
    it('should return correct bucket for each region', () => {
      expect(s3Service.getBucketForRegion('AU')).toBe('hubdatastore-shootsta-sydney-defaultp');
      expect(s3Service.getBucketForRegion('ASIA')).toBe('hubdatastore-shootsta-singapore-defaultp');
      expect(s3Service.getBucketForRegion('US')).toBe('hubdatastore-shootsta-oregon-defaultp');
      expect(s3Service.getBucketForRegion('UK')).toBe('hubdatastore-shootsta-london-defaultp');
    });
  });

  describe('getClientForRegion', () => {
    it('should return S3 client for valid region', () => {
      const client = s3Service.getClientForRegion('AU');
      expect(client).toBeDefined();
    });

    it('should throw error for invalid region', () => {
      expect(() => {
        s3Service.getClientForRegion('INVALID' as any);
      }).toThrow('S3 client not found for region: INVALID');
    });
  });

  describe('listAssetFiles', () => {
    it('should list asset files for organisation', async () => {
      const mockSend = jest.fn().mockResolvedValue({
        Contents: [
          { Key: 'organisation/org1/asset/asset1/file1.jpg' },
          { Key: 'organisation/org1/asset/asset1/file2.jpg' }
        ]
      });

      jest.doMock('@aws-sdk/client-s3', () => ({
        S3Client: jest.fn().mockImplementation(() => ({
          send: mockSend
        })),
        ListObjectsV2Command: jest.fn()
      }));

      const files = await s3Service.listAssetFiles('AU', 'org1');
      expect(Array.isArray(files)).toBe(true);
    });

    it('should handle pagination correctly', async () => {
      const mockSend = jest.fn()
        .mockResolvedValueOnce({
          Contents: [{ Key: 'file1.jpg' }],
          NextContinuationToken: 'token1'
        })
        .mockResolvedValueOnce({
          Contents: [{ Key: 'file2.jpg' }]
        });

      const files = await s3Service.listAssetFiles('AU', 'org1');
      expect(mockSend).toHaveBeenCalledTimes(2);
    });
  });

  describe('copyObject', () => {
    it('should copy object successfully', async () => {
      const mockSend = jest.fn().mockResolvedValue({});

      await s3Service.copyObject('AU', 'source/key', 'target/key');
      expect(mockSend).toHaveBeenCalled();
    });
  });

  describe('objectExists', () => {
    it('should return true for existing object', async () => {
      const mockSend = jest.fn().mockResolvedValue({});

      const exists = await s3Service.objectExists('AU', 'existing/key');
      expect(exists).toBe(true);
    });

    it('should return false for non-existing object', async () => {
      const mockSend = jest.fn().mockRejectedValue({ name: 'NotFound' });

      const exists = await s3Service.objectExists('AU', 'non-existing/key');
      expect(exists).toBe(false);
    });

    it('should throw error for other failures', async () => {
      const mockSend = jest.fn().mockRejectedValue(new Error('Access denied'));

      await expect(
        s3Service.objectExists('AU', 'some/key')
      ).rejects.toThrow('Access denied');
    });
  });

  describe('getObjectSize', () => {
    it('should return object size', async () => {
      const mockSend = jest.fn().mockResolvedValue({ ContentLength: 1024 });

      const size = await s3Service.getObjectSize('AU', 'some/key');
      expect(size).toBe(1024);
    });

    it('should return 0 for objects without size', async () => {
      const mockSend = jest.fn().mockResolvedValue({});

      const size = await s3Service.getObjectSize('AU', 'some/key');
      expect(size).toBe(0);
    });
  });

  describe('generateAssetPath', () => {
    it('should generate correct asset path without filename', () => {
      const path = s3Service.generateAssetPath('org1', 'asset1');
      expect(path).toBe('organisation/org1/asset/asset1');
    });

    it('should generate correct asset path with filename', () => {
      const path = s3Service.generateAssetPath('org1', 'asset1', 'file.jpg');
      expect(path).toBe('organisation/org1/asset/asset1/file.jpg');
    });
  });
});
