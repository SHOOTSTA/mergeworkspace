# Shootsta Workspace Merger

A comprehensive CLI tool for merging Shootsta workspaces, designed for senior engineers with direct AWS access. This tool safely migrates S3 assets and database records from one workspace to another with full transactional safety and rollback capabilities.

## 🚨 Security Notice

**CRITICAL**: This tool contains NO hardcoded AWS credentials. It uses AWS credential chains (profiles, environment variables, IAM roles) for secure authentication. Never commit hardcoded credentials to this repository.

## 🎯 Purpose

This internal tool merges one Shootsta workspace into another by:
- Migrating S3 asset files between region-specific buckets
- Updating database records across all relevant tables
- Maintaining data integrity with transactional operations
- Providing comprehensive audit logging and validation

## 📋 Prerequisites

### Required Access
- Senior engineer with production AWS access
- VPN connection to production database (`~/shootsta/hub3infra/shootsta_vpn/prod-vpn-connection.sh -w`)
- AWS credentials configured (profiles, environment variables, or IAM roles)

### System Requirements
- Node.js 18.0.0 or higher
- TypeScript 5.2.2 or higher
- MySQL client access to production database

### Database Connection
- **Host**: `127.0.0.1:9005` (via VPN)
- **Database**: MySQL 8, schema `hub`
- **Authentication**: Configured in environment variables

## 🚀 Installation

1. **Clone and install dependencies:**
   ```bash
   git clone <repository-url>
   cd shootsta-workspace-merger
   npm install
   ```

2. **Configure environment:**
   ```bash
   cp .env.example .env
   # Edit .env with your configuration
   ```

3. **Build the application:**
   ```bash
   npm run build
   ```

4. **Install globally (optional):**
   ```bash
   npm link
   ```

## ⚙️ Configuration

### Environment Variables (.env)

```bash
# AWS Configuration - Use profiles instead of hardcoded credentials
# AWS_PROFILE=shootsta-production
# AWS_REGION=ap-southeast-2

# Database Configuration
DB_HOST=127.0.0.1
DB_PORT=9005
DB_USER=user
DB_PASSWORD=password
DB_NAME=hub

# VPN Configuration
VPN_SCRIPT_PATH=~/shootsta/hub3infra/shootsta_vpn/prod-vpn-connection.sh

# Migration Settings
DRY_RUN=false
BATCH_SIZE=100
S3_PARALLEL_TRANSFERS=5
LOG_LEVEL=info
```

### AWS Credentials Setup

**Recommended approaches (in order of preference):**

1. **AWS Profiles** (Recommended):
   ```bash
   aws configure --profile shootsta-production
   export AWS_PROFILE=shootsta-production
   ```

2. **Environment Variables**:
   ```bash
   export AWS_ACCESS_KEY_ID=your_access_key
   export AWS_SECRET_ACCESS_KEY=your_secret_key
   export AWS_REGION=ap-southeast-2
   ```

3. **IAM Roles** (for EC2/ECS environments):
   - Automatically detected by AWS SDK

## 🔧 Usage

### Validate Setup
Before running migrations, validate your configuration:

```bash
shootsta-merge validate-setup
```

This checks:
- Environment variables configuration
- AWS credentials validity
- Database connectivity
- VPN connection status

### Interactive Migration
Start the interactive migration process:

```bash
shootsta-merge migrate
```

The tool will guide you through:
1. **Workspace Selection**: Choose source and target workspaces
2. **Migration Options**: Configure dry-run, batch sizes, parallel transfers
3. **Pre-flight Checklist**: Verify prerequisites and safety measures
4. **Confirmation**: Final confirmation before execution
5. **Migration Execution**: Two-phase migration with progress tracking
6. **Validation**: Post-migration verification and reporting

### Command Line Options

```bash
# Run in dry-run mode (preview only)
shootsta-merge migrate --dry-run

# Custom batch size for database operations
shootsta-merge migrate --batch-size 50

# Custom parallel S3 transfers
shootsta-merge migrate --parallel 10

# Combined options
shootsta-merge migrate --dry-run --batch-size 200 --parallel 8
```

### Additional Commands

```bash
# Display tool information and guidelines
shootsta-merge info

# Show help
shootsta-merge --help
```

## 🔄 Migration Process

### Phase 1: S3 Data Migration
- **Independent Operation**: Can run separately from database migration
- **Region-Aware**: Automatically detects source/target regions
- **Parallel Processing**: Configurable concurrent transfers
- **Progress Tracking**: Real-time progress with file counts and transfer rates
- **Verification**: Post-transfer validation of all copied objects

**S3 Bucket Mapping:**
- `AU` → `hubdatastore-shootsta-sydney-defaultp`
- `ASIA` → `hubdatastore-shootsta-singapore-defaultp`
- `US` → `hubdatastore-shootsta-oregon-defaultp`
- `UK` → `hubdatastore-shootsta-london-defaultp`

### Phase 2: Database Migration
- **Transactional**: All operations within a single database transaction
- **Rollback Safety**: Automatic rollback on any error
- **Batch Processing**: Configurable batch sizes for large datasets
- **Progress Tracking**: Table-by-table progress reporting

**Tables Updated:**
- `Assets`
- `AssetFiles` (with S3 data clearing)
- `VideoProjects`
- `Videos`
- `OrganisationMemberships`
- `ResourceRoleAssignments` (both organisationId and resourceOrganisationId)
- `Scripts`
- `Notifications`
- `Storyboards`

**Note**: The source `Organisations` record is intentionally left orphaned for manual cleanup.

## 🛡️ Safety Features

### Dry Run Mode
- **Preview Changes**: See exactly what would be migrated
- **No Modifications**: Zero impact on production data
- **Detailed Analysis**: Comprehensive reporting of planned operations
- **Always Recommended**: Run dry-run before live migration

### Transactional Safety
- **Database Transactions**: All database changes in single transaction
- **Automatic Rollback**: Any error triggers complete rollback
- **Connection Recovery**: Automatic VPN reconnection on database disconnection
- **Validation Checks**: Pre and post-migration validation

### Comprehensive Logging
- **Audit Trail**: Complete audit log of all operations
- **Error Tracking**: Detailed error logging with context
- **Performance Metrics**: Timing and throughput measurements
- **Structured Logging**: JSON format for easy parsing and analysis

### Pre-Migration Checklist
Interactive checklist ensures:
- VPN connection is active
- AWS credentials are properly configured
- Database backup is recent
- Workspace selection is verified
- Senior engineer approval obtained

## 📊 Monitoring and Validation

### Progress Tracking
- Real-time progress bars for both S3 and database operations
- File count and data transfer metrics
- Estimated time remaining
- Current operation status

### Post-Migration Validation
- S3 object count verification
- Database record count validation
- Cross-reference checks between phases
- Detailed validation reporting

### Logging Locations
- **Application Log**: `./logs/migration.log`
- **Error Log**: `./logs/error.log`
- **Audit Log**: `./logs/audit.log` (JSON format)

## 🚨 Error Handling

### Connection Issues
- **Database Disconnection**: Automatic VPN script re-execution
- **AWS Throttling**: Exponential backoff and retry logic
- **Network Timeouts**: Configurable timeout and retry settings

### Migration Failures
- **S3 Errors**: Individual file error tracking with continuation
- **Database Errors**: Complete transaction rollback
- **Partial Failures**: Detailed error reporting with recovery guidance

### Recovery Procedures
1. **Review Error Logs**: Check `./logs/error.log` for detailed error information
2. **Validate Environment**: Re-run `shootsta-merge validate-setup`
3. **Check VPN Connection**: Ensure production database access
4. **Retry Migration**: Address issues and re-run with same parameters

## 🧪 Testing

### Run Tests
```bash
# Run all tests
npm test

# Run tests with coverage
npm run test -- --coverage

# Run specific test file
npm test -- database/connection.test.ts
```

### Test Structure
- **Unit Tests**: Individual component testing
- **Integration Tests**: End-to-end workflow testing
- **Mock Services**: AWS and database mocking for safe testing
- **Coverage Reports**: Comprehensive code coverage analysis

## 🔍 Troubleshooting

### Common Issues

**AWS Credentials Invalid**
```bash
# Check AWS configuration
aws sts get-caller-identity

# Configure credentials
aws configure --profile shootsta-production
```

**Database Connection Failed**
```bash
# Check VPN connection
~/shootsta/hub3infra/shootsta_vpn/prod-vpn-connection.sh -w

# Test database connectivity
mysql -h 127.0.0.1 -P 9005 -u root -p hub
```

**Migration Stuck/Slow**
- Reduce batch size: `--batch-size 50`
- Reduce parallel transfers: `--parallel 3`
- Check network connectivity and VPN stability

**Cross-Region Migration Issues**
- Currently limited support for cross-region S3 migrations
- Contact engineering team for cross-region requirements

### Debug Mode
Enable detailed logging:
```bash
LOG_LEVEL=debug shootsta-merge migrate
```

## 📚 Development

### Project Structure
```
src/
├── aws/           # AWS S3 integration
├── database/      # Database connection and operations
├── migration/     # Migration engines and orchestration
├── cli/           # Command-line interface
├── utils/         # Logging and utilities
└── types/         # TypeScript type definitions
```

### Contributing
1. Follow existing code style and patterns
2. Add comprehensive tests for new features
3. Update documentation for any changes
4. Ensure no hardcoded credentials in code
5. Test thoroughly with dry-run mode

## ⚠️ Important Warnings

- **Irreversible Operation**: This migration cannot be easily undone
- **Production Impact**: Always run dry-run first in production
- **Backup Required**: Ensure recent database backup before migration
- **Senior Approval**: Obtain proper approval before executing
- **Source Cleanup**: Source organisation record requires manual cleanup
- **Cross-Region**: Limited support for cross-region migrations

## 📞 Support

For issues or questions:
1. Check logs in `./logs/` directory
2. Review this documentation thoroughly
3. Contact Shootsta Engineering team
4. Escalate to senior engineers for production issues

---

**Remember**: This is a powerful tool that makes irreversible changes to production data. Always exercise extreme caution and follow all safety procedures.
