// Per-lab definitions for the simulator — topology, devices, hints, and the
// step evaluation for each lab. The engines (ios.ts / router.ts / pc.ts) do
// the command work; this file only says which devices a lab has, how they
// are laid out, and what counts as done.
//
// Adding a new lab (see README.md in this folder):
//   1. Add its devices here (fresh state + topology layout).
//   2. Add its step list + hints + an evaluate function.
//   3. Add a `lab:` entry in the page frontmatter and wire this section in.
// The engines are device-type driven, so a new lab reuses the switch,
// router, and PC command tables — it does not need a new engine.

import { LABS } from '../CcnaLabSection/index';
import {
    LAB_STEPS,
    LAB_STEPS_ETHERCHANNEL,
    LAB_STEPS_PORT_SECURITY,
    cloneSwitch,
    evaluateEtherchannel,
    evaluateLab,
    evaluatePortSecurity,
    freshSwitch,
    sviUp
} from './ios';
import type { StepEval, SwitchState } from './ios';
import {
    LAB_STEPS_ACL_NAT,
    LAB_STEPS_DEVICE_MANAGEMENT,
    LAB_STEPS_DEVICE_SECURITY,
    LAB_STEPS_DHCP,
    LAB_STEPS_HSRP,
    LAB_STEPS_IGP,
    LAB_STEPS_INTER_VLAN,
    LAB_STEPS_IPV6,
    LAB_STEPS_LIFE_OF_PACKET,
    LAB_STEPS_OSPF,
    LAB_STEPS_ROUTER_SWITCH_BASICS,
    LAB_STEPS_STATIC_ROUTES,
    LAB_STEPS_TROUBLESHOOTING,
    cloneRouter,
    evaluateAclNat,
    evaluateDeviceManagement,
    evaluateDeviceSecurity,
    evaluateDhcp,
    evaluateHsrp,
    evaluateIgp,
    evaluateInterVlan,
    evaluateIpv6,
    evaluateLifeOfPacket,
    evaluateOspf,
    evaluateRouterSwitchBasics,
    evaluateStaticRoutes,
    evaluateTroubleshooting,
    freshRouter
} from './router';
import type { CrossMap } from './ios-core';
import type { RouterState } from './router';
import { freshPc } from './pc';
import type { PcState } from './pc';
import { cloneWlc, evaluateWireless, freshWlc, LAB_STEPS_WIRELESS } from './wlc';
import type { WlcState } from './wlc';
import { evaluateAutomation, LAB_STEPS_AUTOMATION } from './automation';

export type LabId = 'vlans' | 'ospf' | 'acl-nat' | 'inter-vlan' | 'etherchannel' | 'port-security' | 'dhcp' | 'hsrp' | 'ipv6' | 'static-routes' | 'igp-fundamentals' | 'device-security' | 'device-management' | 'troubleshooting' | 'wireless' | 'automation' | 'router-switch-basics' | 'life-of-packet';

export interface LabState {
    switches: Record<string, SwitchState>;
    routers: Record<string, RouterState>;
    pcs: Record<string, PcState>;
    // Only the wireless lab has a controller; absent in every other lab.
    wlcs?: Record<string, WlcState>;
}

export type DeviceKind = 'switch' | 'router' | 'pc' | 'node' | 'wlc';

export interface LabDeviceMeta {
    id: string;
    kind: DeviceKind;
    label: string; // shown when the device has no custom hostname
    sublabel: string; // address / role line under the device
    clickable: boolean; // opens a console; 'node' devices are never clickable
}

// One column of the topology canvas: either a stack of device ids or a
// connector line with a label. Columns render left to right.
export type TopologyColumn = { devices: string[] } | { link: string };

export interface LabDef {
    id: LabId;
    heading: string;
    scenario: string;
    intro: string;
    devices: LabDeviceMeta[];
    topologyColumns: TopologyColumn[];
    steps: { title: string; hint: string }[];
    hints: string[]; // 3 progressive hints
    evaluate: (s: LabState) => StepEval[];
    fresh: () => LabState;
}

// The Lab 3 edge router starts the way the static lab does: interfaces
// addressed and up, with a default route to the provider (the 29-1 pack's
// setup — the addressing is pre-configured so the lab can focus on ACL/NAT).
function freshLab3Router(): RouterState {
    const r1 = freshRouter('R1', ['G0/0', 'G0/1'], {
        'G0/0': { ip: '192.168.1.1', mask: '255.255.255.0', shutdown: false },
        'G0/1': { ip: '203.0.113.2', mask: '255.255.255.0', shutdown: false }
    });
    r1.hostname = 'R1';
    r1.staticRoutes.push({ network: '0.0.0.0', mask: '0.0.0.0', nextHop: '203.0.113.1' });
    return r1;
}

export const LAB_DEFS: Record<LabId, LabDef> = {
    vlans: {
        id: 'vlans',
        heading: 'Lab 1 — VLANs, Trunking & STP',
        scenario:
            'Two switches, four PCs, three VLANs. Build the VLANs, trunk the link, and make SW1 the spanning-tree root.',
        intro:
            'A simulated CLI for this lab — click a switch, type the commands, and watch the show outputs change as you configure it. This models Lab 1’s commands only, not a real switch: unsupported commands say so instead of faking it. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'PC-A', kind: 'node', label: 'PC-A', sublabel: 'Fa0/1 · VLAN 10', clickable: false },
            { id: 'PC-B', kind: 'node', label: 'PC-B', sublabel: 'Fa0/3 · VLAN 20', clickable: false },
            { id: 'SW1', kind: 'switch', label: 'SW1', sublabel: 'Management VLAN 99', clickable: true },
            { id: 'SW2', kind: 'switch', label: 'SW2', sublabel: 'Management VLAN 99', clickable: true },
            { id: 'PC-C', kind: 'node', label: 'PC-C', sublabel: 'Fa0/1 · VLAN 10', clickable: false },
            { id: 'PC-D', kind: 'node', label: 'PC-D', sublabel: 'Fa0/3 · VLAN 20', clickable: false }
        ],
        topologyColumns: [
            { devices: ['PC-A', 'PC-B'] },
            { devices: ['SW1'] },
            { link: 'Gi0/1 · trunk' },
            { devices: ['SW2'] },
            { devices: ['PC-C', 'PC-D'] }
        ],
        steps: LAB_STEPS,
        hints: [
            'Start with the basics: what does the lab ask you to secure first, and which command shows you the VLANs you already have?',
            'The trunk carries VLANs 10, 20 and 99 with native 99. Which interface is the trunk, and what does "show interfaces trunk" tell you before you configure it?',
            'SW1 must be the root for all three VLANs and the access ports need PortFast + BPDU Guard. The exact commands are in the walkthrough below — "spanning-tree vlan 10,20,99 root primary" on SW1, then PortFast and BPDU Guard on Fa0/1–4.'
        ],
        evaluate: (s) => evaluateLab(s.switches['SW1'], s.switches['SW2']),
        fresh: () => ({
            switches: { SW1: freshSwitch('SW1'), SW2: freshSwitch('SW2') },
            routers: {},
            pcs: {}
        })
    },
    ospf: {
        id: 'ospf',
        heading: 'Lab 2 — OSPF',
        scenario:
            'Three routers on one shared segment, each with its own LAN. Stand up OSPF, control the DR/BDR election, and prove the routes are really there.',
        intro:
            'A simulated CLI for this lab — click a router, type the commands, and watch neighbors and routes appear only when both sides agree. This models Lab 2’s commands only, not a real router: unsupported commands say so instead of faking it. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'R1', kind: 'router', label: 'R1', sublabel: 'Lo0 1.1.1.1 · G0/0 192.168.1.0/24', clickable: true },
            { id: 'R2', kind: 'router', label: 'R2', sublabel: 'Lo0 2.2.2.2 · G0/0 192.168.2.0/24', clickable: true },
            { id: 'R3', kind: 'router', label: 'R3', sublabel: 'Lo0 3.3.3.3 · G0/0 192.168.3.0/24', clickable: true }
        ],
        topologyColumns: [
            { devices: ['R1'] },
            { link: 'G0/1 · 10.0.0.0/24' },
            { devices: ['R2'] },
            { link: 'G0/1 · 10.0.0.0/24' },
            { devices: ['R3'] }
        ],
        steps: LAB_STEPS_OSPF,
        hints: [
            'Every router needs a loopback — it becomes the router ID. What does "show ip ospf neighbor" show before any network statements are in?',
            'The network statements use wildcard masks, not subnet masks. 10.0.0.0 0.0.0.255 covers the whole shared segment — which statement covers each LAN?',
            'DR/BDR is priority 200/100/0 and the cost override is "ip ospf cost 10" on R1 G0/1. If the neighbors are not FULL, check that G0/1 is up and not passive on both sides — and that both sides have matching network statements in area 0.'
        ],
        evaluate: (s) => evaluateOspf(s.routers['R1'], s.routers['R2'], s.routers['R3']),
        fresh: () => {
            const mk = (id: string) => {
                const r = freshRouter(id, ['Lo0', 'G0/0', 'G0/1']);
                r.hostname = id;
                return r;
            };
            return { switches: {}, routers: { R1: mk('R1'), R2: mk('R2'), R3: mk('R3') }, pcs: {} };
        }
    },
    'acl-nat': {
        id: 'acl-nat',
        heading: 'Lab 3 — ACLs & NAT',
        scenario:
            'An edge router with a LAN behind it and the internet in front. Lock down remote access, filter the boundary, then let the whole LAN share one public address.',
        intro:
            'A simulated CLI for this lab — click R1 or the Admin PC, type the commands, and watch the ACL counters and NAT table move only when real traffic flows. This models Lab 3’s commands only, not a real router: unsupported commands say so instead of faking it. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'ADMIN-PC', kind: 'pc', label: 'Admin PC', sublabel: '192.168.1.5 · Windows', clickable: true },
            { id: 'SERVER', kind: 'node', label: 'Server', sublabel: '192.168.1.10:80', clickable: false },
            { id: 'R1', kind: 'router', label: 'R1', sublabel: 'G0/0 192.168.1.1 · G0/1 203.0.113.2', clickable: true },
            { id: 'INTERNET', kind: 'node', label: 'Internet', sublabel: '203.0.113.0/24 · 8.8.8.8', clickable: false }
        ],
        topologyColumns: [
            { devices: ['ADMIN-PC', 'SERVER'] },
            { link: 'G0/0 · 192.168.1.0/24' },
            { devices: ['R1'] },
            { link: 'G0/1 · 203.0.113.2' },
            { devices: ['INTERNET'] }
        ],
        steps: LAB_STEPS_ACL_NAT,
        hints: [
            'A standard ACL only matches the source, so it belongs close to the destination. Which line does "access-class" apply to, and which interface does "access-group" apply to?',
            'ACL 101 blocks Telnet out and permits the rest; ACL 100 lets established sessions and echo replies back in. What happens to a ping from the Admin PC if ACL 100 is missing the echo-reply entry? Try it and watch the counters.',
            'PAT is "ip nat inside source list 1 interface g0/1 overload" after marking G0/0 inside and G0/1 outside. The static mapping is "ip nat inside source static tcp 192.168.1.10 80 interface g0/1 8080" — the walkthrough below has the exact order.'
        ],
        evaluate: (s) => evaluateAclNat(s.routers['R1']),
        fresh: () => ({
            switches: {},
            routers: { R1: freshLab3Router() },
            pcs: { 'ADMIN-PC': freshPc('ADMIN-PC', '192.168.1.5', '255.255.255.0', '192.168.1.1', 'R1') }
        })
    },
    'inter-vlan': {
        id: 'inter-vlan',
        heading: 'Lab 4 — Inter-VLAN Routing',
        scenario:
            'Two VLANs, one switch, one router. Build the VLANs, trunk the uplink, and let a single router interface serve both VLANs as their gateway.',
        intro:
            'A simulated CLI for this lab — click a PC, the switch, or the router, type the commands, and watch the path come up only when every piece is really in place. This models Lab 4’s commands only, not real devices: unsupported commands say so instead of faking it. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'PC-ENG', kind: 'pc', label: 'PC-Eng', sublabel: '10.10.10.10 · VLAN 10', clickable: true },
            { id: 'PC-SALES', kind: 'pc', label: 'PC-Sales', sublabel: '10.10.20.10 · VLAN 20', clickable: true },
            { id: 'SW1', kind: 'switch', label: 'SW1', sublabel: 'Gi0/1 trunk to R1', clickable: true },
            { id: 'R1', kind: 'router', label: 'R1', sublabel: 'G0/0.10 10.10.10.1 · G0/0.20 10.10.20.1', clickable: true }
        ],
        topologyColumns: [
            { devices: ['PC-ENG', 'PC-SALES'] },
            { devices: ['SW1'] },
            { link: 'Gi0/1 · trunk → G0/0' },
            { devices: ['R1'] }
        ],
        steps: LAB_STEPS_INTER_VLAN,
        hints: [
            'The PCs live in different VLANs, so they can’t talk directly — the router has to forward between them. Which VLANs need to exist on SW1 first?',
            'The trunk to the router carries VLANs 10 and 20 tagged, with native 199. What does "show interfaces trunk" tell you before you configure it?',
            'The router side is two subinterfaces on G0/0: "encapsulation dot1Q 10" then the gateway address. The parent G0/0 itself gets no IP address — and a subinterface without encapsulation stays down, so the ping will fail until both pieces are there.'
        ],
        evaluate: (s) => evaluateInterVlan(s.switches['SW1'], s.routers['R1']),
        fresh: () => {
            const sw1 = freshSwitch('SW1');
            sw1.macHosts = [
                { mac: '0001.42aa.1010', port: 'Fa0/1', vlan: 10 },
                { mac: '0001.42aa.1020', port: 'Fa0/3', vlan: 20 }
            ];
            const r1 = freshRouter('R1', ['G0/0']);
            r1.hostname = 'R1';
            return {
                switches: { SW1: sw1 },
                routers: { R1: r1 },
                pcs: {
                    'PC-ENG': freshPc('PC-ENG', '10.10.10.10', '255.255.255.0', '10.10.10.1', 'R1', {
                        mac: '00-01-42-AA-10-10',
                        switchId: 'SW1',
                        port: 'Fa0/1',
                        vlan: 10
                    }),
                    'PC-SALES': freshPc('PC-SALES', '10.10.20.10', '255.255.255.0', '10.10.20.1', 'R1', {
                        mac: '00-01-42-AA-10-20',
                        switchId: 'SW1',
                        port: 'Fa0/3',
                        vlan: 20
                    })
                }
            };
        }
    },
    etherchannel: {
        id: 'etherchannel',
        heading: 'Lab 5 — EtherChannel',
        scenario:
            'Two switches, six links, three bundles. Turn parallel links into single logical links with LACP, PAgP, and a static bundle — and watch what happens when the two ends disagree.',
        intro:
            'A simulated CLI for this lab — click a switch, type the commands, and watch the bundles form only when both ends agree on a protocol. This models Lab 5’s commands only, not real switches: unsupported commands say so instead of faking it. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'PC-A', kind: 'node', label: 'PC-A', sublabel: 'VLAN 10 · via SW1', clickable: false },
            { id: 'PC-B', kind: 'node', label: 'PC-B', sublabel: 'VLAN 20 · via SW1', clickable: false },
            { id: 'SW1', kind: 'switch', label: 'SW1', sublabel: 'Po1 LACP · Po2 PAgP · Po3 static', clickable: true },
            { id: 'SW2', kind: 'switch', label: 'SW2', sublabel: 'Po1 LACP · Po2 PAgP · Po3 static', clickable: true },
            { id: 'PC-C', kind: 'node', label: 'PC-C', sublabel: 'VLAN 10 · via SW2', clickable: false },
            { id: 'PC-D', kind: 'node', label: 'PC-D', sublabel: 'VLAN 20 · via SW2', clickable: false }
        ],
        topologyColumns: [
            { devices: ['PC-A', 'PC-B'] },
            { devices: ['SW1'] },
            { link: 'Po1 Gi0/1-2 · Po2 Fa0/1-2 · Po3 Fa0/3-4' },
            { devices: ['SW2'] },
            { devices: ['PC-C', 'PC-D'] }
        ],
        steps: LAB_STEPS_ETHERCHANNEL,
        hints: [
            'Three bundles, three protocols — but first the VLANs, because the Po1 trunk has to carry them. Which VLANs does the lab need?',
            'LACP needs at least one side active; PAgP needs at least one side desirable. What happens if both sides are passive — or both auto?',
            'The channel-group number is locally significant — it doesn’t have to match the other end. What has to agree is the protocol and the mode. "show etherchannel summary" shows SU only when the bundle really formed.'
        ],
        evaluate: (s) => evaluateEtherchannel(s.switches['SW1'], s.switches['SW2']),
        fresh: () => ({
            switches: { SW1: freshSwitch('SW1'), SW2: freshSwitch('SW2') },
            routers: {},
            pcs: {}
        })
    },
    'port-security': {
        id: 'port-security',
        heading: 'Lab 6 — Port Security',
        scenario:
            'One switch, two PCs, and a rogue laptop. Shut down what isn’t used, lock each port to the MACs it should see, and watch the switch drop — or shut down on — the device that doesn’t belong.',
        intro:
            'A simulated CLI for this lab — click the switch or a PC, type the commands, and generate real traffic: the PCs’ pings are what teach the switch their MACs, and the rogue laptop’s pings are what trip the violations. This models Lab 6’s commands only, not a real switch: unsupported commands say so instead of faking it. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'PC1', kind: 'pc', label: 'PC1', sublabel: '192.168.1.11 · Fa0/1', clickable: true },
            { id: 'PC2', kind: 'pc', label: 'PC2', sublabel: '192.168.1.12 · Fa0/2', clickable: true },
            { id: 'ROGUE', kind: 'pc', label: 'Rogue laptop', sublabel: '192.168.1.13 · Fa0/2 jack', clickable: true },
            { id: 'SW1', kind: 'switch', label: 'SW1', sublabel: 'Fa0/1 PC1 · Fa0/2 PC2', clickable: true }
        ],
        topologyColumns: [
            { devices: ['PC1', 'PC2', 'ROGUE'] },
            { link: 'Fa0/1 · Fa0/2' },
            { devices: ['SW1'] }
        ],
        steps: LAB_STEPS_PORT_SECURITY,
        hints: [
            'Start by closing the doors nobody uses: every port with nothing plugged into it gets shut down. Which ports are those?',
            'Port security only goes on an access port — the switch will reject it on a trunk or dynamic port. Fa0/1 gets maximum 2 and PC1’s MAC written in by hand; Fa0/2 gets the defaults.',
            'Nothing is learned until traffic flows: ping between PC1 and PC2, then read "show port-security". The rogue laptop plugs into the Fa0/2 jack — try it with violation restrict first (dropped, port stays up), then shutdown (err-disabled), and recover with shutdown + no shutdown.'
        ],
        evaluate: (s) => evaluatePortSecurity(s.switches['SW1']),
        fresh: () => {
            const sw1 = freshSwitch('SW1');
            sw1.macHosts = [
                { mac: '0000.1111.1111', port: 'Fa0/1', vlan: 1 },
                { mac: '0000.2222.2222', port: 'Fa0/2', vlan: 1 }
            ];
            return {
                switches: { SW1: sw1 },
                routers: {},
                pcs: {
                    PC1: freshPc('PC1', '192.168.1.11', '255.255.255.0', '', '', {
                        mac: '00-00-11-11-11-11',
                        switchId: 'SW1',
                        port: 'Fa0/1',
                        vlan: 1
                    }),
                    PC2: freshPc('PC2', '192.168.1.12', '255.255.255.0', '', '', {
                        mac: '00-00-22-22-22-22',
                        switchId: 'SW1',
                        port: 'Fa0/2',
                        vlan: 1
                    }),
                    ROGUE: freshPc('ROGUE', '192.168.1.13', '255.255.255.0', '', '', {
                        mac: '00-00-33-33-33-33',
                        switchId: 'SW1',
                        port: 'Fa0/2',
                        vlan: 1
                    })
                }
            };
        }
    },
    dhcp: {
        id: 'dhcp',
        heading: 'Lab 7 — DHCP',
        scenario:
            'A router that gets its own address from the ISP, hands addresses out to the LAN, then steps aside for an external DHCP server — with a relay in between.',
        intro:
            'A simulated CLI for this lab — click R1 or a PC, type the commands, and watch leases appear only when the pool is really complete. The PCs are DHCP clients: they hold no address until you run ipconfig /renew. This models Lab 7’s commands only, not a real router: unsupported commands say so instead of faking it. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'PC1', kind: 'pc', label: 'PC1', sublabel: 'DHCP client · 10.10.10.0/24', clickable: true },
            { id: 'PC2', kind: 'pc', label: 'PC2', sublabel: 'DHCP client · 10.10.10.0/24', clickable: true },
            { id: 'R1', kind: 'router', label: 'R1', sublabel: 'G0/0 DHCP client · G0/1 10.10.10.1', clickable: true },
            { id: 'ISP', kind: 'node', label: 'ISP', sublabel: 'DHCP server 203.0.113.1', clickable: false },
            { id: 'DNS-SERVER', kind: 'node', label: 'DNS server', sublabel: '10.10.20.10 · external DHCP server', clickable: false }
        ],
        topologyColumns: [
            { devices: ['PC1', 'PC2'] },
            { devices: ['R1'] },
            { link: 'G0/0 · DHCP client → 203.0.113.2' },
            { devices: ['ISP', 'DNS-SERVER'] }
        ],
        steps: LAB_STEPS_DHCP,
        hints: [
            'The outside interface has no address at all to start with. Which command asks the ISP for one, and what does "show dhcp lease" tell you about who answered?',
            'The pool needs four pieces before it can lease anything: an excluded range, a network, a default-router, and a DNS server. The PCs’ renews will fail until all four are there — and the excluded range is what keeps .1–.10 free for servers and printers.',
            'The relay step is the mirror image of the server step: remove the pool, prove the renew fails, then point G0/1 at 10.10.20.10 with ip helper-address and watch the same addresses come back — this time from the external server.'
        ],
        evaluate: (s) => evaluateDhcp(s.routers['R1'], s.pcs['PC1'], s.pcs['PC2']),
        fresh: () => {
            // G0/1 is pre-addressed and up (the pack's startup config), so
            // the lab can focus on DHCP; G0/0 starts unaddressed and down.
            const r1 = freshRouter('R1', ['G0/0', 'G0/1'], {
                'G0/1': { ip: '10.10.10.1', mask: '255.255.255.0', shutdown: false }
            });
            r1.hostname = 'R1';
            return {
                switches: {},
                routers: { R1: r1 },
                pcs: {
                    PC1: freshPc('PC1', '', '', '', 'R1', {
                        mac: '00-01-42-AA-10-10',
                        dhcp: true,
                        lanIface: 'G0/1'
                    }),
                    PC2: freshPc('PC2', '', '', '', 'R1', {
                        mac: '00-01-42-AA-10-20',
                        dhcp: true,
                        lanIface: 'G0/1'
                    })
                }
            };
        }
    },
    hsrp: {
        id: 'hsrp',
        heading: 'Lab 8 — HSRP',
        scenario:
            'Two routers, one virtual gateway. Make the LAN’s default gateway survive a router dying — first with priority and preemption, then with a tracked uplink.',
        intro:
            'A simulated CLI for this lab — click a router or a PC, type the commands, and watch the active router move only when the election really changes. The PCs point at the virtual IP 10.10.10.1, so their pings keep working through a failover. This models Lab 8’s commands only, not real routers: unsupported commands say so instead of faking it. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'PC1', kind: 'pc', label: 'PC1', sublabel: '10.10.10.10 · gateway 10.10.10.1', clickable: true },
            { id: 'PC2', kind: 'pc', label: 'PC2', sublabel: '10.10.10.11 · gateway 10.10.10.1', clickable: true },
            { id: 'R1', kind: 'router', label: 'R1', sublabel: 'G0/1 10.10.10.2 · priority 110', clickable: true },
            { id: 'R2', kind: 'router', label: 'R2', sublabel: 'G0/1 10.10.10.3 · priority 100', clickable: true },
            { id: 'SP1', kind: 'node', label: 'SP1', sublabel: '203.0.113.1 · ISP', clickable: false }
        ],
        topologyColumns: [
            { devices: ['PC1', 'PC2'] },
            { devices: ['R1'] },
            { link: 'G0/1 · 10.10.10.0/24 (HSRP group 1)' },
            { devices: ['R2'] },
            { link: 'G0/0 · 203.0.113.0/24' },
            { devices: ['SP1'] }
        ],
        steps: LAB_STEPS_HSRP,
        hints: [
            'Both routers share one virtual IP but keep their own physical addresses. Configure R2 first: at equal priority the first router up wins, and the lab wants R2 active to start with.',
            'Priority alone does not move the active router — HSRP is not preemptive by default. What one command makes R1 take over when it outranks R2?',
            'Tracking ties the priority to the uplink: when R1’s G0/0 goes down its priority drops by 10, tying R2 — and the tie breaks to the highest physical IP. Shut G0/0 and watch "show standby" change, then bring it back.'
        ],
        evaluate: (s) => evaluateHsrp(s.routers['R1'], s.routers['R2'], s.pcs['PC1']),
        fresh: () => {
            // Uplinks + default routes are pre-configured (the pack's
            // startup config), so the lab focuses on HSRP; G0/1 starts
            // unaddressed and down on both routers.
            const mk = (id: string, uplink: string) => {
                const r = freshRouter(id, ['G0/0', 'G0/1'], {
                    'G0/0': { ip: uplink, mask: '255.255.255.0', shutdown: false }
                });
                r.hostname = id;
                r.staticRoutes.push({ network: '0.0.0.0', mask: '0.0.0.0', nextHop: '203.0.113.1' });
                return r;
            };
            return {
                switches: {},
                routers: { R1: mk('R1', '203.0.113.2'), R2: mk('R2', '203.0.113.3') },
                pcs: {
                    PC1: freshPc('PC1', '10.10.10.10', '255.255.255.0', '10.10.10.1', 'R1', {
                        mac: '00-01-42-AA-10-10',
                        lanIface: 'G0/1',
                        virtualGateway: true
                    }),
                    PC2: freshPc('PC2', '10.10.10.11', '255.255.255.0', '10.10.10.1', 'R1', {
                        mac: '00-01-42-AA-10-20',
                        lanIface: 'G0/1',
                        virtualGateway: true
                    })
                }
            };
        }
    },
    ipv6: {
        id: 'ipv6',
        heading: 'Lab 9 — IPv6',
        scenario:
            'Three routers and two hosts, dual-stacked on top of an IPv4 network. Add IPv6 addressing and static routing — and find out why nothing forwards until you turn routing on.',
        intro:
            'A simulated CLI for this lab — click any router, type the commands, and watch routes appear only when the addresses and statics are really there. PC1 and PC2 are routers mimicking end hosts, like the pack. This models Lab 9’s commands only, not real routers: unsupported commands say so instead of faking it. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'PC1', kind: 'router', label: 'PC1', sublabel: 'G0/0 10.10.0.10 · 2001:db8::/64', clickable: true },
            { id: 'R1', kind: 'router', label: 'R1', sublabel: 'G0/0 2001:db8:0:1::1 · G0/1 2001:db8::1', clickable: true },
            { id: 'R2', kind: 'router', label: 'R2', sublabel: 'G0/0 2001:db8:0:1::2 · G0/1 2001:db8:0:2::2', clickable: true },
            { id: 'R3', kind: 'router', label: 'R3', sublabel: 'G0/0 2001:db8:0:2::1 · G0/1 2001:db8:0:3::1', clickable: true },
            { id: 'PC2', kind: 'router', label: 'PC2', sublabel: 'G0/0 10.10.3.10 · 2001:db8:0:3::/64', clickable: true }
        ],
        topologyColumns: [
            { devices: ['PC1'] },
            { link: '2001:db8::/64' },
            { devices: ['R1'] },
            { link: '2001:db8:0:1::/64' },
            { devices: ['R2'] },
            { link: '2001:db8:0:2::/64' },
            { devices: ['R3'] },
            { link: '2001:db8:0:3::/64' },
            { devices: ['PC2'] }
        ],
        steps: LAB_STEPS_IPV6,
        hints: [
            'Every interface gets a global unicast address — the two hosts use eui-64, so their addresses derive from their MACs. What does "show ipv6 interface brief" show before you configure anything?',
            'Link-local addresses are per-router here: FE80::1 on R1, FE80::2 on R2, FE80::3 on R3, on both interfaces each. Ping them from R2 before moving on.',
            'The trap in this lab: PC1 can ping its gateway and still not reach R2. The routers will not forward until ipv6 unicast-routing is on — and even then, every network needs a static route.'
        ],
        evaluate: (s) => evaluateIpv6(s.routers['R1'], s.routers['R2'], s.routers['R3'], s.routers['PC1'], s.routers['PC2']),
        fresh: () => {
            // IPv4 is pre-configured (the pack's startup config — EIGRP
            // between the routers is not modeled, so IPv4 reachability
            // beyond the local segment is not part of this lab). No IPv6
            // is configured anywhere to start with.
            const mk = (id: string, g00: string, g01: string | null, mac: string, defGw?: string) => {
                const ifaces = g01 ? ['G0/0', 'G0/1'] : ['G0/0'];
                const preset: Record<string, { ip: string; mask: string; shutdown: boolean }> = {
                    'G0/0': { ip: g00, mask: '255.255.255.0', shutdown: false }
                };
                if (g01) {
                    preset['G0/1'] = { ip: g01, mask: '255.255.255.0', shutdown: false };
                }
                const r = freshRouter(id, ifaces, preset);
                r.hostname = id;
                r.mac = mac;
                if (defGw) {
                    r.staticRoutes.push({ network: '0.0.0.0', mask: '0.0.0.0', nextHop: defGw });
                }
                return r;
            };
            return {
                switches: {},
                routers: {
                    R1: mk('R1', '10.10.1.1', '10.10.0.1', '0001.42bb.0001'),
                    R2: mk('R2', '10.10.1.2', '10.10.2.2', '0001.42bb.0002'),
                    R3: mk('R3', '10.10.2.1', '10.10.3.1', '0001.42bb.0003'),
                    PC1: mk('PC1', '10.10.0.10', null, '0001.42bb.1010', '10.10.0.1'),
                    PC2: mk('PC2', '10.10.3.10', null, '0001.42bb.1020', '10.10.3.1')
                },
                pcs: {}
            };
        }
    },
    'static-routes': {
        id: 'static-routes',
        heading: 'Lab 10 — Static Routes',
        scenario:
            'Three routers, three LANs, no routing protocol. Address the links, then tell each router where the remote networks live — with statics, a summary, a longest-prefix override, and a floating backup that only wakes up when the primary link dies.',
        intro:
            'A simulated CLI for this lab — click a router or a PC, type the commands, and watch routes appear only when the next hop is really reachable. Pings succeed only when a forward and a return path both exist in state. This models Lab 10’s commands only, not real routers: unsupported commands say so instead of faking it. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'PC1', kind: 'pc', label: 'PC1', sublabel: '10.0.1.10 · gateway 10.0.1.1', clickable: true },
            { id: 'PC2', kind: 'pc', label: 'PC2', sublabel: '10.0.2.10 · gateway 10.0.2.1', clickable: true },
            { id: 'R1', kind: 'router', label: 'R1', sublabel: 'G0/2 10.0.0.1 · G0/3 10.0.3.1 → R3', clickable: true },
            { id: 'R2', kind: 'router', label: 'R2', sublabel: 'G0/0 10.0.0.2 · G0/1 10.1.0.2', clickable: true },
            { id: 'R3', kind: 'router', label: 'R3', sublabel: 'G0/0 10.1.0.1 · G0/1 10.0.3.2 · G0/2 10.1.2.1', clickable: true },
            { id: 'PC3', kind: 'pc', label: 'PC3', sublabel: '10.1.2.10 · gateway 10.1.2.1', clickable: true },
            { id: 'ISP', kind: 'node', label: 'ISP', sublabel: '203.0.113.2 · no real internet behind it', clickable: false }
        ],
        topologyColumns: [
            { devices: ['PC1', 'PC2'] },
            { devices: ['R1'] },
            { link: 'G0/2 · 10.0.0.0/24' },
            { devices: ['R2'] },
            { link: 'G0/1 · 10.1.0.0/24' },
            { devices: ['R3'] },
            { devices: ['PC3'] },
            { link: 'G0/3 · 203.0.113.0/24' },
            { devices: ['ISP'] }
        ],
        steps: LAB_STEPS_STATIC_ROUTES,
        hints: [
            'Nothing is addressed to start with — every interface needs an address and "no shutdown". Which two LANs can already talk once R1’s G0/0 and G0/1 are up, and why can’t PC1 reach PC3 yet?',
            'Each router needs one route per remote /24, with the next hop being the neighbor on the way there. R2 is the middle router — how many statics does it need, and which next hop does each one use?',
            'The floating static only matters when the primary is gone: "ip route 10.1.2.0 255.255.255.0 10.0.0.2 200" sits idle until you shut G0/3, then check "show ip route" — the [200/0] line appears and the ping keeps working.'
        ],
        evaluate: (s) => evaluateStaticRoutes(s.routers['R1'], s.routers['R2'], s.routers['R3']),
        fresh: () => {
            // Nothing is addressed to start with (the pack's starting
            // point): step 1 is the addressing itself.
            const mk = (id: string) => {
                const r = freshRouter(id, ['G0/0', 'G0/1', 'G0/2', 'G0/3']);
                r.hostname = id;
                return r;
            };
            return {
                switches: {},
                routers: { R1: mk('R1'), R2: mk('R2'), R3: mk('R3') },
                pcs: {
                    PC1: freshPc('PC1', '10.0.1.10', '255.255.255.0', '10.0.1.1', 'R1', { mac: '00-01-42-AA-10-10', multiHopPing: true }),
                    PC2: freshPc('PC2', '10.0.2.10', '255.255.255.0', '10.0.2.1', 'R1', { mac: '00-01-42-AA-10-20', multiHopPing: true }),
                    PC3: freshPc('PC3', '10.1.2.10', '255.255.255.0', '10.1.2.1', 'R3', { mac: '00-01-42-AA-10-30', multiHopPing: true })
                }
            };
        }
    },
    'igp-fundamentals': {
        id: 'igp-fundamentals',
        heading: 'Lab 11 — IGP Fundamentals: RIP & EIGRP',
        scenario:
            'The same three routers as Lab 10, already addressed. Let RIP learn the routes, keep it off the ISP link, share the default — then watch EIGRP’s lower administrative distance steal the 10.x routes.',
        intro:
            'A simulated CLI for this lab — click a router or a PC, type the commands, and watch neighbors and routes appear only when both sides agree. This models Lab 11’s commands only, not real routers: unsupported commands say so instead of faking it. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'PC1', kind: 'pc', label: 'PC1', sublabel: '10.0.1.10 · gateway 10.0.1.1', clickable: true },
            { id: 'PC2', kind: 'pc', label: 'PC2', sublabel: '10.0.2.10 · gateway 10.0.2.1', clickable: true },
            { id: 'R1', kind: 'router', label: 'R1', sublabel: 'G0/2 10.0.0.1 · G0/3 10.0.3.1 → R3', clickable: true },
            { id: 'R2', kind: 'router', label: 'R2', sublabel: 'G0/0 10.0.0.2 · G0/1 10.1.0.2', clickable: true },
            { id: 'R3', kind: 'router', label: 'R3', sublabel: 'G0/0 10.1.0.1 · G0/1 10.0.3.2 · G0/2 10.1.2.1 · G0/3 203.0.113.1', clickable: true },
            { id: 'PC3', kind: 'pc', label: 'PC3', sublabel: '10.1.2.10 · gateway 10.1.2.1', clickable: true },
            { id: 'ISP', kind: 'node', label: 'ISP', sublabel: '203.0.113.2 · no real internet behind it', clickable: false }
        ],
        topologyColumns: [
            { devices: ['PC1', 'PC2'] },
            { devices: ['R1'] },
            { link: 'G0/2 · 10.0.0.0/24' },
            { devices: ['R2'] },
            { link: 'G0/1 · 10.1.0.0/24' },
            { devices: ['R3'] },
            { devices: ['PC3'] },
            { link: 'G0/3 · 203.0.113.0/24' },
            { devices: ['ISP'] }
        ],
        steps: LAB_STEPS_IGP,
        hints: [
            'RIP is classful by default: "network 10.0.0.0" covers every 10.x interface, and "no auto-summary" stops it collapsing them into 10.0.0.0/8. What does "show ip route rip" show before version 2 is set?',
            'A passive interface still advertises its network — it just stops sending hellos there, so no adjacency forms on that link. Why does R3 still need "network 203.0.113.0" if G0/3 is passive?',
            'EIGRP wins on administrative distance (90 vs RIP’s 120), not on metric. After "router eigrp 100", which routes in "show ip route" change from R to D — and which ones stay R, and why?'
        ],
        evaluate: (s) => evaluateIgp(s.routers['R1'], s.routers['R2'], s.routers['R3']),
        fresh: () => {
            // Addressing is pre-configured (the pack's startup config), so
            // the lab can focus on the protocols; R3 G0/3 is already up
            // on the ISP segment.
            const mk = (id: string, preset: Record<string, { ip: string; mask: string; shutdown: boolean }>) => {
                const r = freshRouter(id, ['G0/0', 'G0/1', 'G0/2', 'G0/3'], preset);
                r.hostname = id;
                return r;
            };
            return {
                switches: {},
                routers: {
                    R1: mk('R1', {
                        'G0/0': { ip: '10.0.1.1', mask: '255.255.255.0', shutdown: false },
                        'G0/1': { ip: '10.0.2.1', mask: '255.255.255.0', shutdown: false },
                        'G0/2': { ip: '10.0.0.1', mask: '255.255.255.0', shutdown: false },
                        'G0/3': { ip: '10.0.3.1', mask: '255.255.255.0', shutdown: false }
                    }),
                    R2: mk('R2', {
                        'G0/0': { ip: '10.0.0.2', mask: '255.255.255.0', shutdown: false },
                        'G0/1': { ip: '10.1.0.2', mask: '255.255.255.0', shutdown: false }
                    }),
                    R3: mk('R3', {
                        'G0/0': { ip: '10.1.0.1', mask: '255.255.255.0', shutdown: false },
                        'G0/1': { ip: '10.0.3.2', mask: '255.255.255.0', shutdown: false },
                        'G0/2': { ip: '10.1.2.1', mask: '255.255.255.0', shutdown: false },
                        'G0/3': { ip: '203.0.113.1', mask: '255.255.255.0', shutdown: false }
                    })
                },
                pcs: {
                    PC1: freshPc('PC1', '10.0.1.10', '255.255.255.0', '10.0.1.1', 'R1', { mac: '00-01-42-AA-10-10', multiHopPing: true }),
                    PC2: freshPc('PC2', '10.0.2.10', '255.255.255.0', '10.0.2.1', 'R1', { mac: '00-01-42-AA-10-20', multiHopPing: true }),
                    PC3: freshPc('PC3', '10.1.2.10', '255.255.255.0', '10.1.2.1', 'R3', { mac: '00-01-42-AA-10-30', multiHopPing: true })
                }
            };
        }
    },
    'device-security': {
        id: 'device-security',
        heading: 'Lab 12 — Device Security',
        scenario:
            'One router, two workstations, and a switch to manage. Lock the box down the way the pack does: a secret that beats the password, local users with AAA, SSH only — then prove each control from the PCs.',
        intro:
            'A simulated CLI for this lab — click R1, a PC, or SW2, type the commands, and watch logins succeed or fail for real reasons. Telnet and SSH from the PCs run through the actual VTY checks: transport, ACL, and credentials. This models Lab 12’s commands only, not real devices: unsupported commands say so instead of faking it. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'PC1', kind: 'pc', label: 'PC1', sublabel: '10.0.0.10 · admin workstation', clickable: true },
            { id: 'PC2', kind: 'pc', label: 'PC2', sublabel: '10.0.0.20 · untrusted workstation', clickable: true },
            { id: 'R1', kind: 'router', label: 'R1', sublabel: 'G0/0 10.0.0.1 · G0/1 10.0.1.1', clickable: true },
            { id: 'SW2', kind: 'switch', label: 'SW2', sublabel: 'Management 10.0.1.50', clickable: true },
            { id: 'NTP', kind: 'node', label: 'NTP server', sublabel: '10.0.1.100', clickable: false }
        ],
        topologyColumns: [
            { devices: ['PC1', 'PC2'] },
            { link: 'G0/0 · 10.0.0.0/24' },
            { devices: ['R1'] },
            { link: 'G0/1 · 10.0.1.0/24' },
            { devices: ['SW2', 'NTP'] }
        ],
        steps: LAB_STEPS_DEVICE_SECURITY,
        hints: [
            'The enable password and the enable secret are two different commands with different strength — and the secret always wins when both exist. What does "show running-config" show for each one after "service password-encryption"?',
            'The VTY access-class is what keeps PC2 out: ACL 1 permits only the admin workstation, and it is applied inbound on the VTY lines. Which command shows you who is actually logged in right now?',
            'SSH needs three things before it answers at all: a domain name, an RSA key, and VTY transport ssh. Try "ssh" from PC1 before step 4 is done and watch it refuse — then try again after.'
        ],
        evaluate: (s) => evaluateDeviceSecurity(s.routers['R1'], s.switches['SW2']),
        fresh: () => {
            // Interfaces are pre-addressed and up (the pack's startup
            // config), so the lab can focus on the security controls.
            const r1 = freshRouter('R1', ['G0/0', 'G0/1'], {
                'G0/0': { ip: '10.0.0.1', mask: '255.255.255.0', shutdown: false },
                'G0/1': { ip: '10.0.1.1', mask: '255.255.255.0', shutdown: false }
            });
            r1.hostname = 'R1';
            const sw2 = freshSwitch('SW2');
            return {
                switches: { SW2: sw2 },
                routers: { R1: r1 },
                pcs: {
                    PC1: freshPc('PC1', '10.0.0.10', '255.255.255.0', '10.0.0.1', 'R1', { mac: '00-01-42-AA-10-10' }),
                    PC2: freshPc('PC2', '10.0.0.20', '255.255.255.0', '10.0.0.1', 'R1', { mac: '00-01-42-AA-10-20' })
                }
            };
        }
    },
    'device-management': {
        id: 'device-management',
        heading: 'Lab 13 — Device Management',
        scenario:
            'One router, an NTP server, a syslog/NMS host, and a TFTP server. Keep the clock honest, watch the box from the outside, and back the config up — then erase it and bring it back.',
        intro:
            'A simulated CLI for this lab — click R1, type the commands, and watch NTP, SNMP, and syslog report only what is really configured. The TFTP server is simulated: backups land in its store and restores read them back, with no real network involved. This models Lab 13’s commands only, not a real router: unsupported commands say so instead of faking it. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'R1', kind: 'router', label: 'R1', sublabel: 'G0/0 10.10.10.1 · G0/1 10.0.0.1 · G0/2 10.0.1.1', clickable: true },
            { id: 'TFTP', kind: 'node', label: 'TFTP server', sublabel: '10.10.10.10 · simulated', clickable: false },
            { id: 'NMS', kind: 'node', label: 'NMS / syslog', sublabel: '10.0.0.100', clickable: false },
            { id: 'NTP', kind: 'node', label: 'NTP server', sublabel: '10.0.1.100', clickable: false }
        ],
        topologyColumns: [
            { devices: ['TFTP'] },
            { link: 'G0/0 · 10.10.10.0/24' },
            { devices: ['R1'] },
            { link: 'G0/1 · 10.0.0.0/24' },
            { devices: ['NMS'] },
            { link: 'G0/2 · 10.0.1.0/24' },
            { devices: ['NTP'] }
        ],
        steps: LAB_STEPS_DEVICE_MANAGEMENT,
        hints: [
            'NTP only syncs when the server is on a network this router is actually connected to — "show ntp status" says stratum 16 until then. Which interface puts 10.0.1.100 within reach?',
            'Syslog messages are only recorded while a logging host is set, and only for events that really happen. The G0/1 flap is the event: shut it, watch the message land in "show logging", then bring it back.',
            'The restore only works if Backup-2 is really on the simulated TFTP server — "copy tftp running-config" before step 3 errors out. And "write erase" only clears the saved config; the running config stays until you reload, which this simulator honestly does not do.'
        ],
        evaluate: (s) => evaluateDeviceManagement(s.routers['R1'], s.routers),
        fresh: () => {
            // Interfaces are pre-addressed and up (the packs' startup
            // config). The TFTP server lives on G0/0's network.
            const r1 = freshRouter('R1', ['G0/0', 'G0/1', 'G0/2'], {
                'G0/0': { ip: '10.10.10.1', mask: '255.255.255.0', shutdown: false },
                'G0/1': { ip: '10.0.0.1', mask: '255.255.255.0', shutdown: false },
                'G0/2': { ip: '10.0.1.1', mask: '255.255.255.0', shutdown: false }
            });
            r1.hostname = 'R1';
            r1.tftpServerIp = '10.10.10.10';
            return {
                switches: {},
                routers: { R1: r1 },
                pcs: {}
            };
        }
    },
    troubleshooting: {
        id: 'troubleshooting',
        heading: 'Lab 14 — Troubleshooting',
        scenario:
            'A working network that somebody broke in four places: a host in the wrong VLAN, a trunk shut down, a native VLAN mismatch, and a gateway that was never built. Diagnose each fault from the symptoms, then repair it.',
        intro:
            'A simulated CLI for this lab — click a switch, the router, or a PC, type the commands, and watch the pings come back only when the fault is really fixed. The lab starts broken on purpose: four faults are already in the config, and the steps repair them one at a time. This models Lab 14’s commands only, not real devices: unsupported commands say so instead of faking it. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'PC-A', kind: 'pc', label: 'PC-A', sublabel: '10.10.10.10 · VLAN 10 · Fa0/1', clickable: true },
            { id: 'PC-B', kind: 'pc', label: 'PC-B', sublabel: '10.10.20.10 · VLAN 20 · Fa0/3', clickable: true },
            { id: 'SW1', kind: 'switch', label: 'SW1', sublabel: 'Gi0/1 trunk → R1 · Gi0/2 trunk → SW2', clickable: true },
            { id: 'R1', kind: 'router', label: 'R1', sublabel: 'G0/0.10 10.10.10.1 · G0/0.20 missing', clickable: true },
            { id: 'SW2', kind: 'switch', label: 'SW2', sublabel: 'Gi0/2 trunk → SW1 · native VLAN?', clickable: true },
            { id: 'PC-C', kind: 'pc', label: 'PC-C', sublabel: '10.10.10.11 · VLAN 10 · SW2 Fa0/1', clickable: true }
        ],
        topologyColumns: [
            { devices: ['PC-A', 'PC-B'] },
            { devices: ['SW1'] },
            { link: 'Gi0/1 · trunk → R1' },
            { devices: ['R1'] },
            { link: 'Gi0/2 · trunk → SW2' },
            { devices: ['SW2'] },
            { devices: ['PC-C'] }
        ],
        steps: LAB_STEPS_TROUBLESHOOTING,
        hints: [
            'Start where the user is: PC-A cannot reach anything. Is the problem on PC-A’s own port, on the trunk, or on the router? "show vlan brief" and "show interfaces status" on SW1 split those three apart.',
            'A ping to the gateway tests one hop; a ping across VLANs tests the whole path. If the gateway answers but PC-B does not, the fault is past the router — if the gateway does not answer either, the fault is before it.',
            'The native VLAN mismatch is the quiet one: tagged traffic still flows, so no ping ever fails because of it. The only proof is "show interfaces trunk" on both ends — and that is exactly why you compare both ends instead of trusting one.'
        ],
        evaluate: (s) => evaluateTroubleshooting(s.switches['SW1'], s.switches['SW2'], s.routers['R1']),
        fresh: () => {
            // The lab starts BROKEN on purpose (four faults):
            //  1. SW1 Fa0/1 is in VLAN 20, not 10 (PC-A's port).
            //  2. SW1 Gi0/1, the trunk to R1, is shut down.
            //  3. SW2 Gi0/2 native VLAN is 1; SW1 Gi0/2 is 199 (mismatch).
            //  4. R1 has no G0/0.20 subinterface — the VLAN 20 gateway
            //     was never built. Everything else is already configured,
            //     so the lab is diagnosis + repair, not build-up.
            const sw1 = freshSwitch('SW1');
            sw1.hostname = 'SW1';
            sw1.routerUplink = 'Gi0/1';
            sw1.vlans = {
                1: { name: 'default' },
                10: { name: 'Eng' },
                20: { name: 'Sales' },
                199: { name: 'Native' },
                1002: { name: 'fddi-default' },
                1003: { name: 'token-ring-default' }
            };
            sw1.interfaces['Fa0/1'].mode = 'access';
            sw1.interfaces['Fa0/1'].accessVlan = 20;
            sw1.interfaces['Fa0/3'].mode = 'access';
            sw1.interfaces['Fa0/3'].accessVlan = 20;
            sw1.interfaces['Gi0/1'].mode = 'trunk';
            sw1.interfaces['Gi0/1'].trunkAllowed = [10, 20];
            sw1.interfaces['Gi0/1'].nativeVlan = 199;
            sw1.interfaces['Gi0/1'].shutdown = true;
            sw1.interfaces['Gi0/2'].mode = 'trunk';
            sw1.interfaces['Gi0/2'].trunkAllowed = [10];
            sw1.interfaces['Gi0/2'].nativeVlan = 199;
            sw1.macHosts = [
                { mac: '0001.42aa.1010', port: 'Fa0/1', vlan: 10 },
                { mac: '0001.42aa.1020', port: 'Fa0/3', vlan: 20 }
            ];
            const sw2 = freshSwitch('SW2');
            sw2.hostname = 'SW2';
            sw2.vlans = {
                1: { name: 'default' },
                10: { name: 'Eng' },
                20: { name: 'Sales' },
                199: { name: 'Native' },
                1002: { name: 'fddi-default' },
                1003: { name: 'token-ring-default' }
            };
            sw2.interfaces['Fa0/1'].mode = 'access';
            sw2.interfaces['Fa0/1'].accessVlan = 10;
            sw2.interfaces['Gi0/2'].mode = 'trunk';
            sw2.interfaces['Gi0/2'].trunkAllowed = [10];
            sw2.interfaces['Gi0/2'].nativeVlan = 1;
            sw2.macHosts = [{ mac: '0001.42aa.1030', port: 'Fa0/1', vlan: 10 }];
            const r1 = freshRouter('R1', ['G0/0'], {
                'G0/0': { shutdown: false }
            });
            r1.hostname = 'R1';
            r1.subifs['G0/0.10'] = { parent: 'G0/0', vlan: 10, ip: '10.10.10.1', mask: '255.255.255.0', shutdown: false, description: null };
            return {
                switches: { SW1: sw1, SW2: sw2 },
                routers: { R1: r1 },
                pcs: {
                    'PC-A': freshPc('PC-A', '10.10.10.10', '255.255.255.0', '10.10.10.1', 'R1', {
                        mac: '00-01-42-AA-10-10',
                        switchId: 'SW1',
                        port: 'Fa0/1',
                        vlan: 10
                    }),
                    'PC-B': freshPc('PC-B', '10.10.20.10', '255.255.255.0', '10.10.20.1', 'R1', {
                        mac: '00-01-42-AA-10-20',
                        switchId: 'SW1',
                        port: 'Fa0/3',
                        vlan: 20
                    }),
                    'PC-C': freshPc('PC-C', '10.10.10.11', '255.255.255.0', '10.10.10.1', 'R1', {
                        mac: '00-01-42-AA-10-30',
                        switchId: 'SW2',
                        port: 'Fa0/1',
                        vlan: 10
                    })
                }
            };
        }
    },
    wireless: {
        id: 'wireless',
        heading: 'Lab 15 — Wireless',
        scenario:
            'A new wireless controller, two access points fresh out of the box, and two WLANs to build: Corporate on 802.1X with RADIUS, Guest on WPA2-PSK. Get the APs joined, build the WLANs, and get both laptops on the air.',
        intro:
            'A simulated CLI for this lab — click the switch, the controller, or a laptop, type the commands, and watch APs join and clients associate only when the config is really right. The pack configures the controller through its web GUI; this lab uses the AireOS CLI equivalents of those same clicks, and the page says which is which. This models Lab 15’s commands only, not real devices: unsupported commands say so instead of faking it. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'SW1', kind: 'switch', label: 'SW1', sublabel: 'Multilayer switch · VLANs 11/21 up', clickable: true },
            { id: 'WLC', kind: 'wlc', label: 'WLC', sublabel: '192.168.10.11 · management', clickable: true },
            { id: 'AP1', kind: 'node', label: 'AP1', sublabel: 'Fa0/1 · VLAN 10', clickable: false },
            { id: 'AP2', kind: 'node', label: 'AP2', sublabel: 'Fa0/2 · VLAN 10', clickable: false },
            { id: 'LAPTOP-CORP', kind: 'pc', label: 'Corporate laptop', sublabel: 'Wi-Fi · Corporate WLAN', clickable: true },
            { id: 'LAPTOP-GUEST', kind: 'pc', label: 'Guest laptop', sublabel: 'Wi-Fi · Guest WLAN', clickable: true },
            { id: 'RADIUS', kind: 'node', label: 'RADIUS / DNS server', sublabel: '192.168.11.10', clickable: false }
        ],
        topologyColumns: [
            { devices: ['LAPTOP-CORP', 'LAPTOP-GUEST'] },
            { link: 'Wi-Fi · Corporate / Guest' },
            { devices: ['AP1', 'AP2'] },
            { link: 'Fa0/1 · Fa0/2 → VLAN 10' },
            { devices: ['SW1'] },
            { link: 'Gi0/1 · trunk → WLC' },
            { devices: ['WLC'] },
            { devices: ['RADIUS'] }
        ],
        steps: LAB_STEPS_WIRELESS,
        hints: [
            'The APs join only when their switch ports are right — access VLAN 10 with PortFast. What does "show ap summary" on the WLC say before step 2, and what changes after it?',
            'A WLAN that is created but not enabled is invisible: "wifi" on a laptop lists nothing for it. Which two things must be true before "config wlan enable" will even accept the WLAN?',
            'The Corporate laptop needs a username and a password, the Guest laptop needs a pre-shared key — and both need a DHCP scope before either gets an address. If the association fails, which of those three is missing?'
        ],
        evaluate: (s) => evaluateWireless(s.wlcs!['WLC'], s.switches['SW1'], s.pcs['LAPTOP-CORP'], s.pcs['LAPTOP-GUEST']),
        fresh: () => {
            // VLANs 11 (Server) and 21 (Admin) are already set up with
            // their SVI gateways (the pack's starting point). VLANs 10,
            // 22, and 23 do not exist yet — the lab builds them. The WLC
            // is pre-addressed on the management network (the colleague's
            // initial setup); the APs are cabled but unjoined.
            const sw1 = freshSwitch('SW1');
            sw1.hostname = 'SW1';
            sw1.vlans = {
                1: { name: 'default' },
                11: { name: 'Server' },
                21: { name: 'Admin' },
                1002: { name: 'fddi-default' },
                1003: { name: 'token-ring-default' }
            };
            sw1.svis[11] = { ip: '192.168.11.1', mask: '255.255.255.0', shutdown: false };
            sw1.svis[21] = { ip: '192.168.21.1', mask: '255.255.255.0', shutdown: false };
            return {
                switches: { SW1: sw1 },
                routers: {},
                pcs: {
                    'LAPTOP-CORP': freshPc('LAPTOP-CORP', '', '', '', '', {
                        mac: '00-01-42-AA-10-10',
                        wireless: true
                    }),
                    'LAPTOP-GUEST': freshPc('LAPTOP-GUEST', '', '', '', '', {
                        mac: '00-01-42-AA-10-20',
                        wireless: true
                    })
                },
                wlcs: { WLC: freshWlc('WLC') }
            };
        }
    },
    automation: {
        id: 'automation',
        heading: 'Lab 16 — Automation & AI Ops',
        scenario:
            'A workstation with a config applier, two bare switches, and two routers. Apply a generated snippet, read the diff, verify it — then catch the bad snippet before it ships.',
        intro:
            'A simulated CLI for this lab — click the workstation and run the `cfg` tool, then click a switch or router and verify with the real show commands. This is a concept lab for the CCNA v2.0 automation and AI-operations domain, not a real automation tool: there is no Ansible, no RESTCONF, no AI behind it — just a script applier, a diff, and verification. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'WORKSTATION', kind: 'pc', label: 'Workstation', sublabel: '192.168.99.10 · cfg applier', clickable: true },
            { id: 'SW1', kind: 'switch', label: 'SW1', sublabel: 'Gi0/1 trunk to SW2', clickable: true },
            { id: 'SW2', kind: 'switch', label: 'SW2', sublabel: 'Gi0/1 trunk to SW1', clickable: true },
            { id: 'R1', kind: 'router', label: 'R1', sublabel: 'Lo0 1.1.1.1 · G0/0 192.168.1.0/24', clickable: true },
            { id: 'R2', kind: 'router', label: 'R2', sublabel: 'Lo0 2.2.2.2 · G0/0 192.168.2.0/24', clickable: true }
        ],
        topologyColumns: [
            { devices: ['WORKSTATION'] },
            { link: 'cfg applies to →' },
            { devices: ['SW1', 'SW2'] },
            { link: 'Gi0/1 · trunk' },
            { devices: ['R1', 'R2'] }
        ],
        steps: LAB_STEPS_AUTOMATION,
        hints: [
            'The applier runs the snippet’s lines through the real switch and router engines, so a bad snippet really configures the wrong thing. What does the diff after "cfg apply baseline" actually list?',
            'Verification reads live device state, not the snippet: "cfg verify" compares the native VLAN on both ends of the trunk and checks every OSPF network statement against a real interface. Which check catches the 192.168.9.0 typo, and which catches the native VLAN?',
            'The repair for a bad generated config is the known-good snippet, re-applied — not another generated fix on top of it. After the repair, "show ip ospf neighbor" on R1 is the proof the corrected OSPF config really formed an adjacency.'
        ],
        evaluate: (s) => evaluateAutomation(s.pcs['WORKSTATION'], s.switches, s.routers),
        fresh: () => {
            const mkRouter = (id: string, loopback: string, lan: string, link: string) => {
                const r = freshRouter(id, ['Lo0', 'G0/0', 'G0/1'], {
                    Lo0: { ip: loopback, mask: '255.255.255.255' },
                    'G0/0': { ip: lan, mask: '255.255.255.0', shutdown: false },
                    'G0/1': { ip: link, mask: '255.255.255.0', shutdown: false }
                });
                r.hostname = id;
                return r;
            };
            return {
                switches: { SW1: freshSwitch('SW1'), SW2: freshSwitch('SW2') },
                routers: {
                    R1: mkRouter('R1', '1.1.1.1', '192.168.1.1', '10.0.0.1'),
                    R2: mkRouter('R2', '2.2.2.2', '192.168.2.1', '10.0.0.2')
                },
                pcs: {
                    WORKSTATION: freshPc('WORKSTATION', '192.168.99.10', '255.255.255.0', '192.168.99.1', '', { automation: true })
                }
            };
        }
    },
    'router-switch-basics': {
        id: 'router-switch-basics',
        heading: 'Lab 17 — Router and Switch Basics',
        scenario:
            'Two routers and a switch, all on 10.10.10.0/24, starting from factory defaults. Name them, address them, give the switch a gateway, describe the links, set speed and duplex by hand — then watch CDP and the link itself tell you what each setting actually does.',
        intro:
            'A simulated CLI for this lab — click a device, type the commands, and watch the show outputs change as the config does. The lab starts unconfigured on purpose: default hostnames, no addresses, interfaces down. This models Pack 14’s commands only, not real devices: unsupported commands say so instead of faking it. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'R1', kind: 'router', label: 'R1', sublabel: 'Fa0/0 10.10.10.1 · → SW1', clickable: true },
            { id: 'SW1', kind: 'switch', label: 'SW1', sublabel: 'Vlan1 10.10.10.10 · Fa0/1 → R1 · Fa0/2 → R2', clickable: true },
            { id: 'R2', kind: 'router', label: 'R2', sublabel: 'Fa0/0 10.10.10.2 · Fa0/0 → SW1', clickable: true }
        ],
        topologyColumns: [
            { devices: ['R1'] },
            { link: 'Fa0/0 · 10.10.10.1' },
            { devices: ['SW1'] },
            { link: 'Fa0/2 · 10.10.10.2' },
            { devices: ['R2'] }
        ],
        steps: LAB_STEPS_ROUTER_SWITCH_BASICS,
        hints: [
            'Every interface starts down and unaddressed — `show ip interface brief` on each router and on SW1 shows the starting point. Which three addresses does the pack put on this /24, and which device gets the .10?',
            'CDP only lists a neighbor when CDP can actually flow on the link: `no cdp enable` on one end hides the neighbor from both tables, and `no cdp run` on R1 hides the whole table until you run `cdp run` again. What does SW1 still see after R1 is flushed?',
            'Speed and duplex are negotiated until you set them by hand — and a mismatch is silent until you look at the link. `show interfaces status` shows notconnect when the two ends disagree; which side does `show ip interface brief` report as up/down, and which as down/down?'
        ],
        evaluate: (s) => evaluateRouterSwitchBasics(s.switches['SW1'], s.routers['R1'], s.routers['R2'], buildCrossMap(s)),
        fresh: () => {
            // Pack 14: R1 Fa0/0 10.10.10.1, R2 Fa0/0 10.10.10.2, SW1
            // Vlan1 10.10.10.10, all on 10.10.10.0/24. The lab starts
            // unconfigured (default hostnames, no IPs, interfaces down)
            // so every step builds something. MACs are the pack's
            // per-interface MACs, so the MAC table matches the pack.
            const r1 = freshRouter('R1', ['Fa0/0'], { 'Fa0/0': { mac: '0090.0cd7.0d01' } });
            const r2 = freshRouter('R2', ['Fa0/0'], { 'Fa0/0': { mac: '0004.9a96.a9a5' } });
            const sw1 = freshSwitch('SW1');
            sw1.cdpLinks = [
                { localIface: 'Fa0/1', peerId: 'R1', peerKind: 'router', peerIface: 'Fa0/0' },
                { localIface: 'Fa0/2', peerId: 'R2', peerKind: 'router', peerIface: 'Fa0/0' }
            ];
            r1.cdpLinks = [{ localIface: 'Fa0/0', peerId: 'SW1', peerKind: 'switch', peerIface: 'Fa0/1' }];
            r2.cdpLinks = [{ localIface: 'Fa0/0', peerId: 'SW1', peerKind: 'switch', peerIface: 'Fa0/2' }];
            sw1.macHosts = [
                { mac: '0090.0cd7.0d01', port: 'Fa0/1', vlan: 1 },
                { mac: '0004.9a96.a9a5', port: 'Fa0/2', vlan: 1 }
            ];
            return { switches: { SW1: sw1 }, routers: { R1: r1, R2: r2 }, pcs: {} };
        }
    },
    'life-of-packet': {
        id: 'life-of-packet',
        heading: 'Lab 18 — Life of a Packet',
        scenario:
            'Three routers in a line — R1 and R2 share 10.10.10.0/24, R2 and R3 share 10.10.20.0/24 — with a DNS server at 10.10.10.10. Configure the DNS clients, ping by hostname, and read the ARP caches to see exactly where a packet stops being a name and starts being a MAC.',
        intro:
            'A simulated CLI for this lab — click a router, type the commands, and watch the ARP table fill only from traffic that really happened. The addressing and the static routes are pre-configured (the pack’s setup), so the lab can focus on DNS and ARP: nothing in the ARP cache is invented, and a ping by hostname fails honestly when no name-server is configured or the name is unknown. Type ? for help and use Tab to complete a command.',
        devices: [
            { id: 'R1', kind: 'router', label: 'R1', sublabel: 'Fa0/0 10.10.10.1 · → R2', clickable: true },
            { id: 'R2', kind: 'router', label: 'R2', sublabel: 'Fa0/0 10.10.10.2 · Fa1/0 10.10.20.2', clickable: true },
            { id: 'R3', kind: 'router', label: 'R3', sublabel: 'Fa0/0 10.10.20.1 · → R2', clickable: true }
        ],
        topologyColumns: [
            { devices: ['R1'] },
            { link: '10.10.10.0/24' },
            { devices: ['R2'] },
            { link: '10.10.20.0/24' },
            { devices: ['R3'] }
        ],
        steps: LAB_STEPS_LIFE_OF_PACKET,
        hints: [
            'The DNS server is a host at 10.10.10.10, not a router — R1 reaches it on its own subnet, R2 and R3 reach it through a route. What does `ping R2` do before any name-server is configured, and what changes after `ip name-server 10.10.10.10`?',
            'A ping by hostname is two things: a DNS query, then the ping. The query itself ARPs for the server — that is how 10.10.10.10 appears in R1’s ARP cache before any ping to it ever runs.',
            'ARP is broadcast, not forwarded: R1 can ping R3, but R1’s ARP cache will never hold 10.10.20.1. Whose cache does hold it, and which entry on R2 proves the return path went back through it?'
        ],
        evaluate: (s) => evaluateLifeOfPacket(s.routers['R1'], s.routers['R2'], s.routers['R3']),
        fresh: () => {
            // Pack 12: R1 Fa0/0 10.10.10.1 — 10.10.10.0/24 — R2 Fa0/0
            // 10.10.10.2, R2 Fa1/0 10.10.20.2 — 10.10.20.0/24 — R3
            // Fa0/0 10.10.20.1. Static routes are pre-configured (the
            // pack's setup); the DNS client is NOT — that is step 1.
            // MACs are the pack's per-interface MACs; the DNS server is
            // a host at 10.10.10.10 with MAC 0090.21c6.d284.
            const dnsMap = { R1: '10.10.10.1', R2: '10.10.10.2', R3: '10.10.20.1' };
            const knownMacs = { '10.10.10.10': '0090.21c6.d284' };
            const r1 = freshRouter('R1', ['Fa0/0'], { 'Fa0/0': { ip: '10.10.10.1', mask: '255.255.255.0', shutdown: false, mac: '0090.0cd7.0d01' } });
            r1.hostname = 'R1';
            r1.domainLookup = false;
            r1.dnsMap = dnsMap;
            r1.knownMacs = knownMacs;
            r1.staticRoutes.push({ network: '10.10.20.0', mask: '255.255.255.0', nextHop: '10.10.10.2' });
            const r2 = freshRouter('R2', ['Fa0/0', 'Fa1/0'], {
                'Fa0/0': { ip: '10.10.10.2', mask: '255.255.255.0', shutdown: false, mac: '0004.9a96.a9a5' },
                'Fa1/0': { ip: '10.10.20.2', mask: '255.255.255.0', shutdown: false, mac: '0060.2fca.aca0' }
            });
            r2.hostname = 'R2';
            r2.domainLookup = false;
            r2.dnsMap = dnsMap;
            r2.knownMacs = knownMacs;
            const r3 = freshRouter('R3', ['Fa0/0'], { 'Fa0/0': { ip: '10.10.20.1', mask: '255.255.255.0', shutdown: false, mac: '0030.f2ba.30e7' } });
            r3.hostname = 'R3';
            r3.domainLookup = false;
            r3.dnsMap = dnsMap;
            r3.knownMacs = knownMacs;
            r3.staticRoutes.push({ network: '10.10.10.0', mask: '255.255.255.0', nextHop: '10.10.20.2' });
            return { switches: {}, routers: { R1: r1, R2: r2, R3: r3 }, pcs: {} };
        }
    }
};

// The static walkthrough steps for a lab (titles + exact command lists), from
// the single source of truth in CcnaLabSection — used by the Solution tab.
export function labWalkthrough(labId: LabId) {
    return LABS[labId].steps;
}

export function cloneLabState(s: LabState): LabState {
    const switches: Record<string, SwitchState> = {};
    for (const [id, sw] of Object.entries(s.switches)) {
        switches[id] = cloneSwitch(sw);
    }
    const routers: Record<string, RouterState> = {};
    for (const [id, rt] of Object.entries(s.routers)) {
        routers[id] = cloneRouter(rt);
    }
    const pcs: Record<string, PcState> = {};
    for (const [id, pc] of Object.entries(s.pcs)) {
        // cfgState (Lab 16) is nested mutable state — copy it too, or two
        // cloned labs would share one apply history.
        pcs[id] = pc.cfgState
            ? { ...pc, cfgState: { ...pc.cfgState, applied: [...pc.cfgState.applied], lastDiff: pc.cfgState.lastDiff ? [...pc.cfgState.lastDiff] : null } }
            : { ...pc };
    }
    const wlcs: Record<string, WlcState> | undefined = s.wlcs
        ? Object.fromEntries(Object.entries(s.wlcs).map(([id, w]) => [id, cloneWlc(w)]))
        : undefined;
    return { switches, routers, pcs, wlcs };
}

// The cross-device view for a lab (Lab 17): every device in the lab, any
// kind, as the engines see each other. The UI builds one after every
// command and passes it to the engines; the harness does the same in the
// Lab 17/18 blocks. An SVI IP is listed only when the SVI is up, so a
// ping to it fails until the interface is actually configured.
export function buildCrossMap(s: LabState): CrossMap {
    const map: CrossMap = {};
    for (const [id, sw] of Object.entries(s.switches)) {
        const ips: string[] = [];
        for (const [vlan, svi] of Object.entries(sw.svis)) {
            if (svi.ip && sviUp(sw, Number(vlan))) {
                ips.push(svi.ip);
            }
        }
        const ifaces: CrossMap[string]['ifaces'] = {};
        for (const [name, st] of Object.entries(sw.interfaces)) {
            ifaces[name] = { shutdown: st.shutdown, cdpEnable: st.cdpEnable, ip: null, speed: st.speed, duplex: st.duplex };
        }
        map[id] = { hostname: sw.hostname, kind: 'switch', cdpRun: sw.cdpRun, mac: sw.mac, ips, ifaces };
    }
    for (const [id, rt] of Object.entries(s.routers)) {
        const ips: string[] = [];
        const ifaces: CrossMap[string]['ifaces'] = {};
        for (const [name, st] of Object.entries(rt.interfaces)) {
            if (st.ip && !st.shutdown) {
                ips.push(st.ip);
            }
            ifaces[name] = { shutdown: st.shutdown, cdpEnable: st.cdpEnable, ip: st.ip, speed: st.speed, duplex: st.duplex };
        }
        for (const [key, sub] of Object.entries(rt.subifs)) {
            if (sub.ip) {
                ips.push(sub.ip);
            }
        }
        map[id] = { hostname: rt.hostname, kind: 'router', cdpRun: rt.cdpRun, mac: rt.mac, ips, ifaces };
    }
    return map;
}

// Display name for a device: its configured hostname, or its lab id.
export function deviceDisplayName(s: LabState, meta: LabDeviceMeta): string {
    if (meta.kind === 'switch') {
        const sw = s.switches[meta.id];
        return sw && sw.hostname !== 'Switch' ? sw.hostname : meta.label;
    }
    if (meta.kind === 'router') {
        const rt = s.routers[meta.id];
        return rt && rt.hostname !== 'Router' ? rt.hostname : meta.label;
    }
    if (meta.kind === 'wlc') {
        const w = s.wlcs?.[meta.id];
        return w && w.hostname !== 'WLC' ? w.hostname : meta.label;
    }
    return meta.label;
}
