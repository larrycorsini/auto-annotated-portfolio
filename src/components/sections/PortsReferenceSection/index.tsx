import * as React from 'react';

import Section from '../Section';

type PortEntry = {
    port: string;
    protocol: 'TCP' | 'UDP' | 'TCP/UDP' | 'IP';
    service: string;
    note: string;
    ccna: boolean;
};

const PORTS: PortEntry[] = [
    { port: '20/21', protocol: 'TCP', service: 'FTP', note: 'File transfer — data / control. Plaintext, avoid on untrusted networks.', ccna: true },
    { port: '22', protocol: 'TCP', service: 'SSH / SCP / SFTP', note: 'Secure remote shell and file transfer. The replacement for Telnet.', ccna: true },
    { port: '23', protocol: 'TCP', service: 'Telnet', note: 'Remote terminal, plaintext. Legacy only — SSH does this job now.', ccna: true },
    { port: '25', protocol: 'TCP', service: 'SMTP', note: 'Mail transfer between servers.', ccna: true },
    { port: '49', protocol: 'TCP/UDP', service: 'TACACS+', note: 'Cisco device authentication, authorization, accounting.', ccna: true },
    { port: '53', protocol: 'TCP/UDP', service: 'DNS', note: 'Name resolution. UDP for queries, TCP for zone transfers and large replies.', ccna: true },
    { port: '67/68', protocol: 'UDP', service: 'DHCP', note: 'Address assignment — server 67, client 68.', ccna: true },
    { port: '69', protocol: 'UDP', service: 'TFTP', note: 'Trivial file transfer — IOS images and configs. No authentication.', ccna: true },
    { port: '80', protocol: 'TCP', service: 'HTTP', note: 'Web traffic, unencrypted.', ccna: true },
    { port: '88', protocol: 'TCP/UDP', service: 'Kerberos', note: 'Network authentication (Active Directory).', ccna: false },
    { port: '110', protocol: 'TCP', service: 'POP3', note: 'Mail retrieval. Plaintext unless wrapped in TLS (995).', ccna: true },
    { port: '119', protocol: 'TCP', service: 'NNTP', note: 'Usenet news.', ccna: false },
    { port: '123', protocol: 'UDP', service: 'NTP', note: 'Time sync. Everything from logs to certificates depends on it.', ccna: true },
    { port: '143', protocol: 'TCP', service: 'IMAP', note: 'Mail access, server-side folders. TLS version is 993.', ccna: true },
    { port: '161/162', protocol: 'UDP', service: 'SNMP', note: 'Device monitoring (161) and traps (162). v2c is plaintext; v3 adds auth.', ccna: true },
    { port: '179', protocol: 'TCP', service: 'BGP', note: 'Inter-domain routing between autonomous systems.', ccna: true },
    { port: '389', protocol: 'TCP/UDP', service: 'LDAP', note: 'Directory services. TLS version is 636.', ccna: false },
    { port: '443', protocol: 'TCP', service: 'HTTPS', note: 'Web traffic over TLS.', ccna: true },
    { port: '445', protocol: 'TCP', service: 'SMB', note: 'Windows file sharing. Never expose to the internet.', ccna: true },
    { port: '500', protocol: 'UDP', service: 'ISAKMP / IKE', note: 'IPsec key exchange for VPNs.', ccna: true },
    { port: '514', protocol: 'UDP', service: 'Syslog', note: 'Log collection from network devices.', ccna: true },
    { port: '520', protocol: 'UDP', service: 'RIP', note: 'Distance-vector routing protocol.', ccna: true },
    { port: '636', protocol: 'TCP', service: 'LDAPS', note: 'LDAP over TLS.', ccna: false },
    { port: '993', protocol: 'TCP', service: 'IMAPS', note: 'IMAP over TLS.', ccna: false },
    { port: '995', protocol: 'TCP', service: 'POP3S', note: 'POP3 over TLS.', ccna: false },
    { port: '1433', protocol: 'TCP', service: 'Microsoft SQL', note: 'SQL Server database.', ccna: false },
    { port: '1521', protocol: 'TCP', service: 'Oracle DB', note: 'Oracle database listener.', ccna: false },
    { port: '1701', protocol: 'UDP', service: 'L2TP', note: 'VPN tunneling, usually paired with IPsec.', ccna: false },
    { port: '1723', protocol: 'TCP', service: 'PPTP', note: 'Legacy VPN. Considered broken — do not deploy new.', ccna: false },
    { port: '1812/1813', protocol: 'UDP', service: 'RADIUS', note: 'Network access auth (1812) and accounting (1813).', ccna: true },
    { port: '2049', protocol: 'TCP/UDP', service: 'NFS', note: 'Network file sharing (Unix/Linux).', ccna: false },
    { port: '3306', protocol: 'TCP', service: 'MySQL / MariaDB', note: 'Database listener.', ccna: false },
    { port: '3389', protocol: 'TCP', service: 'RDP', note: 'Windows remote desktop. Restrict hard — a top brute-force target.', ccna: true },
    { port: '4500', protocol: 'UDP', service: 'IPsec NAT-T', note: 'IPsec through NAT.', ccna: false },
    { port: '5060', protocol: 'TCP/UDP', service: 'SIP', note: 'VoIP call setup.', ccna: false },
    { port: '5432', protocol: 'TCP', service: 'PostgreSQL', note: 'Database listener.', ccna: false },
    { port: '5900', protocol: 'TCP', service: 'VNC', note: 'Remote desktop sharing.', ccna: false },
    { port: '6379', protocol: 'TCP', service: 'Redis', note: 'In-memory data store. No auth by default — bind it locally.', ccna: false },
    { port: '8080', protocol: 'TCP', service: 'HTTP alternate', note: 'Common alt web port — proxies, dev servers, admin panels.', ccna: true },
    { port: '8443', protocol: 'TCP', service: 'HTTPS alternate', note: 'Alt TLS web port.', ccna: false },
    { port: '1194', protocol: 'TCP/UDP', service: 'OpenVPN', note: 'VPN, default port.', ccna: false },
    { port: '27017', protocol: 'TCP', service: 'MongoDB', note: 'Database listener. Never expose publicly.', ccna: false },
    { port: '6443', protocol: 'TCP', service: 'Kubernetes API', note: 'Kubernetes control plane.', ccna: false },
    { port: '89', protocol: 'IP', service: 'OSPF', note: 'Link-state routing — IP protocol 89, not a TCP/UDP port.', ccna: true }
];

type ProtocolFilter = 'All' | 'TCP' | 'UDP';

export default function PortsReferenceSection(props) {
    const { elementId, colors, styles = {}, title, subtitle } = props;
    const [query, setQuery] = React.useState('');
    const [protocol, setProtocol] = React.useState<ProtocolFilter>('All');
    const [ccnaOnly, setCcnaOnly] = React.useState(false);

    const filtered = React.useMemo(() => {
        const q = query.trim().toLowerCase();
        return PORTS.filter((entry) => {
            if (ccnaOnly && !entry.ccna) {
                return false;
            }
            if (protocol === 'TCP' && entry.protocol !== 'TCP' && entry.protocol !== 'TCP/UDP') {
                return false;
            }
            if (protocol === 'UDP' && entry.protocol !== 'UDP' && entry.protocol !== 'TCP/UDP') {
                return false;
            }
            if (!q) {
                return true;
            }
            return (
                entry.port.toLowerCase().includes(q) ||
                entry.service.toLowerCase().includes(q) ||
                entry.note.toLowerCase().includes(q)
            );
        });
    }, [query, protocol, ccnaOnly]);

    const filterButton = (label: ProtocolFilter) => (
        <button
            key={label}
            type="button"
            onClick={() => setProtocol(label)}
            className={`rounded-full border px-3 py-1 text-sm ${protocol === label ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-300 bg-white text-gray-900 hover:bg-gray-100'}`}
        >
            {label}
        </button>
    );

    return (
        <Section elementId={elementId} colors={colors} styles={styles.self}>
            <div className="w-full max-w-3xl">
                {title && <h2 className="text-4xl sm:text-5xl">{title}</h2>}
                {subtitle && <p className="text-xl sm:text-2xl mt-2">{subtitle}</p>}

                <div className="mt-8">
                    <label htmlFor="ports-search" className="block text-sm font-semibold mb-1">
                        Search by port, service, or keyword
                    </label>
                    <input
                        id="ports-search"
                        type="text"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="e.g. 443, ssh, dns, mail…"
                        className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900"
                    />
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2">
                    {(['All', 'TCP', 'UDP'] as ProtocolFilter[]).map(filterButton)}
                    <button
                        type="button"
                        onClick={() => setCcnaOnly(!ccnaOnly)}
                        className={`rounded-full border px-3 py-1 text-sm ${ccnaOnly ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-300 bg-white text-gray-900 hover:bg-gray-100'}`}
                    >
                        CCNA core only
                    </button>
                    <span className="ml-auto text-sm text-gray-500">
                        {filtered.length} of {PORTS.length} ports
                    </span>
                </div>

                {filtered.length === 0 ? (
                    <p className="mt-6 rounded-md border border-gray-300 bg-gray-50 px-4 py-3 text-gray-700">
                        Nothing matches “{query}”. Try a service name (ssh, dns), a protocol, or a port number.
                    </p>
                ) : (
                    <div className="mt-6 overflow-hidden rounded-md border border-gray-300 bg-white">
                        <div className="grid grid-cols-[5.5rem_5rem_1fr] gap-2 bg-gray-100 px-4 py-2 text-sm font-semibold text-gray-700">
                            <span>Port</span>
                            <span>Protocol</span>
                            <span>Service</span>
                        </div>
                        {filtered.map((entry, index) => (
                            <div
                                key={`${entry.port}-${entry.service}`}
                                className={`border-t border-gray-200 px-4 py-3 ${index % 2 === 0 ? 'bg-gray-50' : 'bg-white'}`}
                            >
                                <div className="grid grid-cols-[5.5rem_5rem_1fr] gap-2">
                                    <span className="font-mono text-sm font-semibold text-gray-900">{entry.port}</span>
                                    <span className="font-mono text-sm text-gray-900">{entry.protocol}</span>
                                    <span className="text-sm font-semibold text-gray-900">
                                        {entry.service}
                                        {entry.ccna && (
                                            <span className="ml-2 rounded-full bg-gray-200 px-2 py-0.5 text-xs font-normal text-gray-700">CCNA</span>
                                        )}
                                    </span>
                                </div>
                                <p className="mt-1 text-sm text-gray-600">{entry.note}</p>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </Section>
    );
}
