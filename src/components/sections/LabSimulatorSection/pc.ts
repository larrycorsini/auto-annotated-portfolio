// Windows host — the Admin PC in Lab 3 (192.168.1.5), the DHCP clients in
// Lab 7, and the HSRP PCs in Lab 8.
//
// A real cmd.exe-style prompt (C:\>) with ipconfig, ping, help, cls, ver.
// Ping is not faked: an outside ping walks the actual packet path through
// R1 — ingress ACL on G0/0, NAT, egress ACL on G0/1, the "internet", then
// the return ACLs (G0/1 in, G0/0 out). Any stage that denies the packet
// makes the ping time out, and every stage increments the ACL/NAT counters
// on R1 exactly as the packets would. A successful ping creates one dynamic
// NAT translation (icmp, id 49210 — the same id the static lab shows).
//
// Lab 7: a DHCP-enabled PC holds no address until `ipconfig /renew` gets
// a lease from R1's pool (or, with no pool but a helper-address, from the
// external server) — see dhcpLeaseForPc in router.ts. `ipconfig /release`
// gives the lease back. Lab 8: a PC whose gateway is an HSRP virtual IP
// pings through whichever router is currently active for the group.
//
// The PC is deliberately NOT an IOS device: it has no config mode, no
// `show` commands, and no enable secret. Unknown commands get the Windows
// "not recognized" message.

import { dhcpLeaseForPc, dhcpReleasePc, evaluateAcl, execRouterCommand, gatewayTrunkOk, hsrpActiveRouter, interVlanPathOk, ipv4ForwardHops, ipv4Owner, ipv4ReverseOk, lookupRoute, natTranslateOut, promptFor, subifUp } from './router';
import type { Packet, RouterState } from './router';
import { portSecurityLearn } from './ios';
import type { SwitchState } from './ios';
import { wifiConnect, wifiDisconnect, wifiScanLines } from './wlc';
import type { WlcState } from './wlc';
import { execCfgCommand } from './automation';
import type { CfgState } from './automation';
import { freshCtx, isIp, networkOf } from './ios-core';
import type { Mode, ModeCtx } from './ios-core';

export interface PcState {
    kind: 'pc';
    id: string;
    hostname: string; // e.g. 'ADMIN-PC'
    ip: string; // '' when a DHCP client holds no lease yet
    mask: string;
    gateway: string;
    mac: string;
    dns: string; // DNS server shown by ipconfig /all
    routerId: string; // the R1 device id in the lab ('' when the lab has no router)
    // Optional L2 attachment (Labs 4 & 6): the switch port this PC hangs off.
    switchId?: string;
    port?: string;
    vlan?: number;
    // DHCP client (Lab 7): enabled PCs start with no address and lease one
    // with `ipconfig /renew`. `lanIface` is the router interface the PC
    // hangs off (the pool / helper-address is looked up there).
    dhcpEnabled?: boolean;
    dhcpServerIp?: string | null; // the server that granted the current lease
    lanIface?: string;
    // HSRP (Lab 8): the gateway is a virtual IP, so pings go through
    // whichever router is currently active for the group.
    virtualGateway?: boolean;
    // Routed multi-hop ping (Labs 10 & 11): the PC's ping walks the real
    // forwarding path through the routers instead of the Lab 3 NAT path.
    multiHopPing?: boolean;
    // Remote session (Lab 12): an open telnet/SSH login to a router, with
    // that router's mode/ctx so input routes to its IOS engine.
    remoteSession?: {
        routerId: string;
        hostname: string;
        address: string;
        protocol: 'ssh' | 'telnet';
        user: string;
        mode: Mode;
        ctx: ModeCtx;
    } | null;
    // A login in progress (telnet/SSH): the next input answers the
    // username or password prompt.
    pendingRemote?: {
        kind: 'telnet' | 'ssh';
        routerId: string;
        address: string;
        stage: 'username' | 'password';
        username?: string;
    } | null;
    // Wireless client (Lab 15): a laptop with a Wi-Fi adapter. It holds
    // no address until it associates with a WLAN (see wifiConnect in
    // wlc.ts); `ssid` is the WLAN it is on, `apName` the AP it joined
    // through.
    wireless?: boolean;
    ssid?: string | null;
    apName?: string | null;
    // Automation workstation (Lab 16): runs the simulated `cfg` applier.
    // cfgState records what was applied and the observed milestones from
    // `cfg verify` (see automation.ts).
    automation?: boolean;
    cfgState?: CfgState;
}

// Convert a Windows MAC (00-00-11-11-11-11) to Cisco format (0000.1111.1111).
export function dashToCisco(mac: string): string {
    const hex = mac.replace(/-/g, '').toLowerCase();
    if (hex.length !== 12) {
        return mac.toLowerCase();
    }
    return `${hex.slice(0, 4)}.${hex.slice(4, 8)}.${hex.slice(8, 12)}`;
}

// The ICMP identifier the PC uses for ping — matches the static lab's
// example translation (192.168.1.5:49210).
export const PC_ICMP_ID = 49210;

export function freshPc(
    id: string,
    ip: string,
    mask: string,
    gateway: string,
    routerId: string,
    extra?: { mac?: string; switchId?: string; port?: string; vlan?: number; dhcp?: boolean; dhcpServerIp?: string | null; lanIface?: string; virtualGateway?: boolean; dns?: string; multiHopPing?: boolean; wireless?: boolean; automation?: boolean }
): PcState {
    return {
        kind: 'pc',
        id,
        hostname: id,
        ip,
        mask,
        gateway,
        mac: extra?.mac ?? '00-1A-2B-3C-4D-05',
        dns: extra?.dns ?? '8.8.8.8',
        routerId,
        switchId: extra?.switchId,
        port: extra?.port,
        vlan: extra?.vlan,
        dhcpEnabled: extra?.dhcp ?? false,
        dhcpServerIp: extra?.dhcpServerIp ?? null,
        lanIface: extra?.lanIface,
        virtualGateway: extra?.virtualGateway ?? false,
        multiHopPing: extra?.multiHopPing ?? false,
        remoteSession: null,
        pendingRemote: null,
        wireless: extra?.wireless ?? false,
        ssid: null,
        apName: null,
        automation: extra?.automation ?? false,
        cfgState: undefined
    };
}

export function pcPrompt(pc: PcState): string {
    if (pc.remoteSession) {
        return promptFor(pc.remoteSession.hostname, pc.remoteSession.mode);
    }
    return 'C:\\>';
}

export interface PcExecResult {
    out: string[];
    closeSession: boolean;
    clear: boolean;
    // The next input answers a remote login prompt (Lab 12): 'username'
    // is echoed, 'password' is masked by the UI. Also set when the user
    // is answering the `enable` password inside a remote session.
    pendingRemote?: 'username' | 'password' | null;
    pendingAuth?: boolean;
}

// Walk one echo request/reply pair through R1. Returns true when the reply
// comes back. Every ACL/NAT counter on R1 is updated per packet (4 packets
// per ping command, hence count 4).
function pcPingOutside(pc: PcState, rt: RouterState, target: string): boolean {
    const g00 = rt.interfaces['G0/0'];
    const g01 = rt.interfaces['G0/1'];
    if (!g00 || g00.shutdown) {
        return false;
    }
    const count = 4;
    const echo: Packet = { protocol: 'icmp', src: pc.ip, dst: target, dstPort: null, established: false, icmpType: 'echo' };
    // 1. Ingress ACL on G0/0 (in) — the packet entering the router.
    if (g00.accessGroupIn !== null) {
        const acl = rt.acls[g00.accessGroupIn];
        if (acl && evaluateAcl(acl, echo, count) === 'deny') {
            return false;
        }
    }
    // 2. NAT — the packet is translated (or leaves untranslated).
    const nat = natTranslateOut(rt, pc.ip, target, 'icmp', PC_ICMP_ID, count);
    const srcAfterNat = nat ? nat.globalIp : pc.ip;
    // 3. Egress ACL on G0/1 (out) — sees the translated source.
    if (g01 && g01.accessGroupOut !== null) {
        const acl = rt.acls[g01.accessGroupOut];
        if (acl && evaluateAcl(acl, { ...echo, src: srcAfterNat }, count) === 'deny') {
            return false;
        }
    }
    // No translation: the reply has no way back.
    if (!nat) {
        return false;
    }
    // 4. Return — ingress ACL on G0/1 (in) sees the echo-reply.
    const reply: Packet = { protocol: 'icmp', src: target, dst: nat.globalIp, dstPort: null, established: false, icmpType: 'echo-reply' };
    if (g01 && g01.accessGroupIn !== null) {
        const acl = rt.acls[g01.accessGroupIn];
        if (acl && evaluateAcl(acl, reply, count) === 'deny') {
            return false;
        }
    }
    // 5. Return — egress ACL on G0/0 (out) sees the reply after NAT reversal.
    if (g00.accessGroupOut !== null) {
        const acl = rt.acls[g00.accessGroupOut];
        if (acl && evaluateAcl(acl, { ...reply, dst: pc.ip }, count) === 'deny') {
            return false;
        }
    }
    return true;
}

function pingLines(pc: PcState, rt: RouterState, target: string, pcs?: Record<string, PcState>): string[] {
    const lines = [`Pinging ${target} with 32 bytes of data:`];
    const localNet = networkOf(pc.ip, pc.mask);
    const isLocal = networkOf(target, pc.mask) === localNet;
    let received = 0;
    let ttl = 55;
    if (isLocal) {
        // Same subnet — the router is not involved, but only hosts that
        // actually exist answer (no ARP reply from an empty address).
        const knownHost = target === pc.gateway || target === '192.168.1.10' || target === pc.ip;
        const peer = pcs ? Object.values(pcs).find((p) => p.id !== pc.id && p.ip === target && p.ip !== '') : undefined;
        if (knownHost) {
            received = 4;
            if (target === pc.gateway) {
                ttl = 255; // a Cisco router replies with TTL 255
            } else if (target === '192.168.1.10') {
                ttl = 64; // the server
            } else {
                ttl = 128; // this PC itself
            }
        } else if (peer && networkOf(peer.ip, peer.mask) === localNet) {
            // Another PC on the same subnet answers (Lab 7/8 LAN peers) —
            // unless the router interface the segment hangs off is down.
            const lanDown = pc.lanIface ? rt.interfaces[pc.lanIface]?.shutdown : false;
            if (!lanDown) {
                received = 4;
                ttl = 128;
            }
        }
    } else if (pcPingOutside(pc, rt, target)) {
        received = 4;
        ttl = 55;
    }
    for (let i = 0; i < 4; i++) {
        if (received === 4) {
            lines.push(`Reply from ${target}: bytes=32 time<1ms TTL=${ttl}`);
        } else {
            lines.push('Request timed out.');
        }
    }
    lines.push('');
    lines.push(`Ping statistics for ${target}:`);
    lines.push(`    Packets: Sent = 4, Received = ${received}, Lost = ${4 - received} (${received === 4 ? 0 : 100}% loss),`);
    if (received === 4) {
        lines.push('Approximate round trip times in milli-seconds:');
        lines.push('    Minimum = 0ms, Maximum = 0ms, Average = 0ms');
    }
    return lines;
}

// ---------- switch-attached ping (Labs 4 & 6) ----------

// A plain timeout transcript (no host, no route, or the path is broken).
function timeoutPingLines(target: string): string[] {
    const lines = [`Pinging ${target} with 32 bytes of data:`];
    for (let i = 0; i < 4; i++) {
        lines.push('Request timed out.');
    }
    lines.push('');
    lines.push(`Ping statistics for ${target}:`);
    lines.push('    Packets: Sent = 4, Received = 0, Lost = 4 (100% loss),');
    return lines;
}

function successPingLines(target: string, ttl: number): string[] {
    const lines = [`Pinging ${target} with 32 bytes of data:`];
    for (let i = 0; i < 4; i++) {
        lines.push(`Reply from ${target}: bytes=32 time<1ms TTL=${ttl}`);
    }
    lines.push('');
    lines.push(`Ping statistics for ${target}:`);
    lines.push('    Packets: Sent = 4, Received = 4, Lost = 0 (0% loss),');
    lines.push('Approximate round trip times in milli-seconds:');
    lines.push('    Minimum = 0ms, Maximum = 0ms, Average = 0ms');
    return lines;
}

// Is this PC's access port usable for its VLAN? (Up, access mode, right VLAN.)
function accessPortOk(sw: SwitchState, pc: PcState): boolean {
    if (!pc.port || pc.vlan === undefined) {
        return false;
    }
    const st = sw.interfaces[pc.port];
    return !!st && !st.shutdown && st.mode === 'access' && st.accessVlan === pc.vlan;
}

// Same-VLAN L2 path between two PCs: both access ports right, and — when
// they hang off different switches — a trunk between the switches carrying
// the VLAN (same-named trunk port on both ends, up on both ends).
function l2PathOk(swSrc: SwitchState, pcSrc: PcState, swDst: SwitchState, pcDst: PcState): boolean {
    if (!accessPortOk(swSrc, pcSrc) || !accessPortOk(swDst, pcDst)) {
        return false;
    }
    if (pcSrc.vlan !== pcDst.vlan) {
        return false;
    }
    if (swSrc === swDst) {
        return true;
    }
    const vlan = pcSrc.vlan ?? 0;
    for (const name of Object.keys(swSrc.interfaces)) {
        const a = swSrc.interfaces[name];
        const b = swDst.interfaces[name];
        if (!a || !b) {
            continue;
        }
        const carries = (st: { mode: string; trunkAllowed: number[] | 'all' }) =>
            st.mode === 'trunk' && (st.trunkAllowed === 'all' || st.trunkAllowed.includes(vlan));
        if (!a.shutdown && !b.shutdown && carries(a) && carries(b)) {
            return true;
        }
    }
    return false;
}

// Ping from a switch-attached PC. Nothing is faked: the reply comes back
// only when the real path exists in state — access ports, trunk, and (for
// inter-VLAN) the router subinterfaces — and port security on either port
// can drop the frame or error-disable the port (Lab 6). Learning happens
// on frame receipt: the source MAC is learned on the source port even when
// the rest of the path is broken.
function pingLinesSwitch(
    pc: PcState,
    switches: Record<string, SwitchState>,
    pcs: Record<string, PcState>,
    router: RouterState | undefined,
    target: string
): string[] {
    const sw = switches[pc.switchId ?? ''];
    if (!sw) {
        return timeoutPingLines(target);
    }
    if (target === pc.ip) {
        return successPingLines(target, 128);
    }
    // The source MAC arrives on the source port first (learning + any
    // port-security violation happen here, before the path is checked).
    if (pc.port) {
        const srcPort = sw.interfaces[pc.port];
        if (!srcPort || srcPort.shutdown) {
            return timeoutPingLines(target);
        }
        if (portSecurityLearn(sw, pc.port, dashToCisco(pc.mac)) !== 'ok') {
            return timeoutPingLines(target);
        }
    }
    const isLocal = networkOf(target, pc.mask) === networkOf(pc.ip, pc.mask);
    // The gateway: a router subinterface in this PC's VLAN.
    if (target === pc.gateway && pc.gateway && router) {
        const key = Object.keys(router.subifs).find(
            (k) => router.subifs[k].ip === target && router.subifs[k].vlan === pc.vlan
        );
        if (!key || !subifUp(router, key)) {
            return timeoutPingLines(target);
        }
        const parent = router.interfaces[router.subifs[key].parent];
        if (!parent || parent.shutdown) {
            return timeoutPingLines(target);
        }
        // The trunk from this switch to the router must carry the VLAN
        // (gatewayTrunkOk: only the cabled router uplink counts when the
        // switch names one, Lab 14 — a trunk to another switch is not a
        // way to the router).
        const vlan = pc.vlan ?? 0;
        const trunkOk = gatewayTrunkOk(sw, router, vlan);
        if (!trunkOk || !accessPortOk(sw, pc)) {
            return timeoutPingLines(target);
        }
        return successPingLines(target, 255);
    }
    // Another PC on the LAN.
    const dst = Object.values(pcs).find((p) => p.id !== pc.id && p.ip === target);
    if (dst && dst.switchId && switches[dst.switchId]) {
        const swDst = switches[dst.switchId];
        if (isLocal) {
            // Same subnet, same VLAN: pure L2.
            if (!l2PathOk(sw, pc, swDst, dst)) {
                return timeoutPingLines(target);
            }
        } else {
            // Different subnet: inter-VLAN through the router (Lab 4).
            if (!router || !accessPortOk(sw, pc) || !accessPortOk(swDst, dst)) {
                return timeoutPingLines(target);
            }
            if (!interVlanPathOk(sw, router, pc.vlan ?? 0, dst.vlan ?? 0)) {
                return timeoutPingLines(target);
            }
        }
        // The reply: the destination MAC is learned on the destination port.
        if (dst.port && portSecurityLearn(swDst, dst.port, dashToCisco(dst.mac)) !== 'ok') {
            return timeoutPingLines(target);
        }
        return successPingLines(target, 128);
    }
    // No host at this address, or an outside address with no route: silence.
    return timeoutPingLines(target);
}

// Ping from an HSRP PC (Lab 8): the gateway is a virtual IP, so the
// packet goes through whichever router is currently active for the group.
// The virtual IP answers only while a router is active; an outside target
// answers only when the active router has a route to it.
function hsrpPingLines(pc: PcState, routers: Record<string, RouterState>, pcs: Record<string, PcState>, target: string): string[] {
    let received = 0;
    let ttl = 55;
    if (target === pc.ip) {
        received = 4;
        ttl = 128;
    } else {
        const active = hsrpActiveRouter(routers, pc.gateway);
        const peer = Object.values(pcs).find((p) => p.id !== pc.id && p.ip === target && p.ip !== '');
        if (peer && networkOf(peer.ip, peer.mask) === networkOf(pc.ip, pc.mask)) {
            received = 4;
            ttl = 128;
        } else if (target === pc.gateway && active) {
            received = 4;
            ttl = 255;
        } else if (active && networkOf(target, pc.mask) !== networkOf(pc.ip, pc.mask)) {
            const route = lookupRoute(active, routers, target);
            if (route && (route.kind === 'C' || route.kind === 'S')) {
                received = 4;
                ttl = 55;
            }
        }
    }
    const lines = [`Pinging ${target} with 32 bytes of data:`];
    for (let i = 0; i < 4; i++) {
        if (received === 4) {
            lines.push(`Reply from ${target}: bytes=32 time<1ms TTL=${ttl}`);
        } else {
            lines.push('Request timed out.');
        }
    }
    lines.push('');
    lines.push(`Ping statistics for ${target}:`);
    lines.push(`    Packets: Sent = 4, Received = ${received}, Lost = ${4 - received} (${received === 4 ? 0 : 100}% loss),`);
    if (received === 4) {
        lines.push('Approximate round trip times in milli-seconds:');
        lines.push('    Minimum = 0ms, Maximum = 0ms, Average = 0ms');
    }
    return lines;
}

// Ping from a routed PC (Labs 10 & 11): the echo walks the real
// forwarding path — forward through each router's longest-prefix match,
// then back along the return path. Only a host that actually exists
// (a peer PC or a router interface) answers, and the TTL reflects the
// hops: a router interface replies at 255 minus the return hops, a host
// at 128 minus the forward hops plus the one hop out of this PC.
function routedPingLines(pc: PcState, routers: Record<string, RouterState>, pcs: Record<string, PcState>, target: string): string[] {
    if (target === pc.ip) {
        return successPingLines(target, 128);
    }
    const peer = Object.values(pcs).find((p) => p.id !== pc.id && p.ip === target && p.ip !== '');
    const owner = ipv4Owner(routers, target);
    // The gateway answers at TTL 255; anything else on the local subnet
    // must be a real peer PC.
    if (target === pc.gateway) {
        return owner ? successPingLines(target, 255) : timeoutPingLines(target);
    }
    if (peer && networkOf(peer.ip, peer.mask) === networkOf(pc.ip, pc.mask)) {
        return successPingLines(target, 128);
    }
    // A remote target answers only when a host actually lives there, the
    // forward path exists, and the return path exists.
    if (!peer && !owner) {
        return timeoutPingLines(target);
    }
    const hops = ipv4ForwardHops(routers, pc.routerId, target);
    if (hops === null || !ipv4ReverseOk(routers, pc.routerId, target)) {
        return timeoutPingLines(target);
    }
    let ttl: number;
    if (owner) {
        const back = ipv4ForwardHops(routers, owner.id, pc.ip) ?? 0;
        ttl = 255 - back;
    } else {
        ttl = 128 - (hops + 1);
    }
    return successPingLines(target, ttl);
}

// Ping from a wireless laptop (Lab 15): the packet goes through the
// associated AP and the WLC's interfaces. A peer laptop answers only
// when it is associated too (any WLAN — the switch routes between the
// Corporate and Guest VLANs, as in the pack's final ping, TTL 127);
// the gateway answers at TTL 255 while associated; anything else is
// silence. An unassociated laptop has no address to send from.
function wirelessPingLines(pc: PcState, pcs: Record<string, PcState>, target: string): string[] {
    if (target === pc.ip && pc.ip) {
        return successPingLines(target, 128);
    }
    if (!pc.ssid || !pc.ip) {
        return timeoutPingLines(target);
    }
    if (target === pc.gateway) {
        return successPingLines(target, 255);
    }
    const peer = Object.values(pcs).find((p) => p.id !== pc.id && p.ip === target && p.ip !== '');
    if (peer && peer.wireless && peer.ssid) {
        return successPingLines(target, 127);
    }
    return timeoutPingLines(target);
}

function ipconfigLines(pc: PcState, all: boolean): string[] {
    const lines = ['Windows IP Configuration', ''];
    if (all) {
        lines.push(`   Host Name . . . . . . . . . . . . : ${pc.hostname}`);
        lines.push('   Primary Dns Suffix  . . . . . . . :');
        lines.push('   Node Type . . . . . . . . . . . . : Hybrid');
        lines.push('   IP Routing Enabled. . . . . . . . : No');
        lines.push('   WINS Proxy Enabled. . . . . . . . : No');
        if (pc.wireless) {
            lines.push(`   SSID  . . . . . . . . . . . . . . : ${pc.ssid ?? '(not connected)'}`);
        }
        lines.push('');
    }
    lines.push(pc.wireless ? 'Wireless LAN adapter Wi-Fi:' : 'Ethernet adapter Ethernet0:');
    lines.push('');
    lines.push('   Connection-specific DNS Suffix  . :');
    if (all) {
        lines.push(`   Description . . . . . . . . . . . : ${pc.wireless ? 'Intel(R) Wireless-AC 9560' : 'Intel(R) Ethernet Connection'}`);
        lines.push(`   Physical Address. . . . . . . . . : ${pc.mac}`);
        // A DHCP client with no lease yet shows DHCP Enabled Yes and no
        // address — the sim prints 0.0.0.0 for the missing fields.
        lines.push(`   DHCP Enabled. . . . . . . . . . . : ${pc.dhcpEnabled ? 'Yes' : 'No'}`);
        lines.push('   Autoconfiguration Enabled . . . . : Yes');
    }
    lines.push(`   IPv4 Address. . . . . . . . . . . : ${pc.ip || '0.0.0.0'}`);
    lines.push(`   Subnet Mask . . . . . . . . . . . : ${pc.mask || '0.0.0.0'}`);
    lines.push(`   Default Gateway . . . . . . . . . : ${pc.gateway}`);
    if (all) {
        if (pc.dhcpEnabled && pc.dhcpServerIp) {
            lines.push(`   DHCP Server . . . . . . . . . . . : ${pc.dhcpServerIp}`);
        }
        lines.push(`   DNS Servers . . . . . . . . . . . : ${pc.dns}`);
        lines.push('   NetBIOS over Tcpip. . . . . . . . : Enabled');
    }
    return lines;
}

// `ipconfig /renew` (Lab 7): ask the DHCP server for a lease. The lease
// comes from R1's pool when it is complete, or from the external server
// when the LAN interface has a helper-address — otherwise Windows reports
// that no DHCP server could be contacted.
function ipconfigRenew(pc: PcState, rt: RouterState | undefined): string[] {
    const lines = ['Windows IP Configuration', ''];
    if (!pc.dhcpEnabled) {
        return [...lines, 'No operation can be performed on Ethernet0 while it has its media disconnected.'];
    }
    if (!rt) {
        return [...lines, 'An error occurred while renewing interface Ethernet0 : unable to contact your DHCP server. Request has timed out.'];
    }
    const lease = dhcpLeaseForPc(rt, pc);
    if (!lease) {
        return [...lines, 'An error occurred while renewing interface Ethernet0 : unable to contact your DHCP server. Request has timed out.'];
    }
    pc.ip = lease.ip;
    pc.mask = lease.mask;
    pc.gateway = lease.gateway;
    pc.dns = lease.dns;
    pc.dhcpServerIp = lease.serverIp;
    return lines;
}

// `ipconfig /release` (Lab 7): give the lease back and clear the address.
function ipconfigRelease(pc: PcState, rt: RouterState | undefined): string[] {
    const lines = ['Windows IP Configuration', ''];
    if (!pc.dhcpEnabled) {
        return [...lines, 'No operation can be performed on Ethernet0 while it has its media disconnected.'];
    }
    if (rt) {
        dhcpReleasePc(rt, pc);
    }
    pc.ip = '';
    pc.mask = '';
    pc.gateway = '';
    pc.dns = '8.8.8.8';
    pc.dhcpServerIp = null;
    return lines;
}

// Close an open remote session: drop it from the router's `show users`
// list and from the PC, and print the disconnect line. (The PC console
// itself stays open — only the remote session ends.)
function closeRemoteSession(pc: PcState, rt: RouterState, extraOut: string[] = []): PcExecResult {
    const rs = pc.remoteSession;
    if (rs) {
        // Entries in `remoteSessions` are keyed by the *peer's* address
        // (pc.ip), not the router address stored on the session itself.
        rt.remoteSessions = rt.remoteSessions.filter((s) => !(s.address === pc.ip && s.user === rs.user));
    }
    const address = rs?.address ?? '';
    pc.remoteSession = null;
    return { out: [...extraOut, `[Connection to ${address} closed by foreign host]`], closeSession: false, clear: false };
}

// Does this router's VTY access-class admit the PC? (The ACL is checked
// as a TCP packet from the PC to the router's VTY port.)
function remoteAclAllows(rt: RouterState, pc: PcState, address: string, port: number): boolean {
    if (rt.vtyAccessClass === null) {
        return true;
    }
    const acl = rt.acls[rt.vtyAccessClass];
    if (!acl) {
        return true;
    }
    const pkt: Packet = { protocol: 'tcp', src: pc.ip, dst: address, dstPort: port, established: false, icmpType: null };
    return evaluateAcl(acl, pkt) === 'permit';
}

// Start a telnet/SSH connection attempt to a router interface address.
// Returns the opening lines and, when login is required, the pending
// stage for the UI to prompt for. The checks run in the order a real
// connection would hit them: no such host, ACL refusal, transport
// restriction, then the login prompt.
function startRemote(
    pc: PcState,
    routers: Record<string, RouterState>,
    kind: 'telnet' | 'ssh',
    address: string,
    userArg?: string
): PcExecResult {
    const noResult = { out: [], closeSession: false, clear: false };
    const target = Object.values(routers).find((rt) => {
        for (const st of Object.values(rt.interfaces)) {
            if (st.ip === address && !st.shutdown) {
                return true;
            }
        }
        return false;
    });
    if (!target) {
        return {
            ...noResult,
            out: [`Trying ${address}...`, 'Could not open connection to the host, on port 23: Connect failed']
        };
    }
    const port = kind === 'ssh' ? 22 : 23;
    if (!remoteAclAllows(target, pc, address, port)) {
        target.remoteAccessHistory.remoteRefused = true;
        return { ...noResult, out: [`Trying ${address}...`, '% Connection refused by remote host'] };
    }
    if (kind === 'telnet') {
        if (target.vtyTransport === 'ssh') {
            target.remoteAccessHistory.telnetBlockedSshOnly = true;
            return { ...noResult, out: [`Trying ${address}...`, 'Open', `[Connection to ${address} closed by remote host]`] };
        }
        if (target.vtyTransport === 'none') {
            target.remoteAccessHistory.remoteRefused = true;
            return { ...noResult, out: [`Trying ${address}...`, '% Connection refused by remote host'] };
        }
    } else {
        // SSH needs the server running: a domain name and an RSA key.
        // (The VTY transport must also allow SSH.)
        if (target.vtyTransport === 'telnet' || target.vtyTransport === 'none') {
            target.remoteAccessHistory.remoteRefused = true;
            return { ...noResult, out: [`ssh: connect to host ${address} port 22: Connection refused`] };
        }
        if (!target.domainName || target.rsaKeyBits === null) {
            return { ...noResult, out: [`ssh: connect to host ${address} port 22: Connection refused`] };
        }
    }
    // The login banner (if set) prints when the connection opens, before
    // any Username:/Password: prompt — same as real IOS.
    const openLines: string[] = [`Trying ${address}...`, 'Open'];
    if (target.bannerLogin) {
        openLines.push('', target.bannerLogin, '');
    }
    const localAuth = target.vtyLoginLocal || target.aaaAuthLoginDefault === 'local';
    if (kind === 'ssh' && userArg) {
        // `ssh -l admin <ip>`: the username is already known, so only the
        // password is asked for.
        pc.pendingRemote = { kind, routerId: target.id, address, stage: 'password', username: userArg };
        return { ...noResult, out: openLines, pendingRemote: 'password' };
    }
    if (localAuth) {
        pc.pendingRemote = { kind, routerId: target.id, address, stage: 'username' };
        return { ...noResult, out: openLines, pendingRemote: 'username' };
    }
    if (target.vtyLogin && target.vtyPassword) {
        pc.pendingRemote = { kind, routerId: target.id, address, stage: 'password' };
        return { ...noResult, out: openLines, pendingRemote: 'password' };
    }
    // No login required on the line: straight in.
    pc.remoteSession = { routerId: target.id, hostname: target.hostname, address, protocol: kind, user: '', mode: 'user', ctx: freshCtx() };
    target.remoteSessions.push({ user: '', address: pc.ip, protocol: kind, line: 0 });
    if (kind === 'ssh') {
        target.remoteAccessHistory.sshLoginOk = true;
    }
    return { ...noResult, out: openLines };
}

// The answer to a remote Username:/Password: prompt.
function answerRemoteLogin(pc: PcState, routers: Record<string, RouterState>, input: string): PcExecResult {
    const pending = pc.pendingRemote!;
    const target = routers[pending.routerId];
    const denied = (extra: string[] = []): PcExecResult => {
        pc.pendingRemote = null;
        return {
            out: ['% Access denied', ...extra, `[Connection to ${pending.address} closed by foreign host]`],
            closeSession: false,
            clear: false
        };
    };
    if (!target) {
        pc.pendingRemote = null;
        return { out: ['[Connection closed by foreign host]'], closeSession: false, clear: false };
    }
    if (pending.stage === 'username') {
        pc.pendingRemote = { ...pending, stage: 'password', username: input };
        return { out: [], closeSession: false, clear: false, pendingRemote: 'password' };
    }
    // Password stage.
    const localAuth = target.vtyLoginLocal || target.aaaAuthLoginDefault === 'local';
    const username = pending.username ?? '';
    if (localAuth) {
        if (target.localUsers[username] !== input) {
            return denied();
        }
    } else if (target.vtyPassword) {
        if (input !== target.vtyPassword) {
            return denied();
        }
    }
    pc.pendingRemote = null;
    pc.remoteSession = { routerId: target.id, hostname: target.hostname, address: pending.address, protocol: pending.kind, user: username, mode: 'user', ctx: freshCtx() };
    target.remoteSessions.push({ user: username, address: pc.ip, protocol: pending.kind, line: 0 });
    if (pending.kind === 'ssh') {
        target.remoteAccessHistory.sshLoginOk = true;
    }
    return { out: [], closeSession: false, clear: false };
}

export function execPcCommand(opts: {
    pc: PcState;
    router?: RouterState;
    routers?: Record<string, RouterState>;
    switches?: Record<string, SwitchState>;
    pcs?: Record<string, PcState>;
    wlcs?: Record<string, WlcState>;
    pendingAuth?: boolean;
    pendingRemote?: 'username' | 'password' | null;
    raw: string;
}): PcExecResult {
    const { pc, router: rt, routers, switches, pcs, wlcs, pendingAuth, pendingRemote, raw } = opts;
    const input = raw.trim();
    const lower = input.toLowerCase();
    if (input === '') {
        return { out: [], closeSession: false, clear: false };
    }
    const tokens = input.split(/\s+/);
    const cmd = tokens[0].toLowerCase();

    // Answering the `enable` password inside a remote session: the input
    // goes straight to the router engine as the pending-auth answer.
    if (pendingAuth && pc.remoteSession && routers) {
        const rs = pc.remoteSession;
        const target = routers[rs.routerId];
        if (!target) {
            pc.remoteSession = null;
            return { out: ['[Connection closed by foreign host]'], closeSession: false, clear: false };
        }
        const res = execRouterCommand({ dev: target, all: routers, mode: rs.mode, ctx: rs.ctx, pendingAuth: true, raw: input });
        rs.mode = res.nextMode;
        rs.ctx = res.nextCtx;
        return { out: res.out, closeSession: false, clear: false, pendingAuth: res.pendingAuth };
    }

    // Answering a remote login prompt (telnet/SSH username or password).
    if (pendingRemote && pc.pendingRemote && routers) {
        return answerRemoteLogin(pc, routers, input);
    }

    // Inside an open remote session, everything except `exit`/`logout`
    // at user EXEC goes to the router's IOS engine.
    if (pc.remoteSession && routers) {
        const rs = pc.remoteSession;
        const target = routers[rs.routerId];
        if (!target) {
            pc.remoteSession = null;
            return { out: ['[Connection closed by foreign host]'], closeSession: false, clear: false };
        }
        if ((cmd === 'exit' || cmd === 'logout') && rs.mode === 'user') {
            return closeRemoteSession(pc, target);
        }
        const res = execRouterCommand({ dev: target, all: routers, mode: rs.mode, ctx: rs.ctx, pendingAuth: false, raw: input });
        rs.mode = res.nextMode;
        rs.ctx = res.nextCtx;
        if (res.closeSession) {
            return closeRemoteSession(pc, target, res.out);
        }
        return { out: res.out, closeSession: false, clear: false, pendingAuth: res.pendingAuth };
    }

    if (cmd === 'exit') {
        return { out: [], closeSession: true, clear: false };
    }
    if (cmd === 'cls') {
        return { out: [], closeSession: false, clear: true };
    }
    if (cmd === 'help') {
        const lines = [
            'Supported commands in this lab:',
            '  ipconfig          Show the IP configuration',
            '  ipconfig /all     Show the full IP configuration',
            '  ipconfig /renew   Renew the DHCP lease (DHCP labs)',
            '  ipconfig /release Release the DHCP lease (DHCP labs)',
            '  ping <ip>         Ping an address (goes through R1)',
            '  telnet <ip>       Open a Telnet session to a router',
            '  ssh [-l user] <ip> Open an SSH session to a router',
            '  ver               Show the Windows version',
            '  hostname          Show this computer name',
            '  cls               Clear the screen',
            '  exit              Close this console'
        ];
        if (pc.wireless) {
            lines.splice(
                7,
                0,
                '  wifi              List visible wireless networks',
                '  wifi connect <ssid> [key|user] [password]  Join a WLAN',
                '  wifi disconnect   Leave the wireless network'
            );
        }
        if (pc.automation) {
            lines.splice(
                7,
                0,
                '  cfg scripts       List the config snippets in this lab',
                '  cfg show <script> Print a snippet before applying it',
                '  cfg apply <script> Apply a snippet and show the diff',
                '  cfg diff          Show the diff from the last apply',
                '  cfg verify        Check the live state for what broke'
            );
        }
        return {
            out: lines,
            closeSession: false,
            clear: false
        };
    }
    if (cmd === 'ver') {
        return { out: ['', 'Microsoft Windows [Version 10.0.19045.0]'], closeSession: false, clear: false };
    }
    if (cmd === 'hostname') {
        return { out: [pc.hostname], closeSession: false, clear: false };
    }
    if (cmd === 'telnet') {
        if (!routers) {
            return { out: ['Telnet is not available in this lab.'], closeSession: false, clear: false };
        }
        if (tokens.length < 2 || !isIp(tokens[1])) {
            return { out: ['Usage: telnet <ip>'], closeSession: false, clear: false };
        }
        return startRemote(pc, routers, 'telnet', tokens[1]);
    }
    if (cmd === 'ssh') {
        if (!routers) {
            return { out: ['SSH is not available in this lab.'], closeSession: false, clear: false };
        }
        // `ssh -l admin 10.0.0.1`, `ssh admin@10.0.0.1`, or `ssh 10.0.0.1`.
        let userArg: string | undefined;
        let address: string | undefined;
        for (const t of tokens.slice(1)) {
            if (t === '-l') {
                continue;
            }
            if (t.includes('@')) {
                const [u, a] = t.split('@');
                userArg = u;
                address = a;
            } else if (userArg === undefined && tokens.includes('-l') && !isIp(t)) {
                userArg = t;
            } else {
                address = t;
            }
        }
        if (!address || !isIp(address)) {
            return { out: ['Usage: ssh [-l user] <ip>'], closeSession: false, clear: false };
        }
        return startRemote(pc, routers, 'ssh', address, userArg);
    }
    if (cmd === 'wifi') {
        if (!pc.wireless) {
            return {
                out: [`'${tokens[0]}' is not recognized as an internal or external command,`, 'operable program or batch file.'],
                closeSession: false,
                clear: false
            };
        }
        const wlc = wlcs ? Object.values(wlcs)[0] : undefined;
        if (!wlc) {
            return { out: ['No wireless controller in this lab.'], closeSession: false, clear: false };
        }
        if (tokens.length === 1) {
            return { out: wifiScanLines(wlc, switches ?? {}, pc), closeSession: false, clear: false };
        }
        if (tokens[1].toLowerCase() === 'connect') {
            if (tokens.length < 3) {
                return { out: ['Usage: wifi connect <ssid> [key|user] [password]'], closeSession: false, clear: false };
            }
            return { out: wifiConnect(wlc, switches ?? {}, pc, tokens[2], tokens[3], tokens[4]), closeSession: false, clear: false };
        }
        if (tokens[1].toLowerCase() === 'disconnect') {
            return { out: wifiDisconnect(wlc, pc), closeSession: false, clear: false };
        }
        return { out: ['Usage: wifi [connect <ssid> [key|user] [password] | disconnect]'], closeSession: false, clear: false };
    }
    if (cmd === 'cfg') {
        if (!pc.automation) {
            return {
                out: [`'${tokens[0]}' is not recognized as an internal or external command,`, 'operable program or batch file.'],
                closeSession: false,
                clear: false
            };
        }
        return { out: execCfgCommand(pc, switches ?? {}, routers ?? {}, tokens.slice(1)), closeSession: false, clear: false };
    }
    if (cmd === 'ipconfig') {
        if (tokens.length === 1) {
            return { out: ipconfigLines(pc, false), closeSession: false, clear: false };
        }
        if (tokens.length === 2 && tokens[1].toLowerCase() === '/all') {
            return { out: ipconfigLines(pc, true), closeSession: false, clear: false };
        }
        if (tokens.length === 2 && tokens[1].toLowerCase() === '/renew') {
            return { out: ipconfigRenew(pc, rt), closeSession: false, clear: false };
        }
        if (tokens.length === 2 && tokens[1].toLowerCase() === '/release') {
            return { out: ipconfigRelease(pc, rt), closeSession: false, clear: false };
        }
        return { out: ['Usage: ipconfig [/all | /renew | /release]'], closeSession: false, clear: false };
    }
    if (cmd === 'ping') {
        if (tokens.length < 2) {
            return {
                out: ['Usage: ping [-t] [-a] [-n count] [-l size] [-f] [-i TTL] [-v TOS]', '       [-r count] [-s count] [[-j host-list] | [-k host-list]]', '       [-w timeout] [-R] [-S srcaddr] [-4] [-6] target_name'],
                closeSession: false,
                clear: false
            };
        }
        const target = tokens[1];
        if (!isIp(target)) {
            return {
                out: [`Ping request could not find host ${target}. Please check the name and try again.`],
                closeSession: false,
                clear: false
            };
        }
        // A DHCP client with no lease has no source address to send from.
        if (pc.dhcpEnabled && !pc.ip) {
            return { out: timeoutPingLines(target), closeSession: false, clear: false };
        }
        // Wireless laptops (Lab 15) ping through their AP and the WLC.
        if (pc.wireless && wlcs) {
            return { out: wirelessPingLines(pc, pcs ?? {}, target), closeSession: false, clear: false };
        }
        // HSRP PCs (Lab 8) ping through the currently active router.
        if (pc.virtualGateway && routers) {
            return { out: hsrpPingLines(pc, routers, pcs ?? {}, target), closeSession: false, clear: false };
        }
        // Routed PCs (Labs 10 & 11) ping along the real forwarding path.
        if (pc.multiHopPing && routers) {
            return { out: routedPingLines(pc, routers, pcs ?? {}, target), closeSession: false, clear: false };
        }
        // Switch-attached PCs (Labs 4 & 6) ping through the switch path.
        if (pc.switchId && switches) {
            return { out: pingLinesSwitch(pc, switches, pcs ?? {}, rt, target), closeSession: false, clear: false };
        }
        if (!rt) {
            return { out: timeoutPingLines(target), closeSession: false, clear: false };
        }
        // The gateway must be reachable for outside targets.
        const g00 = rt.interfaces['G0/0'];
        if (networkOf(target, pc.mask) !== networkOf(pc.ip, pc.mask) && (!g00 || g00.shutdown)) {
            return {
                out: [
                    `Pinging ${target} with 32 bytes of data:`,
                    'PING: transmit failed. General failure.',
                    'PING: transmit failed. General failure.',
                    'PING: transmit failed. General failure.',
                    'PING: transmit failed. General failure.',
                    '',
                    `Ping statistics for ${target}:`,
                    '    Packets: Sent = 4, Received = 0, Lost = 4 (100% loss),'
                ],
                closeSession: false,
                clear: false
            };
        }
        return { out: pingLines(pc, rt, target, pcs), closeSession: false, clear: false };
    }
    return {
        out: [`'${tokens[0]}' is not recognized as an internal or external command,`, 'operable program or batch file.'],
        closeSession: false,
        clear: false
    };
}

// Tab completion for the PC prompt: completes the command word.
// Wireless laptops (Lab 15) also complete `wifi`; automation
// workstations (Lab 16) also complete `cfg`.
export function completePcInput(input: string, wireless = false, automation = false): { completed: string } | { options: string[] } | null {
    const trimmed = input.trim();
    if (trimmed === '' || /\s/.test(trimmed)) {
        return null;
    }
    const cmds = ['ipconfig', 'ping', 'telnet', 'ssh', 'help', 'cls', 'ver', 'hostname', 'exit'];
    if (wireless) {
        cmds.push('wifi');
    }
    if (automation) {
        cmds.push('cfg');
    }
    const matches = cmds.filter((c) => c.startsWith(trimmed.toLowerCase()));
    if (matches.length === 1) {
        return { completed: matches[0] + ' ' };
    }
    if (matches.length > 1) {
        return { options: matches };
    }
    return null;
}
