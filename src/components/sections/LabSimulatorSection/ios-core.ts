// Shared core for the lab simulators: command matching, help/Tab completion,
// prompts, and the small parsing helpers every device engine needs.
//
// Architecture (how to add a new lab — see also README.md in this folder):
//   - One engine module per DEVICE type: ios.ts (L2 switch), router.ts (router),
//     pc.ts (Windows host). Each module owns its device state type, its command
//     table (Defs), its show renderers, and its exec function.
//   - This file is device-agnostic: it knows nothing about VLANs, OSPF, or NAT.
//     It only knows how IOS-style commands are matched (including abbreviations),
//     how `?` and Tab work, and how errors are formatted.
//   - Per-LAB data (topology, devices, step predicates, hints) lives in labs.ts.
//     A new lab is mostly new DATA in labs.ts plus, only if it needs commands no
//     engine has yet, new Defs in the relevant device engine.
//
// A Def is one command form. `tokens` mixes literal words (matched as prefixes,
// so `conf t` matches `configure terminal`) and placeholders (num, vlanlist, ip,
// word, text, iface, ip6, hostname). `modes` restricts which CLI modes the command runs in.
// Handlers receive the device, the other devices in the lab (`all`), and the
// parsed args, and return output lines plus an optional mode change.

export type Mode =
    | 'user'
    | 'priv'
    | 'config'
    | 'config-if'
    | 'config-if-range'
    | 'config-vlan'
    | 'config-line'
    | 'config-router'
    | 'config-subif'
    | 'config-dhcp';

// Device kinds. Each kind has its own engine module (ios.ts, router.ts, pc.ts)
// and its own state type; labs.ts composes them into labs.
export type DeviceKind = 'switch' | 'router' | 'pc';

export interface ModeCtx {
    ifaces: string[]; // short names, e.g. 'Fa0/1' or 'G0/1'; empty unless in an interface mode
    svi: number | null; // VLAN id when the current interface is an SVI (switches)
    vlan: number | null; // VLAN id when in vlan config mode
    line: 'console' | 'vty' | null; // line type when in line config mode
    ospf: number | null; // OSPF process id when in router config mode
    rip: boolean; // true when in `router rip` config mode (Lab 11)
    eigrp: number | null; // EIGRP AS number when in router config mode (Lab 11)
    po: number | null; // port-channel number when configuring a Port-channel (switches)
    subif: string | null; // subinterface key (e.g. 'G0/0.10') when in subinterface config (routers)
    dhcpPool: string | null; // DHCP pool name when in dhcp-config mode (routers)
}

export function freshCtx(): ModeCtx {
    return { ifaces: [], svi: null, vlan: null, line: null, ospf: null, rip: false, eigrp: null, po: null, subif: null, dhcpPool: null };
}

export function promptFor(hostname: string, mode: Mode): string {
    switch (mode) {
        case 'user':
            return `${hostname}>`;
        case 'priv':
            return `${hostname}#`;
        case 'config':
            return `${hostname}(config)#`;
        case 'config-if':
            return `${hostname}(config-if)#`;
        case 'config-if-range':
            return `${hostname}(config-if-range)#`;
        case 'config-vlan':
            return `${hostname}(config-vlan)#`;
        case 'config-line':
            return `${hostname}(config-line)#`;
        case 'config-router':
            return `${hostname}(config-router)#`;
        case 'config-subif':
            return `${hostname}(config-subif)#`;
        case 'config-dhcp':
            return `${hostname}(dhcp-config)#`;
    }
}

export const CONFIG_MODES: Mode[] = ['config', 'config-if', 'config-if-range', 'config-vlan', 'config-line', 'config-router', 'config-subif', 'config-dhcp'];

// ---------- parsing helpers ----------

export function isIp(s: string): boolean {
    const parts = s.split('.');
    if (parts.length !== 4) {
        return false;
    }
    return parts.every((p) => /^\d+$/.test(p) && parseInt(p, 10) >= 0 && parseInt(p, 10) <= 255);
}

export function ipToInt(ip: string): number {
    const p = ip.split('.').map(Number);
    return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}

export function maskToInt(mask: string): number {
    return ipToInt(mask);
}

export function networkOf(ip: string, mask: string): string {
    const n = (ipToInt(ip) & maskToInt(mask)) >>> 0;
    return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

export function prefixLen(mask: string): number {
    let n = maskToInt(mask);
    let len = 0;
    while (n & 0x80000000) {
        len++;
        n = (n << 1) >>> 0;
    }
    return len;
}

// A valid subnet mask is all 1s followed by all 0s. `prefixLen` counts the
// leading 1s, so the mask is contiguous exactly when rebuilding it from
// that length gives the mask back (255.255.255.1 is not contiguous).
export function isContiguousMask(mask: string): boolean {
    const len = prefixLen(mask);
    const rebuilt = len === 0 ? 0 : ((0xffffffff << (32 - len)) >>> 0);
    return maskToInt(mask) === rebuilt;
}

// ---------- IPv6 helpers (Lab 9) ----------

// Parse an IPv6 address to its 128-bit value, or null. Handles `::`
// compression and mixed case; IPv4-embedded forms are out of scope.
export function parseIpv6(s: string): bigint | null {
    const str = s.trim().toLowerCase();
    if (str === '' || str.includes('.') || !/^[0-9a-f:]+$/.test(str) || str.includes(':::')) {
        return null;
    }
    const parts = str.split('::');
    if (parts.length > 2) {
        return null;
    }
    const parseGroups = (seg: string): number[] | null => {
        if (seg === '') {
            return [];
        }
        const out: number[] = [];
        for (const g of seg.split(':')) {
            if (!/^[0-9a-f]{1,4}$/.test(g)) {
                return null;
            }
            out.push(parseInt(g, 16));
        }
        return out;
    };
    let groups: number[];
    if (parts.length === 2) {
        const left = parseGroups(parts[0]);
        const right = parseGroups(parts[1]);
        if (left === null || right === null || left.length + right.length > 7) {
            return null;
        }
        const zeros = 8 - left.length - right.length;
        groups = [...left, ...Array(zeros).fill(0), ...right];
    } else {
        const g = parseGroups(parts[0]);
        if (g === null || g.length !== 8) {
            return null;
        }
        groups = g;
    }
    let v = BigInt(0);
    for (const g of groups) {
        v = (v << BigInt(16)) | BigInt(g);
    }
    return v;
}

export function isIpv6(s: string): boolean {
    return parseIpv6(s) !== null;
}

// Format a 128-bit value the way IOS displays it: uppercase hex, longest
// run of two or more zero groups compressed with `::` (first longest wins).
export function formatIpv6(v: bigint): string {
    const groups: number[] = [];
    for (let i = 0; i < 8; i++) {
        groups.push(Number((v >> BigInt((7 - i) * 16)) & BigInt(0xffff)));
    }
    let bestStart = -1;
    let bestLen = 0;
    let i = 0;
    while (i < 8) {
        if (groups[i] === 0) {
            let j = i;
            while (j < 8 && groups[j] === 0) {
                j++;
            }
            if (j - i > bestLen) {
                bestLen = j - i;
                bestStart = i;
            }
            i = j;
        } else {
            i++;
        }
    }
    const hex = (n: number) => n.toString(16).toUpperCase();
    if (bestLen < 2) {
        return groups.map(hex).join(':');
    }
    const left = groups.slice(0, bestStart).map(hex).join(':');
    const right = groups.slice(bestStart + bestLen).map(hex).join(':');
    if (left === '' && right === '') {
        return '::';
    }
    if (left === '') {
        return '::' + right;
    }
    if (right === '') {
        return left + '::';
    }
    return left + '::' + right;
}

// Canonical compressed uppercase form, or null when the text is not an
// IPv6 address. Comparing addresses always goes through this form.
export function normalizeIpv6(s: string): string | null {
    const v = parseIpv6(s);
    return v === null ? null : formatIpv6(v);
}

export function ipv6NetworkOf(addr: string, prefix: number): string | null {
    const v = parseIpv6(addr);
    if (v === null || prefix < 0 || prefix > 128) {
        return null;
    }
    const mask = prefix === 0 ? BigInt(0) : ((BigInt(1) << BigInt(prefix)) - BigInt(1)) << BigInt(128 - prefix);
    return formatIpv6(v & mask);
}

export function ipv6InNetwork(addr: string, network: string, prefix: number): boolean {
    const a = ipv6NetworkOf(addr, prefix);
    const n = ipv6NetworkOf(network, prefix);
    return a !== null && a === n;
}

// Parse `2001:db8::1/64` into its canonical address + prefix length.
export function parseIpv6Prefix(s: string): { addr: string; prefix: number } | null {
    const m = s.trim().match(/^(\S+)\/(\d+)$/);
    if (!m) {
        return null;
    }
    const addr = normalizeIpv6(m[1]);
    const prefix = Number(m[2]);
    if (addr === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 128) {
        return null;
    }
    return { addr, prefix };
}

// The 64-bit EUI-64 interface identifier for a Cisco-format MAC
// (0001.42bb.1010): insert FFFE in the middle and flip the U/L bit.
export function eui64Iid(mac: string): bigint | null {
    const hex = mac.replace(/\./g, '').toLowerCase();
    if (!/^[0-9a-f]{12}$/.test(hex)) {
        return null;
    }
    const bytes = hex.match(/../g)!.map((b) => parseInt(b, 16));
    bytes[0] ^= 0x02;
    const eui = [...bytes.slice(0, 3), 0xff, 0xfe, ...bytes.slice(3)];
    let v = BigInt(0);
    for (const b of eui) {
        v = (v << BigInt(8)) | BigInt(b);
    }
    return v;
}

// `ipv6 address 2001:db8::/64 eui-64`: the prefix's network plus the EUI-64
// identifier derived from the device MAC. Only /64 prefixes work, like
// real IOS.
export function eui64Address(prefix: string, prefixLen: number, mac: string): string | null {
    if (prefixLen !== 64) {
        return null;
    }
    const net = parseIpv6(prefix);
    const iid = eui64Iid(mac);
    if (net === null || iid === null) {
        return null;
    }
    const top = net & (BigInt("0xffffffffffffffff") << BigInt(64));
    return formatIpv6(top | iid);
}

// The automatic link-local address for a device MAC: FE80:: + EUI-64.
export function ipv6LinkLocal(mac: string): string {
    const iid = eui64Iid(mac);
    return formatIpv6((BigInt(0xfe80) << BigInt(112)) | (iid ?? BigInt(0)));
}

export function parseVlanList(s: string): number[] | null {
    if (!/^(\d+(-\d+)?)(,(\d+(-\d+)?))*$/.test(s)) {
        return null;
    }
    const out: number[] = [];
    for (const part of s.split(',')) {
        if (part.includes('-')) {
            const [a, b] = part.split('-').map(Number);
            if (a > b) {
                return null;
            }
            for (let v = a; v <= b; v++) {
                out.push(v);
            }
        } else {
            out.push(Number(part));
        }
    }
    return [...new Set(out)].sort((a, b) => a - b);
}

export function validVlanId(n: number): boolean {
    return Number.isInteger(n) && n >= 1 && n <= 4094;
}

export function normalizeIface(raw: string): string | null {
    const m = raw.trim().match(/^(f|fa|fastethernet|gi|gigabitethernet|g|eth|ethernet)(\d+)\/(\d+)$/i);
    if (!m) {
        return null;
    }
    const kind = /^(f|fa|fastethernet)$/i.test(m[1]) ? 'Fa' : 'Gi';
    return `${kind}${m[2]}/${m[3]}`;
}

export function displayIface(short: string): string {
    if (short.startsWith('Fa')) {
        return 'FastEthernet' + short.slice(2);
    }
    if (short.startsWith('Gi')) {
        return 'GigabitEthernet' + short.slice(2);
    }
    return short;
}

// ---------- command table ----------

export type PlaceholderKind = 'num' | 'vlanlist' | 'ip' | 'ip6' | 'word' | 'text' | 'iface' | 'hostname';
export interface Placeholder {
    ph: PlaceholderKind;
    name: string;
    help?: string;
}
export type Tok = string | Placeholder;

// ---------- cross-device view (Lab 17) ----------

// A fixed CDP adjacency for a lab: this device's local interface is cabled
// to a peer device's interface. Set by the lab's fresh function in labs.ts;
// empty in every other lab. The neighbor is shown only when the link is
// actually up — both sides' CDP running, CDP enabled on both interfaces,
// and neither interface shut down — so `no cdp enable` and `no cdp run`
// really hide the neighbor, like the pack's Lab 17 steps 14-16.
export interface CdpLink {
    localIface: string;
    peerId: string; // 'R1' | 'R2' | 'SW1' | 'SW2' — the other device in the lab
    peerKind: 'switch' | 'router';
    peerIface: string;
}

// One interface of a device in another engine, as seen across the lab.
// Built by the caller (the UI, or the harness) from the whole lab state;
// engines only read it, never mutate it.
export interface CrossIface {
    shutdown: boolean;
    cdpEnable: boolean;
    ip: string | null;
    speed: 'auto' | number; // Mbps; 'auto' = negotiate
    duplex: 'auto' | 'full' | 'half';
}

export interface CrossDevice {
    hostname: string;
    kind: 'switch' | 'router';
    cdpRun: boolean;
    mac: string;
    ips: string[]; // every IP this device owns (router interfaces + switch SVIs that are up)
    ifaces: Record<string, CrossIface>;
}

export type CrossMap = Record<string, CrossDevice>;

// Speed/duplex compatibility for a cabled link (Lab 17): auto on either
// side negotiates, so it is compatible with anything; two manual settings
// must agree exactly, or the link does not come up — the pack's Lab 17
// steps 20-25 (duplex half vs full, speed 10 vs 100).
export type SpeedSetting = 'auto' | number;
export type DuplexSetting = 'auto' | 'full' | 'half';

export function linkCompatible(
    aSpeed: SpeedSetting,
    aDuplex: DuplexSetting,
    bSpeed: SpeedSetting,
    bDuplex: DuplexSetting
): boolean {
    const speedOk = aSpeed === 'auto' || bSpeed === 'auto' || aSpeed === bSpeed;
    const duplexOk = aDuplex === 'auto' || bDuplex === 'auto' || aDuplex === bDuplex;
    return speedOk && duplexOk;
}

// Negotiated speed in Mbps for an interface whose setting is 'auto':
// FastEthernet negotiates 100, GigabitEthernet 1000.
export function negotiatedSpeed(iface: string, speed: SpeedSetting): number {
    if (speed !== 'auto') {
        return speed;
    }
    return iface.startsWith('Fa') ? 100 : 1000;
}

// Abbreviated interface name as CDP prints it: 'Fa0/1' -> 'Fas 0/1',
// 'Gi0/1' -> 'Gig 0/1'.
export function cdpIfaceShort(iface: string): string {
    if (iface.startsWith('Fa')) {
        return `Fas ${iface.slice(2)}`;
    }
    if (iface.startsWith('Gi')) {
        return `Gig ${iface.slice(2)}`;
    }
    return iface;
}

// The minimal view of a device that CDP needs. Both engines pass their
// own state in this shape (their `interfaces` field is the ifaces map).
export interface CdpSelf {
    cdpRun: boolean;
    cdpLinks: CdpLink[];
    interfaces: Record<string, { shutdown: boolean; cdpEnable: boolean; speed: SpeedSetting; duplex: DuplexSetting }>;
}

// Rows for `show cdp neighbors` from a lab's fixed adjacencies (Lab 17).
// A neighbor is listed only when CDP can actually flow on the link: CDP
// running on both devices, enabled on both interfaces, neither interface
// shut down, and speed/duplex compatible — so `no cdp enable`, `no cdp
// run`, a shutdown, and a duplex/speed mismatch all hide the neighbor,
// exactly like the pack's Lab 17 steps 14-16 and 20-25. Holdtime 148 is a
// fixed representative value, as in the Lab 1 render.
export function cdpNeighborRows(self: CdpSelf, cross?: CrossMap): string[] {
    const rows: string[] = [];
    for (const link of self.cdpLinks) {
        const local = self.interfaces[link.localIface];
        if (!self.cdpRun || !local || local.shutdown || !local.cdpEnable) {
            continue;
        }
        const peer = cross?.[link.peerId];
        if (!peer || !peer.cdpRun) {
            continue;
        }
        const pif = peer.ifaces[link.peerIface];
        if (!pif || pif.shutdown || !pif.cdpEnable) {
            continue;
        }
        if (!linkCompatible(local.speed, local.duplex, pif.speed, pif.duplex)) {
            continue;
        }
        const cap = link.peerKind === 'router' ? 'R' : 'S I';
        const platform = link.peerKind === 'router' ? 'C2800' : 'WS-C2960';
        rows.push(
            `${peer.hostname.padEnd(17)}${cdpIfaceShort(link.localIface).padEnd(18)}${'148'.padEnd(11)}${cap.padEnd(12)}${platform.padEnd(10)}${cdpIfaceShort(link.peerIface)}`
        );
    }
    return rows;
}

export interface HandlerCtx<T> {
    dev: T; // the device being configured
    peer: T | null; // the "other" device of the same kind, if the lab has one (switches)
    all: Record<string, T>; // every device of this kind in the lab
    cross?: CrossMap; // every device in the lab, any kind (Lab 17) — see above
    mode: Mode;
    ctx: ModeCtx;
    args: Record<string, string>;
    tokens: string[];
    raw: string;
    prompt: string;
}

export interface HandlerResult {
    out: string[];
    mode?: Mode;
    ctx?: ModeCtx;
    pendingAuth?: boolean;
    pendingConsole?: boolean;
    closeSession?: boolean;
}

export type Handler<T> = (h: HandlerCtx<T>) => HandlerResult;

export interface Def<T> {
    modes: Mode[];
    tokens: Tok[];
    desc: string;
    run: Handler<T>;
}

export function invalidLines(prompt: string, input: string, tokenIdx: number): string[] {
    const tokens = input.trim().split(/\s+/);
    let pos = 0;
    for (let i = 0; i < tokenIdx && i < tokens.length; i++) {
        pos += tokens[i].length + 1;
    }
    return [' '.repeat(prompt.length + 1 + pos) + '^', `% Invalid input detected at '^' marker.`];
}

export function invalidAt<T>(h: HandlerCtx<T>, tokenIdx: number): HandlerResult {
    return { out: invalidLines(h.prompt, h.raw, tokenIdx) };
}

// ---------- matching ----------

export function tokenMatches(tok: Tok, typed: string): boolean {
    if (typeof tok === 'string') {
        return typed.length > 0 && tok.toLowerCase().startsWith(typed.toLowerCase());
    }
    switch (tok.ph) {
        case 'num':
            return /^\d+$/.test(typed);
        case 'vlanlist':
            return /^(\d+(-\d+)?)(,(\d+(-\d+)?))*$/.test(typed);
        case 'ip':
            return isIp(typed);
        case 'ip6':
            return isIpv6(typed);
        case 'word':
            return /^\S+$/.test(typed);
        case 'hostname':
            // A hostname, not an address: `ping R2` resolves by name, but
            // `ping 10.10.10.2` must match the `ip` form, not this one —
            // otherwise the two `ping` defs are ambiguous.
            return /^\S+$/.test(typed) && !isIp(typed) && !isIpv6(typed);
        case 'text':
            return typed.length > 0;
        case 'iface':
            return normalizeIface(typed) !== null;
    }
}

// Real IOS resolves a typed word that exactly equals a keyword before
// considering longer keywords it is a prefix of: `show ip route` is not
// ambiguous with `show ipv6 route`, and `show ip` is incomplete, not
// ambiguous. Without this, adding `ipv6` commands would break every `ip`
// command. Applied per token position: when a typed token exactly equals a
// literal in some candidate, candidates whose token at that position is a
// different literal (or missing — a shorter command) are dropped.
// Placeholders that matched are kept.
function preferExactLiterals<T>(cands: { def: Def<T>; args: Record<string, string> }[], tokens: string[]): { def: Def<T>; args: Record<string, string> }[] {
    let out = cands;
    for (let i = 0; i < tokens.length; i++) {
        const exactHere = out.some((c) => {
            const tok = c.def.tokens[i];
            return typeof tok === 'string' && tok.toLowerCase() === tokens[i].toLowerCase();
        });
        if (!exactHere) {
            continue;
        }
        out = out.filter((c) => {
            const t = c.def.tokens[i];
            if (t === undefined) {
                return false;
            }
            if (typeof t === 'string') {
                return t.toLowerCase() === tokens[i].toLowerCase();
            }
            return true;
        });
    }
    return out;
}

export type MatchResult<T> =
    | { kind: 'ok'; def: Def<T>; args: Record<string, string> }
    | { kind: 'ambiguous'; token: string }
    | { kind: 'incomplete' }
    | { kind: 'invalid'; at: number };

export function matchDefs<T>(defs: Def<T>[], tokens: string[]): MatchResult<T> {
    const cands: { def: Def<T>; args: Record<string, string> }[] = [];
    for (const def of defs) {
        const args: Record<string, string> = {};
        let ok = true;
        for (let i = 0; i < tokens.length; i++) {
            const t = def.tokens[i];
            if (t === undefined) {
                ok = false;
                break;
            }
            if (typeof t === 'object' && t.ph === 'text') {
                args[t.name] = tokens.slice(i).join(' ');
                break;
            }
            if (!tokenMatches(t, tokens[i])) {
                ok = false;
                break;
            }
            if (typeof t === 'object') {
                args[t.name] = tokens[i];
            }
        }
        if (ok) {
            cands.push({ def, args });
        }
    }
    if (cands.length === 0) {
        return { kind: 'invalid', at: firstMismatchIndex(defs, tokens) };
    }
    const exact = preferExactLiterals(cands, tokens).filter(({ def }) => {
        const textIdx = def.tokens.findIndex((t) => typeof t === 'object' && t.ph === 'text');
        return textIdx === -1 ? def.tokens.length === tokens.length : textIdx < tokens.length;
    });
    if (exact.length === 1) {
        // IOS rule: a trailing abbreviation that is a proper prefix of two or
        // more possible keywords at that position is ambiguous, even if one
        // command is "complete" as typed. `sh i` is ambiguous (interfaces vs
        // ip); `sh vlan br` is not (only `brief` follows `vlan`).
        const pos = tokens.length - 1;
        const possible = new Set<string>();
        for (const def of defs) {
            let ok = true;
            for (let i = 0; i < pos; i++) {
                const tk = def.tokens[i];
                if (tk === undefined) {
                    ok = false;
                    break;
                }
                if (typeof tk === 'object' && tk.ph === 'text') {
                    ok = false;
                    break;
                }
                if (!tokenMatches(tk, tokens[i])) {
                    ok = false;
                    break;
                }
            }
            if (!ok) {
                continue;
            }
            const t = def.tokens[pos];
            if (
                typeof t === 'string' &&
                t.toLowerCase().startsWith(tokens[pos].toLowerCase()) &&
                t.toLowerCase() !== tokens[pos].toLowerCase()
            ) {
                possible.add(t);
            }
        }
        if (possible.size > 1) {
            return { kind: 'ambiguous', token: tokens[pos] };
        }
        return { kind: 'ok', def: exact[0].def, args: exact[0].args };
    }
    if (exact.length > 1) {
        return { kind: 'ambiguous', token: tokens[tokens.length - 1] };
    }
    // No exact match: ambiguous if the last typed token is a prefix of two or
    // more different next tokens, otherwise incomplete. (Exact literals
    // already narrowed the candidates above, so `show ip` is incomplete
    // rather than ambiguous with `show ipv6`.)
    const pos = tokens.length - 1;
    const nextToks = new Set<string>();
    for (const { def } of preferExactLiterals(cands, tokens)) {
        const t = def.tokens[pos];
        if (typeof t === 'string') {
            nextToks.add(t);
        }
    }
    if (nextToks.size > 1) {
        return { kind: 'ambiguous', token: tokens[pos] };
    }
    return { kind: 'incomplete' };
}

function firstMismatchIndex<T>(defs: Def<T>[], tokens: string[]): number {
    let best = 0;
    for (const def of defs) {
        let n = 0;
        for (let i = 0; i < tokens.length; i++) {
            const t = def.tokens[i];
            if (t === undefined) {
                break;
            }
            if (typeof t === 'object' && t.ph === 'text') {
                n = tokens.length;
                break;
            }
            if (!tokenMatches(t, tokens[i])) {
                break;
            }
            n = i + 1;
        }
        best = Math.max(best, n);
    }
    return Math.min(best, tokens.length - 1);
}

// ---------- help (?) and tab completion ----------

function placeholderHelp(t: Placeholder): string {
    if (t.help) {
        return t.help;
    }
    switch (t.ph) {
        case 'num':
            return '<number>';
        case 'vlanlist':
            return '<vlan-list>';
        case 'ip':
            return '<A.B.C.D>';
        case 'ip6':
            return '<X:X::X:X>';
        case 'word':
            return '<WORD>';
        case 'text':
            return '<text>';
        case 'iface':
            return '<interface>';
    }
}

function defsMatchingPrefix<T>(defs: Def<T>[], prefixTokens: string[]): Def<T>[] {
    const matched = defs.filter((def) => {
        for (let i = 0; i < prefixTokens.length; i++) {
            const t = def.tokens[i];
            if (t === undefined) {
                return false;
            }
            if (typeof t === 'object' && t.ph === 'text') {
                return true;
            }
            if (!tokenMatches(t, prefixTokens[i])) {
                return false;
            }
        }
        return true;
    });
    // Same exact-literal rule as matchDefs: `show ip ?` lists only `ip`
    // subcommands, not `ipv6` ones.
    return preferExactLiterals(
        matched.map((def) => ({ def, args: {} as Record<string, string> })),
        prefixTokens
    ).map((c) => c.def);
}

export function helpFor<T>(defs: Def<T>[], noDefs: Def<T>[], mode: Mode, input: string): string[] {
    const body = input.slice(0, -1);
    let prefixTokens: string[];
    let partial = '';
    if (body.trim() === '') {
        prefixTokens = [];
    } else if (/\s$/.test(body)) {
        prefixTokens = body.trim().split(/\s+/);
    } else {
        const toks = body.trim().split(/\s+/);
        prefixTokens = toks.slice(0, -1);
        partial = toks[toks.length - 1];
    }
    const allDefs = CONFIG_MODES.includes(mode) ? [...defs, ...noDefs.map((d) => ({ ...d, tokens: ['no', ...d.tokens] }))] : defs;
    const modeDefs = allDefs.filter((d) => d.modes.includes(mode));
    const matched = defsMatchingPrefix(modeDefs, prefixTokens);

    if (prefixTokens.length === 0 && partial === '') {
        // Bare `?`: list top-level commands.
        const seen = new Map<string, string>();
        for (const def of modeDefs) {
            const t = def.tokens[0];
            const key = typeof t === 'string' ? t : placeholderHelp(t);
            if (!seen.has(key)) {
                seen.set(key, def.desc);
            }
        }
        if (CONFIG_MODES.includes(mode)) {
            if (!seen.has('no')) {
                seen.set('no', 'Negate a command or set its defaults');
            }
        }
        const lines: string[] = [];
        for (const [cmd, desc] of [...seen.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
            lines.push(`  ${cmd.padEnd(18)}${desc}`);
        }
        return lines;
    }
    if (matched.length === 0) {
        return ['% Unrecognized command'];
    }
    const options = new Map<string, string>();
    let hasCr = false;
    for (const def of matched) {
        const pos = prefixTokens.length;
        if (pos >= def.tokens.length) {
            hasCr = true;
            continue;
        }
        const t = def.tokens[pos];
        if (typeof t === 'string') {
            if (t.toLowerCase().startsWith(partial.toLowerCase()) && !options.has(t)) {
                options.set(t, def.desc);
            }
        } else {
            options.set(placeholderHelp(t), def.desc);
        }
        const textIdx = def.tokens.findIndex((x) => typeof x === 'object' && x.ph === 'text');
        const exact = textIdx === -1 ? def.tokens.length === prefixTokens.length : textIdx < prefixTokens.length;
        if (exact) {
            hasCr = true;
        }
    }
    const lines: string[] = [];
    if (hasCr && partial === '') {
        lines.push('  <cr>');
    }
    for (const [opt] of [...options.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        lines.push(`  ${opt}`);
    }
    return lines.length > 0 ? lines : ['% Unrecognized command'];
}

export function completeInput<T>(
    defs: Def<T>[],
    noDefs: Def<T>[],
    mode: Mode,
    input: string
): { completed: string } | { options: string[] } | null {
    const trailingSpace = /\s$/.test(input);
    const trimmed = input.trim();
    if (trimmed === '') {
        return null;
    }
    const tokens = trimmed.split(/\s+/);
    let prefixTokens: string[];
    let partial: string;
    if (trailingSpace) {
        prefixTokens = tokens;
        partial = '';
    } else {
        prefixTokens = tokens.slice(0, -1);
        partial = tokens[tokens.length - 1];
    }
    let useDefs = defs.filter((d) => d.modes.includes(mode));
    let rebuildPrefix = '';
    if (prefixTokens[0] === 'no') {
        useDefs = noDefs.filter((d) => d.modes.includes(mode));
        prefixTokens = prefixTokens.slice(1);
        rebuildPrefix = 'no ';
    }
    const matched = defsMatchingPrefix(useDefs, prefixTokens);
    const options = new Map<string, boolean>(); // option -> has more tokens after it
    for (const def of matched) {
        const pos = prefixTokens.length;
        if (pos >= def.tokens.length) {
            continue;
        }
        const t = def.tokens[pos];
        if (typeof t !== 'string') {
            continue;
        }
        if (!t.toLowerCase().startsWith(partial.toLowerCase())) {
            continue;
        }
        if (!options.has(t)) {
            options.set(t, def.tokens.length > pos + 1);
        }
    }
    const list = [...options.keys()].sort();
    if (list.length === 1) {
        const opt = list[0];
        if (opt.toLowerCase() === partial.toLowerCase()) {
            return null;
        }
        return { completed: rebuildPrefix + [...prefixTokens, opt].join(' ') + (options.get(opt) ? ' ' : '') };
    }
    if (list.length > 1) {
        return { options: list };
    }
    return null;
}
