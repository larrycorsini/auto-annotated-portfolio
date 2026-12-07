// Router engine — simulated IOS for a router (Labs 2–3 OSPF/ACL/NAT, Lab 7
// DHCP, Lab 8 HSRP, Lab 9 IPv6, Lab 10 static routes, Lab 11 RIP/EIGRP,
// Lab 12 device security, Lab 13 device management).
//
// Same architecture as ios.ts (switches): a command table of Defs, state that
// show commands render from, and step predicates that verify the lab. Shared
// matching/help machinery lives in ./ios-core; per-lab data in ./labs.ts.
//
// What is genuinely derived here (not canned):
//   - OSPF adjacencies: a neighbor appears only when both sides have OSPF on,
//     the shared interface up, a network statement covering it in the same area,
//     and neither side passive on that interface. DR/BDR come from priorities
//     (highest wins, 0 opts out, tie -> highest router ID). Routes appear only
//     for networks the neighbor advertises, with cost = own link cost + the
//     neighbor's cost to that network.
//   - ACLs: entries are evaluated in order with an implicit deny at the end;
//     match counters increment on the entry that actually matches a packet.
//   - NAT: translations are created by simulated traffic (see pc.ts), never
//     pre-filled; statistics derive from the live table.
//   - DHCP: a pool leases only when network + default-router + an excluded
//     range are all configured; bindings and server statistics derive from
//     real renew/release traffic (see pc.ts). A DHCP-client interface gets
//     the ISP's fixed offer (203.0.113.2 from 203.0.113.1 — the pack's
//     addresses; there is no real ISP behind the sim).
//   - HSRP: the active router is elected live from state (highest effective
//     priority, tie -> highest physical IP). The incumbent stays active
//     unless a higher-priority router has preempt, or the incumbent's own
//     effective priority drops (tracked interface down). Virtual-IP pings
//     succeed only while a router is active for the group.
//   - IPv6: addresses are parsed as 128-bit values (see ios-core); EUI-64
//     and auto link-local addresses derive from the device MAC. Routes are
//     connected + static only — no dynamic IPv6 protocol is modeled, matching
//     the pack. A ping succeeds only when a forwarding path exists in state
//     and every transit router has ipv6 unicast-routing on.
//   - IPv4 forwarding (Labs 10–11): `ipv4Forward` walks a packet hop by hop
//     through the lab's routers, following each router's longest-prefix
//     match; a hop counts only when the next hop is owned by a neighbor on
//     a shared, up segment. Router and PC pings succeed only when the
//     forward path AND the return path both exist in state.
//   - Static routes (Lab 10): an optional administrative distance
//     (`ip route ... <next-hop> <AD>`) makes a floating static — only the
//     lowest-AD reachable route for a prefix is installed in the RIB, so
//     shutting the primary link genuinely promotes the floating route.
//   - RIP/EIGRP (Lab 11): adjacencies form only when both sides run the
//     protocol on a shared, up segment with covering network statements and
//     neither side passive there. Routes are derived by BFS over the
//     adjacency graph (hop count for RIP, 30720 + 2560 per extra hop for
//     EIGRP — a representative composite metric, not a measured one).
//     EIGRP (AD 90) displaces RIP (AD 120) for the same prefix, exactly
//     like real IOS; RIP-only prefixes (the ISP network, the injected
//     default) stay RIP.
//   - Device security (Lab 12): enable secret and enable password are
//     separate (the secret always wins, and is always stored type 5);
//     local usernames, AAA local login, domain name + RSA key + SSH
//     version, login banners, and per-line exec-timeouts are all config
//     state that `show running-config` renders. Telnet/SSH from a PC
//     (see pc.ts) check the VTY access-class, the transport, and the
//     login mode before prompting, and reject wrong credentials.
//   - Device management (Lab 13): NTP sync is derived — synchronized
//     only when a server is configured on a connected, up network.
//     SNMP communities, syslog host/trap level, and the syslog message
//     buffer are state; `copy` to flash/TFTP writes to a simulated
//     store on this router (no real server is contacted) and `show flash`
//     lists what is really there. The clock shown is a fixed
//     representative time — the sim has no clock.
//   - ping: succeeds only when a route to the target exists in state.
//
// Honest limits: one OSPF process, single area 0 in these labs (multi-area is
// a library lab), numbered ACLs only (named ACLs are a library lab), no
// `debug`, no EIGRP (the IPv6 pack's IPv4 side is preset, not derived), no
// OSPFv3 (the IPv6 pack defers dynamic IPv6 routing to a later lab).
// Unsupported-but-real commands say so.

import {
    CONFIG_MODES,
    cdpNeighborRows,
    completeInput,
    displayIface,
    eui64Address,
    formatIpv6,
    freshCtx,
    helpFor,
    invalidAt,
    invalidLines,
    ipToInt,
    ipv6InNetwork,
    ipv6LinkLocal,
    ipv6NetworkOf,
    isContiguousMask,
    isIp,
    isIpv6,
    linkCompatible,
    matchDefs,
    negotiatedSpeed,
    networkOf,
    normalizeIpv6,
    normalizeIface,
    parseIpv6,
    parseIpv6Prefix,
    prefixLen,
    promptFor
} from './ios-core';
import type { CdpLink, CrossMap, Def, HandlerCtx, HandlerResult, Mode, ModeCtx } from './ios-core';
import type { SwitchState } from './ios'; // type-only: the Lab 4 evaluator spans switch + router
import { switchLinkUp } from './ios'; // Lab 17 evaluator: the SW1 Fa0/2 link state
import type { PcState } from './pc'; // type-only: the Lab 7 evaluator spans router + PC

export type { Mode, ModeCtx } from './ios-core';
export { completeInput, helpFor, promptFor } from './ios-core';
export { freshCtx } from './ios-core';

// ---------- state ----------

export interface RouterIfaceState {
    ip: string | null;
    mask: string | null;
    shutdown: boolean;
    description: string | null;
    // Lab 17 (Pack 14): manual speed/duplex, per-interface CDP, and a
    // per-interface MAC (the pack's ARP tables use the real interface
    // MACs; null = use the router's own MAC).
    speed: 'auto' | number; // Mbps when set manually
    duplex: 'auto' | 'full' | 'half';
    cdpEnable: boolean;
    mac: string | null;
    ospfPriority: number; // default 1; 0 = never DR/BDR
    ospfCost: number | null; // null = auto from reference bandwidth
    natInside: boolean;
    natOutside: boolean;
    accessGroupIn: number | null; // ACL number applied inbound
    accessGroupOut: number | null; // ACL number applied outbound
    // DHCP client (Lab 7): `ip address dhcp` on an outside interface. The
    // ISP in this lab always offers 203.0.113.2 (see DHCP_CLIENT_* below).
    dhcpClient: boolean;
    dhcpServer: string | null; // the server that leased the address
    dhcpGateway: string | null; // default gateway from the lease
    helperAddress: string | null; // DHCP relay target (`ip helper-address`)
    hsrp: Record<number, HsrpGroupState>; // keyed by group number (Lab 8)
    // IPv6 (Lab 9): canonical compressed uppercase forms, or null.
    ipv6Addr: string | null;
    ipv6Prefix: number | null;
    ipv6LinkLocal: string | null; // manual `ipv6 address ... link-local`
}

// One ARP cache entry (Lab 18, Pack 12). Entries exist only because real
// simulated traffic created them — a ping or a DNS query that ARPed for
// the next hop. `age` is '-' for this router's own addresses (as in the
// pack's tables) and a small fixed representative number otherwise.
export interface ArpEntry {
    ip: string;
    mac: string; // Cisco format, e.g. 0090.0cd7.0d01
    age: number | '-';
    iface: string; // short name, e.g. 'Fa0/0'
}

// One DHCP pool (Lab 7). Bindings are created by real renew traffic from
// the PCs (see dhcpLeaseForPc), never pre-filled.
export interface DhcpBinding {
    ip: string;
    mac: string; // Cisco form, e.g. 0001.42aa.1010
    clientId: string; // '01' + MAC, e.g. 0100.0142.aa10.10
    hostname: string;
    // The sim has no clock, so the expiry shown is a representative
    // lease-expiry timestamp, not a measured one.
    expires: string;
}

export interface DhcpPoolState {
    name: string;
    network: string | null;
    mask: string | null;
    defaultRouter: string | null;
    dnsServers: string[];
    leaseDays: number | null; // null = IOS default of 1 day
    leaseHours: number | null;
    leaseMinutes: number | null;
    bindings: DhcpBinding[];
}

export interface DhcpExcludedRange {
    first: string;
    last: string;
}

export interface DhcpStats {
    discover: number;
    request: number;
    offer: number;
    ack: number;
}

// One HSRP group on one interface (Lab 8). `role`/`activeId` are maintained
// by syncHsrp (election derived from all routers in the lab); `lastEffPri`
// remembers the effective priority at the last sync so a priority drop on
// the incumbent triggers a re-election.
export interface HsrpTracked {
    iface: string; // short name, e.g. 'G0/0'
    decrement: number; // default 10
}

export interface HsrpGroupState {
    group: number;
    virtualIp: string | null;
    priority: number; // default 100
    preempt: boolean;
    tracked: HsrpTracked[];
    role: 'Active' | 'Standby' | 'Init';
    activeId: string | null; // interface IP of the active router, or null
    stateChanges: number;
    lastEffPri: number;
    // Observed history: true once this router stood by while its effective
    // priority was higher than the active router's — the proof that HSRP
    // is not preemptive by default (Lab 8 step 3). Set by syncHsrp.
    sawHigherPriorityStandby: boolean;
}

export interface Ipv6StaticRoute {
    prefix: string; // canonical network address
    prefixLen: number;
    nextHop: string; // canonical address
}

// A router-on-a-stick subinterface (Lab 4): `interface g0/0.10` with
// `encapsulation dot1Q 10` and its own IP. It is up only when the parent
// interface is up, an encapsulation VLAN is set, and it is not shut down.
export interface SubifState {
    parent: string; // e.g. 'G0/0'
    vlan: number | null; // encapsulation dot1Q VLAN; null = not set
    ip: string | null;
    mask: string | null;
    shutdown: boolean;
    description: string | null;
}

export interface OspfNetwork {
    network: string;
    wildcard: string;
    area: number;
}

export interface OspfState {
    processId: number;
    routerId: string | null; // explicit `router-id`; null = derived from loopback
    networks: OspfNetwork[];
    passive: string[]; // interface short names, e.g. 'G0/0'
    referenceBandwidth: number | null; // Mbps; null = 100 (IOS default)
}

export interface AclEntry {
    seq: number;
    action: 'permit' | 'deny';
    protocol: string | null; // null = standard ACL (matches source only)
    src: string; // 'any' or an IP
    srcWildcard: string; // '0.0.0.0' = host, '255.255.255.255' = any
    dst: string;
    dstWildcard: string;
    dstPort: number | null; // `eq <port>`
    icmpType: string | null; // e.g. 'echo-reply' — ICMP message type
    established: boolean;
    log: boolean;
    matches: number;
}

export interface AclState {
    num: number;
    type: 'standard' | 'extended';
    entries: AclEntry[];
}

export type NatRule =
    | { kind: 'pat'; acl: number; iface: string; overload: boolean }
    | { kind: 'static-tcp'; insideIp: string; insidePort: number; outsideIf: string; outsidePort: number }
    | { kind: 'static'; insideIp: string; outsideIp: string };

export interface NatTranslation {
    proto: string; // 'tcp' | 'udp' | 'icmp'
    insideGlobal: string; // '203.0.113.2:1024'
    insideLocal: string;
    outsideLocal: string;
    outsideGlobal: string;
    isStatic: boolean;
}

export interface StaticRoute {
    network: string;
    mask: string;
    nextHop: string;
    ad?: number; // administrative distance; undefined = 1 (IOS default)
}

// RIP (Lab 11). `networks` holds classful network statements as typed
// (e.g. '10.0.0.0' covers every 10.x interface); `version` defaults to 1
// (real IOS default) until `version 2` is set; `autoSummary` defaults to
// true (real IOS default) until `no auto-summary`.
export interface RipState {
    version: 1 | 2;
    autoSummary: boolean;
    networks: string[];
    passive: string[]; // interface short names, e.g. 'G0/1'
    defaultOriginate: boolean; // `default-information originate`
}

// EIGRP (Lab 11). `networks` holds classful network statements as typed.
export interface EigrpState {
    as: number;
    networks: string[];
    passive: string[]; // interface short names
}

// Lab 10 history: the floating static only becomes the active route while
// the primary link is down, so the evaluator remembers that it happened
// instead of re-checking the current state (same pattern as DHCP's
// poolComplete and HSRP's sawHigherPriorityStandby).
export interface StaticHistory {
    sawFloatingTakeover: boolean; // a floating (AD > 1) static became the active route for a prefix that also has a lower-AD static
    sawStep2Routes: boolean; // Lab 10: all ten step-2 statics present + PC1->PC3 path working
    sawSummaryRoute: boolean; // Lab 10: the /16 summary installed, /24 remotes gone, path working
}

// Lab 11 milestone: step 1's RIP routes are displaced by EIGRP in step 4,
// so the moment a remote RIP route was installed is recorded here.
export interface RipHistory {
    sawRipRoutes: boolean;
}

// Lab 12 history: remote-access attempts from the PCs (see pc.ts). A
// login only counts once the credentials were actually accepted.
export interface RemoteAccessHistory {
    sshLoginOk: boolean; // an SSH login with a local username succeeded
    telnetBlockedSshOnly: boolean; // a Telnet attempt was closed because VTY transport is ssh-only
    remoteRefused: boolean; // a Telnet/SSH attempt was refused by the VTY access-class
}

export interface SnmpCommunity {
    name: string;
    access: 'ro' | 'rw';
}

export interface FlashFile {
    name: string;
    size: number;
}

export interface RouterState {
    kind: 'router';
    id: string;
    mac: string;
    hostname: string;
    domainLookup: boolean;
    enableSecret: string | null;
    passwordEncryption: boolean;
    banner: string | null;
    interfaces: Record<string, RouterIfaceState>;
    subifs: Record<string, SubifState>; // key 'G0/0.10' — router-on-a-stick (Lab 4)
    ospf: OspfState | null;
    acls: Record<number, AclState>;
    vtyAccessClass: number | null; // ACL applied to VTY lines (`access-class ... in`)
    natRules: NatRule[];
    natTranslations: NatTranslation[];
    natHits: number;
    natMisses: number;
    natPeak: number;
    natNextPort: number; // next PAT global port (starts at 1024)
    staticRoutes: StaticRoute[];
    staticHistory: StaticHistory; // Lab 10: observed floating-static takeover
    rip: RipState | null; // Lab 11
    ripHistory: RipHistory; // Lab 11: observed RIP route learning
    eigrp: EigrpState | null; // Lab 11
    consolePassword: string | null;
    consoleLogin: boolean;
    consoleLoginLocal: boolean; // Lab 12: `login local` on the console line
    consoleExecTimeout: number | null; // Lab 12: minutes; null = IOS default (10)
    vtyPassword: string | null;
    vtyLogin: boolean;
    vtyLoginLocal: boolean; // Lab 12: `login local` on the VTY lines
    vtyExecTimeout: number | null; // Lab 12: minutes; null = IOS default (10)
    vtyEnd: number; // last VTY line of the configured range (`line vty 0 15` -> 15)
    vtyTransport: string; // 'all' | 'ssh' | 'telnet' | 'none'
    // Lab 12 — device security.
    enablePassword: string | null; // `enable password` (weaker form; the secret always wins)
    localUsers: Record<string, string>; // username -> secret (plaintext, simulated)
    aaaEnabled: boolean; // `aaa new-model`
    aaaAuthLoginDefault: string | null; // e.g. 'local' from `aaa authentication login default local`
    domainName: string | null; // `ip domain-name`
    rsaKeyBits: number | null; // `crypto key generate rsa modulus <bits>`; null = no key
    sshVersion: number | null; // `ip ssh version 2`; null = not set (defaults to 1.99)
    bannerLogin: string | null; // `banner login`
    remoteAccessHistory: RemoteAccessHistory;
    remoteSessions: { user: string; address: string; protocol: 'ssh' | 'telnet'; line: number }[]; // active remote logins (Lab 12; pushed/popped by pc.ts)
    // Lab 13 — device management.
    clockTimezone: { name: string; offset: number } | null; // `clock timezone PST -8`
    ntpServers: string[]; // `ntp server <ip>`
    snmpCommunities: SnmpCommunity[]; // `snmp-server community <name> ro|rw`
    loggingHost: string | null; // `logging <ip>`
    loggingTrap: string | null; // `logging trap <level>`; null = informational (IOS default)
    syslogMessages: string[]; // interface events recorded while a logging host is set
    tftpFiles: Record<string, string>; // simulated TFTP server: filename -> content
    tftpServerIp: string | null; // Lab 13: the simulated TFTP server's IP (set by the lab's fresh function)
    flashFiles: FlashFile[]; // `show flash` contents (image + backups)
    configRegister: string; // `config-register 0x2102` (default)
    tftpRestored: boolean; // a `copy tftp running-config` completed from the simulated server
    startupSaved: boolean;
    dhcpPools: Record<string, DhcpPoolState>; // Lab 7, keyed by pool name
    dhcpExcluded: DhcpExcludedRange[]; // global excluded-address ranges
    dhcpStats: DhcpStats;
    dhcpRelayBindings: DhcpBinding[]; // Lab 7: leases R1 relayed to the external server. The router remembers what it relayed so two PCs never get the same address; these do NOT appear in `show ip dhcp binding` — those leases live on the external server.
    dhcpHistory: DhcpHistory; // Lab 7: observed milestones (see below)
    ipv6UnicastRouting: boolean; // Lab 9: `ipv6 unicast-routing`
    ipv6Routes: Ipv6StaticRoute[]; // Lab 9: `ipv6 route` entries
    // Lab 17 (Pack 14) — CDP. `cdpLinks` lists the fixed adjacencies for
    // the lab (empty in every other lab); `cdpFlushes` counts `no cdp
    // run` / `cdp run` cycles, which the evaluator uses as proof the
    // table was flushed.
    cdpRun: boolean;
    cdpLinks: CdpLink[];
    cdpFlushes: number;
    // Lab 18 (Pack 12) — DNS client + ARP. `dnsMap` is the lab's fixed
    // hostname -> IP map (the DNS server's records); `knownMacs` maps
    // non-router hosts (the DNS server at 10.10.10.10) to their MACs.
    // `arpTable` holds only entries learned from real simulated traffic;
    // `resolvedNames` records hostnames this router resolved by name.
    // `showHistory` records show commands run on this router, by canonical
    // key ('arp' for `show ip arp` / `show arp`). Lab 18 step 4 is an
    // observation step — the ARP tables are already correct after step 3's
    // traffic — so the evaluator uses this as proof the student actually
    // examined the caches instead of just passing the traffic.
    nameServers: string[];
    dnsMap: Record<string, string>;
    knownMacs: Record<string, string>;
    arpTable: ArpEntry[];
    resolvedNames: string[];
    showHistory: string[];
}

// Lab 7 history: steps 2-5 are transient — the pool is deleted in step 5 —
// so the evaluator remembers that they happened instead of re-checking the
// current state (the same pattern as HSRP's sawHigherPriorityStandby).
export interface DhcpHistory {
    poolComplete: boolean; // a pool with network + default-router + DNS + an excluded range existed
    leasedIps: string[]; // every address ever leased from a local pool
    maxSimultaneousBindings: number; // most bindings held at once (step 4 wants both leases at the same time)
    releasedWithNoPool: boolean; // a PC released while no pool was configured (the step-5 cleanup)
    relayLeasedIps: string[]; // every address ever leased via helper-address
}

// The ISP in the DHCP lab (pack 23-1) always offers this address from this
// server. There is no real ISP behind the sim; the offer is fixed so the
// `show dhcp lease` output is deterministic.
export const DHCP_CLIENT_IP = '203.0.113.2';
export const DHCP_CLIENT_MASK = '255.255.255.0';
export const DHCP_CLIENT_SERVER = '203.0.113.1';
// Representative lease-expiry timestamp (see DhcpBinding.expires).
export const DHCP_LEASE_EXPIRES = 'Mar 02 2026 12:00 AM';

export const ROUTER_IFACES_LAB2 = ['Lo0', 'G0/0', 'G0/1'];
export const ROUTER_IFACES_LAB3 = ['G0/0', 'G0/1'];

export function freshRouter(
    id: string,
    ifaces: string[],
    preset?: Record<string, Partial<RouterIfaceState>>
): RouterState {
    const interfaces: Record<string, RouterIfaceState> = {};
    for (const name of ifaces) {
        interfaces[name] = {
            ip: null,
            mask: null,
            shutdown: !name.startsWith('Lo'), // loopbacks are up when created
            description: null,
            speed: 'auto',
            duplex: 'auto',
            cdpEnable: true,
            mac: null,
            ospfPriority: 1,
            ospfCost: null,
            natInside: false,
            natOutside: false,
            accessGroupIn: null,
            accessGroupOut: null,
            dhcpClient: false,
            dhcpServer: null,
            dhcpGateway: null,
            helperAddress: null,
            hsrp: {},
            ipv6Addr: null,
            ipv6Prefix: null,
            ipv6LinkLocal: null,
            ...(preset?.[name] ?? {})
        };
    }
    return {
        kind: 'router',
        id,
        mac: `0001.42bb.${id === 'R1' ? '0001' : id === 'R2' ? '0002' : id === 'R3' ? '0003' : '0001'}`,
        hostname: 'Router',
        domainLookup: true,
        enableSecret: null,
        passwordEncryption: false,
        banner: null,
        interfaces,
        subifs: {},
        ospf: null,
        acls: {},
        vtyAccessClass: null,
        natRules: [],
        natTranslations: [],
        natHits: 0,
        natMisses: 0,
        natPeak: 0,
        natNextPort: 1024,
        staticRoutes: [],
        staticHistory: { sawFloatingTakeover: false, sawStep2Routes: false, sawSummaryRoute: false },
        rip: null,
        ripHistory: { sawRipRoutes: false },
        eigrp: null,
        consolePassword: null,
        consoleLogin: false,
        consoleLoginLocal: false,
        consoleExecTimeout: null,
        vtyPassword: null,
        vtyLogin: false,
        vtyLoginLocal: false,
        vtyExecTimeout: null,
        vtyEnd: 4,
        vtyTransport: 'all',
        enablePassword: null,
        localUsers: {},
        aaaEnabled: false,
        aaaAuthLoginDefault: null,
        domainName: null,
        rsaKeyBits: null,
        sshVersion: null,
        bannerLogin: null,
        remoteAccessHistory: { sshLoginOk: false, telnetBlockedSshOnly: false, remoteRefused: false },
        remoteSessions: [],
        clockTimezone: null,
        ntpServers: [],
        snmpCommunities: [],
        loggingHost: null,
        loggingTrap: null,
        syslogMessages: [],
        tftpFiles: {},
        tftpServerIp: null,
        // The pack's flash contents (15_Cisco_Device_Management): the IOS
        // image plus the two signature-definition files. Backups made with
        // `copy running-config flash` are appended by that command.
        flashFiles: [
            { name: 'c2900-universalk9-mz.SPA.151-4.M4.bin', size: 33591768 },
            { name: 'sigdef-category.xml', size: 28282 },
            { name: 'sigdef-default.xml', size: 227537 }
        ],
        configRegister: '0x2102',
        tftpRestored: false,
        startupSaved: false,
        dhcpPools: {},
        dhcpExcluded: [],
        dhcpStats: { discover: 0, request: 0, offer: 0, ack: 0 },
        dhcpRelayBindings: [],
        dhcpHistory: { poolComplete: false, leasedIps: [], maxSimultaneousBindings: 0, releasedWithNoPool: false, relayLeasedIps: [] },
        ipv6UnicastRouting: false,
        ipv6Routes: [],
        cdpRun: true,
        cdpLinks: [],
        cdpFlushes: 0,
        nameServers: [],
        dnsMap: {},
        knownMacs: {},
        arpTable: [],
        resolvedNames: [],
        showHistory: []
    };
}

export function cloneRouter(rt: RouterState): RouterState {
    return JSON.parse(JSON.stringify(rt));
}

// ---------- interface names ----------

// Router interfaces are stored short: 'G0/0', 'G0/1', 'Lo0'. The static labs
// write them that way; outputs use the long form (GigabitEthernet0/1).
// FastEthernet ('Fa0/0') is accepted too — the Pack 14/12 labs (Labs 17-18)
// use Fa interfaces on the 2800-series routers.
export function normalizeRouterIface(raw: string): string | null {
    const fa = raw.trim().match(/^(fa|fastethernet)(\d+)\/(\d+)$/i);
    if (fa) {
        return `Fa${fa[2]}/${fa[3]}`;
    }
    const m = raw.trim().match(/^(g|gi|gigabitethernet)(\d+)\/(\d+)$/i);
    if (m) {
        return `G${m[2]}/${m[3]}`;
    }
    const lo = raw.trim().match(/^(lo|loopback)(\d+)$/i);
    if (lo) {
        return `Lo${lo[2]}`;
    }
    return null;
}

export function displayRouterIface(short: string): string {
    if (short.startsWith('Lo')) {
        return 'Loopback' + short.slice(2);
    }
    if (short.startsWith('Fa')) {
        return 'FastEthernet' + short.slice(2);
    }
    if (short.startsWith('G')) {
        return 'GigabitEthernet' + short.slice(1);
    }
    return short;
}

// Order interfaces the way `show ip interface brief` does: FastEthernet
// before GigabitEthernet before Loopback, then slot/port numerically.
// (Labs 1–16 only had G/Lo, so the old renderers used hardcoded lists.)
export function sortRouterIfaces(names: string[]): string[] {
    const rank = (n: string): number => (n.startsWith('Fa') ? 0 : n.startsWith('G') ? 1 : 2);
    const parts = (n: string): number[] => n.replace(/^(Fa|G|Lo)/, '').split('/').map(Number);
    return [...names].sort((a, b) => {
        const r = rank(a) - rank(b);
        if (r !== 0) {
            return r;
        }
        const pa = parts(a);
        const pb = parts(b);
        for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
            const d = (pa[i] ?? 0) - (pb[i] ?? 0);
            if (d !== 0) {
                return d;
            }
        }
        return 0;
    });
}

// The MAC a router uses on an interface: the interface's own MAC when the
// lab set one (the pack's per-interface MACs in Labs 17-18), else the
// router's MAC.
export function routerIfaceMac(rt: RouterState, name: string): string {
    return rt.interfaces[name]?.mac ?? rt.mac;
}

// Effective link state for a cabled interface (Lab 17), mirroring the
// switch-side helper in ios.ts: up only when this interface is not shut
// down, the peer interface (from the cross map) is not shut down, and
// speed/duplex agree. Interfaces with no CDP link (every other lab) use
// the local shutdown flag only.
export function routerLinkUp(rt: RouterState, iface: string, cross?: CrossMap): boolean {
    const st = rt.interfaces[iface];
    if (!st || st.shutdown) {
        return false;
    }
    const link = rt.cdpLinks.find((l) => l.localIface === iface);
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

export function routerIfaceUp(rt: RouterState, name: string): boolean {
    const st = rt.interfaces[name];
    return !!st && !st.shutdown;
}

// A subinterface is up only when its parent is up, an encapsulation VLAN is
// set, and it is not shut down. Without encapsulation the subinterface is
// down/down, exactly like real IOS.
export function subifUp(rt: RouterState, key: string): boolean {
    const s = rt.subifs[key];
    if (!s) {
        return false;
    }
    const parent = rt.interfaces[s.parent];
    return !!parent && !parent.shutdown && s.vlan !== null && !s.shutdown;
}

// Up-check that works for physical interfaces and subinterfaces alike.
export function routerPathUp(rt: RouterState, iface: string | null): boolean {
    if (!iface) {
        return true;
    }
    if (iface.includes('.')) {
        return subifUp(rt, iface);
    }
    return routerIfaceUp(rt, iface);
}

// Parse `g0/0.10` (any case, long or short form) into its parent and key, or
// null when the text is not a subinterface.
export function parseRouterSubif(raw: string): { parent: string; key: string } | null {
    const m = raw.trim().match(/^(g|gi|gigabitethernet)(\d+)\/(\d+)\.(\d+)$/i);
    if (!m) {
        return null;
    }
    const parent = `G${m[2]}/${m[3]}`;
    return { parent, key: `${parent}.${m[4]}` };
}

// ---------- OSPF derivation ----------

export function routerIdOf(rt: RouterState): string | null {
    if (rt.ospf?.routerId) {
        return rt.ospf.routerId;
    }
    const lo = rt.interfaces['Lo0'];
    if (lo?.ip) {
        return lo.ip;
    }
    let best: string | null = null;
    for (const st of Object.values(rt.interfaces)) {
        if (st.ip && !st.shutdown) {
            if (!best || ipToInt(st.ip) > ipToInt(best)) {
                best = st.ip;
            }
        }
    }
    return best;
}

// The area a network statement assigns to an interface IP, or null if no
// statement covers it. (ip & ~wildcard) === (network & ~wildcard).
export function ospfAreaForInterface(rt: RouterState, ip: string): number | null {
    if (!rt.ospf) {
        return null;
    }
    for (const n of rt.ospf.networks) {
        const w = ipToInt(n.wildcard);
        if (((ipToInt(ip) & ~w) >>> 0) === ((ipToInt(n.network) & ~w) >>> 0)) {
            return n.area;
        }
    }
    return null;
}

function segmentsAdjacent(a: RouterState, b: RouterState): boolean {
    const ia = a.interfaces['G0/1'];
    const ib = b.interfaces['G0/1'];
    if (!ia || !ib || ia.shutdown || ib.shutdown || !ia.ip || !ib.ip) {
        return false;
    }
    if (a.ospf.passive.includes('G0/1') || b.ospf.passive.includes('G0/1')) {
        return false;
    }
    const areaA = ospfAreaForInterface(a, ia.ip);
    const areaB = ospfAreaForInterface(b, ib.ip);
    if (areaA === null || areaB === null || areaA !== areaB) {
        return false;
    }
    // Same subnet (the shared segment).
    return networkOf(ia.ip, '255.255.255.0') === networkOf(ib.ip, '255.255.255.0');
}

export interface OspfNeighbor {
    id: string;
    router: RouterState;
    priority: number;
    address: string;
}

export function ospfNeighbors(rt: RouterState, all: Record<string, RouterState>): OspfNeighbor[] {
    if (!rt.ospf) {
        return [];
    }
    const out: OspfNeighbor[] = [];
    for (const other of Object.values(all)) {
        if (other.id === rt.id || !other.ospf) {
            continue;
        }
        if (!segmentsAdjacent(rt, other)) {
            continue;
        }
        const id = routerIdOf(other);
        if (!id) {
            continue;
        }
        out.push({
            id,
            router: other,
            priority: other.interfaces['G0/1'].ospfPriority,
            address: other.interfaces['G0/1'].ip
        });
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
}

// DR/BDR election on the shared segment: highest priority wins, 0 opts out,
// tie -> highest router ID. Not preemptive in real OSPF; here it is computed
// live from state, so a priority change re-elects (noted where it matters).
export function ospfElection(all: Record<string, RouterState>): { dr: RouterState | null; bdr: RouterState | null } {
    const participants = Object.values(all).filter((rt) => {
        if (!rt.ospf) {
            return false;
        }
        const g = rt.interfaces['G0/1'];
        if (!g || g.shutdown || !g.ip) {
            return false;
        }
        if (rt.ospf.passive.includes('G0/1')) {
            return false;
        }
        return ospfAreaForInterface(rt, g.ip) !== null;
    });
    const sorted = [...participants].sort((a, b) => {
        const pa = a.interfaces['G0/1'].ospfPriority;
        const pb = b.interfaces['G0/1'].ospfPriority;
        if (pb !== pa) {
            return pb - pa;
        }
        const ra = routerIdOf(a) ?? '';
        const rb = routerIdOf(b) ?? '';
        return rb.localeCompare(ra);
    });
    const eligible = sorted.filter((rt) => rt.interfaces['G0/1'].ospfPriority > 0);
    return { dr: eligible[0] ?? null, bdr: eligible[1] ?? null };
}

export function ospfRole(rt: RouterState, all: Record<string, RouterState>): 'DR' | 'BDR' | 'DROTHER' {
    const { dr, bdr } = ospfElection(all);
    if (dr && dr.id === rt.id) {
        return 'DR';
    }
    if (bdr && bdr.id === rt.id) {
        return 'BDR';
    }
    return 'DROTHER';
}

function ifaceBandwidth(iface: string): number {
    if (iface.startsWith('Lo')) {
        return 100000; // loopback cost is always 1
    }
    return 1000; // GigabitEthernet
}

export function ospfCost(rt: RouterState, iface: string): number {
    const st = rt.interfaces[iface];
    if (!st) {
        return 1;
    }
    if (st.ospfCost !== null) {
        return st.ospfCost;
    }
    if (iface.startsWith('Lo')) {
        return 1;
    }
    const ref = rt.ospf?.referenceBandwidth ?? 100;
    return Math.max(1, Math.floor(ref / ifaceBandwidth(iface)));
}

export interface OspfRoute {
    network: string;
    mask: string;
    nextHop: string;
    cost: number;
}

// Routes learned via OSPF: for each adjacent neighbor, the networks it
// advertises (interfaces covered by its network statements), except the
// shared segment itself (directly connected here). Loopbacks are only
// advertised when a network statement covers them — in Lab 2 none does, so
// `ping` to a neighbor's loopback correctly fails for lack of a route.
export function ospfRoutes(rt: RouterState, all: Record<string, RouterState>): OspfRoute[] {
    const routes: OspfRoute[] = [];
    const myShared = rt.interfaces['G0/1'];
    const mySharedNet = myShared?.ip && myShared?.mask ? networkOf(myShared.ip, myShared.mask) : null;
    for (const nb of ospfNeighbors(rt, all)) {
        const nbr = nb.router;
        const myCost = ospfCost(rt, 'G0/1');
        for (const [name, st] of Object.entries(nbr.interfaces)) {
            if (!st.ip || !st.mask) {
                continue;
            }
            if (ospfAreaForInterface(nbr, st.ip) === null) {
                continue;
            }
            const net = networkOf(st.ip, st.mask);
            if (mySharedNet && net === mySharedNet) {
                continue;
            }
            const cost = myCost + ospfCost(nbr, name);
            routes.push({ network: net, mask: st.mask, nextHop: nb.address, cost });
        }
    }
    return routes.sort((a, b) => a.network.localeCompare(b.network));
}

// ---------- RIP / EIGRP derivation (Lab 11) ----------

// The classful network a network statement belongs to: `network 10.0.0.0`
// (class A) covers every 10.x interface; `network 203.0.113.0` (class C)
// covers only 203.0.113.0/24.
export function classfulNetworkOf(ip: string): { network: string; mask: string } {
    const first = Number(ip.split('.')[0]);
    if (first < 128) {
        return { network: `${first}.0.0.0`, mask: '255.0.0.0' };
    }
    if (first < 192) {
        return { network: `${ip.split('.').slice(0, 2).join('.')}.0.0`, mask: '255.255.0.0' };
    }
    return { network: `${ip.split('.').slice(0, 3).join('.')}.0`, mask: '255.255.255.0' };
}

// Is an interface's address covered by one of the router's classful
// network statements? (`network 10.0.0.0` matches any 10.x interface.)
export function ripCoversInterface(networks: string[], ip: string): boolean {
    const mine = classfulNetworkOf(ip);
    for (const n of networks) {
        const stmt = classfulNetworkOf(n);
        if (stmt.network === mine.network && stmt.mask === mine.mask) {
            return true;
        }
    }
    return false;
}

// Two routers share a segment for RIP/EIGRP when they have up interfaces
// on the same network. Returns the interface pair (mine, theirs), or null.
function sharedSegmentPair(a: RouterState, b: RouterState): { mine: string; theirs: string } | null {
    for (const [an, ast] of Object.entries(a.interfaces)) {
        if (!ast.ip || !ast.mask || ast.shutdown) {
            continue;
        }
        for (const [bn, bst] of Object.entries(b.interfaces)) {
            if (!bst.ip || !bst.mask || bst.shutdown) {
                continue;
            }
            if (networkOf(ast.ip, ast.mask) === networkOf(bst.ip, bst.mask) && ast.mask === bst.mask) {
                return { mine: an, theirs: bn };
            }
        }
    }
    return null;
}

export interface IgpNeighbor {
    id: string;
    router: RouterState;
    address: string; // neighbor's interface IP on the shared segment
    iface: string; // my interface on the shared segment
    hold: number; // representative hold time (seconds)
}

// RIP neighbors: both sides run RIP, share an up segment, the segment
// interface is covered by a network statement on both sides, and neither
// side has the interface passive.
export function ripNeighbors(rt: RouterState, all: Record<string, RouterState>): IgpNeighbor[] {
    if (!rt.rip) {
        return [];
    }
    const out: IgpNeighbor[] = [];
    for (const other of Object.values(all)) {
        if (other.id === rt.id || !other.rip) {
            continue;
        }
        const seg = sharedSegmentPair(rt, other);
        if (!seg) {
            continue;
        }
        const mySt = rt.interfaces[seg.mine];
        const theirSt = other.interfaces[seg.theirs];
        if (!mySt.ip || !theirSt.ip) {
            continue;
        }
        if (!ripCoversInterface(rt.rip.networks, mySt.ip) || !ripCoversInterface(other.rip.networks, theirSt.ip)) {
            continue;
        }
        if (rt.rip.passive.includes(seg.mine) || other.rip.passive.includes(seg.theirs)) {
            continue;
        }
        out.push({ id: other.id, router: other, address: theirSt.ip, iface: seg.mine, hold: 11 });
    }
    return out.sort((a, b) => a.address.localeCompare(b.address));
}

// EIGRP neighbors: same adjacency rules, with the EIGRP process.
export function eigrpNeighbors(rt: RouterState, all: Record<string, RouterState>): IgpNeighbor[] {
    if (!rt.eigrp) {
        return [];
    }
    const out: IgpNeighbor[] = [];
    for (const other of Object.values(all)) {
        if (other.id === rt.id || !other.eigrp) {
            continue;
        }
        if (rt.eigrp.as !== other.eigrp.as) {
            continue;
        }
        const seg = sharedSegmentPair(rt, other);
        if (!seg) {
            continue;
        }
        const mySt = rt.interfaces[seg.mine];
        const theirSt = other.interfaces[seg.theirs];
        if (!mySt.ip || !theirSt.ip) {
            continue;
        }
        if (!ripCoversInterface(rt.eigrp.networks, mySt.ip) || !ripCoversInterface(other.eigrp.networks, theirSt.ip)) {
            continue;
        }
        if (rt.eigrp.passive.includes(seg.mine) || other.eigrp.passive.includes(seg.theirs)) {
            continue;
        }
        out.push({ id: other.id, router: other, address: theirSt.ip, iface: seg.mine, hold: 11 });
    }
    return out.sort((a, b) => a.address.localeCompare(b.address));
}

export interface IgpRoute {
    network: string;
    mask: string;
    nextHop: string;
    metric: number; // RIP: hop count; EIGRP: representative composite metric
    iface: string; // my egress interface toward the next hop
}

// Networks a router advertises into RIP/EIGRP: its connected networks
// whose interface is covered by a network statement. (A passive
// interface's network is still advertised — passive only stops hellos
// on that interface, so no adjacency forms there, but the subnet is
// still announced via the other interfaces.)
function igpAdvertisedNetworks(rt: RouterState, networks: string[]): { network: string; mask: string }[] {
    const out: { network: string; mask: string }[] = [];
    for (const st of Object.values(rt.interfaces)) {
        if (!st.ip || !st.mask || st.shutdown) {
            continue;
        }
        if (!ripCoversInterface(networks, st.ip)) {
            continue;
        }
        const net = networkOf(st.ip, st.mask);
        if (!out.some((o) => o.network === net && o.mask === st.mask)) {
            out.push({ network: net, mask: st.mask });
        }
    }
    return out;
}

// BFS over the adjacency graph: every network reachable through
// neighbors, with the hop count. The receiver's own connected networks
// are excluded (they are connected here, not learned).
function igpRoutesBfs(
    rt: RouterState,
    all: Record<string, RouterState>,
    neighborsOf: (r: RouterState) => IgpNeighbor[],
    advertisedOf: (r: RouterState) => { network: string; mask: string }[],
    metricForHops: (hops: number) => number,
    includeDefault: (r: RouterState) => boolean
): IgpRoute[] {
    const myConnected = new Set(
        Object.values(rt.interfaces)
            .filter((st) => st.ip && st.mask && !st.shutdown)
            .map((st) => `${networkOf(st.ip!, st.mask!)}/${st.mask!}`)
    );
    const best = new Map<string, IgpRoute>(); // key -> lowest-hop route
    const queue: { router: RouterState; hops: number; via: IgpNeighbor }[] = [];
    for (const nb of neighborsOf(rt)) {
        queue.push({ router: nb.router, hops: 1, via: nb });
    }
    const visited = new Set<string>([rt.id]);
    while (queue.length > 0) {
        const { router, hops, via } = queue.shift()!;
        if (visited.has(router.id)) {
            continue;
        }
        visited.add(router.id);
        // BFS visits in increasing hop order, so the first route seen for
        // a prefix is the lowest-hop (lowest-metric) one.
        for (const net of advertisedOf(router)) {
            const key = `${net.network}/${net.mask}`;
            if (myConnected.has(key) || best.has(key)) {
                continue;
            }
            best.set(key, { network: net.network, mask: net.mask, nextHop: via.address, metric: metricForHops(hops), iface: via.iface });
        }
        // The default route, when this neighbor originates it.
        if (includeDefault(router) && !best.has('0.0.0.0/0.0.0.0')) {
            best.set('0.0.0.0/0.0.0.0', { network: '0.0.0.0', mask: '0.0.0.0', nextHop: via.address, metric: metricForHops(hops), iface: via.iface });
        }
        for (const nb of neighborsOf(router)) {
            if (!visited.has(nb.router.id)) {
                queue.push({ router: nb.router, hops: hops + 1, via });
            }
        }
    }
    // Second pass: equal-cost paths via a different next hop are also
    // installed (real IOS load-balances them). Re-walk one hop out and
    // keep any route whose metric ties the best for its prefix.
    const out = [...best.values()];
    for (const nb of neighborsOf(rt)) {
        for (const net of advertisedOf(nb.router)) {
            const key = `${net.network}/${net.mask}`;
            if (myConnected.has(key)) {
                continue;
            }
            const bestRoute = best.get(key);
            if (!bestRoute) {
                continue;
            }
            const candidate: IgpRoute = { network: net.network, mask: net.mask, nextHop: nb.address, metric: metricForHops(1), iface: nb.iface };
            if (candidate.metric === bestRoute.metric && candidate.nextHop !== bestRoute.nextHop) {
                out.push(candidate);
            }
        }
        if (includeDefault(nb.router)) {
            const bestRoute = best.get('0.0.0.0/0.0.0.0');
            if (bestRoute && metricForHops(1) === bestRoute.metric && nb.address !== bestRoute.nextHop) {
                out.push({ network: '0.0.0.0', mask: '0.0.0.0', nextHop: nb.address, metric: metricForHops(1), iface: nb.iface });
            }
        }
    }
    return out.sort((a, b) => a.network.localeCompare(b.network) || a.nextHop.localeCompare(b.nextHop));
}

export function ripRoutes(rt: RouterState, all: Record<string, RouterState>): IgpRoute[] {
    if (!rt.rip) {
        return [];
    }
    return igpRoutesBfs(
        rt,
        all,
        (r) => ripNeighbors(r, all),
        (r) => (r.rip ? igpAdvertisedNetworks(r, r.rip.networks) : []),
        (hops) => hops,
        (r) => !!r.rip?.defaultOriginate
    );
}

export function eigrpRoutes(rt: RouterState, all: Record<string, RouterState>): IgpRoute[] {
    if (!rt.eigrp) {
        return [];
    }
    // Representative composite metric: 30720 for one hop, +2560 per
    // additional hop (the pack's one-hop value; the per-hop step is the
    // sim's own convention, documented here rather than measured).
    return igpRoutesBfs(
        rt,
        all,
        (r) => eigrpNeighbors(r, all),
        (r) => (r.eigrp ? igpAdvertisedNetworks(r, r.eigrp.networks) : []),
        (hops) => 30720 + 2560 * (hops - 1),
        () => false // EIGRP does not originate the default in this lab
    );
}

// ---------- DHCP derivation (Lab 7) ----------

// A pool can lease only when it has a network, a default-router, and at
// least one excluded range — the three pieces the lab configures before the
// PCs ever ask. DNS is not required for the lease itself.
export function dhcpPoolComplete(pool: DhcpPoolState): boolean {
    return pool.network !== null && pool.mask !== null && pool.defaultRouter !== null;
}

export function dhcpPoolLeasable(rt: RouterState, pool: DhcpPoolState): boolean {
    return dhcpPoolComplete(pool) && rt.dhcpExcluded.length > 0;
}

// How many excluded addresses fall inside this pool's network.
export function dhcpExcludedCount(rt: RouterState, pool: DhcpPoolState): number {
    if (!pool.network || !pool.mask) {
        return 0;
    }
    const net = ipToInt(pool.network);
    const mask = ipToInt(pool.mask);
    let n = 0;
    for (const r of rt.dhcpExcluded) {
        let cur = ipToInt(r.first);
        const last = ipToInt(r.last);
        while (cur <= last) {
            if ((cur & mask) >>> 0 === net) {
                n++;
            }
            cur++;
        }
    }
    return n;
}

function dhcpLeaseDays(pool: DhcpPoolState): number {
    return pool.leaseDays ?? 1;
}

// First free host address in the pool's network: skips the network and
// broadcast addresses, every excluded address, the router's own interface
// address on that network, and addresses already bound.
export function dhcpNextFreeIp(rt: RouterState, pool: DhcpPoolState): string | null {
    if (!pool.network || !pool.mask) {
        return null;
    }
    const net = ipToInt(pool.network);
    const mask = ipToInt(pool.mask);
    const broadcast = (net | ~mask) >>> 0;
    const bound = new Set(pool.bindings.map((b) => b.ip));
    const ownIps = new Set(Object.values(rt.interfaces).map((st) => st.ip));
    for (let cur = net + 1; cur < broadcast; cur++) {
        const ip = [(cur >>> 24) & 255, (cur >>> 16) & 255, (cur >>> 8) & 255, cur & 255].join('.');
        if (bound.has(ip) || ownIps.has(ip)) {
            continue;
        }
        if (rt.dhcpExcluded.some((r) => cur >= ipToInt(r.first) && cur <= ipToInt(r.last))) {
            continue;
        }
        return ip;
    }
    return null;
}

// The DHCP Client-ID for a MAC: '01' (Ethernet) + the MAC, regrouped in
// 4-hex-digit groups like real IOS (0001.42aa.1010 -> 0100.0142.aa10.10).
export function dhcpClientId(mac: string): string {
    const hex = '01' + mac.replace(/\./g, '').toLowerCase();
    return `${hex.slice(0, 4)}.${hex.slice(4, 8)}.${hex.slice(8, 12)}.${hex.slice(12, 14)}`;
}
// Preference: a complete local pool on that interface's network; otherwise
// the external server named by `ip helper-address` on that interface.
export function dhcpLeaseForPc(
    rt: RouterState,
    pc: PcState
): { ip: string; mask: string; gateway: string; dns: string; serverIp: string; via: 'local' | 'helper' } | null {
    const ifaceName = pc.lanIface;
    if (!ifaceName) {
        return null;
    }
    const iface = rt.interfaces[ifaceName];
    if (!iface || iface.shutdown || !iface.ip || !iface.mask) {
        return null;
    }
    const lanNet = networkOf(iface.ip, iface.mask);
    // A renew for an address this PC already holds keeps it.
    for (const pool of Object.values(rt.dhcpPools)) {
        const existing = pool.bindings.find((b) => b.mac === pcMacCisco(pc.mac));
        if (existing && pool.network === lanNet) {
            return {
                ip: existing.ip,
                mask: pool.mask ?? iface.mask,
                gateway: pool.defaultRouter ?? iface.ip,
                dns: pool.dnsServers[0] ?? '8.8.8.8',
                serverIp: iface.ip,
                via: 'local'
            };
        }
    }
    // Local pool on this network?
    for (const pool of Object.values(rt.dhcpPools)) {
        if (pool.network !== lanNet || !dhcpPoolLeasable(rt, pool)) {
            continue;
        }
        const ip = dhcpNextFreeIp(rt, pool);
        if (!ip) {
            return null;
        }
        pool.bindings.push({
            ip,
            mac: pcMacCisco(pc.mac),
            clientId: dhcpClientId(pcMacCisco(pc.mac)),
            hostname: pc.hostname,
            expires: DHCP_LEASE_EXPIRES
        });
        rt.dhcpStats.discover++;
        rt.dhcpStats.request++;
        rt.dhcpStats.offer++;
        rt.dhcpStats.ack++;
        dhcpNoteState(rt);
        return {
            ip,
            mask: pool.mask ?? iface.mask,
            gateway: pool.defaultRouter ?? iface.ip,
            dns: pool.dnsServers[0] ?? '8.8.8.8',
            serverIp: iface.ip,
            via: 'local'
        };
    }
    // No local pool: relay to the external server, if one is configured.
    // The external server's scope mirrors the pack (10.10.10.0/24, DNS
    // 10.10.20.10). R1 keeps no binding in `show ip dhcp binding` — those
    // leases live on the external server — but it remembers what it relayed
    // (dhcpRelayBindings) so two PCs never get the same address, and a
    // renew for an address this PC already holds from the server keeps it.
    if (iface.helperAddress) {
        const relayExisting = rt.dhcpRelayBindings.find((b) => b.mac === pcMacCisco(pc.mac));
        if (relayExisting) {
            return { ip: relayExisting.ip, mask: iface.mask, gateway: iface.ip, dns: '10.10.20.10', serverIp: iface.helperAddress, via: 'helper' };
        }
        const used = new Set<string>();
        for (const pool of Object.values(rt.dhcpPools)) {
            for (const b of pool.bindings) {
                used.add(b.ip);
            }
        }
        for (const b of rt.dhcpRelayBindings) {
            used.add(b.ip);
        }
        const net = ipToInt(lanNet);
        const mask = ipToInt(iface.mask);
        const broadcast = (net | ~mask) >>> 0;
        for (let cur = net + 1; cur < broadcast; cur++) {
            const ip = [(cur >>> 24) & 255, (cur >>> 16) & 255, (cur >>> 8) & 255, cur & 255].join('.');
            if (ip === iface.ip || used.has(ip)) {
                continue;
            }
            // First free address in the external server's scope: the
            // router's own .1 is skipped, so PC1 gets .2 and PC2 gets .3
            // (the server has no excluded range of its own in this model).
            rt.dhcpRelayBindings.push({
                ip,
                mac: pcMacCisco(pc.mac),
                clientId: dhcpClientId(pcMacCisco(pc.mac)),
                hostname: pc.hostname,
                expires: DHCP_LEASE_EXPIRES
            });
            if (!rt.dhcpHistory.relayLeasedIps.includes(ip)) {
                rt.dhcpHistory.relayLeasedIps.push(ip);
            }
            return { ip, mask: iface.mask, gateway: iface.ip, dns: '10.10.20.10', serverIp: iface.helperAddress, via: 'helper' };
        }
    }
    return null;
}

// Record Lab 7 milestones as they happen (see DhcpHistory). Called after
// every successful router command (via finishRouter) and after every lease,
// so a milestone survives the step-5 cleanup that deletes the pool.
function dhcpNoteState(rt: RouterState): void {
    for (const pool of Object.values(rt.dhcpPools)) {
        if (dhcpPoolComplete(pool) && pool.dnsServers.length > 0 && dhcpExcludedCount(rt, pool) > 0) {
            rt.dhcpHistory.poolComplete = true;
        }
        for (const b of pool.bindings) {
            if (!rt.dhcpHistory.leasedIps.includes(b.ip)) {
                rt.dhcpHistory.leasedIps.push(b.ip);
            }
        }
    }
    const total = Object.values(rt.dhcpPools).reduce((n, p) => n + p.bindings.length, 0);
    if (total > rt.dhcpHistory.maxSimultaneousBindings) {
        rt.dhcpHistory.maxSimultaneousBindings = total;
    }
}

// Release a PC's local binding (called from pc.ts on `ipconfig /release`).
export function dhcpReleasePc(rt: RouterState, pc: PcState): void {
    const mac = pcMacCisco(pc.mac);
    for (const pool of Object.values(rt.dhcpPools)) {
        pool.bindings = pool.bindings.filter((b) => b.mac !== mac);
    }
    rt.dhcpRelayBindings = rt.dhcpRelayBindings.filter((b) => b.mac !== mac);
    // A release while no pool is configured is the step-5 cleanup.
    if (Object.keys(rt.dhcpPools).length === 0) {
        rt.dhcpHistory.releasedWithNoPool = true;
    }
}

// Convert a Windows MAC (00-01-42-AA-10-10) to Cisco form (0001.42aa.1010).
export function pcMacCisco(mac: string): string {
    const hex = mac.replace(/-/g, '').toLowerCase();
    if (hex.length !== 12) {
        return mac.toLowerCase();
    }
    return `${hex.slice(0, 4)}.${hex.slice(4, 8)}.${hex.slice(8, 12)}`;
}

// ---------- HSRP derivation (Lab 8) ----------

export function hsrpVirtualMac(group: number): string {
    return `0000.0C07.AC${group.toString(16).toUpperCase().padStart(2, '0')}`;
}

// Effective priority: configured priority minus the decrement for every
// tracked interface that is currently down (default decrement 10).
export function hsrpEffectivePriority(rt: RouterState, iface: string, group: number): number {
    const g = rt.interfaces[iface]?.hsrp[group];
    if (!g) {
        return 100;
    }
    let p = g.priority;
    for (const t of g.tracked) {
        const st = rt.interfaces[t.iface];
        if (!st || st.shutdown) {
            p -= t.decrement;
        }
    }
    return Math.max(0, p);
}

function hsrpGroupName(iface: string, group: number): string {
    const short = iface.startsWith('G') ? `Gig${iface.slice(1)}` : iface;
    return `hsrp-${short}-${group}`;
}

// Recompute the HSRP election for every interface+group in the lab. Called
// after every router command (via finishRouter); idempotent — roles and the
// state-changes counter only move when something actually changes.
//
// Election rules (real HSRP):
//   - Candidates: routers with the group configured, a virtual IP set, and
//     the interface up.
//   - No incumbent: highest effective priority wins, tie -> highest
//     physical IP.
//   - Incumbent stays unless a candidate with a higher effective priority
//     has preempt, or the incumbent's own effective priority just dropped
//     (a tracked interface went down) — a drop re-runs the election, so a
//     tie then falls to the highest IP.
export function syncHsrp(all: Record<string, RouterState>): void {
    const keys = new Set<string>();
    for (const rt of Object.values(all)) {
        for (const [iface, st] of Object.entries(rt.interfaces)) {
            for (const g of Object.keys(st.hsrp)) {
                keys.add(`${iface}:${g}`);
            }
        }
    }
    for (const key of keys) {
        const [iface, groupStr] = key.split(':');
        const group = Number(groupStr);
        const participants = Object.values(all).filter((rt) => {
            const g = rt.interfaces[iface]?.hsrp[group];
            return g && g.virtualIp !== null;
        });
        if (participants.length === 0) {
            continue;
        }
        const candidates = participants.filter((rt) => {
            const st = rt.interfaces[iface];
            return st && !st.shutdown;
        });
        const setRole = (rt: RouterState, role: 'Active' | 'Standby' | 'Init', activeIp: string | null) => {
            const g = rt.interfaces[iface].hsrp[group];
            if (g.role !== role) {
                g.role = role;
                g.stateChanges++;
            }
            g.activeId = activeIp;
            g.lastEffPri = hsrpEffectivePriority(rt, iface, group);
        };
        if (candidates.length === 0) {
            for (const rt of participants) {
                setRole(rt, 'Init', null);
            }
            continue;
        }
        const incumbent = candidates.find((rt) => rt.interfaces[iface].hsrp[group].role === 'Active') ?? null;
        let winner: RouterState;
        if (incumbent) {
            const incPri = hsrpEffectivePriority(incumbent, iface, group);
            const incLast = incumbent.interfaces[iface].hsrp[group].lastEffPri;
            const weakened = incPri < incLast;
            const challenger = candidates
                .filter((rt) => rt.id !== incumbent.id)
                .sort((a, b) => {
                    const pa = hsrpEffectivePriority(a, iface, group);
                    const pb = hsrpEffectivePriority(b, iface, group);
                    if (pb !== pa) {
                        return pb - pa;
                    }
                    return ipToInt(b.interfaces[iface].ip ?? '0.0.0.0') - ipToInt(a.interfaces[iface].ip ?? '0.0.0.0');
                })[0];
            if (
                challenger &&
                hsrpEffectivePriority(challenger, iface, group) > incPri &&
                challenger.interfaces[iface].hsrp[group].preempt
            ) {
                winner = challenger;
            } else if (weakened) {
                // The incumbent got weaker: re-elect from scratch (tie ->
                // highest physical IP).
                winner = [...candidates].sort((a, b) => {
                    const pa = hsrpEffectivePriority(a, iface, group);
                    const pb = hsrpEffectivePriority(b, iface, group);
                    if (pb !== pa) {
                        return pb - pa;
                    }
                    return ipToInt(b.interfaces[iface].ip ?? '0.0.0.0') - ipToInt(a.interfaces[iface].ip ?? '0.0.0.0');
                })[0];
            } else {
                winner = incumbent;
            }
        } else {
            winner = [...candidates].sort((a, b) => {
                const pa = hsrpEffectivePriority(a, iface, group);
                const pb = hsrpEffectivePriority(b, iface, group);
                if (pb !== pa) {
                    return pb - pa;
                }
                return ipToInt(b.interfaces[iface].ip ?? '0.0.0.0') - ipToInt(a.interfaces[iface].ip ?? '0.0.0.0');
            })[0];
        }
        const activeIp = winner.interfaces[iface].ip;
        for (const rt of participants) {
            if (!candidates.includes(rt)) {
                setRole(rt, 'Init', activeIp);
            } else if (rt.id === winner.id) {
                setRole(rt, 'Active', activeIp);
            } else {
                setRole(rt, 'Standby', activeIp);
                // A standby router outranking the active one is the visible
                // proof that HSRP does not preempt by default.
                if (hsrpEffectivePriority(rt, iface, group) > hsrpEffectivePriority(winner, iface, group)) {
                    rt.interfaces[iface].hsrp[group].sawHigherPriorityStandby = true;
                }
            }
        }
    }
}

// The router that is currently active for a virtual IP, or null when no
// router is active for it (HSRP down / not configured).
export function hsrpActiveRouter(all: Record<string, RouterState>, virtualIp: string): RouterState | null {
    for (const rt of Object.values(all)) {
        for (const st of Object.values(rt.interfaces)) {
            for (const g of Object.values(st.hsrp)) {
                if (g.virtualIp === virtualIp && g.role === 'Active') {
                    return rt;
                }
            }
        }
    }
    return null;
}

// ---------- IPv6 derivation (Lab 9) ----------

// Is IPv6 enabled on this interface? (A global address, or a manual
// link-local, enables it — an interface with neither has no IPv6.)
export function ifaceIpv6Enabled(rt: RouterState, iface: string): boolean {
    const st = rt.interfaces[iface];
    return !!st && (st.ipv6Addr !== null || st.ipv6LinkLocal !== null);
}

// Effective link-local: manual wins; otherwise the auto EUI-64 address
// derived from the device MAC, when IPv6 is enabled on the interface.
export function ipv6LinkLocalOf(rt: RouterState, iface: string): string | null {
    const st = rt.interfaces[iface];
    if (!st) {
        return null;
    }
    if (st.ipv6LinkLocal) {
        return st.ipv6LinkLocal;
    }
    if (st.ipv6Addr) {
        return ipv6LinkLocal(rt.mac);
    }
    return null;
}

// Connected IPv6 networks on interfaces that are up and addressed.
export function ipv6Connected(rt: RouterState): { network: string; prefix: number; iface: string }[] {
    const out: { network: string; prefix: number; iface: string }[] = [];
    for (const [name, st] of Object.entries(rt.interfaces)) {
        if (!st.ipv6Addr || st.ipv6Prefix === null || st.shutdown) {
            continue;
        }
        const net = ipv6NetworkOf(st.ipv6Addr, st.ipv6Prefix);
        if (net) {
            out.push({ network: net, prefix: st.ipv6Prefix, iface: name });
        }
    }
    return out;
}

export type Ipv6Lookup =
    | { kind: 'local'; iface: string }
    | { kind: 'connected'; iface: string; network: string; prefix: number }
    | { kind: 'static'; nextHop: string; prefix: number }
    | null;

// Longest-prefix match over this router's IPv6 RIB (local addresses,
// connected networks, static routes). The default ::/0 matches last.
export function ipv6Lookup(rt: RouterState, dst: string): Ipv6Lookup {
    const target = normalizeIpv6(dst);
    if (!target) {
        return null;
    }
    for (const [name, st] of Object.entries(rt.interfaces)) {
        if (st.ipv6Addr && normalizeIpv6(st.ipv6Addr) === target) {
            return { kind: 'local', iface: name };
        }
        const ll = ipv6LinkLocalOf(rt, name);
        if (ll && normalizeIpv6(ll) === target) {
            return { kind: 'local', iface: name };
        }
    }
    let best: Ipv6Lookup = null;
    let bestLen = -1;
    for (const c of ipv6Connected(rt)) {
        if (c.prefix > bestLen && ipv6InNetwork(target, c.network, c.prefix)) {
            best = { kind: 'connected', iface: c.iface, network: c.network, prefix: c.prefix };
            bestLen = c.prefix;
        }
    }
    for (const s of rt.ipv6Routes) {
        if (s.prefixLen > bestLen && ipv6InNetwork(target, s.prefix, s.prefixLen)) {
            best = { kind: 'static', nextHop: s.nextHop, prefix: s.prefixLen };
            bestLen = s.prefixLen;
        }
    }
    return best;
}

// The router that owns an exact global IPv6 address (interface address).
export function ipv6Owner(all: Record<string, RouterState>, ip: string): RouterState | null {
    const target = normalizeIpv6(ip);
    if (!target) {
        return null;
    }
    for (const rt of Object.values(all)) {
        for (const st of Object.values(rt.interfaces)) {
            if (st.ipv6Addr && normalizeIpv6(st.ipv6Addr) === target) {
                return rt;
            }
        }
    }
    return null;
}

// Do two routers share an IPv6 segment (the same connected network on one
// interface each, both up)? Used for link-local pings and ND neighbors.
export function ipv6ShareSegment(a: RouterState, b: RouterState): string | null {
    for (const ca of ipv6Connected(a)) {
        for (const cb of ipv6Connected(b)) {
            if (ca.network === cb.network && ca.prefix === cb.prefix) {
                return ca.iface;
            }
        }
    }
    return null;
}

// Walk a packet from srcId toward dst, following the IPv6 RIB hop by hop.
// Every router the packet passes through (all but the source and the
// owner) must have ipv6 unicast-routing on — without it, the router will
// not forward, exactly like the pack's step 21. Returns true only when
// the packet reaches the owner of dst.
export function ipv6Forward(all: Record<string, RouterState>, srcId: string, dst: string): boolean {
    const target = normalizeIpv6(dst);
    if (!target) {
        return false;
    }
    const owner = ipv6Owner(all, target);
    if (!owner) {
        return false;
    }
    const visited = new Set<string>();
    let cur = all[srcId];
    if (!cur) {
        return false;
    }
    for (;;) {
        if (cur.id === owner.id) {
            return true;
        }
        if (visited.has(cur.id)) {
            return false;
        }
        visited.add(cur.id);
        if (cur.id !== srcId && !cur.ipv6UnicastRouting) {
            return false;
        }
        const hop = ipv6Lookup(cur, target);
        if (!hop) {
            return false;
        }
        if (hop.kind === 'local' || hop.kind === 'connected') {
            // Delivered onto the segment that holds the destination. The
            // owner must actually be on that segment (interface up) —
            // otherwise the address is unreachable despite the prefix.
            if (hop.kind === 'connected') {
                const onSegment = ipv6Connected(owner).some((c) => c.network === hop.network && c.prefix === hop.prefix);
                if (!onSegment) {
                    return false;
                }
            }
            return true;
        }
        // Static route: the next hop must be a neighbor on a connected
        // segment, and the neighbor must own that next-hop address.
        const next = ipv6Owner(all, hop.nextHop);
        if (!next || next.id === cur.id) {
            return false;
        }
        const shared = ipv6ShareSegment(cur, next);
        if (!shared) {
            return false;
        }
        cur = next;
    }
}

// IPv6 ping from a router: link-local targets stay on the shared segment
// (no forwarding, no unicast-routing needed — pack step 11); global
// targets need a forwarding path there and a return path back.
export function routerPing6(rt: RouterState, all: Record<string, RouterState>, target: string): string[] {
    const lines = ['Type escape sequence to abort.', `Sending 5, 100-byte ICMP Echos to ${target}, timeout is 2 seconds:`];
    const norm = normalizeIpv6(target);
    let ok = false;
    if (norm && norm.startsWith('FE80:')) {
        // Link-local: the target must be a neighbor's link-local on a
        // segment this router shares, or this router's own.
        for (const [name, st] of Object.entries(rt.interfaces)) {
            if (ipv6LinkLocalOf(rt, name) === norm) {
                ok = true;
            }
        }
        if (!ok) {
            for (const other of Object.values(all)) {
                if (other.id === rt.id) {
                    continue;
                }
                for (const [name] of Object.entries(other.interfaces)) {
                    if (ipv6LinkLocalOf(other, name) === norm && ipv6ShareSegment(rt, other)) {
                        ok = true;
                    }
                }
            }
        }
        // Real IOS asks for the output interface on a link-local ping; the
        // sim picks the shared segment itself and names it.
        if (ok) {
            let outIface: string | null = null;
            for (const [name, st] of Object.entries(rt.interfaces)) {
                if (ipv6LinkLocalOf(rt, name) === norm) {
                    outIface = name;
                }
            }
            if (!outIface) {
                for (const other of Object.values(all)) {
                    if (other.id === rt.id) {
                        continue;
                    }
                    const shared = ipv6ShareSegment(rt, other);
                    if (shared) {
                        for (const [name] of Object.entries(other.interfaces)) {
                            if (ipv6LinkLocalOf(other, name) === norm) {
                                outIface = shared;
                            }
                        }
                    }
                }
            }
            lines.splice(1, 0, `Output Interface: ${displayRouterIface(outIface ?? 'G0/0')}`);
        }
    } else if (norm) {
        ok = ipv6Forward(all, rt.id, norm) && ipv6ReverseOk(all, rt.id, norm);
    }
    if (ok) {
        lines.push('!!!!!');
        lines.push('Success rate is 100 percent (5/5), round-trip min/avg/max = 1/1/1 ms');
    } else {
        lines.push('.....');
        lines.push('Success rate is 0 percent (0/5)');
    }
    return lines;
}

// The return path: from the owner of `dst` back to the source router's own
// address on the segment it sent from. The source's address is the one on
// the interface facing the first hop — approximated here by any of the
// source's global addresses (the RIB walk only needs the owner to have a
// route back to the source's network).
function ipv6ReverseOk(all: Record<string, RouterState>, srcId: string, dst: string): boolean {
    const owner = ipv6Owner(all, dst);
    const src = all[srcId];
    if (!owner || !src || owner.id === srcId) {
        return owner?.id === srcId;
    }
    // Find a global address of the source that the owner can route to.
    for (const st of Object.values(src.interfaces)) {
        if (!st.ipv6Addr) {
            continue;
        }
        if (ipv6Forward(all, owner.id, st.ipv6Addr)) {
            return true;
        }
    }
    return false;
}

// ---------- ACL evaluation ----------

export interface Packet {
    protocol: 'tcp' | 'udp' | 'icmp' | 'ip';
    src: string;
    dst: string;
    dstPort: number | null; // destination port for TCP/UDP
    established: boolean; // TCP ACK/RST set (return traffic)
    icmpType: string | null; // e.g. 'echo', 'echo-reply' — ICMP only
}

function ipMatches(pattern: string, wildcard: string, ip: string): boolean {
    if (pattern === 'any') {
        return true;
    }
    const w = ipToInt(wildcard);
    return ((ipToInt(ip) & ~w) >>> 0) === ((ipToInt(pattern) & ~w) >>> 0);
}

export function aclMatchesEntry(e: AclEntry, p: Packet): boolean {
    if (e.protocol && e.protocol !== 'ip' && e.protocol !== p.protocol) {
        return false;
    }
    if (!ipMatches(e.src, e.srcWildcard, p.src)) {
        return false;
    }
    if (e.protocol) {
        if (!ipMatches(e.dst, e.dstWildcard, p.dst)) {
            return false;
        }
        if (e.dstPort !== null && p.dstPort !== e.dstPort) {
            return false;
        }
        if (e.established && !p.established) {
            return false;
        }
        if (e.icmpType !== null && e.icmpType !== p.icmpType) {
            return false;
        }
    }
    return true;
}

// First matching entry wins; the implicit deny at the end drops the rest.
// The matching entry's counter increments per packet (count = packets).
export function evaluateAcl(acl: AclState, p: Packet, count = 1): 'permit' | 'deny' {
    for (const e of acl.entries) {
        if (aclMatchesEntry(e, p)) {
            e.matches += count;
            return e.action;
        }
    }
    return 'deny';
}

// ---------- NAT ----------

// Translate an inside packet heading out (PAT). Returns the global address
// and records a dynamic translation + hits (one per packet, count = packets);
// null when no PAT rule applies (the packet leaves untranslated and the
// reply cannot come back).
export function natTranslateOut(
    rt: RouterState,
    srcIp: string,
    dstIp: string,
    proto: string,
    srcPort: number,
    count = 1
): { globalIp: string; globalPort: number } | null {
    for (const rule of rt.natRules) {
        if (rule.kind !== 'pat') {
            continue;
        }
        const acl = rt.acls[rule.acl];
        if (!acl) {
            continue;
        }
        const verdict = evaluateAcl(acl, { protocol: 'ip', src: srcIp, dst: dstIp, dstPort: null, established: false, icmpType: null }, count);
        if (verdict !== 'permit') {
            continue;
        }
        const outIf = rt.interfaces[rule.iface];
        if (!outIf || !outIf.ip || outIf.shutdown) {
            continue;
        }
        const port = rule.overload ? rt.natNextPort++ : srcPort;
        rt.natTranslations.push({
            proto,
            insideGlobal: `${outIf.ip}:${port}`,
            insideLocal: `${srcIp}:${srcPort}`,
            outsideLocal: `${dstIp}:${srcPort}`,
            outsideGlobal: `${dstIp}:${srcPort}`,
            isStatic: false
        });
        rt.natHits += count;
        const active = rt.natTranslations.filter((t) => !t.isStatic || t.outsideLocal !== '---').length;
        if (active > rt.natPeak) {
            rt.natPeak = active;
        }
        return { globalIp: outIf.ip, globalPort: port };
    }
    rt.natMisses += count;
    return null;
}

// Find the translation for a return packet addressed to a global address.
export function natReverseLookup(
    rt: RouterState,
    proto: string,
    globalIp: string,
    globalPort: number
): NatTranslation | null {
    const want = `${globalIp}:${globalPort}`;
    // Static mappings first (they win over the PAT pool).
    for (const t of rt.natTranslations) {
        if (t.isStatic && t.proto === proto && t.insideGlobal === want) {
            return t;
        }
    }
    for (const t of rt.natTranslations) {
        if (!t.isStatic && t.proto === proto && t.insideGlobal === want) {
            return t;
        }
    }
    return null;
}

// Static mapping rows are always shown in `show ip nat translations`, even
// with no session yet (outside shows ---). Call after config changes.
export function syncStaticTranslations(rt: RouterState): void {
    rt.natTranslations = rt.natTranslations.filter((t) => !t.isStatic);
    for (const rule of rt.natRules) {
        if (rule.kind === 'static-tcp') {
            const outIf = rt.interfaces[rule.outsideIf];
            const globalIp = outIf?.ip ?? '0.0.0.0';
            rt.natTranslations.push({
                proto: 'tcp',
                insideGlobal: `${globalIp}:${rule.outsidePort}`,
                insideLocal: `${rule.insideIp}:${rule.insidePort}`,
                outsideLocal: '---',
                outsideGlobal: '---',
                isStatic: true
            });
        } else if (rule.kind === 'static') {
            rt.natTranslations.push({
                proto: '---',
                insideGlobal: rule.outsideIp,
                insideLocal: rule.insideIp,
                outsideLocal: '---',
                outsideGlobal: '---',
                isStatic: true
            });
        }
    }
}

// ---------- routing table (for show ip route + ping) ----------

export interface RouteEntry {
    kind: 'C' | 'L' | 'O' | 'S' | 'R' | 'D';
    network: string;
    mask: string;
    nextHop: string | null;
    adminDistance: number | null;
    metric: number | null;
    iface: string | null;
    age: string | null; // OSPF/RIP/EIGRP uptime, representative value
}

// All routes this router knows, in table order.
//
// Connected/local routes appear only for interfaces that are up — a
// shutdown interface's network leaves the table, like real IOS. Static
// routes are installed per prefix by administrative distance: only the
// lowest-AD reachable route for a prefix is in the RIB (equal-AD
// reachable routes are all installed, i.e. load-balanced). A static
// whose next hop is not on a connected, up network is not installed at
// all — that is what makes a floating static (AD 200) sit out until the
// primary (AD 1) link goes down. Dynamic routes (OSPF/RIP/EIGRP) are
// selected the same way: lowest AD wins per prefix, then lowest metric.
export function allRoutes(rt: RouterState, all: Record<string, RouterState>): RouteEntry[] {
    const routes: RouteEntry[] = [];
    for (const [name, st] of Object.entries(rt.interfaces)) {
        if (!st.ip || !st.mask || st.shutdown) {
            continue;
        }
        if (name.startsWith('Lo')) {
            routes.push({
                kind: 'L',
                network: st.ip,
                mask: '255.255.255.255',
                nextHop: null,
                adminDistance: 0,
                metric: null,
                iface: name,
                age: null
            });
            continue;
        }
        const net = networkOf(st.ip, st.mask);
        routes.push({
            kind: 'C',
            network: net,
            mask: st.mask,
            nextHop: null,
            adminDistance: 0,
            metric: null,
            iface: name,
            age: null
        });
        routes.push({
            kind: 'L',
            network: st.ip,
            mask: '255.255.255.255',
            nextHop: null,
            adminDistance: 0,
            metric: null,
            iface: name,
            age: null
        });
    }
    for (const [key, s] of Object.entries(rt.subifs)) {
        if (!s.ip || !s.mask || !subifUp(rt, key)) {
            continue;
        }
        const net = networkOf(s.ip, s.mask);
        routes.push({
            kind: 'C',
            network: net,
            mask: s.mask,
            nextHop: null,
            adminDistance: 0,
            metric: null,
            iface: key,
            age: null
        });
        routes.push({
            kind: 'L',
            network: s.ip,
            mask: '255.255.255.255',
            nextHop: null,
            adminDistance: 0,
            metric: null,
            iface: key,
            age: null
        });
    }
    // Dynamic routes: OSPF, RIP, EIGRP — lowest AD wins per prefix, then
    // lowest metric; equal-cost paths are all installed.
    const dynamic: RouteEntry[] = [];
    for (const r of ospfRoutes(rt, all)) {
        dynamic.push({
            kind: 'O',
            network: r.network,
            mask: r.mask,
            nextHop: r.nextHop,
            adminDistance: 110,
            metric: r.cost,
            iface: 'G0/1',
            age: '00:12:41'
        });
    }
    for (const r of ripRoutes(rt, all)) {
        dynamic.push({
            kind: 'R',
            network: r.network,
            mask: r.mask,
            nextHop: r.nextHop,
            adminDistance: 120,
            metric: r.metric,
            iface: r.iface,
            age: '00:00:20'
        });
    }
    for (const r of eigrpRoutes(rt, all)) {
        dynamic.push({
            kind: 'D',
            network: r.network,
            mask: r.mask,
            nextHop: r.nextHop,
            adminDistance: 90,
            metric: r.metric,
            iface: r.iface,
            age: '00:00:20'
        });
    }
    const byPrefix = new Map<string, RouteEntry[]>();
    for (const r of dynamic) {
        const key = `${r.network}/${r.mask}`;
        if (!byPrefix.has(key)) {
            byPrefix.set(key, []);
        }
        byPrefix.get(key)!.push(r);
    }
    for (const rs of byPrefix.values()) {
        const bestAd = Math.min(...rs.map((r) => r.adminDistance ?? 999));
        const best = rs.filter((r) => r.adminDistance === bestAd);
        const bestMetric = Math.min(...best.map((r) => r.metric ?? 999999));
        for (const r of best.filter((r) => (r.metric ?? 999999) === bestMetric)) {
            routes.push(r);
        }
    }
    // A DHCP-client interface installs the gateway from its lease as the
    // default route (Lab 7) — derived from the lease, not configured.
    for (const st of Object.values(rt.interfaces)) {
        if (st.dhcpClient && st.ip && st.dhcpGateway) {
            routes.push({
                kind: 'S',
                network: '0.0.0.0',
                mask: '0.0.0.0',
                nextHop: st.dhcpGateway,
                adminDistance: 1,
                metric: 0,
                iface: null,
                age: null
            });
            break;
        }
    }
    // Static routes: per prefix, only the lowest-AD route whose next hop
    // is reachable (on a connected, up network) is installed.
    const staticByPrefix = new Map<string, StaticRoute[]>();
    for (const s of rt.staticRoutes) {
        const key = `${s.network}/${s.mask}`;
        if (!staticByPrefix.has(key)) {
            staticByPrefix.set(key, []);
        }
        staticByPrefix.get(key)!.push(s);
    }
    for (const ss of staticByPrefix.values()) {
        const reachable = ss.filter((s) => staticNextHopReachable(rt, s.nextHop));
        if (reachable.length === 0) {
            continue;
        }
        const bestAd = Math.min(...reachable.map((s) => s.ad ?? 1));
        for (const s of reachable.filter((s) => (s.ad ?? 1) === bestAd)) {
            routes.push({
                kind: 'S',
                network: s.network,
                mask: s.mask,
                nextHop: s.nextHop,
                adminDistance: s.ad ?? 1,
                metric: 0,
                iface: null,
                age: null
            });
        }
    }
    return routes;
}

// Is a static route's next hop on a network this router is directly
// connected to through an interface that is up? (Subinterfaces count.)
export function staticNextHopReachable(rt: RouterState, nextHop: string): boolean {
    for (const st of Object.values(rt.interfaces)) {
        if (!st.ip || !st.mask || st.shutdown) {
            continue;
        }
        if (networkOf(nextHop, st.mask) === networkOf(st.ip, st.mask)) {
            return true;
        }
    }
    for (const [key, s] of Object.entries(rt.subifs)) {
        if (!s.ip || !s.mask || !subifUp(rt, key)) {
            continue;
        }
        if (networkOf(nextHop, s.mask) === networkOf(s.ip, s.mask)) {
            return true;
        }
    }
    return false;
}

// Longest-prefix match for a destination IP. Returns the route or null.
// Among routes with the longest matching prefix, the lowest
// administrative distance wins (connected/local 0, static AD, EIGRP 90,
// OSPF 110, RIP 120); equal AD keeps the first entry (load-balanced
// paths are equivalent for the lookup).
export function lookupRoute(rt: RouterState, all: Record<string, RouterState>, dst: string): RouteEntry | null {
    const dstInt = ipToInt(dst);
    let best: RouteEntry | null = null;
    let bestLen = -1;
    let bestAd = Infinity;
    for (const r of allRoutes(rt, all)) {
        const len = prefixLen(r.mask);
        if (len < bestLen) {
            continue;
        }
        if (((dstInt & ipToInt(r.mask)) >>> 0) === ((ipToInt(r.network) & ipToInt(r.mask)) >>> 0)) {
            const ad = r.adminDistance ?? 999;
            if (len > bestLen || ad < bestAd) {
                best = r;
                bestLen = len;
                bestAd = ad;
            }
        }
    }
    return best;
}

// The router that owns an exact IPv4 address on an up interface (or
// subinterface), or null.
export function ipv4Owner(all: Record<string, RouterState>, ip: string): RouterState | null {
    for (const rt of Object.values(all)) {
        for (const st of Object.values(rt.interfaces)) {
            if (st.ip === ip && !st.shutdown) {
                return rt;
            }
        }
        for (const [key, s] of Object.entries(rt.subifs)) {
            if (s.ip === ip && subifUp(rt, key)) {
                return rt;
            }
        }
    }
    return null;
}

// The router whose connected, up network contains `ip` (a host on one of
// its LANs), or null.
export function ipv4SegmentOwner(all: Record<string, RouterState>, ip: string): RouterState | null {
    for (const rt of Object.values(all)) {
        for (const st of Object.values(rt.interfaces)) {
            if (!st.ip || !st.mask || st.shutdown) {
                continue;
            }
            if (networkOf(ip, st.mask) === networkOf(st.ip, st.mask)) {
                return rt;
            }
        }
        for (const [key, s] of Object.entries(rt.subifs)) {
            if (!s.ip || !s.mask || !subifUp(rt, key)) {
                continue;
            }
            if (networkOf(ip, s.mask) === networkOf(s.ip, s.mask)) {
                return rt;
            }
        }
    }
    return null;
}

// Do two routers share an up segment (the same connected network on one
// interface each)? Used for next-hop reachability in the forwarding walk.
export function ipv4ShareSegment(a: RouterState, b: RouterState): boolean {
    const nets = (rt: RouterState): string[] => {
        const out: string[] = [];
        for (const st of Object.values(rt.interfaces)) {
            if (st.ip && st.mask && !st.shutdown) {
                out.push(`${networkOf(st.ip, st.mask)}/${st.mask}`);
            }
        }
        for (const [key, s] of Object.entries(rt.subifs)) {
            if (s.ip && s.mask && subifUp(rt, key)) {
                out.push(`${networkOf(s.ip, s.mask)}/${s.mask}`);
            }
        }
        return out;
    };
    const bNets = new Set(nets(b));
    return nets(a).some((n) => bNets.has(n));
}

// Walk a packet from srcId toward dst, following each router's
// longest-prefix match hop by hop. Returns the hop count, or null when
// the packet cannot be delivered. Delivery means dst is an interface
// address of a router on the path, or an address inside a connected,
// up network of a router on the path (a host on that LAN). A static /
// dynamic route only counts when its next hop is owned by a neighbor on
// a shared, up segment — so a route through a dead link does not
// forward, and a floating static only forwards once it is the active
// route. The default route (0.0.0.0/0) points at the ISP gateway, which
// no router owns, so packets for the internet stop at the edge —
// honestly, since this lab has no real internet behind it.
export function ipv4ForwardHops(all: Record<string, RouterState>, srcId: string, dst: string): number | null {
    const visited = new Set<string>();
    let cur = all[srcId];
    if (!cur) {
        return null;
    }
    let hops = 0;
    for (;;) {
        if (visited.has(cur.id)) {
            return null;
        }
        visited.add(cur.id);
        // Own interface address, or an address on one of this router's
        // connected, up networks (including subinterfaces).
        for (const st of Object.values(cur.interfaces)) {
            if (st.ip === dst && !st.shutdown) {
                return hops;
            }
        }
        for (const [name, st] of Object.entries(cur.interfaces)) {
            if (!st.ip || !st.mask || st.shutdown) {
                continue;
            }
            if (networkOf(dst, st.mask) === networkOf(st.ip, st.mask)) {
                return hops;
            }
        }
        for (const [key, s] of Object.entries(cur.subifs)) {
            if (!s.ip || !s.mask || !subifUp(cur, key)) {
                continue;
            }
            if (networkOf(dst, s.mask) === networkOf(s.ip, s.mask)) {
                return hops;
            }
        }
        const route = lookupRoute(cur, all, dst);
        if (!route || route.kind === 'C' || route.kind === 'L' || !route.nextHop) {
            return null;
        }
        const next = ipv4Owner(all, route.nextHop);
        if (!next || next.id === cur.id) {
            return null;
        }
        if (!ipv4ShareSegment(cur, next)) {
            return null;
        }
        hops++;
        cur = next;
    }
}

export function ipv4Forward(all: Record<string, RouterState>, srcId: string, dst: string): boolean {
    return ipv4ForwardHops(all, srcId, dst) !== null;
}

// The return path: from the router that delivered `dst` back to one of
// the source router's interface addresses. The source's address is the
// one on the segment it sent from — approximated here by any of the
// source's addresses (the walk only needs the destination's router to
// have a route back to the source's network).
export function ipv4ReverseOk(all: Record<string, RouterState>, srcId: string, dst: string): boolean {
    const dest = ipv4Owner(all, dst) ?? ipv4SegmentOwner(all, dst);
    const src = all[srcId];
    if (!dest || !src) {
        return false;
    }
    if (dest.id === srcId) {
        return true;
    }
    for (const st of Object.values(src.interfaces)) {
        if (!st.ip) {
            continue;
        }
        if (ipv4Forward(all, dest.id, st.ip)) {
            return true;
        }
    }
    return false;
}

// Router-originated ping: succeeds only when a route to the target exists and
// the egress interface is up. Returns the IOS ping transcript lines.
export function routerPing(rt: RouterState, all: Record<string, RouterState>, target: string): string[] {
    const lines = ['Type escape sequence to abort.', `Sending 5, 100-byte ICMP Echos to ${target}, timeout is 2 seconds:`];
    let ok = false;
    // Own interface IP.
    for (const st of Object.values(rt.interfaces)) {
        if (st.ip === target && !st.shutdown) {
            ok = true;
        }
    }
    if (!ok) {
        // Forward path there and a return path back — both must exist in
        // state, so a one-way route (or a route through a dead link) does
        // not produce a fake reply.
        ok = ipv4Forward(all, rt.id, target) && ipv4ReverseOk(all, rt.id, target);
    }
    if (ok) {
        lines.push('!!!!!');
        lines.push('Success rate is 100 percent (5/5), round-trip min/avg/max = 1/1/1 ms');
    } else {
        lines.push('.....');
        lines.push('Success rate is 0 percent (0/5)');
    }
    return lines;
}

// ---------- DNS + ARP (Lab 18, Pack 12) ----------

export interface ForwardHop {
    routerId: string;
    nextHopIp: string; // the IP this router ARPs for on this hop
    egressIface: string | null; // interface the packet leaves on
}

// The forwarding path as a list of hops, mirroring ipv4ForwardHops but
// keeping each hop so ARP can be learned along it. The final hop is the
// router that delivers to the destination (nextHopIp = dst itself).
export function ipv4ForwardPath(all: Record<string, RouterState>, srcId: string, dst: string): ForwardHop[] | null {
    const visited = new Set<string>();
    let cur = all[srcId];
    if (!cur) {
        return null;
    }
    const path: ForwardHop[] = [];
    for (;;) {
        if (visited.has(cur.id)) {
            return null;
        }
        visited.add(cur.id);
        // Own interface address: delivered locally, no ARP.
        for (const st of Object.values(cur.interfaces)) {
            if (st.ip === dst && !st.shutdown) {
                return path;
            }
        }
        for (const [name, st] of Object.entries(cur.interfaces)) {
            if (!st.ip || !st.mask || st.shutdown) {
                continue;
            }
            if (networkOf(dst, st.mask) === networkOf(st.ip, st.mask)) {
                path.push({ routerId: cur.id, nextHopIp: dst, egressIface: name });
                return path;
            }
        }
        for (const [key, s] of Object.entries(cur.subifs)) {
            if (!s.ip || !s.mask || !subifUp(cur, key)) {
                continue;
            }
            if (networkOf(dst, s.mask) === networkOf(s.ip, s.mask)) {
                path.push({ routerId: cur.id, nextHopIp: dst, egressIface: key });
                return path;
            }
        }
        const route = lookupRoute(cur, all, dst);
        if (!route || route.kind === 'C' || route.kind === 'L' || !route.nextHop) {
            return null;
        }
        const next = ipv4Owner(all, route.nextHop);
        if (!next || next.id === cur.id) {
            return null;
        }
        if (!ipv4ShareSegment(cur, next)) {
            return null;
        }
        let egress: string | null = null;
        for (const [name, st] of Object.entries(cur.interfaces)) {
            if (!st.ip || !st.mask || st.shutdown) {
                continue;
            }
            if (networkOf(route.nextHop, st.mask) === networkOf(st.ip, st.mask)) {
                egress = name;
                break;
            }
        }
        path.push({ routerId: cur.id, nextHopIp: route.nextHop, egressIface: egress });
        cur = next;
    }
}

// The MAC for an IP as a router would ARP it: a router interface's MAC,
// or a non-router host's MAC from the learning router's known hosts
// (Lab 18: the DNS server at 10.10.10.10).
export function macForIp(all: Record<string, RouterState>, learner: RouterState, ip: string): string | null {
    for (const r of Object.values(all)) {
        for (const [name, st] of Object.entries(r.interfaces)) {
            if (st.ip === ip && !st.shutdown) {
                return routerIfaceMac(r, name);
            }
        }
        for (const [key, s] of Object.entries(r.subifs)) {
            if (s.ip === ip && subifUp(r, key)) {
                return routerIfaceMac(r, s.parent);
            }
        }
    }
    return learner.knownMacs[ip] ?? null;
}

// Learn one ARP entry on a router (or refresh it if already present).
// `age` is a small fixed representative number — the sim has no clock.
export function learnArp(rt: RouterState, ip: string, mac: string, iface: string): void {
    if (!ip || !mac || !iface) {
        return;
    }
    const existing = rt.arpTable.find((e) => e.ip === ip);
    if (existing) {
        existing.mac = mac;
        existing.iface = iface;
        existing.age = 4;
        return;
    }
    rt.arpTable.push({ ip, mac, age: 4, iface });
}

// Learn ARP entries along the forward path from srcId to dst: every
// router on the path ARPs for its next hop. Used for DNS queries and as
// half of ping learning.
export function learnArpForPath(all: Record<string, RouterState>, srcId: string, dst: string): void {
    const path = ipv4ForwardPath(all, srcId, dst);
    if (!path) {
        return;
    }
    for (const hop of path) {
        const router = all[hop.routerId];
        if (!router || !hop.egressIface) {
            continue;
        }
        const mac = macForIp(all, router, hop.nextHopIp);
        if (mac) {
            learnArp(router, hop.nextHopIp, mac, hop.egressIface);
        }
    }
}

// After a successful ping from srcId to dst, every router on the forward
// path ARPs for its next hop, and every router on the return path ARPs
// for its next hop back — so `show ip arp` on each router shows the
// entries real traffic created, and nothing it did not.
export function learnArpForPing(all: Record<string, RouterState>, srcId: string, dst: string): void {
    learnArpForPath(all, srcId, dst);
    const dest = ipv4Owner(all, dst) ?? ipv4SegmentOwner(all, dst);
    const src = all[srcId];
    if (!dest || !src || dest.id === srcId) {
        return;
    }
    // The source address the replies go to: the source router's IP on
    // the interface it sent from (the first forward hop's egress).
    const path = ipv4ForwardPath(all, srcId, dst);
    const firstEgress = path?.[0]?.egressIface;
    const srcIp = firstEgress ? src.interfaces[firstEgress]?.ip ?? null : null;
    if (!srcIp) {
        return;
    }
    learnArpForPath(all, dest.id, srcIp);
}

// Whether a router-originated ping to `target` would succeed — the same
// check routerPing uses, exposed so the ping handler can learn ARP only
// when the ping really succeeded.
export function routerPingOk(rt: RouterState, all: Record<string, RouterState>, target: string): boolean {
    for (const st of Object.values(rt.interfaces)) {
        if (st.ip === target && !st.shutdown) {
            return true;
        }
    }
    return ipv4Forward(all, rt.id, target) && ipv4ReverseOk(all, rt.id, target);
}

// Resolve a hostname the way IOS does with `ip domain-lookup` and a
// name-server: returns the IP, or null when the name cannot be resolved.
// A successful resolution ARPs for the name-server, as a real DNS query
// would — that is how 10.10.10.10 appears in the ARP table (Lab 18).
// The name is NOT recorded here: the ping handler records it only when
// the ping to the resolved address actually succeeds.
export function resolveHostname(rt: RouterState, all: Record<string, RouterState>, name: string): string | null {
    if (!rt.domainLookup || rt.nameServers.length === 0) {
        return null;
    }
    const ip = rt.dnsMap[name.toUpperCase()] ?? null;
    if (!ip) {
        return null;
    }
    // The DNS query itself must reach the server — no path, no answer.
    if (!ipv4ForwardPath(all, rt.id, rt.nameServers[0])) {
        return null;
    }
    learnArpForPath(all, rt.id, rt.nameServers[0]);
    return ip;
}

// `show ip arp` / `show arp` (Lab 18). Own interface addresses always
// appear (age '-'); learned entries only from real simulated traffic.
// Column alignment matches the pack's tables: the age is right-aligned
// under 'Age (min)', the MAC left-aligned under 'Hardware Addr'.
export function renderArpTable(rt: RouterState): string[] {
    const lines = ['Protocol  Address          Age (min)  Hardware Addr   Type   Interface'];
    const rows: { ip: string; mac: string; age: string; iface: string }[] = [];
    for (const name of sortRouterIfaces(Object.keys(rt.interfaces))) {
        const st = rt.interfaces[name];
        if (st.ip && !st.shutdown) {
            rows.push({ ip: st.ip, mac: routerIfaceMac(rt, name), age: '-', iface: displayRouterIface(name) });
        }
    }
    for (const key of Object.keys(rt.subifs).sort()) {
        const s = rt.subifs[key];
        if (s.ip && subifUp(rt, key)) {
            rows.push({ ip: s.ip, mac: routerIfaceMac(rt, s.parent), age: '-', iface: displayRouterIface(key) });
        }
    }
    for (const e of rt.arpTable) {
        rows.push({ ip: e.ip, mac: e.mac, age: String(e.age), iface: displayRouterIface(e.iface) });
    }
    rows.sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip));
    for (const r of rows) {
        lines.push(`Internet  ${r.ip.padEnd(16)}${r.age.padStart(10)}  ${r.mac}  ARPA   ${r.iface}`);
    }
    return lines;
}

// `show cdp neighbors` for a router (Lab 17). When the lab defines fixed
// CDP adjacencies, neighbors come from those links — a neighbor is shown
// only when CDP can actually flow (see cdpNeighborRows in ios-core).
export function renderRouterCdpNeighbors(rt: RouterState, cross?: CrossMap): string[] {
    const lines = [
        'Capability Codes: R - Router, T - Trans Bridge, B - Source Route Bridge',
        '                  S - Switch, H - Host, I - IGMP, r - Repeater, P - Phone,',
        '                  D - Remote, C - CVTA, M - Two-port Mac Relay',
        '',
        'Device ID        Local Intrfce     Holdtme    Capability  Platform  Port ID'
    ];
    if (rt.cdpLinks.length > 0) {
        lines.push(...cdpNeighborRows(rt, cross));
        return lines;
    }
    return lines;
}

// ---------- show renderers ----------

export function renderRouterVersion(rt: RouterState): string[] {
    return [
        'Cisco IOS Software, 2900 Software (C2900-UNIVERSALK9-M), Version 15.0(1)M4, RELEASE SOFTWARE (fc1)',
        'Technical Support: http://www.cisco.com/techsupport',
        'Copyright (c) 1986-2010 by Cisco Systems, Inc.',
        'Compiled Thu 28-Oct-10 22:22 by prod_rel_team',
        '',
        'ROM: System Bootstrap, Version 15.0(1r)M16, RELEASE SOFTWARE (fc1)',
        '',
        `${rt.hostname} uptime is 2 days, 3 hours, 12 minutes`,
        'System returned to ROM by power-on',
        'System image file is "flash:c2900-universalk9-mz.SPA.150-1.M4.bin"',
        '',
        'License Information for this device:',
        'License Level: ipbase   Type: Permanent',
        'Next reload license Level: ipbase',
        '',
        'Cisco CISCO2921/K9 (revision 1.0) with 512K/512K bytes of memory.',
        'Processor board ID FTX1234A1BC',
        '3 Gigabit Ethernet interfaces',
        '1 terminal line',
        'DRAM configuration is 64 bits wide with parity enabled.',
        '255K bytes of non-volatile configuration memory.',
        '250880K bytes of ATA System CompactFlash 0 (Read/Write)',
        '',
        'Configuration register is ' + rt.configRegister
    ];
}

export function renderRouterRunningConfig(rt: RouterState): string[] {
    const lines: string[] = ['Building configuration...', '', 'Current configuration : 1234 bytes', '!', 'version 15.0', 'service timestamps debug datetime msec', 'service timestamps log datetime msec'];
    lines.push(rt.passwordEncryption ? 'service password-encryption' : 'no service password-encryption');
    if (rt.clockTimezone) {
        lines.push(`clock timezone ${rt.clockTimezone.name} ${rt.clockTimezone.offset}`);
    }
    lines.push('!', `hostname ${rt.hostname}`, '!');
    lines.push(rt.domainLookup ? 'ip domain-lookup' : 'no ip domain-lookup');
    // Lab 18 (Pack 12): the configured name-servers, in order.
    for (const server of rt.nameServers) {
        lines.push(`ip name-server ${server}`);
    }
    if (!rt.cdpRun) {
        lines.push('no cdp run');
    }
    if (rt.domainName) {
        lines.push(`ip domain-name ${rt.domainName}`);
    }
    if (rt.enableSecret) {
        // `enable secret` is always stored as a type-5 hash, whether or
        // not `service password-encryption` is on. (The fixed hash is a
        // stand-in — the sim keeps the plaintext in state, so the hash
        // here is representative, not computed.)
        lines.push('enable secret 5 $1$mERr$hx5rVt7rPNoS4wqbXKX7m0');
    }
    if (rt.enablePassword) {
        lines.push(rt.passwordEncryption ? 'enable password 7 0807404F0A1207180A59' : `enable password ${rt.enablePassword}`);
    }
    if (rt.aaaEnabled) {
        lines.push('aaa new-model');
    }
    if (rt.aaaAuthLoginDefault) {
        lines.push(`aaa authentication login default ${rt.aaaAuthLoginDefault}`);
    }
    for (const [name] of Object.entries(rt.localUsers)) {
        lines.push(`username ${name} secret 5 $1$mERr$hx5rVt7rPNoS4wqbXKX7m0`);
    }
    if (rt.sshVersion !== null) {
        lines.push(`ip ssh version ${rt.sshVersion}`);
    }
    for (const server of rt.ntpServers) {
        lines.push(`ntp server ${server}`);
    }
    for (const c of rt.snmpCommunities) {
        lines.push(`snmp-server community ${c.name} ${c.access.toUpperCase()}`);
    }
    if (rt.loggingHost) {
        lines.push(`logging ${rt.loggingHost}`);
    }
    if (rt.loggingTrap) {
        lines.push(`logging trap ${rt.loggingTrap}`);
    }
    if (rt.bannerLogin !== null) {
        lines.push('banner login ^C', rt.bannerLogin, '^C');
    }
    lines.push('!');
    // Interfaces in lab order: Loopback first, then FastEthernet,
    // then GigabitEthernet (Lab 17-18 use Fa0/0).
    const order = sortRouterIfaces(Object.keys(rt.interfaces));
    const loFirst = [...order.filter((n) => n.startsWith('Lo')), ...order.filter((n) => !n.startsWith('Lo'))];
    for (const name of loFirst) {
        const st = rt.interfaces[name];
        lines.push(`interface ${displayRouterIface(name)}`);
        if (st.description) {
            lines.push(` description ${st.description}`);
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
        if (st.dhcpClient) {
            lines.push(' ip address dhcp');
        } else if (st.ip && st.mask) {
            lines.push(` ip address ${st.ip} ${st.mask}`);
        }
        if (st.helperAddress) {
            lines.push(` ip helper-address ${st.helperAddress}`);
        }
        if (st.natInside) {
            lines.push(' ip nat inside');
        }
        if (st.natOutside) {
            lines.push(' ip nat outside');
        }
        if (st.accessGroupIn !== null) {
            lines.push(` ip access-group ${st.accessGroupIn} in`);
        }
        if (st.accessGroupOut !== null) {
            lines.push(` ip access-group ${st.accessGroupOut} out`);
        }
        if (st.ospfPriority !== 1) {
            lines.push(` ip ospf priority ${st.ospfPriority}`);
        }
        if (st.ospfCost !== null) {
            lines.push(` ip ospf cost ${st.ospfCost}`);
        }
        // HSRP (Lab 8), in group order.
        for (const g of Object.values(st.hsrp).sort((a, b) => a.group - b.group)) {
            if (g.virtualIp) {
                lines.push(` standby ${g.group} ip ${g.virtualIp}`);
            }
            if (g.priority !== 100) {
                lines.push(` standby ${g.group} priority ${g.priority}`);
            }
            if (g.preempt) {
                lines.push(` standby ${g.group} preempt`);
            }
            for (const t of g.tracked) {
                lines.push(` standby ${g.group} track ${displayRouterIface(t.iface)}${t.decrement !== 10 ? ` ${t.decrement}` : ''}`);
            }
        }
        // IPv6 (Lab 9).
        if (st.ipv6Addr && st.ipv6Prefix !== null) {
            lines.push(` ipv6 address ${st.ipv6Addr.toUpperCase()}/${st.ipv6Prefix}`);
        }
        if (st.ipv6LinkLocal) {
            lines.push(` ipv6 address ${st.ipv6LinkLocal.toUpperCase()} link-local`);
        }
        lines.push(st.shutdown ? ' shutdown' : ' no shutdown');
        lines.push('!');
        // Subinterfaces follow their parent (Lab 4 router-on-a-stick).
        const subs = Object.keys(rt.subifs)
            .filter((k) => rt.subifs[k].parent === name)
            .sort((a, b) => Number(a.split('.')[1]) - Number(b.split('.')[1]));
        for (const key of subs) {
            const s = rt.subifs[key];
            lines.push(`interface ${displayRouterIface(key)}`);
            if (s.description) {
                lines.push(` description ${s.description}`);
            }
            if (s.vlan !== null) {
                lines.push(` encapsulation dot1Q ${s.vlan}`);
            }
            if (s.ip && s.mask) {
                lines.push(` ip address ${s.ip} ${s.mask}`);
            }
            lines.push(s.shutdown ? ' shutdown' : ' no shutdown');
            lines.push('!');
        }
    }
    if (rt.ospf) {
        lines.push(`router ospf ${rt.ospf.processId}`);
        if (rt.ospf.routerId) {
            lines.push(` router-id ${rt.ospf.routerId}`);
        }
        if (rt.ospf.referenceBandwidth !== null) {
            lines.push(` auto-cost reference-bandwidth ${rt.ospf.referenceBandwidth}`);
        }
        for (const n of rt.ospf.networks) {
            lines.push(` network ${n.network} ${n.wildcard} area ${n.area}`);
        }
        for (const p of rt.ospf.passive) {
            lines.push(` passive-interface ${displayRouterIface(p)}`);
        }
        lines.push('!');
    }
    if (rt.rip) {
        lines.push('router rip');
        lines.push(` version ${rt.rip.version}`);
        if (!rt.rip.autoSummary) {
            lines.push(' no auto-summary');
        }
        for (const n of rt.rip.networks) {
            lines.push(` network ${n}`);
        }
        for (const p of rt.rip.passive) {
            lines.push(` passive-interface ${displayRouterIface(p)}`);
        }
        if (rt.rip.defaultOriginate) {
            lines.push(' default-information originate');
        }
        lines.push('!');
    }
    if (rt.eigrp) {
        lines.push(`router eigrp ${rt.eigrp.as}`);
        for (const n of rt.eigrp.networks) {
            lines.push(` network ${n}`);
        }
        for (const p of rt.eigrp.passive) {
            lines.push(` passive-interface ${displayRouterIface(p)}`);
        }
        lines.push('!');
    }
    const aclNums = Object.keys(rt.acls).map(Number).sort((a, b) => a - b);
    for (const num of aclNums) {
        const acl = rt.acls[num];
        for (const e of acl.entries) {
            lines.push(`access-list ${num} ${renderAclEntryConfig(e)}`);
        }
    }
    for (const rule of rt.natRules) {
        if (rule.kind === 'pat') {
            lines.push(`ip nat inside source list ${rule.acl} interface ${displayRouterIface(rule.iface)} overload`);
        } else if (rule.kind === 'static-tcp') {
            lines.push(`ip nat inside source static tcp ${rule.insideIp} ${rule.insidePort} interface ${displayRouterIface(rule.outsideIf)} ${rule.outsidePort}`);
        } else {
            lines.push(`ip nat inside source static ${rule.insideIp} ${rule.outsideIp}`);
        }
    }
    for (const s of rt.staticRoutes) {
        // A floating static renders its AD (`ip route ... 200`); AD 1 is
        // the default and is omitted, like real IOS.
        lines.push(`ip route ${s.network} ${s.mask} ${s.nextHop}${(s.ad ?? 1) !== 1 ? ` ${s.ad}` : ''}`);
    }
    if (rt.ipv6UnicastRouting) {
        lines.push('ipv6 unicast-routing');
    }
    for (const s of rt.ipv6Routes) {
        lines.push(`ipv6 route ${s.prefix}/${s.prefixLen} ${s.nextHop.toUpperCase()}`);
    }
    // DHCP server (Lab 7): excluded ranges first, then each pool block.
    for (const r of rt.dhcpExcluded) {
        lines.push(
            r.first === r.last
                ? `ip dhcp excluded-address ${r.first}`
                : `ip dhcp excluded-address ${r.first} ${r.last}`
        );
    }
    for (const pool of Object.values(rt.dhcpPools)) {
        lines.push(`ip dhcp pool ${pool.name}`);
        if (pool.network && pool.mask) {
            lines.push(` network ${pool.network} ${pool.mask}`);
        }
        if (pool.defaultRouter) {
            lines.push(` default-router ${pool.defaultRouter}`);
        }
        for (const dns of pool.dnsServers) {
            lines.push(` dns-server ${dns}`);
        }
        if (pool.leaseDays !== null || pool.leaseHours !== null || pool.leaseMinutes !== null) {
            // IOS shows only the parts that were set: `lease 1`, not `lease 1 0`.
            const parts = ['lease', String(pool.leaseDays ?? 0)];
            if (pool.leaseMinutes !== null) {
                parts.push(String(pool.leaseHours ?? 0), String(pool.leaseMinutes));
            } else if (pool.leaseHours !== null && pool.leaseHours !== 0) {
                parts.push(String(pool.leaseHours));
            }
            lines.push(' ' + parts.join(' '));
        }
    }
    if (aclNums.length || rt.natRules.length || rt.staticRoutes.length || rt.ipv6Routes.length || Object.keys(rt.dhcpPools).length || rt.dhcpExcluded.length) {
        lines.push('!');
    }
    lines.push('line con 0');
    if (rt.consoleExecTimeout !== null) {
        lines.push(` exec-timeout ${rt.consoleExecTimeout} 0`);
    }
    if (rt.consolePassword) {
        lines.push(rt.passwordEncryption ? ' password 7 0822455D0A16' : ` password ${rt.consolePassword}`);
    }
    if (rt.consoleLoginLocal) {
        lines.push(' login local');
    } else if (rt.consoleLogin) {
        lines.push(' login');
    }
    lines.push(`line vty 0 ${rt.vtyEnd}`);
    if (rt.vtyExecTimeout !== null) {
        lines.push(` exec-timeout ${rt.vtyExecTimeout} 0`);
    }
    if (rt.vtyPassword) {
        lines.push(rt.passwordEncryption ? ' password 7 0822455D0A16' : ` password ${rt.vtyPassword}`);
    }
    if (rt.vtyLoginLocal) {
        lines.push(' login local');
    } else if (rt.vtyLogin) {
        lines.push(' login');
    }
    if (rt.vtyTransport !== 'all') {
        lines.push(` transport input ${rt.vtyTransport}`);
    }
    if (rt.vtyAccessClass !== null) {
        lines.push(` access-class ${rt.vtyAccessClass} in`);
    }
    lines.push('!', 'end');
    return lines;
}

// The config-form of one ACL entry, as it appears in running-config.
function renderAclEntryConfig(e: AclEntry): string {
    const parts: string[] = [e.action];
    if (e.protocol) {
        parts.push(e.protocol);
        parts.push(renderAclAddr(e.src, e.srcWildcard));
        parts.push(renderAclAddr(e.dst, e.dstWildcard));
        if (e.icmpType) {
            parts.push(e.icmpType);
        }
        if (e.dstPort !== null) {
            parts.push('eq', portName(e.dstPort));
        }
        if (e.established) {
            parts.push('established');
        }
    } else {
        parts.push(renderAclAddr(e.src, e.srcWildcard));
    }
    if (e.log) {
        parts.push('log');
    }
    return parts.join(' ');
}

function renderAclAddr(addr: string, wildcard: string): string {
    if (addr === 'any') {
        return 'any';
    }
    if (wildcard === '0.0.0.0') {
        return `host ${addr}`;
    }
    return `${addr} ${wildcard}`;
}

export function portName(port: number): string {
    const names: Record<number, string> = {
        21: 'ftp',
        22: 'ssh',
        23: 'telnet',
        25: 'smtp',
        53: 'domain',
        80: 'www',
        443: 'https',
        161: 'snmp'
    };
    return names[port] ?? String(port);
}

export function portNumber(name: string): number | null {
    if (/^\d+$/.test(name)) {
        const n = Number(name);
        return n >= 0 && n <= 65535 ? n : null;
    }
    const names: Record<string, number> = {
        ftp: 21,
        ssh: 22,
        telnet: 23,
        smtp: 25,
        domain: 53,
        www: 80,
        http: 80,
        https: 443,
        snmp: 161
    };
    return names[name.toLowerCase()] ?? null;
}

export function renderRouterIpInterfaceBrief(rt: RouterState, cross?: CrossMap): string[] {
    const lines = ['Interface              IP-Address      OK? Method Status                Protocol'];
    const order = sortRouterIfaces(Object.keys(rt.interfaces));
    const pushRow = (name: string, ip: string | null, method: string, status: string, proto: string) => {
        lines.push(
            displayRouterIface(name).padEnd(23) +
            (ip ?? 'unassigned').padEnd(16) +
            (status === 'administratively down' ? 'NO' : 'YES').padEnd(4) +
            method.padEnd(7) +
            status.padEnd(23) +
            proto
        );
    };
    for (const name of order) {
        const st = rt.interfaces[name];
        // A link down on the far end (or a speed/duplex mismatch) shows
        // Status 'up' but Protocol 'down' — the pack's Lab 17 step 25,
        // where R2's Fa0/0 reads up/down while SW1's Fa0/2 reads down/down.
        const up = routerLinkUp(rt, name, cross);
        const status = st.shutdown ? 'administratively down' : 'up';
        const proto = up ? 'up' : 'down';
        pushRow(name, st.ip, st.dhcpClient ? 'DHCP' : st.ip ? 'manual' : 'unset', status, proto);
        // Subinterfaces follow their parent, in number order.
        const subs = Object.keys(rt.subifs)
            .filter((k) => rt.subifs[k].parent === name)
            .sort((a, b) => Number(a.split('.')[1]) - Number(b.split('.')[1]));
        for (const key of subs) {
            const s = rt.subifs[key];
            const up = subifUp(rt, key);
            pushRow(key, s.ip, s.ip ? 'manual' : 'unset', s.shutdown ? 'administratively down' : up ? 'up' : 'down', up ? 'up' : 'down');
        }
    }
    return lines;
}

export function renderRouterInterfaceDetail(rt: RouterState, iface: string, cross?: CrossMap): string[] {
    // Subinterface detail (Lab 4).
    if (iface.includes('.')) {
        const s = rt.subifs[iface];
        if (!s) {
            return [];
        }
        const long = displayRouterIface(iface);
        const up = subifUp(rt, iface);
        const lines: string[] = [
            `${long} is ${s.shutdown ? 'administratively down' : up ? 'up' : 'down'}, line protocol is ${up ? 'up' : 'down'}`,
            '  Hardware is Subinterface'
        ];
        if (s.description) {
            lines.push(`  Description: ${s.description}`);
        }
        if (s.vlan !== null) {
            lines.push(`  Encapsulation 802.1Q Virtual LAN, Vlan ID ${s.vlan}.`);
        }
        if (s.ip && s.mask) {
            lines.push(`  Internet address is ${s.ip}/${prefixLen(s.mask)}`);
        }
        lines.push(
            '  MTU 1500 bytes, BW 1000000 Kbit/sec, DLY 10 usec,',
            '     reliability 255/255, txload 1/255, rxload 1/255',
            '  Encapsulation ARPA, loopback not set',
            '  Keepalive set (10 sec)',
            '  ARP type: ARPA, ARP Timeout 04:00:00',
            '  Last input never, output never, output hang never',
            '  Last clearing of "show interface" counters never',
            '  Input queue: 0/75/0/0 (size/max/drops/flushes); Total output drops: 0',
            '  Queueing strategy: fifo',
            '  Output queue: 0/40 (size/max)',
            '  5 minute input rate 0 bits/sec, 0 packets/sec',
            '  5 minute output rate 0 bits/sec, 0 packets/sec',
            '     0 packets input, 0 bytes, 0 no buffer',
            '     Received 0 broadcasts (0 IP multicasts)',
            '     0 runts, 0 giants, 0 throttles',
            '     0 input errors, 0 CRC, 0 frame, 0 overrun, 0 ignored, 0 abort',
            '     0 packets output, 0 bytes, 0 underruns',
            '     0 output errors, 0 collisions, 0 interface resets',
            '     0 unknown protocol drops',
            '     0 output buffer failures, 0 output buffers swapped out'
        );
        return lines;
    }
    const st = rt.interfaces[iface];
    if (!st) {
        return [];
    }
    const long = displayRouterIface(iface);
    // A link down on the far end (or a speed/duplex mismatch) shows the
    // interface up but the line protocol down — the pack's Lab 17 step 25.
    const up = routerLinkUp(rt, iface, cross);
    const lines: string[] = [
        `${long} is ${st.shutdown ? 'administratively down' : 'up'}, line protocol is ${up ? 'up' : 'down'}`
    ];
    if (iface.startsWith('Lo')) {
        lines.push('  Hardware is Loopback');
        if (st.ip && st.mask) {
            lines.push(`  Internet address is ${st.ip}/${prefixLen(st.mask)}`);
        }
        lines.push('  MTU 1514 bytes, BW 8000000 Kbit/sec, DLY 5000 usec,');
        lines.push('     reliability 255/255, txload 1/255, rxload 1/255');
        lines.push('  Encapsulation LOOPBACK, loopback not set');
        lines.push('  Last input never, output never, output hang never');
        lines.push('  Last clearing of "show interface" counters never');
        lines.push('  Input queue: 0/75/0/0 (size/max/drops/flushes); Total output drops: 0');
        lines.push('  Queueing strategy: fifo');
        lines.push('  Output queue: 0/40 (size/max)');
        lines.push('  5 minute input rate 0 bits/sec, 0 packets/sec');
        lines.push('  5 minute output rate 0 bits/sec, 0 packets/sec');
        lines.push('     0 packets input, 0 bytes, 0 no buffer');
        lines.push('     Received 0 broadcasts (0 IP multicasts)');
        lines.push('     0 runts, 0 giants, 0 throttles');
        lines.push('     0 input errors, 0 CRC, 0 frame, 0 overrun, 0 ignored, 0 abort');
        lines.push('     0 packets output, 0 bytes, 0 underruns');
        lines.push('     0 output errors, 0 collisions, 0 interface resets');
        lines.push('     0 unknown protocol drops');
        lines.push('     0 output buffer failures, 0 output buffers swapped out');
        return lines;
    }
    const mac = routerIfaceMac(rt, iface);
    // Negotiated speed/duplex when 'auto'; the configured value when set
    // manually (Lab 17 steps 11, 20-25). FastEthernet negotiates 100Mbps,
    // GigabitEthernet 1000Mbps.
    const effSpeed = negotiatedSpeed(iface, st.speed);
    const effDuplex = st.duplex === 'half' ? 'Half' : 'Full';
    lines.push(`  Hardware is ${iface.startsWith('Fa') ? 'Fast Ethernet' : 'CN Gigabit Ethernet'}, address is ${mac} (bia ${mac})`);
    if (st.description) {
        lines.push(`  Description: ${st.description}`);
    }
    if (st.ip && st.mask) {
        lines.push(`  Internet address is ${st.ip}/${prefixLen(st.mask)}`);
    }
    lines.push(`  MTU 1500 bytes, BW ${effSpeed * 1000} Kbit/sec, DLY 10 usec,`);
    lines.push('     reliability 255/255, txload 1/255, rxload 1/255');
    lines.push('  Encapsulation ARPA, loopback not set');
    lines.push('  Keepalive set (10 sec)');
    lines.push(`  ${effDuplex} Duplex, ${effSpeed}Mbps, media type is RJ45`);
    lines.push('  output flow-control is unsupported, input flow-control is unsupported');
    lines.push('  ARP type: ARPA, ARP Timeout 04:00:00');
    lines.push('  Last input 00:00:01, output 00:00:00, output hang never');
    lines.push('  Last clearing of "show interface" counters never');
    lines.push('  Input queue: 0/75/0/0 (size/max/drops/flushes); Total output drops: 0');
    lines.push('  Queueing strategy: fifo');
    lines.push('  Output queue: 0/40 (size/max)');
    lines.push('  5 minute input rate 0 bits/sec, 0 packets/sec');
    lines.push('  5 minute output rate 0 bits/sec, 0 packets/sec');
    lines.push('     1234 packets input, 123456 bytes, 0 no buffer');
    lines.push('     Received 0 broadcasts (0 IP multicasts)');
    lines.push('     0 runts, 0 giants, 0 throttles');
    lines.push('     0 input errors, 0 CRC, 0 frame, 0 overrun, 0 ignored');
    lines.push('     0 watchdog, 0 multicast, 0 pause input');
    lines.push('     5678 packets output, 567890 bytes, 0 underruns');
    lines.push('     0 output errors, 0 collisions, 0 interface resets');
    lines.push('     0 unknown protocol drops');
    lines.push('     0 babbles, 0 late collision, 0 deferred');
    lines.push('     0 lost carrier, 0 no carrier, 0 pause output');
    lines.push('     0 output buffer failures, 0 output buffers swapped out');
    return lines;
}

export function renderRouterInterfaces(rt: RouterState, cross?: CrossMap): string[] {
    const order = sortRouterIfaces(Object.keys(rt.interfaces));
    const out: string[] = [];
    order.forEach((name) => {
        if (out.length > 0) {
            out.push('');
        }
        out.push(...renderRouterInterfaceDetail(rt, name, cross));
        const subs = Object.keys(rt.subifs)
            .filter((k) => rt.subifs[k].parent === name)
            .sort((a, b) => Number(a.split('.')[1]) - Number(b.split('.')[1]));
        for (const key of subs) {
            out.push('');
            out.push(...renderRouterInterfaceDetail(rt, key));
        }
    });
    return out;
}

// ---------- OSPF renderers ----------

// Byte-matches the static Lab 2 verify output when fully configured:
// 'Neighbor ID     Pri   State           Dead Time   Address         Interface'
export function renderOspfNeighbor(rt: RouterState, all: Record<string, RouterState>): string[] {
    const lines = ['Neighbor ID     Pri   State           Dead Time   Address         Interface'];
    const nbs = ospfNeighbors(rt, all);
    const { dr, bdr } = ospfElection(all);
    nbs.forEach((nb, i) => {
        const role = dr && dr.id === nb.router.id ? 'DR' : bdr && bdr.id === nb.router.id ? 'BDR' : 'DROTHER';
        const dead = `00:00:${38 - i * 2}`;
        // The static output's data rows pad the address to 14 (the header
        // pads it to 16 — the static is internally inconsistent; the data
        // rows are the byte-match target).
        lines.push(
            nb.id.padEnd(16) +
            String(nb.priority).padEnd(6) +
            `FULL/${role}`.padEnd(16) +
            dead.padEnd(12) +
            nb.address.padEnd(14) +
            'GigabitEthernet0/1'
        );
    });
    return lines;
}

// `show ip route ospf` — byte-matches the static output before step 5
// (cost 10); after step 5 the cost honestly becomes [110/11].
export function renderIpRouteOspf(rt: RouterState, all: Record<string, RouterState>): string[] {
    const lines: string[] = [];
    for (const r of ospfRoutes(rt, all)) {
        lines.push(`O    ${r.network}/${prefixLen(r.mask)} [110/${r.cost}] via ${r.nextHop}, 00:12:41, GigabitEthernet0/1`);
    }
    return lines;
}

function classfulMajor(network: string): { major: string; prefix: number } {
    const first = Number(network.split('.')[0]);
    if (first < 128) {
        return { major: `${first}.0.0.0`, prefix: 8 };
    }
    if (first < 192) {
        return { major: `${network.split('.').slice(0, 2).join('.')}.0.0`, prefix: 16 };
    }
    return { major: `${network.split('.').slice(0, 3).join('.')}.0`, prefix: 24 };
}

// The egress interface toward a next hop: the up interface whose
// connected network contains it (used for the default-route line, which
// real IOS prints with the outgoing interface).
function egressIfaceFor(rt: RouterState, nextHop: string): string {
    for (const [name, st] of Object.entries(rt.interfaces)) {
        if (st.ip && st.mask && !st.shutdown && networkOf(nextHop, st.mask) === networkOf(st.ip, st.mask)) {
            return displayRouterIface(name);
        }
    }
    for (const [key, s] of Object.entries(rt.subifs)) {
        if (s.ip && s.mask && subifUp(rt, key) && networkOf(nextHop, s.mask) === networkOf(s.ip, s.mask)) {
            return displayRouterIface(key);
        }
    }
    return 'GigabitEthernet0/1';
}

// Full `show ip route`, grouped by classful major network like real IOS.
export function renderIpRoute(rt: RouterState, all: Record<string, RouterState>): string[] {
    const lines = [
        'Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP',
        '       D - EIGRP, EX - EIGRP external, O - OSPF, IA - OSPF inter area',
        '       N1 - OSPF NSSA external type 1, N2 - OSPF NSSA external type 2',
        '       E1 - OSPF external type 1, E2 - OSPF external type 2',
        '       i - IS-IS, su - IS-IS summary, L1 - IS-IS level-1, L2 - IS-IS level-2',
        '       ia - IS-IS inter area, * - candidate default, U - per-user static route',
        '       o - ODR, P - periodic downloaded static route, H - NHRP, l - LISP',
        '       a - application route',
        '       + - replicated route, % - next hop override, p - overrides from PfR',
        ''
    ];
    const routes = allRoutes(rt, all);
    // The default route(s): static, RIP-injected, or the DHCP-lease one.
    // Equal-cost defaults are all installed (load-balanced, Lab 10 step 6).
    const defs = routes.filter((r) => r.network === '0.0.0.0' && r.mask === '0.0.0.0');
    if (defs.length > 0) {
        lines.push(`Gateway of last resort is ${defs[0].nextHop} to network 0.0.0.0`);
    } else {
        lines.push('Gateway of last resort is not set');
    }
    lines.push('');
    const rest = routes.filter((r) => !(r.network === '0.0.0.0' && r.mask === '0.0.0.0'));
    // Group by classful major network, in address order.
    const groups = new Map<string, RouteEntry[]>();
    for (const r of rest) {
        const { major } = classfulMajor(r.network);
        if (!groups.has(major)) {
            groups.set(major, []);
        }
        groups.get(major).push(r);
    }
    const sortedGroups = [...groups.entries()].sort((a, b) => ipToInt(a[0]) - ipToInt(b[0]));
    for (const [major, rs] of sortedGroups) {
        const { prefix } = classfulMajor(major);
        const masks = new Set(rs.map((r) => r.mask));
        if (rs.length > 1) {
            lines.push(
                masks.size > 1
                    ? `      ${major}/${prefix} is variably subnetted, ${rs.length} subnets, ${masks.size} masks`
                    : `      ${major}/${prefix} is subnetted, ${rs.length} subnets`
            );
        }
        const sorted = [...rs].sort((a, b) => ipToInt(a.network) - ipToInt(b.network) || prefixLen(a.mask) - prefixLen(b.mask) || (a.nextHop ?? '').localeCompare(b.nextHop ?? ''));
        for (const r of sorted) {
            const net = `${r.network}/${prefixLen(r.mask)}`;
            if (r.kind === 'C') {
                lines.push(`C        ${net} is directly connected, ${displayRouterIface(r.iface)}`);
            } else if (r.kind === 'L') {
                lines.push(`L        ${net} is directly connected, ${displayRouterIface(r.iface)}`);
            } else if (r.kind === 'O') {
                lines.push(`O        ${net} [110/${r.metric}] via ${r.nextHop}, ${r.age}, GigabitEthernet0/1`);
            } else if (r.kind === 'R') {
                lines.push(`R        ${net} [120/${r.metric}] via ${r.nextHop}, ${r.age}, ${displayRouterIface(r.iface ?? 'G0/1')}`);
            } else if (r.kind === 'D') {
                lines.push(`D        ${net} [90/${r.metric}] via ${r.nextHop}, ${r.age}, ${displayRouterIface(r.iface ?? 'G0/1')}`);
            } else {
                lines.push(`S        ${net} [${r.adminDistance ?? 1}/0] via ${r.nextHop}`);
            }
        }
    }
    if (defs.length > 0) {
        // Default routes print first, right after the gateway line.
        const gwIdx = lines.findIndex((l) => l.startsWith('Gateway of last resort'));
        const defLines = defs.map(
            (d) => `${d.kind}*    0.0.0.0/0 [${d.adminDistance ?? 1}/${d.metric ?? 0}] via ${d.nextHop}, ${egressIfaceFor(rt, d.nextHop ?? '')}`
        );
        lines.splice(gwIdx + 1, 0, ...defLines);
    }
    return lines;
}

// `show ip route static` / `rip` / `eigrp` — the installed routes of one
// kind, without the Codes header (real IOS prints just the lines).
function renderIpRouteKind(rt: RouterState, all: Record<string, RouterState>, kind: 'S' | 'R' | 'D'): string[] {
    const routes = allRoutes(rt, all).filter((r) => r.kind === kind);
    const lines: string[] = [];
    for (const r of routes) {
        const net = `${r.network}/${prefixLen(r.mask)}`;
        if (kind === 'S') {
            lines.push(
                r.network === '0.0.0.0'
                    ? `S*    0.0.0.0/0 [${r.adminDistance ?? 1}/0] via ${r.nextHop}, ${egressIfaceFor(rt, r.nextHop ?? '')}`
                    : `S        ${net} [${r.adminDistance ?? 1}/0] via ${r.nextHop}`
            );
        } else if (kind === 'R') {
            lines.push(
                r.network === '0.0.0.0'
                    ? `R*    0.0.0.0/0 [120/${r.metric}] via ${r.nextHop}, ${r.age}, ${displayRouterIface(r.iface ?? 'G0/1')}`
                    : `R        ${net} [120/${r.metric}] via ${r.nextHop}, ${r.age}, ${displayRouterIface(r.iface ?? 'G0/1')}`
            );
        } else {
            lines.push(`D        ${net} [90/${r.metric}] via ${r.nextHop}, ${r.age}, ${displayRouterIface(r.iface ?? 'G0/1')}`);
        }
    }
    return lines;
}

export function renderIpRouteStatic(rt: RouterState, all: Record<string, RouterState>): string[] {
    return renderIpRouteKind(rt, all, 'S');
}

export function renderIpRouteRip(rt: RouterState, all: Record<string, RouterState>): string[] {
    return renderIpRouteKind(rt, all, 'R');
}

export function renderIpRouteEigrp(rt: RouterState, all: Record<string, RouterState>): string[] {
    return renderIpRouteKind(rt, all, 'D');
}

// Byte-matches the static Lab 2 verify output when fully configured.
export function renderIpProtocols(rt: RouterState, all?: Record<string, RouterState>): string[] {
    const lines: string[] = [];
    if (rt.ospf) {
        lines.push(
            `Routing Protocol is "ospf ${rt.ospf.processId}"`,
            '  Outgoing update filter list for all interfaces is not set',
            '  Incoming update filter list for all interfaces is not set',
            `  Router ID ${routerIdOf(rt) ?? 'not set'}`,
            `  Number of areas in this router is ${new Set(rt.ospf.networks.map((n) => n.area)).size || 1}. 1 normal 0 stub 0 nssa`,
            '  Maximum path: 4',
            '  Routing for Networks:'
        );
        for (const n of rt.ospf.networks) {
            lines.push(`    ${n.network} ${n.wildcard} area ${n.area}`);
        }
        if (rt.ospf.passive.length > 0) {
            lines.push('  Passive Interface(s):');
            for (const p of rt.ospf.passive) {
                lines.push(`    ${displayRouterIface(p)}`);
            }
        }
    }
    if (rt.rip) {
        if (lines.length > 0) {
            lines.push('');
        }
        lines.push(
            'Routing Protocol is "rip"',
            '  Outgoing update filter list for all interfaces is not set',
            '  Incoming update filter list for all interfaces is not set',
            '  Sending updates every 30 seconds, next due in 12 seconds',
            '  Invalid after 180 seconds, hold down 180, flushed after 240',
            '  Redistributing: rip',
            `  Default version control: send version ${rt.rip.version}, receive version ${rt.rip.version}`,
            '    Interface             Send  Recv  Triggered RIP  Key-chain'
        );
        for (const [name, st] of Object.entries(rt.interfaces)) {
            if (!st.ip || st.shutdown || !ripCoversInterface(rt.rip.networks, st.ip)) {
                continue;
            }
            lines.push(`    ${displayRouterIface(name).padEnd(20)}${rt.rip.version}     ${rt.rip.version}`);
        }
        lines.push(rt.rip.autoSummary ? '  Automatic network summarization is in effect' : '  Automatic network summarization is not in effect');
        lines.push('  Maximum path: 4', '  Routing for Networks:');
        for (const n of rt.rip.networks) {
            lines.push(`    ${n}`);
        }
        if (rt.rip.passive.length > 0) {
            lines.push('  Passive Interface(s):');
            for (const p of rt.rip.passive) {
                lines.push(`    ${displayRouterIface(p)}`);
            }
        }
        if (all) {
            const nbs = ripNeighbors(rt, all);
            if (nbs.length > 0) {
                lines.push('  Routing Information Sources:', '    Gateway         Distance      Last Update');
                for (const nb of nbs) {
                    lines.push(`    ${nb.address.padEnd(16)}120           00:00:12`);
                }
            }
        }
        lines.push('  Distance: (default is 120)');
    }
    if (rt.eigrp) {
        if (lines.length > 0) {
            lines.push('');
        }
        lines.push(
            `Routing Protocol is "eigrp ${rt.eigrp.as}"`,
            '  Outgoing update filter list for all interfaces is not set',
            '  Incoming update filter list for all interfaces is not set',
            '  Default networks flagged in outgoing updates',
            '  Default networks accepted from incoming updates',
            '  EIGRP metric weight K1=1, K2=0, K3=1, K4=0, K5=0',
            '  EIGRP maximum hopcount 100',
            '  EIGRP maximum metric variance 1',
            `  Redistributing: eigrp ${rt.eigrp.as}`,
            '  EIGRP NSF-aware route hold timer is 240s',
            '  Automatic network summarization is not in effect',
            '  Maximum path: 4',
            '  Routing for Networks:'
        );
        for (const n of rt.eigrp.networks) {
            lines.push(`    ${n}`);
        }
        if (rt.eigrp.passive.length > 0) {
            lines.push('  Passive Interface(s):');
            for (const p of rt.eigrp.passive) {
                lines.push(`    ${displayRouterIface(p)}`);
            }
        }
        if (all) {
            const nbs = eigrpNeighbors(rt, all);
            if (nbs.length > 0) {
                lines.push('  Routing Information Sources:', '    Gateway         Distance      Last Update');
                for (const nb of nbs) {
                    lines.push(`    ${nb.address.padEnd(16)}90            00:00:12`);
                }
            }
        }
        lines.push('  Distance: internal 90 external 170');
    }
    if (lines.length === 0) {
        return ['% OSPF is not enabled on this router'];
    }
    return lines;
}

// `show ip rip database` — the networks RIP knows, with hop counts.
// The uptime is a representative fixed value (the sim has no clock);
// the auto-summary line appears only while summarization is on.
export function renderRipDatabase(rt: RouterState, all: Record<string, RouterState>): string[] {
    const lines: string[] = [];
    if (!rt.rip) {
        return ['% RIP is not enabled on this router'];
    }
    if (rt.rip.autoSummary) {
        lines.push('10.0.0.0/8    auto-summary');
    }
    for (const r of ripRoutes(rt, all)) {
        lines.push(`${r.network}/${prefixLen(r.mask)}    [${r.metric}] via ${r.nextHop}, 00:00:20, ${displayRouterIface(r.iface)}`);
    }
    return lines;
}

// `show ip eigrp neighbors` — byte-matches the pack's shape. Hold time,
// uptime, SRTT/RTO and sequence numbers are representative fixed values
// (the sim has no timers or packet counts); the neighbor addresses and
// interfaces derive from state.
export function renderEigrpNeighbors(rt: RouterState, all: Record<string, RouterState>): string[] {
    if (!rt.eigrp) {
        return ['% EIGRP is not enabled on this router'];
    }
    const lines = [
        `EIGRP-IPv4 Neighbors for AS(${rt.eigrp.as})`,
        'H   Address                 Interface         Hold Uptime   SRTT   RTO  Q Seq',
        '                                              (sec)         (ms)       Cnt Num'
    ];
    const nbs = eigrpNeighbors(rt, all);
    nbs.forEach((nb, i) => {
        const srtt = i === 0 ? 21 : 44;
        const rto = i === 0 ? 126 : 264;
        const seq = i === 0 ? 10 : 6;
        const uptime = i === 0 ? '00:00:20' : '00:00:10';
        const short = nb.iface.startsWith('G') ? `Gi${nb.iface.slice(1)}` : nb.iface;
        lines.push(
            `${i}   ${nb.address.padEnd(24)}${short.padEnd(18)}11 ${uptime}   ${String(srtt).padEnd(5)}${String(rto).padEnd(5)}0 ${seq}`
        );
    });
    return lines;
}

// ---------- Lab 12 / Lab 13 renderers ----------

// `show users` — the console session (line 0) plus any active remote
// logins recorded on the router (pushed by pc.ts when a PC telnets/SSHs
// in). The sim models the console session only otherwise; a remote
// session never appears here unless the login actually happened.
export function renderUsers(rt: RouterState): string[] {
    const lines = [
        '    Line       User       Host(s)              Idle       Location',
        '',
        '   0 con 0                idle                 00:00:00',
        '',
        '   Interface    User               Mode         Idle     Peer Address'
    ];
    rt.remoteSessions.forEach((s) => {
        lines.push(
            `   ${s.line + 1} vty ${s.line}    ${s.user.padEnd(18)}${s.protocol.padEnd(10)}00:00:00 ${s.address}`
        );
    });
    return lines;
}

// `show ssh` and `show ip ssh` (real IOS name). Without an RSA key the
// SSH server is not running.
export function renderSsh(rt: RouterState): string[] {
    if (rt.rsaKeyBits === null) {
        return ['%SSH has not been enabled'];
    }
    const version = rt.sshVersion === 2 ? '2.0' : '1.99';
    return [
        `SSH Enabled - version ${version}`,
        'Authentication methods:publickey,keyboard-interactive,password',
        'Authentication Publickey Algorithms:ssh-rsa',
        'Host key algorithms:ssh-rsa',
        'Encryption Algorithms:aes128-ctr,aes192-ctr,aes256-ctr,aes128-cbc,3des-cbc,aes192-cbc,aes256-cbc',
        'MAC Algorithms:hmac-sha1,hmac-sha1-96',
        'Authentication timeout: 120 secs; Authentication retries: 3',
        'Minimum expected Diffie Hellman Module size : 1024'
    ];
}

// `show clock`. The time is a fixed representative stamp (the sim has no
// clock); the timezone name derives from `clock timezone`. The `*`
// prefix marks an unsynchronized clock — real IOS shows it until NTP
// syncs the clock.
export function renderClock(rt: RouterState, all?: Record<string, RouterState>): string[] {
    const tz = rt.clockTimezone?.name ?? 'UTC';
    const synced = all ? ntpSynchronized(rt, all) : rt.ntpServers.length > 0;
    const prefix = synced ? ' ' : '*';
    return [`${prefix}16:19:36.000 ${tz} Mon Oct 2 2017`];
}

// Is the router synchronized to an NTP server? A server counts only
// when it is configured AND on a connected, up network of this router
// (the lab's NTP server sits on one of the router's LANs). No server, or
// a server on an unreachable network, means unsynchronized.
export function ntpSynchronized(rt: RouterState, all: Record<string, RouterState>): boolean {
    if (rt.ntpServers.length === 0) {
        return false;
    }
    return rt.ntpServers.some((server) => {
        for (const st of Object.values(rt.interfaces)) {
            if (!st.ip || !st.mask || st.shutdown) {
                continue;
            }
            if (networkOf(server, st.mask) === networkOf(st.ip, st.mask)) {
                return true;
            }
        }
        for (const [key, s] of Object.entries(rt.subifs)) {
            if (!s.ip || !s.mask || !subifUp(rt, key)) {
                continue;
            }
            if (networkOf(server, s.mask) === networkOf(s.ip, s.mask)) {
                return true;
            }
        }
        return false;
    });
}

// `show ntp status` — synchronized (stratum 2, reference = server) only
// when a server is configured and reachable; otherwise unsynchronized,
// stratum 16, no reference clock.
export function renderNtpStatus(rt: RouterState, all: Record<string, RouterState>): string[] {
    if (ntpSynchronized(rt, all)) {
        const ref = rt.ntpServers[0];
        return [
            `Clock is synchronized, stratum 2, reference is ${ref}`,
            'nominal freq is 250.0000 Hz, actual freq is 250.0000 Hz, precision is 2**24',
            'ntp uptime is 11400 (1/100 of seconds), resolution is 4000',
            'reference time is E13B3A8B.7C63EF0E (16:19:36.000 PST Mon Oct 2 2017)',
            'clock offset is -0.5000 msec, root delay is 1.00 msec',
            'root dispersion is 0.00 msec, peer dispersion is 0.00 msec',
            "loopfilter state is 'CTRL' (Normal Controlled Loop), drift is -0.000000000 s/s",
            'system poll interval is 64, last update was 5 sec ago.'
        ];
    }
    return [
        'Clock is unsynchronized, stratum 16, no reference clock',
        'nominal freq is 250.0000 Hz, actual freq is 250.0000 Hz, precision is 2**24',
        'ntp uptime is 11400 (1/100 of seconds), resolution is 4000',
        'reference time is 00000000.00000000 (00:00:00.000 UTC Mon Jan 1 1900)',
        'clock offset is 0.0000 msec, root delay is 0.00 msec',
        'root dispersion is 0.00 msec, peer dispersion is 0.00 msec',
        "loopfilter state is 'FSET' (Drift set from file), drift is 0.000000000 s/s",
        'system poll interval is 64, last update was 5 sec ago.'
    ];
}

// `show ntp associations` — `*~` marks the synced server, `~` a
// configured but unreachable one.
export function renderNtpAssociations(rt: RouterState, all: Record<string, RouterState>): string[] {
    const lines = [
        '      address         ref clock       st  when  poll reach  delay  offset   disp',
        ' * master (synced), # master (unsynced), + selected, - candidate, ~ configured'
    ];
    for (const server of rt.ntpServers) {
        const synced = ntpSynchronized(rt, all);
        const marker = synced ? '*~' : '~';
        const reach = synced ? '377' : '0';
        lines.push(
            `${marker}${server.padEnd(16)}127.127.1.1       1    55    64    ${reach}    0.00   0.00    0.00`
        );
    }
    return lines;
}

// `show snmp` — the community strings derive from state; the counters
// are all zero because the sim generates no SNMP traffic (documented
// here rather than faked).
export function renderSnmp(rt: RouterState): string[] {
    const lines = [
        '0 SNMP packets input',
        '    0 Bad SNMP version errors',
        '    0 Unknown community name',
        '    0 Illegal operation for community name supplied',
        '    0 Encoding errors',
        '    0 Number of requested variables',
        '    0 Number of altered variables',
        '    0 Get-request PDUs',
        '    0 Get-next PDUs',
        '    0 Set-request PDUs',
        '    0 Input queue packet drops (Maximum queue size 1000)',
        '0 SNMP packets output',
        '    0 Too big errors (Maximum packet size 1500)',
        '    0 No such name errors',
        '    0 Bad values errors',
        '    0 General errors',
        '    0 Response PDUs',
        '    0 Trap PDUs',
        '',
        'SNMP logging: disabled',
        'SNMP agent enabled',
        ''
    ];
    if (rt.snmpCommunities.length > 0) {
        lines.push('SNMP community strings:');
        for (const c of rt.snmpCommunities) {
            lines.push(`    ${c.name}     ${c.access.toUpperCase()}`);
        }
    }
    return lines;
}

// `show logging` — the trap level and the logging host derive from
// state; the message count and the Log Buffer contents come from the
// recorded interface events (only events that happened while a logging
// host was configured are recorded).
export function renderLogging(rt: RouterState): string[] {
    const count = rt.syslogMessages.length;
    const trapLevel = rt.loggingTrap ?? 'informational';
    const lines = [
        'Syslog logging: enabled (0 messages dropped, 0 messages rate-limited, 0 flushes, 0 overruns, xml disabled, filtering disabled)',
        '',
        'No Active Message Discriminator.',
        '',
        '',
        '',
        'No Inactive Message Discriminator.',
        '',
        '',
        '    Console logging: disabled',
        '    Monitor logging: level debugging, 0 messages logged, xml disabled,',
        '                     filtering disabled',
        '    Buffer logging:  disabled, xml disabled,',
        '                     filtering disabled',
        '    Exception Logging: size (4096 bytes)',
        '    Count and timestamp logging messages: disabled',
        '    Persistent logging: disabled',
        '',
        'No active filter modules.',
        ''
    ];
    if (rt.loggingHost) {
        lines.push(
            `    Trap logging: level ${trapLevel}, ${count} message lines logged`,
            `        Logging to ${rt.loggingHost} (udp port 514, audit disabled,`,
            '              link up),',
            `              ${count} message lines logged,`,
            '              0 messages rate-limited,',
            '              0 messages dropped-by-lists,',
            '              0 messages dropped-by-filters,',
            '              xml disabled, sequence number disabled',
            '              filtering disabled'
        );
    } else {
        lines.push(`    Trap logging: level ${trapLevel}, ${count} message lines logged`);
    }
    lines.push('    Log Buffer (4096 bytes):');
    for (const m of rt.syslogMessages) {
        lines.push(m);
    }
    return lines;
}

// `show flash` — the file list and totals derive from state (image +
// signature files preset, backups appended by `copy running-config
// flash`). Dates are a fixed representative stamp; the sim has no clock.
export function renderFlash(rt: RouterState): string[] {
    const lines = ['-#- --length-- -----date/time------ path'];
    rt.flashFiles.forEach((f, i) => {
        lines.push(`  ${i + 1}   ${String(f.size).padStart(9)} Oct  2 2017 16:19:36 +00:00 ${f.name}`);
    });
    lines.push('');
    const used = rt.flashFiles.reduce((sum, f) => sum + f.size, 0);
    const total = 268435456; // 256 MB flash, the 2900-series size
    lines.push(`${total - used} bytes available (${used} bytes used)`);
    return lines;
}

// ---------- ACL renderers ----------

function renderAclEntryShow(e: AclEntry): string {
    const parts: string[] = [`${e.seq} ${e.action}`];
    if (e.protocol) {
        parts.push(e.protocol);
        parts.push(renderAclAddr(e.src, e.srcWildcard));
        parts.push(renderAclAddr(e.dst, e.dstWildcard));
        if (e.icmpType) {
            parts.push(e.icmpType);
        }
        if (e.dstPort !== null) {
            parts.push('eq', portName(e.dstPort));
        }
        if (e.established) {
            parts.push('established');
        }
    } else {
        // Standard ACLs show the wildcard as ", wildcard bits ..." in show
        // output (running-config uses the plain "ip wildcard" form).
        parts.push(renderAclAddrShow(e.src, e.srcWildcard));
    }
    if (e.log) {
        parts.push('log');
    }
    parts.push(`(${e.matches} matches)`);
    return '    ' + parts.join(' ');
}

// Show form of an address operand: "any", "host <ip>", or
// "<ip>, wildcard bits <wildcard>".
function renderAclAddrShow(addr: string, wildcard: string): string {
    if (addr === 'any') {
        return 'any';
    }
    if (wildcard === '0.0.0.0') {
        return `host ${addr}`;
    }
    return `${addr}, wildcard bits ${wildcard}`;
}

export function renderAccessLists(rt: RouterState, num?: number): string[] {
    const nums = (num !== undefined ? [num] : Object.keys(rt.acls).map(Number)).sort((a, b) => a - b);
    const lines: string[] = [];
    for (const n of nums) {
        const acl = rt.acls[n];
        if (!acl) {
            continue;
        }
        lines.push(`${acl.type === 'standard' ? 'Standard' : 'Extended'} IP access list ${n}`);
        for (const e of acl.entries) {
            lines.push(renderAclEntryShow(e));
        }
    }
    return lines;
}

// ---------- NAT renderers ----------

// Byte-matches the static Lab 3 verify row for the static mapping. The
// dynamic row is traffic-derived: a PC ping produces an icmp row, not the
// static snapshot's tcp/443 row.
export function renderNatTranslations(rt: RouterState): string[] {
    const lines = ['Pro Inside global      Inside local       Outside local      Outside global'];
    const rows = [...rt.natTranslations].sort((a, b) => {
        if (a.isStatic !== b.isStatic) {
            return a.isStatic ? 1 : -1;
        }
        return a.insideLocal.localeCompare(b.insideLocal);
    });
    for (const t of rows) {
        // The proto column is 4 wide; a 4-letter proto (icmp) still gets a
        // space, and the inside-global column shrinks by one so every column
        // stays aligned — and the tcp rows byte-match the static output.
        const protoField = t.proto.length >= 4 ? t.proto + ' ' : t.proto.padEnd(4);
        const globalPad = t.proto.length >= 4 ? 18 : 19;
        lines.push(
            protoField +
            t.insideGlobal.padEnd(globalPad) +
            t.insideLocal.padEnd(21) +
            t.outsideLocal.padEnd(19) +
            t.outsideGlobal
        );
    }
    return lines;
}

// All counts derive from the live translation table and counters.
export function renderNatStatistics(rt: RouterState): string[] {
    const active = rt.natTranslations.filter((t) => !t.isStatic || t.outsideLocal !== '---');
    const dynamic = active.filter((t) => !t.isStatic).length;
    const staticCount = active.filter((t) => t.isStatic).length;
    const extended = active.filter((t) => t.proto !== '---').length;
    const lines = [
        `Total active translations: ${active.length} (${staticCount} static, ${dynamic} dynamic; ${extended} extended)`,
        `Peak translations: ${rt.natPeak}`
    ];
    const outside = Object.entries(rt.interfaces)
        .filter(([, st]) => st.natOutside)
        .map(([name]) => displayRouterIface(name));
    const inside = Object.entries(rt.interfaces)
        .filter(([, st]) => st.natInside)
        .map(([name]) => displayRouterIface(name));
    lines.push('Outside interfaces:');
    for (const o of outside) {
        lines.push(`  ${o}`);
    }
    lines.push('Inside interfaces:');
    for (const i of inside) {
        lines.push(`  ${i}`);
    }
    lines.push(`Hits: ${rt.natHits}  Misses: ${rt.natMisses}`);
    return lines;
}

// ---------- DHCP renderers (Lab 7) ----------

// Byte-matches the static Lab 7 verify output when the client is up.
// The transaction id and timer are representative fixed values (the sim
// has no clock); the address, server, and gateway derive from the lease.
export function renderDhcpLease(rt: RouterState): string[] {
    const entry = Object.entries(rt.interfaces).find(([, st]) => st.dhcpClient && st.ip);
    if (!entry) {
        return ['% No DHCP client lease on this router.'];
    }
    const [name, st] = entry;
    return [
        `Temp IP addr: ${st.ip} for peer on Interface:`,
        displayRouterIface(name),
        `Temp sub net mask: ${st.mask}`,
        `DHCP Lease server: ${st.dhcpServer ?? DHCP_CLIENT_SERVER} , state: Bound`,
        'DHCP Transaction id: 64B8EE07',
        'Lease: 86400 secs, Renewal: 43200 secs, Rebind: 75600 secs',
        `Temp default-gateway addr: ${st.dhcpGateway ?? DHCP_CLIENT_SERVER}`,
        'Next timer fires after: 11:53:13',
        `Retry count: 0 Client-ID:cisco-${rt.mac}-${name}`,
        `Client-ID hex dump: 636973636F2D${rt.mac.replace(/\./g, '')}`,
        `Hostname: ${rt.hostname}`
    ];
}

// Byte-matches the static Lab 7 verify output when both PCs hold leases.
// Client-IDs are '01' + the PC's MAC in Cisco form; the expiry is the
// representative lease-expiry timestamp (see DhcpBinding).
export function renderDhcpBinding(rt: RouterState): string[] {
    const lines = [
        'IP address          Client-ID/              Lease expiration        Type',
        '                    Hardware address/',
        '                    User name'
    ];
    const rows: { ip: string; clientId: string; hostname: string; expires: string }[] = [];
    for (const pool of Object.values(rt.dhcpPools)) {
        for (const b of pool.bindings) {
            rows.push({ ip: b.ip, clientId: b.clientId, hostname: b.hostname, expires: b.expires });
        }
    }
    rows.sort((a, b) => ipToInt(a.ip) - ipToInt(b.ip));
    for (const r of rows) {
        lines.push(`${r.ip.padEnd(20)}${r.clientId.padEnd(24)}${r.expires.padEnd(24)}Automatic`);
    }
    return lines;
}

// All counts derive from the live pool: total hosts in the subnet,
// excluded addresses inside it, and current bindings.
export function renderDhcpPool(rt: RouterState, name?: string): string[] {
    const pools = name !== undefined ? [rt.dhcpPools[name]].filter(Boolean) : Object.values(rt.dhcpPools);
    if (pools.length === 0) {
        return ['% No DHCP pools are configured on this router.'];
    }
    const lines: string[] = [];
    for (const pool of pools) {
        if (lines.length > 0) {
            lines.push('');
        }
        const total = pool.network && pool.mask ? (ipToInt(pool.mask) === 0 ? 0 : (~ipToInt(pool.mask) >>> 0) - 1) : 0;
        const excluded = dhcpExcludedCount(rt, pool);
        const leased = pool.bindings.length;
        const days = dhcpLeaseDays(pool);
        lines.push(`Pool ${pool.name} :`);
        lines.push(` Utilization mark (high/low)    : 100 / 0`);
        lines.push(` Subnet size (first/next)       : ${total} / 0`);
        lines.push(` Total addresses                : ${total}`);
        lines.push(` Leased addresses               : ${leased}`);
        lines.push(` Excluded addresses             : ${excluded}`);
        lines.push(` Lease                          : ${days} day${days === 1 ? '' : 's'}`);
        lines.push(` Pending event                  : none`);
        lines.push(` 1 subnet is currently in the pool`);
        lines.push(` Current index        IP address range                    Leased/Excluded/Total`);
        const firstBound = pool.bindings.map((b) => b.ip).sort((a, b) => ipToInt(a) - ipToInt(b))[0];
        const netInt = pool.network ? ipToInt(pool.network) : 0;
        const bcast = pool.network && pool.mask ? (netInt | ~ipToInt(pool.mask)) >>> 0 : 0;
        const fmt = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
        lines.push(
            ` ${(firstBound ?? pool.network ?? '').padEnd(19)}${fmt(netInt + 1).padEnd(14)}- ${fmt(bcast - 1).padEnd(14)}${leased} / ${excluded} / ${total}`
        );
    }
    return lines;
}

// Message counters derive from real renew traffic (one DISCOVER + REQUEST
// in and one OFFER + ACK out per lease granted).
export function renderDhcpServerStatistics(rt: RouterState): string[] {
    const s = rt.dhcpStats;
    const pools = Object.keys(rt.dhcpPools).length;
    const automatic = Object.values(rt.dhcpPools).reduce((n, p) => n + p.bindings.length, 0);
    return [
        'Memory usage         12345',
        `Address pools        ${pools}`,
        'Database agents      0',
        `Automatic bindings   ${automatic}`,
        'Manual bindings      0',
        'Expired bindings     0',
        'Malformed messages   0',
        'Secure arp entries   0',
        'Message              Received',
        'BOOTREQUEST          0',
        `DHCPDISCOVER         ${s.discover}`,
        `DHCPREQUEST          ${s.request}`,
        'DHCPDECLINE          0',
        'DHCPRELEASE          0',
        'DHCPINFORM           0',
        'Message              Sent',
        'BOOTREPLY            0',
        `DHCPOFFER            ${s.offer}`,
        `DHCPACK              ${s.ack}`,
        'DHCPNAK              0'
    ];
}

// ---------- HSRP renderers (Lab 8) ----------

// Byte-matches the static Lab 8 verify output for the fully configured lab.
// The "state changes" count and the hello/expires timers are the honest
// history of this sim session (counts increment on real role changes;
// the timers are representative — the sim has no clock).
export function renderStandby(rt: RouterState, all: Record<string, RouterState>): string[] {
    const lines: string[] = [];
    for (const [iface, st] of Object.entries(rt.interfaces)) {
        for (const g of Object.values(st.hsrp).sort((a, b) => a.group - b.group)) {
            if (!g.virtualIp) {
                continue;
            }
            if (lines.length > 0) {
                lines.push('');
            }
            const effPri = hsrpEffectivePriority(rt, iface, g.group);
            const other = Object.values(all).find(
                (o) => o.id !== rt.id && o.interfaces[iface]?.hsrp[g.group]?.virtualIp === g.virtualIp
            );
            const otherGroup = other?.interfaces[iface].hsrp[g.group];
            lines.push(`${displayRouterIface(iface)} - Group ${g.group}`);
            lines.push(`State is ${st.shutdown ? 'Init' : g.role}`);
            lines.push(`${g.stateChanges} state changes, last state change 00:00:00`);
            lines.push(`Virtual IP address is ${g.virtualIp}`);
            lines.push(`Active virtual MAC address is ${hsrpVirtualMac(g.group)}`);
            lines.push(`Local virtual MAC address is ${hsrpVirtualMac(g.group)} (v1 default)`);
            lines.push('Hello time 3 sec, hold time 10 sec');
            lines.push('Next hello sent in 1.275 secs');
            lines.push(g.preempt ? 'Preemption enabled' : 'Preemption disabled');
            if (g.role === 'Active' && !st.shutdown) {
                lines.push('Active router is local');
            } else if (g.activeId) {
                lines.push(`Active router is ${g.activeId}`);
            } else {
                lines.push('Active router is unknown');
            }
            if (otherGroup && otherGroup.role === 'Standby') {
                const otherIp = other!.interfaces[iface].ip;
                lines.push(`Standby router is ${otherIp}, priority ${hsrpEffectivePriority(other!, iface, g.group)} (expires in 8 sec)`);
            } else if (g.role === 'Standby' && !st.shutdown) {
                lines.push('Standby router is local');
            } else {
                lines.push('Standby router is unknown');
            }
            lines.push(
                effPri === 100 && g.priority === 100
                    ? 'Priority 100 (default 100)'
                    : `Priority ${effPri} (configured ${g.priority})`
            );
            for (const t of g.tracked) {
                const tracked = rt.interfaces[t.iface];
                lines.push(`Track interface ${displayRouterIface(t.iface)} state ${tracked && !tracked.shutdown ? 'Up' : 'Down'} decrement ${t.decrement}`);
            }
            lines.push(`Group name is ${hsrpGroupName(iface, g.group)} (default)`);
        }
    }
    return lines;
}

export function renderStandbyBrief(rt: RouterState, all: Record<string, RouterState>): string[] {
    const lines = [
        '                     P indicates configured to preempt.',
        '                     |',
        'Interface   Grp  Pri P State   Active          Standby         Virtual IP'
    ];
    for (const [iface, st] of Object.entries(rt.interfaces)) {
        for (const g of Object.values(st.hsrp).sort((a, b) => a.group - b.group)) {
            if (!g.virtualIp) {
                continue;
            }
            const effPri = hsrpEffectivePriority(rt, iface, g.group);
            const state = st.shutdown ? 'Init' : g.role;
            const other = Object.values(all).find(
                (o) => o.id !== rt.id && o.interfaces[iface]?.hsrp[g.group]?.virtualIp === g.virtualIp
            );
            const otherGroup = other?.interfaces[iface].hsrp[g.group];
            const active =
                g.role === 'Active' && !st.shutdown ? 'local' : g.activeId ?? 'unknown';
            const standby =
                otherGroup && otherGroup.role === 'Standby'
                    ? other!.interfaces[iface].ip ?? 'unknown'
                    : g.role === 'Standby' && !st.shutdown
                        ? 'local'
                        : 'unknown';
            const short = iface.startsWith('G') ? `Gi${iface.slice(1)}` : iface;
            lines.push(
                short.padEnd(12) +
                String(g.group).padEnd(5) +
                String(effPri).padEnd(4) +
                (g.preempt ? 'P ' : '  ') +
                state.padEnd(8) +
                active.padEnd(16) +
                standby.padEnd(16) +
                g.virtualIp
            );
        }
    }
    return lines;
}

// ---------- IPv6 renderers (Lab 9) ----------

// Byte-matches the static Lab 9 verify output when addressing + link-local
// are configured. Link-local first, then global — the pack's order. An
// interface with no IPv6 shows `unassigned`.
export function renderIpv6InterfaceBrief(rt: RouterState): string[] {
    const lines: string[] = [];
    const order = ['G0/0', 'G0/1', 'G0/2', 'G0/3', 'Lo0'].filter((n) => rt.interfaces[n]);
    for (const name of order) {
        const st = rt.interfaces[name];
        const up = !st.shutdown;
        lines.push(
            displayRouterIface(name).padEnd(24) + (up ? '[up/up]' : '[administratively down/down]')
        );
        const ll = ipv6LinkLocalOf(rt, name);
        if (ll) {
            lines.push(`    ${ll.toUpperCase()}`);
        }
        if (st.ipv6Addr) {
            lines.push(`    ${st.ipv6Addr.toUpperCase()}`);
        }
        if (!ll && !st.ipv6Addr) {
            lines.push('    unassigned');
        }
    }
    return lines;
}

interface Ipv6RouteRow {
    kind: 'C' | 'L' | 'S';
    prefix: string;
    prefixLen: number;
    via: string;
    iface: string | null;
}

// Connected + local + static entries, sorted by address like real IOS
// (FF00::/8 last). Entry count in the header derives from the rows.
export function renderIpv6Route(rt: RouterState): string[] {
    const rows: Ipv6RouteRow[] = [];
    for (const [name, st] of Object.entries(rt.interfaces)) {
        if (!st.ipv6Addr || st.ipv6Prefix === null || st.shutdown) {
            continue;
        }
        const net = ipv6NetworkOf(st.ipv6Addr, st.ipv6Prefix);
        if (!net) {
            continue;
        }
        rows.push({ kind: 'C', prefix: net, prefixLen: st.ipv6Prefix, via: displayRouterIface(name), iface: name });
        rows.push({ kind: 'L', prefix: st.ipv6Addr, prefixLen: 128, via: displayRouterIface(name), iface: name });
    }
    for (const s of rt.ipv6Routes) {
        rows.push({ kind: 'S', prefix: s.prefix, prefixLen: s.prefixLen, via: s.nextHop.toUpperCase(), iface: null });
    }
    rows.sort((a, b) => {
        const av = parseIpv6(a.prefix) ?? BigInt(0);
        const bv = parseIpv6(b.prefix) ?? BigInt(0);
        if (av !== bv) {
            return av < bv ? -1 : 1;
        }
        return a.prefixLen - b.prefixLen;
    });
    const total = rows.length + 1; // + FF00::/8
    const lines = [
        `IPv6 Routing Table - default - ${total} entries`,
        'Codes: C - Connected, L - Local, S - Static, U - Per-user Static route',
        '       B - BGP, R - RIP, H - NHRP, I1 - ISIS L1',
        '       I2 - ISIS L2, IA - ISIS interarea, IS - ISIS summary, D - EIGRP',
        '       EX - EIGRP external, ND - ND Default, NDp - ND Prefix, DCE - Destination',
        '       NDr - Redirect, O - OSPF Intra, OI - OSPF Inter, OE1 - OSPF ext 1',
        '       OE2 - OSPF ext 2, ON1 - OSPF NSSA ext 1, ON2 - OSPF NSSA ext 2, l - LISP'
    ];
    for (const r of rows) {
        const net = `${r.prefix.toUpperCase()}/${r.prefixLen}`;
        if (r.kind === 'C') {
            lines.push(`${r.kind}    ${net} [0/0]`);
            lines.push(`      via ${r.via}, directly connected`);
        } else if (r.kind === 'L') {
            lines.push(`${r.kind}    ${net} [0/0]`);
            lines.push(`      via ${r.via}, receive`);
        } else {
            lines.push(`${r.kind}    ${net} [1/0]`);
            lines.push(`      via ${r.via}`);
        }
    }
    lines.push('L    FF00::/8 [0/0]');
    lines.push('      via Null0, receive');
    return lines;
}

// ND neighbors, derived from shared segments: every router on a segment
// this router is on, with its global + link-local addresses there. State
// is REACH for a configured segment; the sim has no ND timers, so Age is 0.
export function renderIpv6Neighbors(rt: RouterState, all: Record<string, RouterState>): string[] {
    const lines = ['IPv6 Address                              Age Link-layer Addr State Interface'];
    const rows: { addr: string; mac: string; iface: string }[] = [];
    for (const other of Object.values(all)) {
        if (other.id === rt.id) {
            continue;
        }
        const shared = ipv6ShareSegment(rt, other);
        if (!shared) {
            continue;
        }
        // The Interface column is this router's interface on the shared
        // segment, not the neighbor's.
        for (const [name, st] of Object.entries(other.interfaces)) {
            if (!st.ipv6Addr || st.shutdown) {
                continue;
            }
            const net = ipv6NetworkOf(st.ipv6Addr, st.ipv6Prefix ?? 64);
            const myNet = ipv6NetworkOf(rt.interfaces[shared]?.ipv6Addr ?? '', rt.interfaces[shared]?.ipv6Prefix ?? 64);
            if (!net || net !== myNet) {
                continue;
            }
            rows.push({ addr: st.ipv6Addr.toUpperCase(), mac: other.mac.toUpperCase(), iface: shared });
            const ll = ipv6LinkLocalOf(other, name);
            if (ll) {
                rows.push({ addr: ll.toUpperCase(), mac: other.mac.toUpperCase(), iface: shared });
            }
        }
    }
    rows.sort((a, b) => (parseIpv6(a.addr) ?? BigInt(0)) < (parseIpv6(b.addr) ?? BigInt(0)) ? -1 : 1);
    for (const r of rows) {
        lines.push(`${r.addr.padEnd(40)}0  ${r.mac} REACH ${r.iface}`);
    }
    return lines;
}

// The pack's step 13: no dynamic protocol is running — connected, ND, and
// Static (only when static routes exist).
export function renderIpv6Protocols(rt: RouterState): string[] {
    const lines = ['IPv6 Routing Protocol is "connected"', 'IPv6 Routing Protocol is "ND"'];
    if (rt.ipv6Routes.length > 0) {
        lines.push('IPv6 Routing Protocol is "static"');
    }
    return lines;
}

// ---------- ACL / NAT / route parsers ----------

const ICMP_TYPES = [
    'echo', 'echo-reply', 'unreachable', 'time-exceeded', 'source-quench',
    'redirect', 'parameter-problem', 'timestamp-request', 'timestamp-reply',
    'information-request', 'information-reply', 'mask-request', 'mask-reply'
];

// Parse one address operand starting at tokens[i]: 'any', 'host <ip>', or
// '<ip> [<wildcard>]'. Returns the address + wildcard + next index.
function parseAclAddr(tokens: string[], i: number): { addr: string; wildcard: string; next: number } | { error: number } {
    if (i >= tokens.length) {
        return { error: i };
    }
    const t = tokens[i].toLowerCase();
    if (t === 'any') {
        return { addr: 'any', wildcard: '255.255.255.255', next: i + 1 };
    }
    if (t === 'host') {
        if (i + 1 >= tokens.length || !isIp(tokens[i + 1])) {
            return { error: i + 1 };
        }
        return { addr: tokens[i + 1], wildcard: '0.0.0.0', next: i + 2 };
    }
    if (!isIp(t)) {
        return { error: i };
    }
    if (i + 1 < tokens.length && /^\d+\.\d+\.\d+\.\d+$/.test(tokens[i + 1])) {
        return { addr: t, wildcard: tokens[i + 1], next: i + 2 };
    }
    return { addr: t, wildcard: '0.0.0.0', next: i + 1 };
}

// Parse an `access-list` entry (tokens after the word `access-list`).
// Error index is into `tokens` (the caller adds 1 for the full input).
function parseAclEntry(tokens: string[]): { num: number; entry: AclEntry } | { error: number } {
    if (tokens.length < 3) {
        return { error: tokens.length };
    }
    if (!/^\d+$/.test(tokens[0])) {
        return { error: 0 };
    }
    const num = Number(tokens[0]);
    const isStd = (num >= 1 && num <= 99) || (num >= 1300 && num <= 1999);
    const isExt = (num >= 100 && num <= 199) || (num >= 2000 && num <= 2699);
    if (!isStd && !isExt) {
        return { error: 0 };
    }
    const action = tokens[1].toLowerCase();
    if (action !== 'permit' && action !== 'deny') {
        return { error: 1 };
    }
    const entry: AclEntry = {
        seq: 0,
        action,
        protocol: null,
        src: 'any',
        srcWildcard: '255.255.255.255',
        dst: 'any',
        dstWildcard: '255.255.255.255',
        dstPort: null,
        icmpType: null,
        established: false,
        log: false,
        matches: 0
    };
    if (isStd) {
        const s = parseAclAddr(tokens, 2);
        if ('error' in s) {
            return { error: s.error };
        }
        entry.src = s.addr;
        entry.srcWildcard = s.wildcard;
        let i = s.next;
        if (i < tokens.length && tokens[i].toLowerCase() === 'log') {
            entry.log = true;
            i++;
        }
        if (i < tokens.length) {
            return { error: i };
        }
        return { num, entry };
    }
    // Extended.
    if (tokens.length < 5) {
        return { error: tokens.length };
    }
    const proto = tokens[2].toLowerCase();
    if (!['tcp', 'udp', 'icmp', 'ip'].includes(proto)) {
        return { error: 2 };
    }
    entry.protocol = proto;
    const s = parseAclAddr(tokens, 3);
    if ('error' in s) {
        return { error: s.error };
    }
    entry.src = s.addr;
    entry.srcWildcard = s.wildcard;
    const d = parseAclAddr(tokens, s.next);
    if ('error' in d) {
        return { error: d.error };
    }
    entry.dst = d.addr;
    entry.dstWildcard = d.wildcard;
    let i = d.next;
    while (i < tokens.length) {
        const t = tokens[i].toLowerCase();
        if (t === 'eq' && (proto === 'tcp' || proto === 'udp')) {
            if (i + 1 >= tokens.length) {
                return { error: i + 1 };
            }
            const p = portNumber(tokens[i + 1]);
            if (p === null) {
                return { error: i + 1 };
            }
            entry.dstPort = p;
            i += 2;
        } else if (t === 'established' && proto === 'tcp') {
            entry.established = true;
            i++;
        } else if (proto === 'icmp' && ICMP_TYPES.includes(t)) {
            entry.icmpType = t;
            i++;
        } else if (t === 'log') {
            entry.log = true;
            i++;
        } else {
            return { error: i };
        }
    }
    return { num, entry };
}

function nextAclSeq(acl: AclState | undefined): number {
    if (!acl || acl.entries.length === 0) {
        return 10;
    }
    return Math.max(...acl.entries.map((e) => e.seq)) + 10;
}

// Parse the rest of `ip nat inside source ...` (tokens after `source`).
function parseNatRule(tokens: string[]): { rule: NatRule } | { error: number } {
    if (tokens.length < 2) {
        return { error: tokens.length };
    }
    if (tokens[0].toLowerCase() === 'list') {
        if (!/^\d+$/.test(tokens[1] ?? '')) {
            return { error: 1 };
        }
        const acl = Number(tokens[1]);
        if (tokens[2]?.toLowerCase() !== 'interface') {
            return { error: 2 };
        }
        const iface = normalizeRouterIface(tokens[3] ?? '');
        if (!iface) {
            return { error: 3 };
        }
        if (tokens.length === 4) {
            return { rule: { kind: 'pat', acl, iface, overload: false } };
        }
        if (tokens.length === 5 && tokens[4].toLowerCase() === 'overload') {
            return { rule: { kind: 'pat', acl, iface, overload: true } };
        }
        return { error: tokens.length - 1 };
    }
    if (tokens[0].toLowerCase() === 'static') {
        if (tokens[1]?.toLowerCase() === 'tcp') {
            if (tokens.length < 6) {
                return { error: tokens.length };
            }
            if (!isIp(tokens[2]) || !/^\d+$/.test(tokens[3])) {
                return { error: 2 };
            }
            const insideIp = tokens[2];
            const insidePort = Number(tokens[3]);
            if (tokens[4].toLowerCase() === 'interface') {
                const iface = normalizeRouterIface(tokens[5] ?? '');
                if (!iface) {
                    return { error: 5 };
                }
                if (tokens.length < 7 || !/^\d+$/.test(tokens[6])) {
                    return { error: 6 };
                }
                return {
                    rule: { kind: 'static-tcp', insideIp, insidePort, outsideIf: iface, outsidePort: Number(tokens[6]) }
                };
            }
            if (tokens.length < 7 || !isIp(tokens[4]) || !/^\d+$/.test(tokens[5])) {
                return { error: 4 };
            }
            // `static tcp <inside> <port> <outside-ip> <port>` — map to the
            // outside interface that owns that IP when possible.
            return {
                rule: { kind: 'static-tcp', insideIp, insidePort, outsideIf: tokens[4], outsidePort: Number(tokens[5]) }
            };
        }
        if (tokens.length < 3) {
            return { error: tokens.length };
        }
        if (!isIp(tokens[1]) || !isIp(tokens[2])) {
            return { error: 1 };
        }
        return { rule: { kind: 'static', insideIp: tokens[1], outsideIp: tokens[2] } };
    }
    return { error: 0 };
}

// Parse `ip route <net> <mask> <next-hop> [AD]` (tokens after `ip route`).
// The optional 4th token is the administrative distance (1–255); a route
// with a higher AD than another route to the same prefix is a floating
// static — installed only when the lower-AD route is gone.
function parseStaticRoute(tokens: string[]): { route: StaticRoute } | { error: number } {
    if (tokens.length < 3) {
        return { error: tokens.length };
    }
    if (!isIp(tokens[0])) {
        return { error: 0 };
    }
    if (!isIp(tokens[1])) {
        return { error: 1 };
    }
    // Real IOS rejects a mask that is not all 1s followed by all 0s.
    if (!isContiguousMask(tokens[1])) {
        return { error: 1 };
    }
    if (!isIp(tokens[2])) {
        return { error: 2 };
    }
    if (tokens.length > 4) {
        return { error: 4 };
    }
    if (tokens.length === 4) {
        const ad = Number(tokens[3]);
        if (!Number.isInteger(ad) || ad < 1 || ad > 255) {
            return { error: 3 };
        }
        return { route: { network: tokens[0], mask: tokens[1], nextHop: tokens[2], ad } };
    }
    return { route: { network: tokens[0], mask: tokens[1], nextHop: tokens[2] } };
}

// Parse `ip dhcp excluded-address <first> [<last>]` (tokens after the
// command words). One address excludes just that address.
function parseDhcpExcluded(tokens: string[]): DhcpExcludedRange | { error: number } {
    if (tokens.length < 1) {
        return { error: tokens.length };
    }
    if (!isIp(tokens[0])) {
        return { error: 0 };
    }
    if (tokens.length === 1) {
        return { first: tokens[0], last: tokens[0] };
    }
    if (!isIp(tokens[1])) {
        return { error: 1 };
    }
    if (tokens.length > 2) {
        return { error: 2 };
    }
    if (ipToInt(tokens[0]) > ipToInt(tokens[1])) {
        return { error: 0 };
    }
    return { first: tokens[0], last: tokens[1] };
}

// Parse `ipv6 route <prefix>/<len> <next-hop>` (tokens after `ipv6 route`).
function parseIpv6Route(tokens: string[]): { route: Ipv6StaticRoute } | { error: number } {
    if (tokens.length < 2) {
        return { error: tokens.length };
    }
    const parsed = parseIpv6Prefix(tokens[0]);
    if (!parsed) {
        return { error: 0 };
    }
    const nextHop = normalizeIpv6(tokens[1]);
    if (!nextHop) {
        return { error: 1 };
    }
    if (tokens.length > 2) {
        return { error: 2 };
    }
    const network = ipv6NetworkOf(parsed.addr, parsed.prefix);
    if (!network) {
        return { error: 0 };
    }
    return { route: { prefix: network, prefixLen: parsed.prefix, nextHop } };
}

// Get or create an HSRP group on an interface (Lab 8).
function getOrCreateHsrp(st: RouterIfaceState, group: number): HsrpGroupState {
    if (!st.hsrp[group]) {
        st.hsrp[group] = {
            group,
            virtualIp: null,
            priority: 100,
            preempt: false,
            tracked: [],
            role: 'Init',
            activeId: null,
            stateChanges: 0,
            lastEffPri: 100,
            sawHigherPriorityStandby: false
        };
    }
    return st.hsrp[group];
}

// ---------- command tables ----------

export const ROUTER_COMMANDS: Def<RouterState>[] = [
    {
        modes: ['user', 'priv'],
        tokens: ['enable'],
        desc: 'Turn on privileged commands',
        run: (h) => {
            if (h.mode === 'priv') {
                return { out: [] };
            }
            if (h.dev.enableSecret || h.dev.enablePassword) {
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
        modes: ['user', 'priv', 'config', 'config-if', 'config-line', 'config-router', 'config-subif', 'config-dhcp'],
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
        modes: CONFIG_MODES,
        tokens: ['end'],
        desc: 'Exit to privileged EXEC mode',
        run: () => ({ out: [], mode: 'priv', ctx: freshCtx() })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['logout'],
        desc: 'Exit from the console',
        run: () => ({ out: ['Connection closed.'], closeSession: true })
    },
    {
        modes: CONFIG_MODES,
        tokens: ['do', { ph: 'text', name: 'rest' }],
        desc: 'Run an EXEC command from config mode',
        run: (h) => {
            const inner = execRouterCommand({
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
            // `enable password` is the weaker form, kept separate from the
            // secret: when both are set, only the secret unlocks `enable`
            // (Lab 12 step 1 proves this — Flackbox2 stops working once
            // the secret Flackbox1 exists).
            h.dev.enablePassword = h.args.pw;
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
    // --- device security (Lab 12) ---
    {
        modes: ['config'],
        tokens: ['username', { ph: 'word', name: 'name' }, 'secret', { ph: 'word', name: 'pw' }],
        desc: 'Create a local username with a secret',
        run: (h) => {
            h.dev.localUsers[h.args.name] = h.args.pw;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['aaa', 'new-model'],
        desc: 'Enable AAA authentication',
        run: (h) => {
            h.dev.aaaEnabled = true;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['aaa', 'authentication', 'login', 'default', 'local'],
        desc: 'Use the local database for login authentication',
        run: (h) => {
            h.dev.aaaAuthLoginDefault = 'local';
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ip', 'domain-name', { ph: 'word', name: 'name' }],
        desc: 'Set the domain name',
        run: (h) => {
            h.dev.domainName = h.args.name;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['crypto', 'key', 'generate', 'rsa', 'modulus', { ph: 'num', name: 'bits' }],
        desc: 'Generate an RSA key pair for SSH',
        run: (h) => {
            const bits = parseInt(h.args.bits, 10);
            if (bits < 360 || bits > 4096) {
                return invalidAt(h, 5);
            }
            if (!h.dev.domainName) {
                return { out: ['% Please define a domain-name first.'] };
            }
            h.dev.rsaKeyBits = bits;
            return {
                out: [
                    `The name for the keys will be: ${h.dev.hostname}.${h.dev.domainName}`,
                    `% The key modulus size is ${bits} bits`,
                    `% Generating ${bits} bit RSA keys, keys will be non-exportable...[OK]`
                ]
            };
        }
    },
    {
        modes: ['config'],
        tokens: ['ip', 'ssh', 'version', { ph: 'num', name: 'v' }],
        desc: 'Set the SSH version',
        run: (h) => {
            const v = parseInt(h.args.v, 10);
            if (v !== 1 && v !== 2) {
                return invalidAt(h, 3);
            }
            if (h.dev.rsaKeyBits === null) {
                return { out: ['% Please create RSA keys to enable SSH.'] };
            }
            h.dev.sshVersion = v;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['banner', 'login', { ph: 'text', name: 'text' }],
        desc: 'Set the login banner',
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
            h.dev.bannerLogin = t.slice(1, close).trim();
            return { out: [] };
        }
    },
    // --- device management (Lab 13) ---
    {
        modes: ['config'],
        tokens: ['clock', 'timezone', { ph: 'text', name: 'rest' }],
        desc: 'Set the time zone',
        run: (h) => {
            const tokens = h.args.rest.trim().split(/\s+/);
            if (tokens.length < 2) {
                return invalidAt(h, tokens.length + 1);
            }
            const offset = Number(tokens[1]);
            if (!Number.isInteger(offset) || offset < -12 || offset > 14) {
                return invalidAt(h, 3);
            }
            h.dev.clockTimezone = { name: tokens[0], offset };
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ntp', 'server', { ph: 'word', name: 'ip' }],
        desc: 'Set an NTP server',
        run: (h) => {
            if (!isIp(h.args.ip)) {
                return invalidAt(h, 2);
            }
            if (!h.dev.ntpServers.includes(h.args.ip)) {
                h.dev.ntpServers.push(h.args.ip);
            }
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['snmp-server', 'community', { ph: 'word', name: 'name' }, { ph: 'word', name: 'access' }],
        desc: 'Set an SNMP community string',
        run: (h) => {
            const access = h.args.access.toLowerCase();
            if (access !== 'ro' && access !== 'rw') {
                return invalidAt(h, 3);
            }
            const existing = h.dev.snmpCommunities.find((c) => c.name === h.args.name);
            if (existing) {
                existing.access = access;
            } else {
                h.dev.snmpCommunities.push({ name: h.args.name, access });
            }
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['logging', { ph: 'word', name: 'ip' }],
        desc: 'Send syslog messages to a host',
        run: (h) => {
            if (!isIp(h.args.ip)) {
                return invalidAt(h, 1);
            }
            h.dev.loggingHost = h.args.ip;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['logging', 'trap', { ph: 'word', name: 'level' }],
        desc: 'Set the syslog trap level',
        run: (h) => {
            const levels: Record<string, string> = {
                '0': 'emergencies',
                '1': 'alerts',
                '2': 'critical',
                '3': 'errors',
                '4': 'warnings',
                '5': 'notifications',
                '6': 'informational',
                '7': 'debugging',
                emergencies: 'emergencies',
                alerts: 'alerts',
                critical: 'critical',
                errors: 'errors',
                warnings: 'warnings',
                notifications: 'notifications',
                informational: 'informational',
                debugging: 'debugging'
            };
            const level = levels[h.args.level.toLowerCase()];
            if (!level) {
                return invalidAt(h, 2);
            }
            h.dev.loggingTrap = level;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['config-register', { ph: 'word', name: 'value' }],
        desc: 'Set the configuration register',
        run: (h) => {
            if (!/^0x[0-9a-fA-F]{4}$/.test(h.args.value)) {
                return invalidAt(h, 1);
            }
            h.dev.configRegister = h.args.value.toLowerCase();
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
        // Lab 18 (Pack 12): `ip name-server` — the DNS server this router
        // queries. Repeatable; the first server is the one used.
        modes: ['config'],
        tokens: ['ip', 'name-server', { ph: 'ip', name: 'ip' }],
        desc: 'Set a DNS server',
        run: (h) => {
            if (!h.dev.nameServers.includes(h.args.ip)) {
                h.dev.nameServers.push(h.args.ip);
            }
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
        tokens: ['line', 'console', '0'],
        desc: 'Configure the console line',
        run: () => ({ out: [], mode: 'config-line', ctx: { ...freshCtx(), line: 'console' } })
    },
    {
        modes: ['config'],
        tokens: ['line', 'vty', '0', { ph: 'num', name: 'end' }],
        desc: 'Configure VTY lines',
        run: (h) => {
            const n = parseInt(h.args.end, 10);
            if (n < 0 || n > 15) {
                return invalidAt(h, 3);
            }
            h.dev.vtyEnd = n;
            return { out: [], mode: 'config-line', ctx: { ...freshCtx(), line: 'vty' } };
        }
    },
    {
        // Real IOS accepts `interface` from config-if too (it moves to the
        // new interface); the static Lab 2/3 steps rely on that. Subinterfaces
        // (`interface g0/0.10`) enter config-subif mode (Lab 4).
        modes: ['config', 'config-if', 'config-subif'],
        tokens: ['interface', { ph: 'word', name: 'iface' }],
        desc: 'Configure an interface',
        run: (h) => {
            const sub = parseRouterSubif(h.args.iface);
            if (sub) {
                if (!h.dev.interfaces[sub.parent]) {
                    return {
                        out: [`% Interface ${h.args.iface} does not exist on this router (${Object.keys(h.dev.interfaces).join(', ')}).`]
                    };
                }
                if (!h.dev.subifs[sub.key]) {
                    h.dev.subifs[sub.key] = {
                        parent: sub.parent,
                        vlan: null,
                        ip: null,
                        mask: null,
                        shutdown: false,
                        description: null
                    };
                }
                return { out: [], mode: 'config-subif', ctx: { ...freshCtx(), subif: sub.key } };
            }
            const n = normalizeRouterIface(h.args.iface);
            if (!n || !h.dev.interfaces[n]) {
                return {
                    out: [`% Interface ${h.args.iface} does not exist on this router (${Object.keys(h.dev.interfaces).join(', ')}).`]
                };
            }
            return { out: [], mode: 'config-if', ctx: { ...freshCtx(), ifaces: [n] } };
        }
    },
    {
        modes: ['config'],
        tokens: ['router', 'ospf', { ph: 'num', name: 'id' }],
        desc: 'Start an OSPF process',
        run: (h) => {
            const id = parseInt(h.args.id, 10);
            if (!h.dev.ospf || h.dev.ospf.processId !== id) {
                h.dev.ospf = { processId: id, routerId: null, networks: [], passive: [], referenceBandwidth: null };
            }
            return { out: [], mode: 'config-router', ctx: { ...freshCtx(), ospf: id } };
        }
    },
    {
        modes: ['config'],
        tokens: ['router', 'rip'],
        desc: 'Start a RIP process',
        run: (h) => {
            if (!h.dev.rip) {
                h.dev.rip = { version: 1, autoSummary: true, networks: [], passive: [], defaultOriginate: false };
            }
            return { out: [], mode: 'config-router', ctx: { ...freshCtx(), rip: true } };
        }
    },
    {
        modes: ['config'],
        tokens: ['router', 'eigrp', { ph: 'num', name: 'as' }],
        desc: 'Start an EIGRP process',
        run: (h) => {
            const as = parseInt(h.args.as, 10);
            if (!h.dev.eigrp || h.dev.eigrp.as !== as) {
                h.dev.eigrp = { as, networks: [], passive: [] };
            }
            return { out: [], mode: 'config-router', ctx: { ...freshCtx(), eigrp: as } };
        }
    },
    {
        modes: ['config'],
        tokens: ['access-list', { ph: 'text', name: 'rest' }],
        desc: 'Add an access-list entry',
        run: (h) => {
            const tokens = h.args.rest.trim().split(/\s+/);
            const parsed = parseAclEntry(tokens);
            if ('error' in parsed) {
                return invalidAt(h, parsed.error + 1);
            }
            const type = (parsed.num >= 1 && parsed.num <= 99) || (parsed.num >= 1300 && parsed.num <= 1999) ? 'standard' : 'extended';
            if (!h.dev.acls[parsed.num]) {
                h.dev.acls[parsed.num] = { num: parsed.num, type, entries: [] };
            }
            const acl = h.dev.acls[parsed.num];
            parsed.entry.seq = nextAclSeq(acl);
            acl.entries.push(parsed.entry);
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ip', 'route', { ph: 'text', name: 'rest' }],
        desc: 'Add a static route',
        run: (h) => {
            const tokens = h.args.rest.trim().split(/\s+/);
            const parsed = parseStaticRoute(tokens);
            if ('error' in parsed) {
                return invalidAt(h, parsed.error + 2);
            }
            h.dev.staticRoutes.push(parsed.route);
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ip', 'nat', 'inside', 'source', { ph: 'text', name: 'rest' }],
        desc: 'Configure NAT',
        run: (h) => {
            const tokens = h.args.rest.trim().split(/\s+/);
            const parsed = parseNatRule(tokens);
            if ('error' in parsed) {
                return invalidAt(h, parsed.error + 4);
            }
            const rule = parsed.rule;
            // The interface a NAT rule names must exist on this router.
            const namedIf = rule.kind === 'pat' ? rule.iface : rule.kind === 'static-tcp' ? rule.outsideIf : null;
            if (namedIf && !h.dev.interfaces[namedIf] && !isIp(namedIf)) {
                return { out: [`% Interface ${namedIf} does not exist on this router (Lo0, G0/0, G0/1).`] };
            }
            if (rule.kind === 'static-tcp' && !h.dev.interfaces[rule.outsideIf]) {
                // `static tcp ... <outside-ip> <port>`: map the outside IP to
                // the interface that owns it.
                const owner = Object.entries(h.dev.interfaces).find(([, st]) => st.ip === rule.outsideIf);
                if (!owner) {
                    return { out: [`% Outside address ${rule.outsideIf} is not configured on this router.`] };
                }
                rule.outsideIf = owner[0];
            }
            h.dev.natRules.push(rule);
            syncStaticTranslations(h.dev);
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ip', 'dhcp', 'excluded-address', { ph: 'text', name: 'rest' }],
        desc: 'Exclude addresses from DHCP pools',
        run: (h) => {
            const tokens = h.args.rest.trim().split(/\s+/);
            const parsed = parseDhcpExcluded(tokens);
            if ('error' in parsed) {
                return invalidAt(h, parsed.error + 3);
            }
            if (
                !h.dev.dhcpExcluded.some(
                    (r) => r.first === parsed.first && r.last === parsed.last
                )
            ) {
                h.dev.dhcpExcluded.push(parsed);
            }
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ip', 'dhcp', 'pool', { ph: 'word', name: 'name' }],
        desc: 'Configure a DHCP pool',
        run: (h) => {
            const name = h.args.name;
            if (!h.dev.dhcpPools[name]) {
                h.dev.dhcpPools[name] = {
                    name,
                    network: null,
                    mask: null,
                    defaultRouter: null,
                    dnsServers: [],
                    leaseDays: null,
                    leaseHours: null,
                    leaseMinutes: null,
                    bindings: []
                };
            }
            return { out: [], mode: 'config-dhcp', ctx: { ...freshCtx(), dhcpPool: name } };
        }
    },
    {
        modes: ['config'],
        tokens: ['ipv6', 'unicast-routing'],
        desc: 'Enable IPv6 unicast routing (forwarding)',
        run: (h) => {
            h.dev.ipv6UnicastRouting = true;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ipv6', 'route', { ph: 'text', name: 'rest' }],
        desc: 'Add an IPv6 static route',
        run: (h) => {
            const tokens = h.args.rest.trim().split(/\s+/);
            const parsed = parseIpv6Route(tokens);
            if ('error' in parsed) {
                return invalidAt(h, parsed.error + 2);
            }
            const i = h.dev.ipv6Routes.findIndex(
                (r) => r.prefix === parsed.route.prefix && r.prefixLen === parsed.route.prefixLen
            );
            if (i >= 0) {
                h.dev.ipv6Routes[i] = parsed.route;
            } else {
                h.dev.ipv6Routes.push(parsed.route);
            }
            return { out: [] };
        }
    },
    // --- config-dhcp (Lab 7) ---
    {
        modes: ['config-dhcp'],
        tokens: ['network', { ph: 'ip', name: 'net' }, { ph: 'ip', name: 'mask' }],
        desc: 'Set the pool network',
        run: (h) => {
            const pool = h.dev.dhcpPools[h.ctx.dhcpPool ?? ''];
            if (!pool) {
                return invalidAt(h, 0);
            }
            pool.network = networkOf(h.args.net, h.args.mask);
            pool.mask = h.args.mask;
            return { out: [] };
        }
    },
    {
        modes: ['config-dhcp'],
        tokens: ['default-router', { ph: 'ip', name: 'ip' }],
        desc: 'Set the default gateway handed out by this pool',
        run: (h) => {
            const pool = h.dev.dhcpPools[h.ctx.dhcpPool ?? ''];
            if (!pool) {
                return invalidAt(h, 0);
            }
            pool.defaultRouter = h.args.ip;
            return { out: [] };
        }
    },
    {
        modes: ['config-dhcp'],
        tokens: ['dns-server', { ph: 'ip', name: 'ip' }],
        desc: 'Set the DNS server handed out by this pool',
        run: (h) => {
            const pool = h.dev.dhcpPools[h.ctx.dhcpPool ?? ''];
            if (!pool) {
                return invalidAt(h, 0);
            }
            if (!pool.dnsServers.includes(h.args.ip)) {
                pool.dnsServers.push(h.args.ip);
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-dhcp'],
        tokens: ['lease', { ph: 'num', name: 'days' }],
        desc: 'Set the lease time in days',
        run: (h) => {
            const pool = h.dev.dhcpPools[h.ctx.dhcpPool ?? ''];
            if (!pool) {
                return invalidAt(h, 0);
            }
            const d = parseInt(h.args.days, 10);
            if (d < 0 || d > 365) {
                return invalidAt(h, 1);
            }
            pool.leaseDays = d;
            pool.leaseHours = 0;
            pool.leaseMinutes = null;
            return { out: [] };
        }
    },
    {
        modes: ['config-dhcp'],
        tokens: ['lease', { ph: 'num', name: 'days' }, { ph: 'num', name: 'hours' }],
        desc: 'Set the lease time in days and hours',
        run: (h) => {
            const pool = h.dev.dhcpPools[h.ctx.dhcpPool ?? ''];
            if (!pool) {
                return invalidAt(h, 0);
            }
            const d = parseInt(h.args.days, 10);
            const hh = parseInt(h.args.hours, 10);
            if (d < 0 || d > 365 || hh < 0 || hh > 23) {
                return invalidAt(h, d < 0 || d > 365 ? 1 : 2);
            }
            pool.leaseDays = d;
            pool.leaseHours = hh;
            pool.leaseMinutes = null;
            return { out: [] };
        }
    },
    {
        modes: ['config-dhcp'],
        tokens: ['lease', { ph: 'num', name: 'days' }, { ph: 'num', name: 'hours' }, { ph: 'num', name: 'mins' }],
        desc: 'Set the lease time in days, hours and minutes',
        run: (h) => {
            const pool = h.dev.dhcpPools[h.ctx.dhcpPool ?? ''];
            if (!pool) {
                return invalidAt(h, 0);
            }
            const d = parseInt(h.args.days, 10);
            const hh = parseInt(h.args.hours, 10);
            const mm = parseInt(h.args.mins, 10);
            if (d < 0 || d > 365 || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
                return invalidAt(h, d < 0 || d > 365 ? 1 : hh < 0 || hh > 23 ? 2 : 3);
            }
            pool.leaseDays = d;
            pool.leaseHours = hh;
            pool.leaseMinutes = mm;
            return { out: [] };
        }
    },
    // --- config-if (router) ---
    {
        modes: ['config-if'],
        tokens: ['ip', 'address', { ph: 'ip', name: 'ip' }, { ph: 'ip', name: 'mask' }],
        desc: 'Set the interface IP address',
        run: (h) => {
            const name = h.ctx.ifaces[0];
            const st = h.dev.interfaces[name];
            st.ip = h.args.ip;
            st.mask = h.args.mask;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['shutdown'],
        desc: 'Shut down the interface',
        run: (h) => {
            const name = h.ctx.ifaces[0];
            const st = h.dev.interfaces[name];
            if (st.shutdown) {
                return { out: [] };
            }
            st.shutdown = true;
            const msg = `%LINK-5-CHANGED: Interface ${displayRouterIface(name)}, changed state to administratively down`;
            recordLinkChange(h.dev, msg);
            return { out: [msg] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['description', { ph: 'text', name: 'text' }],
        desc: 'Set the interface description',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].description = h.args.text.trim();
            return { out: [] };
        }
    },
    {
        // Lab 17 (Pack 14): manual speed/duplex. 10/100/1000 are the
        // valid values; anything else is rejected like real IOS.
        modes: ['config-if'],
        tokens: ['speed', { ph: 'num', name: 'rate' }],
        desc: 'Set the interface speed',
        run: (h) => {
            const rate = parseInt(h.args.rate, 10);
            if (rate !== 10 && rate !== 100 && rate !== 1000) {
                return { out: [`% Speed ${rate} is not available on this interface.`] };
            }
            h.dev.interfaces[h.ctx.ifaces[0]].speed = rate;
            return { out: [] };
        }
    },
    {
        // Lab 17 (Pack 14): manual duplex. `duplex auto` is not a real
        // IOS form — use `no duplex` to return to negotiation.
        modes: ['config-if'],
        tokens: ['duplex', { ph: 'word', name: 'mode' }],
        desc: 'Set the interface duplex mode',
        run: (h) => {
            const mode = h.args.mode.toLowerCase();
            if (mode !== 'full' && mode !== 'half') {
                return { out: invalidLines(h.prompt, h.raw, 1) };
            }
            h.dev.interfaces[h.ctx.ifaces[0]].duplex = mode;
            return { out: [] };
        }
    },
    {
        // Lab 17 (Pack 14): per-interface CDP.
        modes: ['config-if'],
        tokens: ['cdp', 'enable'],
        desc: 'Enable CDP on this interface',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].cdpEnable = true;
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
        modes: ['config-if'],
        tokens: ['ip', 'nat', 'inside'],
        desc: 'Mark this interface as NAT inside',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].natInside = true;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ip', 'nat', 'outside'],
        desc: 'Mark this interface as NAT outside',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].natOutside = true;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ip', 'access-group', { ph: 'num', name: 'num' }, 'in'],
        desc: 'Apply an ACL inbound on this interface',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].accessGroupIn = parseInt(h.args.num, 10);
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ip', 'access-group', { ph: 'num', name: 'num' }, 'out'],
        desc: 'Apply an ACL outbound on this interface',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].accessGroupOut = parseInt(h.args.num, 10);
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ip', 'ospf', 'priority', { ph: 'num', name: 'n' }],
        desc: 'Set the OSPF priority (0 = never DR/BDR)',
        run: (h) => {
            const n = parseInt(h.args.n, 10);
            if (n < 0 || n > 255) {
                return invalidAt(h, 3);
            }
            h.dev.interfaces[h.ctx.ifaces[0]].ospfPriority = n;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ip', 'ospf', 'cost', { ph: 'num', name: 'n' }],
        desc: 'Set the OSPF cost for this interface',
        run: (h) => {
            const n = parseInt(h.args.n, 10);
            if (n < 1 || n > 65535) {
                return invalidAt(h, 3);
            }
            h.dev.interfaces[h.ctx.ifaces[0]].ospfCost = n;
            return { out: [] };
        }
    },
    // --- DHCP client + relay (Lab 7) ---
    {
        modes: ['config-if'],
        tokens: ['ip', 'address', 'dhcp'],
        desc: 'Get this interface address from a DHCP server',
        run: (h) => {
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            st.dhcpClient = true;
            st.ip = DHCP_CLIENT_IP;
            st.mask = DHCP_CLIENT_MASK;
            st.dhcpServer = DHCP_CLIENT_SERVER;
            st.dhcpGateway = DHCP_CLIENT_SERVER;
            return {
                out: [
                    `%DHCP-6-ADDRESS_ASSIGN: Interface ${displayRouterIface(h.ctx.ifaces[0])} assigned DHCP address ${DHCP_CLIENT_IP}, mask ${DHCP_CLIENT_MASK}, hostname ${h.dev.hostname}`
                ]
            };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ip', 'helper-address', { ph: 'ip', name: 'ip' }],
        desc: 'Relay DHCP broadcasts to a server (DHCP relay)',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].helperAddress = h.args.ip;
            return { out: [] };
        }
    },
    // --- HSRP (Lab 8) ---
    {
        modes: ['config-if'],
        tokens: ['standby', { ph: 'num', name: 'group' }, 'ip', { ph: 'ip', name: 'ip' }],
        desc: 'Set the HSRP virtual IP for a group',
        run: (h) => {
            const g = parseInt(h.args.group, 10);
            if (g < 0 || g > 255) {
                return invalidAt(h, 1);
            }
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            const grp = getOrCreateHsrp(st, g);
            grp.virtualIp = h.args.ip;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['standby', 'ip', { ph: 'ip', name: 'ip' }],
        desc: 'Set the HSRP virtual IP for group 0',
        run: (h) => {
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            const grp = getOrCreateHsrp(st, 0);
            grp.virtualIp = h.args.ip;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['standby', { ph: 'num', name: 'group' }, 'priority', { ph: 'num', name: 'n' }],
        desc: 'Set the HSRP priority (default 100)',
        run: (h) => {
            const g = parseInt(h.args.group, 10);
            const n = parseInt(h.args.n, 10);
            if (g < 0 || g > 255 || n < 0 || n > 255) {
                return invalidAt(h, g < 0 || g > 255 ? 1 : 3);
            }
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            getOrCreateHsrp(st, g).priority = n;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['standby', { ph: 'num', name: 'group' }, 'preempt'],
        desc: 'Allow this router to preempt a lower-priority active router',
        run: (h) => {
            const g = parseInt(h.args.group, 10);
            if (g < 0 || g > 255) {
                return invalidAt(h, 1);
            }
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            getOrCreateHsrp(st, g).preempt = true;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['standby', { ph: 'num', name: 'group' }, 'track', { ph: 'word', name: 'iface' }],
        desc: 'Track an interface (priority drops 10 when it goes down)',
        run: (h) => {
            const g = parseInt(h.args.group, 10);
            if (g < 0 || g > 255) {
                return invalidAt(h, 1);
            }
            const n = normalizeRouterIface(h.args.iface);
            if (!n || !h.dev.interfaces[n]) {
                return invalidAt(h, 3);
            }
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            const grp = getOrCreateHsrp(st, g);
            if (!grp.tracked.some((t) => t.iface === n)) {
                grp.tracked.push({ iface: n, decrement: 10 });
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['standby', { ph: 'num', name: 'group' }, 'track', { ph: 'word', name: 'iface' }, { ph: 'num', name: 'dec' }],
        desc: 'Track an interface with a custom priority decrement',
        run: (h) => {
            const g = parseInt(h.args.group, 10);
            const dec = parseInt(h.args.dec, 10);
            if (g < 0 || g > 255 || dec < 1 || dec > 255) {
                return invalidAt(h, g < 0 || g > 255 ? 1 : 4);
            }
            const n = normalizeRouterIface(h.args.iface);
            if (!n || !h.dev.interfaces[n]) {
                return invalidAt(h, 3);
            }
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            const grp = getOrCreateHsrp(st, g);
            const existing = grp.tracked.find((t) => t.iface === n);
            if (existing) {
                existing.decrement = dec;
            } else {
                grp.tracked.push({ iface: n, decrement: dec });
            }
            return { out: [] };
        }
    },
    // --- IPv6 addressing (Lab 9) ---
    {
        modes: ['config-if'],
        tokens: ['ipv6', 'address', { ph: 'word', name: 'addr' }],
        desc: 'Set a global unicast IPv6 address (addr/prefix)',
        run: (h) => {
            const parsed = parseIpv6Prefix(h.args.addr);
            if (!parsed) {
                return invalidAt(h, 2);
            }
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            st.ipv6Addr = parsed.addr;
            st.ipv6Prefix = parsed.prefix;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ipv6', 'address', { ph: 'word', name: 'prefix' }, 'eui-64'],
        desc: 'Set an EUI-64 IPv6 address (prefix/64 + MAC-derived host part)',
        run: (h) => {
            const parsed = parseIpv6Prefix(h.args.prefix);
            if (!parsed) {
                return invalidAt(h, 2);
            }
            if (parsed.prefix !== 64) {
                return { out: ['% EUI-64 requires a /64 prefix'] };
            }
            const addr = eui64Address(parsed.addr, 64, h.dev.mac);
            if (!addr) {
                return invalidAt(h, 2);
            }
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            st.ipv6Addr = addr;
            st.ipv6Prefix = 64;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ipv6', 'address', { ph: 'word', name: 'addr' }, 'link-local'],
        desc: 'Set a manual link-local IPv6 address',
        run: (h) => {
            const addr = normalizeIpv6(h.args.addr);
            if (!addr || !addr.startsWith('FE80:')) {
                return invalidAt(h, 2);
            }
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            st.ipv6LinkLocal = addr;
            return { out: [] };
        }
    },
    // --- config-subif (router-on-a-stick, Lab 4) ---
    {
        modes: ['config-subif'],
        tokens: ['encapsulation', 'dot1q', { ph: 'num', name: 'vlan' }],
        desc: 'Set the 802.1Q VLAN for this subinterface',
        run: (h) => {
            const n = parseInt(h.args.vlan, 10);
            if (n < 1 || n > 4094) {
                return invalidAt(h, 2);
            }
            const s = h.dev.subifs[h.ctx.subif ?? ''];
            if (!s) {
                return invalidAt(h, 0);
            }
            s.vlan = n;
            return { out: [] };
        }
    },
    {
        modes: ['config-subif'],
        tokens: ['ip', 'address', { ph: 'ip', name: 'ip' }, { ph: 'ip', name: 'mask' }],
        desc: 'Set the subinterface IP address',
        run: (h) => {
            const s = h.dev.subifs[h.ctx.subif ?? ''];
            if (!s) {
                return invalidAt(h, 0);
            }
            s.ip = h.args.ip;
            s.mask = h.args.mask;
            return { out: [] };
        }
    },
    {
        modes: ['config-subif'],
        tokens: ['shutdown'],
        desc: 'Shut down the subinterface',
        run: (h) => {
            const s = h.dev.subifs[h.ctx.subif ?? ''];
            if (!s) {
                return invalidAt(h, 0);
            }
            s.shutdown = true;
            return { out: [] };
        }
    },
    {
        modes: ['config-subif'],
        tokens: ['description', { ph: 'text', name: 'text' }],
        desc: 'Set the subinterface description',
        run: (h) => {
            const s = h.dev.subifs[h.ctx.subif ?? ''];
            if (!s) {
                return invalidAt(h, 0);
            }
            s.description = h.args.text.trim();
            return { out: [] };
        }
    },
    // --- config-router ---
    {
        modes: ['config-router'],
        tokens: ['router-id', { ph: 'ip', name: 'ip' }],
        desc: 'Set the OSPF router ID',
        run: (h) => {
            if (h.dev.ospf) {
                h.dev.ospf.routerId = h.args.ip;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-router'],
        tokens: ['network', { ph: 'ip', name: 'net' }, { ph: 'ip', name: 'wild' }, 'area', { ph: 'num', name: 'area' }],
        desc: 'Advertise a network into OSPF',
        run: (h) => {
            if (!h.dev.ospf) {
                return { out: [] };
            }
            const area = parseInt(h.args.area, 10);
            if (h.dev.ospf.networks.some((n) => n.network === h.args.net && n.wildcard === h.args.wild && n.area === area)) {
                return { out: [] };
            }
            h.dev.ospf.networks.push({ network: h.args.net, wildcard: h.args.wild, area });
            return { out: [] };
        }
    },
    {
        modes: ['config-router'],
        tokens: ['passive-interface', { ph: 'word', name: 'iface' }],
        desc: 'Stop routing-protocol hellos on an interface (still advertises it)',
        run: (h) => {
            const n = normalizeRouterIface(h.args.iface);
            if (!n || !h.dev.interfaces[n]) {
                return invalidAt(h, 1);
            }
            const target = h.ctx.rip ? h.dev.rip : h.ctx.eigrp ? h.dev.eigrp : h.dev.ospf;
            if (target && !target.passive.includes(n)) {
                target.passive.push(n);
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-router'],
        tokens: ['auto-cost', 'reference-bandwidth', { ph: 'num', name: 'mbps' }],
        desc: 'Set the OSPF reference bandwidth in Mbps',
        run: (h) => {
            const n = parseInt(h.args.mbps, 10);
            if (n < 1 || n > 4294967) {
                return invalidAt(h, 2);
            }
            if (h.dev.ospf) {
                h.dev.ospf.referenceBandwidth = n;
            }
            return { out: [] };
        }
    },
    // --- config-router: RIP / EIGRP (Lab 11) ---
    {
        modes: ['config-router'],
        tokens: ['network', { ph: 'ip', name: 'net' }],
        desc: 'Advertise a classful network into RIP or EIGRP',
        run: (h) => {
            const target = h.ctx.rip ? h.dev.rip : h.ctx.eigrp ? h.dev.eigrp : null;
            if (!target) {
                return invalidAt(h, 0);
            }
            if (!target.networks.includes(h.args.net)) {
                target.networks.push(h.args.net);
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-router'],
        tokens: ['version', { ph: 'num', name: 'v' }],
        desc: 'Set the RIP version',
        run: (h) => {
            const v = parseInt(h.args.v, 10);
            if (!h.dev.rip || (v !== 1 && v !== 2)) {
                return invalidAt(h, v !== 1 && v !== 2 ? 1 : 0);
            }
            h.dev.rip.version = v as 1 | 2;
            return { out: [] };
        }
    },
    {
        modes: ['config-router'],
        tokens: ['auto-summary'],
        desc: 'Enable automatic network summarization',
        run: (h) => {
            if (!h.dev.rip) {
                return invalidAt(h, 0);
            }
            h.dev.rip.autoSummary = true;
            return { out: [] };
        }
    },
    {
        modes: ['config-router'],
        tokens: ['default-information', 'originate'],
        desc: 'Originate a default route into RIP',
        run: (h) => {
            if (!h.dev.rip) {
                return invalidAt(h, 0);
            }
            h.dev.rip.defaultOriginate = true;
            return { out: [] };
        }
    },
    // --- config-line ---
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
        desc: 'Require a password on this line',
        run: (h) => {
            // Real IOS accepts `login` with no password set, but warns
            // that login is disabled on the line until one is set (Lab 12
            // step 6 hits this: `login` comes before `password`).
            const hasPassword = h.ctx.line === 'console' ? !!h.dev.consolePassword : !!h.dev.vtyPassword;
            if (h.ctx.line === 'console') {
                h.dev.consoleLogin = true;
            } else {
                h.dev.vtyLogin = true;
            }
            if (!hasPassword) {
                // The first line of the range is 0 for both the console
                // and the VTY 0–15 range used in this lab.
                return { out: [`% Login disabled on line 0, until 'password' is set`] };
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['login', 'local'],
        desc: 'Use the local username database on this line',
        run: (h) => {
            if (h.ctx.line === 'console') {
                h.dev.consoleLoginLocal = true;
            } else {
                h.dev.vtyLoginLocal = true;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['exec-timeout', { ph: 'num', name: 'mins' }],
        desc: 'Set the idle timeout for this line (minutes)',
        run: (h) => {
            const mins = parseInt(h.args.mins, 10);
            if (mins < 0 || mins > 35791) {
                return invalidAt(h, 1);
            }
            if (h.ctx.line === 'console') {
                h.dev.consoleExecTimeout = mins;
            } else {
                h.dev.vtyExecTimeout = mins;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['exec-timeout', { ph: 'num', name: 'mins' }, { ph: 'num', name: 'secs' }],
        desc: 'Set the idle timeout for this line (minutes, seconds)',
        run: (h) => {
            const mins = parseInt(h.args.mins, 10);
            const secs = parseInt(h.args.secs, 10);
            if (mins < 0 || mins > 35791 || secs < 0 || secs > 59) {
                return invalidAt(h, 1);
            }
            if (h.ctx.line === 'console') {
                h.dev.consoleExecTimeout = mins;
            } else {
                h.dev.vtyExecTimeout = mins;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['transport', 'input', 'ssh'],
        desc: 'Allow SSH only on this line',
        run: (h) => {
            if (h.ctx.line !== 'vty') {
                return { out: ['% Transport input is only valid on VTY lines.'] };
            }
            h.dev.vtyTransport = 'ssh';
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['transport', 'input', 'telnet'],
        desc: 'Allow Telnet only on this line',
        run: (h) => {
            if (h.ctx.line !== 'vty') {
                return { out: ['% Transport input is only valid on VTY lines.'] };
            }
            h.dev.vtyTransport = 'telnet';
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['transport', 'input', 'all'],
        desc: 'Allow all transports on this line',
        run: (h) => {
            if (h.ctx.line !== 'vty') {
                return { out: ['% Transport input is only valid on VTY lines.'] };
            }
            h.dev.vtyTransport = 'all';
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['transport', 'input', 'none'],
        desc: 'Allow no transports on this line',
        run: (h) => {
            if (h.ctx.line !== 'vty') {
                return { out: ['% Transport input is only valid on VTY lines.'] };
            }
            h.dev.vtyTransport = 'none';
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['access-class', { ph: 'num', name: 'num' }, 'in'],
        desc: 'Apply an ACL to incoming VTY sessions',
        run: (h) => {
            if (h.ctx.line !== 'vty') {
                return { out: ['% access-class is only valid on VTY lines.'] };
            }
            h.dev.vtyAccessClass = parseInt(h.args.num, 10);
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['access-class', { ph: 'num', name: 'num' }, 'out'],
        desc: 'Apply an ACL to outgoing VTY sessions',
        run: (h) => {
            if (h.ctx.line !== 'vty') {
                return { out: ['% access-class is only valid on VTY lines.'] };
            }
            h.dev.vtyAccessClass = parseInt(h.args.num, 10);
            return { out: [] };
        }
    },
    // --- privileged EXEC ---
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
    // --- config backup / restore (Lab 13) ---
    // The TFTP server is simulated: its address comes from the lab
    // topology (tftpServerIp, set by the lab's fresh function), the file
    // lands in the sim's tftpFiles store, and no real network is used.
    // The transfer dialogue is printed as if the prompts were answered
    // with the lab's server and filenames — the sim has no interactive
    // prompt step, so the defaults are the lab's documented values.
    {
        modes: ['priv'],
        tokens: ['copy', 'running-config', 'flash'],
        desc: 'Back up the running config to flash',
        run: (h) => {
            const bytes = runningConfigBytes(h.dev);
            const existing = h.dev.flashFiles.find((f) => f.name === 'Backup-1');
            if (existing) {
                existing.size = bytes;
            } else {
                h.dev.flashFiles.push({ name: 'Backup-1', size: bytes });
            }
            return {
                out: [
                    'Destination filename [running-config]? Backup-1',
                    '!!',
                    `[OK - ${bytes} bytes]`,
                    '',
                    `${bytes} bytes copied in 0.008 secs (184125 bytes/sec)`
                ]
            };
        }
    },
    {
        modes: ['priv'],
        tokens: ['copy', 'running-config', 'tftp'],
        desc: 'Back up the running config to the TFTP server',
        run: (h) => {
            const server = h.dev.tftpServerIp;
            if (!server) {
                return { out: ['%Error: no TFTP server is configured for this lab.'] };
            }
            if (!tftpServerReachable(h.dev, server)) {
                return { out: [`%Error opening tftp://${server}/Backup-2 (Timed out)`] };
            }
            const bytes = runningConfigBytes(h.dev);
            h.dev.tftpFiles['Backup-2'] = renderRouterRunningConfig(h.dev).join('\n');
            return {
                out: [
                    `Address or name of remote host []? ${server}`,
                    'Destination filename [running-config]? Backup-2',
                    '!!',
                    `[OK - ${bytes} bytes]`,
                    '',
                    `${bytes} bytes copied in 0.008 secs (184125 bytes/sec)`
                ]
            };
        }
    },
    {
        modes: ['priv'],
        tokens: ['copy', 'startup-config', 'tftp'],
        desc: 'Back up the startup config to the TFTP server',
        run: (h) => {
            const server = h.dev.tftpServerIp;
            if (!server) {
                return { out: ['%Error: no TFTP server is configured for this lab.'] };
            }
            if (!h.dev.startupSaved) {
                return { out: ['%Error: startup configuration has not been saved yet.'] };
            }
            if (!tftpServerReachable(h.dev, server)) {
                return { out: [`%Error opening tftp://${server}/Backup-2 (Timed out)`] };
            }
            const bytes = runningConfigBytes(h.dev);
            h.dev.tftpFiles['Backup-2'] = renderRouterRunningConfig(h.dev).join('\n');
            return {
                out: [
                    `Address or name of remote host []? ${server}`,
                    'Destination filename [startup-config]? Backup-2',
                    '!!',
                    `[OK - ${bytes} bytes]`,
                    '',
                    `${bytes} bytes copied in 0.008 secs (184125 bytes/sec)`
                ]
            };
        }
    },
    {
        modes: ['priv'],
        tokens: ['copy', 'flash', 'tftp'],
        desc: 'Back up the IOS image to the TFTP server',
        run: (h) => {
            const server = h.dev.tftpServerIp;
            if (!server) {
                return { out: ['%Error: no TFTP server is configured for this lab.'] };
            }
            if (!tftpServerReachable(h.dev, server)) {
                return { out: [`%Error opening tftp://${server}/c2900-universalk9-mz.SPA.151-4.M4.bin (Timed out)`] };
            }
            const image = h.dev.flashFiles.find((f) => f.name.endsWith('.bin'));
            if (!image) {
                return { out: ['%Error: no IOS image found in flash.'] };
            }
            h.dev.tftpFiles[image.name] = '[IOS image — contents not modeled by the simulator]';
            return {
                out: [
                    `Source filename []? ${image.name}`,
                    `Address or name of remote host []? ${server}`,
                    `Destination filename [${image.name}]? `,
                    '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!',
                    `[OK - ${image.size} bytes]`,
                    '',
                    `${image.size} bytes copied in 12.008 secs (2795000 bytes/sec)`
                ]
            };
        }
    },
    {
        modes: ['priv'],
        tokens: ['copy', 'tftp', 'running-config'],
        desc: 'Restore the running config from the TFTP server',
        run: (h) => {
            const server = h.dev.tftpServerIp;
            if (!server) {
                return { out: ['%Error: no TFTP server is configured for this lab.'] };
            }
            if (!tftpServerReachable(h.dev, server)) {
                return { out: [`%Error opening tftp://${server}/Backup-2 (Timed out)`] };
            }
            const saved = h.dev.tftpFiles['Backup-2'];
            if (!saved) {
                return { out: [`%Error opening tftp://${server}/Backup-2 (No such file or directory)`] };
            }
            // The sim records the restore; it does not roll the running
            // config back, because it keeps no history of past configs.
            // (The lab's evaluator checks the restore happened, not a
            // config diff.)
            h.dev.tftpRestored = true;
            const bytes = saved.length;
            return {
                out: [
                    `Address or name of remote host []? ${server}`,
                    'Source filename []? Backup-2',
                    'Destination filename [running-config]? ',
                    '!!',
                    `[OK - ${bytes} bytes]`,
                    '',
                    `${bytes} bytes copied in 0.008 secs (184125 bytes/sec)`
                ]
            };
        }
    },
    {
        modes: ['priv'],
        tokens: ['write', 'erase'],
        desc: 'Erase the startup configuration',
        run: (h) => {
            // Real IOS asks [confirm] and waits for Enter; the sim prints
            // the dialogue with the confirm answered. No reboot follows
            // (reload is honestly not simulated either).
            h.dev.startupSaved = false;
            return {
                out: [
                    'Erasing the nvram filesystem will remove all configuration files! Continue? [confirm]',
                    '[OK]',
                    'Erase of nvram: complete'
                ]
            };
        }
    },
    {
        modes: ['priv'],
        tokens: ['reload'],
        desc: 'Reload the router',
        run: () => ({
            out: ['This simulator does not reboot. Use "Reset lab" above the terminal to restore factory defaults.']
        })
    },
    {
        modes: ['priv'],
        tokens: ['clear', 'ip', 'nat', 'translation', '*'],
        desc: 'Clear all dynamic NAT translations',
        run: (h) => {
            h.dev.natTranslations = h.dev.natTranslations.filter((t) => t.isStatic);
            return { out: [] };
        }
    },
    // --- show commands ---
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'version'],
        desc: 'Show the software version',
        run: (h) => ({ out: renderRouterVersion(h.dev) })
    },
    {
        modes: ['priv'],
        tokens: ['show', 'running-config'],
        desc: 'Show the running configuration',
        run: (h) => ({ out: renderRouterRunningConfig(h.dev) })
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
            const full = renderRouterRunningConfig(h.dev);
            const body = full.slice(4);
            return { out: [`Using ${body.join('\n').length} bytes`, '!', ...body] };
        }
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'interface', 'brief'],
        desc: 'Show interface IP status',
        run: (h) => ({ out: renderRouterIpInterfaceBrief(h.dev, h.cross) })
    },
    {
        // Lab 17 (Pack 14): CDP neighbors, from the lab's fixed links.
        modes: ['user', 'priv'],
        tokens: ['show', 'cdp', 'neighbors'],
        desc: 'Show CDP neighbors',
        run: (h) => ({ out: renderRouterCdpNeighbors(h.dev, h.cross) })
    },
    {
        // Lab 18 (Pack 12): the ARP cache — only entries real simulated
        // traffic created, plus this router's own addresses. Records the
        // show in showHistory so Lab 18 step 4 can tell the cache was
        // actually examined (see evaluateLifeOfPacket).
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'arp'],
        desc: 'Show the ARP cache',
        run: (h) => {
            if (!h.dev.showHistory.includes('arp')) h.dev.showHistory.push('arp');
            return { out: renderArpTable(h.dev) };
        }
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'arp'],
        desc: 'Show the ARP cache',
        run: (h) => {
            if (!h.dev.showHistory.includes('arp')) h.dev.showHistory.push('arp');
            return { out: renderArpTable(h.dev) };
        }
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'interfaces'],
        desc: 'Show all interfaces',
        run: (h) => ({ out: renderRouterInterfaces(h.dev, h.cross) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'interfaces', { ph: 'word', name: 'iface' }],
        desc: 'Show one interface',
        run: (h) => {
            const sub = parseRouterSubif(h.args.iface);
            if (sub) {
                if (!h.dev.subifs[sub.key]) {
                    return { out: [`% Interface ${h.args.iface} does not exist on this router (${Object.keys(h.dev.interfaces).join(', ')}).`] };
                }
                return { out: renderRouterInterfaceDetail(h.dev, sub.key) };
            }
            const n = normalizeRouterIface(h.args.iface);
            if (!n || !h.dev.interfaces[n]) {
                return { out: [`% Interface ${h.args.iface} does not exist on this router (${Object.keys(h.dev.interfaces).join(', ')}).`] };
            }
            return { out: renderRouterInterfaceDetail(h.dev, n, h.cross) };
        }
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'route'],
        desc: 'Show the routing table',
        run: (h) => ({ out: renderIpRoute(h.dev, h.all) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'route', 'ospf'],
        desc: 'Show OSPF routes',
        run: (h) => ({ out: renderIpRouteOspf(h.dev, h.all) })
    },
    // --- show ip route static / rip / eigrp (Lab 10 / Lab 11) ---
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'route', 'static'],
        desc: 'Show static routes',
        run: (h) => ({ out: renderIpRouteStatic(h.dev, h.all) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'route', 'rip'],
        desc: 'Show RIP routes',
        run: (h) => ({ out: renderIpRouteRip(h.dev, h.all) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'route', 'eigrp'],
        desc: 'Show EIGRP routes',
        run: (h) => ({ out: renderIpRouteEigrp(h.dev, h.all) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'protocols'],
        desc: 'Show routing protocol information',
        run: (h) => ({ out: renderIpProtocols(h.dev, h.all) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'ospf', 'neighbor'],
        desc: 'Show OSPF neighbors',
        run: (h) => ({ out: renderOspfNeighbor(h.dev, h.all) })
    },
    // --- show ip rip database / show ip eigrp neighbors (Lab 11) ---
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'rip', 'database'],
        desc: 'Show the RIP database',
        run: (h) => ({ out: renderRipDatabase(h.dev, h.all) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'eigrp', 'neighbors'],
        desc: 'Show EIGRP neighbors',
        run: (h) => ({ out: renderEigrpNeighbors(h.dev, h.all) })
    },
    // --- show users / show ssh / show clock / show ntp / show snmp /
    // --- show logging / show flash (Lab 12 / Lab 13) ---
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'users'],
        desc: 'Show users connected to the router',
        run: (h) => ({ out: renderUsers(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ssh'],
        desc: 'Show SSH status',
        run: (h) => ({ out: renderSsh(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'ssh'],
        desc: 'Show SSH status',
        run: (h) => ({ out: renderSsh(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'clock'],
        desc: 'Show the system clock',
        run: (h) => ({ out: renderClock(h.dev, h.all) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ntp', 'status'],
        desc: 'Show NTP status',
        run: (h) => ({ out: renderNtpStatus(h.dev, h.all) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ntp', 'associations'],
        desc: 'Show NTP associations',
        run: (h) => ({ out: renderNtpAssociations(h.dev, h.all) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'snmp'],
        desc: 'Show SNMP status',
        run: (h) => ({ out: renderSnmp(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'logging'],
        desc: 'Show syslog status and logged messages',
        run: (h) => ({ out: renderLogging(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'flash'],
        desc: 'Show flash file system',
        run: (h) => ({ out: renderFlash(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'access-lists'],
        desc: 'Show all access lists',
        run: (h) => ({ out: renderAccessLists(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'access-lists', { ph: 'num', name: 'num' }],
        desc: 'Show one access list',
        run: (h) => {
            const n = parseInt(h.args.num, 10);
            if (!h.dev.acls[n]) {
                return { out: [`% Access list ${n} does not exist.`] };
            }
            return { out: renderAccessLists(h.dev, n) };
        }
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'nat', 'translations'],
        desc: 'Show NAT translations',
        run: (h) => ({ out: renderNatTranslations(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'nat', 'statistics'],
        desc: 'Show NAT statistics',
        run: (h) => ({ out: renderNatStatistics(h.dev) })
    },
    // --- show dhcp (Lab 7) ---
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'dhcp', 'lease'],
        desc: 'Show the DHCP client lease',
        run: (h) => ({ out: renderDhcpLease(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'dhcp', 'binding'],
        desc: 'Show DHCP bindings',
        run: (h) => ({ out: renderDhcpBinding(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'dhcp', 'pool'],
        desc: 'Show DHCP pools',
        run: (h) => ({ out: renderDhcpPool(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'dhcp', 'pool', { ph: 'word', name: 'name' }],
        desc: 'Show one DHCP pool',
        run: (h) => {
            if (!h.dev.dhcpPools[h.args.name]) {
                return { out: [`% DHCP pool ${h.args.name} does not exist.`] };
            }
            return { out: renderDhcpPool(h.dev, h.args.name) };
        }
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ip', 'dhcp', 'server', 'statistics'],
        desc: 'Show DHCP server statistics',
        run: (h) => ({ out: renderDhcpServerStatistics(h.dev) })
    },
    // --- show standby (Lab 8) ---
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'standby'],
        desc: 'Show HSRP status',
        run: (h) => ({ out: renderStandby(h.dev, h.all) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'standby', 'brief'],
        desc: 'Show a summary of HSRP status',
        run: (h) => ({ out: renderStandbyBrief(h.dev, h.all) })
    },
    // --- show ipv6 (Lab 9) ---
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ipv6', 'interface', 'brief'],
        desc: 'Show IPv6 interface status',
        run: (h) => ({ out: renderIpv6InterfaceBrief(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ipv6', 'route'],
        desc: 'Show the IPv6 routing table',
        run: (h) => ({ out: renderIpv6Route(h.dev) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ipv6', 'neighbors'],
        desc: 'Show IPv6 neighbors',
        run: (h) => ({ out: renderIpv6Neighbors(h.dev, h.all) })
    },
    {
        modes: ['user', 'priv'],
        tokens: ['show', 'ipv6', 'protocols'],
        desc: 'Show IPv6 routing protocol information',
        run: (h) => ({ out: renderIpv6Protocols(h.dev) })
    },
    // --- ping (router-originated; succeeds only when a route exists) ---
    // A successful ping also learns ARP along the forward and return
    // paths, so `show ip arp` shows what real traffic created (Lab 18).
    {
        modes: ['user', 'priv'],
        tokens: ['ping', { ph: 'ip', name: 'ip' }],
        desc: 'Send echo messages',
        run: (h) => {
            if (routerPingOk(h.dev, h.all, h.args.ip)) {
                learnArpForPing(h.all, h.dev.id, h.args.ip);
            }
            return { out: routerPing(h.dev, h.all, h.args.ip) };
        }
    },
    {
        modes: ['user', 'priv'],
        tokens: ['ping', { ph: 'ip6', name: 'ip6' }],
        desc: 'Send IPv6 echo messages',
        run: (h) => ({ out: routerPing6(h.dev, h.all, h.args.ip6) })
    },
    {
        // Lab 18 (Pack 12): ping by hostname. The name resolves through
        // the configured name-server against the lab's DNS records; with
        // no name-server, or an unknown name, IOS fails the lookup
        // honestly instead of pinging an address it never resolved.
        modes: ['user', 'priv'],
        tokens: ['ping', { ph: 'hostname', name: 'host' }],
        desc: 'Send echo messages to a hostname',
        run: (h) => {
            const name = h.args.host;
            if (!h.dev.domainLookup) {
                return { out: ['% Unrecognized host or address, or protocol not running'] };
            }
            const server = h.dev.nameServers[0] ?? '255.255.255.255';
            const ip = resolveHostname(h.dev, h.all, name);
            if (!ip) {
                return {
                    out: [
                        `Translating "${name}"...domain server (${server})`,
                        '% Unrecognized host or address, or protocol not running'
                    ]
                };
            }
            if (routerPingOk(h.dev, h.all, ip)) {
                learnArpForPing(h.all, h.dev.id, ip);
                // Record the name only once the ping to it succeeded.
                if (!h.dev.resolvedNames.includes(name.toUpperCase())) {
                    h.dev.resolvedNames.push(name.toUpperCase());
                }
            }
            return { out: [`Translating "${name}"...domain server (${server})`, ...routerPing(h.dev, h.all, ip)] };
        }
    }
];

export const ROUTER_NO_COMMANDS: Def<RouterState>[] = [
    {
        modes: ['config'],
        tokens: ['hostname'],
        desc: 'Reset the hostname',
        run: (h) => {
            h.dev.hostname = 'Router';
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
            h.dev.enablePassword = null;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['service', 'password-encryption'],
        desc: 'Disable password encryption',
        run: (h) => {
            h.dev.passwordEncryption = false;
            return { out: [] };
        }
    },
    // --- global removal (Lab 11 / Lab 12 / Lab 13) ---
    {
        modes: ['config'],
        tokens: ['aaa', 'new-model'],
        desc: 'Disable AAA authentication',
        run: (h) => {
            h.dev.aaaEnabled = false;
            h.dev.aaaAuthLoginDefault = null;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['router', 'rip'],
        desc: 'Remove the RIP process',
        run: (h) => {
            h.dev.rip = null;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['router', 'eigrp', { ph: 'num', name: 'as' }],
        desc: 'Remove the EIGRP process',
        run: (h) => {
            if (h.dev.eigrp && h.dev.eigrp.as === parseInt(h.args.as, 10)) {
                h.dev.eigrp = null;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['username', { ph: 'word', name: 'name' }],
        desc: 'Remove a local username',
        run: (h) => {
            delete h.dev.localUsers[h.args.name];
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ip', 'domain-name'],
        desc: 'Remove the domain name',
        run: (h) => {
            h.dev.domainName = null;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['banner', 'login'],
        desc: 'Remove the login banner',
        run: (h) => {
            h.dev.bannerLogin = null;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ntp', 'server', { ph: 'word', name: 'ip' }],
        desc: 'Remove an NTP server',
        run: (h) => {
            h.dev.ntpServers = h.dev.ntpServers.filter((s) => s !== h.args.ip);
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['snmp-server', 'community', { ph: 'word', name: 'name' }],
        desc: 'Remove an SNMP community string',
        run: (h) => {
            h.dev.snmpCommunities = h.dev.snmpCommunities.filter((c) => c.name !== h.args.name);
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['logging', { ph: 'word', name: 'ip' }],
        desc: 'Stop sending syslog to a host',
        run: (h) => {
            if (h.dev.loggingHost === h.args.ip) {
                h.dev.loggingHost = null;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['logging', 'trap'],
        desc: 'Reset the syslog trap level',
        run: (h) => {
            h.dev.loggingTrap = null;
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
        // Lab 18 (Pack 12): `no ip name-server` with an address removes
        // that server; bare `no ip name-server` removes them all.
        modes: ['config'],
        tokens: ['ip', 'name-server', { ph: 'ip', name: 'ip' }],
        desc: 'Remove a DNS server',
        run: (h) => {
            h.dev.nameServers = h.dev.nameServers.filter((s) => s !== h.args.ip);
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ip', 'name-server'],
        desc: 'Remove all DNS servers',
        run: (h) => {
            h.dev.nameServers = [];
            return { out: [] };
        }
    },
    {
        // Lab 17 (Pack 14) step 15: `no cdp run` on R1, then `cdp run`
        // to flush the table. The flush count is what the evaluator
        // checks — a router whose CDP was never disabled still shows
        // its neighbors.
        modes: ['config'],
        tokens: ['cdp', 'run'],
        desc: 'Disable CDP',
        run: (h) => {
            if (h.dev.cdpRun) {
                h.dev.cdpFlushes++;
            }
            h.dev.cdpRun = false;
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
        tokens: ['access-list', { ph: 'text', name: 'rest' }],
        desc: 'Delete an access list',
        run: (h) => {
            const tokens = h.args.rest.trim().split(/\s+/);
            if (tokens.length !== 1) {
                return invalidAt(h, 3);
            }
            if (!/^\d+$/.test(tokens[0])) {
                return invalidAt(h, 2);
            }
            delete h.dev.acls[Number(tokens[0])];
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ip', 'route', { ph: 'text', name: 'rest' }],
        desc: 'Remove a static route',
        run: (h) => {
            const tokens = h.args.rest.trim().split(/\s+/);
            const parsed = parseStaticRoute(tokens);
            if ('error' in parsed) {
                return invalidAt(h, parsed.error + 2);
            }
            h.dev.staticRoutes = h.dev.staticRoutes.filter(
                (s) => !(s.network === parsed.route.network && s.mask === parsed.route.mask && s.nextHop === parsed.route.nextHop)
            );
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ip', 'nat', 'inside', 'source', { ph: 'text', name: 'rest' }],
        desc: 'Remove a NAT rule',
        run: (h) => {
            const tokens = h.args.rest.trim().split(/\s+/);
            const parsed = parseNatRule(tokens);
            if ('error' in parsed) {
                return invalidAt(h, parsed.error + 4);
            }
            const rule = parsed.rule;
            h.dev.natRules = h.dev.natRules.filter((r) => JSON.stringify(r) !== JSON.stringify(rule));
            syncStaticTranslations(h.dev);
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ip', 'dhcp', 'excluded-address', { ph: 'text', name: 'rest' }],
        desc: 'Remove an excluded-address range',
        run: (h) => {
            const tokens = h.args.rest.trim().split(/\s+/);
            const parsed = parseDhcpExcluded(tokens);
            if ('error' in parsed) {
                return invalidAt(h, parsed.error + 3);
            }
            h.dev.dhcpExcluded = h.dev.dhcpExcluded.filter(
                (r) => !(r.first === parsed.first && r.last === parsed.last)
            );
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ip', 'dhcp', 'pool', { ph: 'word', name: 'name' }],
        desc: 'Remove a DHCP pool (and its bindings)',
        run: (h) => {
            delete h.dev.dhcpPools[h.args.name];
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ipv6', 'unicast-routing'],
        desc: 'Disable IPv6 unicast routing',
        run: (h) => {
            h.dev.ipv6UnicastRouting = false;
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['ipv6', 'route', { ph: 'text', name: 'rest' }],
        desc: 'Remove an IPv6 static route',
        run: (h) => {
            const tokens = h.args.rest.trim().split(/\s+/);
            const parsed = parseIpv6Route(tokens);
            if ('error' in parsed) {
                return invalidAt(h, parsed.error + 2);
            }
            h.dev.ipv6Routes = h.dev.ipv6Routes.filter(
                (r) => !(r.prefix === parsed.route.prefix && r.prefixLen === parsed.route.prefixLen && r.nextHop === parsed.route.nextHop)
            );
            return { out: [] };
        }
    },
    // --- no config-dhcp (Lab 7) ---
    {
        modes: ['config-dhcp'],
        tokens: ['network'],
        desc: 'Remove the pool network',
        run: (h) => {
            const pool = h.dev.dhcpPools[h.ctx.dhcpPool ?? ''];
            if (pool) {
                pool.network = null;
                pool.mask = null;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-dhcp'],
        tokens: ['default-router'],
        desc: 'Remove the pool default-router',
        run: (h) => {
            const pool = h.dev.dhcpPools[h.ctx.dhcpPool ?? ''];
            if (pool) {
                pool.defaultRouter = null;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-dhcp'],
        tokens: ['dns-server'],
        desc: 'Remove the pool DNS servers',
        run: (h) => {
            const pool = h.dev.dhcpPools[h.ctx.dhcpPool ?? ''];
            if (pool) {
                pool.dnsServers = [];
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-dhcp'],
        tokens: ['lease'],
        desc: 'Reset the lease time to the 1-day default',
        run: (h) => {
            const pool = h.dev.dhcpPools[h.ctx.dhcpPool ?? ''];
            if (pool) {
                pool.leaseDays = null;
                pool.leaseHours = null;
                pool.leaseMinutes = null;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config'],
        tokens: ['router', 'ospf', { ph: 'num', name: 'id' }],
        desc: 'Remove an OSPF process',
        run: (h) => {
            if (h.dev.ospf && h.dev.ospf.processId === parseInt(h.args.id, 10)) {
                h.dev.ospf = null;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ip', 'address'],
        desc: 'Remove the interface IP address',
        run: (h) => {
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            st.ip = null;
            st.mask = null;
            st.dhcpClient = false;
            st.dhcpServer = null;
            st.dhcpGateway = null;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ip', 'address', 'dhcp'],
        desc: 'Remove the DHCP client configuration',
        run: (h) => {
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            st.dhcpClient = false;
            st.dhcpServer = null;
            st.dhcpGateway = null;
            st.ip = null;
            st.mask = null;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ip', 'helper-address'],
        desc: 'Remove the DHCP relay address',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].helperAddress = null;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['standby', { ph: 'num', name: 'group' }, 'ip'],
        desc: 'Remove the HSRP virtual IP (and the group)',
        run: (h) => {
            const g = parseInt(h.args.group, 10);
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            delete st.hsrp[g];
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['standby', { ph: 'num', name: 'group' }, 'priority'],
        desc: 'Reset the HSRP priority to 100',
        run: (h) => {
            const g = parseInt(h.args.group, 10);
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            if (st.hsrp[g]) {
                st.hsrp[g].priority = 100;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['standby', { ph: 'num', name: 'group' }, 'preempt'],
        desc: 'Disable HSRP preemption',
        run: (h) => {
            const g = parseInt(h.args.group, 10);
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            if (st.hsrp[g]) {
                st.hsrp[g].preempt = false;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['standby', { ph: 'num', name: 'group' }, 'track', { ph: 'word', name: 'iface' }],
        desc: 'Stop tracking an interface',
        run: (h) => {
            const g = parseInt(h.args.group, 10);
            const n = normalizeRouterIface(h.args.iface);
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            if (st.hsrp[g] && n) {
                st.hsrp[g].tracked = st.hsrp[g].tracked.filter((t) => t.iface !== n);
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ipv6', 'address'],
        desc: 'Remove the global unicast IPv6 address',
        run: (h) => {
            const st = h.dev.interfaces[h.ctx.ifaces[0]];
            st.ipv6Addr = null;
            st.ipv6Prefix = null;
            return { out: [] };
        }
    },
    {
        // Lab 17 (Pack 14): `no speed` / `no duplex` return the
        // interface to auto-negotiation.
        modes: ['config-if'],
        tokens: ['speed'],
        desc: 'Return the speed to auto-negotiation',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].speed = 'auto';
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['duplex'],
        desc: 'Return the duplex to auto-negotiation',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].duplex = 'auto';
            return { out: [] };
        }
    },
    {
        // Lab 17 (Pack 14): `no cdp enable` hides this interface from CDP.
        modes: ['config-if'],
        tokens: ['cdp', 'enable'],
        desc: 'Disable CDP on this interface',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].cdpEnable = false;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ipv6', 'address', 'link-local'],
        desc: 'Remove the manual link-local IPv6 address',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].ipv6LinkLocal = null;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['shutdown'],
        desc: 'Bring the interface up',
        run: (h) => {
            const name = h.ctx.ifaces[0];
            const st = h.dev.interfaces[name];
            if (!st.shutdown) {
                return { out: [] };
            }
            st.shutdown = false;
            const msg = `%LINK-5-CHANGED: Interface ${displayRouterIface(name)}, changed state to up`;
            recordLinkChange(h.dev, msg);
            return { out: [msg] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['description'],
        desc: 'Remove the interface description',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].description = null;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ip', 'nat', 'inside'],
        desc: 'Unmark the interface as NAT inside',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].natInside = false;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ip', 'nat', 'outside'],
        desc: 'Unmark the interface as NAT outside',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].natOutside = false;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ip', 'access-group', { ph: 'num', name: 'num' }, 'in'],
        desc: 'Remove the inbound ACL on this interface',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].accessGroupIn = null;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ip', 'access-group', { ph: 'num', name: 'num' }, 'out'],
        desc: 'Remove the outbound ACL on this interface',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].accessGroupOut = null;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ip', 'ospf', 'priority'],
        desc: 'Reset the OSPF priority to 1',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].ospfPriority = 1;
            return { out: [] };
        }
    },
    {
        modes: ['config-if'],
        tokens: ['ip', 'ospf', 'cost'],
        desc: 'Reset the OSPF cost to automatic',
        run: (h) => {
            h.dev.interfaces[h.ctx.ifaces[0]].ospfCost = null;
            return { out: [] };
        }
    },
    // --- no config-subif (Lab 4) ---
    {
        modes: ['config-subif'],
        tokens: ['encapsulation', 'dot1q'],
        desc: 'Remove the 802.1Q encapsulation',
        run: (h) => {
            const s = h.dev.subifs[h.ctx.subif ?? ''];
            if (s) {
                s.vlan = null;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-subif'],
        tokens: ['ip', 'address'],
        desc: 'Remove the subinterface IP address',
        run: (h) => {
            const s = h.dev.subifs[h.ctx.subif ?? ''];
            if (s) {
                s.ip = null;
                s.mask = null;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-subif'],
        tokens: ['shutdown'],
        desc: 'Bring the subinterface up',
        run: (h) => {
            const s = h.dev.subifs[h.ctx.subif ?? ''];
            if (s) {
                s.shutdown = false;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-subif'],
        tokens: ['description'],
        desc: 'Remove the subinterface description',
        run: (h) => {
            const s = h.dev.subifs[h.ctx.subif ?? ''];
            if (s) {
                s.description = null;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-router'],
        tokens: ['router-id'],
        desc: 'Remove the explicit router ID',
        run: (h) => {
            if (h.dev.ospf) {
                h.dev.ospf.routerId = null;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-router'],
        tokens: ['network', { ph: 'ip', name: 'net' }, { ph: 'ip', name: 'wild' }, 'area', { ph: 'num', name: 'area' }],
        desc: 'Remove a network statement',
        run: (h) => {
            if (h.dev.ospf) {
                const area = parseInt(h.args.area, 10);
                h.dev.ospf.networks = h.dev.ospf.networks.filter(
                    (n) => !(n.network === h.args.net && n.wildcard === h.args.wild && n.area === area)
                );
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-router'],
        tokens: ['passive-interface', { ph: 'word', name: 'iface' }],
        desc: 'Resume routing-protocol hellos on an interface',
        run: (h) => {
            const n = normalizeRouterIface(h.args.iface);
            if (!n || !h.dev.interfaces[n]) {
                return invalidAt(h, 1);
            }
            const target = h.ctx.rip ? h.dev.rip : h.ctx.eigrp ? h.dev.eigrp : h.dev.ospf;
            if (target) {
                target.passive = target.passive.filter((p) => p !== n);
            }
            return { out: [] };
        }
    },
    // --- config-router: RIP / EIGRP removal (Lab 11) ---
    {
        modes: ['config-router'],
        tokens: ['network', { ph: 'ip', name: 'net' }],
        desc: 'Remove a RIP/EIGRP network statement',
        run: (h) => {
            const target = h.ctx.rip ? h.dev.rip : h.ctx.eigrp ? h.dev.eigrp : null;
            if (target) {
                target.networks = target.networks.filter((n) => n !== h.args.net);
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-router'],
        tokens: ['auto-summary'],
        desc: 'Disable automatic network summarization',
        run: (h) => {
            if (h.dev.rip) {
                h.dev.rip.autoSummary = false;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-router'],
        tokens: ['default-information', 'originate'],
        desc: 'Stop originating a default route into RIP',
        run: (h) => {
            if (h.dev.rip) {
                h.dev.rip.defaultOriginate = false;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-router'],
        tokens: ['auto-cost', 'reference-bandwidth'],
        desc: 'Reset the reference bandwidth to 100 Mbps',
        run: (h) => {
            if (h.dev.ospf) {
                h.dev.ospf.referenceBandwidth = null;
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
        desc: 'Stop requiring a password on this line',
        run: (h) => {
            if (h.ctx.line === 'console') {
                h.dev.consoleLogin = false;
            } else {
                h.dev.vtyLogin = false;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['login', 'local'],
        desc: 'Stop using the local database on this line',
        run: (h) => {
            if (h.ctx.line === 'console') {
                h.dev.consoleLoginLocal = false;
            } else {
                h.dev.vtyLoginLocal = false;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['exec-timeout'],
        desc: 'Reset the idle timeout to the default',
        run: (h) => {
            if (h.ctx.line === 'console') {
                h.dev.consoleExecTimeout = null;
            } else {
                h.dev.vtyExecTimeout = null;
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['transport', 'input'],
        desc: 'Reset the transport to all',
        run: (h) => {
            if (h.ctx.line === 'vty') {
                h.dev.vtyTransport = 'all';
            }
            return { out: [] };
        }
    },
    {
        modes: ['config-line'],
        tokens: ['access-class'],
        desc: 'Remove the VTY access class',
        run: (h) => {
            h.dev.vtyAccessClass = null;
            return { out: [] };
        }
    }
];

// Real IOS commands that exist but this lab does not simulate.
const ROUTER_NOT_SIMULATED = new Set([
    'ssh', 'telnet', 'traceroute', 'debug', 'erase', 'clear', 'clock',
    'route-map', 'vlan', 'switchport', 'spanning-tree'
]);

// Real `show` subcommands that exist but this lab does not simulate.
// ('show interfaces', 'show ip ...', 'show ip ospf neighbor' ARE simulated
// above, so they are deliberately not in this set — unmatched forms of them
// fall through to the honest "% Invalid input" with a caret.)
const ROUTER_SHOW_NOT_SIMULATED = new Set([
    'arp', 'history', 'dhcp', 'cdp', 'lldp'
]);

// ---------- exec ----------

export interface RouterExecResult {
    nextMode: Mode;
    nextCtx: ModeCtx;
    pendingAuth: boolean;
    pendingConsole: boolean;
    out: string[];
    closeSession: boolean;
}

export function execRouterCommand(opts: {
    dev: RouterState;
    all: Record<string, RouterState>;
    mode: Mode;
    ctx: ModeCtx;
    pendingAuth: boolean;
    pendingConsole?: boolean;
    raw: string;
    cross?: CrossMap; // Lab 17 — every device in the lab, any kind
}): RouterExecResult {
    const { dev: rt, all, mode, ctx, pendingAuth, pendingConsole, raw, cross } = opts;
    const prompt = promptFor(rt.hostname, mode);
    const input = raw.trim();
    const keep = (out: string[] = []): RouterExecResult => ({
        nextMode: mode,
        nextCtx: ctx,
        pendingAuth: false,
        pendingConsole: false,
        out,
        closeSession: false
    });

    // Answering the console password prompt on reconnect (console login set).
    if (pendingConsole) {
        if (input === rt.consolePassword) {
            return { nextMode: 'user', nextCtx: freshCtx(), pendingAuth: false, pendingConsole: false, out: [], closeSession: false };
        }
        return { nextMode: 'user', nextCtx: freshCtx(), pendingAuth: false, pendingConsole: true, out: ['% Bad passwords'], closeSession: false };
    }
    // Answering the password prompt that follows `enable` when a secret
    // (or password) is set. The secret always wins: when both are set,
    // only the secret is accepted.
    if (pendingAuth) {
        const ok = rt.enableSecret ? input === rt.enableSecret : input === rt.enablePassword;
        if (ok) {
            return { nextMode: 'priv', nextCtx: freshCtx(), pendingAuth: false, pendingConsole: false, out: [], closeSession: false };
        }
        return { nextMode: 'user', nextCtx: freshCtx(), pendingAuth: false, pendingConsole: false, out: ['Access denied'], closeSession: false };
    }
    if (input === '') {
        return keep();
    }
    if (input.endsWith('?')) {
        return keep(helpFor(ROUTER_COMMANDS, ROUTER_NO_COMMANDS, mode, input));
    }
    const tokens = input.split(/\s+/);
    const h: HandlerCtx<RouterState> = { dev: rt, peer: null, all, cross, mode, ctx, args: {}, tokens, raw: input, prompt };

    // `no ...` forms.
    if (tokens[0] === 'no') {
        if (tokens.length === 1) {
            return keep(['% Incomplete command.']);
        }
        const defs = ROUTER_NO_COMMANDS.filter((d) => d.modes.includes(mode));
        const m = matchDefs(defs, tokens.slice(1));
        if (m.kind === 'ok') {
            return finishRouter(m.def.run({ ...h, args: m.args }), mode, ctx, all, rt);
        }
        if (m.kind === 'invalid') {
            return keep(invalidLines(prompt, input, m.at + 1));
        }
        if (m.kind === 'ambiguous') {
            return keep([`% Ambiguous command:  "${m.token}"`]);
        }
        return keep(['% Incomplete command.']);
    }

    const defs = ROUTER_COMMANDS.filter((d) => d.modes.includes(mode));
    const m = matchDefs(defs, tokens);
    if (m.kind === 'ok') {
        return finishRouter(m.def.run({ ...h, args: m.args }), mode, ctx, all, rt);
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
        return keep(['% "show" is an EXEC command. From config mode use "do show ...", e.g. "do show ip route".']);
    }
    if (
        (mode === 'user' || mode === 'priv') &&
        tokens.length === 1 &&
        /^[A-Za-z][A-Za-z0-9_-]*$/.test(tokens[0]) &&
        !ROUTER_NOT_SIMULATED.has(tokens[0].toLowerCase())
    ) {
        // Real IOS tries to resolve an unknown word as a hostname.
        return keep([
            `Translating "${tokens[0]}"...domain server (255.255.255.255)`,
            '  (Name lookup timed out — no DNS server is configured. Use "no ip domain-lookup" in global config to stop these lookups.)'
        ]);
    }
    if (ROUTER_NOT_SIMULATED.has(tokens[0].toLowerCase())) {
        return keep([`% "${tokens[0]}" is a real IOS command, but it is not simulated in this lab.`]);
    }
    if (tokens[0].toLowerCase() === 'show' && ROUTER_SHOW_NOT_SIMULATED.has(tokens[1]?.toLowerCase() ?? '')) {
        return keep([`% "show ${tokens.slice(1).join(' ')}" is a real IOS command, but it is not simulated in this lab.`]);
    }
    return keep(invalidLines(prompt, input, m.at));
}

// Lab 13 helpers: the running-config size in bytes (what `copy` and
// `show flash` report for a backup), and whether the simulated TFTP
// server is reachable — it sits on one of this router's connected, up
// networks, so the same check as static next-hop reachability applies.
export function runningConfigBytes(rt: RouterState): number {
    return renderRouterRunningConfig(rt).join('\n').length;
}

export function tftpServerReachable(rt: RouterState, server: string): boolean {
    return staticNextHopReachable(rt, server);
}

// Record a link-state event in the syslog buffer (Lab 13): only while
// a logging host is configured, and only on an actual state change. The
// timestamp is a fixed representative stamp (the sim has no clock).
export function recordLinkChange(rt: RouterState, msg: string): void {
    if (rt.loggingHost) {
        rt.syslogMessages.push(`Oct  2 16:19:36.000: ${msg}`);
    }
}

// Lab 10 milestones: a floating static (AD > 1) is the active route for
// a prefix that also has a lower-AD static configured; the step-2 routes
// are all present with a working PC1->PC3 path; the summary route is
// installed with the /24 remotes gone and the path still working. Called
// after every successful router command (via finishRouter) — steps 2 and
// 3 are transient (step 3 removes step 2's routes, step 4 adds a /24
// back), so the moment each condition holds is recorded here. The
// addresses are Lab 10's, so these checks can only fire in that lab.
export function noteStaticHistory(rt: RouterState, all: Record<string, RouterState>): void {
    const r1 = all['R1'];
    const r2 = all['R2'];
    const r3 = all['R3'];
    const hasStatic = (r: RouterState | undefined, network: string, mask: string, nextHop: string): boolean =>
        !!r && r.staticRoutes.some((s) => s.network === network && s.mask === mask && s.nextHop === nextHop);
    if (r1 && r2 && r3 && !r1.staticHistory.sawStep2Routes) {
        const allPresent =
            hasStatic(r1, '10.1.0.0', '255.255.255.0', '10.0.0.2') &&
            hasStatic(r1, '10.1.2.0', '255.255.255.0', '10.0.0.2') &&
            hasStatic(r2, '10.0.1.0', '255.255.255.0', '10.0.0.1') &&
            hasStatic(r2, '10.0.2.0', '255.255.255.0', '10.0.0.1') &&
            hasStatic(r2, '10.0.3.0', '255.255.255.0', '10.0.0.1') &&
            hasStatic(r2, '10.1.2.0', '255.255.255.0', '10.1.0.1') &&
            hasStatic(r3, '10.0.0.0', '255.255.255.0', '10.1.0.2') &&
            hasStatic(r3, '10.0.1.0', '255.255.255.0', '10.1.0.2') &&
            hasStatic(r3, '10.0.2.0', '255.255.255.0', '10.1.0.2') &&
            hasStatic(r3, '10.0.3.0', '255.255.255.0', '10.1.0.2');
        if (allPresent && ipv4Forward(all, 'R1', '10.1.2.10') && ipv4Forward(all, 'R3', '10.0.1.10')) {
            r1.staticHistory.sawStep2Routes = true;
        }
    }
    if (r1 && !r1.staticHistory.sawSummaryRoute) {
        const summary = hasStatic(r1, '10.1.0.0', '255.255.0.0', '10.0.0.2');
        const remotesGone = !allRoutes(r1, all).some(
            (r) => r.kind === 'S' && (r.network === '10.1.0.0' || r.network === '10.1.2.0') && r.mask === '255.255.255.0'
        );
        if (summary && remotesGone && ipv4Forward(all, 'R1', '10.1.2.10')) {
            r1.staticHistory.sawSummaryRoute = true;
        }
    }
    if (rt.staticHistory.sawFloatingTakeover) {
        return;
    }
    const active = allRoutes(rt, all);
    for (const r of active) {
        if (r.kind !== 'S' || (r.adminDistance ?? 1) <= 1) {
            continue;
        }
        const hasLower = rt.staticRoutes.some(
            (s) => s.network === r.network && s.mask === r.mask && (s.ad ?? 1) < (r.adminDistance ?? 1)
        );
        if (hasLower) {
            rt.staticHistory.sawFloatingTakeover = true;
            return;
        }
    }
}

// Lab 11 milestone: a remote RIP route was installed. Called after every
// successful router command (via finishRouter) — step 4's EIGRP displaces
// the RIP routes, so the moment one existed is recorded here.
export function noteRipHistory(rt: RouterState, all: Record<string, RouterState>): void {
    if (rt.ripHistory.sawRipRoutes || !rt.rip) {
        return;
    }
    const learned = allRoutes(rt, all).some((r) => r.kind === 'R' && r.network !== '0.0.0.0');
    if (learned) {
        rt.ripHistory.sawRipRoutes = true;
    }
}

function finishRouter(res: HandlerResult, mode: Mode, ctx: ModeCtx, all: Record<string, RouterState>, rt: RouterState): RouterExecResult {
    // HSRP elections are derived from the whole lab, so re-run the election
    // after every successful command (idempotent when nothing changed).
    syncHsrp(all);
    // Lab 7 milestones are recorded here so a fully configured pool counts
    // for step 2 even before any PC renews — and survives the step-5
    // cleanup that deletes the pool.
    dhcpNoteState(rt);
    // Lab 10: a floating static taking over is transient (the link comes
    // back up), so record it the moment it happens.
    noteStaticHistory(rt, all);
    // Lab 11: RIP routes are displaced by EIGRP in step 4 — record the
    // moment one was installed.
    noteRipHistory(rt, all);
    return {
        nextMode: res.mode ?? mode,
        nextCtx: res.ctx ?? ctx,
        pendingAuth: res.pendingAuth ?? false,
        pendingConsole: res.pendingConsole ?? false,
        out: res.out,
        closeSession: res.closeSession ?? false
    };
}

// ---------- session start ----------

export function sessionStartLinesRouter(rt: RouterState, withBanner: boolean, labLabel: string): string[] {
    const lines: string[] = [
        `${labLabel} simulator — simulated IOS 15.0(1)M4. Type ? for help.`,
        "Only this lab's commands are simulated; unsupported commands say so."
    ];
    if (withBanner && rt.banner) {
        lines.push(rt.banner);
    }
    return lines;
}

// True when reconnecting to this router must ask for the console password.
export function sessionStartRequiresAuthRouter(rt: RouterState): boolean {
    return rt.consoleLogin && rt.consolePassword !== null;
}

// ---------- step evaluation ----------

export interface StepEval {
    done: boolean;
    missing: string[];
}

export const LAB_STEPS_OSPF = [
    { title: 'Address the interfaces', hint: 'Loopback + G0/1 (10.0.0.x) + G0/0 (LAN) on all three routers, all up.' },
    { title: 'Start OSPF and set the router ID', hint: 'router ospf 1, router-id from the loopback, network statements with wildcard masks — all three routers.' },
    { title: 'Keep hellos off the LAN', hint: 'passive-interface g0/0 on all three routers.' },
    { title: 'Control the DR/BDR election', hint: 'R1 priority 200, R2 100, R3 0 on G0/1.' },
    { title: 'Tune a link cost', hint: 'R1 G0/1 ip ospf cost 10.' }
];

export const LAB_STEPS_ACL_NAT = [
    { title: 'Lock down remote access', hint: 'ACL 10 permit 192.168.1.0/24, access-class 10 in, transport input ssh.' },
    { title: 'Filter what leaves the LAN', hint: 'ACL 101 deny telnet from the LAN, permit ip any any, applied out on G0/0.' },
    { title: 'Allow return traffic in', hint: 'ACL 100: established + echo-reply permitted, deny + log, applied in on G0/1.' },
    { title: 'Set up PAT for the LAN', hint: 'G0/0 nat inside, G0/1 nat outside, ACL 1, overload on G0/1.' },
    { title: 'Publish one server with static NAT', hint: 'Static TCP 192.168.1.10:80 → G0/1:8080.' }
];

function ifaceMissing(rt: RouterState, name: string, ip: string, mask: string): string[] {
    const m: string[] = [];
    const st = rt.interfaces[name];
    if (!st) {
        m.push(`${rt.id}: interface ${name} does not exist`);
        return m;
    }
    if (st.ip !== ip || st.mask !== mask) {
        m.push(`${rt.id}: ${name} is ${st.ip ?? 'unaddressed'} ${st.mask ?? ''} (expected ${ip} ${mask})`);
    }
    if (st.shutdown) {
        m.push(`${rt.id}: ${name} is shut down`);
    }
    return m;
}

function ospfMissing(rt: RouterState, lanNet: string, lanWildcard: string, lanIp: string): string[] {
    const m: string[] = [];
    if (!rt.ospf) {
        m.push(`${rt.id}: OSPF is not running (router ospf 1)`);
        return m;
    }
    if (rt.ospf.routerId !== lanIp) {
        m.push(`${rt.id}: router-id is ${rt.ospf.routerId ?? 'not set'} (expected ${lanIp})`);
    }
    const has = (net: string, wild: string) =>
        rt.ospf.networks.some((n) => n.network === net && n.wildcard === wild && n.area === 0);
    if (!has('10.0.0.0', '0.0.0.255')) {
        m.push(`${rt.id}: missing network 10.0.0.0 0.0.0.255 area 0`);
    }
    if (!has(lanNet, lanWildcard)) {
        m.push(`${rt.id}: missing network ${lanNet} ${lanWildcard} area 0`);
    }
    return m;
}

export function evaluateOspf(r1: RouterState, r2: RouterState, r3: RouterState): StepEval[] {
    const steps: StepEval[] = [];

    // Step 1 — address the interfaces (all three routers).
    const m1: string[] = [];
    const addr: [RouterState, string, string, string][] = [
        [r1, '1.1.1.1', '10.0.0.1', '192.168.1.1'],
        [r2, '2.2.2.2', '10.0.0.2', '192.168.2.1'],
        [r3, '3.3.3.3', '10.0.0.3', '192.168.3.1']
    ];
    for (const [rt, lo, g1, g0] of addr) {
        m1.push(...ifaceMissing(rt, 'Lo0', lo, '255.255.255.255'));
        m1.push(...ifaceMissing(rt, 'G0/1', g1, '255.255.255.0'));
        m1.push(...ifaceMissing(rt, 'G0/0', g0, '255.255.255.0'));
    }
    steps.push({ done: m1.length === 0, missing: m1.map((x) => `Step 1 — ${x}`) });

    // Step 2 — OSPF on, router ID, network statements (all three).
    const m2: string[] = [];
    m2.push(...ospfMissing(r1, '192.168.1.0', '0.0.0.255', '1.1.1.1'));
    m2.push(...ospfMissing(r2, '192.168.2.0', '0.0.0.255', '2.2.2.2'));
    m2.push(...ospfMissing(r3, '192.168.3.0', '0.0.0.255', '3.3.3.3'));
    steps.push({ done: m2.length === 0, missing: m2.map((x) => `Step 2 — ${x}`) });

    // Step 3 — passive-interface on the LAN (all three).
    const m3: string[] = [];
    for (const rt of [r1, r2, r3]) {
        if (!rt.ospf?.passive.includes('G0/0')) {
            m3.push(`${rt.id}: G0/0 is not passive-interface`);
        }
    }
    steps.push({ done: m3.length === 0, missing: m3.map((x) => `Step 3 — ${x}`) });

    // Step 4 — DR/BDR priorities.
    const m4: string[] = [];
    if (r1.interfaces['G0/1'].ospfPriority !== 200) {
        m4.push(`R1: G0/1 priority is ${r1.interfaces['G0/1'].ospfPriority} (expected 200)`);
    }
    if (r2.interfaces['G0/1'].ospfPriority !== 100) {
        m4.push(`R2: G0/1 priority is ${r2.interfaces['G0/1'].ospfPriority} (expected 100)`);
    }
    if (r3.interfaces['G0/1'].ospfPriority !== 0) {
        m4.push(`R3: G0/1 priority is ${r3.interfaces['G0/1'].ospfPriority} (expected 0)`);
    }
    steps.push({ done: m4.length === 0, missing: m4.map((x) => `Step 4 — ${x}`) });

    // Step 5 — R1 link cost 10.
    const m5: string[] = [];
    if (r1.interfaces['G0/1'].ospfCost !== 10) {
        m5.push(`R1: G0/1 cost is ${r1.interfaces['G0/1'].ospfCost ?? 'automatic'} (expected 10)`);
    }
    steps.push({ done: m5.length === 0, missing: m5.map((x) => `Step 5 — ${x}`) });

    return steps;
}

// Does ACL `num` contain an entry matching `spec` (fields present in spec
// must match)? Returns the entry or null.
function aclFindEntry(
    rt: RouterState,
    num: number,
    spec: Partial<AclEntry>
): AclEntry | null {
    const acl = rt.acls[num];
    if (!acl) {
        return null;
    }
    for (const e of acl.entries) {
        let ok = true;
        for (const [k, v] of Object.entries(spec)) {
            if ((e as unknown as Record<string, unknown>)[k] !== v) {
                ok = false;
                break;
            }
        }
        if (ok) {
            return e;
        }
    }
    return null;
}

export function evaluateAclNat(r1: RouterState): StepEval[] {
    const steps: StepEval[] = [];

    // Step 1 — lock down remote access.
    const m1: string[] = [];
    if (!aclFindEntry(r1, 10, { action: 'permit', src: '192.168.1.0', srcWildcard: '0.0.0.255' })) {
        m1.push('R1: ACL 10 does not permit 192.168.1.0 0.0.0.255');
    }
    if (r1.vtyAccessClass !== 10) {
        m1.push(`R1: VTY access-class is ${r1.vtyAccessClass ?? 'not set'} (expected 10 in)`);
    }
    if (r1.vtyTransport !== 'ssh') {
        m1.push(`R1: VTY transport is "${r1.vtyTransport}" (expected ssh)`);
    }
    steps.push({ done: m1.length === 0, missing: m1.map((x) => `Step 1 — ${x}`) });

    // Step 2 — filter what leaves the LAN.
    const m2: string[] = [];
    const denyTelnet = aclFindEntry(r1, 101, {
        action: 'deny',
        protocol: 'tcp',
        src: '192.168.1.0',
        srcWildcard: '0.0.0.255',
        dst: 'any',
        dstPort: 23
    });
    const permitAll = aclFindEntry(r1, 101, { action: 'permit', protocol: 'ip', src: 'any', dst: 'any' });
    if (!denyTelnet) {
        m2.push('R1: ACL 101 does not deny tcp 192.168.1.0 0.0.0.255 any eq 23');
    }
    if (!permitAll) {
        m2.push('R1: ACL 101 does not permit ip any any');
    }
    if (denyTelnet && permitAll && denyTelnet.seq > permitAll.seq) {
        m2.push('R1: ACL 101 deny-telnet must come before permit ip any any');
    }
    if (r1.interfaces['G0/0'].accessGroupOut !== 101) {
        m2.push(`R1: G0/0 access-group out is ${r1.interfaces['G0/0'].accessGroupOut ?? 'not set'} (expected 101)`);
    }
    steps.push({ done: m2.length === 0, missing: m2.map((x) => `Step 2 — ${x}`) });

    // Step 3 — allow return traffic in.
    const m3: string[] = [];
    const established = aclFindEntry(r1, 100, {
        action: 'permit',
        protocol: 'tcp',
        src: 'any',
        dst: 'any',
        established: true
    });
    const echoReply = aclFindEntry(r1, 100, {
        action: 'permit',
        protocol: 'icmp',
        src: 'any',
        dst: 'any',
        icmpType: 'echo-reply'
    });
    const denyLog = aclFindEntry(r1, 100, { action: 'deny', protocol: 'ip', src: 'any', dst: 'any', log: true });
    if (!established) {
        m3.push('R1: ACL 100 does not permit tcp any any established');
    }
    if (!echoReply) {
        m3.push('R1: ACL 100 does not permit icmp any any echo-reply');
    }
    if (!denyLog) {
        m3.push('R1: ACL 100 does not deny ip any any log');
    }
    if (established && denyLog && established.seq > denyLog.seq) {
        m3.push('R1: ACL 100 permits must come before the deny ip any any log');
    }
    if (echoReply && denyLog && echoReply.seq > denyLog.seq) {
        m3.push('R1: ACL 100 permits must come before the deny ip any any log');
    }
    if (r1.interfaces['G0/1'].accessGroupIn !== 100) {
        m3.push(`R1: G0/1 access-group in is ${r1.interfaces['G0/1'].accessGroupIn ?? 'not set'} (expected 100)`);
    }
    steps.push({ done: m3.length === 0, missing: m3.map((x) => `Step 3 — ${x}`) });

    // Step 4 — PAT.
    const m4: string[] = [];
    if (!r1.interfaces['G0/0'].natInside) {
        m4.push('R1: G0/0 is not ip nat inside');
    }
    if (!r1.interfaces['G0/1'].natOutside) {
        m4.push('R1: G0/1 is not ip nat outside');
    }
    if (!aclFindEntry(r1, 1, { action: 'permit', src: '192.168.1.0', srcWildcard: '0.0.0.255' })) {
        m4.push('R1: ACL 1 does not permit 192.168.1.0 0.0.0.255');
    }
    const pat = r1.natRules.find(
        (r): r is Extract<NatRule, { kind: 'pat' }> => r.kind === 'pat' && r.acl === 1 && r.iface === 'G0/1'
    );
    if (!pat) {
        m4.push('R1: missing ip nat inside source list 1 interface g0/1 overload');
    } else if (!pat.overload) {
        m4.push('R1: PAT rule is missing "overload"');
    }
    steps.push({ done: m4.length === 0, missing: m4.map((x) => `Step 4 — ${x}`) });

    // Step 5 — static NAT.
    const m5: string[] = [];
    const staticNat = r1.natRules.find(
        (r) =>
            r.kind === 'static-tcp' &&
            r.insideIp === '192.168.1.10' &&
            r.insidePort === 80 &&
            r.outsideIf === 'G0/1' &&
            r.outsidePort === 8080
    );
    if (!staticNat) {
        m5.push('R1: missing ip nat inside source static tcp 192.168.1.10 80 interface g0/1 8080');
    }
    steps.push({ done: m5.length === 0, missing: m5.map((x) => `Step 5 — ${x}`) });

    return steps;
}

export const LAB_STEPS_INTER_VLAN = [
    {
        title: 'Create the VLANs',
        hint: 'VLAN 10 Eng, 20 Sales, 199 Native — on SW1.'
    },
    {
        title: 'Assign the access ports',
        hint: 'Fa0/1 in VLAN 10 (Eng PC), Fa0/3 in VLAN 20 (Sales PC), mode access.'
    },
    {
        title: 'Trunk to the router',
        hint: 'Gi0/1 trunk, allowed 10,20, native 199 — the link to R1 G0/0.'
    },
    {
        title: 'Router on a stick',
        hint: 'R1 G0/0 up with no IP address; subinterfaces G0/0.10 (dot1Q 10, 10.10.10.1/24) and G0/0.20 (dot1Q 20, 10.10.20.1/24).'
    },
    {
        title: 'Prove the path',
        hint: 'From the Eng PC: ping the Sales PC (10.10.20.10) and the gateway (10.10.10.1) — both reply only when every step above is in place.'
    }
];

// Can this PC's switch reach its gateway in this VLAN? The gateway is a
// router subinterface, so the trunk to the router must be up and carrying
// the VLAN, the parent interface must be up, and the subinterface must be
// up. When the switch names a routerUplink (Lab 14), only that trunk
// counts — another trunk to a different switch is not a way to the router.
// Without it (every other lab), any up trunk carrying the VLAN counts,
// exactly as before.
export function gatewayTrunkOk(sw: SwitchState, rt: RouterState, vlan: number): boolean {
    const subKey = Object.keys(rt.subifs).find((k) => rt.subifs[k].vlan === vlan);
    if (!subKey || !subifUp(rt, subKey)) {
        return false;
    }
    const parent = rt.interfaces[rt.subifs[subKey].parent];
    if (!parent || parent.shutdown) {
        return false;
    }
    const carries = (st: { mode: string; trunkAllowed: number[] | 'all' }) =>
        st.mode === 'trunk' && (st.trunkAllowed === 'all' || st.trunkAllowed.includes(vlan));
    if (sw.routerUplink) {
        const up = sw.interfaces[sw.routerUplink];
        return !!up && !up.shutdown && carries(up);
    }
    return Object.values(sw.interfaces).some((st) => !st.shutdown && carries(st));
}

// Is the inter-VLAN path between two VLANs complete? Used by the step
// evaluator and (via the PC engine) by the ping itself: subinterfaces +
// trunk + access ports must all exist in state. When the switch names a
// routerUplink (Lab 14), only that trunk counts as the way to the router —
// a trunk to another switch carrying both VLANs is not a path to R1.
export function interVlanPathOk(sw: SwitchState, rt: RouterState, vlanA: number, vlanB: number): boolean {
    const carriesBoth = (st: { mode: string; trunkAllowed: number[] | 'all' }) =>
        st.mode === 'trunk' && (st.trunkAllowed === 'all' || (st.trunkAllowed.includes(vlanA) && st.trunkAllowed.includes(vlanB)));
    const trunk = sw.routerUplink
        ? sw.interfaces[sw.routerUplink] && !sw.interfaces[sw.routerUplink].shutdown && carriesBoth(sw.interfaces[sw.routerUplink])
            ? sw.routerUplink
            : null
        : Object.entries(sw.interfaces).find(
              ([, st]) => !st.shutdown && carriesBoth(st)
          )?.[0] ?? null;
    if (!trunk) {
        return false;
    }
    const parent = rt.interfaces['G0/0'];
    if (!parent || parent.shutdown) {
        return false;
    }
    for (const vlan of [vlanA, vlanB]) {
        const key = Object.keys(rt.subifs).find((k) => rt.subifs[k].parent === 'G0/0' && rt.subifs[k].vlan === vlan);
        if (!key) {
            return false;
        }
        const sub = rt.subifs[key];
        if (!sub.ip || !sub.mask || !subifUp(rt, key)) {
            return false;
        }
    }
    return true;
}

export function evaluateInterVlan(sw: SwitchState, rt: RouterState): StepEval[] {
    const steps: StepEval[] = [];

    // Step 1 — VLANs on SW1.
    const vlanNames: Record<number, string> = { 10: 'Eng', 20: 'Sales', 199: 'Native' };
    const m1: string[] = [];
    for (const [id, name] of Object.entries(vlanNames)) {
        const v = sw.vlans[Number(id)];
        if (!v) {
            m1.push(`Step 1 — SW1: VLAN ${id} is missing`);
        } else if (v.name !== name) {
            m1.push(`Step 1 — SW1: VLAN ${id} is named "${v.name ?? '(no name)'}" (expected "${name}")`);
        }
    }
    steps.push({ done: m1.length === 0, missing: m1 });

    // Step 2 — access ports.
    const m2: string[] = [];
    const want: [string, number][] = [
        ['Fa0/1', 10],
        ['Fa0/3', 20]
    ];
    for (const [iface, vlan] of want) {
        const st = sw.interfaces[iface];
        if (st.mode !== 'access') {
            m2.push(`Step 2 — SW1 ${iface} is not in access mode`);
        } else if (st.accessVlan !== vlan) {
            m2.push(`Step 2 — SW1 ${iface} is in VLAN ${st.accessVlan} (expected ${vlan})`);
        }
    }
    steps.push({ done: m2.length === 0, missing: m2 });

    // Step 3 — trunk Gi0/1 to the router.
    const m3: string[] = [];
    const trunk = sw.interfaces['Gi0/1'];
    if (trunk.mode !== 'trunk') {
        m3.push('Step 3 — SW1 Gi0/1 is not a trunk');
    } else {
        const allowed = trunk.trunkAllowed === 'all' ? null : [...trunk.trunkAllowed].sort((a, b) => a - b);
        if (!allowed || allowed.join(',') !== '10,20') {
            m3.push(
                `Step 3 — SW1 Gi0/1 allows VLANs ${trunk.trunkAllowed === 'all' ? '1-4094' : trunk.trunkAllowed.join(',')} (expected 10,20)`
            );
        }
        if (trunk.nativeVlan !== 199) {
            m3.push(`Step 3 — SW1 Gi0/1 native VLAN is ${trunk.nativeVlan} (expected 199)`);
        }
    }
    steps.push({ done: m3.length === 0, missing: m3 });

    // Step 4 — R1 G0/0 up (no address) + both subinterfaces.
    const m4: string[] = [];
    const g00 = rt.interfaces['G0/0'];
    if (!g00) {
        m4.push('Step 4 — R1 has no G0/0');
    } else {
        if (g00.shutdown) {
            m4.push('Step 4 — R1 G0/0 is shut down');
        }
        if (g00.ip) {
            m4.push(`Step 4 — R1 G0/0 has an IP address (${g00.ip}) — the parent carries no address in router-on-a-stick`);
        }
    }
    const wantSub: [number, string][] = [
        [10, '10.10.10.1'],
        [20, '10.10.20.1']
    ];
    for (const [vlan, ip] of wantSub) {
        const entry = Object.entries(rt.subifs).find(([, s]) => s.parent === 'G0/0' && s.vlan === vlan);
        if (!entry) {
            m4.push(`Step 4 — R1 is missing subinterface G0/0.${vlan} (encapsulation dot1Q ${vlan})`);
            continue;
        }
        const [key, s] = entry;
        if (s.ip !== ip || s.mask !== '255.255.255.0') {
            m4.push(`Step 4 — R1 ${key} is ${s.ip ?? 'unaddressed'} ${s.mask ?? ''} (expected ${ip} 255.255.255.0)`);
        }
        if (!subifUp(rt, key)) {
            m4.push(`Step 4 — R1 ${key} is not up (parent up + encapsulation set + no shutdown)`);
        }
    }
    steps.push({ done: m4.length === 0, missing: m4 });

    // Step 5 — the path is complete: a PC in VLAN 10 can reach a PC in
    // VLAN 20 through the router (the ping itself is the proof).
    const m5: string[] = [];
    if (!interVlanPathOk(sw, rt, 10, 20)) {
        m5.push('Step 5 — the inter-VLAN path is not complete (subinterfaces + trunk + access ports must all be in place)');
    }
    steps.push({ done: m5.length === 0, missing: m5 });

    return steps;
}

export const LAB_STEPS_TROUBLESHOOTING = [
    { title: 'Repair the wrong access VLAN', hint: 'PC-A cannot reach its own gateway. What does "show vlan brief" say about SW1 Fa0/1 — and which VLAN should PC-A be in?' },
    { title: 'Bring the trunk back up', hint: '"show interfaces status" on SW1 — which trunk is disabled, and what does that do to every ping that needs the router?' },
    { title: 'Fix the native VLAN mismatch', hint: '"show interfaces trunk" on SW1 and on SW2 — which port disagrees on the native VLAN? (Tagged traffic still flows; the show output is the proof.)' },
    { title: 'Restore the missing gateway', hint: '"show ip interface brief" on R1 — which subinterface is missing entirely, and what does "encapsulation dot1Q 20" do?' },
    { title: 'Verify end to end', hint: 'From PC-A: ping the gateway (10.10.10.1), PC-B (10.10.20.10), and PC-C (10.10.10.11). All three reply only when every fault above is fixed.' }
];

// Lab 14 — Troubleshooting. Each step is a fault repaired in state; the
// final step is the whole path working (inter-VLAN through R1 plus the
// same-VLAN path across the SW1–SW2 trunk). The native-VLAN step is
// deliberately show-only: a mismatch does not break tagged traffic, so
// no ping proves it — the two "show interfaces trunk" outputs do.
export function evaluateTroubleshooting(sw1: SwitchState, sw2: SwitchState, r1: RouterState): StepEval[] {
    const steps: StepEval[] = [];
    const m1: string[] = [];
    const fa01 = sw1.interfaces['Fa0/1'];
    if (fa01.mode !== 'access') {
        m1.push('Step 1 — SW1 Fa0/1 is not in access mode');
    } else if (fa01.accessVlan !== 10) {
        m1.push(`Step 1 — SW1 Fa0/1 is in VLAN ${fa01.accessVlan} (expected 10 — PC-A belongs in VLAN 10)`);
    }
    if (fa01.shutdown) {
        m1.push('Step 1 — SW1 Fa0/1 is shut down');
    }
    steps.push({ done: m1.length === 0, missing: m1 });

    const m2: string[] = [];
    const gi01 = sw1.interfaces['Gi0/1'];
    if (gi01.mode !== 'trunk') {
        m2.push('Step 2 — SW1 Gi0/1 is not a trunk');
    } else {
        if (gi01.shutdown) {
            m2.push('Step 2 — SW1 Gi0/1 is shut down (the trunk to R1 is down)');
        }
        const allowed = gi01.trunkAllowed === 'all' ? null : [...gi01.trunkAllowed].sort((a, b) => a - b);
        if (!allowed || allowed.join(',') !== '10,20') {
            m2.push(`Step 2 — SW1 Gi0/1 allows VLANs ${gi01.trunkAllowed === 'all' ? '1-4094' : gi01.trunkAllowed.join(',')} (expected 10,20)`);
        }
        if (gi01.nativeVlan !== 199) {
            m2.push(`Step 2 — SW1 Gi0/1 native VLAN is ${gi01.nativeVlan} (expected 199)`);
        }
    }
    steps.push({ done: m2.length === 0, missing: m2 });

    const m3: string[] = [];
    const sw1Gi02 = sw1.interfaces['Gi0/2'];
    const sw2Gi02 = sw2.interfaces['Gi0/2'];
    if (sw1Gi02.mode !== 'trunk' || sw2Gi02.mode !== 'trunk') {
        m3.push('Step 3 — the SW1–SW2 link (Gi0/2 on both ends) is not a trunk on both ends');
    } else {
        if (sw1Gi02.nativeVlan !== 199) {
            m3.push(`Step 3 — SW1 Gi0/2 native VLAN is ${sw1Gi02.nativeVlan} (expected 199)`);
        }
        if (sw2Gi02.nativeVlan !== 199) {
            m3.push(`Step 3 — SW2 Gi0/2 native VLAN is ${sw2Gi02.nativeVlan} (expected 199 — it disagrees with SW1)`);
        }
    }
    steps.push({ done: m3.length === 0, missing: m3 });

    const m4: string[] = [];
    const g00 = r1.interfaces['G0/0'];
    if (!g00 || g00.shutdown) {
        m4.push('Step 4 — R1 G0/0 is shut down');
    }
    if (g00 && g00.ip) {
        m4.push(`Step 4 — R1 G0/0 has an IP address (${g00.ip}) — the parent carries no address in router-on-a-stick`);
    }
    const sub20 = Object.entries(r1.subifs).find(([, s]) => s.parent === 'G0/0' && s.vlan === 20);
    if (!sub20) {
        m4.push('Step 4 — R1 is missing subinterface G0/0.20 (encapsulation dot1Q 20) — the VLAN 20 gateway does not exist');
    } else {
        const [key, s] = sub20;
        if (s.ip !== '10.10.20.1' || s.mask !== '255.255.255.0') {
            m4.push(`Step 4 — R1 ${key} is ${s.ip ?? 'unaddressed'} ${s.mask ?? ''} (expected 10.10.20.1 255.255.255.0)`);
        }
        if (!subifUp(r1, key)) {
            m4.push(`Step 4 — R1 ${key} is not up (parent up + encapsulation set + no shutdown)`);
        }
    }
    steps.push({ done: m4.length === 0, missing: m4 });

    const m5: string[] = [];
    if (!interVlanPathOk(sw1, r1, 10, 20)) {
        m5.push('Step 5 — the inter-VLAN path (PC-A to PC-B through R1) is not complete');
    }
    if (!gatewayTrunkOk(sw1, r1, 10)) {
        m5.push('Step 5 — PC-A cannot reach its gateway (10.10.10.1) through SW1');
    }
    // Same-VLAN path PC-A (SW1 Fa0/1) to PC-C (SW2 Fa0/1): both access
    // ports right, and the SW1–SW2 trunk carrying VLAN 10 on both ends.
    const trunkBetween = (a: SwitchState, b: SwitchState, vlan: number): boolean => {
        for (const name of Object.keys(a.interfaces)) {
            const ia = a.interfaces[name];
            const ib = b.interfaces[name];
            if (!ia || !ib) {
                continue;
            }
            const carries = (st: { mode: string; trunkAllowed: number[] | 'all' }) =>
                st.mode === 'trunk' && (st.trunkAllowed === 'all' || st.trunkAllowed.includes(vlan));
            if (!ia.shutdown && !ib.shutdown && carries(ia) && carries(ib)) {
                return true;
            }
        }
        return false;
    };
    const pcAOk = sw1.interfaces['Fa0/1'].mode === 'access' && sw1.interfaces['Fa0/1'].accessVlan === 10 && !sw1.interfaces['Fa0/1'].shutdown;
    const pcCOk = sw2.interfaces['Fa0/1'].mode === 'access' && sw2.interfaces['Fa0/1'].accessVlan === 10 && !sw2.interfaces['Fa0/1'].shutdown;
    if (!pcAOk || !pcCOk || !trunkBetween(sw1, sw2, 10)) {
        m5.push('Step 5 — the same-VLAN path (PC-A to PC-C across the SW1–SW2 trunk) is not complete');
    }
    steps.push({ done: m5.length === 0, missing: m5 });

    return steps;
}

export const LAB_STEPS_ROUTER_SWITCH_BASICS = [
    { title: 'Name the devices', hint: 'hostname R1, R2, SW1 — the fresh state leaves the defaults (Router / Switch), so this step means something.' },
    { title: 'Address the interfaces', hint: 'R1 Fa0/0 10.10.10.1/24, R2 Fa0/0 10.10.10.2/24, SW1 Vlan1 10.10.10.10/24 — all up (no shutdown).' },
    { title: 'Set the default gateway and prove it', hint: 'SW1: ip default-gateway 10.10.10.2, then ping 10.10.10.2 — 5/5 replies.' },
    { title: 'Describe the links', hint: 'R1 Fa0/0 and R2 Fa0/0 "Link to SW1"; SW1 Fa0/1 "Link to R1", Fa0/2 "Link to R2".' },
    { title: 'Set speed and duplex manually', hint: 'speed 100 + duplex full on SW1 Fa0/2 and on R2 Fa0/0.' },
    { title: 'Check CDP, then disable it', hint: 'show cdp neighbors on SW1 (R1 on Fa0/1, R2 on Fa0/2) — then no cdp enable on SW1 Fa0/1, and no cdp run + cdp run on R1 to flush. R1\'s table ends up empty; SW1 still sees R2.' },
    { title: 'Shut an interface', hint: 'SW1 Fa0/2: shutdown.' },
    { title: 'Bring it back up', hint: 'SW1 Fa0/2: no shutdown — speed 100 and duplex full are still set.' },
    { title: 'Create a duplex mismatch', hint: 'SW1 Fa0/2: duplex half (R2 stays full) — the link goes down on both ends.' },
    { title: 'Fix the duplex', hint: 'SW1 Fa0/2: duplex full — the link comes back up.' },
    { title: 'Create a speed mismatch', hint: 'SW1 Fa0/2: speed 10 — the link goes down again (the pack ends with the interface down).' }
];

// Lab 17 — Router and Switch Basics (Pack 14). Steps 7-10 are transient
// (shut then unshut, mismatch then fix), so they are checked against the
// switch's basicsHistory, recorded by the command handlers the moment
// each happened — the same pattern as the DHCP/static history.
export function evaluateRouterSwitchBasics(sw1: SwitchState, r1: RouterState, r2: RouterState, cross?: CrossMap): StepEval[] {
    const steps: StepEval[] = [];
    const r1f = r1.interfaces['Fa0/0'];
    const r2f = r2.interfaces['Fa0/0'];
    const swF1 = sw1.interfaces['Fa0/1'];
    const swF2 = sw1.interfaces['Fa0/2'];
    const svi1 = sw1.svis[1];

    const m1: string[] = [];
    if (r1.hostname !== 'R1') {
        m1.push('R1: hostname is not R1');
    }
    if (r2.hostname !== 'R2') {
        m1.push('R2: hostname is not R2');
    }
    if (sw1.hostname !== 'SW1') {
        m1.push('SW1: hostname is not SW1');
    }
    steps.push({ done: m1.length === 0, missing: m1 });

    const m2: string[] = [];
    if (!r1f || r1f.ip !== '10.10.10.1' || r1f.mask !== '255.255.255.0') {
        m2.push('R1: Fa0/0 is not 10.10.10.1/24');
    } else if (r1f.shutdown) {
        m2.push('R1: Fa0/0 is shut down');
    }
    if (!r2f || r2f.ip !== '10.10.10.2' || r2f.mask !== '255.255.255.0') {
        m2.push('R2: Fa0/0 is not 10.10.10.2/24');
    } else if (r2f.shutdown) {
        m2.push('R2: Fa0/0 is shut down');
    }
    if (!svi1 || svi1.ip !== '10.10.10.10' || svi1.mask !== '255.255.255.0') {
        m2.push('SW1: Vlan1 is not 10.10.10.10/24');
    } else if (svi1.shutdown) {
        m2.push('SW1: Vlan1 is shut down');
    }
    steps.push({ done: m2.length === 0, missing: m2 });

    const m3: string[] = [];
    if (sw1.defaultGateway !== '10.10.10.2') {
        m3.push('SW1: ip default-gateway 10.10.10.2 is not set');
    }
    if (!sw1.pingedGateway) {
        m3.push('SW1: ping 10.10.10.2 has not succeeded yet');
    }
    steps.push({ done: m3.length === 0, missing: m3 });

    const m4: string[] = [];
    if (r1f?.description !== 'Link to SW1') {
        m4.push('R1: Fa0/0 description is not "Link to SW1"');
    }
    if (r2f?.description !== 'Link to SW1') {
        m4.push('R2: Fa0/0 description is not "Link to SW1"');
    }
    if (swF1?.description !== 'Link to R1') {
        m4.push('SW1: Fa0/1 description is not "Link to R1"');
    }
    if (swF2?.description !== 'Link to R2') {
        m4.push('SW1: Fa0/2 description is not "Link to R2"');
    }
    steps.push({ done: m4.length === 0, missing: m4 });

    // Step 5 is about the settings being manual, not their values: the
    // later steps change SW1 Fa0/2's speed and duplex on purpose, so a
    // value check here would be undone by steps 9 and 11.
    const m5: string[] = [];
    if (swF2?.speed === 'auto' || swF2?.duplex === 'auto') {
        m5.push('SW1: Fa0/2 speed/duplex are still auto — set them manually (speed 100, duplex full)');
    }
    if (r2f?.speed === 'auto' || r2f?.duplex === 'auto') {
        m5.push('R2: Fa0/0 speed/duplex are still auto — set them manually (speed 100, duplex full)');
    }
    steps.push({ done: m5.length === 0, missing: m5 });

    const m6: string[] = [];
    if (swF1?.cdpEnable !== false) {
        m6.push('SW1: no cdp enable is not set on Fa0/1');
    }
    if (r1.cdpFlushes < 1) {
        m6.push('R1: no cdp run / cdp run has not been run (the table was never flushed)');
    }
    if (cdpNeighborRows(r1, cross).length !== 0) {
        m6.push('R1: show cdp neighbors is not empty yet');
    }
    // R2 must still be a CDP neighbor — but step 11 brings the Fa0/2
    // link down on purpose, so a live table check would fail at the end
    // of the lab. Check the setting instead: CDP is still running on
    // both ends of the Fa0/2 link, so the disable was per-interface
    // (Fa0/1), not global.
    if (!sw1.cdpRun || swF2?.cdpEnable !== true || !r2.cdpRun || r2f?.cdpEnable !== true) {
        m6.push('SW1: CDP is disabled on the R2 link too (it should only be disabled on Fa0/1)');
    }
    steps.push({ done: m6.length === 0, missing: m6 });

    const m7: string[] = [];
    if (!sw1.basicsHistory.sawFa02Shutdown) {
        m7.push('SW1: Fa0/2 has not been shut down yet');
    }
    steps.push({ done: m7.length === 0, missing: m7 });

    const m8: string[] = [];
    if (!sw1.basicsHistory.sawFa02Restored) {
        m8.push('SW1: Fa0/2 has not come back up with speed 100 and duplex full yet');
    }
    steps.push({ done: m8.length === 0, missing: m8 });

    const m9: string[] = [];
    if (!sw1.basicsHistory.sawDuplexMismatch && !(swF2?.duplex === 'half' && r2f?.duplex === 'full' && !switchLinkUp(sw1, 'Fa0/2', cross))) {
        m9.push('SW1: Fa0/2 duplex half against R2 full has not brought the link down yet');
    }
    steps.push({ done: m9.length === 0, missing: m9 });

    const m10: string[] = [];
    if (!sw1.basicsHistory.sawDuplexFixed) {
        m10.push('SW1: Fa0/2 has not come back up with duplex full after a mismatch yet');
    }
    steps.push({ done: m10.length === 0, missing: m10 });

    const m11: string[] = [];
    if (swF2?.speed !== 10) {
        m11.push('SW1: Fa0/2 speed is not 10');
    }
    if (switchLinkUp(sw1, 'Fa0/2', cross)) {
        m11.push('SW1: Fa0/2 is still up — the speed mismatch should bring the link down');
    }
    if (routerLinkUp(r2, 'Fa0/0', cross)) {
        m11.push('R2: Fa0/0 is still up — the speed mismatch should bring the link down');
    }
    steps.push({ done: m11.length === 0, missing: m11 });

    return steps;
}

export const LAB_STEPS_LIFE_OF_PACKET = [
    { title: 'Configure the DNS clients', hint: 'ip domain-lookup + ip name-server 10.10.10.10 on R1, R2, and R3.' },
    { title: 'Ping by hostname from R1', hint: 'ping R2 and ping R3 — each resolves through the name-server, then 5/5 replies.' },
    { title: 'Ping by hostname from R3', hint: 'ping R1 and ping R2 — same, from the other end.' },
    { title: 'Examine the ARP caches', hint: 'show ip arp on all three routers. R1 has 10.10.10.2 and 10.10.10.10 but NOT 10.10.20.1 — ARP is broadcast, not forwarded. R2 has both subnets; R3 has only its own.' }
];

// Lab 18 — Life of a Packet (Pack 12). The ARP checks are the point of
// the lab: entries exist only because real simulated traffic created
// them, so the evaluator reads the tables, not the config.
export function evaluateLifeOfPacket(r1: RouterState, r2: RouterState, r3: RouterState): StepEval[] {
    const steps: StepEval[] = [];

    const m1: string[] = [];
    for (const [id, rt] of [['R1', r1], ['R2', r2], ['R3', r3]] as const) {
        if (!rt.domainLookup) {
            m1.push(`${id}: ip domain-lookup is off`);
        }
        if (!rt.nameServers.includes('10.10.10.10')) {
            m1.push(`${id}: ip name-server 10.10.10.10 is not configured`);
        }
    }
    steps.push({ done: m1.length === 0, missing: m1 });

    const m2: string[] = [];
    if (!r1.resolvedNames.includes('R2')) {
        m2.push('R1: ping R2 by hostname has not succeeded yet');
    }
    if (!r1.resolvedNames.includes('R3')) {
        m2.push('R1: ping R3 by hostname has not succeeded yet');
    }
    steps.push({ done: m2.length === 0, missing: m2 });

    const m3: string[] = [];
    if (!r3.resolvedNames.includes('R1')) {
        m3.push('R3: ping R1 by hostname has not succeeded yet');
    }
    if (!r3.resolvedNames.includes('R2')) {
        m3.push('R3: ping R2 by hostname has not succeeded yet');
    }
    steps.push({ done: m3.length === 0, missing: m3 });

    const m4: string[] = [];
    const r1Arp = new Set(r1.arpTable.map((e) => e.ip));
    const r2Arp = new Set(r2.arpTable.map((e) => e.ip));
    const r3Arp = new Set(r3.arpTable.map((e) => e.ip));
    // Step 4 is "examine the caches" — the tables are already right after
    // step 3, so the step also requires actually running the show command
    // on each router (see showHistory, recorded by the ARP show handlers).
    for (const [id, rt] of [['R1', r1], ['R2', r2], ['R3', r3]] as const) {
        if (!rt.showHistory.includes('arp')) {
            m4.push(`${id}: run show ip arp to examine the cache`);
        }
    }
    if (!r1Arp.has('10.10.10.2')) {
        m4.push('R1: 10.10.10.2 is not in the ARP cache yet — ping R2 by hostname first');
    }
    if (!r1Arp.has('10.10.10.10')) {
        m4.push('R1: 10.10.10.10 (the DNS server) is not in the ARP cache yet — the DNS query creates it');
    }
    if (r1Arp.has('10.10.20.1')) {
        m4.push('R1: 10.10.20.1 should NOT be in the ARP cache — ARP is not forwarded by routers');
    }
    if (!r2Arp.has('10.10.10.1')) {
        m4.push('R2: 10.10.10.1 is not in the ARP cache yet');
    }
    if (!r2Arp.has('10.10.20.1')) {
        m4.push('R2: 10.10.20.1 is not in the ARP cache yet');
    }
    if (!r3Arp.has('10.10.20.2')) {
        m4.push('R3: 10.10.20.2 is not in the ARP cache yet');
    }
    if (r3Arp.has('10.10.10.1') || r3Arp.has('10.10.10.2')) {
        m4.push('R3: only its own subnet should be in the ARP cache — no 10.10.10.x entries');
    }
    steps.push({ done: m4.length === 0, missing: m4 });

    return steps;
}

export const LAB_STEPS_DHCP = [
    { title: 'DHCP client on the outside', hint: 'G0/0 gets its address from the ISP: ip address dhcp, then no shutdown.' },
    { title: 'DHCP server for the LAN', hint: 'Exclude 10.10.10.1–10, pool Flackbox, default-router 10.10.10.1, dns-server 10.10.20.10, network 10.10.10.0/24.' },
    { title: 'Lease addresses to the PCs', hint: 'From each PC: ipconfig /renew — PC1 gets .11, PC2 gets .12.' },
    { title: 'Verify the bindings on R1', hint: 'show ip dhcp binding lists both leases; show ip dhcp pool counts them.' },
    { title: 'Clean up the local pool', hint: 'no ip dhcp pool Flackbox + no ip dhcp excluded-address, then ipconfig /release on both PCs — a renew now fails.' },
    { title: 'Relay to the external server', hint: 'ip helper-address 10.10.20.10 on G0/1, then ipconfig /renew on both PCs — the leases come back, from the server at 10.10.20.10.' }
];

export function evaluateDhcp(r1: RouterState, pc1: PcState, pc2: PcState): StepEval[] {
    const steps: StepEval[] = [];

    // Step 1 — DHCP client on G0/0.
    const m1: string[] = [];
    const g00 = r1.interfaces['G0/0'];
    if (!g00.dhcpClient) {
        m1.push('R1: G0/0 is not a DHCP client (ip address dhcp)');
    }
    if (g00.ip !== DHCP_CLIENT_IP || g00.mask !== DHCP_CLIENT_MASK) {
        m1.push(`R1: G0/0 is ${g00.ip ?? 'unaddressed'} (expected ${DHCP_CLIENT_IP} from the ISP)`);
    }
    if (g00.dhcpServer !== DHCP_CLIENT_SERVER) {
        m1.push(`R1: DHCP server is ${g00.dhcpServer ?? 'unknown'} (expected ${DHCP_CLIENT_SERVER})`);
    }
    if (g00.shutdown) {
        m1.push('R1: G0/0 is shut down');
    }
    steps.push({ done: m1.length === 0, missing: m1.map((x) => `Step 1 — ${x}`) });

    // Step 2 — DHCP server pool. History-based: the pool is deleted in
    // step 5, so a fully configured pool counts once it existed. The
    // missing messages still describe the current state, so a user who
    // never built the pool gets told what is missing.
    const m2: string[] = [];
    if (!r1.dhcpHistory.poolComplete) {
        const pool = r1.dhcpPools['Flackbox'];
        if (!pool) {
            m2.push('R1: DHCP pool Flackbox does not exist');
        } else {
            if (pool.network !== '10.10.10.0' || pool.mask !== '255.255.255.0') {
                m2.push(`R1: pool network is ${pool.network ?? 'not set'} ${pool.mask ?? ''} (expected 10.10.10.0 255.255.255.0)`);
            }
            if (pool.defaultRouter !== '10.10.10.1') {
                m2.push(`R1: pool default-router is ${pool.defaultRouter ?? 'not set'} (expected 10.10.10.1)`);
            }
            if (!pool.dnsServers.includes('10.10.20.10')) {
                m2.push('R1: pool dns-server is not 10.10.20.10');
            }
            if (pool.leaseDays !== null && pool.leaseDays !== 1) {
                m2.push(`R1: pool lease is ${pool.leaseDays} days (expected 1, the default)`);
            }
        }
        const excl = r1.dhcpExcluded.some((r) => r.first === '10.10.10.1' && r.last === '10.10.10.10');
        if (!excl) {
            m2.push('R1: 10.10.10.1–10 are not excluded (ip dhcp excluded-address 10.10.10.1 10.10.10.10)');
        }
    }
    steps.push({ done: m2.length === 0, missing: m2.map((x) => `Step 2 — ${x}`) });

    // Step 3 — the PCs held leases from the pool (.11/.12: the first free
    // addresses once .1–.10 are excluded). History-based for the same
    // reason — the leases are released in step 5.
    const m3: string[] = [];
    if (!r1.dhcpHistory.leasedIps.includes('10.10.10.11')) {
        m3.push(`PC1 never leased 10.10.10.11 (currently ${pc1.ip || 'no address'} — run ipconfig /renew while the pool exists)`);
    }
    if (!r1.dhcpHistory.leasedIps.includes('10.10.10.12')) {
        m3.push(`PC2 never leased 10.10.10.12 (currently ${pc2.ip || 'no address'} — run ipconfig /renew while the pool exists)`);
    }
    steps.push({ done: m3.length === 0, missing: m3.map((x) => `Step 3 — ${x}`) });

    // Step 4 — R1's binding table listed both leases at the same time.
    const m4: string[] = [];
    if (!r1.dhcpHistory.leasedIps.includes('10.10.10.11') || !r1.dhcpHistory.leasedIps.includes('10.10.10.12') || r1.dhcpHistory.maxSimultaneousBindings < 2) {
        m4.push('R1: the binding table never held both 10.10.10.11 and 10.10.10.12 at once (renew on both PCs while the pool exists)');
    }
    steps.push({ done: m4.length === 0, missing: m4.map((x) => `Step 4 — ${x}`) });

    // Step 5 — the local pool is gone and the PCs released their leases.
    // The releases are history (a release while no pool was configured);
    // the pool and excluded ranges must still be gone now.
    const m5: string[] = [];
    if (Object.keys(r1.dhcpPools).length > 0) {
        m5.push(`R1: DHCP pool(s) still configured (${Object.keys(r1.dhcpPools).join(', ')})`);
    }
    if (r1.dhcpExcluded.length > 0) {
        m5.push('R1: excluded-address range(s) still configured');
    }
    if (!r1.dhcpHistory.releasedWithNoPool) {
        m5.push('No PC released its lease after the pool was removed (run ipconfig /release on both PCs)');
    }
    steps.push({ done: m5.length === 0, missing: m5.map((x) => `Step 5 — ${x}`) });

    // Step 6 — relay: helper-address set and both PCs leased again, this
    // time from the external server. The relay addresses are .2/.3 (first
    // free in the external server's scope — it has no excluded range), so
    // only the server matters here, not the exact address.
    const m6: string[] = [];
    const g01 = r1.interfaces['G0/1'];
    if (g01.helperAddress !== '10.10.20.10') {
        m6.push(`R1: G0/1 helper-address is ${g01.helperAddress ?? 'not set'} (expected 10.10.20.10)`);
    }
    if (!pc1.ip || pc1.dhcpServerIp !== '10.10.20.10') {
        m6.push(`PC1: no lease from the external server (has ${pc1.ip || 'none'} via ${pc1.dhcpServerIp ?? 'none'})`);
    }
    if (!pc2.ip || pc2.dhcpServerIp !== '10.10.20.10') {
        m6.push(`PC2: no lease from the external server (has ${pc2.ip || 'none'} via ${pc2.dhcpServerIp ?? 'none'})`);
    }
    steps.push({ done: m6.length === 0, missing: m6.map((x) => `Step 6 — ${x}`) });

    return steps;
}

export const LAB_STEPS_HSRP = [
    { title: 'Basic HSRP', hint: 'G0/1 addressed (.2 on R1, .3 on R2), standby 1 ip 10.10.10.1 on both — configure R2 first so it comes up active.' },
    { title: 'Verify the election and the gateway', hint: 'show standby on both routers; from PC1, ping the virtual IP 10.10.10.1 and SP1 at 203.0.113.1.' },
    { title: 'Raise R1’s priority', hint: 'standby 1 priority 110 on R1 — R2 stays active, because there is no preempt yet.' },
    { title: 'Preempt — and track the uplink', hint: 'standby 1 preempt on R1 (R1 takes over), then standby 1 track g0/0 on both routers.' },
    { title: 'Failover via tracking', hint: 'Shut R1 G0/0: its priority drops to 100 and R2 takes over. Bring G0/0 back up and R1 preempts back.' },
    { title: 'Failover via interface down', hint: 'Shut R1 G0/1: R2 takes over and the PC ping keeps working. Bring G0/1 back up and R1 preempts back.' }
];

function hsrpGroupOf(rt: RouterState, iface: string, group: number): HsrpGroupState | null {
    return rt.interfaces[iface]?.hsrp[group] ?? null;
}

export function evaluateHsrp(r1: RouterState, r2: RouterState, pc1: PcState): StepEval[] {
    const all = { R1: r1, R2: r2 };
    const steps: StepEval[] = [];

    // Step 1 — basic HSRP on both routers.
    const m1: string[] = [];
    for (const [rt, ip] of [
        [r1, '10.10.10.2'],
        [r2, '10.10.10.3']
    ] as const) {
        const st = rt.interfaces['G0/1'];
        if (st.ip !== ip || st.mask !== '255.255.255.0') {
            m1.push(`${rt.id}: G0/1 is ${st.ip ?? 'unaddressed'} ${st.mask ?? ''} (expected ${ip} 255.255.255.0)`);
        }
        if (st.shutdown) {
            m1.push(`${rt.id}: G0/1 is shut down`);
        }
        const g = hsrpGroupOf(rt, 'G0/1', 1);
        if (!g || g.virtualIp !== '10.10.10.1') {
            m1.push(`${rt.id}: standby 1 ip is ${g?.virtualIp ?? 'not set'} (expected 10.10.10.1)`);
        }
    }
    steps.push({ done: m1.length === 0, missing: m1.map((x) => `Step 1 — ${x}`) });

    // Step 2 — an active router exists and it can reach SP1.
    const m2: string[] = [];
    const active = hsrpActiveRouter(all, '10.10.10.1');
    if (!active) {
        m2.push('No router is active for group 1 (both G0/1 interfaces must be up with standby 1 ip 10.10.10.1)');
    } else if (!lookupRoute(active, all, '203.0.113.1')) {
        m2.push(`${active.id}: the active router has no route to SP1 (203.0.113.1)`);
    }
    if (pc1.gateway !== '10.10.10.1') {
        m2.push(`PC1: gateway is ${pc1.gateway || 'none'} (expected the virtual IP 10.10.10.1)`);
    }
    steps.push({ done: m2.length === 0, missing: m2.map((x) => `Step 2 — ${x}`) });

    // Step 3 — R1 priority 110, but R2 still active (no preempt yet). The
    // proof is observed history, not the current state: R1 stood by while
    // outranking the active router, which only happens without preempt.
    // (Checked this way because step 4's preempt makes R1 active, so the
    // live state can no longer show it.)
    const m3: string[] = [];
    if ((hsrpGroupOf(r1, 'G0/1', 1)?.priority ?? 100) !== 110) {
        m3.push(`R1: priority is ${hsrpGroupOf(r1, 'G0/1', 1)?.priority ?? 100} (expected 110)`);
    }
    if (!hsrpGroupOf(r1, 'G0/1', 1)?.sawHigherPriorityStandby) {
        m3.push('R1 was never observed standing by at a higher priority than the active router — set priority 110 before enabling preempt, so R2 stays active first');
    }
    steps.push({ done: m3.length === 0, missing: m3.map((x) => `Step 3 — ${x}`) });

    // Step 4 — preempt on R1 (R1 active) + track G0/0 on both.
    const m4: string[] = [];
    if (!hsrpGroupOf(r1, 'G0/1', 1)?.preempt) {
        m4.push('R1: standby 1 preempt is not configured');
    }
    const active4 = hsrpActiveRouter(all, '10.10.10.1');
    if (active4 && active4.id !== 'R1') {
        m4.push(`Active router is ${active4.id} (expected R1 after preempt)`);
    }
    for (const rt of [r1, r2]) {
        if (!hsrpGroupOf(rt, 'G0/1', 1)?.tracked.some((t) => t.iface === 'G0/0')) {
            m4.push(`${rt.id}: standby 1 track g0/0 is not configured`);
        }
    }
    steps.push({ done: m4.length === 0, missing: m4.map((x) => `Step 4 — ${x}`) });

    // Step 5 — the tracking failover happened: both routers changed state
    // at least 3 times (config, preempt takeover, track failover) and R1 is
    // active again after G0/0 came back up.
    const m5: string[] = [];
    const r1g = hsrpGroupOf(r1, 'G0/1', 1);
    const r2g = hsrpGroupOf(r2, 'G0/1', 1);
    if ((r1g?.stateChanges ?? 0) < 3 || (r2g?.stateChanges ?? 0) < 3) {
        m5.push(`No tracking failover seen yet (R1 ${r1g?.stateChanges ?? 0} state changes, R2 ${r2g?.stateChanges ?? 0} — shut R1 G0/0, watch R2 take over, then bring G0/0 back up)`);
    }
    const active5 = hsrpActiveRouter(all, '10.10.10.1');
    if (active5 && active5.id !== 'R1') {
        m5.push(`Active router is ${active5.id} (expected R1 again after G0/0 came back up)`);
    }
    if (r1.interfaces['G0/0'].shutdown) {
        m5.push('R1: G0/0 is still shut down — bring it back up to finish the failover test');
    }
    steps.push({ done: m5.length === 0, missing: m5.map((x) => `Step 5 — ${x}`) });

    // Step 6 — the interface failover happened: both routers changed state
    // at least 5 times, and R1 is active again after G0/1 came back up.
    const m6: string[] = [];
    if ((r1g?.stateChanges ?? 0) < 5 || (r2g?.stateChanges ?? 0) < 5) {
        m6.push(`No interface failover seen yet (R1 ${r1g?.stateChanges ?? 0} state changes, R2 ${r2g?.stateChanges ?? 0} — shut R1 G0/1, watch R2 take over, then bring G0/1 back up)`);
    }
    const active6 = hsrpActiveRouter(all, '10.10.10.1');
    if (active6 && active6.id !== 'R1') {
        m6.push(`Active router is ${active6.id} (expected R1 again after G0/1 came back up)`);
    }
    if (r1.interfaces['G0/1'].shutdown) {
        m6.push('R1: G0/1 is still shut down — bring it back up to finish the failover test');
    }
    steps.push({ done: m6.length === 0, missing: m6.map((x) => `Step 6 — ${x}`) });

    return steps;
}

export const LAB_STEPS_IPV6 = [
    { title: 'Global unicast addresses', hint: '2001:db8::1/64 and 2001:db8:0:1::1/64 on R1, matching pairs on R2/R3; PC1/PC2 use eui-64.' },
    { title: 'Link-local addresses', hint: 'FE80::1 on both R1 interfaces, FE80::2 on R2, FE80::3 on R3.' },
    { title: 'Default routes on the PCs', hint: 'PC1: ipv6 route ::/0 2001:db8::1; PC2: ipv6 route ::/0 2001:db8:0:3::1.' },
    { title: 'Enable IPv6 routing — and give R2 its way back', hint: 'R2: ipv6 route 2001:db8::/64 2001:db8:0:1::1, then ipv6 unicast-routing on R1, R2 and R3 — without it the routers will not forward.' },
    { title: 'Static routes for full reachability', hint: 'R1 via R2 to 0:2 and 0:3; R2 via R3 to 0:3; R3 via R2 to ::/64 and 0:1.' },
    { title: 'Prove it', hint: 'From PC1: ping PC2’s IPv6 address — it answers only when every static route and unicast-routing are in place.' }
];

function ipv6IfaceMissing(rt: RouterState, iface: string, addr: string, prefix: number): string[] {
    const st = rt.interfaces[iface];
    if (!st) {
        return [`${rt.id}: interface ${iface} does not exist`];
    }
    const m: string[] = [];
    if (!st.ipv6Addr || normalizeIpv6(st.ipv6Addr) !== normalizeIpv6(addr) || st.ipv6Prefix !== prefix) {
        m.push(`${rt.id}: ${iface} is ${st.ipv6Addr ?? 'unaddressed'}${st.ipv6Prefix !== null ? `/${st.ipv6Prefix}` : ''} (expected ${addr}/${prefix})`);
    }
    if (st.shutdown) {
        m.push(`${rt.id}: ${iface} is shut down`);
    }
    return m;
}

function ipv6RouteMissing(rt: RouterState, prefix: string, prefixLen: number, nextHop: string): string[] {
    const found = rt.ipv6Routes.some(
        (r) => r.prefix === normalizeIpv6(prefix) && r.prefixLen === prefixLen && r.nextHop === normalizeIpv6(nextHop)
    );
    return found ? [] : [`${rt.id}: missing ipv6 route ${prefix}/${prefixLen} ${nextHop}`];
}

export function evaluateIpv6(r1: RouterState, r2: RouterState, r3: RouterState, pc1: RouterState, pc2: RouterState): StepEval[] {
    const steps: StepEval[] = [];

    // Step 1 — global unicast addresses everywhere.
    const m1: string[] = [];
    m1.push(...ipv6IfaceMissing(r1, 'G0/1', '2001:db8::1', 64));
    m1.push(...ipv6IfaceMissing(r1, 'G0/0', '2001:db8:0:1::1', 64));
    m1.push(...ipv6IfaceMissing(r2, 'G0/0', '2001:db8:0:1::2', 64));
    m1.push(...ipv6IfaceMissing(r2, 'G0/1', '2001:db8:0:2::2', 64));
    m1.push(...ipv6IfaceMissing(r3, 'G0/0', '2001:db8:0:2::1', 64));
    m1.push(...ipv6IfaceMissing(r3, 'G0/1', '2001:db8:0:3::1', 64));
    m1.push(...ipv6IfaceMissing(pc1, 'G0/0', '2001:db8::201:42ff:febb:1010', 64));
    m1.push(...ipv6IfaceMissing(pc2, 'G0/0', '2001:db8:0:3:201:42ff:febb:1020', 64));
    steps.push({ done: m1.length === 0, missing: m1.map((x) => `Step 1 — ${x}`) });

    // Step 2 — manual link-local addresses on R1/R2/R3.
    const m2: string[] = [];
    for (const [rt, ll] of [
        [r1, 'FE80::1'],
        [r2, 'FE80::2'],
        [r3, 'FE80::3']
    ] as const) {
        for (const iface of ['G0/0', 'G0/1']) {
            const st = rt.interfaces[iface];
            if (!st.ipv6LinkLocal || normalizeIpv6(st.ipv6LinkLocal) !== normalizeIpv6(ll)) {
                m2.push(`${rt.id}: ${iface} link-local is ${st.ipv6LinkLocal ?? 'not set'} (expected ${ll})`);
            }
        }
    }
    steps.push({ done: m2.length === 0, missing: m2.map((x) => `Step 2 — ${x}`) });

    // Step 3 — IPv6 default routes on the PCs.
    const m3: string[] = [];
    m3.push(...ipv6RouteMissing(pc1, '::', 0, '2001:db8::1'));
    m3.push(...ipv6RouteMissing(pc2, '::', 0, '2001:db8:0:3::1'));
    steps.push({ done: m3.length === 0, missing: m3.map((x) => `Step 3 — ${x}`) });

    // Step 4 — ipv6 unicast-routing on all three routers, plus R2's route
    // back to 2001:db8::/64 (the pack's step 20) — without that return
    // route, PC1's ping to R2 has no way home even with routing on.
    const m4: string[] = [];
    for (const rt of [r1, r2, r3]) {
        if (!rt.ipv6UnicastRouting) {
            m4.push(`${rt.id}: ipv6 unicast-routing is not enabled`);
        }
    }
    m4.push(...ipv6RouteMissing(r2, '2001:db8::', 64, '2001:db8:0:1::1'));
    steps.push({ done: m4.length === 0, missing: m4.map((x) => `Step 4 — ${x}`) });

    // Step 5 — the remaining static routes for full reachability.
    const m5: string[] = [];
    m5.push(...ipv6RouteMissing(r1, '2001:db8:0:2::', 64, '2001:db8:0:1::2'));
    m5.push(...ipv6RouteMissing(r1, '2001:db8:0:3::', 64, '2001:db8:0:1::2'));
    m5.push(...ipv6RouteMissing(r2, '2001:db8:0:3::', 64, '2001:db8:0:2::1'));
    m5.push(...ipv6RouteMissing(r3, '2001:db8::', 64, '2001:db8:0:2::2'));
    m5.push(...ipv6RouteMissing(r3, '2001:db8:0:1::', 64, '2001:db8:0:2::2'));
    steps.push({ done: m5.length === 0, missing: m5.map((x) => `Step 5 — ${x}`) });

    // Step 6 — the path is really there: PC1 can reach PC2's IPv6 address
    // and back (the ping itself is the proof).
    const m6: string[] = [];
    const all = { R1: r1, R2: r2, R3: r3, PC1: pc1, PC2: pc2 };
    const pc2addr = pc2.interfaces['G0/0'].ipv6Addr;
    const pc1addr = pc1.interfaces['G0/0'].ipv6Addr;
    if (!pc2addr || !ipv6Forward(all, 'PC1', pc2addr) || !ipv6Forward(all, 'PC2', pc1addr ?? '')) {
        m6.push('PC1 cannot reach PC2 by IPv6 yet (forwarding path or return path is missing — check unicast-routing and the static routes)');
    }
    steps.push({ done: m6.length === 0, missing: m6.map((x) => `Step 6 — ${x}`) });

    return steps;
}

// ---------- Lab 10: static routes ----------

export const LAB_STEPS_STATIC_ROUTES = [
    { title: 'Address the interfaces', hint: 'All interfaces on R1/R2/R3 with the lab addresses, all up. PC1 can reach PC2; PC1 cannot reach PC3 yet.' },
    { title: 'Add the static routes', hint: 'One /24 per remote LAN on each router, next hop = the neighbor on the way there.' },
    { title: 'Summarize with one route', hint: 'Remove R1\'s two /24s and replace them with 10.1.0.0/16 via 10.0.0.2.' },
    { title: 'Longest prefix wins', hint: 'Add 10.1.2.0/24 via 10.0.3.2 on R1 — the /24 beats the /16, so PC3 traffic takes the direct link.' },
    { title: 'Floating static as backup', hint: 'Add 10.1.2.0/24 via 10.0.0.2 AD 200, shut G0/3 to watch it take over, then bring G0/3 back up.' },
    { title: 'Default routes and load balancing', hint: 'Address R3 G0/3 (203.0.113.1), then a default on each router — two on R1.' }
];

function staticRouteMissing(rt: RouterState, network: string, mask: string, nextHop: string, ad?: number): string[] {
    const found = rt.staticRoutes.some(
        (s) => s.network === network && s.mask === mask && s.nextHop === nextHop && (ad === undefined || (s.ad ?? 1) === ad)
    );
    return found ? [] : [`${rt.id}: missing ip route ${network} ${mask} ${nextHop}${ad !== undefined ? ` ${ad}` : ''}`];
}

function installedRouteMissing(rt: RouterState, all: Record<string, RouterState>, kind: 'S' | 'R' | 'D', network: string, mask: string, nextHop?: string): string[] {
    const found = allRoutes(rt, all).some(
        (r) => r.kind === kind && r.network === network && r.mask === mask && (nextHop === undefined || r.nextHop === nextHop)
    );
    return found ? [] : [`${rt.id}: no ${kind} route for ${network}/${prefixLen(mask)}${nextHop ? ` via ${nextHop}` : ''} in the table`];
}

export function evaluateStaticRoutes(r1: RouterState, r2: RouterState, r3: RouterState): StepEval[] {
    const steps: StepEval[] = [];
    const all = { R1: r1, R2: r2, R3: r3 };

    // Step 1 — every interface addressed and up (R3 G0/3 comes in step 6).
    const m1: string[] = [];
    m1.push(...ifaceMissing(r1, 'G0/0', '10.0.1.1', '255.255.255.0'));
    m1.push(...ifaceMissing(r1, 'G0/1', '10.0.2.1', '255.255.255.0'));
    m1.push(...ifaceMissing(r1, 'G0/2', '10.0.0.1', '255.255.255.0'));
    m1.push(...ifaceMissing(r1, 'G0/3', '10.0.3.1', '255.255.255.0'));
    m1.push(...ifaceMissing(r2, 'G0/0', '10.0.0.2', '255.255.255.0'));
    m1.push(...ifaceMissing(r2, 'G0/1', '10.1.0.2', '255.255.255.0'));
    m1.push(...ifaceMissing(r3, 'G0/0', '10.1.0.1', '255.255.255.0'));
    m1.push(...ifaceMissing(r3, 'G0/1', '10.0.3.2', '255.255.255.0'));
    m1.push(...ifaceMissing(r3, 'G0/2', '10.1.2.1', '255.255.255.0'));
    steps.push({ done: m1.length === 0, missing: m1.map((x) => `Step 1 — ${x}`) });

    // Step 2 — the /24 statics on all three routers, and the PC1->PC3
    // path is really there (forward + return). Step 3 removes these
    // routes, so the observed milestone (recorded the moment all ten
    // were in place with a working path) is what counts once done.
    const m2: string[] = [];
    m2.push(...staticRouteMissing(r1, '10.1.0.0', '255.255.255.0', '10.0.0.2'));
    m2.push(...staticRouteMissing(r1, '10.1.2.0', '255.255.255.0', '10.0.0.2'));
    m2.push(...staticRouteMissing(r2, '10.0.1.0', '255.255.255.0', '10.0.0.1'));
    m2.push(...staticRouteMissing(r2, '10.0.2.0', '255.255.255.0', '10.0.0.1'));
    m2.push(...staticRouteMissing(r2, '10.0.3.0', '255.255.255.0', '10.0.0.1'));
    m2.push(...staticRouteMissing(r2, '10.1.2.0', '255.255.255.0', '10.1.0.1'));
    m2.push(...staticRouteMissing(r3, '10.0.0.0', '255.255.255.0', '10.1.0.2'));
    m2.push(...staticRouteMissing(r3, '10.0.1.0', '255.255.255.0', '10.1.0.2'));
    m2.push(...staticRouteMissing(r3, '10.0.2.0', '255.255.255.0', '10.1.0.2'));
    m2.push(...staticRouteMissing(r3, '10.0.3.0', '255.255.255.0', '10.1.0.2'));
    if (!ipv4Forward(all, 'R1', '10.1.2.10') || !ipv4Forward(all, 'R3', '10.0.1.10')) {
        m2.push('PC1 cannot reach PC3 yet (forward or return path is missing — check the static routes)');
    }
    const done2 = r1.staticHistory.sawStep2Routes || m2.length === 0;
    steps.push({ done: done2, missing: done2 ? [] : m2.map((x) => `Step 2 — ${x}`) });

    // Step 3 — the /24s are gone from R1, the /16 summary is in, and
    // PC1 can still reach PC3 through it. Step 4 adds a /24 back, so
    // the observed milestone is what counts once done.
    const m3: string[] = [];
    const r1Remotes = allRoutes(r1, all).filter((r) => r.kind === 'S' && (r.network === '10.1.0.0' || r.network === '10.1.2.0'));
    if (r1Remotes.length > 0) {
        m3.push(`R1: the /24 statics for 10.1.0.0/24 and 10.1.2.0/24 are still in the table (remove them)`);
    }
    m3.push(...staticRouteMissing(r1, '10.1.0.0', '255.255.0.0', '10.0.0.2'));
    m3.push(...installedRouteMissing(r1, all, 'S', '10.1.0.0', '255.255.0.0', '10.0.0.2'));
    if (!ipv4Forward(all, 'R1', '10.1.2.10')) {
        m3.push('PC1 cannot reach PC3 through the summary route yet');
    }
    const done3 = r1.staticHistory.sawSummaryRoute || m3.length === 0;
    steps.push({ done: done3, missing: done3 ? [] : m3.map((x) => `Step 3 — ${x}`) });

    // Step 4 — the /24 via the direct link beats the /16 (longest prefix).
    const m4: string[] = [];
    m4.push(...staticRouteMissing(r1, '10.1.2.0', '255.255.255.0', '10.0.3.2'));
    const best = lookupRoute(r1, all, '10.1.2.10');
    if (!best || best.network !== '10.1.2.0' || best.mask !== '255.255.255.0' || best.nextHop !== '10.0.3.2') {
        m4.push('R1: the longest-prefix match for 10.1.2.10 is not the /24 via 10.0.3.2');
    }
    steps.push({ done: m4.length === 0, missing: m4.map((x) => `Step 4 — ${x}`) });

    // Step 5 — the floating static is configured, it took over while
    // G0/3 was down (observed milestone), and G0/3 is back up.
    const m5: string[] = [];
    m5.push(...staticRouteMissing(r1, '10.1.2.0', '255.255.255.0', '10.0.0.2', 200));
    if (!r1.staticHistory.sawFloatingTakeover) {
        m5.push('R1: the floating static never became the active route — shut G0/3 while it is configured and check show ip route');
    }
    if (r1.interfaces['G0/3'].shutdown) {
        m5.push('R1: G0/3 is still shut down — bring it back up (no shutdown)');
    }
    steps.push({ done: m5.length === 0, missing: m5.map((x) => `Step 5 — ${x}`) });

    // Step 6 — default routes: two equal-cost ones on R1, one each on
    // R2/R3 (R3's points at the ISP gateway 203.0.113.2).
    const m6: string[] = [];
    m6.push(...ifaceMissing(r3, 'G0/3', '203.0.113.1', '255.255.255.0'));
    m6.push(...staticRouteMissing(r1, '0.0.0.0', '0.0.0.0', '10.0.0.2'));
    m6.push(...staticRouteMissing(r1, '0.0.0.0', '0.0.0.0', '10.0.3.2'));
    m6.push(...staticRouteMissing(r2, '0.0.0.0', '0.0.0.0', '10.1.0.1'));
    m6.push(...staticRouteMissing(r3, '0.0.0.0', '0.0.0.0', '203.0.113.2'));
    const r1Defs = allRoutes(r1, all).filter((r) => r.network === '0.0.0.0' && r.mask === '0.0.0.0');
    if (r1Defs.length < 2) {
        m6.push('R1: both default routes should be installed (load-balanced) — check the next hops are reachable');
    }
    steps.push({ done: m6.length === 0, missing: m6.map((x) => `Step 6 — ${x}`) });

    return steps;
}

// ---------- Lab 11: IGP fundamentals (RIP + EIGRP) ----------

export const LAB_STEPS_IGP = [
    { title: 'RIP version 2 everywhere', hint: 'router rip, version 2, no auto-summary, network 10.0.0.0 on all three routers.' },
    { title: 'Keep RIP off the ISP link', hint: 'On R3: network 203.0.113.0, then passive-interface g0/3.' },
    { title: 'Share the default route', hint: 'On R3: a static default via 203.0.113.2, then default-information originate under RIP.' },
    { title: 'EIGRP takes over the 10.x routes', hint: 'router eigrp 100, network 10.0.0.0 on all three — check the D routes and the neighbors.' }
];

function ripMissing(rt: RouterState, version: 1 | 2, autoSummary: boolean, networks: string[]): string[] {
    const m: string[] = [];
    if (!rt.rip) {
        m.push(`${rt.id}: RIP is not running (router rip)`);
        return m;
    }
    if (rt.rip.version !== version) {
        m.push(`${rt.id}: RIP version is ${rt.rip.version} (expected ${version})`);
    }
    if (rt.rip.autoSummary !== autoSummary) {
        m.push(`${rt.id}: auto-summary is ${rt.rip.autoSummary ? 'on' : 'off'} (expected ${autoSummary ? 'on' : 'off'})`);
    }
    for (const n of networks) {
        if (!rt.rip.networks.includes(n)) {
            m.push(`${rt.id}: missing network ${n} under RIP`);
        }
    }
    return m;
}

export function evaluateIgp(r1: RouterState, r2: RouterState, r3: RouterState): StepEval[] {
    const steps: StepEval[] = [];
    const all = { R1: r1, R2: r2, R3: r3 };

    // Step 1 — RIP v2, no auto-summary, classful network on all three;
    // R1 learns the remote /24s (10.1.2.0/24 via the direct link). Step 4's
    // EIGRP displaces the RIP routes, so the observed milestone (a remote
    // RIP route was installed) is what counts once done.
    const m1: string[] = [];
    m1.push(...ripMissing(r1, 2, false, ['10.0.0.0']));
    m1.push(...ripMissing(r2, 2, false, ['10.0.0.0']));
    m1.push(...ripMissing(r3, 2, false, ['10.0.0.0']));
    if (!r1.ripHistory.sawRipRoutes) {
        m1.push(...installedRouteMissing(r1, all, 'R', '10.1.2.0', '255.255.255.0', '10.0.3.2'));
    }
    if (!ipv4Forward(all, 'R1', '10.1.2.10') || !ipv4Forward(all, 'R3', '10.0.1.10')) {
        m1.push('PC1 cannot reach PC3 over RIP yet (check the network statements and the adjacencies)');
    }
    steps.push({ done: m1.length === 0, missing: m1.map((x) => `Step 1 — ${x}`) });

    // Step 2 — R3 advertises the ISP network and keeps RIP off G0/3;
    // every router learns 203.0.113.0/24.
    const m2: string[] = [];
    if (!r3.rip?.networks.includes('203.0.113.0')) {
        m2.push('R3: missing network 203.0.113.0 under RIP');
    }
    if (!r3.rip?.passive.includes('G0/3')) {
        m2.push('R3: G0/3 is not passive-interface under RIP');
    }
    m2.push(...installedRouteMissing(r1, all, 'R', '203.0.113.0', '255.255.255.0', '10.0.3.2'));
    m2.push(...installedRouteMissing(r2, all, 'R', '203.0.113.0', '255.255.255.0', '10.1.0.1'));
    steps.push({ done: m2.length === 0, missing: m2.map((x) => `Step 2 — ${x}`) });

    // Step 3 — R3's static default + default-information originate;
    // every router gets the R* default.
    const m3: string[] = [];
    m3.push(...staticRouteMissing(r3, '0.0.0.0', '0.0.0.0', '203.0.113.2'));
    if (!r3.rip?.defaultOriginate) {
        m3.push('R3: default-information originate is not set under RIP');
    }
    m3.push(...installedRouteMissing(r1, all, 'R', '0.0.0.0', '0.0.0.0', '10.0.3.2'));
    m3.push(...installedRouteMissing(r2, all, 'R', '0.0.0.0', '0.0.0.0', '10.1.0.1'));
    steps.push({ done: m3.length === 0, missing: m3.map((x) => `Step 3 — ${x}`) });

    // Step 4 — EIGRP AS 100 on all three; the 10.x routes are D routes
    // (AD 90 beats RIP's 120) while the ISP network and the default stay R.
    const m4: string[] = [];
    for (const rt of [r1, r2, r3]) {
        if (!rt.eigrp) {
            m4.push(`${rt.id}: EIGRP is not running (router eigrp 100)`);
            continue;
        }
        if (rt.eigrp.as !== 100) {
            m4.push(`${rt.id}: EIGRP AS is ${rt.eigrp.as} (expected 100)`);
        }
        if (!rt.eigrp.networks.includes('10.0.0.0')) {
            m4.push(`${rt.id}: missing network 10.0.0.0 under EIGRP`);
        }
    }
    m4.push(...installedRouteMissing(r1, all, 'D', '10.1.2.0', '255.255.255.0', '10.0.3.2'));
    m4.push(...installedRouteMissing(r1, all, 'D', '10.1.0.0', '255.255.255.0', '10.0.0.2'));
    m4.push(...installedRouteMissing(r1, all, 'R', '203.0.113.0', '255.255.255.0', '10.0.3.2'));
    m4.push(...installedRouteMissing(r1, all, 'R', '0.0.0.0', '0.0.0.0', '10.0.3.2'));
    steps.push({ done: m4.length === 0, missing: m4.map((x) => `Step 4 — ${x}`) });

    return steps;
}

// ---------- Lab 12: device security ----------

export const LAB_STEPS_DEVICE_SECURITY = [
    { title: 'Enable secret + password encryption', hint: 'enable password Flackbox2, then enable secret Flackbox1, then service password-encryption.' },
    { title: 'Lock the lines down', hint: 'exec-timeout 15 on console + VTY, ACL 1 permit host 10.0.0.10, VTY login + password Flackbox3 + access-class 1 in, banner login.' },
    { title: 'Local users and AAA', hint: 'username admin secret Flackbox4, line vty login local, aaa new-model, aaa authentication login default local.' },
    { title: 'Turn on SSH', hint: 'ip domain-name flackbox.com, crypto key generate rsa modulus 768, ip ssh version 2, VTY transport input ssh.' },
    { title: 'Prove it from the PCs', hint: 'Telnet from PC1 is closed (SSH-only), SSH from PC1 as admin works, telnet/SSH from PC2 is refused by the ACL.' },
    { title: 'Console login', hint: 'line console 0, login, password Flackbox5 — then reconnect and log in.' },
    { title: 'Time sync + the switch', hint: 'clock timezone PST -8 and ntp server 10.0.1.100 on R1; SW2 gets a management IP and a default gateway.' }
];

export function evaluateDeviceSecurity(r1: RouterState, sw2: SwitchState): StepEval[] {
    const steps: StepEval[] = [];

    // Step 1 — the secret and the password are separate; encryption on.
    const m1: string[] = [];
    if (r1.enablePassword !== 'Flackbox2') {
        m1.push(`R1: enable password is ${r1.enablePassword ?? 'not set'} (expected Flackbox2)`);
    }
    if (r1.enableSecret !== 'Flackbox1') {
        m1.push(`R1: enable secret is ${r1.enableSecret ?? 'not set'} (expected Flackbox1)`);
    }
    if (!r1.passwordEncryption) {
        m1.push('R1: service password-encryption is not enabled');
    }
    steps.push({ done: m1.length === 0, missing: m1.map((x) => `Step 1 — ${x}`) });

    // Step 2 — timeouts, VTY password + ACL + banner.
    const m2: string[] = [];
    if (r1.consoleExecTimeout !== 15) {
        m2.push(`R1: console exec-timeout is ${r1.consoleExecTimeout ?? 'default'} (expected 15)`);
    }
    if (r1.vtyExecTimeout !== 15) {
        m2.push(`R1: VTY exec-timeout is ${r1.vtyExecTimeout ?? 'default'} (expected 15)`);
    }
    const acl1 = aclFindEntry(r1, 1, { action: 'permit', src: '10.0.0.10', srcWildcard: '0.0.0.0' });
    if (!acl1) {
        m2.push('R1: ACL 1 is missing permit host 10.0.0.10');
    }
    if (!r1.vtyLogin) {
        m2.push('R1: VTY login is not enabled');
    }
    if (r1.vtyPassword !== 'Flackbox3') {
        m2.push(`R1: VTY password is ${r1.vtyPassword ?? 'not set'} (expected Flackbox3)`);
    }
    if (r1.vtyAccessClass !== 1) {
        m2.push(`R1: VTY access-class is ${r1.vtyAccessClass ?? 'not set'} (expected 1 in)`);
    }
    if (r1.bannerLogin !== 'Authorised users only') {
        m2.push(`R1: login banner is ${r1.bannerLogin ?? 'not set'} (expected "Authorised users only")`);
    }
    steps.push({ done: m2.length === 0, missing: m2.map((x) => `Step 2 — ${x}`) });

    // Step 3 — local user, VTY login local, AAA.
    const m3: string[] = [];
    if (r1.localUsers['admin'] !== 'Flackbox4') {
        m3.push(`R1: username admin is ${r1.localUsers['admin'] ? 'set with a different secret' : 'not set'} (expected secret Flackbox4)`);
    }
    if (!r1.vtyLoginLocal) {
        m3.push('R1: VTY login local is not enabled');
    }
    if (!r1.aaaEnabled) {
        m3.push('R1: aaa new-model is not enabled');
    }
    if (r1.aaaAuthLoginDefault !== 'local') {
        m3.push('R1: aaa authentication login default local is not set');
    }
    steps.push({ done: m3.length === 0, missing: m3.map((x) => `Step 3 — ${x}`) });

    // Step 4 — SSH fully enabled.
    const m4: string[] = [];
    if (r1.domainName !== 'flackbox.com') {
        m4.push(`R1: domain-name is ${r1.domainName ?? 'not set'} (expected flackbox.com)`);
    }
    if (r1.rsaKeyBits !== 768) {
        m4.push(`R1: RSA key is ${r1.rsaKeyBits ? `${r1.rsaKeyBits} bits` : 'not generated'} (expected 768)`);
    }
    if (r1.sshVersion !== 2) {
        m4.push(`R1: SSH version is ${r1.sshVersion ?? 'not set'} (expected 2)`);
    }
    if (r1.vtyTransport !== 'ssh') {
        m4.push(`R1: VTY transport input is ${r1.vtyTransport} (expected ssh)`);
    }
    steps.push({ done: m4.length === 0, missing: m4.map((x) => `Step 4 — ${x}`) });

    // Step 5 — the remote-access proofs (observed milestones from pc.ts).
    const m5: string[] = [];
    if (!r1.remoteAccessHistory.telnetBlockedSshOnly) {
        m5.push('Telnet from PC1 has not been tried yet — it should be closed by the remote host (SSH-only transport)');
    }
    if (!r1.remoteAccessHistory.sshLoginOk) {
        m5.push('No successful SSH login from PC1 as admin yet');
    }
    if (!r1.remoteAccessHistory.remoteRefused) {
        m5.push('No refused connection from PC2 yet — telnet or SSH from PC2 should be refused by ACL 1');
    }
    steps.push({ done: m5.length === 0, missing: m5.map((x) => `Step 5 — ${x}`) });

    // Step 6 — console login with a password.
    const m6: string[] = [];
    if (!r1.consoleLogin) {
        m6.push('R1: console login is not enabled');
    }
    if (r1.consolePassword !== 'Flackbox5') {
        m6.push(`R1: console password is ${r1.consolePassword ?? 'not set'} (expected Flackbox5)`);
    }
    steps.push({ done: m6.length === 0, missing: m6.map((x) => `Step 6 — ${x}`) });

    // Step 7 — NTP on R1; SW2 reachable for management.
    const m7: string[] = [];
    if (r1.clockTimezone?.name !== 'PST' || r1.clockTimezone?.offset !== -8) {
        m7.push(`R1: clock timezone is ${r1.clockTimezone ? `${r1.clockTimezone.name} ${r1.clockTimezone.offset}` : 'not set'} (expected PST -8)`);
    }
    if (!r1.ntpServers.includes('10.0.1.100')) {
        m7.push('R1: ntp server 10.0.1.100 is not configured');
    }
    const svi = sw2.svis[1];
    if (!svi || svi.ip !== '10.0.1.50' || svi.mask !== '255.255.255.0') {
        m7.push(`SW2: interface vlan 1 is ${svi?.ip ?? 'unaddressed'} (expected 10.0.1.50 255.255.255.0)`);
    }
    if (sw2.defaultGateway !== '10.0.1.1') {
        m7.push(`SW2: default-gateway is ${sw2.defaultGateway ?? 'not set'} (expected 10.0.1.1)`);
    }
    steps.push({ done: m7.length === 0, missing: m7.map((x) => `Step 7 — ${x}`) });

    return steps;
}

// ---------- Lab 13: device management ----------

export const LAB_STEPS_DEVICE_MANAGEMENT = [
    { title: 'Sync the clock with NTP', hint: 'clock timezone PST -8, ntp server 10.0.1.100 — then show ntp status.' },
    { title: 'SNMP and syslog', hint: 'Two communities (Flackbox1 ro, Flackbox2 rw), logging 10.0.0.100, logging trap debugging — then flap G0/1 to generate a message.' },
    { title: 'Save and back up', hint: 'copy running-config startup-config, copy running-config flash (Backup-1), copy running-config tftp (Backup-2).' },
    { title: 'Erase and restore', hint: 'write erase, copy tftp running-config (restores Backup-2), copy running-config startup-config, config-register 0x2102.' },
    { title: 'Verify everything', hint: 'show version, show flash, show ntp status, show logging — every service still reports the right state.' }
];

export function evaluateDeviceManagement(r1: RouterState, all: Record<string, RouterState>): StepEval[] {
    const steps: StepEval[] = [];

    // Step 1 — timezone + NTP server, and the clock is actually synced.
    const m1: string[] = [];
    if (r1.clockTimezone?.name !== 'PST' || r1.clockTimezone?.offset !== -8) {
        m1.push(`R1: clock timezone is ${r1.clockTimezone ? `${r1.clockTimezone.name} ${r1.clockTimezone.offset}` : 'not set'} (expected PST -8)`);
    }
    if (!r1.ntpServers.includes('10.0.1.100')) {
        m1.push('R1: ntp server 10.0.1.100 is not configured');
    }
    if (!ntpSynchronized(r1, all)) {
        m1.push('R1: the clock is not synchronized — the NTP server must be on a connected, up network');
    }
    steps.push({ done: m1.length === 0, missing: m1.map((x) => `Step 1 — ${x}`) });

    // Step 2 — SNMP communities + syslog host/trap, and at least one
    // message actually logged (the G0/1 flap).
    const m2: string[] = [];
    const ro = r1.snmpCommunities.find((c) => c.name === 'Flackbox1' && c.access === 'ro');
    const rw = r1.snmpCommunities.find((c) => c.name === 'Flackbox2' && c.access === 'rw');
    if (!ro) {
        m2.push('R1: snmp-server community Flackbox1 RO is not set');
    }
    if (!rw) {
        m2.push('R1: snmp-server community Flackbox2 RW is not set');
    }
    if (r1.loggingHost !== '10.0.0.100') {
        m2.push(`R1: logging host is ${r1.loggingHost ?? 'not set'} (expected 10.0.0.100)`);
    }
    if (r1.loggingTrap !== 'debugging') {
        m2.push(`R1: logging trap is ${r1.loggingTrap ?? 'informational (default)'} (expected debugging)`);
    }
    if (r1.syslogMessages.length === 0) {
        m2.push('R1: no syslog messages recorded yet — shut and re-open G0/1 while the logging host is set');
    }
    steps.push({ done: m2.length === 0, missing: m2.map((x) => `Step 2 — ${x}`) });

    // Step 3 — saved + backed up in both places.
    const m3: string[] = [];
    if (!r1.startupSaved) {
        m3.push('R1: the running config has not been saved to startup-config');
    }
    if (!r1.flashFiles.some((f) => f.name === 'Backup-1')) {
        m3.push('R1: Backup-1 is not in flash (copy running-config flash)');
    }
    if (!r1.tftpFiles['Backup-2']) {
        m3.push('R1: Backup-2 is not on the TFTP server (copy running-config tftp)');
    }
    steps.push({ done: m3.length === 0, missing: m3.map((x) => `Step 3 — ${x}`) });

    // Step 4 — erased, restored from TFTP, re-saved, register set.
    const m4: string[] = [];
    if (!r1.tftpRestored) {
        m4.push('R1: no restore from TFTP yet (copy tftp running-config after the erase)');
    }
    if (!r1.startupSaved) {
        m4.push('R1: the restored config has not been saved to startup-config');
    }
    if (r1.configRegister !== '0x2102') {
        m4.push(`R1: config-register is ${r1.configRegister} (expected 0x2102)`);
    }
    steps.push({ done: m4.length === 0, missing: m4.map((x) => `Step 4 — ${x}`) });

    // Step 5 — verify: the end state still reports everything right.
    const m5: string[] = [];
    if (r1.configRegister !== '0x2102') {
        m5.push(`R1: config-register is ${r1.configRegister} (expected 0x2102)`);
    }
    if (!r1.flashFiles.some((f) => f.name === 'Backup-1')) {
        m5.push('R1: Backup-1 is missing from flash');
    }
    if (!ntpSynchronized(r1, all)) {
        m5.push('R1: the clock is no longer synchronized');
    }
    if (r1.loggingHost !== '10.0.0.100' || r1.syslogMessages.length === 0) {
        m5.push('R1: syslog is not reporting (check the logging host and the logged messages)');
    }
    steps.push({ done: m5.length === 0, missing: m5.map((x) => `Step 5 — ${x}`) });

    return steps;
}
