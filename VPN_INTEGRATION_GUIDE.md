# VPN Integration Guide

The Shootsta Workspace Merger now includes integrated VPN functionality, allowing you to establish secure tunnels to AWS resources directly from within the tool. This is especially useful when running the migration from EC2 instances.

## Features

### 🔗 Integrated VPN Management
- **Automatic tunnel establishment** to RDS and Redis
- **Uses existing AWS credentials** (environment variables, profiles, IAM roles)
- **Health monitoring** of tunnel connections
- **Graceful cleanup** on exit or interruption
- **Customizable settings** for ports, endpoints, and SSH configuration

### 🚀 EC2 Optimization
- **No manual VPN setup** required on EC2 instances
- **Uses same AWS credentials** as the migration tool
- **SSM-based connections** (no direct SSH access needed)
- **Connection monitoring** and automatic reconnection

## Usage Examples

### 1. Interactive VPN Setup (Recommended)

```bash
# Start migration with interactive VPN setup
npm run migrate

# The tool will prompt for:
# - VPN connection setup (yes/no)
# - RDS endpoint preference (read-only vs write)
# - Custom settings (optional)
# AWS credentials are automatically used from your environment
```

### 2. Command Line VPN Management

```bash
# Interactive VPN management menu
node dist/index.js vpn

# Use write endpoint instead of read-only
node dist/index.js vpn --write-endpoint
```

### 3. EC2 Instance Usage

```bash
# Ensure AWS credentials are configured (via IAM role, environment variables, or AWS CLI)
# Then simply run:
./shootsta-merge vpn

# Or directly start migration (VPN setup will be offered)
./shootsta-merge migrate
```

## Configuration

### Default Settings
- **Instance Name**: `production-ssm-instance`
- **SSH User**: `ec2-user`
- **Private Key Path**: `ssh-keys/shootsta_vpn_key`
- **RDS Local Port**: `9005`
- **Redis Local Port**: `9006`

### Custom Configuration
The tool allows customization of all VPN settings through interactive prompts:

```
⚙️  VPN Configuration
VPN will use your existing AWS credentials (environment variables, profiles, or IAM roles)
? Use RDS write endpoint? (default: read-only) No
? Customize VPN settings? (ports, paths, etc.) Yes

⚙️  Custom VPN Settings
? SSM Instance Name: production-ssm-instance
? SSH User: ec2-user
? Private Key Path: ssh-keys/shootsta_vpn_key
? RDS Local Port: 9005
? Redis Local Port: 9006
```

## Connection Details

### RDS Endpoints
- **Read-Only** (default): `infra-mysql-aurora-defaultp-dbcluster-1lduwwefl41q2.cluster-ro-cpodsdrp9imh.ap-southeast-2.rds.amazonaws.com`
- **Write** (with -w flag): `infra-mysql-aurora-defaultp-dbcluster-1lduwwefl41q2.cluster-cpodsdrp9imh.ap-southeast-2.rds.amazonaws.com`

### Redis Endpoint
- **Host**: `inr1cn2c23jys9zi.ydng61.ng.0001.apse2.cache.amazonaws.com`
- **Port**: `6379`

## VPN Status and Monitoring

### Check Connection Status
```bash
node dist/index.js vpn
# Select "📊 Show VPN Status"
```

### Example Status Output
```
📊 VPN Connection Status
──────────────────────────────
✅ VPN Status: Connected
🟢 RDS: 127.0.0.1:9005 → infra-mysql-aurora-defaultp-dbcluster-1lduwwefl41q2.cluster-ro-cpodsdrp9imh.ap-southeast-2.rds.amazonaws.com:3306 (PID: 12345)
🟢 Redis: 127.0.0.1:9006 → inr1cn2c23jys9zi.ydng61.ng.0001.apse2.cache.amazonaws.com:6379 (PID: 12346)

🏥 Health Check:
RDS: ✅ Healthy
Redis: ✅ Healthy
```

## Integration with Migration

### Automatic Database Configuration
When VPN is established, the migration tool automatically:
- **Updates database connection** to use `127.0.0.1:9005`
- **Validates tunnel health** before starting migration
- **Maintains connection** throughout the migration process
- **Provides connection status** in logs

### Migration Flow with VPN
1. **Welcome & Security Notices**
2. **AWS Credentials Validation** (required for VPN)
3. **VPN Setup Prompt** (optional, uses validated credentials)
4. **Database Connection** (via VPN if established)
5. **Workspace Selection**
6. **Migration Execution**
7. **Automatic Cleanup** on completion

## Error Handling

### Connection Failures
- **Automatic retry** for transient connection issues
- **Graceful fallback** to non-VPN mode if setup fails
- **Clear error messages** with troubleshooting guidance
- **Cleanup on failure** to prevent orphaned processes

### Common Issues and Solutions

#### SSH Key Not Found
```
Error: Private key not found: ssh-keys/shootsta_vpn_key
```
**Solution**: Ensure the SSH key exists in the specified path or customize the path in settings.

#### Instance Not Found
```
Error: No instance found with name: production-ssm-instance
```
**Solution**: Verify the instance name and ensure your AWS credentials have EC2 describe permissions.

#### Port Already in Use
```
Error: RDS tunnel failed to start
```
**Solution**: Check if ports 9005/9006 are already in use, or customize the port numbers.

## Security Considerations

### Credential Handling
- **Uses existing AWS credentials** - no separate credential input required
- **Supports all AWS credential methods** (environment variables, profiles, IAM roles)
- **No credential duplication** - same credentials used for migration and VPN
- **Automatic credential validation** before VPN setup

### Network Security
- **SSM-based connections** - no direct SSH access required
- **Encrypted tunnels** via SSH
- **Local-only binding** - tunnels only accessible from localhost
- **Process isolation** - each tunnel runs in separate process

## Cleanup and Disconnection

### Automatic Cleanup
- **Process exit handlers** ensure tunnels are terminated
- **Signal handling** for graceful shutdown (Ctrl+C)
- **Connection monitoring** detects and handles tunnel failures

### Manual Disconnection
```bash
node dist/index.js vpn
# Select "🔌 Disconnect VPN"
```

## Best Practices

### For EC2 Usage
1. **Use IAM roles** when possible instead of access keys
2. **Verify SSH key permissions** (`chmod 600 ssh-keys/shootsta_vpn_key`)
3. **Test VPN connection** before running large migrations
4. **Monitor system resources** during migration

### For Local Development
1. **Use temporary credentials** with session tokens
2. **Rotate credentials regularly**
3. **Test with dry-run mode** first
4. **Keep VPN connection active** throughout migration

## Troubleshooting

### Debug Mode
Set environment variable for detailed logging:
```bash
export DEBUG=1
node dist/index.js vpn
```

### Connection Testing
Test individual components:
```bash
# Test RDS connection
mysql -h 127.0.0.1 -P 9005 -u root -p

# Test Redis connection
redis-cli -h 127.0.0.1 -p 9006 ping
```

### Log Files
Check application logs for detailed error information:
- VPN connection attempts
- Tunnel establishment
- Health check results
- Cleanup operations

This integrated VPN functionality eliminates the need for separate VPN setup scripts and provides a seamless experience for running migrations from any environment.
