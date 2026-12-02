import * as React from 'react';

import Section from '../Section';

type VlanRow = {
    key: number;
    id: string;
    name: string;
    subnet: string;
    prefix: string;
};

const EXAMPLE_VLANS: Omit<VlanRow, 'key'>[] = [
    { id: '10', name: 'Management', subnet: '10.10.10.0', prefix: '24' },
    { id: '20', name: 'Trusted LAN', subnet: '10.20.0.0', prefix: '24' },
    { id: '30', name: 'IoT', subnet: '10.30.0.0', prefix: '24' },
    { id: '40', name: 'Guest', subnet: '10.40.0.0', prefix: '24' }
];

let nextKey = 1;
function withKeys(rows: Omit<VlanRow, 'key'>[]): VlanRow[] {
    return rows.map((row) => ({ ...row, key: nextKey++ }));
}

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

function maskInt(prefix: number): number {
    return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
}

type RowCheck = {
    idError?: string;
    subnetError?: string;
    warnings: string[];
    network?: string;
    broadcast?: string;
    usableHosts?: number;
    overlapWith?: string[];
};

function checkRows(rows: VlanRow[]): RowCheck[] {
    const seenIds = new Map<string, number>();
    const ranges: { key: number; start: number; end: number; label: string }[] = [];
    const checks: RowCheck[] = rows.map((row) => {
        const warnings: string[] = [];
        const check: RowCheck = { warnings };
        const idNum = /^\d+$/.test(row.id.trim()) ? parseInt(row.id, 10) : NaN;
        if (Number.isNaN(idNum)) {
            check.idError = 'VLAN ID must be a number.';
        } else if (idNum < 1 || idNum > 4094) {
            check.idError = 'VLAN IDs run 1–4094. 0 and 4095 are reserved.';
        } else {
            if (seenIds.has(row.id.trim())) {
                check.idError = `Duplicate VLAN ID — already used by “${rows[seenIds.get(row.id.trim())!].name || 'another VLAN'}”.`;
            } else {
                seenIds.set(row.id.trim(), rows.indexOf(row));
            }
            if (idNum === 1) {
                warnings.push('VLAN 1 is the default VLAN — fine for a lab, but avoid it for real segments.');
            }
        }
        const octets = parseIp(row.subnet);
        const prefix = /^\d+$/.test(row.prefix.trim()) ? parseInt(row.prefix, 10) : NaN;
        if (!octets) {
            check.subnetError = 'Enter a valid IPv4 network address.';
        } else if (Number.isNaN(prefix) || prefix < 0 || prefix > 32) {
            check.subnetError = 'Prefix must be 0–32.';
        } else {
            const ipInt = ipToInt(octets);
            const networkInt = ipInt & maskInt(prefix);
            const broadcastInt = networkInt | (~maskInt(prefix) >>> 0);
            check.network = `${intToIp(networkInt)}/${prefix}`;
            check.broadcast = intToIp(broadcastInt);
            const total = 2 ** (32 - prefix);
            check.usableHosts = prefix === 32 ? 1 : prefix === 31 ? 2 : total - 2;
            if (networkInt !== ipInt) {
                warnings.push(`Not a network address — the network is ${intToIp(networkInt)}/${prefix}.`);
            }
            ranges.push({ key: row.key, start: networkInt, end: broadcastInt, label: row.name || `VLAN ${row.id}` });
        }
        return check;
    });
    // Overlap detection between valid ranges.
    ranges.forEach((a) => {
        const overlapping = ranges
            .filter((b) => b.key !== a.key && a.start <= b.end && b.start <= a.end)
            .map((b) => b.label);
        if (overlapping.length > 0) {
            const index = rows.findIndex((r) => r.key === a.key);
            checks[index].overlapWith = overlapping;
        }
    });
    return checks;
}

export default function VlanPlannerSection(props) {
    const { elementId, colors, styles = {}, title, subtitle } = props;
    const [rows, setRows] = React.useState<VlanRow[]>(() => withKeys(EXAMPLE_VLANS));

    const checks = React.useMemo(() => checkRows(rows), [rows]);
    const errorCount = checks.filter((c) => c.idError || c.subnetError || (c.overlapWith && c.overlapWith.length > 0)).length;
    const warningCount = checks.reduce((sum, c) => sum + c.warnings.length, 0);
    const totalHosts = checks.reduce((sum, c) => sum + (c.usableHosts || 0), 0);
    const validCount = checks.filter((c) => !c.idError && !c.subnetError && !(c.overlapWith && c.overlapWith.length > 0)).length;

    function updateRow(key: number, field: keyof Omit<VlanRow, 'key'>, value: string) {
        setRows((prev) => prev.map((row) => (row.key === key ? { ...row, [field]: value } : row)));
    }

    function addRow() {
        setRows((prev) => [...prev, { key: nextKey++, id: '', name: '', subnet: '', prefix: '24' }]);
    }

    function removeRow(key: number) {
        setRows((prev) => prev.filter((row) => row.key !== key));
    }

    return (
        <Section elementId={elementId} colors={colors} styles={styles.self}>
            <div className="w-full max-w-4xl">
                {title && <h2 className="text-4xl sm:text-5xl">{title}</h2>}
                {subtitle && <p className="text-xl sm:text-2xl mt-2">{subtitle}</p>}

                <div className="mt-8 overflow-x-auto rounded-md border border-gray-300 bg-white">
                    <table className="w-full min-w-[640px] text-left text-sm">
                        <thead>
                            <tr className="bg-gray-100 text-gray-700">
                                <th className="px-3 py-2 font-semibold">VLAN ID</th>
                                <th className="px-3 py-2 font-semibold">Name</th>
                                <th className="px-3 py-2 font-semibold">Subnet</th>
                                <th className="px-3 py-2 font-semibold">Prefix</th>
                                <th className="px-3 py-2 font-semibold">Network / usable hosts</th>
                                <th className="px-3 py-2 font-semibold"> </th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row, index) => {
                                const check = checks[index];
                                const hasError = Boolean(check.idError || check.subnetError || (check.overlapWith && check.overlapWith.length > 0));
                                return (
                                    <tr key={row.key} className={`border-t border-gray-200 align-top ${index % 2 === 0 ? 'bg-gray-50' : 'bg-white'}`}>
                                        <td className="px-3 py-2">
                                            <input
                                                type="text"
                                                inputMode="numeric"
                                                value={row.id}
                                                onChange={(e) => updateRow(row.key, 'id', e.target.value)}
                                                placeholder="10"
                                                aria-label="VLAN ID"
                                                className="w-20 rounded-md border border-gray-300 bg-white px-2 py-1.5 font-mono text-gray-900"
                                            />
                                        </td>
                                        <td className="px-3 py-2">
                                            <input
                                                type="text"
                                                value={row.name}
                                                onChange={(e) => updateRow(row.key, 'name', e.target.value)}
                                                placeholder="Management"
                                                aria-label="VLAN name"
                                                className="w-36 rounded-md border border-gray-300 bg-white px-2 py-1.5 text-gray-900"
                                            />
                                        </td>
                                        <td className="px-3 py-2">
                                            <input
                                                type="text"
                                                value={row.subnet}
                                                onChange={(e) => updateRow(row.key, 'subnet', e.target.value)}
                                                placeholder="10.10.10.0"
                                                aria-label="Subnet address"
                                                className="w-36 rounded-md border border-gray-300 bg-white px-2 py-1.5 font-mono text-gray-900"
                                            />
                                        </td>
                                        <td className="px-3 py-2">
                                            <div className="flex items-center gap-1">
                                                <span className="font-mono">/</span>
                                                <input
                                                    type="number"
                                                    min={0}
                                                    max={32}
                                                    value={row.prefix}
                                                    onChange={(e) => updateRow(row.key, 'prefix', e.target.value)}
                                                    aria-label="Subnet prefix length"
                                                    className="w-16 rounded-md border border-gray-300 bg-white px-2 py-1.5 font-mono text-gray-900"
                                                />
                                            </div>
                                        </td>
                                        <td className="px-3 py-2">
                                            {check.network ? (
                                                <span className="font-mono text-gray-900">
                                                    {check.network}
                                                    <span className="block text-gray-600">{check.usableHosts?.toLocaleString()} usable hosts</span>
                                                </span>
                                            ) : (
                                                <span className="text-gray-400">—</span>
                                            )}
                                            {hasError && (
                                                <span className="mt-1 block text-red-700">
                                                    {check.idError || check.subnetError || `Overlaps with ${check.overlapWith!.join(', ')}.`}
                                                </span>
                                            )}
                                            {check.warnings.map((warning) => (
                                                <span key={warning} className="mt-1 block text-amber-800">
                                                    {warning}
                                                </span>
                                            ))}
                                        </td>
                                        <td className="px-3 py-2">
                                            <button
                                                type="button"
                                                onClick={() => removeRow(row.key)}
                                                aria-label={`Remove ${row.name || 'VLAN'} row`}
                                                className="rounded-full border border-gray-300 bg-white px-2.5 py-1 text-sm text-gray-700 hover:bg-gray-100"
                                            >
                                                ×
                                            </button>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>

                <div className="mt-4 flex flex-wrap gap-2">
                    <button
                        type="button"
                        onClick={addRow}
                        className="rounded-full border border-gray-900 bg-gray-900 px-4 py-1.5 text-sm text-white"
                    >
                        + Add VLAN
                    </button>
                    <button
                        type="button"
                        onClick={() => setRows(withKeys(EXAMPLE_VLANS))}
                        className="rounded-full border border-gray-300 bg-white px-4 py-1.5 text-sm text-gray-900 hover:bg-gray-100"
                    >
                        Load example
                    </button>
                    <button
                        type="button"
                        onClick={() => setRows([])}
                        className="rounded-full border border-gray-300 bg-white px-4 py-1.5 text-sm text-gray-900 hover:bg-gray-100"
                    >
                        Clear all
                    </button>
                </div>

                <div className="mt-6 rounded-md border border-gray-300 bg-white px-4 py-3 text-sm text-gray-900">
                    <p>
                        <strong>{validCount}</strong> valid VLAN{validCount === 1 ? '' : 's'} ·{' '}
                        <strong>{totalHosts.toLocaleString()}</strong> total usable hosts
                        {errorCount > 0 && (
                            <>
                                {' '}· <span className="text-red-700 font-semibold">{errorCount} row{errorCount === 1 ? '' : 's'} with errors</span>
                            </>
                        )}
                        {warningCount > 0 && (
                            <>
                                {' '}· <span className="text-amber-800 font-semibold">{warningCount} warning{warningCount === 1 ? '' : 's'}</span>
                            </>
                        )}
                    </p>
                    <p className="mt-1 text-gray-600">
                        Checks run live: IDs must be 1–4094 and unique, subnets must be real network addresses,
                        and no two VLANs may overlap. Nothing is saved or sent anywhere — this all runs in your browser.
                    </p>
                </div>
            </div>
        </Section>
    );
}
