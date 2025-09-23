export interface Organisation {
  organisationId: string;
  name: string;
  contentRegion: 'AU' | 'ASIA' | 'US' | 'UK';
}

export interface Asset {
  assetId: string;
  organisationId: string;
}

export interface AssetFile {
  assetFileId: string;
  assetId: string;
  s3Data: string | null;
  s3DataExpiresAt: Date | null;
}

export interface VideoProject {
  videoProjectId: string;
  organisationId: string;
}

export interface Video {
  videoId: string;
  organisationId: string;
}

export interface OrganisationMembership {
  membershipId: string;
  organisationId: string;
}

export interface ResourceRoleAssignment {
  resourceRoleAssignmentId: string;
  resourceOrganisationId: string;
  organisationId: string;
}

export interface Script {
  scriptId: string;
  organisationId: string;
}

export interface Notification {
  notificationId: string;
  organisationId: string;
}

export interface Storyboard {
  storyboardId: string;
  organisationId: string;
}

export interface MigrationConfig {
  sourceOrganisationId: string;
  targetOrganisationId: string;
  dryRun: boolean;
  quickScan: boolean; // Skip target validation for fast initial assessment
  batchSize: number;
  s3ParallelTransfers: number;
}

export interface MigrationProgress {
  phase: 'S3' | 'DATABASE';
  current: number;
  total: number;
  message: string;
}

export interface S3BucketMapping {
  AU: string;
  ASIA: string;
  US: string;
  UK: string;
}

export interface DatabaseTables {
  Assets: string;
  AssetFiles: string;
  VideoProjects: string;
  Videos: string;
  OrganisationMemberships: string;
  ResourceRoleAssignments: string;
  Scripts: string;
  Notifications: string;
  Storyboards: string;
}

export interface MigrationResult {
  success: boolean;
  s3FilesTransferred: number;
  databaseRecordsUpdated: number;
  errors: string[];
  duration: number;
}
