import * as React from 'react';

import Section from '../Section';

type SubnetResult = {
    network: string;
    broadcast: string;
    firstUsable: string;
    lastUsable: string;
    subnetMask: string;
    wildcardMask: string;
    totalAddresses: number;
    usableHosts: number;
    ipClass: string;
    ipType: string;
    binaryIp: string;
    binaryMask: string;
    note?: string;
};

function parseIp(input: string): number[] | null {
    const parts = input.trim().split('.');
    if (parts.length !== 4) {
        return null;
    }
    const octets: number[] = [];
    for (const part of parts) {
        if (!/^\d+$/.test(part)) {
            return null;
        }
        const n = parseInt(part, 10);
        if (n < 0 || n > 255) {
            return null;
        }
        octets.push(n);
    }
    return octets;
}

function ipToInt(octets: number[]): number {
    return ((octets[0] * 256 + octets[1]) * 256 + octets[2]) * 256 + octets[3];
}

function intToIp(n: number): string {
    return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

function toBinary(octets: number[]): string {
    return octets.map((o) => o.toString(2).padStart(8, '0')).join('.');
}

function maskOctets(prefix: number): number[] {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return [(mask >>> 24) & 255, (mask >>> 16) & 255, (mask >>> 8) & 255, mask & 255];
}

function ipClass(firstOctet: number): string {
    if (firstOctet >= 1 && firstOctet <= 126) {
        return 'A';
    }
    if (firstOctet === 127) {
        return 'Loopback (127/8)';
    }
    if (firstOctet >= 128 && firstOctet <= 191) {
        return 'B';
    }
    if (firstOctet >= 192 && firstOctet <= 223) {
        return 'C';
    }
    if (firstOctet >= 224 && firstOctet <= 239) {
        return 'D (Multicast)';
    }
    return 'E (Experimental)';
}

function ipType(octets: number[]): string {
    const [a, b] = octets;
    if (a === 10) {
        return 'Private (RFC 1918)';
    }
    if (a === 172 && b >= 16 && b <= 31) {
        return 'Private (RFC 1918)';
    }
    if (a === 192 && b === 168) {
        return 'Private (RFC 1918)';
    }
    if (a === 127) {
        return 'Loopback';
    }
    if (a === 169 && b === 254) {
        return 'Link-local (APIPA)';
    }
    if (a === 0) {
        return 'This network';
    }
    return 'Public';
}

function calculate(ipInput: string, prefix: number): SubnetResult | null {
    const octets = parseIp(ipInput);
    if (!octets || prefix < 0 || prefix > 32) {
        return null;
    }
    const ipInt = ipToInt(octets);
    const mask = maskOctets(prefix);
    const maskInt = ipToInt(mask);
    const networkInt = ipInt & maskInt;
    const broadcastInt = networkInt | (~maskInt >>> 0);
    const total = 2 ** (32 - prefix);

    let firstUsable: string;
    let lastUsable: string;
    let usableHosts: number;
    let note: string | undefined;
    if (prefix === 32) {
        firstUsable = intToIp(networkInt);
        lastUsable = intToIp(networkInt);
        usableHosts = 1;
        note = '/32 is a single host address — network and broadcast are the same address.';
    } else if (prefix === 31) {
        firstUsable = intToIp(networkInt);
        lastUsable = intToIp(broadcastInt);
        usableHosts = 2;
        note = '/31 is a point-to-point link (RFC 3021) — both addresses are usable, there is no network or broadcast address.';
    } else {
        firstUsable = intToIp(networkInt + 1);
        lastUsable = intToIp(broadcastInt - 1);
        usableHosts = total - 2;
    }

    return {
        network: intToIp(networkInt),
        broadcast: intToIp(broadcastInt),
        firstUsable,
        lastUsable,
        subnetMask: mask.join('.'),
        wildcardMask: mask.map((o) => 255 - o).join('.'),
        totalAddresses: total,
        usableHosts,
        ipClass: ipClass(octets[0]),
        ipType: ipType(octets),
        binaryIp: toBinary(octets),
        binaryMask: toBinary(mask),
        note
    };
}

const PRESETS: { label: string; ip: string; prefix: number }[] = [
    { label: 'Home LAN — 192.168.1.0/24', ip: '192.168.1.0', prefix: 24 },
    { label: 'Large private — 10.0.0.0/8', ip: '10.0.0.0', prefix: 8 },
    { label: 'Mid private — 172.16.0.0/12', ip: '172.16.0.0', prefix: 12 },
    { label: 'Small subnet — 192.168.1.128/25', ip: '192.168.1.128', prefix: 25 }
];

const CIDR_REFERENCE: { prefix: number; mask: string; hosts: string }[] = [
    { prefix: 16, mask: '255.255.0.0', hosts: '65,534' },
    { prefix: 20, mask: '255.255.240.0', hosts: '4,094' },
    { prefix: 24, mask: '255.255.255.0', hosts: '254' },
    { prefix: 25, mask: '255.255.255.128', hosts: '126' },
    { prefix: 26, mask: '255.255.255.192', hosts: '62' },
    { prefix: 27, mask: '255.255.255.224', hosts: '30' },
    { prefix: 28, mask: '255.255.255.240', hosts: '14' },
    { prefix: 29, mask: '255.255.255.248', hosts: '6' },
    { prefix: 30, mask: '255.255.255.252', hosts: '2' }
];

export default function SubnetCalculatorSection(props) {
    const { elementId, colors, styles = {}, title, subtitle } = props;
    const [ipInput, setIpInput] = React.useState('192.168.1.10');
    const [prefix, setPrefix] = React.useState(24);
    const [error, setError] = React.useState<string | null>(null);

    const result = React.useMemo(() => {
        const parsed = parseIp(ipInput);
        if (!parsed) {
            setError('Enter a valid IPv4 address, like 192.168.1.10 (CIDR notation works too, e.g. 10.0.0.5/8).');
            return null;
        }
        setError(null);
        return calculate(ipInput, prefix);
    }, [ipInput, prefix]);

    function handleIpChange(value: string) {
        // Accept CIDR notation in the address field and split it out.
        const match = value.match(/^([^/]+)\/(\d{1,2})$/);
        if (match) {
            const p = parseInt(match[2], 10);
            if (p >= 0 && p <= 32) {
                setPrefix(p);
            }
            setIpInput(match[1]);
            return;
        }
        setIpInput(value);
    }

    function applyPreset(preset: { ip: string; prefix: number }) {
        setIpInput(preset.ip);
        setPrefix(preset.prefix);
    }

    const rows: { label: string; value: string }[] = result
        ? [
              { label: 'Network address', value: `${result.network}/${prefix}` },
              { label: 'Broadcast address', value: result.broadcast },
              { label: 'First usable host', value: result.firstUsable },
              { label: 'Last usable host', value: result.lastUsable },
              { label: 'Subnet mask', value: result.subnetMask },
              { label: 'Wildcard mask', value: result.wildcardMask },
              { label: 'Total addresses', value: result.totalAddresses.toLocaleString() },
              { label: 'Usable hosts', value: result.usableHosts.toLocaleString() },
              { label: 'Address class', value: result.ipClass },
              { label: 'Address type', value: result.ipType },
              { label: 'IP in binary', value: result.binaryIp },
              { label: 'Mask in binary', value: result.binaryMask }
          ]
        : [];

    return (
        <Section elementId={elementId} colors={colors} styles={styles.self}>
            <div className="w-full max-w-3xl">
                {title && <h2 className="text-4xl sm:text-5xl">{title}</h2>}
                {subtitle && <p className="text-xl sm:text-2xl mt-2">{subtitle}</p>}

                <div className="mt-8 flex flex-col gap-4 sm:flex-row sm:items-end">
                    <div className="flex-1">
                        <label htmlFor="subnet-ip" className="block text-sm font-semibold mb-1">
                            IP address
                        </label>
                        <input
                            id="subnet-ip"
                            type="text"
                            value={ipInput}
                            onChange={(e) => handleIpChange(e.target.value)}
                            placeholder="192.168.1.10"
                            className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 font-mono text-gray-900"
                        />
                    </div>
                    <div className="w-full sm:w-32">
                        <label htmlFor="subnet-prefix" className="block text-sm font-semibold mb-1">
                            Prefix length
                        </label>
                        <div className="flex items-center gap-2">
                            <span className="font-mono">/</span>
                            <input
                                id="subnet-prefix"
                                type="number"
                                min={0}
                                max={32}
                                value={prefix}
                                onChange={(e) => setPrefix(Math.min(32, Math.max(0, parseInt(e.target.value || '0', 10))))}
                                className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 font-mono text-gray-900"
                            />
                        </div>
                    </div>
                </div>

                <div className="mt-4">
                    <input
                        type="range"
                        min={0}
                        max={32}
                        value={prefix}
                        onChange={(e) => setPrefix(parseInt(e.target.value, 10))}
                        aria-label="CIDR prefix length"
                        className="w-full"
                    />
                    <div className="flex justify-between text-xs text-gray-500">
                        <span>/0</span>
                        <span>/8</span>
                        <span>/16</span>
                        <span>/24</span>
                        <span>/32</span>
                    </div>
                </div>

                <div className="mt-4 flex flex-wrap gap-2">
                    {PRESETS.map((preset) => (
                        <button
                            key={preset.label}
                            type="button"
                            onClick={() => applyPreset(preset)}
                            className="rounded-full border border-gray-300 bg-white px-3 py-1 text-sm text-gray-900 hover:bg-gray-100"
                        >
                            {preset.label}
                        </button>
                    ))}
                </div>

                {error && (
                    <p className="mt-6 rounded-md border border-red-300 bg-red-50 px-4 py-3 text-red-800">{error}</p>
                )}

                {result && (
                    <div className="mt-6 overflow-hidden rounded-md border border-gray-300 bg-white">
                        {rows.map((row, index) => (
                            <div
                                key={row.label}
                                className={`flex flex-col gap-1 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between ${index % 2 === 0 ? 'bg-gray-50' : 'bg-white'}`}
                            >
                                <span className="text-sm font-semibold text-gray-700">{row.label}</span>
                                <span className="font-mono text-sm text-gray-900 break-all">{row.value}</span>
                            </div>
                        ))}
                        {result.note && (
                            <p className="border-t border-gray-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{result.note}</p>
                        )}
                    </div>
                )}

                <div className="mt-10">
                    <h3 className="text-2xl font-semibold">Common CIDR sizes</h3>
                    <div className="mt-4 overflow-hidden rounded-md border border-gray-300 bg-white">
                        <div className="grid grid-cols-3 bg-gray-100 px-4 py-2 text-sm font-semibold text-gray-700">
                            <span>Prefix</span>
                            <span>Subnet mask</span>
                            <span>Usable hosts</span>
                        </div>
                        {CIDR_REFERENCE.map((entry, index) => (
                            <button
                                key={entry.prefix}
                                type="button"
                                onClick={() => setPrefix(entry.prefix)}
                                className={`grid w-full grid-cols-3 px-4 py-2 text-left font-mono text-sm text-gray-900 hover:bg-gray-100 ${index % 2 === 0 ? 'bg-gray-50' : 'bg-white'}`}
                            >
                                <span>/{entry.prefix}</span>
                                <span>{entry.mask}</span>
                                <span>{entry.hosts}</span>
                            </button>
                        ))}
                    </div>
                    <p className="mt-3 text-sm text-gray-500">
                        Tap any row to load that prefix into the calculator.
                    </p>
                </div>
            </div>
        </Section>
    );
}
