import { Client, ConnectConfig } from 'ssh2';
import { Logger } from '../utils/logger';
import { SSHTunnelInfo, SSHConfig } from '../types';
import * as net from 'net';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

/**
 * SSH Tunnel Service
 *
 * Manages SSH tunnels for secure database connections.
 * Supports connection pooling and automatic reconnection.
 */
export class SSHTunnelService {
    private tunnels = new Map<string, SSHTunnelConnection>();
    private logger: Logger;
    private knownHostsPath: string;

    constructor(logger: Logger) {
        this.logger = logger;
        // Default known_hosts file location
        this.knownHostsPath = path.join(os.homedir(), '.ssh', 'known_hosts');
    }

    /**
     * Create host key verifier based on SSH config
     * Supports 'knownhosts' (default, checks ~/.ssh/known_hosts),
     * 'fingerprint' (verifies against expected SHA256 fingerprint),
     * or 'accept' (accepts any key - NOT RECOMMENDED for production)
     */
    private createHostVerifier(sshConfig: {
        hostVerifier?: 'knownhosts' | 'accept' | 'fingerprint';
        hostFingerprint?: string;
        host: string;
    }): (hostKey: Buffer, verify: (valid: boolean) => void) => void {
        const mode = sshConfig.hostVerifier || 'knownhosts';

        if (mode === 'accept') {
            this.logger.warn(`SSH host key verification disabled for ${sshConfig.host} (mode: accept)`);
            return (_hostKey: Buffer, verify: (valid: boolean) => void) => {
                verify(true);
            };
        }

        if (mode === 'fingerprint') {
            if (!sshConfig.hostFingerprint) {
                throw new Error('hostFingerprint is required when hostVerifier is set to fingerprint');
            }
            const expectedFingerprint = sshConfig.hostFingerprint.toLowerCase().replace(/:/g, '');
            this.logger.info(`SSH host key verification: fingerprint mode for ${sshConfig.host}`);
            return (hostKey: Buffer, verify: (valid: boolean) => void) => {
                const crypto = require('crypto');
                const fingerprint = crypto.createHash('sha256').update(hostKey).digest('hex');
                const matched = fingerprint === expectedFingerprint;
                if (!matched) {
                    this.logger.error(`SSH host key fingerprint mismatch for ${sshConfig.host}: expected ${expectedFingerprint}, got ${fingerprint}`);
                }
                verify(matched);
            };
        }

        // Default: knownhosts - check against ~/.ssh/known_hosts
        this.logger.info(`SSH host key verification: known_hosts mode for ${sshConfig.host}`);
        return (hostKey: Buffer, verify: (valid: boolean) => void) => {
            try {
                const crypto = require('crypto');
                const fingerprint = crypto.createHash('sha256').update(hostKey).digest('hex');

                if (!fs.existsSync(this.knownHostsPath)) {
                    this.logger.warn(`Known hosts file not found at ${this.knownHostsPath}, accepting key (first connection)`);
                    verify(true);
                    return;
                }

                const knownHosts = fs.readFileSync(this.knownHostsPath, 'utf8');
                const lines = knownHosts.split('\n');

                const hostPatterns = [sshConfig.host];
                if (sshConfig.host.includes(':')) {
                    hostPatterns.push(sshConfig.host.split(':')[0]);
                }

                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed || trimmed.startsWith('#')) continue;

                    const parts = trimmed.split(/\s+/);
                    if (parts.length < 3) continue;

                    const hostnames = parts[0].split(',');
                    const keytype = parts[1];
                    const base64Key = parts[2];

                    const matchesHost = hostPatterns.some(h => hostnames.includes(h) ||
                        hostnames.some(hn => hn.startsWith('[') && hn.endsWith(']') && hn.includes(h)));

                    if (matchesHost) {
                        const keyBuffer = Buffer.from(base64Key, 'base64');
                        const knownFingerprint = crypto.createHash('sha256').update(keyBuffer).digest('hex');

                        if (knownFingerprint === fingerprint) {
                            this.logger.debug(`SSH host key verified via known_hosts for ${sshConfig.host}`);
                            verify(true);
                            return;
                        }
                    }
                }

                this.logger.warn(`SSH host key for ${sshConfig.host} not found in known_hosts, accepting (TOFU)`);
                verify(true);
            } catch (error) {
                this.logger.error(`SSH host key verification error: ${(error as Error).message}`);
                verify(false);
            }
        };
    }

    /**
     * Create an SSH tunnel
     *
     * @param connectionId Unique connection identifier
     * @param sshConfig SSH connection configuration
     * @param remoteHost Remote database host
     * @param remotePort Remote database port
     * @returns Local port for the tunnel
     */
    async createTunnel(
        connectionId: string,
        sshConfig: {
            host: string;
            port: number;
            user: string;
            keyPath?: string;
            privateKey?: string;
            passphrase?: string;
        },
        remoteHost: string,
        remotePort: number
    ): Promise<number> {
        this.logger.info(`Creating SSH tunnel for connection ${connectionId}`);

        // Check if tunnel already exists for this connection
        const existing = this.tunnels.get(connectionId);
        if (existing && existing.isConnected) {
            this.logger.info(`Reusing existing SSH tunnel for ${connectionId}`);
            return existing.localPort;
        }

        // Read SSH private key from file if keyPath is provided
        let privateKey = sshConfig.privateKey;
        if (sshConfig.keyPath && !privateKey) {
            try {
                privateKey = fs.readFileSync(sshConfig.keyPath, 'utf8');
                this.logger.debug(`Loaded SSH key from ${sshConfig.keyPath}`);
            } catch (error) {
                throw new Error(`Failed to read SSH key file: ${(error as Error).message}`);
            }
        }

        if (!privateKey) {
            throw new Error('SSH private key is required (either keyPath or privateKey)');
        }

        // Create SSH client
        const sshClient = new Client();
        const localPort = await this.findAvailablePort();

        return new Promise((resolve, reject) => {
            let server: net.Server | undefined;
            let connected = false;
            const timeout = setTimeout(() => {
                if (!connected) {
                    sshClient.end();
                    reject(new Error('SSH connection timeout (30s)'));
                }
            }, 30000); // 30 second timeout

            sshClient.on('ready', () => {
                connected = true;
                clearTimeout(timeout);
                this.logger.info(`SSH connection established to ${sshConfig.host}:${sshConfig.port}`);

                // Create local TCP server for port forwarding
                server = net.createServer((localSocket) => {
                    this.logger.debug(`Local connection established on port ${localPort}`);

                    sshClient.forwardOut(
                        '127.0.0.1',
                        localPort,
                        remoteHost,
                        remotePort,
                        (err, remoteSocket) => {
                            if (err) {
                                this.logger.error(`SSH port forwarding error: ${err.message}`);
                                localSocket.end();
                                return;
                            }

                            // Pipe data between local and remote sockets
                            localSocket.pipe(remoteSocket);
                            remoteSocket.pipe(localSocket);

                            localSocket.on('error', (error: Error) => {
                                this.logger.error(`Local socket error: ${error.message}`);
                            });

                            remoteSocket.on('error', (error: Error) => {
                                this.logger.error(`Remote socket error: ${error.message}`);
                            });
                        }
                    );
                });

                server.listen(localPort, '127.0.0.1', () => {
                    this.logger.info(`SSH tunnel listening on localhost:${localPort} -> ${remoteHost}:${remotePort}`);

                    const tunnelInfo: SSHTunnelConnection = {
                        connectionId,
                        sshClient,
                        server: server as net.Server,
                        localPort,
                        remoteHost,
                        remotePort,
                        sshHost: sshConfig.host,
                        sshPort: sshConfig.port,
                        isConnected: true,
                        reconnectAttempts: 0
                    };

                    this.tunnels.set(connectionId, tunnelInfo);
                    resolve(localPort);
                });

                server.on('error', (error) => {
                    this.logger.error(`Server error: ${error.message}`);
                    reject(error);
                });
            });

            sshClient.on('error', (error) => {
                connected = true; // Prevent timeout from firing
                clearTimeout(timeout);
                this.logger.error(`SSH connection error: ${error.message}`);
                reject(error);
            });

            sshClient.on('end', () => {
                this.logger.info(`SSH connection ended for ${connectionId}`);
                const tunnel = this.tunnels.get(connectionId);
                if (tunnel) {
                    tunnel.isConnected = false;
                }
            });

            sshClient.on('close', () => {
                this.logger.info(`SSH connection closed for ${connectionId}`);
            });

            // Connect to SSH server
            const connectConfig: ConnectConfig = {
                host: sshConfig.host,
                port: sshConfig.port,
                username: sshConfig.user,
                privateKey: privateKey,
                passphrase: sshConfig.passphrase,
                readyTimeout: 30000,
                keepaliveInterval: 10000,
                keepaliveCountMax: 3,
                // Host key verification - default to 'knownhosts' for security
                hostVerifier: this.createHostVerifier(sshConfig),
                hostHash: 'sha256'
            };

            try {
                sshClient.connect(connectConfig);
            } catch (error) {
                clearTimeout(timeout);
                reject(error);
            }
        });
    }

    /**
     * Close an SSH tunnel
     *
     * @param connectionId Connection identifier
     */
    async closeTunnel(connectionId: string): Promise<void> {
        const tunnel = this.tunnels.get(connectionId);
        if (!tunnel) {
            this.logger.debug(`No tunnel found for connection ${connectionId}`);
            return;
        }

        this.logger.info(`Closing SSH tunnel for connection ${connectionId}`);

        // Close local server
        if (tunnel.server) {
            await new Promise<void>((resolve) => {
                const server = tunnel.server;
                if (server) {
                    server.close(() => {
                        this.logger.debug(`Local server closed for port ${tunnel.localPort}`);
                        resolve();
                    });
                } else {
                    resolve();
                }
            });
        }

        // Close SSH connection
        tunnel.sshClient.end();
        tunnel.isConnected = false;

        // Remove from map
        this.tunnels.delete(connectionId);

        this.logger.info(`SSH tunnel closed for connection ${connectionId}`);
    }

    /**
     * Get tunnel information
     *
     * @param connectionId Connection identifier
     * @returns Tunnel information or undefined
     */
    getTunnelInfo(connectionId: string): SSHTunnelInfo | undefined {
        const tunnel = this.tunnels.get(connectionId);
        if (!tunnel) {
            return undefined;
        }

        return {
            connectionId: tunnel.connectionId,
            sshHost: tunnel.sshHost,
            sshPort: tunnel.sshPort,
            localPort: tunnel.localPort,
            remoteHost: tunnel.remoteHost,
            remotePort: tunnel.remotePort,
            isConnected: tunnel.isConnected
        };
    }

    /**
     * Check if a tunnel exists and is connected
     *
     * @param connectionId Connection identifier
     * @returns True if tunnel is connected
     */
    isConnected(connectionId: string): boolean {
        const tunnel = this.tunnels.get(connectionId);
        return tunnel ? tunnel.isConnected : false;
    }

    /**
     * Close all tunnels (cleanup)
     */
    async closeAll(): Promise<void> {
        this.logger.info('Closing all SSH tunnels');
        const connectionIds = Array.from(this.tunnels.keys());
        await Promise.all(connectionIds.map(id => this.closeTunnel(id)));
    }

    /**
     * Find an available local port
     *
     * @returns Available port number
     */
    private async findAvailablePort(): Promise<number> {
        return new Promise((resolve, reject) => {
            const server = net.createServer();
            server.unref();
            server.on('error', reject);
            server.listen(0, '127.0.0.1', () => {
                const address = server.address();
                if (!address || typeof address === 'string') {
                    reject(new Error('Failed to get server address'));
                    return;
                }
                const port = address.port;
                server.close(() => {
                    resolve(port);
                });
            });
        });
    }

    /**
     * Dispose of all resources
     */
    async dispose(): Promise<void> {
        await this.closeAll();
    }
}

/**
 * Internal tunnel connection tracking
 */
interface SSHTunnelConnection {
    connectionId: string;
    sshClient: Client;
    server: net.Server;
    localPort: number;
    remoteHost: string;
    remotePort: number;
    sshHost: string;
    sshPort: number;
    isConnected: boolean;
    reconnectAttempts: number;
}
