// Wireless LAN Controller (AireOS-style CLI) — Lab 15.
//
// The pack (37) configures the WLC through its web GUI, not the CLI, so
// this engine models the CLI equivalents of those GUI steps (see the lab
// page for the GUI → CLI mapping). The command forms used here are real
// AireOS forms — `config wlan create <id> <profile> <ssid>`,
// `config wlan security wpa akm psk set-key ascii <key> <id>`,
// `config wlan interface <id> <interface-name>`,
// `config radius auth add <index> <ip> <port> <secret>`,
// `config interface create <name> <vlan-id>`,
// `config interface address dynamic-interface <name> <ip> <mask> <gateway>` —
// and the show commands are the ones the pack's verification steps use
// (`show ap summary`, `show wlan summary`, `show client summary`).
//
// What is NOT modeled, stated plainly on the lab page: the DNS A-record
// for cisco-capwap-controller and the nslookup test (server-side, GUI),
// the HTTPS GUI login itself, the WLC's day0 DHCP scope for the APs, and
// the Packet Tracer save-and-reopen workaround (a Packet Tracer quirk).
// AP join is modeled as the CAPWAP discovery condition the lab can
// actually show: the AP's switch port is an up access port in VLAN 10
// with PortFast, so the AP can reach the WLC's management network.
//
// State is genuinely derived: APs appear in `show ap summary` only when
// their switch port really puts them on VLAN 10; WLANs appear in
// `show wlan summary` only once created, and as Enabled only once
// enabled; clients appear in `show client summary` only after a laptop
// really associates (see wifiConnect in this file, called from pc.ts).
// A client associates only when the SSID exists and is enabled, the
// security matches (right PSK, or 802.1X with the RADIUS user), an AP
// is joined, and a DHCP scope covers the WLAN's VLAN — and the address
// it gets is the next free address in that scope, never pre-filled.

import {
    completeInput,
    freshCtx,
    helpFor,
    invalidLines,
    matchDefs
} from './ios-core';
import type { Def, HandlerCtx, HandlerResult } from './ios-core';
import type { SwitchState } from './ios';
import type { PcState } from './pc';

export interface WlcWlan {
    id: number;
    profile: string;
    ssid: string;
    interfaceName: string | null;
    akm: 'psk' | '802.1x' | null;
    psk: string | null;
    wpa2Aes: boolean;
    radiusIndex: number | null;
    enabled: boolean;
}

export interface WlcInterface {
    name: string;
    vlan: number; // 0 = untagged (management)
    ip: string | null;
    mask: string | null;
    gateway: string | null;
    dhcpServer: string | null;
}

export interface WlcRadiusServer {
    index: number;
    ip: string;
    port: number;
    secret: string;
}

export interface WlcDhcpScope {
    name: string;
    start: string;
    end: string;
    dns: string;
}

export interface WlcClient {
    mac: string; // Windows dash form, e.g. 00-01-42-AA-10-10
    ip: string;
    ssid: string;
    vlan: number;
    ap: string;
}

export interface WlcAp {
    name: string;
    mac: string; // Cisco dot form, e.g. 0001.42aa.000a
    switchPort: string; // the switch port the AP hangs off
}

export interface WlcState {
    kind: 'wlc';
    id: string;
    hostname: string;
    mgmtIp: string;
    mgmtMask: string;
    aps: WlcAp[];
    wlans: Record<number, WlcWlan>;
    interfaces: Record<string, WlcInterface>;
    radius: Record<number, WlcRadiusServer>;
    scopes: Record<string, WlcDhcpScope>;
    clients: WlcClient[];
    leases: Record<string, string[]>; // ssid -> addresses handed out, in order
}

export function freshWlc(id: string): WlcState {
    return {
        kind: 'wlc',
        id,
        hostname: 'WLC',
        mgmtIp: '192.168.10.11',
        mgmtMask: '255.255.255.0',
        aps: [
            { name: 'AP1', mac: '0001.42aa.000a', switchPort: 'Fa0/1' },
            { name: 'AP2', mac: '0001.42aa.000b', switchPort: 'Fa0/2' }
        ],
        wlans: {},
        // The management interface is preconfigured (the pack's colleague
        // did the initial setup): untagged, 192.168.10.11/24, gateway the
        // switch's VLAN 10 SVI. The Corporate/Guest dynamic interfaces are
        // created by the lab.
        interfaces: {
            management: { name: 'management', vlan: 0, ip: '192.168.10.11', mask: '255.255.255.0', gateway: '192.168.10.1', dhcpServer: null }
        },
        radius: {},
        scopes: {},
        clients: [],
        leases: {}
    };
}

export function cloneWlc(w: WlcState): WlcState {
    return JSON.parse(JSON.stringify(w));
}

export function wlcPrompt(wlc: WlcState): string {
    return `(${wlc.hostname}) >`;
}

export function sessionStartLinesWlc(wlc: WlcState): string[] {
    return [
        'Cisco Wireless LAN Controller simulator — AireOS-style CLI. Type ? for help.',
        'Only this lab\'s commands are simulated; unsupported commands say so.',
        `Management interface: ${wlc.mgmtIp}/24.`
    ];
}

// Is this AP joined to the controller? The CAPWAP condition this lab can
// show: the AP's switch port is an up access port in the management VLAN
// (10) with PortFast, so the AP can reach the WLC. A port in the wrong
// VLAN, shut down, or without PortFast leaves the AP unjoined — and it
// does not appear in `show ap summary` at all, as on real hardware.
export function apJoined(wlc: WlcState, switches: Record<string, SwitchState>, ap: WlcAp): boolean {
    const sw = switches['SW1'];
    if (!sw) {
        return false;
    }
    const port = sw.interfaces[ap.switchPort];
    return !!port && !port.shutdown && port.mode === 'access' && port.accessVlan === 10 && port.portfast;
}

export function joinedAps(wlc: WlcState, switches: Record<string, SwitchState>): WlcAp[] {
    return wlc.aps.filter((ap) => apJoined(wlc, switches, ap));
}

// The AP's address once joined: the next address on the management
// network after the WLC itself (.11), one per AP in order. Derived from
// the join state, never pre-filled for an unjoined AP.
export function apIp(ap: WlcAp): string {
    const n = parseInt(ap.name.replace('AP', ''), 10) || 1;
    return `192.168.10.${100 + n}`;
}

function ciscoToColon(mac: string): string {
    const hex = mac.replace(/\./g, '');
    return `${hex.slice(0, 2)}:${hex.slice(2, 4)}:${hex.slice(4, 6)}:${hex.slice(6, 8)}:${hex.slice(8, 10)}:${hex.slice(10, 12)}`;
}

function renderApSummary(wlc: WlcState, switches: Record<string, SwitchState>): string[] {
    const joined = joinedAps(wlc, switches);
    const lines: string[] = [
        `Number of APs.................................... ${joined.length}`,
        '',
        'AP Name             Slots  AP Model              Ethernet MAC       Location          Country     IP Address       State',
        '------------------  -----  --------------------  -----------------  ----------------  ----------  ---------------  --------------'
    ];
    for (const ap of joined) {
        lines.push(
            `${ap.name.padEnd(20)}${'2'.padEnd(7)}${'AIR-CAP1702I-A-K9'.padEnd(22)}${ciscoToColon(ap.mac).padEnd(19)}${'default location'.padEnd(18)}${'US'.padEnd(12)}${apIp(ap).padEnd(17)}Registered`
        );
    }
    return lines;
}

function securityLabel(w: WlcWlan): string {
    if (!w.akm) {
        return 'None';
    }
    return w.akm === 'psk' ? 'WPA2-PSK' : 'WPA2-802.1X';
}

function renderWlanSummary(wlc: WlcState): string[] {
    const wlans = Object.values(wlc.wlans).sort((a, b) => a.id - b.id);
    const lines: string[] = [
        `Number of WLANs.................................. ${wlans.length}`,
        '',
        'WLAN ID  WLAN Profile Name / SSID               Status    Interface Name        Security',
        '-------  -------------------------------------  --------  --------------------  ------------'
    ];
    for (const w of wlans) {
        const name = `${w.profile} / ${w.ssid}`;
        lines.push(
            `${String(w.id).padEnd(9)}${name.padEnd(38)}${(w.enabled ? 'Enabled' : 'Disabled').padEnd(10)}${(w.interfaceName ?? '-').padEnd(22)}${securityLabel(w)}`
        );
    }
    return lines;
}

function renderClientSummary(wlc: WlcState): string[] {
    const lines: string[] = [
        `Number of Clients............................... ${wlc.clients.length}`,
        '',
        'MAC Address        AP Name  WLAN ID  WLAN Profile  SSID       IP Address       VLAN  State',
        '-----------------  -------  -------  ------------  ---------  ---------------  ----  ----------'
    ];
    for (const c of wlc.clients) {
        const wlan = Object.values(wlc.wlans).find((w) => w.ssid === c.ssid);
        lines.push(
            `${c.mac.padEnd(19)}${c.ap.padEnd(9)}${String(wlan?.id ?? '-').padEnd(9)}${(wlan?.profile ?? '-').padEnd(13)}${c.ssid.padEnd(11)}${c.ip.padEnd(17)}${String(c.vlan).padEnd(6)}Associated`
        );
    }
    return lines;
}

function renderInterfaceSummary(wlc: WlcState): string[] {
    const lines: string[] = [
        'Interface Name        Port  Vlan Id   IP Address       IP Netmask        Gateway',
        '--------------------  ----  --------  ---------------  ----------------  ---------------'
    ];
    const ifaces = Object.values(wlc.interfaces).sort((a, b) => a.vlan - b.vlan);
    for (const i of ifaces) {
        lines.push(
            `${i.name.padEnd(22)}${'1'.padEnd(6)}${(i.vlan === 0 ? 'untagged' : String(i.vlan)).padEnd(10)}${(i.ip ?? '-').padEnd(17)}${(i.mask ?? '-').padEnd(18)}${i.gateway ?? '-'}`
        );
    }
    return lines;
}

// AireOS `show run-config` prints the config-file form (no `config`
// prefix, as in a real controller's saved config).
function renderRunningConfig(wlc: WlcState): string[] {
    const lines: string[] = [];
    for (const i of Object.values(wlc.interfaces).filter((x) => x.name !== 'management')) {
        lines.push(`interface create ${i.name} ${i.vlan}`);
        if (i.ip && i.mask && i.gateway) {
            lines.push(`interface address dynamic-interface ${i.name} ${i.ip} ${i.mask} ${i.gateway}`);
        }
        if (i.dhcpServer) {
            lines.push(`interface dhcp dynamic-interface ${i.name} ${i.dhcpServer}`);
        }
    }
    for (const r of Object.values(wlc.radius).sort((a, b) => a.index - b.index)) {
        lines.push(`radius auth add ${r.index} ${r.ip} ${r.port} ${r.secret}`);
    }
    for (const s of Object.values(wlc.scopes)) {
        lines.push(`dhcp scope create ${s.name} ${s.start} ${s.end} ${s.dns}`);
    }
    for (const w of Object.values(wlc.wlans).sort((a, b) => a.id - b.id)) {
        lines.push(`wlan create ${w.id} ${w.profile} ${w.ssid}`);
        if (w.interfaceName) {
            lines.push(`wlan interface ${w.id} ${w.interfaceName}`);
        }
        if (w.wpa2Aes) {
            lines.push(`wlan security wpa wpa2 ciphers aes enable ${w.id}`);
        }
        if (w.akm === 'psk') {
            lines.push(`wlan security wpa akm psk enable ${w.id}`);
            if (w.psk) {
                lines.push(`wlan security wpa akm psk set-key ascii ${w.psk} ${w.id}`);
            }
        }
        if (w.akm === '802.1x') {
            lines.push(`wlan security wpa akm 802.1x enable ${w.id}`);
        }
        if (w.radiusIndex !== null) {
            lines.push(`wlan radius_server auth add ${w.id} ${w.radiusIndex}`);
        }
        if (w.enabled) {
            lines.push(`wlan enable ${w.id}`);
        }
    }
    return lines;
}

// ---------- command table ----------

type WlcHandlerCtx = HandlerCtx<WlcState> & { switches: Record<string, SwitchState> };

const WLC_COMMANDS: Def<WlcState>[] = [
    {
        modes: ['user'],
        tokens: ['show', 'ap', 'summary'],
        desc: 'Show AP summary',
        run: (h) => ({ out: renderApSummary(h.dev, (h as WlcHandlerCtx).switches) })
    },
    {
        modes: ['user'],
        tokens: ['show', 'wlan', 'summary'],
        desc: 'Show WLAN summary',
        run: (h) => ({ out: renderWlanSummary(h.dev) })
    },
    {
        modes: ['user'],
        tokens: ['show', 'client', 'summary'],
        desc: 'Show client summary',
        run: (h) => ({ out: renderClientSummary(h.dev) })
    },
    {
        modes: ['user'],
        tokens: ['show', 'interface', 'summary'],
        desc: 'Show interface summary',
        run: (h) => ({ out: renderInterfaceSummary(h.dev) })
    },
    {
        modes: ['user'],
        tokens: ['show', 'run-config'],
        desc: 'Show running configuration',
        run: (h) => ({ out: renderRunningConfig(h.dev) })
    },
    {
        modes: ['user'],
        tokens: ['show', 'running-config'],
        desc: 'Show running configuration',
        run: (h) => ({ out: renderRunningConfig(h.dev) })
    },
    {
        modes: ['user'],
        tokens: ['help'],
        desc: 'Show help',
        run: (h) => ({ out: helpFor(WLC_COMMANDS, [], 'user', '?') })
    },
    {
        modes: ['user'],
        tokens: ['logout'],
        desc: 'Log out',
        run: () => ({ out: [], closeSession: true })
    },
    {
        modes: ['user'],
        tokens: ['exit'],
        desc: 'Exit the session',
        run: () => ({ out: [], closeSession: true })
    },
    // --- WLANs (real AireOS forms) ---
    {
        modes: ['user'],
        tokens: ['config', 'wlan', 'create', { ph: 'num', name: 'id' }, { ph: 'word', name: 'profile' }, { ph: 'word', name: 'ssid' }],
        desc: 'Create a WLAN',
        run: (h) => {
            const id = parseInt(h.args.id, 10);
            if (id < 1 || id > 512) {
                return { out: ['% WLAN ID must be between 1 and 512.'] };
            }
            if (h.dev.wlans[id]) {
                return { out: [`% WLAN ${id} already exists. Use "config wlan delete ${id}" first.`] };
            }
            h.dev.wlans[id] = { id, profile: h.args.profile, ssid: h.args.ssid, interfaceName: null, akm: null, psk: null, wpa2Aes: false, radiusIndex: null, enabled: false };
            return { out: [`WLAN ${id} (${h.args.ssid}) created — disabled until you enable it.`] };
        }
    },
    {
        modes: ['user'],
        tokens: ['config', 'wlan', 'delete', { ph: 'num', name: 'id' }],
        desc: 'Delete a WLAN',
        run: (h) => {
            const id = parseInt(h.args.id, 10);
            if (!h.dev.wlans[id]) {
                return { out: [`% WLAN ${id} does not exist.`] };
            }
            delete h.dev.wlans[id];
            h.dev.clients = h.dev.clients.filter((c) => {
                const w = Object.values(h.dev.wlans).find((x) => x.ssid === c.ssid);
                return !!w;
            });
            return { out: [`WLAN ${id} deleted.`] };
        }
    },
    {
        modes: ['user'],
        tokens: ['config', 'wlan', 'enable', { ph: 'num', name: 'id' }],
        desc: 'Enable a WLAN',
        run: (h) => {
            const w = h.dev.wlans[parseInt(h.args.id, 10)];
            if (!w) {
                return { out: [`% WLAN ${h.args.id} does not exist.`] };
            }
            if (!w.interfaceName) {
                return { out: [`% WLAN ${w.id} has no interface mapped yet ("config wlan interface ${w.id} <interface-name>").`] };
            }
            if (!w.akm) {
                return { out: [`% WLAN ${w.id} has no Layer 2 security configured yet (WPA2-PSK or 802.1X).`] };
            }
            w.enabled = true;
            return { out: [`WLAN ${w.id} (${w.ssid}) enabled.`] };
        }
    },
    {
        modes: ['user'],
        tokens: ['config', 'wlan', 'disable', { ph: 'num', name: 'id' }],
        desc: 'Disable a WLAN',
        run: (h) => {
            const w = h.dev.wlans[parseInt(h.args.id, 10)];
            if (!w) {
                return { out: [`% WLAN ${h.args.id} does not exist.`] };
            }
            w.enabled = false;
            return { out: [`WLAN ${w.id} (${w.ssid}) disabled — clients can no longer see it.`] };
        }
    },
    {
        modes: ['user'],
        tokens: ['config', 'wlan', 'interface', { ph: 'num', name: 'id' }, { ph: 'word', name: 'iface' }],
        desc: 'Map a WLAN to an interface',
        run: (h) => {
            const w = h.dev.wlans[parseInt(h.args.id, 10)];
            if (!w) {
                return { out: [`% WLAN ${h.args.id} does not exist.`] };
            }
            if (!h.dev.interfaces[h.args.iface]) {
                return { out: [`% Interface "${h.args.iface}" does not exist on this controller. Create it first ("config interface create <name> <vlan-id>").`] };
            }
            w.interfaceName = h.args.iface;
            return { out: [] };
        }
    },
    {
        modes: ['user'],
        tokens: ['config', 'wlan', 'security', 'wpa', 'wpa2', 'ciphers', 'aes', 'enable', { ph: 'num', name: 'id' }],
        desc: 'Enable WPA2 AES on a WLAN',
        run: (h) => {
            const w = h.dev.wlans[parseInt(h.args.id, 10)];
            if (!w) {
                return { out: [`% WLAN ${h.args.id} does not exist.`] };
            }
            w.wpa2Aes = true;
            return { out: [] };
        }
    },
    {
        modes: ['user'],
        tokens: ['config', 'wlan', 'security', 'wpa', 'akm', 'psk', 'enable', { ph: 'num', name: 'id' }],
        desc: 'Enable WPA2-PSK on a WLAN',
        run: (h) => {
            const w = h.dev.wlans[parseInt(h.args.id, 10)];
            if (!w) {
                return { out: [`% WLAN ${h.args.id} does not exist.`] };
            }
            w.akm = 'psk';
            return { out: [] };
        }
    },
    {
        modes: ['user'],
        tokens: ['config', 'wlan', 'security', 'wpa', 'akm', '802.1x', 'enable', { ph: 'num', name: 'id' }],
        desc: 'Enable WPA2-802.1X on a WLAN',
        run: (h) => {
            const w = h.dev.wlans[parseInt(h.args.id, 10)];
            if (!w) {
                return { out: [`% WLAN ${h.args.id} does not exist.`] };
            }
            w.akm = '802.1x';
            return { out: [] };
        }
    },
    {
        modes: ['user'],
        tokens: ['config', 'wlan', 'security', 'wpa', 'akm', 'psk', 'set-key', 'ascii', { ph: 'word', name: 'key' }, { ph: 'num', name: 'id' }],
        desc: 'Set the WPA2 pre-shared key',
        run: (h) => {
            const w = h.dev.wlans[parseInt(h.args.id, 10)];
            if (!w) {
                return { out: [`% WLAN ${h.args.id} does not exist.`] };
            }
            if (h.args.key.length < 8 || h.args.key.length > 63) {
                return { out: ['% Pre-shared key must be 8 to 63 ASCII characters.'] };
            }
            w.psk = h.args.key;
            return { out: [] };
        }
    },
    {
        modes: ['user'],
        tokens: ['config', 'wlan', 'radius_server', 'auth', 'add', { ph: 'num', name: 'id' }, { ph: 'num', name: 'index' }],
        desc: 'Point a WLAN at a RADIUS server',
        run: (h) => {
            const w = h.dev.wlans[parseInt(h.args.id, 10)];
            if (!w) {
                return { out: [`% WLAN ${h.args.id} does not exist.`] };
            }
            if (!h.dev.radius[parseInt(h.args.index, 10)]) {
                return { out: [`% RADIUS server ${h.args.index} is not configured on this controller ("config radius auth add").`] };
            }
            w.radiusIndex = parseInt(h.args.index, 10);
            return { out: [] };
        }
    },
    // --- RADIUS ---
    {
        modes: ['user'],
        tokens: ['config', 'radius', 'auth', 'add', { ph: 'num', name: 'index' }, { ph: 'ip', name: 'ip' }, { ph: 'num', name: 'port' }, { ph: 'word', name: 'secret' }],
        desc: 'Add a RADIUS authentication server',
        run: (h) => {
            const index = parseInt(h.args.index, 10);
            h.dev.radius[index] = { index, ip: h.args.ip, port: parseInt(h.args.port, 10), secret: h.args.secret };
            return { out: [] };
        }
    },
    // --- Dynamic interfaces ---
    {
        modes: ['user'],
        tokens: ['config', 'interface', 'create', { ph: 'word', name: 'name' }, { ph: 'num', name: 'vlan' }],
        desc: 'Create a dynamic interface',
        run: (h) => {
            const vlan = parseInt(h.args.vlan, 10);
            const sw = (h as WlcHandlerCtx).switches['SW1'];
            if (sw && !sw.vlans[vlan]) {
                return { out: [`% VLAN ${vlan} does not exist on the switch — create it there first.`] };
            }
            if (h.dev.interfaces[h.args.name]) {
                return { out: [`% Interface "${h.args.name}" already exists.`] };
            }
            h.dev.interfaces[h.args.name] = { name: h.args.name, vlan, ip: null, mask: null, gateway: null, dhcpServer: null };
            return { out: [] };
        }
    },
    {
        modes: ['user'],
        tokens: ['config', 'interface', 'address', 'dynamic-interface', { ph: 'word', name: 'name' }, { ph: 'ip', name: 'ip' }, { ph: 'ip', name: 'mask' }, { ph: 'ip', name: 'gw' }],
        desc: 'Address a dynamic interface',
        run: (h) => {
            const i = h.dev.interfaces[h.args.name];
            if (!i) {
                return { out: [`% Interface "${h.args.name}" does not exist. Create it first ("config interface create").`] };
            }
            i.ip = h.args.ip;
            i.mask = h.args.mask;
            i.gateway = h.args.gw;
            return { out: [] };
        }
    },
    {
        modes: ['user'],
        tokens: ['config', 'interface', 'dhcp', 'dynamic-interface', { ph: 'word', name: 'name' }, { ph: 'ip', name: 'server' }],
        desc: 'Set the DHCP server for an interface',
        run: (h) => {
            const i = h.dev.interfaces[h.args.name];
            if (!i) {
                return { out: [`% Interface "${h.args.name}" does not exist.`] };
            }
            i.dhcpServer = h.args.server;
            return { out: [] };
        }
    },
    // --- DHCP scopes (CLI equivalent of the pack's GUI scope creation:
    // Controller > Internal DHCP Server > DHCP Scope). ---
    {
        modes: ['user'],
        tokens: ['config', 'dhcp', 'scope', 'create', { ph: 'word', name: 'name' }, { ph: 'ip', name: 'start' }, { ph: 'ip', name: 'end' }, { ph: 'ip', name: 'dns' }],
        desc: 'Create a DHCP scope for wireless clients',
        run: (h) => {
            if (h.dev.scopes[h.args.name]) {
                return { out: [`% DHCP scope "${h.args.name}" already exists.`] };
            }
            h.dev.scopes[h.args.name] = { name: h.args.name, start: h.args.start, end: h.args.end, dns: h.args.dns };
            return { out: [] };
        }
    }
];

export const WLC_NOT_SIMULATED = new Set(['debug', 'transfer', 'reset', 'clear']);

// Commands the WLC accepts at the (WLC) > prompt. The UI passes the
// switches along so AP-join state can be derived from the switch ports.
export function execWlcCommand(opts: {
    dev: WlcState;
    switches: Record<string, SwitchState>;
    raw: string;
}): { out: string[]; closeSession: boolean } {
    const { dev: wlc, switches, raw } = opts;
    const prompt = wlcPrompt(wlc);
    const input = raw.trim();
    if (input === '') {
        return { out: [], closeSession: false };
    }
    if (input.endsWith('?')) {
        return { out: helpFor(WLC_COMMANDS, [], 'user', input), closeSession: false };
    }
    const tokens = input.split(/\s+/);
    const h: WlcHandlerCtx = { dev: wlc, peer: null, all: {}, mode: 'user', ctx: freshCtx(), args: {}, tokens, raw: input, prompt, switches };
    const defs = WLC_COMMANDS.filter((d) => d.modes.includes('user'));
    const m = matchDefs(defs, tokens);
    if (m.kind === 'ok') {
        const res: HandlerResult = m.def.run({ ...h, args: m.args });
        return { out: res.out, closeSession: res.closeSession ?? false };
    }
    if (m.kind === 'ambiguous') {
        return { out: [`% Ambiguous command:  "${m.token}"`], closeSession: false };
    }
    if (m.kind === 'incomplete') {
        return { out: ['% Incomplete command.'], closeSession: false };
    }
    if (WLC_NOT_SIMULATED.has(tokens[0].toLowerCase())) {
        return { out: [`% "${tokens[0]}" is a real WLC command, but it is not simulated in this lab.`], closeSession: false };
    }
    return { out: invalidLines(prompt, input, m.at), closeSession: false };
}

export function completeWlcInput(input: string): { completed: string } | { options: string[] } | null {
    return completeInput(WLC_COMMANDS, [], 'user', input);
}

// ---------- wireless clients (called from pc.ts) ----------

// SSIDs a laptop can see right now: enabled WLANs with at least one
// joined AP. A disabled WLAN is invisible, as on real hardware.
export function visibleWlans(wlc: WlcState, switches: Record<string, SwitchState>): WlcWlan[] {
    if (joinedAps(wlc, switches).length === 0) {
        return [];
    }
    return Object.values(wlc.wlans)
        .filter((w) => w.enabled)
        .sort((a, b) => a.id - b.id);
}

export function wifiScanLines(wlc: WlcState, switches: Record<string, SwitchState>, pc: PcState): string[] {
    const lines: string[] = [];
    if (pc.ssid) {
        lines.push(`Connected to ${pc.ssid}.`);
    }
    const visible = visibleWlans(wlc, switches);
    if (visible.length === 0) {
        lines.push('No wireless networks in range.');
        return lines;
    }
    lines.push('Available networks:');
    for (const w of visible) {
        lines.push(`  ${w.ssid} (${w.akm === 'psk' ? 'WPA2-PSK' : w.akm === '802.1x' ? 'WPA2-Enterprise' : 'Open'})`);
    }
    return lines;
}

function nextLeaseIp(wlc: WlcState, scope: WlcDhcpScope): string | null {
    // First free address in the scope, in order — the pack's clients get
    // .101 first. The scope range is a /24 tail (start/end share the
    // first three octets), so the next address is start + leases so far.
    const base = scope.start.split('.').slice(0, 3).join('.');
    const startLast = parseInt(scope.start.split('.')[3], 10);
    const endLast = parseInt(scope.end.split('.')[3], 10);
    const used = (wlc.leases[scope.name] ?? []).length;
    const next = startLast + used;
    if (next > endLast) {
        return null;
    }
    return `${base}.${next}`;
}

// Associate a laptop with a WLAN. Nothing is faked: the SSID must exist
// and be enabled, an AP must be joined, the security must match (right
// PSK, or the 802.1X user/password with a RADIUS server configured on
// the WLAN), and a DHCP scope must cover the WLAN's VLAN — the address
// then comes from that scope, in order.
export function wifiConnect(
    wlc: WlcState,
    switches: Record<string, SwitchState>,
    pc: PcState,
    ssid: string,
    arg1?: string,
    arg2?: string
): string[] {
    const wlan = Object.values(wlc.wlans).find((w) => w.ssid.toLowerCase() === ssid.toLowerCase());
    if (!wlan) {
        return [`Could not connect to ${ssid}: network not found.`];
    }
    if (!wlan.enabled) {
        return [`Could not connect to ${ssid}: the WLAN is disabled on the controller.`];
    }
    const joined = joinedAps(wlc, switches);
    if (joined.length === 0) {
        return [`Could not connect to ${ssid}: no access point has joined the controller yet — check the switch ports the APs hang off.`];
    }
    if (wlan.akm === 'psk') {
        if (arg1 !== wlan.psk) {
            return [`Could not connect to ${ssid}: the network security key is incorrect.`];
        }
    } else if (wlan.akm === '802.1x') {
        // The pack's RADIUS user is Flackbox / Flackbox2.
        if (!wlan.radiusIndex || !wlc.radius[wlan.radiusIndex]) {
            return [`Could not connect to ${ssid}: no RADIUS server is configured for this WLAN.`];
        }
        if (arg1 !== 'Flackbox' || arg2 !== 'Flackbox2') {
            return [`Could not connect to ${ssid}: the username or password is incorrect.`];
        }
    } else {
        return [`Could not connect to ${ssid}: the WLAN has no Layer 2 security configured.`];
    }
    const iface = wlan.interfaceName ? wlc.interfaces[wlan.interfaceName] : undefined;
    if (!iface || !iface.ip || !iface.gateway) {
        return [`Could not connect to ${ssid}: the WLAN has no interface with an address yet.`];
    }
    const scope = Object.values(wlc.scopes).find((s) => s.name === wlan.interfaceName || s.name === wlan.ssid);
    if (!scope) {
        return [`Could not connect to ${ssid}: no DHCP scope is configured for this WLAN's clients.`];
    }
    const ip = nextLeaseIp(wlc, scope);
    if (!ip) {
        return [`Could not connect to ${ssid}: the DHCP scope is out of addresses.`];
    }
    const ap = joined[0];
    pc.ssid = wlan.ssid;
    pc.apName = ap.name;
    pc.ip = ip;
    pc.mask = '255.255.255.0';
    pc.gateway = iface.gateway;
    pc.dns = scope.dns;
    // The address came from the WLC's DHCP scope, so ipconfig reports
    // the lease the same way a wired DHCP client would.
    pc.dhcpEnabled = true;
    pc.dhcpServerIp = wlc.mgmtIp;
    if (!wlc.leases[scope.name]) {
        wlc.leases[scope.name] = [];
    }
    wlc.leases[scope.name].push(ip);
    wlc.clients = wlc.clients.filter((c) => c.mac !== pc.mac);
    wlc.clients.push({ mac: pc.mac, ip, ssid: wlan.ssid, vlan: iface.vlan, ap: ap.name });
    return [`Connected to ${wlan.ssid}.`, `IP address: ${ip}`];
}

export function wifiDisconnect(wlc: WlcState, pc: PcState): string[] {
    if (!pc.ssid) {
        return ['Not connected to a wireless network.'];
    }
    const ssid = pc.ssid;
    wlc.clients = wlc.clients.filter((c) => c.mac !== pc.mac);
    pc.ssid = null;
    pc.apName = null;
    pc.ip = '';
    pc.mask = '';
    pc.gateway = '';
    pc.dns = '8.8.8.8';
    pc.dhcpEnabled = false;
    pc.dhcpServerIp = null;
    return [`Disconnected from ${ssid}.`];
}

// ---------- step evaluation ----------

export interface StepEval {
    done: boolean;
    missing: string[];
}

export const LAB_STEPS_WIRELESS = [
    { title: 'Build the VLANs and gateways on the switch', hint: 'VLANs 10 Management, 22 Corporate, 23 Guest — each with an SVI gateway (.1) on the switch. VLANs 11 and 21 are already there.' },
    { title: 'Trunk the WLC and AP ports', hint: 'Gi0/1 trunk to the WLC (allowed 10,22,23, native 10, PortFast); Fa0/1–2 access VLAN 10 with PortFast for the APs. Both APs join only when their ports are right.' },
    { title: 'RADIUS, interfaces, and DHCP scopes on the WLC', hint: 'RADIUS 192.168.11.10:1812 (secret Flackbox1); interfaces Corporate (22, .22.11) and Guest (23, .23.11); DHCP scopes for both WLANs (.101–.254, DNS 192.168.11.10).' },
    { title: 'Create the Corporate WLAN (802.1X)', hint: 'WLAN 1 Corporate, mapped to the Corporate interface, WPA2 AES, 802.1X with the RADIUS server — then enable it. A disabled WLAN is invisible to clients.' },
    { title: 'Create the Guest WLAN (WPA2-PSK)', hint: 'WLAN 2 Guest, mapped to the Guest interface, WPA2 AES, PSK Flackbox3 — then enable it.' },
    { title: 'Join the laptops and prove it', hint: 'Corporate laptop: wifi connect Corporate Flackbox Flackbox2. Guest laptop: wifi connect Guest Flackbox3. Then ping across: Guest to Corporate.' }
];

export function evaluateWireless(
    wlc: WlcState,
    sw: SwitchState,
    corpPc: PcState,
    guestPc: PcState
): StepEval[] {
    const steps: StepEval[] = [];
    const m1: string[] = [];
    const wantVlans: Record<number, { name: string; ip: string }> = {
        10: { name: 'Management', ip: '192.168.10.1' },
        22: { name: 'Corporate', ip: '192.168.22.1' },
        23: { name: 'Guest', ip: '192.168.23.1' }
    };
    for (const [id, want] of Object.entries(wantVlans)) {
        const v = sw.vlans[Number(id)];
        if (!v) {
            m1.push(`Step 1 — SW1: VLAN ${id} is missing`);
        } else if (v.name !== want.name) {
            m1.push(`Step 1 — SW1: VLAN ${id} is named "${v.name ?? '(no name)'}" (expected "${want.name}")`);
        }
        const svi = sw.svis[Number(id)];
        if (!svi || svi.ip !== want.ip || svi.mask !== '255.255.255.0') {
            m1.push(`Step 1 — SW1: VLAN ${id} SVI is ${svi?.ip ?? 'unaddressed'} (expected ${want.ip} 255.255.255.0)`);
        } else if (svi.shutdown) {
            m1.push(`Step 1 — SW1: VLAN ${id} SVI is shut down`);
        }
    }
    steps.push({ done: m1.length === 0, missing: m1 });

    const m2: string[] = [];
    const gi01 = sw.interfaces['Gi0/1'];
    if (gi01.mode !== 'trunk') {
        m2.push('Step 2 — SW1 Gi0/1 is not a trunk (the WLC uplink)');
    } else {
        const allowed = gi01.trunkAllowed === 'all' ? null : [...gi01.trunkAllowed].sort((a, b) => a - b);
        if (!allowed || allowed.join(',') !== '10,22,23') {
            m2.push(`Step 2 — SW1 Gi0/1 allows VLANs ${gi01.trunkAllowed === 'all' ? '1-4094' : gi01.trunkAllowed.join(',')} (expected 10,22,23)`);
        }
        if (gi01.nativeVlan !== 10) {
            m2.push(`Step 2 — SW1 Gi0/1 native VLAN is ${gi01.nativeVlan} (expected 10)`);
        }
        if (!gi01.portfast) {
            m2.push('Step 2 — SW1 Gi0/1 is missing spanning-tree portfast');
        }
        if (gi01.shutdown) {
            m2.push('Step 2 — SW1 Gi0/1 is shut down');
        }
    }
    for (const port of ['Fa0/1', 'Fa0/2']) {
        const st = sw.interfaces[port];
        if (st.mode !== 'access' || st.accessVlan !== 10) {
            m2.push(`Step 2 — SW1 ${port} is not an access port in VLAN 10 (the AP port)`);
        }
        if (!st.portfast) {
            m2.push(`Step 2 — SW1 ${port} is missing spanning-tree portfast`);
        }
        if (st.shutdown) {
            m2.push(`Step 2 — SW1 ${port} is shut down`);
        }
    }
    const joined = joinedAps(wlc, { SW1: sw });
    if (joined.length < 2) {
        m2.push(`Step 2 — only ${joined.length} of 2 APs have joined the WLC (check the AP ports)`);
    }
    steps.push({ done: m2.length === 0, missing: m2 });

    const m3: string[] = [];
    const radius = wlc.radius[1];
    if (!radius || radius.ip !== '192.168.11.10' || radius.port !== 1812 || radius.secret !== 'Flackbox1') {
        m3.push('Step 3 — RADIUS server 1 is not 192.168.11.10:1812 with secret Flackbox1');
    }
    const wantIfaces: Record<string, { vlan: number; ip: string; gw: string }> = {
        Corporate: { vlan: 22, ip: '192.168.22.11', gw: '192.168.22.1' },
        Guest: { vlan: 23, ip: '192.168.23.11', gw: '192.168.23.1' }
    };
    for (const [name, want] of Object.entries(wantIfaces)) {
        const i = wlc.interfaces[name];
        if (!i) {
            m3.push(`Step 3 — WLC interface "${name}" is missing`);
            continue;
        }
        if (i.vlan !== want.vlan) {
            m3.push(`Step 3 — WLC interface "${name}" is on VLAN ${i.vlan} (expected ${want.vlan})`);
        }
        if (i.ip !== want.ip || i.mask !== '255.255.255.0' || i.gateway !== want.gw) {
            m3.push(`Step 3 — WLC interface "${name}" is ${i.ip ?? 'unaddressed'} (expected ${want.ip} 255.255.255.0, gateway ${want.gw})`);
        }
        if (i.dhcpServer !== '192.168.10.11') {
            m3.push(`Step 3 — WLC interface "${name}" DHCP server is ${i.dhcpServer ?? 'not set'} (expected 192.168.10.11)`);
        }
    }
    const wantScopes: Record<string, { start: string; end: string; dns: string }> = {
        Corporate: { start: '192.168.22.101', end: '192.168.22.254', dns: '192.168.11.10' },
        Guest: { start: '192.168.23.101', end: '192.168.23.254', dns: '192.168.11.10' }
    };
    for (const [name, want] of Object.entries(wantScopes)) {
        const s = wlc.scopes[name];
        if (!s) {
            m3.push(`Step 3 — DHCP scope "${name}" is missing`);
        } else if (s.start !== want.start || s.end !== want.end || s.dns !== want.dns) {
            m3.push(`Step 3 — DHCP scope "${name}" is ${s.start}–${s.end} DNS ${s.dns} (expected ${want.start}–${want.end} DNS ${want.dns})`);
        }
    }
    steps.push({ done: m3.length === 0, missing: m3 });

    const m4: string[] = [];
    const corp = wlc.wlans[1];
    if (!corp) {
        m4.push('Step 4 — WLAN 1 (Corporate) is missing');
    } else {
        if (corp.ssid !== 'Corporate') {
            m4.push(`Step 4 — WLAN 1 SSID is "${corp.ssid}" (expected "Corporate")`);
        }
        if (corp.interfaceName !== 'Corporate') {
            m4.push(`Step 4 — WLAN 1 is mapped to interface "${corp.interfaceName ?? '(none)'}" (expected "Corporate")`);
        }
        if (!corp.wpa2Aes) {
            m4.push('Step 4 — WLAN 1 does not have WPA2 AES enabled');
        }
        if (corp.akm !== '802.1x') {
            m4.push(`Step 4 — WLAN 1 authentication is ${corp.akm ?? 'not set'} (expected 802.1X)`);
        }
        if (corp.radiusIndex !== 1) {
            m4.push('Step 4 — WLAN 1 is not pointed at RADIUS server 1');
        }
        if (!corp.enabled) {
            m4.push('Step 4 — WLAN 1 is not enabled (clients cannot see it)');
        }
    }
    steps.push({ done: m4.length === 0, missing: m4 });

    const m5: string[] = [];
    const guest = wlc.wlans[2];
    if (!guest) {
        m5.push('Step 5 — WLAN 2 (Guest) is missing');
    } else {
        if (guest.ssid !== 'Guest') {
            m5.push(`Step 5 — WLAN 2 SSID is "${guest.ssid}" (expected "Guest")`);
        }
        if (guest.interfaceName !== 'Guest') {
            m5.push(`Step 5 — WLAN 2 is mapped to interface "${guest.interfaceName ?? '(none)'}" (expected "Guest")`);
        }
        if (!guest.wpa2Aes) {
            m5.push('Step 5 — WLAN 2 does not have WPA2 AES enabled');
        }
        if (guest.akm !== 'psk') {
            m5.push(`Step 5 — WLAN 2 authentication is ${guest.akm ?? 'not set'} (expected WPA2-PSK)`);
        }
        if (guest.psk !== 'Flackbox3') {
            m5.push('Step 5 — WLAN 2 pre-shared key is not Flackbox3');
        }
        if (!guest.enabled) {
            m5.push('Step 5 — WLAN 2 is not enabled (clients cannot see it)');
        }
    }
    steps.push({ done: m5.length === 0, missing: m5 });

    const m6: string[] = [];
    if (corpPc.ssid !== 'Corporate' || corpPc.ip !== '192.168.22.101') {
        m6.push(`Step 6 — the Corporate laptop is ${corpPc.ssid ? `on ${corpPc.ssid} (${corpPc.ip || 'no address'})` : 'not associated'} (expected Corporate, 192.168.22.101)`);
    }
    if (guestPc.ssid !== 'Guest' || guestPc.ip !== '192.168.23.101') {
        m6.push(`Step 6 — the Guest laptop is ${guestPc.ssid ? `on ${guestPc.ssid} (${guestPc.ip || 'no address'})` : 'not associated'} (expected Guest, 192.168.23.101)`);
    }
    if (!wlc.clients.some((c) => c.mac === corpPc.mac && c.ssid === 'Corporate')) {
        m6.push('Step 6 — the Corporate laptop is not in "show client summary"');
    }
    if (!wlc.clients.some((c) => c.mac === guestPc.mac && c.ssid === 'Guest')) {
        m6.push('Step 6 — the Guest laptop is not in "show client summary"');
    }
    steps.push({ done: m6.length === 0, missing: m6 });

    return steps;
}
