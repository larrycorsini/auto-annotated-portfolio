// Lab 1 (VLANs, Trunking & STP) — simulated IOS for a Layer 2 switch.
//
// Client-side only. It models the commands in the static Lab 1 walkthrough
// plus the show commands needed to verify them. Anything outside that scope
// answers honestly ("not simulated in this lab") instead of faking output.
//
// The model is deliberately small: two switches, Fa0/1-4 + Gi0/1-2 each.
// That matches the static lab's verify outputs exactly when fully configured.
//
// Shared matching/help/prompt machinery lives in ./ios-core (device-agnostic);
// the router engine lives in ./router.ts; per-lab data lives in ./labs.ts.

import {
    CONFIG_MODES,
    cdpNeighborRows,
    completeInput,
    displayIface,
    freshCtx,
    helpFor,
    invalidAt,
    invalidLines,
    isIp,
    linkCompatible,
    matchDefs,
    negotiatedSpeed,
    networkOf,
    normalizeIface,
    parseVlanList,
    prefixLen,
    promptFor,
    validVlanId
} from './ios-core';
import type { CdpLink, CrossMap, Def, HandlerCtx, HandlerResult, Mode, ModeCtx } from './ios-core';

export type { Mode, ModeCtx } from './ios-core';
export { completeInput, helpFor, promptFor } from './ios-core';
export { freshCtx } from './ios-core';

export type IfaceMode = 'access' | 'trunk' | 'dynamic-auto';

export type ChannelMode = 'active' | 'passive' | 'desirable' | 'auto' | 'on';

export type PortSecurityViolation = 'shutdown' | 'restrict' | 'protect';

// Port security state for one access port (Lab 6). Addresses are Cisco-format
// MACs (0000.1111.1111). `violatedRestrict` / `violatedShutdown` remember
// that a violation of that kind happened even after the mode is changed, so
// the lab checklist stays true once a violation mode has been demonstrated.
export interface PortSecurityState {
    enabled: boolean;
    maximum: number; // default 1
    violation: PortSecurityViolation; // default 'shutdown'
    sticky: boolean;
    staticMacs: string[]; // manually configured (SecureConfigured)
    learnedMacs: string[]; // dynamically learned (SecureDynamic)
    stickyMacs: string[]; // learned while sticky was on (SecureSticky)
    violations: number;
    lastSource: string | null;
    status: 'Secure-up' | 'Secure-shutdown';
    violatedRestrict: boolean;
    violatedShutdown: boolean;
}

export function freshPortSecurity(): PortSecurityState {
    return {
        enabled: false,
        maximum: 1,
        violation: 'shutdown',
        sticky: false,
        staticMacs: [],
        learnedMacs: [],
        stickyMacs: [],
        violations: 0,
        lastSource: null,
        status: 'Secure-up',
        violatedRestrict: false,
        violatedShutdown: false
    };
}

export interface IfaceState {
    mode: IfaceMode;
    accessVlan: number;
    trunkAllowed: number[] | 'all';
    nativeVlan: number;
    portfast: boolean;
    bpduguard: boolean;
    shutdown: boolean;
    description: string | null;
    // Lab 17 (Pack 14): manual speed/duplex, and `no cdp enable`.
    // 'auto' means negotiate — the default on a real interface.
    speed: 'auto' | number; // Mbps when set manually
    duplex: 'auto' | 'full' | 'half';
    cdpEnable: boolean;
    channelGroup: number | null; // EtherChannel group this port belongs to (Lab 5)
    channelMode: ChannelMode | null;
    portSecurity: PortSecurityState; // Lab 6
}

// A Port-channel interface (Lab 5). It carries the same switchport fields as
// a physical interface so the same config-if handlers can target it.
export interface PortChannelState {
    mode: IfaceMode;
    accessVlan: number;
    trunkAllowed: number[] | 'all';
    nativeVlan: number;
    portfast: boolean;
    bpduguard: boolean;
    shutdown: boolean;
    description: string | null;
}

export function freshPortChannel(): PortChannelState {
    return {
        mode: 'dynamic-auto',
        accessVlan: 1,
        trunkAllowed: 'all',
        nativeVlan: 1,
        portfast: false,
        bpduguard: false,
        shutdown: false,
        description: null
    };
}

// An end host attached to this switch, for the MAC address table (Lab 1's
// PCs by default; Labs 4/6 override this per lab — the table is derived
// from these hosts, not canned per lab).
export interface AttachedHost {
    mac: string; // Cisco format, e.g. 0001.42aa.1001
    port: string;
    vlan: number;
}

export interface SviState {
    ip: string | null;
    mask: string | null;
    shutdown: boolean;
}

export interface SwitchState {
    kind: 'switch';
    id: 'SW1' | 'SW2';
    mac: string;
    // Lab 14: the trunk port cabled to the router (e.g. 'Gi0/1'). When
    // set, the PC ping path treats only this trunk as the way to the
    // router — a second trunk to another switch can't stand in for it.
    // Unset in every other lab, where any trunk carrying the VLAN is the
    // (only) way to the router, as before.
    routerUplink?: string;
    hostname: string;
    domainLookup: boolean;
    enableSecret: string | null; // plaintext secret (simulated); set by `enable secret` or `enable password`
    passwordEncryption: boolean;
    banner: string | null;
    defaultGateway: string | null;
    stpMode: 'pvst' | 'rapid-pvst';
    stpPriority: Record<number, number>; // vlan -> base priority (24576 = root primary, 28672 = root secondary)
    vlans: Record<number, { name: string | null }>;
    interfaces: Record<string, IfaceState>;
    portChannels: Record<number, PortChannelState>; // Lab 5 EtherChannel
    cdpRun: boolean; // Lab 17 — `no cdp run` disables CDP globally
    cdpLinks: CdpLink[]; // Lab 17 — fixed CDP adjacencies for the lab
    pingedGateway: boolean; // Lab 17 — successfully pinged the default gateway
    // Lab 17 history: steps 7-10 are transient (each later step undoes
    // the previous one's state — shut then unshut, mismatch then fix),
    // so the moment each happened is recorded here, the same pattern as
    // the DHCP/static history on routers.
    basicsHistory: {
        sawFa02Shutdown: boolean; // Fa0/2 was shut down (step 7)
        sawFa02Restored: boolean; // Fa0/2 came back up with speed 100 + duplex full (step 8)
        sawDuplexMismatch: boolean; // a duplex mismatch brought the link down (step 9)
        sawDuplexFixed: boolean; // the mismatch was fixed and the link came back up (step 10)
    };
    macHosts: AttachedHost[]; // end hosts for the MAC address table
    svis: Record<number, SviState>;
    consolePassword: string | null;
    consoleLogin: boolean;
    vtyPassword: string | null;
    vtyLogin: boolean;
    vtyTransport: string; // 'all' | 'ssh' | 'telnet' | 'none'
    startupSaved: boolean;
}

export const PHYSICAL_IFACES = ['Fa0/1', 'Fa0/2', 'Fa0/3', 'Fa0/4', 'Gi0/1', 'Gi0/2'];

export function freshSwitch(id: 'SW1' | 'SW2'): SwitchState {
    const interfaces: Record<string, IfaceState> = {};
    for (const n of PHYSICAL_IFACES) {
        interfaces[n] = {
            mode: 'dynamic-auto',
            accessVlan: 1,
            trunkAllowed: 'all',
            nativeVlan: 1,
            portfast: false,
            bpduguard: false,
            shutdown: false,
            description: null,
            speed: 'auto',
            duplex: 'auto',
            cdpEnable: true,
            channelGroup: null,
            channelMode: null,
            portSecurity: freshPortSecurity()
        };
    }
    return {
        kind: 'switch',
        id,
        mac: id === 'SW1' ? '0001.42aa.0001' : '0001.42aa.0002',
        hostname: 'Switch',
        domainLookup: true,
        enableSecret: null,
        passwordEncryption: false,
        banner: null,
        defaultGateway: null,
        stpMode: 'pvst',
        stpPriority: {},
        vlans: {
            1: { name: 'default' },
            1002: { name: 'fddi-default' },
            1003: { name: 'token-ring-default' }
        },
        interfaces,
        portChannels: {},
        // Lab 17 (Pack 14): CDP is on by default, as on a real device;
        // `cdpLinks` lists the fixed adjacencies for the lab (empty in
        // every other lab, where the old peer-switch render applies).
        cdpRun: true,
        cdpLinks: [],
        // Lab 17 step 3: set when the switch successfully pings its
        // default gateway (10.10.10.2).
        pingedGateway: false,
        basicsHistory: { sawFa02Shutdown: false, sawFa02Restored: false, sawDuplexMismatch: false, sawDuplexFixed: false },
        // Lab 1's end hosts (labs.ts overrides this per lab).
        macHosts:
            id === 'SW1'
                ? [
                      { mac: '0001.42aa.1001', port: 'Fa0/1', vlan: 10 },
                      { mac: '0001.42aa.1002', port: 'Fa0/3', vlan: 20 }
                  ]
                : [
                      { mac: '0001.42aa.1003', port: 'Fa0/1', vlan: 10 },
                      { mac: '0001.42aa.1004', port: 'Fa0/3', vlan: 20 }
                  ],
        svis: { 1: { ip: null, mask: null, shutdown: true } },
        consolePassword: null,
        consoleLogin: false,
        vtyPassword: null,
        vtyLogin: false,
        vtyTransport: 'all',
        startupSaved: false
    };
}

export function cloneSwitch(sw: SwitchState): SwitchState {
    return JSON.parse(JSON.stringify(sw));
}

// ---------- interface names ----------

// STP port number: Fa0/1 -> 1, Fa0/2 -> 2, Gi0/1 -> 25, Gi0/2 -> 26
export function portNumber(short: string): number {
    const m = short.match(/^(Fa|Gi)0\/(\d+)$/);
    if (!m) {
        return 0;
    }
    return m[1] === 'Fa' ? parseInt(m[2], 10) : 24 + parseInt(m[2], 10);
}

// ---------- STP model ----------

export function stpBasePriority(sw: SwitchState, vlan: number): number {
    return sw.stpPriority[vlan] ?? 32768;
}

// Displayed priority includes the VLAN id (extended system ID), e.g. 24576 + 10 = 24586.
export function stpPriority(sw: SwitchState, vlan: number): number {
    return stpBasePriority(sw, vlan) + vlan;
}

export function isRoot(sw: SwitchState, peer: SwitchState | null, vlan: number): boolean {
    if (!peer || !peer.vlans[vlan]) {
        return true;
    }
    const mine = stpPriority(sw, vlan);
    const theirs = stpPriority(peer, vlan);
    if (mine !== theirs) {
        return mine < theirs;
    }
    return sw.mac < peer.mac;
}

export function rootSwitch(sw: SwitchState, peer: SwitchState | null, vlan: number): SwitchState {
    return isRoot(sw, peer, vlan) ? sw : peer!;
}

// Ports that participate in STP for a VLAN: up, and either access in the
// VLAN or a trunk carrying it.
export function stpPorts(sw: SwitchState, vlan: number): string[] {
    return PHYSICAL_IFACES.filter((iface) => {
        const st = sw.interfaces[iface];
        if (st.shutdown) {
            return false;
        }
        if (st.mode === 'trunk') {
            return st.trunkAllowed === 'all' || st.trunkAllowed.includes(vlan);
        }
        return st.accessVlan === vlan;
    });
}

// ---------- show renderers (computed from live state) ----------

export function renderVlanBrief(sw: SwitchState): string[] {
    const lines: string[] = [
        'VLAN Name                             Status    Ports',
        '---- -------------------------------- --------- -------------------------------'
    ];
    const ids = Object.keys(sw.vlans)
        .map(Number)
        .sort((a, b) => a - b);
    for (const id of ids) {
        const v = sw.vlans[id];
        const status = id === 1002 || id === 1003 ? 'act/unsup' : 'active';
        let ports = '';
        if (status === 'active') {
            ports = PHYSICAL_IFACES.filter((iface) => {
                const st = sw.interfaces[iface];
                return st.mode !== 'trunk' && st.accessVlan === id;
            }).join(', ');
        }
        lines.push(`${String(id).padEnd(5)}${(v.name ?? '').padEnd(33)}${status.padEnd(10)}${ports}`.trimEnd());
    }
    return lines;
}

export function renderInterfacesTrunk(sw: SwitchState): string[] {
    const trunkIfaces = PHYSICAL_IFACES.filter((iface) => sw.interfaces[iface].mode === 'trunk');
    const trunkPos = Object.keys(sw.portChannels)
        .map(Number)
        .sort((a, b) => a - b)
        .filter((n) => sw.portChannels[n].mode === 'trunk')
        .map((n) => `Po${n}`);
    const trunks = [...trunkIfaces, ...trunkPos];
    const trunkState = (name: string): { nativeVlan: number; trunkAllowed: number[] | 'all' } =>
        name.startsWith('Po')
            ? sw.portChannels[Number(name.slice(2))]
            : sw.interfaces[name];
    const lines: string[] = [
        'Port        Mode             Encapsulation  Status        Native vlan',
        ...trunks.map(
            (iface) =>
                `${iface.padEnd(12)}${'on'.padEnd(17)}${'802.1q'.padEnd(15)}${'trunking'.padEnd(14)}${trunkState(iface).nativeVlan}`
        ),
        '',
        'Port        Vlans allowed on trunk',
        ...trunks.map((iface) => {
            const a = trunkState(iface).trunkAllowed;
            return `${iface.padEnd(12)}${a === 'all' ? '1-4094' : a.join(',')}`;
        }),
        '',
        'Port        Vlans allowed and active in management domain',
        ...trunks.map((iface) => {
            const a = trunkState(iface).trunkAllowed;
            const existing = Object.keys(sw.vlans)
                .map(Number)
                .filter((v) => v < 1002)
                .sort((x, y) => x - y);
            const active = a === 'all' ? existing : a.filter((v) => existing.includes(v));
            return `${iface.padEnd(12)}${active.join(',')}`;
        })
    ];
    return lines;
}

// ---------- EtherChannel model (Lab 5) ----------

export function channelProtocol(mode: ChannelMode): 'LACP' | 'PAgP' | '-' {
    if (mode === 'active' || mode === 'passive') {
        return 'LACP';
    }
    if (mode === 'desirable' || mode === 'auto') {
        return 'PAgP';
    }
    return '-';
}

// Do two channel modes negotiate a bundle? LACP needs at least one side
// active (passive/passive never forms); PAgP needs at least one side
// desirable (auto/auto never forms); `on` only agrees with `on`; the two
// protocols never agree with each other. The channel-group number itself
// is locally significant and does not have to match.
export function channelModesAgree(a: ChannelMode, b: ChannelMode): boolean {
    const pa = channelProtocol(a);
    const pb = channelProtocol(b);
    if (pa !== pb) {
        return false;
    }
    if (pa === 'LACP') {
        return a === 'active' || b === 'active';
    }
    if (pa === 'PAgP') {
        return a === 'desirable' || b === 'desirable';
    }
    return a === 'on' && b === 'on';
}

export interface EtherChannelInfo {
    group: number;
    protocol: 'LACP' | 'PAgP' | '-';
    members: string[]; // this switch's member ports
    bundled: string[]; // members whose peer pair agrees and is up
    formed: boolean; // every member bundled and the port-channel up
}

// Derivation for one channel-group on this switch, against its peer. A
// member port pairs with the same-named port on the peer (Gi0/1 <-> Gi0/1).
export function etherchannelInfo(sw: SwitchState, peer: SwitchState | null, group: number): EtherChannelInfo | null {
    const members = PHYSICAL_IFACES.filter((i) => sw.interfaces[i].channelGroup === group);
    if (members.length === 0) {
        return null;
    }
    const mode = sw.interfaces[members[0]].channelMode ?? 'on';
    const protocol = channelProtocol(mode);
    const po = sw.portChannels[group];
    const bundled: string[] = [];
    for (const iface of members) {
        const st = sw.interfaces[iface];
        if (st.shutdown || !po || po.shutdown) {
            continue;
        }
        if (!peer) {
            continue;
        }
        const pst = peer.interfaces[iface];
        const ppo = peer.portChannels[group];
        if (!pst || pst.channelGroup !== group || !pst.channelMode || pst.shutdown || !ppo || ppo.shutdown) {
            continue;
        }
        if (channelModesAgree(st.channelMode ?? 'on', pst.channelMode)) {
            bundled.push(iface);
        }
    }
    return { group, protocol, members, bundled, formed: bundled.length === members.length && members.length > 0 };
}

export function etherchannelGroups(sw: SwitchState): number[] {
    return [...new Set(PHYSICAL_IFACES.map((i) => sw.interfaces[i].channelGroup).filter((g): g is number => g !== null))].sort(
        (a, b) => a - b
    );
}

// Byte-matched by the static Lab 5 verify output when fully configured.
export function renderEtherchannelSummary(sw: SwitchState, peer: SwitchState | null): string[] {
    const lines = [
        'Flags:  D - down        P - bundled in port-channel',
        '        I - stand-alone s - suspended',
        '        H - Hot-standby (LACP only)',
        '        R - Layer3      S - Layer2',
        '        U - in use      f - failed to allocate aggregator',
        '',
        '        M - not in use, minimum links not met',
        '        u - unsuitable for bundling',
        '        w - waiting to be aggregated',
        '        d - default port',
        '',
        ''
    ];
    const groups = etherchannelGroups(sw);
    const infos = groups.map((g) => etherchannelInfo(sw, peer, g)).filter((x): x is EtherChannelInfo => x !== null);
    const inUse = infos.filter((i) => i.formed).length;
    lines.push(`Number of channel-groups in use: ${inUse}`);
    lines.push(`Number of aggregators:           ${inUse}`);
    lines.push('');
    lines.push('Group  Port-channel  Protocol    Ports');
    lines.push('------+-------------+-----------+-----------------------------------------------');
    for (const info of infos) {
        const flags = info.formed ? 'SU' : 'SD';
        const ports = info.members
            .map((m) => `${m}(${info.bundled.includes(m) ? 'P' : 'I'})`)
            .join('   ');
        lines.push(
            `${String(info.group).padEnd(7)}${`Po${info.group}(${flags})`.padEnd(16)}${info.protocol.padEnd(12)}${ports}`
        );
    }
    return lines;
}

function portChannelSpeed(sw: SwitchState, group: number): { bwKbit: number; speed: string } {
    const members = PHYSICAL_IFACES.filter((i) => sw.interfaces[i].channelGroup === group);
    let bwKbit = 0;
    for (const m of members) {
        bwKbit += m.startsWith('Fa') ? 100000 : 1000000;
    }
    const mbps = Math.round(bwKbit / 1000);
    return { bwKbit, speed: `${mbps}Mb/s` };
}

export function renderPortChannelDetail(sw: SwitchState, peer: SwitchState | null, group: number): string[] {
    const po = sw.portChannels[group];
    if (!po) {
        return [`% Port-channel${group} does not exist on this switch.`];
    }
    const info = etherchannelInfo(sw, peer, group);
    const up = !po.shutdown && (info?.bundled.length ?? 0) > 0;
    const mac = sw.mac;
    const { bwKbit, speed } = portChannelSpeed(sw, group);
    const lines: string[] = [
        `Port-channel${group} is ${up ? 'up' : 'down'}, line protocol is ${up ? 'up' : 'down'}`,
        `  Hardware is EtherChannel, address is ${mac} (bia ${mac})`
    ];
    if (po.description) {
        lines.push(`  Description: ${po.description}`);
    }
    lines.push(
        `  MTU 1500 bytes, BW ${bwKbit} Kbit, DLY 100 usec,`,
        '     reliability 255/255, txload 1/255, rxload 1/255',
        '  Encapsulation ARPA, loopback not set',
        '  Keepalive set (10 sec)',
        `  Full-duplex, ${speed}, media type is EtherChannel`,
        '  input flow-control is off, output flow-control is unsupported',
        '  ARP type: ARPA, ARP Timeout 04:00:00',
        '  Last input never, output never, output hang never',
        '  Last clearing of "show interface" counters never',
        '  Input queue: 0/75/0/0 (size/max/drops/flushes); Total output drops: 0',
        '  Queueing strategy: fifo',
        '  Output queue: 0/40 (size/max)',
        '  5 minute input rate 0 bits/sec, 0 packets/sec',
        '  5 minute output rate 0 bits/sec, 0 packets/sec',
        '     0 packets input, 0 bytes, 0 no buffer',
        '     Received 0 broadcasts (0 multicasts)',
        '     0 runts, 0 giants, 0 throttles',
        '     0 input errors, 0 CRC, 0 frame, 0 overrun, 0 ignored',
        '     0 watchdog, 0 multicast, 0 pause input',
        '     0 input packets with dribble condition detected',
        '     0 packets output, 0 bytes, 0 underruns',
        '     0 output errors, 0 collisions, 0 interface resets',
        '     0 babbles, 0 late collision, 0 deferred',
        '     0 lost carrier, 0 no carrier, 0 PAUSE output',
        '     0 output buffer failures, 0 output buffers swapped out'
    );
    return lines;
}

// ---------- Port security model (Lab 6) ----------

// Learn a source MAC on a port-security port. Returns 'ok' when the frame
// may pass, 'drop' when it is dropped (restrict/protect), and
// 'errdisable' when the violation shuts the port down. Real IOS differences:
// protect drops without incrementing the violation counter; restrict drops
// and counts; shutdown counts and error-disables the port.
export function portSecurityLearn(
    sw: SwitchState,
    iface: string,
    mac: string
): 'ok' | 'drop' | 'errdisable' {
    const st = sw.interfaces[iface];
    if (!st) {
        return 'ok';
    }
    const ps = st.portSecurity;
    if (!ps.enabled) {
        return 'ok';
    }
    const macLower = mac.toLowerCase();
    if (ps.staticMacs.includes(macLower) || ps.stickyMacs.includes(macLower) || ps.learnedMacs.includes(macLower)) {
        ps.lastSource = macLower;
        return 'ok';
    }
    const total = ps.staticMacs.length + ps.stickyMacs.length + ps.learnedMacs.length;
    if (total < ps.maximum) {
        if (ps.sticky) {
            ps.stickyMacs.push(macLower);
        } else {
            ps.learnedMacs.push(macLower);
        }
        ps.lastSource = macLower;
        return 'ok';
    }
    // Violation: one more MAC than the port allows.
    ps.lastSource = macLower;
    if (ps.violation === 'protect') {
        return 'drop';
    }
    ps.violations++;
    if (ps.violation === 'restrict') {
        ps.violatedRestrict = true;
        return 'drop';
    }
    ps.violatedShutdown = true;
    ps.status = 'Secure-shutdown';
    st.shutdown = true; // err-disabled
    return 'errdisable';
}

function portSecurityTotal(ps: PortSecurityState): number {
    return ps.staticMacs.length + ps.stickyMacs.length + ps.learnedMacs.length;
}

// Byte-matched by the static Lab 6 verify output when steps 1-5 are done.
export function renderPortSecurity(sw: SwitchState): string[] {
    const lines = [
        'Secure Port  MaxSecureAddr  CurrentAddr  SecurityViolation  Security Action',
        '                (Count)       (Count)          (Count)',
        '---------------------------------------------------------------------------'
    ];
    let totalAddrs = 0;
    for (const iface of PHYSICAL_IFACES) {
        const ps = sw.interfaces[iface].portSecurity;
        if (!ps.enabled) {
            continue;
        }
        const total = portSecurityTotal(ps);
        totalAddrs += total;
        const action = ps.violation === 'shutdown' ? 'Shutdown' : ps.violation === 'restrict' ? 'Restrict' : 'Protect';
        lines.push(
            `${iface.padEnd(13)}${String(ps.maximum).padEnd(17)}${String(total).padEnd(15)}${String(ps.violations).padEnd(21)}${action}`
        );
    }
    lines.push('---------------------------------------------------------------------------');
    lines.push(`Total Addresses in System (excluding one mac per port)     : ${totalAddrs}`);
    lines.push('Max Addresses limit in System (excluding one mac per port) : 8192');
    return lines;
}

export function renderPortSecurityInterface(sw: SwitchState, iface: string): string[] {
    const st = sw.interfaces[iface];
    if (!st) {
        return [`% Interface ${iface} does not exist on this switch (Fa0/1-4, Gi0/1-2).`];
    }
    const ps = st.portSecurity;
    if (!ps.enabled) {
        return [`Port security is not enabled on ${displayIface(iface)}.`];
    }
    const action = ps.violation === 'shutdown' ? 'Shutdown' : ps.violation === 'restrict' ? 'Restrict' : 'Protect';
    const last = ps.lastSource ? `${ps.lastSource}:${st.accessVlan}` : '0000.0000.0000:0';
    return [
        'Port Security              : Enabled',
        `Port Status                : ${ps.status}`,
        `Violation Mode             : ${action}`,
        'Aging Time                 : 0 mins',
        'Aging Type                 : Absolute',
        'SecureStatic Address Aging : Disabled',
        `Maximum MAC Addresses      : ${ps.maximum}`,
        `Total MAC Addresses        : ${portSecurityTotal(ps)}`,
        `Configured MAC Addresses   : ${ps.staticMacs.length}`,
        `Sticky MAC Addresses       : ${ps.stickyMacs.length}`,
        `Last Source Address:Vlan   : ${last}`,
        `Security Violation Count   : ${ps.violations}`
    ];
}

export function renderPortSecurityAddress(sw: SwitchState): string[] {
    const lines = [
        'Secure Mac Address Table',
        '-----------------------------------------------------------------------------',
        'Vlan    Mac Address       Type                Ports   Remaining Age',
        '                                                                (mins)',
        '----    -----------       ----                -----   -------------'
    ];
    let totalAddrs = 0;
    for (const iface of PHYSICAL_IFACES) {
        const st = sw.interfaces[iface];
        const ps = st.portSecurity;
        if (!ps.enabled) {
            continue;
        }
        const rows: [string, string][] = [
            ...ps.staticMacs.map((m): [string, string] => [m, 'SecureConfigured']),
            ...ps.stickyMacs.map((m): [string, string] => [m, 'SecureSticky']),
            ...ps.learnedMacs.map((m): [string, string] => [m, 'SecureDynamic'])
        ];
        totalAddrs += rows.length;
        for (const [mac, type] of rows.sort((a, b) => a[0].localeCompare(b[0]))) {
            lines.push(
                `${String(st.accessVlan).padEnd(8)}${mac.padEnd(20)}${type.padEnd(20)}${iface.padEnd(8)}-`
            );
        }
    }
    lines.push('-----------------------------------------------------------------------------');
    lines.push(`Total Addresses in System (excluding one mac per port)     : ${totalAddrs}`);
    lines.push('Max Addresses limit in System (excluding one mac per port) : 8192');
    return lines;
}

export function renderSpanningTree(sw: SwitchState, peer: SwitchState | null, vlanArg?: number): string[] {
    const vlans =
        vlanArg !== undefined
            ? [vlanArg]
            : Object.keys(sw.vlans)
                  .map(Number)
                  .filter((v) => v < 1002)
                  .sort((a, b) => a - b);
    const lines: string[] = [];
    for (const vlan of vlans) {
        if (!sw.vlans[vlan]) {
            lines.push(`% Spanning tree instance for VLAN ${vlan} does not exist.`);
            continue;
        }
        const root = rootSwitch(sw, peer, vlan);
        const proto = sw.stpMode === 'rapid-pvst' ? 'rstp' : 'ieee';
        const rootPrio = stpPriority(root, vlan);
        const bridgePrio = stpPriority(sw, vlan);
        lines.push(`VLAN${String(vlan).padStart(4, '0')}`);
        lines.push(`  Spanning tree enabled protocol ${proto}`);
        lines.push(`  Root ID    Priority    ${rootPrio}`);
        lines.push(`             Address     ${root.mac}`);
        if (root === sw) {
            lines.push('             This bridge is the root');
        }
        lines.push(`  Bridge ID  Priority    ${bridgePrio}`);
        lines.push(`             Address     ${sw.mac}`);
        lines.push('');
        lines.push('Interface        Role Sts Cost      Prio.Nbr Type');
        lines.push('---------------- ---- --- --------- -------- --------------------------------');
        const ports = stpPorts(sw, vlan);
        const rootIsPeer = root !== sw;
        for (const iface of ports) {
            const st = sw.interfaces[iface];
            const isTrunk = st.mode === 'trunk';
            // With one trunk link between two switches, the non-root switch's
            // trunk port faces the root.
            const role = rootIsPeer && isTrunk ? 'Root' : 'Desg';
            const cost = iface.startsWith('Fa') ? 19 : 4;
            const prioNbr = `128.${portNumber(iface)}`;
            const type = st.portfast ? 'Edge P2p' : 'P2p';
            lines.push(
                `${iface.padEnd(17)}${role.padEnd(5)}${'FWD'.padEnd(4)}${String(cost).padEnd(10)}${prioNbr.padEnd(9)}${type}`
            );
        }
        lines.push('');
    }
    // Drop the trailing blank line.
    if (lines.length && lines[lines.length - 1] === '') {
        lines.pop();
    }
    return lines;
}

export function sviUp(sw: SwitchState, vlan: number): boolean {
    const svi = sw.svis[vlan];
    if (!svi || svi.shutdown) {
        return false;
    }
    if (!sw.vlans[vlan]) {
        return false;
    }
    // An SVI comes up when at least one port in the VLAN (or a trunk carrying
    // it) is up.
    return stpPorts(sw, vlan).length > 0 || vlan === 1;
}

export function renderIpInterfaceBrief(sw: SwitchState, cross?: CrossMap): string[] {
    const lines: string[] = [
        `${'Interface'.padEnd(24)}${'IP-Address'.padEnd(16)}${'OK?'.padEnd(4)}${'Method'.padEnd(7)}${'Status'.padEnd(21)}Protocol`
    ];
    for (const iface of PHYSICAL_IFACES) {
        const st = sw.interfaces[iface];
        // A link down on the far end (or a speed/duplex mismatch) shows
        // 'down' / 'down' here, not 'administratively down' — the pack's
        // Lab 17 steps 20-25.
        const up = switchLinkUp(sw, iface, cross);
        const status = st.shutdown ? 'administratively down' : up ? 'up' : 'down';
        const protocol = up ? 'up' : 'down';
        lines.push(
            `${displayIface(iface).padEnd(24)}${'unassigned'.padEnd(16)}${'YES'.padEnd(4)}${'unset'.padEnd(7)}${status.padEnd(21)}${protocol}`
        );
    }
    const sviIds = Object.keys(sw.svis)
        .map(Number)
        .sort((a, b) => a - b);
    for (const vlan of sviIds) {
        const svi = sw.svis[vlan];
        const up = sviUp(sw, vlan);
        const status = svi.shutdown ? 'administratively down' : up ? 'up' : 'down';
        const protocol = up ? 'up' : 'down';
        const ip = svi.ip ?? 'unassigned';
        const method = svi.ip ? 'manual' : 'unset';
        lines.push(
            `${`Vlan${vlan}`.padEnd(24)}${ip.padEnd(16)}${'YES'.padEnd(4)}${method.padEnd(7)}${status.padEnd(21)}${protocol}`
        );
    }
    return lines;
}

export function renderInterfacesStatus(sw: SwitchState, cross?: CrossMap): string[] {
    const lines: string[] = [
        `${'Port'.padEnd(10)}${'Name'.padEnd(19)}${'Status'.padEnd(13)}${'Vlan'.padEnd(11)}${'Duplex'.padEnd(9)}${'Speed'.padEnd(7)}Type`
    ];
    for (const iface of PHYSICAL_IFACES) {
        const st = sw.interfaces[iface];
        // 'notconnect' when the link is down on the far end or the
        // speed/duplex does not agree (Lab 17 steps 20-25); 'connected'
        // only when the link is actually up.
        const linkUp = switchLinkUp(sw, iface, cross);
        const status =
            st.portSecurity.enabled && st.portSecurity.status === 'Secure-shutdown'
                ? 'err-disabled'
                : st.shutdown
                  ? 'disabled'
                  : linkUp
                    ? 'connected'
                    : 'notconnect';
        const vlan = st.mode === 'trunk' ? 'trunk' : String(st.accessVlan);
        // Manual settings print without the 'a-' (auto-negotiated) prefix.
        const duplex = st.duplex === 'auto' ? 'a-full' : st.duplex;
        const speed =
            st.speed === 'auto' ? (iface.startsWith('Fa') ? 'a-100' : 'a-1000') : String(st.speed);
        const type = iface.startsWith('Fa') ? '10/100BaseTX' : '10/100/1000BaseTX';
        lines.push(
            `${iface.padEnd(10)}${(st.description ?? '').padEnd(19)}${status.padEnd(13)}${vlan.padEnd(11)}${duplex.padEnd(9)}${speed.padEnd(7)}${type}`
        );
    }
    for (const n of Object.keys(sw.portChannels)
        .map(Number)
        .sort((a, b) => a - b)) {
        const po = sw.portChannels[n];
        const status = po.shutdown ? 'disabled' : 'connected';
        const vlan = po.mode === 'trunk' ? 'trunk' : String(po.accessVlan);
        const { speed } = portChannelSpeed(sw, n);
        lines.push(
            `${`Po${n}`.padEnd(10)}${(po.description ?? '').padEnd(19)}${status.padEnd(13)}${vlan.padEnd(11)}${'a-full'.padEnd(9)}${`a-${speed.replace('Mb/s', '')}`.padEnd(7)}EtherChannel`
        );
    }
    return lines;
}

export function renderInterfaceDetail(sw: SwitchState, iface: string, cross?: CrossMap): string[] {
    const st = sw.interfaces[iface];
    const up = switchLinkUp(sw, iface, cross);
    const mac = `0001.42aa.10${String(portNumber(iface)).padStart(2, '0')}`;
    // Negotiated speed/duplex when 'auto'; the configured value when set
    // manually (Lab 17 steps 11, 20-25).
    const effSpeed = negotiatedSpeed(iface, st.speed);
    const effDuplex = st.duplex === 'half' ? 'Half' : 'Full';
    const speed = `${effSpeed}Mb/s`;
    const media = iface.startsWith('Fa') ? '10/100BaseTX' : '10/100/1000BaseTX';
    const lines: string[] = [
        `${displayIface(iface)} is ${st.shutdown ? 'administratively down' : up ? 'up' : 'down'}, line protocol is ${up ? 'up' : 'down'}`,
        `  Hardware is ${iface.startsWith('Fa') ? 'Fast Ethernet' : 'Gigabit Ethernet'}, address is ${mac} (bia ${mac})`
    ];
    if (st.description) {
        lines.push(`  Description: ${st.description}`);
    }
    lines.push(
        `  MTU 1500 bytes, BW ${effSpeed * 1000} Kbit, DLY 100 usec,`,
        '     reliability 255/255, txload 1/255, rxload 1/255',
        '  Encapsulation ARPA, loopback not set',
        '  Keepalive set (10 sec)',
        `  ${effDuplex}-duplex, ${speed}, media type is ${media}`,
        '  input flow-control is off, output flow-control is unsupported',
        '  ARP type: ARPA, ARP Timeout 04:00:00',
        '  Last input never, output 00:00:01, output hang never',
        '  Last clearing of "show interface" counters never',
        '  Input queue: 0/75/0/0 (size/max/drops/flushes); Total output drops: 0',
        '  Queueing strategy: fifo',
        '  Output queue: 0/40 (size/max)',
        '  5 minute input rate 0 bits/sec, 0 packets/sec',
        '  5 minute output rate 0 bits/sec, 0 packets/sec',
        '     0 packets input, 0 bytes, 0 no buffer',
        '     Received 0 broadcasts (0 multicasts)',
        '     0 runts, 0 giants, 0 throttles',
        '     0 input errors, 0 CRC, 0 frame, 0 overrun, 0 ignored',
        '     0 watchdog, 0 multicast, 0 pause input',
        '     0 input packets with dribble condition detected',
        '     0 packets output, 0 bytes, 0 underruns',
        '     0 output errors, 0 collisions, 0 interface resets',
        '     0 babbles, 0 late collision, 0 deferred',
        '     0 lost carrier, 0 no carrier, 0 PAUSE output',
        '     0 output buffer failures, 0 output buffers swapped out'
    );
    return lines;
}

export function renderRunningConfig(sw: SwitchState): string[] {
    const body: string[] = [];
    body.push('version 15.0');
    body.push('no service pad');
    body.push('service timestamps debug datetime msec');
    body.push('service timestamps log datetime msec');
    body.push(sw.passwordEncryption ? 'service password-encryption' : 'no service password-encryption');
    body.push('!');
    body.push(`hostname ${sw.hostname}`);
    body.push('!');
    if (!sw.domainLookup) {
        body.push('no ip domain-lookup');
    }
    if (!sw.cdpRun) {
        body.push('no cdp run');
    }
    if (sw.enableSecret) {
        body.push('enable secret 5 $1$mERr$Hx5aQ3qK7k8J9x0y1z2a3b4');
    }
    body.push('!');
    if (sw.stpMode === 'rapid-pvst') {
        body.push('spanning-tree mode rapid-pvst');
    }
    for (const vlan of Object.keys(sw.stpPriority)
        .map(Number)
        .sort((a, b) => a - b)) {
        body.push(`spanning-tree vlan ${vlan} priority ${sw.stpPriority[vlan]}`);
    }
    // VLAN names (only user VLANs that were created in this lab).
    for (const vlan of Object.keys(sw.vlans)
        .map(Number)
        .sort((a, b) => a - b)) {
        if (vlan === 1 || vlan >= 1002) {
            continue;
        }
        body.push('!');
        body.push(`vlan ${vlan}`);
        if (sw.vlans[vlan].name) {
            body.push(` name ${sw.vlans[vlan].name}`);
        }
    }
    body.push('!');
    // Physical interfaces — only blocks that differ from factory default.
    for (const iface of PHYSICAL_IFACES) {
        const st = sw.interfaces[iface];
        const lines: string[] = [];
        if (st.description) {
            lines.push(` description ${st.description}`);
        }
        if (st.channelGroup !== null) {
            lines.push(` channel-group ${st.channelGroup} mode ${st.channelMode}`);
        }
        if (st.mode === 'access') {
            lines.push(' switchport mode access');
        } else if (st.mode === 'trunk') {
            lines.push(' switchport mode trunk');
        }
        if (st.accessVlan !== 1 && st.mode !== 'trunk') {
            lines.push(` switchport access vlan ${st.accessVlan}`);
        }
        if (st.mode === 'trunk') {
            if (st.trunkAllowed !== 'all') {
                lines.push(` switchport trunk allowed vlan ${st.trunkAllowed.join(',')}`);
            }
            if (st.nativeVlan !== 1) {
                lines.push(` switchport trunk native vlan ${st.nativeVlan}`);
            }
        }
        if (st.portfast) {
            lines.push(' spanning-tree portfast');
        }
        if (st.bpduguard) {
            lines.push(' spanning-tree bpduguard enable');
        }
        // Lab 17: manual speed/duplex and per-interface CDP, only when set.
        if (st.speed !== 'auto') {
            lines.push(` speed ${st.speed}`);
        }
        if (st.duplex !== 'auto') {
            lines.push(` duplex ${st.duplex}`);
        }
        if (!st.cdpEnable) {
            lines.push(' no cdp enable');
        }
        const ps = st.portSecurity;
        if (ps.enabled) {
            lines.push(' switchport port-security');
            if (ps.maximum !== 1) {
                lines.push(` switchport port-security maximum ${ps.maximum}`);
            }
            for (const m of ps.staticMacs) {
                lines.push(` switchport port-security mac-address ${m}`);
            }
            if (ps.sticky) {
                for (const m of ps.stickyMacs) {
                    lines.push(` switchport port-security mac-address sticky ${m}`);
                }
            }
            if (ps.violation !== 'shutdown') {
                lines.push(` switchport port-security violation ${ps.violation}`);
            }
        }
        if (st.shutdown) {
            lines.push(' shutdown');
        }
        if (lines.length > 0) {
            body.push(`interface ${displayIface(iface)}`);
            body.push(...lines);
            body.push('!');
        }
    }
    // Port-channel interfaces.
    for (const n of Object.keys(sw.portChannels)
        .map(Number)
        .sort((a, b) => a - b)) {
        const po = sw.portChannels[n];
        const lines: string[] = [];
        if (po.description) {
            lines.push(` description ${po.description}`);
        }
        if (po.mode === 'access') {
            lines.push(' switchport mode access');
        } else if (po.mode === 'trunk') {
            lines.push(' switchport mode trunk');
        }
        if (po.accessVlan !== 1 && po.mode !== 'trunk') {
            lines.push(` switchport access vlan ${po.accessVlan}`);
        }
        if (po.mode === 'trunk') {
            if (po.trunkAllowed !== 'all') {
                lines.push(` switchport trunk allowed vlan ${po.trunkAllowed.join(',')}`);
            }
            if (po.nativeVlan !== 1) {
                lines.push(` switchport trunk native vlan ${po.nativeVlan}`);
            }
        }
        if (po.portfast) {
            lines.push(' spanning-tree portfast');
        }
        if (po.bpduguard) {
            lines.push(' spanning-tree bpduguard enable');
        }
        if (po.shutdown) {
            lines.push(' shutdown');
        }
        body.push(`interface Port-channel${n}`);
        body.push(...lines);
        body.push('!');
    }
    // SVIs. VLAN 1 is the default and is skipped unless it carries an
    // address (Lab 12 manages SW2 on VLAN 1, so it must show up there).
    for (const vlan of Object.keys(sw.svis)
        .map(Number)
        .sort((a, b) => a - b)) {
        const svi = sw.svis[vlan];
        if (vlan === 1 && !svi.ip) {
            continue;
        }
        body.push(`interface Vlan${vlan}`);
        if (svi.ip && svi.mask) {
            body.push(` ip address ${svi.ip} ${svi.mask}`);
        }
        if (!svi.shutdown) {
            body.push(' no shutdown');
        }
        body.push('!');
    }
    if (sw.defaultGateway) {
        body.push(`ip default-gateway ${sw.defaultGateway}`);
        body.push('!');
    }
    const pwLine = (pw: string | null) =>
        pw === null ? null : sw.passwordEncryption ? ' password 7 0822455D0A16' : ` password ${pw}`;
    body.push('line con 0');
    const conPw = pwLine(sw.consolePassword);
    if (conPw) {
        body.push(conPw);
    }
    if (sw.consoleLogin) {
        body.push(' login');
    }
    body.push('line vty 0 4');
    const vtyPw = pwLine(sw.vtyPassword);
    if (vtyPw) {
        body.push(vtyPw);
    }
    if (sw.vtyLogin) {
        body.push(' login');
    }
    if (sw.vtyTransport !== 'all') {
        body.push(` transport input ${sw.vtyTransport}`);
    }
    body.push('!');
    body.push('end');
    const text = body.join('\n');
    return ['Building configuration...', '', `Current configuration : ${text.length} bytes`, '!', ...body];
}

// End hosts attached to this switch (and, via the trunk, the peer's hosts).
// MAC learning is derived: a host is learned on its access port when that
// port is up and in the right VLAN; a host on the other switch is learned
// via the trunk when the trunk is up and carries the VLAN. Single-switch
// labs have no peer, so only local hosts can be learned.
export function renderMacAddressTable(sw: SwitchState, peer: SwitchState | null, vlanArg?: number): string[] {
    const rows: { vlan: number; mac: string; port: string }[] = [];
    const learnLocal = (host: AttachedHost) => {
        if (vlanArg !== undefined && host.vlan !== vlanArg) {
            return;
        }
        const st = sw.interfaces[host.port];
        if (!st || st.shutdown || st.mode === 'trunk' || st.accessVlan !== host.vlan) {
            return;
        }
        rows.push({ vlan: host.vlan, mac: host.mac, port: host.port });
    };
    const learnRemote = (host: AttachedHost) => {
        if (!peer) {
            return;
        }
        if (vlanArg !== undefined && host.vlan !== vlanArg) {
            return;
        }
        const mine = sw.interfaces['Gi0/1'];
        const theirs = peer.interfaces['Gi0/1'];
        const carries = (st: IfaceState) =>
            st.mode === 'trunk' && (st.trunkAllowed === 'all' || st.trunkAllowed.includes(host.vlan));
        const peerSt = peer.interfaces[host.port];
        if (
            mine &&
            theirs &&
            !mine.shutdown &&
            !theirs.shutdown &&
            carries(mine) &&
            carries(theirs) &&
            peerSt &&
            !peerSt.shutdown &&
            peerSt.mode !== 'trunk' &&
            peerSt.accessVlan === host.vlan
        ) {
            rows.push({ vlan: host.vlan, mac: host.mac, port: 'Gi0/1' });
        }
    };
    for (const host of sw.macHosts) {
        learnLocal(host);
    }
    for (const host of peer?.macHosts ?? []) {
        learnRemote(host);
    }
    const lines = [
        '          Mac Address Table',
        '-------------------------------------------',
        'Vlan    Mac Address       Type        Ports',
        '----    -----------       --------    -----'
    ];
    for (const r of rows.sort((a, b) => a.vlan - b.vlan || a.mac.localeCompare(b.mac))) {
        lines.push(`${String(r.vlan).padStart(4)}    ${r.mac}    DYNAMIC     ${r.port}`);
    }
    lines.push(`Total Mac Addresses for this criterion: ${rows.length}`);
    return lines;
}

// Effective link state for a cabled interface (Lab 17): up only when this
// interface is not shut down, the peer interface (from the cross map) is
// not shut down, and speed/duplex agree. Interfaces with no CDP link
// (every other lab) use the local shutdown flag only. `cross` is absent
// in harness calls that do not model the peer — those fall back to local.
export function switchLinkUp(sw: SwitchState, iface: string, cross?: CrossMap): boolean {
    const st = sw.interfaces[iface];
    if (!st || st.shutdown) {
        return false;
    }
    const link = sw.cdpLinks.find((l) => l.localIface === iface);
    if (!link || !cross) {
        return true;
    }
    const peer = cross[link.peerId];
    if (!peer) {
        return true;
    }
    const pif = peer.ifaces[link.peerIface];
    if (!pif || pif.shutdown) {
        return false;
    }
    return linkCompatible(st.speed, st.duplex, pif.speed, pif.duplex);
}

// `show cdp neighbors`. When the lab defines fixed CDP adjacencies
// (Lab 17), neighbors come from those links via the shared helper — a
// neighbor is shown only when CDP can actually flow. Otherwise (Labs
// 1–16) the old render applies: the peer switch on Gi0/1 with a fixed
// representative holdtime of 148 seconds.
export function renderCdpNeighbors(sw: SwitchState, peer: SwitchState | null, cross?: CrossMap): string[] {
    const lines = [
        'Capability Codes: R - Router, T - Trans Bridge, B - Source Route Bridge',
        '                  S - Switch, H - Host, I - IGMP, r - Repeater, P - Phone,',
        '                  D - Remote, C - CVTA, M - Two-port Mac Relay',
        '',
        'Device ID        Local Intrfce     Holdtme    Capability  Platform  Port ID'
    ];
    if (sw.cdpLinks.length > 0) {
        lines.push(...cdpNeighborRows(sw, cross));
        return lines;
    }
    const linkUp = !!peer && !sw.interfaces['Gi0/1'].shutdown && !peer.interfaces['Gi0/1'].shutdown;
    if (linkUp && peer) {
        lines.push(
            `${peer.hostname.padEnd(17)}${'Gig 0/1'.padEnd(18)}${'148'.padEnd(11)}${'S I'.padEnd(12)}${'WS-C2960'.padEnd(10)}Gig 0/1`
        );
    }
    return lines;
}

// `ping` from a switch (Lab 17): the switch can ping its own SVI address
// and any device on a connected, up SVI subnet whose interface is up
// (the routers on 10.10.10.0/24). Anything else is not a modeled host —
// the echo fails with the standard IOS transcript, never a fake reply.
export function switchPing(sw: SwitchState, cross: CrossMap | undefined, target: string): { lines: string[]; ok: boolean } {
    const lines = ['Type escape sequence to abort.', `Sending 5, 100-byte ICMP Echos to ${target}, timeout is 2 seconds:`];
    let ok = false;
    for (const [vlan, svi] of Object.entries(sw.svis)) {
        if (svi.ip === target && sviUp(sw, Number(vlan))) {
            ok = true;
        }
    }
    if (!ok) {
        for (const [vlan, svi] of Object.entries(sw.svis)) {
            if (!svi.ip || !svi.mask || !sviUp(sw, Number(vlan))) {
                continue;
            }
            if (networkOf(target, svi.mask) !== networkOf(svi.ip, svi.mask)) {
                continue;
            }
            for (const dev of Object.values(cross ?? {})) {
                for (const st of Object.values(dev.ifaces)) {
                    if (st.ip === target && !st.shutdown) {
                        ok = true;
                    }
                }
            }
        }
    }
    if (ok) {
        lines.push('!!!!!');
        // The pack's Lab 17 step 8 reports min/avg/max 1/2/8 ms.
        lines.push('Success rate is 100 percent (5/5), round-trip min/avg/max = 1/2/8 ms');
    } else {
        lines.push('.....');
        lines.push('Success rate is 0 percent (0/5)');
    }
    return { lines, ok };
}

export function renderLldpNeighbors(sw: SwitchState, peer: SwitchState | null): string[] {
    const lines = [
        'Capability codes:',
        '    (R) Router, (B) Bridge, (T) Telephone, (C) DOCSIS Cable Device',
        '    (W) WLAN Access Point, (P) Repeater, (S) Station, (O) Other',
        '',
        'Device ID           Local Intf     Hold-time  Capability      Port ID'
    ];
    const linkUp = !!peer && !sw.interfaces['Gi0/1'].shutdown && !peer.interfaces['Gi0/1'].shutdown;
    if (linkUp && peer) {
        lines.push(`${peer.hostname.padEnd(20)}${'Gi0/1'.padEnd(15)}${'120'.padEnd(11)}${'B'.padEnd(16)}Gi0/1`);
    }
    return lines;
}

export function renderSpanningTreeSummary(sw: SwitchState, peer: SwitchState | null): string[] {
    const mode = sw.stpMode === 'rapid-pvst' ? 'rapid-pvst' : 'pvst';
    const roots = Object.keys(sw.vlans)
        .map(Number)
        .filter((v) => v < 1002 && isRoot(sw, peer, v))
        .map((v) => `VLAN${String(v).padStart(4, '0')}`);
    return [
        `Switch is in ${mode} mode`,
        `Root bridge for:${roots.length ? ' ' + roots.join(', ') : ''}`,
        'Extended system ID is enabled',
        'Portfast Default is disabled',
        'PortFast BPDU Guard Default is disabled',
        'Portfast BPDU Filter Default is disabled',
        'Loopguard Default is disabled',
        'EtherChannel misconfig guard is disabled',
        'UplinkFast is disabled',
        'BackboneFast is disabled',
        'Configured Pathcost method used is short'
    ];
}

export function renderVlanId(sw: SwitchState, id: number): string[] {
    if (!sw.vlans[id]) {
        return [`% VLAN ${id} not found in current VLAN database.`];
    }
    const lines = [
        'VLAN Name                             Status    Ports',
        '---- -------------------------------- --------- -------------------------------'
    ];
    const v = sw.vlans[id];
    const status = id === 1002 || id === 1003 ? 'act/unsup' : 'active';
    let ports = '';
    if (status === 'active') {
        ports = PHYSICAL_IFACES.filter((iface) => {
            const st = sw.interfaces[iface];
            return st.mode !== 'trunk' && st.accessVlan === id;
        }).join(', ');
    }
    lines.push(`${String(id).padEnd(5)}${(v.name ?? '').padEnd(33)}${status.padEnd(10)}${ports}`.trimEnd());
    return lines;
}

export function renderSviDetail(sw: SwitchState, vlan: number): string[] {
    const svi = sw.svis[vlan];
    const up = sviUp(sw, vlan);
    const status = svi.shutdown ? 'administratively down' : up ? 'up' : 'down';
    const proto = up ? 'up' : 'down';
    const lines = [
        `Vlan${vlan} is ${status}, line protocol is ${proto}`,
        `  Hardware is EtherSVI, address is ${sw.mac} (bia ${sw.mac})`
    ];
    if (svi.ip && svi.mask) {
        lines.push(`  Internet address is ${svi.ip}/${prefixLen(svi.mask)}`);
    }
    lines.push(
        '  MTU 1500 bytes, BW 1000000 Kbit, DLY 10 usec,',
        '     reliability 255/255, txload 1/255, rxload 1/255',
        '  Encapsulation ARPA, loopback not set',
        '  ARP type: ARPA, ARP Timeout 04:00:00',
        '  Last input never, output never, output hang never',
        '  Last clearing of "show interface" counters never',
        '  Input queue: 0/75/0/0 (size/max/drops/flushes); Total output drops: 0',
        '  Queueing strategy: fifo',
        '  Output queue: 0/40 (size/max)',
        '  5 minute input rate 0 bits/sec, 0 packets/sec',
        '  5 minute output rate 0 bits/sec, 0 packets/sec',
        '     0 packets input, 0 bytes, 0 no buffer',
        '     Received 0 broadcasts (0 multicasts)',
        '     0 runts, 0 giants, 0 throttles',
        '     0 input errors, 0 CRC, 0 frame, 0 overrun, 0 ignored',
        '     0 watchdog, 0 multicast, 0 pause input',
        '     0 input packets with dribble condition detected',
        '     0 packets output, 0 bytes, 0 underruns',
        '     0 output errors, 0 collisions, 0 interface resets',
        '     0 babbles, 0 late collision, 0 deferred',
        '     0 lost carrier, 0 no carrier, 0 PAUSE output',
        '     0 output buffer failures, 0 output buffers swapped out'
    );
    return lines;
}

export function renderInterfaces(sw: SwitchState, cross?: CrossMap): string[] {
    const out: string[] = [];
    for (const iface of PHYSICAL_IFACES) {
        out.push(...renderInterfaceDetail(sw, iface, cross));
        out.push('');
    }
    for (const vlan of Object.keys(sw.svis)
        .map(Number)
        .sort((a, b) => a - b)) {
        out.push(...renderSviDetail(sw, vlan));
        out.push('');
    }
    if (out.length && out[out.length - 1] === '') {
        out.pop();
    }
    return out;
}

// `show version`. The uptime is a fixed representative value — the sim
// has no clock — but the hostname is the configured one, as on a real
// device (Lab 17's pack step 12 reads the version on SW1).
export function renderVersion(sw: SwitchState): string[] {
    return [
        'Cisco IOS Software, C2960 Software (C2960-LANBASEK9-M), Version 15.0(2)SE, RELEASE SOFTWARE (fc1)',
        'Technical Support: http://www.cisco.com/techsupport',
        'Copyright (c) 1986-2012 by Cisco Systems, Inc.',
        '',
        `${sw.hostname} uptime is 12 minutes`,
        'System returned to ROM by power-on',
        'System image file is "flash:/c2960-lanbasek9-mz.150-2.SE.bin"',
        '',
        'Configuration register is 0xF'
    ];
}

// Switchport commands are meaningless on an SVI.
function sviGuard(h: HandlerCtx<SwitchState>): HandlerResult | null {
    if (h.ctx.svi !== null) {
        return { out: [`% Switchport commands cannot be used on interface Vlan${h.ctx.svi}.`] };
    }
    return null;
}

// Targets of an interface-mode command: the port-channel being configured,
// or the physical interfaces in ctx. Port-channels share the switchport
// fields of a physical interface, so one helper serves both.
function ifTargets(h: HandlerCtx<SwitchState>): (IfaceState | PortChannelState)[] {
    if (h.ctx.po !== null) {
        const po = h.dev.portChannels[h.ctx.po];
        return po ? [po] : [];
    }
    return h.ctx.ifaces.map((i) => h.dev.interfaces[i]);
}

function ifTargetNames(h: HandlerCtx<SwitchState>): string[] {
    if (h.ctx.po !== null) {
        return [`Port-channel${h.ctx.po}`];
    }
    return h.ctx.ifaces.map((i) => displayIface(i));
}

// Port security and channel-group are meaningless on a port-channel / SVI.
function poGuard(h: HandlerCtx<SwitchState>, what: string): HandlerResult | null {
    if (h.ctx.po !== null) {
        return { out: [`% ${what} cannot be configured on a port-channel interface.`] };
    }
    return null;
}

function parseInterfaceSpec(
    rest: string
): { kind: 'single' | 'range'; ifaces: string[] } | { kind: 'svi'; vlan: number } | { kind: 'po'; n: number } | { error: string } {
    const s = rest.trim();
    // Port-channel interfaces: `interface port-channel 1` or `interface po1`.
    const poMatch = s.match(/^(?:port-channel|po)\s*(\d+)$/i);
    if (poMatch) {
        const n = parseInt(poMatch[1], 10);
        if (n < 1 || n > 64) {
            return { error: `% Invalid port-channel number ${poMatch[1]} (1-64).` };
        }
        return { kind: 'po', n };
    }
    if (/^r(a(n(g(e)?)?)?)?$/i.test(s) || /^v(l(a(n)?)?)?$/i.test(s)) {
        return { error: '% Incomplete command.' };
    }
    const rangeMatch = s.match(/^r(?:a(?:n(?:g(?:e)?)?)?)?\s+(.+)$/i);
    if (rangeMatch) {
        const spec = rangeMatch[1].trim();
        const dash = spec.match(/^([A-Za-z]+\d+\/\d+)\s*-\s*(\d+)$/);
        if (dash) {
            const base = normalizeIface(dash[1]);
            if (!base) {
                return { error: `% Invalid interface ${dash[1]}.` };
            }
            const startPort = parseInt(base.split('/')[1], 10);
            const endPort = parseInt(dash[2], 10);
            if (endPort < startPort) {
                return { error: '% Invalid interface range.' };
            }
            const prefix = base.slice(0, base.indexOf('/'));
            const ifaces: string[] = [];
            for (let p = startPort; p <= endPort; p++) {
                ifaces.push(`${prefix}/${p}`);
            }
            const bad = ifaces.find((i) => !PHYSICAL_IFACES.includes(i));
            if (bad) {
                return { error: `% Interface ${displayIface(bad)} does not exist on this switch (Fa0/1-4, Gi0/1-2).` };
            }
            return { kind: ifaces.length > 1 ? 'range' : 'single', ifaces };
        }
        const parts = spec
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean);
        const ifaces: string[] = [];
        for (const p of parts) {
            const n = normalizeIface(p);
            if (!n || !PHYSICAL_IFACES.includes(n)) {
                return { error: `% Interface ${p} does not exist on this switch (Fa0/1-4, Gi0/1-2).` };
            }
            ifaces.push(n);
        }
        if (ifaces.length === 0) {
            return { error: '% Incomplete command.' };
        }
        return { kind: ifaces.length > 1 ? 'range' : 'single', ifaces };
    }
    const vlanMatch = s.match(/^v(?:l(?:a(?:n)?)?)?\s+(\d+)$/i);
    if (vlanMatch) {
        return { kind: 'svi', vlan: parseInt(vlanMatch[1], 10) };
    }
    const n = normalizeIface(s);
    if (n) {
        if (!PHYSICAL_IFACES.includes(n)) {
            return { error: `% Interface ${displayIface(n)} does not exist on this switch (Fa0/1-4, Gi0/1-2).` };
        }
        return { kind: 'single', ifaces: [n] };
    }
    return { error: `% Invalid interface ${s}. Use Fa0/1-4, Gi0/1-2, or vlan <id>.` };
}

const IF_MODES: Mode[] = ['config-if', 'config-if-range'];

export const COMMANDS: Def<SwitchState>[] = [
    {
        modes: ['user', 'priv'],
        tokens: ['enable'],
        desc: 'Turn on privileged commands',
        run: (h) => {
            if (h.mode === 'priv') {
                return { out: [] };
            }
            if (h.dev.enableSecret) {
                // No output here: the input row shows the Password: prompt.
                return { out: [], pendingAuth: true };
            }
            return { out: [], mode: 'priv', ctx: freshCtx() };
        }
    },
    {
        modes: ['priv'],
        tokens: ['disable'],
        desc: 'Turn off privileged commands',
        run: () => ({ out: [], mode: 'user', ctx: freshCtx() })
    },
    {
        modes: ['priv'],
        tokens: ['configure', 'terminal'],
        desc: 'Enter global configuration mode',
        run: () => ({ out: [], mode: 'config', ctx: freshCtx() })
    },
    {
        modes: ['user', 'priv', 'config', 'config-if', 'config-if-range', 'config-vlan', 'config-line'],
        tokens: ['exit'],
        desc: 'Exit from the current mode',
        run: (h) => {
            switch (h.mode) {
                case 'user':
                    return { out: ['Connection closed.'], closeSession: true };
                case 'priv':
                    return { out: [], mode: 'user', ctx: freshCtx() };
                case 'config':
                    return { out: [], mode: 'priv', ctx: freshCtx() };
                default:
                    return { out: [], mode: 'config', ctx: freshCtx() };
            }
        }
    },
    {
        modes: ['user', 'priv'],
        tokens: ['logout'],
        desc: 'Exit from the console',
        run: () => ({ out: ['Connection closed.'], closeSession: true })
    },
    {
        modes: ['config', 'config-if', 'config-if-range', 'config-vlan', 'config-line'],
        tokens: ['end'],
        desc: 'Exit to privileged EXEC mode',
        run: () => ({ out: [], mode: 'priv', ctx: freshCtx() })
    },
    {
        modes: CONFIG_MODES,
        tokens: ['do', { ph: 'text', name: 'rest' }],
        desc: 'Run an EXEC command from config mode',
        run: (h) => {
            const inner = execCommand({
                dev: h.dev,
                all: h.all,
                mode: 'priv',
                ctx: freshCtx(),
                pendingAuth: false,
                raw: h.args.rest
            });
            return { out: inner.out, mode: h.mode, ctx: h.ctx, closeSession: inner.closeSession };
        }
    },
    {
        modes: ['config'],
        tokens: ['hostname', { ph: 'word', name: 'name' }],
        desc: 'Set the system name',
        run: (h) => {
            h.dev.hostname = h.args.name;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['enable', 'secret', { ph: 'word', name: 'pw' }],
        desc: 'Set the enable secret',
        run: (h) => {
            h.dev.enableSecret = h.args.pw;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['enable', 'password', { ph: 'word', name: 'pw' }],
        desc: 'Set the enable password',
        run: (h) => {
            h.dev.enableSecret = h.args.pw;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['service', 'password-encryption'],
        desc: 'Encrypt passwords in the configuration',
        run: (h) => {
            h.dev.passwordEncryption = true;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ip', 'domain-lookup'],
        desc: 'Enable DNS lookups',
        run: (h) => {
            h.dev.domainLookup = true;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ip', 'default-gateway', { ph: 'ip', name: 'gw' }],
        desc: 'Set the default gateway',
        run: (h) => {
            h.dev.defaultGateway = h.args.gw;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['banner', 'motd', { ph: 'text', name: 'text' }],
        desc: 'Set the message-of-the-day banner',
        run: (h) => {
            const t = h.args.text.trim();
            if (t.length < 2) {
                return { out: ['% Banner text must end with the delimiter.'] };
            }
            const delim = t[0];
            const close = t.indexOf(delim, 1);
            if (close === -1) {
                return { out: [`% Banner text must end with the delimiter "${delim}".`] };
            }
            h.dev.banner = t.slice(1, close).trim();
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['vlan', { ph: 'num', name: 'id' }],
        desc: 'Create or modify a VLAN',
        run: (h) => {
            const n = parseInt(h.args.id, 10);
            if (!validVlanId(n)) {
                return invalidAt(h, 1);
            }
            if (n >= 1002 && n <= 1005) {
                return { out: [`% Cannot modify reserved VLAN ${n}.`] };
            }
            if (!h.dev.vlans[n]) {
                h.dev.vlans[n] = { name: null };
            }
            return { out: [], mode: 'config-vlan', ctx: { ...freshCtx(), vlan: n } };
        }
    },
    {
        modes: ['config-vlan'],
        tokens: ['vlan', { ph: 'num', name: 'id' }],
        desc: 'Switch to another VLAN',
        run: (h) => {
            const n = parseInt(h.args.id, 10);
            if (!validVlanId(n)) {
                return invalidAt(h, 1);
            }
            if (n >= 1002 && n <= 1005) {
                return { out: [`% Cannot modify reserved VLAN ${n}.`] };
            }
            if (!h.dev.vlans[n]) {
                h.dev.vlans[n] = { name: null };
            }
            return { out: [], mode: 'config-vlan', ctx: { ...freshCtx(), vlan: n } };
        }
    },
    {
        modes: ['config-vlan'],
        tokens: ['name', { ph: 'text', name: 'name' }],
        desc: 'Name the VLAN',
        run: (h) => {
            const v = h.ctx.vlan;
            if (v === null || !h.dev.vlans[v]) {
                return invalidAt(h, 0);
            }
            h.dev.vlans[v].name = h.args.name.trim();
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['line', 'console', { ph: 'num', name: 'n' }],
        desc: 'Configure the console line',
        run: (h) => {
            if (h.args.n !== '0') {
                return invalidAt(h, 2);
            }
            return { out: [], mode: 'config-line', ctx: { ...freshCtx(), line: 'console' } };
        }
    },
    {
        modes: ['config'],
        tokens: ['line', 'vty', { ph: 'num', name: 'a' }, { ph: 'num', name: 'b' }],
        desc: 'Configure the VTY lines',
        run: (h) => {
            const a = parseInt(h.args.a, 10);
            const b = parseInt(h.args.b, 10);
            if (a < 0 || a > 15) {
                return invalidAt(h, 2);
            }
            if (b < 0 || b > 15 || b < a) {
                return invalidAt(h, 3);
            }
            return { out: [], mode: 'config-line', ctx: { ...freshCtx(), line: 'vty' } };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['password', { ph: 'word', name: 'pw' }],
        desc: 'Set the line password',
        run: (h) => {
            if (h.ctx.line === 'console') {
                h.dev.consolePassword = h.args.pw;
            } else {
                h.dev.vtyPassword = h.args.pw;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['login'],
        desc: 'Enable password checking on the line',
        run: (h) => {
            if (h.ctx.line === 'console') {
                h.dev.consoleLogin = true;
            } else {
                h.dev.vtyLogin = true;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['login', 'local'],
        desc: 'Enable local username checking on the line',
        run: (h) => {
            if (h.ctx.line === 'console') {
                h.dev.consoleLogin = true;
            } else {
                h.dev.vtyLogin = true;
            }
            return { out: [] };
        }
    },
    {
        // Real IOS accepts `interface` from config-if too (it moves to the
        // new interface); the static Lab 2/3 steps rely on that.
        modes: ['config', 'config-if'],
        tokens: [
            'interface',
            { ph: 'text', name: 'rest', help: '<interface | range <first> - <last> | vlan <id>>' }
        ],
        desc: 'Select an interface to configure',
        run: (h) => {
            const parsed = parseInterfaceSpec(h.args.rest);
            if ('error' in parsed) {
                return { out: [parsed.error] };
            }
            if (parsed.kind === 'svi') {
                const v = parsed.vlan;
                // Real IOS creates the SVI regardless; it stays down until the
                // VLAN exists (see sviUp) and at least one port in it is up.
                if (!h.dev.svis[v]) {
                    h.dev.svis[v] = { ip: null, mask: null, shutdown: true };
                }
                return { out: [], mode: 'config-if', ctx: { ...freshCtx(), ifaces: [], svi: v } };
            }
            if (parsed.kind === 'po') {
                // Real IOS creates the port-channel interface on first use.
                if (!h.dev.portChannels[parsed.n]) {
                    h.dev.portChannels[parsed.n] = freshPortChannel();
                }
                return { out: [], mode: 'config-if', ctx: { ...freshCtx(), ifaces: [], po: parsed.n } };
            }
            return {
                out: [],
                mode: parsed.ifaces.length > 1 ? 'config-if-range' : 'config-if',
                ctx: { ...freshCtx(), ifaces: parsed.ifaces }
            };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'mode', 'access'],
        desc: 'Set the port to access mode',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            for (const t of ifTargets(h)) {
                t.mode = 'access';
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'mode', 'trunk'],
        desc: 'Set the port to trunk mode',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            for (const t of ifTargets(h)) {
                t.mode = 'trunk';
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'mode', 'dynamic', 'auto'],
        desc: 'Set the port to dynamic auto (DTP)',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            for (const t of ifTargets(h)) {
                t.mode = 'dynamic-auto';
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'mode', 'dynamic', 'desirable'],
        desc: 'Set the port to dynamic desirable (DTP)',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            for (const t of ifTargets(h)) {
                t.mode = 'dynamic-auto';
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'access', 'vlan', { ph: 'num', name: 'id' }],
        desc: 'Assign the access VLAN',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            const n = parseInt(h.args.id, 10);
            if (!validVlanId(n)) {
                return invalidAt(h, 3);
            }
            const out: string[] = [];
            if (!h.dev.vlans[n]) {
                h.dev.vlans[n] = { name: null };
                out.push(`% Access VLAN does not exist. Creating vlan ${n}`);
            }
            for (const t of ifTargets(h)) {
                t.accessVlan = n;
            }
            return { out };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'trunk', 'allowed', 'vlan', { ph: 'vlanlist', name: 'list' }],
        desc: 'Set the VLANs allowed on the trunk',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            const list = parseVlanList(h.args.list);
            if (!list || list.some((v) => !validVlanId(v))) {
                return invalidAt(h, 4);
            }
            for (const t of ifTargets(h)) {
                t.trunkAllowed = list;
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'trunk', 'allowed', 'vlan', 'add', { ph: 'vlanlist', name: 'list' }],
        desc: 'Add VLANs to the trunk allowed list',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            const list = parseVlanList(h.args.list);
            if (!list || list.some((v) => !validVlanId(v))) {
                return invalidAt(h, 5);
            }
            for (const t of ifTargets(h)) {
                const cur = t.trunkAllowed;
                const base =
                    cur === 'all'
                        ? Object.keys(h.dev.vlans)
                              .map(Number)
                              .filter((v) => v < 1002)
                        : cur;
                t.trunkAllowed = [...new Set([...base, ...list])].sort((a, b) => a - b);
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'trunk', 'allowed', 'vlan', 'remove', { ph: 'vlanlist', name: 'list' }],
        desc: 'Remove VLANs from the trunk allowed list',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            const list = parseVlanList(h.args.list);
            if (!list || list.some((v) => !validVlanId(v))) {
                return invalidAt(h, 5);
            }
            for (const t of ifTargets(h)) {
                const cur = t.trunkAllowed;
                const base =
                    cur === 'all'
                        ? Object.keys(h.dev.vlans)
                              .map(Number)
                              .filter((v) => v < 1002)
                        : cur;
                t.trunkAllowed = base.filter((v) => !list.includes(v));
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'trunk', 'allowed', 'vlan', 'none'],
        desc: 'Allow no VLANs on the trunk',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            for (const t of ifTargets(h)) {
                t.trunkAllowed = [];
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'trunk', 'native', 'vlan', { ph: 'num', name: 'id' }],
        desc: 'Set the native VLAN',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            const n = parseInt(h.args.id, 10);
            if (!validVlanId(n)) {
                return invalidAt(h, 4);
            }
            for (const t of ifTargets(h)) {
                t.nativeVlan = n;
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'nonegotiate'],
        desc: 'Disable DTP negotiation',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['spanning-tree', 'portfast'],
        desc: 'Enable PortFast on the port',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            const out: string[] = [];
            const names = ifTargetNames(h);
            ifTargets(h).forEach((t, idx) => {
                t.portfast = true;
                if (t.mode === 'trunk') {
                    out.push(
                        `%Portfast has been configured on ${names[idx]} but will only have effect when the interface is in a non-trunking mode.`
                    );
                }
            });
            return { out };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['spanning-tree', 'bpduguard', 'enable'],
        desc: 'Enable BPDU Guard on the port',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            for (const t of ifTargets(h)) {
                t.bpduguard = true;
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['spanning-tree', 'bpduguard', 'disable'],
        desc: 'Disable BPDU Guard on the port',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            for (const t of ifTargets(h)) {
                t.bpduguard = false;
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['spanning-tree', 'guard', 'root'],
        desc: 'Enable Root Guard on the port',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            // Root Guard is not part of the Lab 1 checks; accepted, not modeled.
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['channel-group', { ph: 'num', name: 'n' }, 'mode', { ph: 'word', name: 'mode' }],
        desc: 'Add this port to an EtherChannel group (LACP/PAgP/static)',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            const p = poGuard(h, 'Channel-group');
            if (p) {
                return p;
            }
            const n = parseInt(h.args.n, 10);
            if (n < 1 || n > 64) {
                return invalidAt(h, 1);
            }
            const mode = h.args.mode.toLowerCase();
            if (!['active', 'passive', 'desirable', 'auto', 'on'].includes(mode)) {
                return invalidAt(h, 3);
            }
            for (const i of h.ctx.ifaces) {
                const st = h.dev.interfaces[i];
                st.channelGroup = n;
                st.channelMode = mode as ChannelMode;
            }
            if (!h.dev.portChannels[n]) {
                h.dev.portChannels[n] = freshPortChannel();
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'port-security'],
        desc: 'Enable port security on the port',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            const p = poGuard(h, 'Port security');
            if (p) {
                return p;
            }
            for (const i of h.ctx.ifaces) {
                const st = h.dev.interfaces[i];
                if (st.mode !== 'access') {
                    return {
                        out: [
                            `% Command rejected: ${displayIface(i)} is not an access port. Set switchport mode access first.`
                        ]
                    };
                }
            }
            for (const i of h.ctx.ifaces) {
                h.dev.interfaces[i].portSecurity.enabled = true;
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'port-security', 'maximum', { ph: 'num', name: 'n' }],
        desc: 'Set the maximum number of secure MAC addresses',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            const p = poGuard(h, 'Port security');
            if (p) {
                return p;
            }
            const n = parseInt(h.args.n, 10);
            if (n < 1 || n > 8192) {
                return invalidAt(h, 3);
            }
            for (const i of h.ctx.ifaces) {
                const ps = h.dev.interfaces[i].portSecurity;
                if (!ps.enabled) {
                    return { out: [`% Port security is not enabled on ${displayIface(i)}.`] };
                }
            }
            for (const i of h.ctx.ifaces) {
                h.dev.interfaces[i].portSecurity.maximum = n;
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'port-security', 'mac-address', { ph: 'word', name: 'arg' }],
        desc: 'Add a static secure MAC address, or "sticky" to learn them',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            const p = poGuard(h, 'Port security');
            if (p) {
                return p;
            }
            for (const i of h.ctx.ifaces) {
                const ps = h.dev.interfaces[i].portSecurity;
                if (!ps.enabled) {
                    return { out: [`% Port security is not enabled on ${displayIface(i)}.`] };
                }
            }
            if (h.args.arg.toLowerCase() === 'sticky') {
                // Sticky learning: dynamically learned addresses become sticky.
                for (const i of h.ctx.ifaces) {
                    const ps = h.dev.interfaces[i].portSecurity;
                    ps.sticky = true;
                    ps.stickyMacs.push(...ps.learnedMacs);
                    ps.learnedMacs = [];
                }
                return { out: [] };
            }
            const mac = h.args.arg.toLowerCase();
            if (!/^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/.test(mac)) {
                return invalidAt(h, 3);
            }
            for (const i of h.ctx.ifaces) {
                const ps = h.dev.interfaces[i].portSecurity;
                if (ps.staticMacs.includes(mac) || ps.stickyMacs.includes(mac) || ps.learnedMacs.includes(mac)) {
                    return { out: ['% Found duplicate mac-address.'] };
                }
                if (portSecurityTotal(ps) >= ps.maximum) {
                    return {
                        out: [`% Maximum number of secure MAC addresses reached on ${displayIface(i)}.`]
                    };
                }
            }
            for (const i of h.ctx.ifaces) {
                h.dev.interfaces[i].portSecurity.staticMacs.push(mac);
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'port-security', 'mac-address', 'sticky', { ph: 'word', name: 'mac' }],
        desc: 'Add one sticky secure MAC address',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            const p = poGuard(h, 'Port security');
            if (p) {
                return p;
            }
            for (const i of h.ctx.ifaces) {
                const ps = h.dev.interfaces[i].portSecurity;
                if (!ps.enabled) {
                    return { out: [`% Port security is not enabled on ${displayIface(i)}.`] };
                }
            }
            const mac = h.args.mac.toLowerCase();
            if (!/^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/.test(mac)) {
                return invalidAt(h, 4);
            }
            for (const i of h.ctx.ifaces) {
                const ps = h.dev.interfaces[i].portSecurity;
                if (ps.staticMacs.includes(mac) || ps.stickyMacs.includes(mac) || ps.learnedMacs.includes(mac)) {
                    return { out: ['% Found duplicate mac-address.'] };
                }
                if (portSecurityTotal(ps) >= ps.maximum) {
                    return {
                        out: [`% Maximum number of secure MAC addresses reached on ${displayIface(i)}.`]
                    };
                }
            }
            for (const i of h.ctx.ifaces) {
                h.dev.interfaces[i].portSecurity.stickyMacs.push(mac);
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'port-security', 'violation', { ph: 'word', name: 'mode' }],
        desc: 'Set the violation action (shutdown, restrict, protect)',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            const p = poGuard(h, 'Port security');
            if (p) {
                return p;
            }
            const mode = h.args.mode.toLowerCase();
            if (!['shutdown', 'restrict', 'protect'].includes(mode)) {
                return invalidAt(h, 3);
            }
            for (const i of h.ctx.ifaces) {
                const ps = h.dev.interfaces[i].portSecurity;
                if (!ps.enabled) {
                    return { out: [`% Port security is not enabled on ${displayIface(i)}.`] };
                }
            }
            for (const i of h.ctx.ifaces) {
                h.dev.interfaces[i].portSecurity.violation = mode as PortSecurityViolation;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['spanning-tree', 'mode', 'rapid-pvst'],
        desc: 'Use Rapid PVST+',
        run: (h) => {
            h.dev.stpMode = 'rapid-pvst';
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['spanning-tree', 'mode', 'pvst'],
        desc: 'Use PVST+',
        run: (h) => {
            h.dev.stpMode = 'pvst';
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['ip', 'address', { ph: 'ip', name: 'ip' }, { ph: 'ip', name: 'mask' }],
        desc: 'Set the interface IP address',
        run: (h) => {
            if (h.ctx.svi === null) {
                return { out: ['% IP addresses may not be configured on L2 links.'] };
            }
            h.dev.svis[h.ctx.svi].ip = h.args.ip;
            h.dev.svis[h.ctx.svi].mask = h.args.mask;
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['shutdown'],
        desc: 'Shut the interface down',
        run: (h) => {
            if (h.ctx.svi !== null) {
                h.dev.svis[h.ctx.svi].shutdown = true;
            } else {
                for (const t of ifTargets(h)) {
                    t.shutdown = true;
                }
                // Lab 17 step 7 history: Fa0/2 was shut down (transient —
                // step 8 brings it back — so record the moment it happens).
                if (h.ctx.ifaces.includes('Fa0/2')) {
                    h.dev.basicsHistory.sawFa02Shutdown = true;
                }
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['description', { ph: 'text', name: 'text' }],
        desc: 'Describe the interface',
        run: (h) => {
            if (h.ctx.svi !== null) {
                return { out: ['% Descriptions are not tracked on SVIs in this simulator.'] };
            }
            for (const t of ifTargets(h)) {
                t.description = h.args.text.trim();
            }
            return { out: [] };
        }
    },
    {
        // Lab 17 (Pack 14): manual speed/duplex. Real IOS rejects a speed
        // the hardware cannot do; 10/100/1000 are the valid values here.
        modes: IF_MODES,
        tokens: ['speed', { ph: 'num', name: 'rate' }],
        desc: 'Set the interface speed',
        run: (h) => {
            const guard = poGuard(h, 'speed');
            if (guard) {
                return guard;
            }
            if (h.ctx.svi !== null) {
                return { out: ['% Speed cannot be configured on a VLAN interface.'] };
            }
            const rate = parseInt(h.args.rate, 10);
            if (rate !== 10 && rate !== 100 && rate !== 1000) {
                return { out: [`% Speed ${rate} is not available on this interface.`] };
            }
            for (const t of ifTargets(h)) {
                (t as IfaceState).speed = rate;
            }
            return { out: [] };
        }
    },
    {
        // Lab 17 (Pack 14): manual duplex. `duplex auto` is not a real
        // IOS form — use `no duplex` to return to negotiation.
        modes: IF_MODES,
        tokens: ['duplex', { ph: 'word', name: 'mode' }],
        desc: 'Set the interface duplex mode',
        run: (h) => {
            const guard = poGuard(h, 'duplex');
            if (guard) {
                return guard;
            }
            if (h.ctx.svi !== null) {
                return { out: ['% Duplex cannot be configured on a VLAN interface.'] };
            }
            const mode = h.args.mode.toLowerCase();
            if (mode !== 'full' && mode !== 'half') {
                return { out: invalidLines(h.prompt, h.raw, 1) };
            }
            for (const t of ifTargets(h)) {
                const wasHalf = (t as IfaceState).duplex === 'half';
                (t as IfaceState).duplex = mode;
                // Lab 17 steps 9-10 history: a half-duplex setting against
                // a full-duplex peer is the mismatch that brings the link
                // down; fixing it (half -> full) brings the link back up.
                // Both are transient — step 10 undoes step 9 — so record
                // the moment each happens.
                const name = h.ctx.ifaces.find((i) => h.dev.interfaces[i] === t);
                if (name) {
                    const link = h.dev.cdpLinks.find((l) => l.localIface === name);
                    const peerDuplex = link ? h.cross?.[link.peerId]?.ifaces[link.peerIface]?.duplex : undefined;
                    if (mode === 'half' && peerDuplex === 'full') {
                        h.dev.basicsHistory.sawDuplexMismatch = true;
                    }
                    if (wasHalf && mode === 'full' && switchLinkUp(h.dev, name, h.cross)) {
                        h.dev.basicsHistory.sawDuplexFixed = true;
                    }
                }
            }
            return { out: [] };
        }
    },
    {
        // Lab 17 (Pack 14): per-interface CDP.
        modes: IF_MODES,
        tokens: ['cdp', 'enable'],
        desc: 'Enable CDP on this interface',
        run: (h) => {
            if (h.ctx.svi !== null) {
                return { out: ['% CDP cannot be configured on a VLAN interface.'] };
            }
            for (const t of ifTargets(h)) {
                (t as IfaceState).cdpEnable = true;
            }
            return { out: [] };
        }
    },
    {
        // Lab 17 (Pack 14): global CDP.
        modes: ['config'],
        tokens: ['cdp', 'run'],
        desc: 'Enable CDP',
        run: (h) => {
            h.dev.cdpRun = true;
            return { out: [] };
        }
    },
    {
        modes: ['user', 'priv'],
        tokens: ['ping', { ph: 'ip', name: 'target' }],
        desc: 'Send echo messages',
        run: (h) => {
            const { lines, ok } = switchPing(h.dev, h.cross, h.args.target);
            // Lab 17 step 3: the step is "ping the default gateway" —
            // record a successful ping to the gateway for the checklist.
            if (ok && h.dev.defaultGateway === h.args.target) {
                h.dev.pingedGateway = true;
            }
            return { out: lines };
        }
    },
    {
        modes: ['priv'],
        tokens: ['write', 'memory'],
        desc: 'Save the configuration',
        run: (h) => {
            h.dev.startupSaved = true;
            return { out: ['Building configuration...', '[OK]'] };
        }
    },
    {
        modes: ['priv'],
        tokens: ['copy', 'running-config', 'startup-config'],
        desc: 'Save the configuration',
        run: (h) => {
            h.dev.startupSaved = true;
            return { out: ['Destination filename [startup-config]? ', 'Building configuration...', '[OK]'] };
        }
    },
    {
        modes: ['priv'],
        tokens: ['reload'],
        desc: 'Reload the switch',
        run: () => ({
            out: ['This simulator does not reboot. Use "Reset lab" above the terminal to restore factory defaults.']
        })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'vlan', 'brief'],
        desc: 'Show the VLAN database',
        run: (h) => ({ out: renderVlanBrief(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'vlan'],
        desc: 'Show the VLAN database',
        run: (h) => ({ out: renderVlanBrief(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'vlan', 'id', { ph: 'num', name: 'id' }],
        desc: 'Show one VLAN',
        run: (h) => ({ out: renderVlanId(h.dev, parseInt(h.args.id, 10)) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'interfaces', 'status'],
        desc: 'Show interface status',
        run: (h) => ({ out: renderInterfacesStatus(h.dev, h.cross) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'interfaces', 'trunk'],
        desc: 'Show trunking interfaces',
        run: (h) => ({ out: renderInterfacesTrunk(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'interfaces'],
        desc: 'Show all interfaces',
        run: (h) => ({ out: renderInterfaces(h.dev, h.cross) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'interfaces', { ph: 'iface', name: 'iface' }],
        desc: 'Show one interface',
        run: (h) => {
            const n = normalizeIface(h.args.iface);
            if (!n || !PHYSICAL_IFACES.includes(n)) {
                return { out: [`% Interface ${h.args.iface} does not exist on this switch (Fa0/1-4, Gi0/1-2).`] };
            }
            return { out: renderInterfaceDetail(h.dev, n, h.cross) };
        }
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'spanning-tree'],
        desc: 'Show spanning tree for all VLANs',
        run: (h) => ({ out: renderSpanningTree(h.dev, h.peer) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'spanning-tree', 'vlan', { ph: 'num', name: 'id' }],
        desc: 'Show spanning tree for one VLAN',
        run: (h) => {
            const v = parseInt(h.args.id, 10);
            if (!validVlanId(v)) {
                return invalidAt(h, 3);
            }
            if (!h.dev.vlans[v]) {
                return { out: [`% Spanning tree instance for VLAN ${v} does not exist.`] };
            }
            return { out: renderSpanningTree(h.dev, h.peer, v) };
        }
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'spanning-tree', 'summary'],
        desc: 'Show spanning tree summary',
        run: (h) => ({ out: renderSpanningTreeSummary(h.dev, h.peer) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'cdp', 'neighbors'],
        desc: 'Show CDP neighbors',
        run: (h) => ({ out: renderCdpNeighbors(h.dev, h.peer, h.cross) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'lldp', 'neighbors'],
        desc: 'Show LLDP neighbors',
        run: (h) => ({ out: renderLldpNeighbors(h.dev, h.peer) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'mac', 'address-table'],
        desc: 'Show the MAC address table',
        run: (h) => ({ out: renderMacAddressTable(h.dev, h.peer) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'mac', 'address-table', 'vlan', { ph: 'num', name: 'id' }],
        desc: 'Show the MAC address table for one VLAN',
        run: (h) => ({ out: renderMacAddressTable(h.dev, h.peer, parseInt(h.args.id, 10)) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'etherchannel', 'summary'],
        desc: 'Show EtherChannel summary',
        run: (h) => ({ out: renderEtherchannelSummary(h.dev, h.peer) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'interfaces', 'port-channel', { ph: 'num', name: 'n' }],
        desc: 'Show one port-channel interface',
        run: (h) => ({ out: renderPortChannelDetail(h.dev, h.peer, parseInt(h.args.n, 10)) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'port-security'],
        desc: 'Show port security on all secure ports',
        run: (h) => ({ out: renderPortSecurity(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'port-security', 'interface', { ph: 'iface', name: 'iface' }],
        desc: 'Show port security on one interface',
        run: (h) => {
            const n = normalizeIface(h.args.iface);
            if (!n || !PHYSICAL_IFACES.includes(n)) {
                return { out: [`% Interface ${h.args.iface} does not exist on this switch (Fa0/1-4, Gi0/1-2).`] };
            }
            return { out: renderPortSecurityInterface(h.dev, n) };
        }
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'port-security', 'address'],
        desc: 'Show secure MAC addresses',
        run: (h) => ({ out: renderPortSecurityAddress(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'interface', 'brief'],
        desc: 'Show interface IP addresses',
        run: (h) => ({ out: renderIpInterfaceBrief(h.dev, h.cross) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'route'],
        desc: 'Show the routing table',
        run: (h) => ({
            out: h.dev.defaultGateway
                ? [
                      `Default gateway is ${h.dev.defaultGateway}`,
                      '',
                      'Host               Gateway           Last Use    Total Uses  Interface',
                      '  ICMP redirect cache is empty'
                  ]
                : [
                      'Default gateway is not set',
                      '',
                      'Host               Gateway           Last Use    Total Uses  Interface',
                      '  ICMP redirect cache is empty'
                  ]
        })
    },
    {
        modes: ['priv'],
        tokens: ['show', 'running-config'],
        desc: 'Show the running configuration',
        run: (h) => ({ out: renderRunningConfig(h.dev) })
    },
    {
        modes: ['priv'],
        tokens: ['show', 'startup-config'],
        desc: 'Show the saved configuration',
        run: (h) => {
            if (!h.dev.startupSaved) {
                return {
                    out: ['% Startup configuration has not been saved yet — use "write memory" or "copy running-config startup-config".']
                };
            }
            const full = renderRunningConfig(h.dev);
            const body = full.slice(4);
            return { out: [`Using ${body.join('\n').length} bytes`, '!', ...body] };
        }
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'version'],
        desc: 'Show the software version',
        run: (h) => ({ out: renderVersion(h.dev) })
    }
];

// Generated defs: transport input variants and spanning-tree root primary/secondary.
for (const t of ['ssh', 'telnet', 'all', 'none']) {
    COMMANDS.push({
        modes: ['config-line'],
        tokens: ['transport', 'input', t],
        desc: `Allow ${t} on this line`,
        run: (h) => {
            if (h.ctx.line !== 'vty') {
                return { out: ['% Transport input is only valid on VTY lines.'] };
            }
            h.dev.vtyTransport = t;
            return { out: [] };
        }
    });
}

for (const kind of ['primary', 'secondary'] as const) {
    COMMANDS.push({
        modes: ['config'],
        tokens: ['spanning-tree', 'vlan', { ph: 'vlanlist', name: 'list' }, 'root', kind],
        desc: `Make this switch the ${kind} root`,
        run: (h) => {
            const list = parseVlanList(h.args.list);
            if (!list) {
                return invalidAt(h, 2);
            }
            for (const v of list) {
                if (!h.dev.vlans[v]) {
                    return { out: [`% VLAN ${v} does not exist.`] };
                }
            }
            for (const v of list) {
                h.dev.stpPriority[v] = kind === 'primary' ? 24576 : 28672;
            }
            return { out: [] };
        }
    });
}

export const NO_COMMANDS: Def<SwitchState>[] = [
    {
        modes: ['config'],
        tokens: ['hostname'],
        desc: 'Reset the hostname',
        run: (h) => {
            h.dev.hostname = 'Switch';
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['enable', 'secret'],
        desc: 'Remove the enable secret',
        run: (h) => {
            h.dev.enableSecret = null;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['enable', 'password'],
        desc: 'Remove the enable password',
        run: (h) => {
            h.dev.enableSecret = null;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['service', 'password-encryption'],
        desc: 'Stop encrypting passwords',
        run: (h) => {
            h.dev.passwordEncryption = false;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['banner', 'motd'],
        desc: 'Remove the banner',
        run: (h) => {
            h.dev.banner = null;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ip', 'domain-lookup'],
        desc: 'Disable DNS lookups',
        run: (h) => {
            h.dev.domainLookup = false;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ip', 'default-gateway'],
        desc: 'Remove the default gateway',
        run: (h) => {
            h.dev.defaultGateway = null;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['vlan', { ph: 'num', name: 'id' }],
        desc: 'Delete a VLAN',
        run: (h) => {
            const n = parseInt(h.args.id, 10);
            if (n === 1 || (n >= 1002 && n <= 1005)) {
                return { out: [`% VLAN ${n} cannot be deleted.`] };
            }
            if (!h.dev.vlans[n]) {
                return { out: [`% VLAN ${n} does not exist.`] };
            }
            delete h.dev.vlans[n];
            delete h.dev.stpPriority[n];
            for (const i of PHYSICAL_IFACES) {
                if (h.dev.interfaces[i].accessVlan === n) {
                    h.dev.interfaces[i].accessVlan = 1;
                }
            }
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['spanning-tree', 'vlan', { ph: 'vlanlist', name: 'list' }, 'root'],
        desc: 'Reset the STP priority',
        run: (h) => {
            const list = parseVlanList(h.args.list);
            if (!list) {
                return invalidAt(h, 3);
            }
            for (const v of list) {
                delete h.dev.stpPriority[v];
            }
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['spanning-tree', 'mode'],
        desc: 'Reset the STP mode to PVST+',
        run: (h) => {
            h.dev.stpMode = 'pvst';
            return { out: [] };
        }
    },
    {
        // Lab 17 (Pack 14): `no speed` / `no duplex` return the interface
        // to auto-negotiation.
        modes: IF_MODES,
        tokens: ['speed'],
        desc: 'Return the speed to auto-negotiation',
        run: (h) => {
            if (h.ctx.svi !== null) {
                return { out: ['% Speed cannot be configured on a VLAN interface.'] };
            }
            for (const t of ifTargets(h)) {
                (t as IfaceState).speed = 'auto';
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['duplex'],
        desc: 'Return the duplex to auto-negotiation',
        run: (h) => {
            if (h.ctx.svi !== null) {
                return { out: ['% Duplex cannot be configured on a VLAN interface.'] };
            }
            for (const t of ifTargets(h)) {
                (t as IfaceState).duplex = 'auto';
            }
            return { out: [] };
        }
    },
    {
        // Lab 17 (Pack 14) step 14: `no cdp enable` on SW1 Fa0/1 hides R1
        // from `show cdp neighbors`.
        modes: IF_MODES,
        tokens: ['cdp', 'enable'],
        desc: 'Disable CDP on this interface',
        run: (h) => {
            if (h.ctx.svi !== null) {
                return { out: ['% CDP cannot be configured on a VLAN interface.'] };
            }
            for (const t of ifTargets(h)) {
                (t as IfaceState).cdpEnable = false;
            }
            return { out: [] };
        }
    },
    {
        // Lab 17 (Pack 14) step 15: `no cdp run` on R1, then `cdp run`
        // to flush the table.
        modes: ['config'],
        tokens: ['cdp', 'run'],
        desc: 'Disable CDP',
        run: (h) => {
            h.dev.cdpRun = false;
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['shutdown'],
        desc: 'Bring the interface up',
        run: (h) => {
            if (h.ctx.svi !== null) {
                h.dev.svis[h.ctx.svi].shutdown = false;
            } else {
                for (const t of ifTargets(h)) {
                    t.shutdown = false;
                }
                // Errdisable recovery (Lab 6): `shutdown` + `no shutdown`
                // brings a port-security-shutdown port back to Secure-up.
                // Learned secure addresses stay so the earlier verify step
                // stays true; the violation count is kept as history.
                for (const i of h.ctx.ifaces) {
                    const ps = h.dev.interfaces[i].portSecurity;
                    if (ps.enabled && ps.status === 'Secure-shutdown') {
                        ps.status = 'Secure-up';
                    }
                    // Lab 17 step 8 history: Fa0/2 came back up with speed
                    // 100 + duplex full (transient — step 9 breaks it
                    // again — so record the moment it happens).
                    if (i === 'Fa0/2') {
                        const st = h.dev.interfaces[i];
                        if (st.speed === 100 && st.duplex === 'full') {
                            h.dev.basicsHistory.sawFa02Restored = true;
                        }
                    }
                }
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['ip', 'address'],
        desc: 'Remove the interface IP address',
        run: (h) => {
            if (h.ctx.svi === null) {
                return { out: ['% IP addresses may not be configured on L2 links.'] };
            }
            h.dev.svis[h.ctx.svi].ip = null;
            h.dev.svis[h.ctx.svi].mask = null;
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'access', 'vlan'],
        desc: 'Reset the access VLAN to 1',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            for (const t of ifTargets(h)) {
                t.accessVlan = 1;
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'mode'],
        desc: 'Reset the port mode',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            for (const t of ifTargets(h)) {
                t.mode = 'dynamic-auto';
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'trunk', 'allowed', 'vlan'],
        desc: 'Allow all VLANs on the trunk',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            for (const t of ifTargets(h)) {
                t.trunkAllowed = 'all';
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'trunk', 'native', 'vlan'],
        desc: 'Reset the native VLAN to 1',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            for (const t of ifTargets(h)) {
                t.nativeVlan = 1;
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'nonegotiate'],
        desc: 'Re-enable DTP negotiation',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['channel-group'],
        desc: 'Remove this port from its EtherChannel group',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            const p = poGuard(h, 'Channel-group');
            if (p) {
                return p;
            }
            for (const i of h.ctx.ifaces) {
                h.dev.interfaces[i].channelGroup = null;
                h.dev.interfaces[i].channelMode = null;
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'port-security'],
        desc: 'Disable port security on the port',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            const p = poGuard(h, 'Port security');
            if (p) {
                return p;
            }
            for (const i of h.ctx.ifaces) {
                h.dev.interfaces[i].portSecurity = freshPortSecurity();
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'port-security', 'maximum'],
        desc: 'Reset the maximum secure MAC addresses to 1',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            for (const i of h.ctx.ifaces) {
                h.dev.interfaces[i].portSecurity.maximum = 1;
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'port-security', 'mac-address'],
        desc: 'Remove all static secure MAC addresses',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            for (const i of h.ctx.ifaces) {
                h.dev.interfaces[i].portSecurity.staticMacs = [];
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'port-security', 'mac-address', { ph: 'word', name: 'mac' }],
        desc: 'Remove one static secure MAC address, or "sticky" to stop sticky learning',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            if (h.args.mac.toLowerCase() === 'sticky') {
                // Stop sticky learning; sticky addresses become dynamic.
                for (const i of h.ctx.ifaces) {
                    const ps = h.dev.interfaces[i].portSecurity;
                    ps.sticky = false;
                    ps.learnedMacs.push(...ps.stickyMacs);
                    ps.stickyMacs = [];
                }
                return { out: [] };
            }
            const mac = h.args.mac.toLowerCase();
            for (const i of h.ctx.ifaces) {
                const ps = h.dev.interfaces[i].portSecurity;
                ps.staticMacs = ps.staticMacs.filter((m) => m !== mac);
                ps.stickyMacs = ps.stickyMacs.filter((m) => m !== mac);
                ps.learnedMacs = ps.learnedMacs.filter((m) => m !== mac);
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['switchport', 'port-security', 'violation'],
        desc: 'Reset the violation action to shutdown',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            for (const i of h.ctx.ifaces) {
                h.dev.interfaces[i].portSecurity.violation = 'shutdown';
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['spanning-tree', 'portfast'],
        desc: 'Disable PortFast on the port',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            for (const t of ifTargets(h)) {
                t.portfast = false;
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['spanning-tree', 'bpduguard'],
        desc: 'Disable BPDU Guard on the port',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            for (const t of ifTargets(h)) {
                t.bpduguard = false;
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['spanning-tree', 'guard', 'root'],
        desc: 'Disable Root Guard on the port',
        run: (h) => {
            const g = sviGuard(h);
            if (g) {
                return g;
            }
            return { out: [] };
        }
    },
    {
        modes: IF_MODES,
        tokens: ['description'],
        desc: 'Remove the interface description',
        run: (h) => {
            if (h.ctx.svi !== null) {
                return { out: ['% Descriptions are not tracked on SVIs in this simulator.'] };
            }
            for (const t of ifTargets(h)) {
                t.description = null;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-vlan'],
        tokens: ['name'],
        desc: 'Clear the VLAN name',
        run: (h) => {
            const v = h.ctx.vlan;
            if (v !== null && h.dev.vlans[v]) {
                h.dev.vlans[v].name = null;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['password'],
        desc: 'Remove the line password',
        run: (h) => {
            if (h.ctx.line === 'console') {
                h.dev.consolePassword = null;
            } else {
                h.dev.vtyPassword = null;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['login'],
        desc: 'Disable password checking on the line',
        run: (h) => {
            if (h.ctx.line === 'console') {
                h.dev.consoleLogin = false;
            } else {
                h.dev.vtyLogin = false;
            }
            return { out: [] };
        }
    }
];

// Real IOS words that this lab does not simulate. Typed on their own they
// get an honest "not simulated" answer instead of a fake success or a
// confusing invalid-input error.
const NOT_SIMULATED = new Set([
    'router',
    'ssh',
    'telnet',
    'traceroute',
    'debug',
    'erase',
    'clear',
    'clock',
    'ntp',
    'snmp-server',
    'aaa',
    'crypto',
    'username',
    'access-list',
    'route-map'
]);

// Real `show` subcommands that exist in IOS but this lab does not simulate.
// They get the honest "not simulated" answer instead of "% Invalid input".
// (show cdp/lldp neighbors, show mac address-table, show etherchannel and
// show port-security ARE simulated above.)
const SHOW_NOT_SIMULATED = new Set([
    'ospf',
    'access-lists',
    'arp',
    'ip',
    'clock',
    'users',
    'history',
    'dhcp',
    'logging',
    'ntp',
    'snmp'
]);

// ---------- exec ----------

export interface ExecResult {
    nextMode: Mode;
    nextCtx: ModeCtx;
    pendingAuth: boolean;
    pendingConsole: boolean;
    out: string[];
    closeSession: boolean;
}

export function execCommand(opts: {
    dev: SwitchState;
    all: Record<string, SwitchState>;
    mode: Mode;
    ctx: ModeCtx;
    pendingAuth: boolean;
    pendingConsole?: boolean;
    raw: string;
    cross?: CrossMap; // Lab 17 — every device in the lab, any kind
}): ExecResult {
    const { dev: sw, all, mode, ctx, pendingAuth, pendingConsole, raw, cross } = opts;
    const peer = all[sw.id === 'SW1' ? 'SW2' : 'SW1'] ?? null;
    const prompt = promptFor(sw.hostname, mode);
    const input = raw.trim();
    const keep = (out: string[] = []): ExecResult => ({
        nextMode: mode,
        nextCtx: ctx,
        pendingAuth: false,
        pendingConsole: false,
        out,
        closeSession: false
    });

    // Answering the console password prompt on reconnect (console login set).
    if (pendingConsole) {
        if (input === sw.consolePassword) {
            return { nextMode: 'user', nextCtx: freshCtx(), pendingAuth: false, pendingConsole: false, out: [], closeSession: false };
        }
        return { nextMode: 'user', nextCtx: freshCtx(), pendingAuth: false, pendingConsole: true, out: ['% Bad passwords'], closeSession: false };
    }
    // Answering the password prompt that follows `enable` when a secret is set.
    if (pendingAuth) {
        if (input === sw.enableSecret) {
            return { nextMode: 'priv', nextCtx: freshCtx(), pendingAuth: false, pendingConsole: false, out: [], closeSession: false };
        }
        return { nextMode: 'user', nextCtx: freshCtx(), pendingAuth: false, pendingConsole: false, out: ['Access denied'], closeSession: false };
    }
    if (input === '') {
        return keep();
    }
    if (input.endsWith('?')) {
        return keep(helpFor(COMMANDS, NO_COMMANDS, mode, input));
    }
    const tokens = input.split(/\s+/);
    const h: HandlerCtx<SwitchState> = { dev: sw, peer, all, cross, mode, ctx, args: {}, tokens, raw: input, prompt };

    // `no ...` forms.
    if (tokens[0] === 'no') {
        if (tokens.length === 1) {
            return keep(['% Incomplete command.']);
        }
        const defs = NO_COMMANDS.filter((d) => d.modes.includes(mode));
        const m = matchDefs(defs, tokens.slice(1));
        if (m.kind === 'ok') {
            return finish(m.def.run({ ...h, args: m.args }), mode, ctx);
        }
        if (m.kind === 'invalid') {
            return keep(invalidLines(prompt, input, m.at + 1));
        }
        if (m.kind === 'ambiguous') {
            return keep([`% Ambiguous command:  "${m.token}"`]);
        }
        return keep(['% Incomplete command.']);
    }

    const defs = COMMANDS.filter((d) => d.modes.includes(mode));
    const m = matchDefs(defs, tokens);
    if (m.kind === 'ok') {
        return finish(m.def.run({ ...h, args: m.args }), mode, ctx);
    }
    if (m.kind === 'ambiguous') {
        return keep([`% Ambiguous command:  "${m.token}"`]);
    }
    if (m.kind === 'incomplete') {
        return keep(['% Incomplete command.']);
    }
    // No match at all — fallbacks, in order.
    if (
        mode.startsWith('config') &&
        tokens[0].length >= 1 &&
        'show'.startsWith(tokens[0].toLowerCase())
    ) {
        return keep(['% "show" is an EXEC command. From config mode use "do show ...", e.g. "do show vlan brief".']);
    }
    if (
        (mode === 'user' || mode === 'priv') &&
        tokens.length === 1 &&
        /^[A-Za-z][A-Za-z0-9_-]*$/.test(tokens[0]) &&
        !NOT_SIMULATED.has(tokens[0].toLowerCase())
    ) {
        // Real IOS tries to resolve an unknown word as a hostname.
        return keep([
            `Translating "${tokens[0]}"...domain server (255.255.255.255)`,
            '  (Name lookup timed out — no DNS server is configured. Use "no ip domain-lookup" in global config to stop these lookups.)'
        ]);
    }
    if (NOT_SIMULATED.has(tokens[0].toLowerCase())) {
        return keep([`% "${tokens[0]}" is a real IOS command, but it is not simulated in this lab.`]);
    }
    if (tokens[0].toLowerCase() === 'show' && SHOW_NOT_SIMULATED.has(tokens[1]?.toLowerCase() ?? '')) {
        return keep([`% "show ${tokens.slice(1).join(' ')}" is a real IOS command, but it is not simulated in this lab.`]);
    }
    return keep(invalidLines(prompt, input, m.at));
}

function finish(res: HandlerResult, mode: Mode, ctx: ModeCtx): ExecResult {
    return {
        nextMode: res.mode ?? mode,
        nextCtx: res.ctx ?? ctx,
        pendingAuth: res.pendingAuth ?? false,
        pendingConsole: res.pendingConsole ?? false,
        out: res.out,
        closeSession: res.closeSession ?? false
    };
}

// ---------- session start lines ----------

export function sessionStartLines(sw: SwitchState, withBanner: boolean): string[] {
    const lines: string[] = [
        'Lab 1 simulator — simulated IOS 15.0(2)SE. Type ? for help.',
        "Only this lab's commands are simulated; unsupported commands say so."
    ];
    if (withBanner && sw.banner) {
        lines.push(sw.banner);
    }
    return lines;
}

// True when reconnecting to this switch must ask for the console password.
export function sessionStartRequiresAuth(sw: SwitchState): boolean {
    return sw.consoleLogin && sw.consolePassword !== null;
}

// ---------- step evaluation ----------

export const LAB_STEPS = [
    {
        title: 'Secure the switch',
        hint: 'Hostname, enable secret, console + VTY passwords, no ip domain-lookup — on SW1 (or SW2).'
    },
    {
        title: 'Create the VLANs',
        hint: 'VLAN 10 Sales, 20 Engineering, 99 Management — on both switches.'
    },
    {
        title: 'Assign the access ports',
        hint: 'Fa0/1–2 in VLAN 10, Fa0/3–4 in VLAN 20, mode access — both switches.'
    },
    {
        title: 'Build the trunk',
        hint: 'Gi0/1 trunk, allowed 10,20,99, native 99 — both switches.'
    },
    {
        title: 'Set the spanning-tree root',
        hint: 'SW1 root primary, SW2 root secondary, for VLANs 10, 20, 99.'
    },
    {
        title: 'Protect the access ports',
        hint: 'PortFast + BPDU Guard on Fa0/1–4 — both switches.'
    },
    {
        title: 'Management address (SVI 99)',
        hint: 'SVI 99 192.168.99.11/24 up + default-gateway 192.168.99.1.'
    }
];

export interface StepEval {
    done: boolean;
    missing: string[];
}

function baselineMissing(sw: SwitchState): string[] {
    const m: string[] = [];
    if (sw.hostname === 'Switch') {
        m.push(`${sw.id}: hostname is still "Switch"`);
    }
    if (!sw.enableSecret) {
        m.push(`${sw.id}: no enable secret set`);
    }
    if (!sw.consolePassword) {
        m.push(`${sw.id}: console password not set`);
    }
    if (!sw.consoleLogin) {
        m.push(`${sw.id}: console login not enabled`);
    }
    if (!sw.vtyPassword) {
        m.push(`${sw.id}: VTY password not set`);
    }
    if (!sw.vtyLogin) {
        m.push(`${sw.id}: VTY login not enabled`);
    }
    if (sw.vtyTransport !== 'ssh') {
        m.push(`${sw.id}: VTY transport is not SSH-only`);
    }
    if (sw.domainLookup) {
        m.push(`${sw.id}: ip domain-lookup is still on`);
    }
    return m;
}

function sviMissing(sw: SwitchState, ip: string): string[] {
    const m: string[] = [];
    const svi = sw.svis[99];
    if (!svi) {
        m.push(`${sw.id}: SVI 99 does not exist yet (interface vlan 99)`);
    } else {
        if (!svi.ip) {
            m.push(`${sw.id}: SVI 99 has no IP address`);
        } else if (svi.ip !== ip || svi.mask !== '255.255.255.0') {
            m.push(`${sw.id}: SVI 99 is ${svi.ip} ${svi.mask ?? ''} (expected ${ip} 255.255.255.0)`);
        }
        if (svi.shutdown) {
            m.push(`${sw.id}: SVI 99 is shut down`);
        }
    }
    if (sw.defaultGateway !== '192.168.99.1') {
        m.push(`${sw.id}: default-gateway is ${sw.defaultGateway ?? 'not set'} (expected 192.168.99.1)`);
    }
    return m;
}

export function evaluateLab(sw1: SwitchState, sw2: SwitchState): StepEval[] {
    const steps: StepEval[] = [];

    // Step 1 — baseline. The lab writes it for SW1; the same baseline on
    // SW2 counts too (OR logic).
    const b1 = baselineMissing(sw1);
    const b2 = baselineMissing(sw2);
    steps.push({
        done: b1.length === 0 || b2.length === 0,
        missing: b1.length === 0 || b2.length === 0 ? [] : b1.map((x) => `Step 1 — ${x}`)
    });

    // Steps 2, 3, 4, 6 require BOTH switches. The static lab says to repeat
    // the VLAN and trunk work on the other switch, and the topology is
    // symmetric — a one-sided config is not a finished lab.
    const vlanNames: Record<number, string> = { 10: 'Sales', 20: 'Engineering', 99: 'Management' };
    const m2: string[] = [];
    for (const sw of [sw1, sw2]) {
        for (const [id, name] of Object.entries(vlanNames)) {
            const v = sw.vlans[Number(id)];
            if (!v) {
                m2.push(`Step 2 — ${sw.id}: VLAN ${id} is missing`);
            } else if (v.name !== name) {
                m2.push(`Step 2 — ${sw.id}: VLAN ${id} is named "${v.name ?? '(no name)'}" (expected "${name}")`);
            }
        }
    }
    steps.push({ done: m2.length === 0, missing: m2 });

    const m3: string[] = [];
    for (const sw of [sw1, sw2]) {
        const want: [string, number][] = [
            ['Fa0/1', 10],
            ['Fa0/2', 10],
            ['Fa0/3', 20],
            ['Fa0/4', 20]
        ];
        for (const [iface, vlan] of want) {
            const st = sw.interfaces[iface];
            if (st.mode !== 'access') {
                m3.push(`Step 3 — ${sw.id} ${iface} is not in access mode`);
            } else if (st.accessVlan !== vlan) {
                m3.push(`Step 3 — ${sw.id} ${iface} is in VLAN ${st.accessVlan} (expected ${vlan})`);
            }
        }
    }
    steps.push({ done: m3.length === 0, missing: m3 });

    const m4: string[] = [];
    for (const sw of [sw1, sw2]) {
        const st = sw.interfaces['Gi0/1'];
        if (st.mode !== 'trunk') {
            m4.push(`Step 4 — ${sw.id} Gi0/1 is not a trunk`);
        } else {
            const allowed = st.trunkAllowed === 'all' ? null : [...st.trunkAllowed].sort((a, b) => a - b);
            if (!allowed || allowed.join(',') !== '10,20,99') {
                m4.push(
                    `Step 4 — ${sw.id} Gi0/1 allows VLANs ${st.trunkAllowed === 'all' ? '1-4094' : st.trunkAllowed.join(',')} (expected 10,20,99)`
                );
            }
            if (st.nativeVlan !== 99) {
                m4.push(`Step 4 — ${sw.id} Gi0/1 native VLAN is ${st.nativeVlan} (expected 99)`);
            }
        }
    }
    steps.push({ done: m4.length === 0, missing: m4 });

    // Step 5 — SW1 root primary (24576), SW2 root secondary (28672), all
    // three VLANs. Displayed priorities add the VLAN id (extended system ID).
    const m5: string[] = [];
    for (const v of [10, 20, 99]) {
        const p1 = sw1.stpPriority[v] ?? 32768;
        if (p1 !== 24576) {
            m5.push(`Step 5 — SW1 priority for VLAN ${v} is ${p1 + v} (expected ${24576 + v} — spanning-tree vlan ${v} root primary)`);
        }
        const p2 = sw2.stpPriority[v] ?? 32768;
        if (p2 !== 28672) {
            m5.push(`Step 5 — SW2 priority for VLAN ${v} is ${p2 + v} (expected ${28672 + v} — spanning-tree vlan ${v} root secondary)`);
        }
    }
    steps.push({ done: m5.length === 0, missing: m5 });

    const m6: string[] = [];
    for (const sw of [sw1, sw2]) {
        for (const iface of ['Fa0/1', 'Fa0/2', 'Fa0/3', 'Fa0/4']) {
            const st = sw.interfaces[iface];
            if (!st.portfast) {
                m6.push(`Step 6 — ${sw.id} ${iface} is missing PortFast`);
            }
            if (!st.bpduguard) {
                m6.push(`Step 6 — ${sw.id} ${iface} is missing BPDU Guard`);
            }
        }
    }
    steps.push({ done: m6.length === 0, missing: m6 });

    // Step 7 — SVI on SW1 (.11) or, equivalently, on SW2 (.12).
    const s7a = sviMissing(sw1, '192.168.99.11');
    const s7b = sviMissing(sw2, '192.168.99.12');
    steps.push({
        done: s7a.length === 0 || s7b.length === 0,
        missing: s7a.length === 0 || s7b.length === 0 ? [] : s7a.map((x) => `Step 7 — ${x}`)
    });

    return steps;
}

export const LAB_STEPS_ETHERCHANNEL = [
    {
        title: 'Create the VLANs',
        hint: 'VLAN 10 Sales, 20 Engineering, 99 Management — on both switches.'
    },
    {
        title: 'Bundle the LACP EtherChannel',
        hint: 'Gi0/1-2, channel-group 1 mode active on both switches; Po1 is the trunk (allowed 10,20,99, native 99).'
    },
    {
        title: 'Bundle the PAgP EtherChannel',
        hint: 'Fa0/1-2, channel-group 2 — desirable on SW1, auto on SW2. (auto/auto would never form.)'
    },
    {
        title: 'Bundle the static EtherChannel',
        hint: 'Fa0/3-4, channel-group 3 mode on on both switches — no negotiation, both ends just bundle.'
    },
    {
        title: 'Verify the bundles',
        hint: 'show etherchannel summary — all three groups SU with (P) member ports; Po1 shows up in show interfaces trunk.'
    }
];

export const LAB_STEPS_PORT_SECURITY = [
    {
        title: 'Shut down the unused ports',
        hint: 'Fa0/3, Fa0/4, Gi0/1, Gi0/2 — every port with nothing plugged into it.'
    },
    {
        title: 'Secure Fa0/1 for PC1',
        hint: 'Access mode, port-security on, maximum 2, static MAC 0000.1111.1111 (PC1).'
    },
    {
        title: 'Secure Fa0/2 with the defaults',
        hint: 'Access mode, port-security on — maximum 1, violation shutdown.'
    },
    {
        title: 'Generate traffic',
        hint: 'From PC1 or PC2, ping the other PC — PC2’s MAC is learned on Fa0/2.'
    },
    {
        title: 'Verify what was learned',
        hint: 'show port-security — PC2’s MAC (0000.2222.2222) learned on Fa0/2; show port-security interface f0/1 and f0/2.'
    },
    {
        title: 'Restrict: a rogue device is dropped, port stays up',
        hint: 'Fa0/2 violation restrict, then the rogue laptop pings PC1 — dropped, violation count 1, port still up.'
    },
    {
        title: 'Shutdown: a rogue device error-disables the port, then recover',
        hint: 'Fa0/2 violation shutdown, rogue pings again — port err-disabled — then shutdown + no shutdown to bring it back.'
    }
];

function etherchannelStepMissing(sw1: SwitchState, sw2: SwitchState, group: number, wantProtocol: 'LACP' | 'PAgP' | '-'): string[] {
    const m: string[] = [];
    for (const sw of [sw1, sw2]) {
        const info = etherchannelInfo(sw, sw === sw1 ? sw2 : sw1, group);
        if (!info) {
            m.push(`Step — ${sw.id}: no channel-group ${group} configured`);
            continue;
        }
        if (info.protocol !== wantProtocol) {
            m.push(`Step — ${sw.id}: Po${group} runs ${info.protocol} (expected ${wantProtocol})`);
        }
        if (!info.formed) {
            const unbundled = info.members.filter((x) => !info.bundled.includes(x));
            m.push(`Step — ${sw.id}: Po${group} is not bundled (member${unbundled.length > 1 ? 's' : ''} ${unbundled.join(', ')} not in the channel — check the mode on both ends)`);
        }
    }
    return m;
}

export function evaluateEtherchannel(sw1: SwitchState, sw2: SwitchState): StepEval[] {
    const steps: StepEval[] = [];

    // Step 1 — VLANs on both switches.
    const vlanNames: Record<number, string> = { 10: 'Sales', 20: 'Engineering', 99: 'Management' };
    const m1: string[] = [];
    for (const sw of [sw1, sw2]) {
        for (const [id, name] of Object.entries(vlanNames)) {
            const v = sw.vlans[Number(id)];
            if (!v) {
                m1.push(`Step 1 — ${sw.id}: VLAN ${id} is missing`);
            } else if (v.name !== name) {
                m1.push(`Step 1 — ${sw.id}: VLAN ${id} is named "${v.name ?? '(no name)'}" (expected "${name}")`);
            }
        }
    }
    steps.push({ done: m1.length === 0, missing: m1 });

    // Step 2 — LACP Po1 formed + trunk config on Po1 (both switches).
    const m2 = etherchannelStepMissing(sw1, sw2, 1, 'LACP');
    for (const sw of [sw1, sw2]) {
        const po = sw.portChannels[1];
        if (!po) {
            m2.push(`Step 2 — ${sw.id}: Po1 does not exist`);
        } else {
            if (po.mode !== 'trunk') {
                m2.push(`Step 2 — ${sw.id}: Po1 is not a trunk`);
            } else {
                const allowed = po.trunkAllowed === 'all' ? null : [...po.trunkAllowed].sort((a, b) => a - b);
                if (!allowed || allowed.join(',') !== '10,20,99') {
                    m2.push(
                        `Step 2 — ${sw.id}: Po1 allows VLANs ${po.trunkAllowed === 'all' ? '1-4094' : po.trunkAllowed.join(',')} (expected 10,20,99)`
                    );
                }
                if (po.nativeVlan !== 99) {
                    m2.push(`Step 2 — ${sw.id}: Po1 native VLAN is ${po.nativeVlan} (expected 99)`);
                }
            }
        }
    }
    steps.push({ done: m2.length === 0, missing: m2 });

    // Step 3 — PAgP Po2 formed.
    const m3 = etherchannelStepMissing(sw1, sw2, 2, 'PAgP');
    steps.push({ done: m3.length === 0, missing: m3 });

    // Step 4 — static Po3 formed.
    const m4 = etherchannelStepMissing(sw1, sw2, 3, '-');
    steps.push({ done: m4.length === 0, missing: m4 });

    // Step 5 — verify: all three bundles formed and Po1 trunked.
    const m5: string[] = [];
    for (const g of [1, 2, 3]) {
        for (const sw of [sw1, sw2]) {
            const info = etherchannelInfo(sw, sw === sw1 ? sw2 : sw1, g);
            if (!info?.formed) {
                m5.push(`Step 5 — ${sw.id}: Po${g} is not up (SU) — see show etherchannel summary`);
            }
        }
    }
    for (const sw of [sw1, sw2]) {
        if (sw.portChannels[1]?.mode !== 'trunk') {
            m5.push(`Step 5 — ${sw.id}: Po1 is not in the trunk table`);
        }
    }
    steps.push({ done: m5.length === 0, missing: m5 });

    return steps;
}

export function evaluatePortSecurity(sw: SwitchState): StepEval[] {
    const steps: StepEval[] = [];

    // Step 1 — unused ports shut down.
    const m1: string[] = [];
    for (const iface of ['Fa0/3', 'Fa0/4', 'Gi0/1', 'Gi0/2']) {
        if (!sw.interfaces[iface].shutdown) {
            m1.push(`Step 1 — ${iface} is still up (shutdown the unused ports)`);
        }
    }
    steps.push({ done: m1.length === 0, missing: m1 });

    // Step 2 — Fa0/1: access, port-security, maximum 2, static PC1 MAC.
    const m2: string[] = [];
    const fa01 = sw.interfaces['Fa0/1'];
    if (fa01.mode !== 'access') {
        m2.push('Step 2 — Fa0/1 is not in access mode');
    }
    const ps1 = fa01.portSecurity;
    if (!ps1.enabled) {
        m2.push('Step 2 — port security is not enabled on Fa0/1');
    }
    if (ps1.maximum !== 2) {
        m2.push(`Step 2 — Fa0/1 maximum is ${ps1.maximum} (expected 2)`);
    }
    if (!ps1.staticMacs.includes('0000.1111.1111')) {
        m2.push('Step 2 — Fa0/1 is missing the static MAC 0000.1111.1111 (PC1)');
    }
    steps.push({ done: m2.length === 0, missing: m2 });

    // Step 3 — Fa0/2: access, port-security, defaults (maximum 1, shutdown).
    const m3: string[] = [];
    const fa02 = sw.interfaces['Fa0/2'];
    if (fa02.mode !== 'access') {
        m3.push('Step 3 — Fa0/2 is not in access mode');
    }
    const ps2 = fa02.portSecurity;
    if (!ps2.enabled) {
        m3.push('Step 3 — port security is not enabled on Fa0/2');
    }
    if (ps2.maximum !== 1) {
        m3.push(`Step 3 — Fa0/2 maximum is ${ps2.maximum} (expected 1 — the default)`);
    }
    if (ps2.violation !== 'shutdown') {
        m3.push(`Step 3 — Fa0/2 violation mode is ${ps2.violation} (expected shutdown — the default)`);
    }
    steps.push({ done: m3.length === 0, missing: m3 });

    // Steps 4 and 5 share one piece of evidence: PC2's MAC learned on Fa0/2
    // by real traffic. Step 4 is the traffic, step 5 is the show command
    // that proves it.
    const m4: string[] = [];
    if (!ps2.learnedMacs.includes('0000.2222.2222') && !ps2.stickyMacs.includes('0000.2222.2222')) {
        m4.push('Step 4 — PC2’s MAC (0000.2222.2222) has not been learned on Fa0/2 yet — ping between the PCs first');
    }
    steps.push({ done: m4.length === 0, missing: m4 });

    const m5: string[] = [];
    if (!ps2.learnedMacs.includes('0000.2222.2222') && !ps2.stickyMacs.includes('0000.2222.2222')) {
        m5.push('Step 5 — PC2’s MAC (0000.2222.2222) is not in the secure address table on Fa0/2');
    }
    steps.push({ done: m5.length === 0, missing: m5 });

    // Step 6 — restrict violation demonstrated: the rogue was dropped while
    // the port stayed up.
    const m6: string[] = [];
    if (!ps2.violatedRestrict) {
        m6.push('Step 6 — no restrict violation has happened on Fa0/2 yet (set violation restrict, then let the rogue ping)');
    }
    if (ps2.violations < 1) {
        m6.push('Step 6 — Fa0/2 violation count is 0');
    }
    steps.push({ done: m6.length === 0, missing: m6 });

    // Step 7 — shutdown violation demonstrated and the port recovered.
    const m7: string[] = [];
    if (!ps2.violatedShutdown) {
        m7.push('Step 7 — no shutdown violation has happened on Fa0/2 yet (set violation shutdown, then let the rogue ping)');
    }
    if (ps2.violations < 2) {
        m7.push(`Step 7 — Fa0/2 violation count is ${ps2.violations} (expected at least 2 — one restrict, one shutdown)`);
    }
    if (sw.interfaces['Fa0/2'].shutdown) {
        m7.push('Step 7 — Fa0/2 is still err-disabled — recover it with shutdown, then no shutdown');
    }
    if (ps2.status !== 'Secure-up') {
        m7.push(`Step 7 — Fa0/2 port status is ${ps2.status} (expected Secure-up after recovery)`);
    }
    steps.push({ done: m7.length === 0, missing: m7 });

    return steps;
}
