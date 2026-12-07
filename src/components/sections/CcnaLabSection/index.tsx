import * as React from 'react';

import Section from '../Section';

type LabStep = {
    title: string;
    why: string;
    commands: string[];
    note?: string;
};

type LabData = {
    heading: string;
    intro: string;
    topology: string;
    datacenter: string;
    steps: LabStep[];
    verify: { command: string; output: string }[];
    quiz: { q: string; a: string }[];
};

export const LABS: Record<string, LabData> = {
    vlans: {
        heading: 'Lab 1 — VLANs, Trunking & STP',
        intro: 'Two switches, two VLANs, one trunk. Build the switching every access layer runs on: segment the traffic, carry it across a trunk, and make sure spanning tree can never loop it.',
        topology: `        VLAN 10 Sales — 10.1.10.0/24
  PC-A ── Fa0/1 [SW1] Gi0/1 ═════ Gi0/1 [SW2] Fa0/1 ── PC-C
  PC-B ── Fa0/3 [SW1]  trunk   trunk  [SW2] Fa0/3 ── PC-D
        VLAN 20 Engineering — 10.1.20.0/24
        Management VLAN 99 — 192.168.99.0/24`,
        datacenter:
            'This is the switching I touch every day. Top-of-rack switches carry dozens of VLANs over trunks, and before I trust a link I confirm the neighbor with LLDP and check the optics — the same verify-before-you-change-it discipline as this lab. PortFast and BPDU Guard are why a host port can never take the spanning tree down, and keeping management traffic on its own VLAN is the same segmentation thinking as the management network in the data center.',
        steps: [
            {
                title: 'Secure the switch first',
                why: 'Every device gets a baseline before it carries traffic — hostname, passwords, and no DNS lookups hanging the CLI.',
                commands: [
                    'SW1(config)# hostname SW1',
                    'SW1(config)# enable secret class',
                    'SW1(config)# line console 0',
                    'SW1(config-line)# password cisco',
                    'SW1(config-line)# login',
                    'SW1(config)# line vty 0 4',
                    'SW1(config-line)# password cisco',
                    'SW1(config-line)# login',
                    'SW1(config-line)# transport input ssh',
                    'SW1(config)# service password-encryption',
                    'SW1(config)# banner motd # Authorized access only #',
                    'SW1(config)# no ip domain-lookup',
                ],
            },
            {
                title: 'Create the VLANs',
                why: 'VLANs exist only once you create them. Name them — future-you will thank present-you.',
                commands: [
                    'SW1(config)# vlan 10',
                    'SW1(config-vlan)# name Sales',
                    'SW1(config-vlan)# vlan 20',
                    'SW1(config-vlan)# name Engineering',
                    'SW1(config-vlan)# vlan 99',
                    'SW1(config-vlan)# name Management',
                ],
                note: 'Do this on both switches — VLANs are local to each switch unless VTP is running, and this lab runs without VTP.',
            },
            {
                title: 'Assign the access ports',
                why: 'An access port belongs to exactly one VLAN, and its traffic is untagged. Hosts never see the tag.',
                commands: [
                    'SW1(config)# interface range fa0/1 - 2',
                    'SW1(config-if-range)# switchport mode access',
                    'SW1(config-if-range)# switchport access vlan 10',
                    'SW1(config-if-range)# interface range fa0/3 - 4',
                    'SW1(config-if-range)# switchport mode access',
                    'SW1(config-if-range)# switchport access vlan 20',
                ],
            },
            {
                title: 'Build the trunk between the switches',
                why: 'The trunk carries all three VLANs tagged (802.1Q). The native VLAN rides untagged — both ends must agree on it.',
                commands: [
                    'SW1(config)# interface gi0/1',
                    'SW1(config-if)# switchport mode trunk',
                    'SW1(config-if)# switchport trunk allowed vlan 10,20,99',
                    'SW1(config-if)# switchport trunk native vlan 99',
                ],
                note: 'Repeat on SW2 Gi0/1. A native VLAN mismatch throws a CDP error and leaks untagged frames into the wrong VLAN.',
            },
            {
                title: 'Set the spanning-tree root',
                why: 'The switch with the lowest bridge ID becomes the root. Set it explicitly — never leave it to the lowest MAC address.',
                commands: [
                    'SW1(config)# spanning-tree vlan 10,20,99 root primary',
                    'SW2(config)# spanning-tree vlan 10,20,99 root secondary',
                ],
                note: 'root primary sets the priority to 24576; root secondary sets 28672. Lowest priority wins, then lowest MAC.',
            },
            {
                title: 'Protect the access ports',
                why: 'PortFast skips the listening and learning states so a host port comes up immediately. BPDU Guard shuts the port down if a switch ever appears on it.',
                commands: [
                    'SW1(config)# interface range fa0/1 - 4',
                    'SW1(config-if-range)# spanning-tree portfast',
                    'SW1(config-if-range)# spanning-tree bpduguard enable',
                ],
                note: 'PortFast on a port facing another switch can create a temporary loop — only use it where hosts plug in.',
            },
            {
                title: 'Give the switch a management address',
                why: 'A switch is a Layer 2 device, but it still needs an SVI and a default gateway to be reachable for SSH.',
                commands: [
                    'SW1(config)# interface vlan 99',
                    'SW1(config-if)# ip address 192.168.99.11 255.255.255.0',
                    'SW1(config-if)# no shutdown',
                    'SW1(config)# ip default-gateway 192.168.99.1',
                ],
            },
        ],
        verify: [
            {
                command: 'SW1# show vlan brief',
                output: `VLAN Name                             Status    Ports
---- -------------------------------- --------- -------------------------------
1    default                          active    Gi0/2
10   Sales                            active    Fa0/1, Fa0/2
20   Engineering                      active    Fa0/3, Fa0/4
99   Management                       active
1002 fddi-default                     act/unsup
1003 token-ring-default               act/unsup`,
            },
            {
                command: 'SW1# show interfaces trunk',
                output: `Port        Mode             Encapsulation  Status        Native vlan
Gi0/1       on               802.1q         trunking      99

Port        Vlans allowed on trunk
Gi0/1       10,20,99

Port        Vlans allowed and active in management domain
Gi0/1       10,20,99`,
            },
            {
                command: 'SW1# show spanning-tree vlan 10',
                output: `VLAN0010
  Spanning tree enabled protocol ieee
  Root ID    Priority    24586
             Address     0001.42aa.0001
             This bridge is the root
  Bridge ID  Priority    24586
             Address     0001.42aa.0001

Interface        Role Sts Cost      Prio.Nbr Type
---------------- ---- --- --------- -------- --------------------------------
Fa0/1            Desg FWD 19        128.1    Edge P2p
Fa0/2            Desg FWD 19        128.2    Edge P2p
Gi0/1            Desg FWD 4         128.25   P2p`,
            },
        ],
        quiz: [
            {
                q: 'Two switches are trunked together with different native VLANs. What breaks?',
                a: 'Untagged traffic leaks between VLANs — frames sent untagged on one side land in the other side’s native VLAN. CDP also reports a native VLAN mismatch. Both ends must agree on the native VLAN.',
            },
            {
                q: 'Which switch becomes the spanning-tree root, and why?',
                a: 'The switch with the lowest bridge ID: lowest priority first, then the lowest MAC address as the tiebreak. That’s why you set root primary explicitly instead of leaving it to chance.',
            },
            {
                q: 'What does PortFast skip — and why pair it with BPDU Guard?',
                a: 'PortFast skips the listening and learning states, so a host port forwards immediately instead of waiting ~30 seconds. BPDU Guard error-disables the port if it ever receives a BPDU, so a rogue switch plugged into a host port can’t hijack the topology.',
            },
        ],
    },
    ospf: {
        heading: 'Lab 2 — OSPF',
        intro: 'Three routers on one shared segment, each with its own LAN. Stand up OSPF, control the DR/BDR election, and read the routing table to prove the routes are really there.',
        topology: `       10.0.0.0/24 — shared Ethernet segment (DR/BDR election here)
  R1 ───────────────────── R2 ───────────────────── R3
  Lo0 1.1.1.1            Lo0 2.2.2.2            Lo0 3.3.3.3
  G0/0 192.168.1.0/24    G0/0 192.168.2.0/24    G0/0 192.168.3.0/24
  (DR, priority 200)     (BDR, priority 100)   (never DR/BDR, priority 0)`,
        datacenter:
            'Honest framing: OSPF isn’t the protocol running inside the hyperscale fabric at Oracle. But the fundamentals are the same ones I use daily — a stable router ID that never goes down with a link, neighbor adjacencies you verify before trusting a path, and reading the routing table to see where traffic should actually go. It’s the same discipline as checking LLDP neighbors and optical levels before touching a fiber link: prove the path, then change it.',
        steps: [
            {
                title: 'Address the interfaces',
                why: 'Every router gets a loopback — a stable address that never drops when a physical link does. The loopback becomes the router ID.',
                commands: [
                    'R1(config)# interface loopback0',
                    'R1(config-if)# ip address 1.1.1.1 255.255.255.255',
                    'R1(config-if)# interface g0/1',
                    'R1(config-if)# ip address 10.0.0.1 255.255.255.0',
                    'R1(config-if)# no shutdown',
                    'R1(config-if)# interface g0/0',
                    'R1(config-if)# ip address 192.168.1.1 255.255.255.0',
                    'R1(config-if)# no shutdown',
                ],
                note: 'R2 uses 10.0.0.2 / 2.2.2.2 / 192.168.2.1, R3 uses 10.0.0.3 / 3.3.3.3 / 192.168.3.1 — same pattern.',
            },
            {
                title: 'Start OSPF and set the router ID',
                why: 'The network statements say which interfaces run OSPF, using wildcard masks — the inverse of the subnet mask. The router ID comes from the loopback.',
                commands: [
                    'R1(config)# router ospf 1',
                    'R1(config-router)# router-id 1.1.1.1',
                    'R1(config-router)# network 10.0.0.0 0.0.0.255 area 0',
                    'R1(config-router)# network 192.168.1.0 0.0.0.255 area 0',
                ],
                note: 'The 1 in "router ospf 1" is the process ID — local to the router, it doesn’t have to match the neighbors.',
            },
            {
                title: 'Keep hellos off the LAN',
                why: 'The LAN has hosts, not routers. Passive-interface stops hellos there — no adjacency forms — but the subnet is still advertised.',
                commands: ['R1(config-router)# passive-interface g0/0'],
                note: 'Do the same on R2 and R3 for their LAN interfaces. Forgetting this is a classic exam trap.',
            },
            {
                title: 'Control the DR/BDR election',
                why: 'On a multi-access segment, one router becomes the DR and one the BDR. Highest OSPF priority wins; priority 0 opts out entirely.',
                commands: [
                    'R1(config)# interface g0/1',
                    'R1(config-if)# ip ospf priority 200',
                    'R2(config)# interface g0/1',
                    'R2(config-if)# ip ospf priority 100',
                    'R3(config)# interface g0/1',
                    'R3(config-if)# ip ospf priority 0',
                ],
                note: 'The election isn’t preemptive — if the DR goes down, the BDR is promoted and a new BDR is elected. R3 can never be DR or BDR with priority 0.',
            },
            {
                title: 'Tune a link cost',
                why: 'OSPF picks the lowest-cost path. Cost is reference bandwidth divided by link bandwidth (default reference is 100 Mbps), and you can override it per interface.',
                commands: [
                    'R1(config)# interface g0/1',
                    'R1(config-if)# ip ospf cost 10',
                ],
                note: 'A 10 Mbps link with the default reference costs 10; a 1 Gbps link costs 1. Same math, just settable by hand.',
            },
        ],
        verify: [
            {
                command: 'R1# show ip ospf neighbor',
                output: `Neighbor ID     Pri   State           Dead Time   Address         Interface
2.2.2.2         100   FULL/BDR        00:00:38    10.0.0.2      GigabitEthernet0/1
3.3.3.3         0     FULL/DROTHER    00:00:36    10.0.0.3      GigabitEthernet0/1`,
            },
            {
                command: 'R1# show ip route ospf',
                output: `O    192.168.2.0/24 [110/2] via 10.0.0.2, 00:12:41, GigabitEthernet0/1
O    192.168.3.0/24 [110/2] via 10.0.0.3, 00:12:41, GigabitEthernet0/1`,
            },
            {
                command: 'R1# show ip protocols',
                output: `Routing Protocol is "ospf 1"
  Outgoing update filter list for all interfaces is not set
  Incoming update filter list for all interfaces is not set
  Router ID 1.1.1.1
  Number of areas in this router is 1. 1 normal 0 stub 0 nssa
  Maximum path: 4
  Routing for Networks:
    10.0.0.0 0.0.0.255 area 0
    192.168.1.0 0.0.0.255 area 0
  Passive Interface(s):
    GigabitEthernet0/0`,
            },
        ],
        quiz: [
            {
                q: 'What’s the wildcard mask for 192.168.1.0/26 in a network statement?',
                a: '0.0.0.63 — invert the subnet mask (255.255.255.192 becomes 0.0.0.63). Wildcard masks are 0 = must match, 1 = don’t care.',
            },
            {
                q: 'Two routers tie on priority in a DR election. What breaks the tie — and what breaks if their router IDs are duplicated?',
                a: 'Highest router ID wins the election after priority. Duplicated router IDs are worse: the adjacency itself breaks, because OSPF identifies neighbors by router ID.',
            },
            {
                q: 'What does passive-interface actually do to a network statement?',
                a: 'The subnet is still advertised into OSPF, but no hellos are sent out that interface — so no adjacency forms there. It’s for LANs with hosts, not routers.',
            },
        ],
    },
    'acl-nat': {
        heading: 'Lab 3 — ACLs & NAT',
        intro: 'An edge router with a LAN behind it and the internet in front. Lock down remote access, filter what crosses the boundary, then let the whole LAN share one public address.',
        topology: `  Inside LAN 192.168.1.0/24 ── G0/0 [R1] G0/1 ── Internet (203.0.113.2)
  Server 192.168.1.10:80  ·  Admin PC 192.168.1.5`,
        datacenter:
            'This is the same posture as the firewall rules on OPNsense in my home lab and the access controls on management interfaces in the data center: only the management network reaches a service processor like ILOM, deny by default, permit explicitly. PAT is exactly what the home firewall does for the whole house — one public address, many inside hosts. And the standard-vs-extended placement rule is the same thinking as putting a filter as close to the problem as it can actually solve it.',
        steps: [
            {
                title: 'Lock down remote access',
                why: 'A standard ACL filters on source address only — so it belongs close to the destination. Only the admin network reaches the VTY lines, and only over SSH.',
                commands: [
                    'R1(config)# access-list 10 permit 192.168.1.0 0.0.0.255',
                    'R1(config)# line vty 0 4',
                    'R1(config-line)# access-class 10 in',
                    'R1(config-line)# transport input ssh',
                ],
                note: 'access-class applies an ACL to VTY lines; access-group applies one to an interface. Mixing them up is a classic mistake.',
            },
            {
                title: 'Filter what leaves the LAN',
                why: 'An extended ACL matches source, destination, protocol, and port — so it can sit close to the source and filter early. Block Telnet out, permit everything else.',
                commands: [
                    'R1(config)# access-list 101 deny tcp 192.168.1.0 0.0.0.255 any eq 23',
                    'R1(config)# access-list 101 permit ip any any',
                    'R1(config)# interface g0/0',
                    'R1(config-if)# ip access-group 101 out',
                ],
                note: 'Every ACL ends with an implicit deny ip any any. The explicit permit ip any any above it is what keeps the rest of the traffic flowing.',
            },
            {
                title: 'Allow return traffic in',
                why: 'The outside interface lets back in only what the LAN asked for: established TCP sessions and ICMP echo replies. Everything else is denied and logged.',
                commands: [
                    'R1(config)# access-list 100 permit tcp any any established',
                    'R1(config)# access-list 100 permit icmp any any echo-reply',
                    'R1(config)# access-list 100 deny ip any any log',
                    'R1(config)# interface g0/1',
                    'R1(config-if)# ip access-group 100 in',
                ],
                note: '"established" matches packets with the ACK or RST bits set — return traffic from a session the LAN started, not new connections from outside.',
            },
            {
                title: 'Set up PAT for the LAN',
                why: 'One public address, many inside hosts. Overload (PAT) tracks each session by source port so replies find their way back.',
                commands: [
                    'R1(config)# interface g0/0',
                    'R1(config-if)# ip nat inside',
                    'R1(config-if)# interface g0/1',
                    'R1(config-if)# ip nat outside',
                    'R1(config)# access-list 1 permit 192.168.1.0 0.0.0.255',
                    'R1(config)# ip nat inside source list 1 interface g0/1 overload',
                ],
                note: 'The access list here isn’t a filter — it defines which inside addresses are eligible for translation.',
            },
            {
                title: 'Publish one server with static NAT',
                why: 'Static NAT maps one inside address and port to the outside permanently — the server is reachable from the internet on port 8080.',
                commands: [
                    'R1(config)# ip nat inside source static tcp 192.168.1.10 80 interface g0/1 8080',
                ],
                note: 'Static mappings are checked before the PAT pool, so the server always gets the same outside port.',
            },
        ],
        verify: [
            {
                command: 'R1# show access-lists',
                output: `Standard IP access list 10
    10 permit 192.168.1.0, wildcard bits 0.0.0.255 (12 matches)
Extended IP access list 100
    10 permit tcp any any established (48 matches)
    20 permit icmp any any echo-reply (4 matches)
    30 deny ip any any log (7 matches)
Extended IP access list 101
    10 deny tcp 192.168.1.0 0.0.0.255 any eq telnet (2 matches)
    20 permit ip any any (61 matches)`,
            },
            {
                command: 'R1# show ip nat translations',
                output: `Pro Inside global      Inside local       Outside local      Outside global
tcp 203.0.113.2:1024   192.168.1.5:49210    8.8.8.8:443        8.8.8.8:443
tcp 203.0.113.2:8080   192.168.1.10:80      ---                ---`,
            },
            {
                command: 'R1# show ip nat statistics',
                output: `Total active translations: 2 (0 static, 2 dynamic; 1 extended)
Peak translations: 2
Outside interfaces:
  GigabitEthernet0/1
Inside interfaces:
  GigabitEthernet0/0
Hits: 62  Misses: 0`,
            },
        ],
        quiz: [
            {
                q: 'What sits at the end of every ACL?',
                a: 'An implicit deny ip any any — anything not explicitly permitted is dropped. If your ACL has no permit, it blocks everything.',
            },
            {
                q: 'Standard ACLs go close to the destination, extended close to the source. Why?',
                a: 'A standard ACL only matches the source address, so near the source it would block that host from reaching everything. Near the destination it only affects traffic to that target. An extended ACL matches precisely, so it can sit near the source and filter early without collateral damage.',
            },
            {
                q: 'What does "overload" do in a NAT statement?',
                a: 'It turns NAT into PAT: many inside addresses share one outside address, with each session tracked by its source port. Without overload, one inside address uses up the whole outside address.',
            },
        ],
    },
    'inter-vlan': {
        heading: 'Lab 4 — Inter-VLAN Routing',
        intro: 'Two VLANs, one switch, one router. Build the VLANs, trunk the uplink, and let a single router interface serve both VLANs as their gateway — router-on-a-stick.',
        topology: `        VLAN 10 Eng — 10.10.10.0/24          VLAN 20 Sales — 10.10.20.0/24
  PC-Eng ── Fa0/1 [SW1] Gi0/1 ═════ G0/0 [R1] G0/0.10 10.10.10.1
  PC-Sales ── Fa0/3 [SW1]  trunk   G0/0.20 10.10.20.1
        Native VLAN 199 (untagged on the trunk)`,
        datacenter:
            'Router-on-a-stick isn’t how the Oracle fabric routes — the fabric handles that — but the skill is the same one I use when a host can’t reach its gateway: prove the VLAN exists on the switch, prove the trunk carries it, prove the gateway address is really on the router. It’s the same verify-before-you-change-it discipline as checking LLDP neighbors and optical levels before touching a fiber link.',
        steps: [
            {
                title: 'Create the VLANs',
                why: 'The router can only route between VLANs that exist on the switch. VLAN 199 is the native VLAN, following the lab pack.',
                commands: [
                    'SW1(config)# vlan 10',
                    'SW1(config-vlan)# name Eng',
                    'SW1(config-vlan)# vlan 20',
                    'SW1(config-vlan)# name Sales',
                    'SW1(config-vlan)# vlan 199',
                    'SW1(config-vlan)# name Native',
                ],
            },
            {
                title: 'Assign the access ports',
                why: 'Each PC belongs to exactly one VLAN. The Eng PC is on Fa0/1, the Sales PC on Fa0/3.',
                commands: [
                    'SW1(config)# interface fa0/1',
                    'SW1(config-if)# switchport mode access',
                    'SW1(config-if)# switchport access vlan 10',
                    'SW1(config)# interface fa0/3',
                    'SW1(config-if)# switchport mode access',
                    'SW1(config-if)# switchport access vlan 20',
                ],
            },
            {
                title: 'Trunk the uplink to the router',
                why: 'The link to the router carries both VLANs tagged. The native VLAN rides untagged — it must be a VLAN that exists on the switch.',
                commands: [
                    'SW1(config)# interface gi0/1',
                    'SW1(config-if)# switchport mode trunk',
                    'SW1(config-if)# switchport trunk allowed vlan 10,20',
                    'SW1(config-if)# switchport trunk native vlan 199',
                ],
            },
            {
                title: 'Router on a stick',
                why: 'One physical interface, two logical gateways. Each subinterface gets an encapsulation and an address; the parent interface itself carries no address.',
                commands: [
                    'R1(config)# interface g0/0',
                    'R1(config-if)# no ip address',
                    'R1(config-if)# no shutdown',
                    'R1(config)# interface g0/0.10',
                    'R1(config-subif)# encapsulation dot1Q 10',
                    'R1(config-subif)# ip address 10.10.10.1 255.255.255.0',
                    'R1(config)# interface g0/0.20',
                    'R1(config-subif)# encapsulation dot1Q 20',
                    'R1(config-subif)# ip address 10.10.20.1 255.255.255.0',
                ],
                note: 'A subinterface without encapsulation stays down — the gateway never answers until both the encapsulation and the address are set.',
            },
            {
                title: 'Prove the path',
                why: 'A ping across VLANs only succeeds when every piece is in place: both access ports, the trunk, and both subinterfaces.',
                commands: [
                    'C:\\> ping 10.10.20.10',
                    'C:\\> ping 10.10.10.1',
                ],
                note: 'Run these from the Eng PC. The first proves inter-VLAN routing; the second proves the gateway itself answers.',
            },
        ],
        verify: [
            {
                command: 'SW1# show vlan brief',
                output: `VLAN Name                             Status    Ports
---- -------------------------------- --------- -------------------------------
1    default                          active    Fa0/2, Fa0/4, Gi0/2
10   Eng                              active    Fa0/1
20   Sales                            active    Fa0/3
199  Native                           active
1002 fddi-default                     act/unsup
1003 token-ring-default               act/unsup`,
            },
            {
                command: 'SW1# show interfaces trunk',
                output: `Port        Mode             Encapsulation  Status        Native vlan
Gi0/1       on               802.1q         trunking      199

Port        Vlans allowed on trunk
Gi0/1       10,20

Port        Vlans allowed and active in management domain
Gi0/1       10,20`,
            },
            {
                command: 'R1# show ip interface brief',
                output: `Interface              IP-Address      OK? Method Status                Protocol
GigabitEthernet0/0     unassigned      YES unset  up                     up
GigabitEthernet0/0.10  10.10.10.1      YES manual up                     up
GigabitEthernet0/0.20  10.10.20.1      YES manual up                     up`,
            },
        ],
        quiz: [
            {
                q: 'Why does a subinterface need "encapsulation dot1Q 10" before it can have an IP address?',
                a: 'Without the encapsulation the router doesn’t know which VLAN the subinterface belongs to, so it stays down and the gateway never answers. The tag is what ties the logical interface to the VLAN.',
            },
            {
                q: 'Why does G0/0 itself get no IP address?',
                a: 'The physical interface is just the trunk — each VLAN gets its own logical subinterface with its own gateway address. One physical link, two gateways.',
            },
            {
                q: 'PC-Eng can ping its gateway but not PC-Sales. What do you check?',
                a: 'The other half of the path: PC-Sales’ access port VLAN, the trunk carrying VLAN 20, and the G0/0.20 subinterface. A gateway ping only proves your own VLAN’s half.',
            },
        ],
    },
    etherchannel: {
        heading: 'Lab 5 — EtherChannel',
        intro: 'Two switches, six links, three bundles. Turn parallel links into single logical links with LACP, PAgP, and a static bundle — and watch what happens when the two ends disagree.',
        topology: `  PC-A ── SW1 ═══ Po1 (LACP, Gi0/1-2) ═══ SW2 ── PC-C   VLAN 10 Sales
  PC-B ── SW1 ═══ Po2 (PAgP, Fa0/1-2) ═══ SW2 ── PC-D   VLAN 20 Engineering
               ═══ Po3 (static, Fa0/3-4) ═══
        Management VLAN 99 — native on the Po1 trunk`,
        datacenter:
            'The data-center version of this is the bonded uplinks on a top-of-rack switch — same idea, more links, and usually LACP. I check a bundle the same way I check a single link: LLDP neighbor first, optics second, then the port-channel state — and when a bundle won’t form, the first thing I check is whether the two ends actually agree on the mode.',
        steps: [
            {
                title: 'Create the VLANs',
                why: 'The Po1 trunk has to carry VLANs, so they need to exist first — on both switches.',
                commands: [
                    'SW1(config)# vlan 10',
                    'SW1(config-vlan)# name Sales',
                    'SW1(config-vlan)# vlan 20',
                    'SW1(config-vlan)# name Engineering',
                    'SW1(config-vlan)# vlan 99',
                    'SW1(config-vlan)# name Management',
                ],
                note: 'Do this on both switches.',
            },
            {
                title: 'Bundle the LACP EtherChannel',
                why: 'LACP negotiates the bundle. Active means "I want to form"; passive means "I’ll form if you ask". At least one side must be active.',
                commands: [
                    'SW1(config)# interface range gi0/1 - 2',
                    'SW1(config-if-range)# channel-group 1 mode active',
                    'SW1(config)# interface port-channel 1',
                    'SW1(config-if)# description Link to SW2',
                    'SW1(config-if)# switchport mode trunk',
                    'SW1(config-if)# switchport trunk allowed vlan 10,20,99',
                    'SW1(config-if)# switchport trunk native vlan 99',
                ],
                note: 'Repeat on SW2 with description Link to SW1. The trunk config goes on the port-channel interface, not the member ports.',
            },
            {
                title: 'Bundle the PAgP EtherChannel',
                why: 'PAgP is Cisco’s older negotiation protocol: desirable asks, auto waits. Desirable/auto forms; auto/auto never does.',
                commands: [
                    'SW1(config)# interface range fa0/1 - 2',
                    'SW1(config-if-range)# channel-group 2 mode desirable',
                    'SW1(config)# interface port-channel 2',
                    'SW1(config-if)# description Link to SW2 PAgP',
                ],
                note: 'SW2 uses mode auto for this bundle. In the real world, prefer LACP — PAgP only exists on Cisco gear.',
            },
            {
                title: 'Bundle the static EtherChannel',
                why: 'Mode "on" doesn’t negotiate at all — both ends just bundle. Fast to configure, silent when it’s wrong: if one side is "on" and the other is negotiating, nothing forms and nothing tells you why.',
                commands: [
                    'SW1(config)# interface range fa0/3 - 4',
                    'SW1(config-if-range)# channel-group 3 mode on',
                    'SW1(config)# interface port-channel 3',
                    'SW1(config-if)# description Link to SW2 static',
                ],
                note: 'Repeat on SW2 with mode on and description Link to SW1 static.',
            },
            {
                title: 'Verify the bundles',
                why: 'SU means the port-channel is Layer 2 and in use; (P) means the member port is bundled. SD or (I) means the two ends disagree — check the mode.',
                commands: [
                    'SW1# show etherchannel summary',
                    'SW1# show interfaces port-channel 1',
                ],
            },
        ],
        verify: [
            {
                command: 'SW1# show etherchannel summary',
                output: `Flags:  D - down        P - bundled in port-channel
        I - stand-alone s - suspended
        H - Hot-standby (LACP only)
        R - Layer3      S - Layer2
        U - in use      f - failed to allocate aggregator

        M - not in use, minimum links not met
        u - unsuitable for bundling
        w - waiting to be aggregated
        d - default port


Number of channel-groups in use: 3
Number of aggregators:           3

Group  Port-channel  Protocol    Ports
------+-------------+-----------+-----------------------------------------------
1      Po1(SU)         LACP        Gi0/1(P)   Gi0/2(P)
2      Po2(SU)         PAgP        Fa0/1(P)   Fa0/2(P)
3      Po3(SU)         -           Fa0/3(P)   Fa0/4(P)`,
            },
            {
                command: 'SW1# show interfaces port-channel 1',
                output: `Port-channel1 is up, line protocol is up
  Hardware is EtherChannel, address is 0001.42aa.0001 (bia 0001.42aa.0001)
  Description: Link to SW2
  MTU 1500 bytes, BW 2000000 Kbit, DLY 100 usec,
     reliability 255/255, txload 1/255, rxload 1/255
  Encapsulation ARPA, loopback not set
  Keepalive set (10 sec)
  Full-duplex, 2000Mb/s, media type is EtherChannel
  input flow-control is off, output flow-control is unsupported
  ARP type: ARPA, ARP Timeout 04:00:00
  Last input never, output never, output hang never
  Last clearing of "show interface" counters never
  Input queue: 0/75/0/0 (size/max/drops/flushes); Total output drops: 0
  Queueing strategy: fifo
  Output queue: 0/40 (size/max)
  5 minute input rate 0 bits/sec, 0 packets/sec
  5 minute output rate 0 bits/sec, 0 packets/sec
     0 packets input, 0 bytes, 0 no buffer
     Received 0 broadcasts (0 multicasts)
     0 runts, 0 giants, 0 throttles
     0 input errors, 0 CRC, 0 frame, 0 overrun, 0 ignored
     0 watchdog, 0 multicast, 0 pause input
     0 input packets with dribble condition detected
     0 packets output, 0 bytes, 0 underruns
     0 output errors, 0 collisions, 0 interface resets
     0 babbles, 0 late collision, 0 deferred
     0 lost carrier, 0 no carrier, 0 PAUSE output
     0 output buffer failures, 0 output buffers swapped out`,
            },
        ],
        quiz: [
            {
                q: 'Both sides are configured passive. Does the bundle form?',
                a: 'No — LACP needs at least one side active; passive/passive just waits forever. Same rule for PAgP: auto/auto never forms, at least one side must be desirable.',
            },
            {
                q: 'Do the channel-group numbers have to match on both ends?',
                a: 'No — the number is locally significant. What has to agree is the protocol (LACP vs PAgP vs on) and the mode. SW1’s Po1 can face SW2’s Po2 and still bundle.',
            },
            {
                q: 'Why bundle links instead of letting spanning tree block the extras?',
                a: 'Spanning tree treats the bundle as one logical link, so all member links forward — two 100 Mbps links give 200 Mbps instead of one blocked 100 Mbps link — and losing one member doesn’t reconverge the tree.',
            },
        ],
    },
    'port-security': {
        heading: 'Lab 6 — Port Security',
        intro: 'One switch, two PCs, and a rogue laptop. Shut down what isn’t used, lock each port to the MACs it should see, and watch the switch drop — or shut down on — the device that doesn’t belong.',
        topology: `  PC1 (0000.1111.1111) ── Fa0/1 [SW1] Fa0/2 ── PC2 (0000.2222.2222)
  Rogue laptop (0000.3333.3333) ── Fa0/2 jack (PC2 unplugged)
        Unused ports Fa0/3-4, Gi0/1-2 — shut down`,
        datacenter:
            'In the data center I don’t configure port security on top-of-rack host ports — that’s the access layer’s job — but the posture is the same one guarding every management interface I touch: only known devices on the wire, unknown ones shut out. It’s the same thinking as the access controls on ILOM and the firewall rules on OPNsense at home: deny by default, permit explicitly, and make the violation visible.',
        steps: [
            {
                title: 'Shut down the unused ports',
                why: 'A live port with nothing plugged into it is an open door. Shut down every port that isn’t in use.',
                commands: [
                    'SW1(config)# interface range f0/3 - 4',
                    'SW1(config-if-range)# shutdown',
                    'SW1(config)# interface range g0/1 - 2',
                    'SW1(config-if-range)# shutdown',
                ],
            },
            {
                title: 'Secure Fa0/1 for PC1',
                why: 'Port security only goes on an access port — the switch rejects it on a trunk or dynamic port. PC1’s MAC is written in by hand, and the port allows one more.',
                commands: [
                    'SW1(config)# interface f0/1',
                    'SW1(config-if)# switchport mode access',
                    'SW1(config-if)# switchport port-security',
                    'SW1(config-if)# switchport port-security maximum 2',
                    'SW1(config-if)# switchport port-security mac-address 0000.1111.1111',
                ],
            },
            {
                title: 'Secure Fa0/2 with the defaults',
                why: 'One command turns it on with the defaults: maximum 1, violation shutdown. PC2’s MAC will be learned from its traffic.',
                commands: [
                    'SW1(config)# interface f0/2',
                    'SW1(config-if)# switchport mode access',
                    'SW1(config-if)# switchport port-security',
                ],
            },
            {
                title: 'Generate traffic',
                why: 'Nothing is learned until a frame arrives. Ping between the PCs and the switch learns PC2’s MAC on Fa0/2.',
                commands: [
                    'C:\\> ping 192.168.1.12',
                ],
                note: 'Run this from PC1. PC2’s MAC (0000.2222.2222) is learned on Fa0/2 when its reply comes back.',
            },
            {
                title: 'Verify what was learned',
                why: 'The show commands are the proof: one secure address on each port, PC2’s learned dynamically.',
                commands: [
                    'SW1# show port-security',
                    'SW1# show port-security interface f0/1',
                    'SW1# show port-security interface f0/2',
                ],
            },
            {
                title: 'Restrict: a rogue device is dropped, port stays up',
                why: 'Restrict drops the rogue’s frames and counts the violation, but the port stays up — PC2 keeps working. The rogue laptop plugs into the Fa0/2 jack.',
                commands: [
                    'SW1(config)# interface f0/2',
                    'SW1(config-if)# switchport port-security violation restrict',
                    'C:\\> ping 192.168.1.11',
                ],
                note: 'Run the ping from the rogue laptop. It times out; the violation count on Fa0/2 goes to 1.',
            },
            {
                title: 'Shutdown: a rogue device error-disables the port, then recover',
                why: 'Shutdown is the default for a reason: the port goes err-disabled and everything on it stops, including PC2. Recovery is shutdown, then no shutdown.',
                commands: [
                    'SW1(config)# interface f0/2',
                    'SW1(config-if)# switchport port-security violation shutdown',
                    'C:\\> ping 192.168.1.11',
                    'SW1(config)# interface f0/2',
                    'SW1(config-if)# shutdown',
                    'SW1(config-if)# no shutdown',
                ],
                note: 'Run the ping from the rogue laptop again — Fa0/2 goes err-disabled. The shutdown / no shutdown pair brings it back to Secure-up.',
            },
        ],
        verify: [
            {
                command: 'SW1# show port-security',
                output: `Secure Port  MaxSecureAddr  CurrentAddr  SecurityViolation  Security Action
                (Count)       (Count)          (Count)
---------------------------------------------------------------------------
Fa0/1        2                1              0                    Shutdown
Fa0/2        1                1              0                    Shutdown
---------------------------------------------------------------------------
Total Addresses in System (excluding one mac per port)     : 2
Max Addresses limit in System (excluding one mac per port) : 8192`,
            },
            {
                command: 'SW1# show port-security interface f0/1',
                output: `Port Security              : Enabled
Port Status                : Secure-up
Violation Mode             : Shutdown
Aging Time                 : 0 mins
Aging Type                 : Absolute
SecureStatic Address Aging : Disabled
Maximum MAC Addresses      : 2
Total MAC Addresses        : 1
Configured MAC Addresses   : 1
Sticky MAC Addresses       : 0
Last Source Address:Vlan   : 0000.1111.1111:1
Security Violation Count   : 0`,
            },
            {
                command: 'SW1# show port-security interface f0/2',
                output: `Port Security              : Enabled
Port Status                : Secure-up
Violation Mode             : Shutdown
Aging Time                 : 0 mins
Aging Type                 : Absolute
SecureStatic Address Aging : Disabled
Maximum MAC Addresses      : 1
Total MAC Addresses        : 1
Configured MAC Addresses   : 0
Sticky MAC Addresses       : 0
Last Source Address:Vlan   : 0000.2222.2222:1
Security Violation Count   : 0`,
            },
            {
                command: 'SW1# show port-security address',
                output: `Secure Mac Address Table
-----------------------------------------------------------------------------
Vlan    Mac Address       Type                Ports   Remaining Age
                                                                (mins)
----    -----------       ----                -----   -------------
1       0000.1111.1111      SecureConfigured    Fa0/1   -
1       0000.2222.2222      SecureDynamic       Fa0/2   -
-----------------------------------------------------------------------------
Total Addresses in System (excluding one mac per port)     : 2
Max Addresses limit in System (excluding one mac per port) : 8192`,
            },
        ],
        quiz: [
            {
                q: 'What does each violation mode do — and which one counts the violation?',
                a: 'Shutdown error-disables the port and counts the violation. Restrict drops the frame, counts it, and logs it, but the port stays up. Protect drops the frame silently — no counter, no log.',
            },
            {
                q: 'Why must the port be in access mode before port security will turn on?',
                a: 'Port security pins MAC addresses to one port in one VLAN. On a trunk or dynamic port the switch can’t do that pinning, so it refuses the command until you set switchport mode access.',
            },
            {
                q: 'Fa0/1 allows 2 MACs with PC1’s written in. A second device plugs in and works — a third is dropped. Why?',
                a: 'PC1’s static MAC counts as one of the two, so the second device is the second allowed address. The third exceeds the maximum and trips the violation.',
            },
        ],
    },
    dhcp: {
        heading: 'Lab 7 — DHCP',
        intro: 'One router, two hats. R1 gets its own WAN address from the ISP by DHCP, then turns around and hands out addresses on the LAN from a pool — until you tear the pool down and make the PCs ask a server across the router instead.',
        topology: `  PC1 ── G0/1 [R1] G0/0 ── ISP (203.0.113.1)   DHCP client → 203.0.113.2
  PC2 ── 10.10.10.0/24 ── Pool "Flackbox" ── DNS 10.10.20.10
        Excluded: 10.10.10.1 – 10.10.10.10 (gateway + spares)
        The lab pack uses Fa0/0/Fa0/1; the simulator uses G0/0/G0/1.`,
        datacenter:
            'I don’t run the DHCP service in the data center, but I chase its failures: a host that comes up with no address, a management interface that never got one, a provisioned server that grabbed the wrong lease. The checks are the same ones as this lab — is the interface actually a client, is the pool up with a gateway and DNS, and is the relay pointing at the right server — and the same verify-before-you-change-it discipline as checking LLDP neighbors and optical levels before touching a fiber link.',
        steps: [
            {
                title: 'Get R1 its WAN address from the ISP',
                why: 'G0/0 starts unaddressed. As a DHCP client it asks the ISP at 203.0.113.1 and gets 203.0.113.2 — and with it, a default route through the ISP.',
                commands: [
                    'R1(config)# interface g0/0',
                    'R1(config-if)# ip address dhcp',
                    'R1(config-if)# no shutdown',
                ],
                note: 'The ISP side is already up. Verify with show dhcp lease before moving on.',
            },
            {
                title: 'Build the Flackbox pool',
                why: 'A pool needs three things to hand out a usable lease: a network, a default-router, and a DNS server — plus an excluded range so it never hands out the gateway’s own address.',
                commands: [
                    'R1(config)# ip dhcp excluded-address 10.10.10.1 10.10.10.10',
                    'R1(config)# ip dhcp pool Flackbox',
                    'R1(dhcp-config)# default-router 10.10.10.1',
                    'R1(dhcp-config)# dns-server 10.10.20.10',
                    'R1(dhcp-config)# network 10.10.10.0 255.255.255.0',
                    'R1(dhcp-config)# lease 1',
                ],
                note: 'The excluded range covers the gateway (.1) and nine spares. The first lease a PC gets will be .11.',
            },
            {
                title: 'Lease addresses to the PCs',
                why: 'A PC only gets an address when the pool is complete — network, default-router, and at least one excluded range. Renew on both PCs and watch the bindings appear.',
                commands: [
                    'C:\\> ipconfig /renew',
                    'C:\\> ipconfig /renew',
                ],
                note: 'Run the first renew on PC1 (.11) and the second on PC2 (.12).',
            },
            {
                title: 'Verify the bindings',
                why: 'show ip dhcp binding is the proof — two automatic bindings, and the pool shows 2 leased of 254 with 10 excluded.',
                commands: [
                    'R1# show ip dhcp binding',
                    'R1# show ip dhcp pool',
                    'R1# show ip dhcp server statistics',
                ],
                note: 'The lease expiry date is a fixed representative value — the simulator has no clock.',
            },
            {
                title: 'Tear it all down',
                why: 'Remove the pool and the excluded range, release both PCs, and the renew fails: no pool, no lease. That failure is the point — it proves the leases were coming from the pool.',
                commands: [
                    'R1(config)# no ip dhcp excluded-address 10.10.10.1 10.10.10.10',
                    'R1(config)# no ip dhcp pool Flackbox',
                    'C:\\> ipconfig /release',
                    'C:\\> ipconfig /renew',
                ],
                note: 'Run the release and the renew on both PCs. The renew fails with "unable to contact your DHCP server".',
            },
            {
                title: 'Relay to the external DHCP server',
                why: 'DHCP requests are broadcasts, and routers don’t forward broadcasts by default. ip helper-address turns the broadcast into a unicast to the server at 10.10.20.10 — and the PCs lease again, this time from that server.',
                commands: [
                    'R1(config)# interface g0/1',
                    'R1(config-if)# ip helper-address 10.10.20.10',
                    'C:\\> ipconfig /renew',
                    'C:\\> ipconfig /renew',
                ],
                note: 'Renew on both PCs. They lease again — .2 and .3, the first free addresses in the external server’s scope (it has no excluded range of its own) — but show ip dhcp binding on R1 stays empty: the leases now live on the external server.',
            },
        ],
        verify: [
            {
                command: 'R1# show dhcp lease',
                output: `Temp IP addr: 203.0.113.2 for peer on Interface:
GigabitEthernet0/0
Temp sub net mask: 255.255.255.0
DHCP Lease server: 203.0.113.1 , state: Bound
DHCP Transaction id: 64B8EE07
Lease: 86400 secs, Renewal: 43200 secs, Rebind: 75600 secs
Temp default-gateway addr: 203.0.113.1
Next timer fires after: 11:53:13
Retry count: 0 Client-ID:cisco-0001.42bb.0001-G0/0
Client-ID hex dump: 636973636F2D000142bb0001
Hostname: R1`,
            },
            {
                command: 'R1# show ip dhcp binding',
                output: `IP address          Client-ID/              Lease expiration        Type
                    Hardware address/
                    User name
10.10.10.11         0100.0142.aa10.10       Mar 02 2026 12:00 AM    Automatic
10.10.10.12         0100.0142.aa10.20       Mar 02 2026 12:00 AM    Automatic`,
            },
            {
                command: 'R1# show ip dhcp pool',
                output: `Pool Flackbox :
 Utilization mark (high/low)    : 100 / 0
 Subnet size (first/next)       : 254 / 0
 Total addresses                : 254
 Leased addresses               : 2
 Excluded addresses             : 10
 Lease                          : 1 day
 Pending event                  : none
 1 subnet is currently in the pool
 Current index        IP address range                    Leased/Excluded/Total
 10.10.10.11        10.10.10.1    - 10.10.10.254  2 / 10 / 254`,
            },
            {
                command: 'R1# show ip dhcp server statistics',
                output: `Memory usage         12345
Address pools        1
Database agents      0
Automatic bindings   2
Manual bindings      0
Expired bindings     0
Malformed messages   0
Secure arp entries   0
Message              Received
BOOTREQUEST          0
DHCPDISCOVER         2
DHCPREQUEST          2
DHCPDECLINE          0
DHCPRELEASE          0
DHCPINFORM           0
Message              Sent
BOOTREPLY            0
DHCPOFFER            2
DHCPACK              2
DHCPNAK              0`,
            },
        ],
        quiz: [
            {
                q: 'Why exclude 10.10.10.1–10.10.10.10 from the pool instead of just letting the pool hand out any address?',
                a: 'The pool would happily hand out the gateway’s own address (.1) to a PC, and then two devices would claim the same IP. Excluding the range keeps the gateway and a few spares out of circulation.',
            },
            {
                q: 'PC1 renews after the pool is deleted and gets nothing. Is the PC broken?',
                a: 'No — there is simply no server left to answer. The renew broadcast goes unanswered because the pool is gone, and the PC keeps its old address only until the lease expires. The failure proves the lease was coming from the pool.',
            },
            {
                q: 'Why does a DHCP request need ip helper-address to reach a server on another subnet?',
                a: 'A client’s DHCPDISCOVER is a broadcast, and routers don’t forward broadcasts. The helper-address catches the broadcast on the LAN interface and re-sends it as a unicast to the server — without it, the server never hears the request.',
            },
        ],
    },
    hsrp: {
        heading: 'Lab 8 — HSRP',
        intro: 'Two routers, one gateway. Give them a shared virtual IP, let them elect an active router, and then prove the gateway survives when a link — or a whole router interface — goes down.',
        topology: `  PC1 10.10.10.10 ──┐
  PC2 10.10.10.11 ──┤  10.10.10.0/24 — HSRP group 1, virtual 10.10.10.1
  R1 G0/1 10.10.10.2 ┘  R2 G0/1 10.10.10.3
  R1 G0/0 203.0.113.2 ──┐
  R2 G0/0 203.0.113.3 ──┤  203.0.113.0/24 ── SP1 203.0.113.1
        The lab pack uses Fa0/0/Fa0/1; the simulator uses G0/0/G0/1.`,
        datacenter:
            'I don’t configure HSRP on the data-center fabric — the fabric handles gateway redundancy its own way — but the failure mode is one I chase constantly: a host that suddenly can’t reach its gateway. The skill is the same: prove which router is active, prove the virtual IP answers, and prove traffic survives when a link drops. Same verify-before-you-change-it discipline as checking LLDP neighbors and optical levels before touching a fiber link.',
        steps: [
            {
                title: 'Stand up the group — R2 first',
                why: 'Both routers start at priority 100, so the tie goes to the highest physical IP. Configure R2 first and it comes up active; R1 joins as standby.',
                commands: [
                    'R2(config)# interface g0/1',
                    'R2(config-if)# ip address 10.10.10.3 255.255.255.0',
                    'R2(config-if)# no shutdown',
                    'R2(config-if)# standby 1 ip 10.10.10.1',
                    'R1(config)# interface g0/1',
                    'R1(config-if)# ip address 10.10.10.2 255.255.255.0',
                    'R1(config-if)# no shutdown',
                    'R1(config-if)# standby 1 ip 10.10.10.1',
                ],
                note: 'The uplinks (G0/0) and the default routes to SP1 are already configured — the pack’s startup config.',
            },
            {
                title: 'Prove the gateway works',
                why: 'show standby names the active and standby routers. The PC ping proves the virtual IP actually answers — and the SP1 ping proves the active router can forward.',
                commands: [
                    'R1# show standby',
                    'R2# show standby',
                    'C:\\> ping 10.10.10.1',
                    'C:\\> ping 203.0.113.1',
                ],
                note: 'Run the pings from PC1. Both should succeed — R2 is forwarding for the group.',
            },
            {
                title: 'Raise R1’s priority — and watch nothing happen',
                why: 'HSRP does not preempt by default. R1 at priority 110 outranks R2, but the incumbent stays active until you tell it otherwise. This is the step most people get wrong on the exam.',
                commands: [
                    'R1(config)# interface g0/1',
                    'R1(config-if)# standby 1 priority 110',
                    'R1# show standby',
                ],
                note: 'R2 is still active. If R1 had taken over already, preempt would already be on.',
            },
            {
                title: 'Enable preempt and track the uplink',
                why: 'Preempt lets the higher-priority router take over. Tracking the uplink means R1 gives up the active role if its path to SP1 dies — a gateway that can’t reach the internet is no gateway.',
                commands: [
                    'R1(config)# interface g0/1',
                    'R1(config-if)# standby 1 preempt',
                    'R1(config-if)# standby 1 track g0/0',
                    'R2(config)# interface g0/1',
                    'R2(config-if)# standby 1 track g0/0',
                ],
                note: 'After preempt, R1 is active. Tracking decrements priority by 10 when the tracked interface goes down.',
            },
            {
                title: 'Fail the uplink',
                why: 'Shut R1’s G0/0 and its priority drops to 100 — tied with R2, whose higher IP wins. The PC’s ping to the virtual IP keeps working through the failover.',
                commands: [
                    'R1(config)# interface g0/0',
                    'R1(config-if)# shutdown',
                    'C:\\> ping 10.10.10.1',
                    'R1(config)# interface g0/0',
                    'R1(config-if)# no shutdown',
                ],
                note: 'Bring G0/0 back up and R1 preempts back to active — its priority is 110 again and preempt is on.',
            },
            {
                title: 'Fail the LAN interface',
                why: 'Shut R1’s G0/1 and R1 leaves the group entirely — R2 takes over and the PC never loses its gateway. Bring it back and R1 is active again.',
                commands: [
                    'R1(config)# interface g0/1',
                    'R1(config-if)# shutdown',
                    'C:\\> ping 10.10.10.1',
                    'R1(config)# interface g0/1',
                    'R1(config-if)# no shutdown',
                ],
                note: 'The lab pack reboots R1 for this test; the simulator shuts the interface instead — same election, less waiting.',
            },
        ],
        verify: [
            {
                command: 'R1# show standby',
                output: `GigabitEthernet0/1 - Group 1
State is Active
6 state changes, last state change 00:00:00
Virtual IP address is 10.10.10.1
Active virtual MAC address is 0000.0C07.AC01
Local virtual MAC address is 0000.0C07.AC01 (v1 default)
Hello time 3 sec, hold time 10 sec
Next hello sent in 1.275 secs
Preemption enabled
Active router is local
Standby router is 10.10.10.3, priority 100 (expires in 8 sec)
Priority 110 (configured 110)
Track interface GigabitEthernet0/0 state Up decrement 10
Group name is hsrp-Gig0/1-1 (default)`,
            },
            {
                command: 'R1# show standby brief',
                output: `                     P indicates configured to preempt.
                     |
Interface   Grp  Pri P State   Active          Standby         Virtual IP
Gi0/1       1    110 P Active  local           10.10.10.3      10.10.10.1`,
            },
        ],
        quiz: [
            {
                q: 'R1 has priority 110 and R2 has priority 100. Why is R2 still active?',
                a: 'HSRP only preempts when preempt is configured. Without it, the incumbent stays active no matter how much higher the standby router’s priority is. Add standby 1 preempt and R1 takes over.',
            },
            {
                q: 'R1 tracks G0/0 and the uplink goes down. What happens to its priority, and why does that matter?',
                a: 'Its priority drops by 10 — 110 to 100 — tying R2, whose higher physical IP then wins the election. Tracking keeps a router that has lost its upstream path from staying active as a gateway to nowhere.',
            },
            {
                q: 'The active router changes from R2 to R1. Why don’t the PCs need to re-ARP for the gateway?',
                a: 'Both routers use the same virtual MAC address, 0000.0C07.AC01, derived from the group number. The PCs’ ARP entry for 10.10.10.1 points at the virtual MAC, which never changes — only the router answering for it does.',
            },
        ],
    },
    ipv6: {
        heading: 'Lab 9 — IPv6 Addressing & Static Routing',
        intro: 'Three routers, two hosts, one chain of /64s. Address everything in IPv6, turn on routing, and build the static routes that carry a ping end to end — including the classic trap: a router that won’t forward until you tell it to.',
        topology: `  PC1 ── 2001:db8::/64 ── [R1] ── 2001:db8:0:1::/64 ── [R2] ── 2001:db8:0:2::/64 ── [R3] ── 2001:db8:0:3::/64 ── PC2
  R1 G0/1 2001:db8::1 · R1 G0/0 2001:db8:0:1::1 · R2 G0/0 2001:db8:0:1::2 · R2 G0/1 2001:db8:0:2::2
  R3 G0/0 2001:db8:0:2::1 · R3 G0/1 2001:db8:0:3::1 · PC1 2001:db8::/64 EUI-64 · PC2 2001:db8:0:3::/64 EUI-64
        Link-locals: R1 FE80::1 · R2 FE80::2 · R3 FE80::3 (both interfaces each)
        Addressing + static routes only — the pack defers OSPFv3 to the next lab.
        The lab pack uses Fa0/0/Fa0/1; the simulator uses G0/0/G0/1.`,
        datacenter:
            'Link-local addresses are the part of IPv6 I actually see every day — every interface has a FE80 address, and neighbor discovery runs on them, the same way LLDP tells me who’s on the other end of a fiber link. Static routes are the same skill as IPv4 statics, just longer addresses. I don’t run IPv6 routing on the production fabric, so this lab is the addressing and forwarding fundamentals, not a claim about production experience.',
        steps: [
            {
                title: 'Address every interface',
                why: 'Each /64 gets its addresses first. The PCs use EUI-64 — their address is built from their MAC, the way a real host with SLAAC would build one.',
                commands: [
                    'R1(config)# interface g0/1',
                    'R1(config-if)# ipv6 address 2001:db8::1/64',
                    'R1(config-if)# no shutdown',
                    'R1(config)# interface g0/0',
                    'R1(config-if)# ipv6 address 2001:db8:0:1::1/64',
                    'R1(config-if)# no shutdown',
                    'R2(config)# interface g0/0',
                    'R2(config-if)# ipv6 address 2001:db8:0:1::2/64',
                    'R2(config-if)# no shutdown',
                    'R2(config)# interface g0/1',
                    'R2(config-if)# ipv6 address 2001:db8:0:2::2/64',
                    'R2(config-if)# no shutdown',
                    'R3(config)# interface g0/0',
                    'R3(config-if)# ipv6 address 2001:db8:0:2::1/64',
                    'R3(config-if)# no shutdown',
                    'R3(config)# interface g0/1',
                    'R3(config-if)# ipv6 address 2001:db8:0:3::1/64',
                    'R3(config-if)# no shutdown',
                    'PC1(config)# interface g0/0',
                    'PC1(config-if)# ipv6 address 2001:db8::/64 eui-64',
                    'PC1(config-if)# no shutdown',
                    'PC2(config)# interface g0/0',
                    'PC2(config-if)# ipv6 address 2001:db8:0:3::/64 eui-64',
                    'PC2(config-if)# no shutdown',
                ],
                note: 'PC1 becomes 2001:db8::201:42ff:febb:1010 and PC2 becomes 2001:db8:0:3:201:42ff:febb:1020 — the EUI-64 addresses from their MACs.',
            },
            {
                title: 'Give the routers their link-local addresses',
                why: 'Link-locals are how routers talk to their neighbors — next-hop addresses in the routing table are almost always link-local. Set them explicitly here so every interface shows FE80::1, ::2, or ::3.',
                commands: [
                    'R1(config)# interface g0/0',
                    'R1(config-if)# ipv6 address fe80::1 link-local',
                    'R1(config)# interface g0/1',
                    'R1(config-if)# ipv6 address fe80::1 link-local',
                    'R2(config)# interface g0/0',
                    'R2(config-if)# ipv6 address fe80::2 link-local',
                    'R2(config)# interface g0/1',
                    'R2(config-if)# ipv6 address fe80::2 link-local',
                    'R3(config)# interface g0/0',
                    'R3(config-if)# ipv6 address fe80::3 link-local',
                    'R3(config)# interface g0/1',
                    'R3(config-if)# ipv6 address fe80::3 link-local',
                ],
                note: 'Without this step each interface would auto-generate a link-local from its MAC — same idea, different address.',
            },
            {
                title: 'Point the PCs at their gateways',
                why: 'A host needs a default route, same as IPv4. PC1 points at R1, PC2 points at R3.',
                commands: [
                    'PC1(config)# ipv6 route ::/0 2001:db8::1',
                    'PC2(config)# ipv6 route ::/0 2001:db8:0:3::1',
                ],
            },
            {
                title: 'Enable IPv6 routing — and give R2 its way back',
                why: 'Routers don’t forward IPv6 by default. PC1 can ping R2’s address and fail — the packet arrives, but R1 won’t forward it — until ipv6 unicast-routing is on. R2 also needs a route back to PC1’s network, or the reply has no way home.',
                commands: [
                    'R2(config)# ipv6 route 2001:db8::/64 2001:db8:0:1::1',
                    'R1(config)# ipv6 unicast-routing',
                    'R2(config)# ipv6 unicast-routing',
                    'R3(config)# ipv6 unicast-routing',
                    'PC1# ping 2001:db8:0:1::2',
                ],
                note: 'Try the ping before enabling routing and it fails — that failure is the lesson. After this step it succeeds.',
            },
            {
                title: 'Static routes for full reachability',
                why: 'Every router needs a way to every network it doesn’t own. R1 points at R2 for the two networks past it, R2 points at R3 for the far end, and R3 points back at R2 for both networks behind it.',
                commands: [
                    'R1(config)# ipv6 route 2001:db8:0:2::/64 2001:db8:0:1::2',
                    'R1(config)# ipv6 route 2001:db8:0:3::/64 2001:db8:0:1::2',
                    'R2(config)# ipv6 route 2001:db8:0:3::/64 2001:db8:0:2::1',
                    'R3(config)# ipv6 route 2001:db8::/64 2001:db8:0:2::2',
                    'R3(config)# ipv6 route 2001:db8:0:1::/64 2001:db8:0:2::2',
                ],
            },
            {
                title: 'Ping end to end',
                why: 'PC1 to PC2 crosses three routers. It only succeeds when the addressing, the default routes, the forwarding, and every static route are all in place.',
                commands: [
                    'PC1# ping 2001:db8:0:3:201:42ff:febb:1020',
                ],
                note: 'If it fails, check show ipv6 route on each router — the missing route is the one whose network the ping never reaches.',
            },
        ],
        verify: [
            {
                command: 'R1# show ipv6 interface brief',
                output: `GigabitEthernet0/0      [up/up]
    FE80::1
    2001:DB8:0:1::1
GigabitEthernet0/1      [up/up]
    FE80::1
    2001:DB8::1`,
            },
            {
                command: 'R1# show ipv6 route',
                output: `IPv6 Routing Table - default - 7 entries
Codes: C - Connected, L - Local, S - Static, U - Per-user Static route
       B - BGP, R - RIP, H - NHRP, I1 - ISIS L1
       I2 - ISIS L2, IA - ISIS interarea, IS - ISIS summary, D - EIGRP
       EX - EIGRP external, ND - ND Default, NDp - ND Prefix, DCE - Destination
       NDr - Redirect, O - OSPF Intra, OI - OSPF Inter, OE1 - OSPF ext 1
       OE2 - OSPF ext 2, ON1 - OSPF NSSA ext 1, ON2 - OSPF NSSA ext 2, l - LISP
C    2001:DB8::/64 [0/0]
      via GigabitEthernet0/1, directly connected
L    2001:DB8::1/128 [0/0]
      via GigabitEthernet0/1, receive
C    2001:DB8:0:1::/64 [0/0]
      via GigabitEthernet0/0, directly connected
L    2001:DB8:0:1::1/128 [0/0]
      via GigabitEthernet0/0, receive
S    2001:DB8:0:2::/64 [1/0]
      via 2001:DB8:0:1::2
S    2001:DB8:0:3::/64 [1/0]
      via 2001:DB8:0:1::2
L    FF00::/8 [0/0]
      via Null0, receive`,
            },
            {
                command: 'R2# show ipv6 neighbors',
                output: `IPv6 Address                              Age Link-layer Addr State Interface
2001:DB8:0:1::1                         0  0001.42BB.0001 REACH G0/0
2001:DB8:0:2::1                         0  0001.42BB.0003 REACH G0/1
FE80::1                                 0  0001.42BB.0001 REACH G0/0
FE80::3                                 0  0001.42BB.0003 REACH G0/1`,
            },
        ],
        quiz: [
            {
                q: 'PC1 can ping R1, but the ping to R2 fails — even though PC1 has a default route. What’s wrong?',
                a: 'R1 isn’t forwarding yet. A router only forwards IPv6 when ipv6 unicast-routing is enabled; without it, R1 receives the packet destined for another network and drops it. Enable it and the ping goes through.',
            },
            {
                q: 'What does EUI-64 do, and why does PC1 end up as 2001:db8::201:42ff:febb:1010?',
                a: 'EUI-64 builds the host part of the address from the interface MAC: it splits the MAC, inserts FFFE in the middle, and flips the U/L bit. PC1’s MAC 0001.42bb.1010 becomes the interface ID 0201:42ff:febb:1010, appended to the 2001:db8::/64 prefix.',
            },
            {
                q: 'Why do the routers need static routes at all, when they’re all directly connected to each other?',
                a: 'Connected only covers a router’s own links. R1 has no route to 2001:db8:0:3::/64 — it’s two hops away — so it needs a static pointing at R2, and R3 needs the return routes, or the reply packet has nowhere to go.',
            },
        ],
    },
    'static-routes': {
        heading: 'Lab 10 — Static Routes',
        intro: 'Three routers, three LANs, no routing protocol. Tell each router where the remote networks live by hand — one route per network, then a summary that replaces two, a longer prefix that beats the summary, and a floating backup that only wakes up when the primary link dies.',
        topology: `  PC1 10.0.1.10 ──┐
  PC2 10.0.2.10 ──┤  R1 G0/0 10.0.1.1 · G0/1 10.0.2.1
                  ├─ G0/2 10.0.0.1 ── 10.0.0.0/24 ── R2 G0/0 10.0.0.2
                  │                    R2 G0/1 10.1.0.2 ── 10.1.0.0/24 ── R3 G0/0 10.1.0.1
                  └─ G0/3 10.0.3.1 ── 10.0.3.0/24 ── R3 G0/1 10.0.3.2
  PC3 10.1.2.10 ── R3 G0/2 10.1.2.1          R3 G0/3 203.0.113.1 ── ISP 203.0.113.2
        Adapted from the pack's five-router chain to three routers with a direct R1–R3 link — the same concepts, fewer hops. The ISP has no real internet behind it: a default route points at it, but nothing beyond it answers.`,
        datacenter:
            'I don’t configure static routes on the production fabric, but I read routing tables every time a provisioned host can’t reach something: which hop is missing, which prefix actually matches, and whether the next hop is even up. The checks are the same ones as this lab — longest prefix wins, a route with an unreachable next hop is not installed, and a floating static only matters once the primary is gone — and the same prove-it-first discipline as checking LLDP neighbors and optical levels before touching a fiber link.',
        steps: [
            {
                title: 'Address the interfaces',
                why: 'Nothing is addressed to start with. Each router needs its links up before any route can point at them — a static whose next hop isn’t on a connected, up network never makes it into the table.',
                commands: [
                    'R1(config)# interface g0/0',
                    'R1(config-if)# ip address 10.0.1.1 255.255.255.0',
                    'R1(config-if)# no shutdown',
                    'R1(config-if)# interface g0/1',
                    'R1(config-if)# ip address 10.0.2.1 255.255.255.0',
                    'R1(config-if)# no shutdown',
                    'R1(config-if)# interface g0/2',
                    'R1(config-if)# ip address 10.0.0.1 255.255.255.0',
                    'R1(config-if)# no shutdown',
                    'R1(config-if)# interface g0/3',
                    'R1(config-if)# ip address 10.0.3.1 255.255.255.0',
                    'R1(config-if)# no shutdown',
                    'R2(config)# interface g0/0',
                    'R2(config-if)# ip address 10.0.0.2 255.255.255.0',
                    'R2(config-if)# no shutdown',
                    'R2(config-if)# interface g0/1',
                    'R2(config-if)# ip address 10.1.0.2 255.255.255.0',
                    'R2(config-if)# no shutdown',
                    'R3(config)# interface g0/0',
                    'R3(config-if)# ip address 10.1.0.1 255.255.255.0',
                    'R3(config-if)# no shutdown',
                    'R3(config-if)# interface g0/1',
                    'R3(config-if)# ip address 10.0.3.2 255.255.255.0',
                    'R3(config-if)# no shutdown',
                    'R3(config-if)# interface g0/2',
                    'R3(config-if)# ip address 10.1.2.1 255.255.255.0',
                    'R3(config-if)# no shutdown',
                ],
                note: 'Ping PC1 to PC2 now — it works, both LANs hang off R1. Ping PC1 to PC3 and it times out: R1 has no route to 10.1.2.0/24 yet.',
            },
            {
                title: 'Add the static routes',
                why: 'One route per remote /24 on each router, with the next hop being the neighbor on the way there. R2 is the middle router, so it needs the most routes — four of them.',
                commands: [
                    'R1(config)# ip route 10.1.0.0 255.255.255.0 10.0.0.2',
                    'R1(config)# ip route 10.1.2.0 255.255.255.0 10.0.0.2',
                    'R2(config)# ip route 10.0.1.0 255.255.255.0 10.0.0.1',
                    'R2(config)# ip route 10.0.2.0 255.255.255.0 10.0.0.1',
                    'R2(config)# ip route 10.0.3.0 255.255.255.0 10.0.0.1',
                    'R2(config)# ip route 10.1.2.0 255.255.255.0 10.1.0.1',
                    'R3(config)# ip route 10.0.0.0 255.255.255.0 10.1.0.2',
                    'R3(config)# ip route 10.0.1.0 255.255.255.0 10.1.0.2',
                    'R3(config)# ip route 10.0.2.0 255.255.255.0 10.1.0.2',
                    'R3(config)# ip route 10.0.3.0 255.255.255.0 10.1.0.2',
                ],
                note: 'Ping PC1 to PC3 now — it works. The forward path goes R1 → R2 → R3 and the reply comes back the same way.',
            },
            {
                title: 'Summarize with one route',
                why: '10.1.0.0/24 and 10.1.2.0/24 are both behind the same next hop, so one /16 covers both. Remove the two /24s first — a summary only replaces them if they’re actually gone.',
                commands: [
                    'R1(config)# no ip route 10.1.0.0 255.255.255.0 10.0.0.2',
                    'R1(config)# no ip route 10.1.2.0 255.255.255.0 10.0.0.2',
                    'R1(config)# ip route 10.1.0.0 255.255.0.0 10.0.0.2',
                ],
                note: 'Check show ip route on R1: the two /24 lines are gone and 10.1.0.0/16 is there instead — and PC1 can still reach PC3.',
            },
            {
                title: 'Longest prefix wins',
                why: 'The /16 sends PC3 traffic through R2, but there’s a direct R1–R3 link. A /24 for 10.1.2.0 via 10.0.3.2 beats the /16 for that one network — longest prefix match — while everything else in 10.1.0.0/16 still goes via R2.',
                commands: [
                    'R1(config)# ip route 10.1.2.0 255.255.255.0 10.0.3.2',
                ],
                note: 'The return path is still via R2 (R3’s statics point back that way), so the traffic is asymmetric — out over the direct link, back through R2. That’s normal here, and the ping still works.',
            },
            {
                title: 'Floating static as backup',
                why: 'A second route to 10.1.2.0/24 with administrative distance 200 sits idle while the AD 1 route is up. Shut the direct link and the floating route takes over — the ping keeps working, now through R2.',
                commands: [
                    'R1(config)# ip route 10.1.2.0 255.255.255.0 10.0.0.2 200',
                    'R1(config)# interface g0/3',
                    'R1(config-if)# shutdown',
                    'R1(config-if)# no shutdown',
                ],
                note: 'While G0/3 is down, show ip route static shows the floating route as [200/0] via 10.0.0.2 — the [1/0] route is gone because its next hop is unreachable. Bring G0/3 back up and the [1/0] route returns; the floating route goes quiet again.',
            },
            {
                title: 'Default routes and load balancing',
                why: 'R3 gets the ISP-facing interface, and every router gets a default: R1 gets two equal-cost ones, so traffic to the internet load-balances across both paths.',
                commands: [
                    'R3(config)# interface g0/3',
                    'R3(config-if)# ip address 203.0.113.1 255.255.255.0',
                    'R3(config-if)# no shutdown',
                    'R3(config)# ip route 0.0.0.0 0.0.0.0 203.0.113.2',
                    'R1(config)# ip route 0.0.0.0 0.0.0.0 10.0.0.2',
                    'R1(config)# ip route 0.0.0.0 0.0.0.0 10.0.3.2',
                    'R2(config)# ip route 0.0.0.0 0.0.0.0 10.1.0.1',
                ],
                note: 'show ip route on R1 shows two S* lines — both defaults installed. A ping to 8.8.8.8 still fails: the default points at the ISP, but there is no real internet behind it in this lab.',
            },
        ],
        verify: [
            {
                command: 'R1# show ip route static (while G0/3 is shut, step 5)',
                output: `S        10.1.0.0/16 [1/0] via 10.0.0.2
S        10.1.2.0/24 [200/0] via 10.0.0.2`,
            },
            {
                command: 'R1# show ip route (final)',
                output: `Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP
       D - EIGRP, EX - EIGRP external, O - OSPF, IA - OSPF inter area
       N1 - OSPF NSSA external type 1, N2 - OSPF NSSA external type 2
       E1 - OSPF external type 1, E2 - OSPF external type 2
       i - IS-IS, su - IS-IS summary, L1 - IS-IS level-1, L2 - IS-IS level-2
       ia - IS-IS inter area, * - candidate default, U - per-user static route
       o - ODR, P - periodic downloaded static route, H - NHRP, l - LISP
       a - application route
       + - replicated route, % - next hop override, p - overrides from PfR

Gateway of last resort is 10.0.0.2 to network 0.0.0.0
S*    0.0.0.0/0 [1/0] via 10.0.0.2, GigabitEthernet0/2
S*    0.0.0.0/0 [1/0] via 10.0.3.2, GigabitEthernet0/3

      10.0.0.0/8 is variably subnetted, 10 subnets, 3 masks
C        10.0.0.0/24 is directly connected, GigabitEthernet0/2
L        10.0.0.1/32 is directly connected, GigabitEthernet0/2
C        10.0.1.0/24 is directly connected, GigabitEthernet0/0
L        10.0.1.1/32 is directly connected, GigabitEthernet0/0
C        10.0.2.0/24 is directly connected, GigabitEthernet0/1
L        10.0.2.1/32 is directly connected, GigabitEthernet0/1
C        10.0.3.0/24 is directly connected, GigabitEthernet0/3
L        10.0.3.1/32 is directly connected, GigabitEthernet0/3
S        10.1.0.0/16 [1/0] via 10.0.0.2
S        10.1.2.0/24 [1/0] via 10.0.3.2`,
            },
            {
                command: 'PC1: ping 10.1.2.10 (final)',
                output: `Pinging 10.1.2.10 with 32 bytes of data:
Reply from 10.1.2.10: bytes=32 time<1ms TTL=126
Reply from 10.1.2.10: bytes=32 time<1ms TTL=126
Reply from 10.1.2.10: bytes=32 time<1ms TTL=126
Reply from 10.1.2.10: bytes=32 time<1ms TTL=126

Ping statistics for 10.1.2.10:
    Packets: Sent = 4, Received = 4, Lost = 0 (0% loss),
Approximate round trip times in milli-seconds:
    Minimum = 0ms, Maximum = 0ms, Average = 0ms`,
            },
        ],
        quiz: [
            {
                q: 'R1 has a static for 10.1.2.0/24 via 10.0.0.2, but show ip route doesn’t show it. What’s wrong?',
                a: 'The next hop is unreachable, or a better route exists. A static is only installed when its next hop is on a connected, up network — and here the /24 via 10.0.3.2 (AD 1) beats the floating one via 10.0.0.2 (AD 200). Shut G0/3 and the floating route appears as [200/0].',
            },
            {
                q: 'Why does the /24 via the direct link win over the /16 summary, even though both match 10.1.2.10?',
                a: 'Longest prefix match: the router always picks the most specific route. /24 is more specific than /16, so it wins regardless of administrative distance or metric — AD only breaks ties between routes to the same prefix.',
            },
            {
                q: 'PC1 can ping PC3, but a ping to 8.8.8.8 fails even though every router has a default route. Is the default broken?',
                a: 'No — the default route works, it just points at an ISP that isn’t really there. The packet leaves R3 toward 203.0.113.2 and nothing answers. A default route is only as good as what’s behind it.',
            },
        ],
    },
    'igp-fundamentals': {
        heading: 'Lab 11 — IGP Fundamentals: RIP & EIGRP',
        intro: 'The same three routers as Lab 10, already addressed. Let RIP learn the routes for you, keep it off the ISP link, share the default route — then watch EIGRP’s lower administrative distance steal the 10.x routes out from under it.',
        topology: `  PC1 10.0.1.10 ──┐
  PC2 10.0.2.10 ──┤  R1 G0/0 10.0.1.1 · G0/1 10.0.2.1
                  ├─ G0/2 10.0.0.1 ── 10.0.0.0/24 ── R2 G0/0 10.0.0.2
                  │                    R2 G0/1 10.1.0.2 ── 10.1.0.0/24 ── R3 G0/0 10.1.0.1
                  └─ G0/3 10.0.3.1 ── 10.0.3.0/24 ── R3 G0/1 10.0.3.2
  PC3 10.1.2.10 ── R3 G0/2 10.1.2.1          R3 G0/3 203.0.113.1 ── ISP 203.0.113.2
        The pack's five-router chain gives [120/2] for the far networks; this three-router version has a direct R1–R3 link, so the same routes show [120/1]. The ISP has no real internet behind it.`,
        datacenter:
            'I don’t run RIP or EIGRP on the production fabric, but the failure mode is one I chase constantly: a route that should be there isn’t, because the two ends disagree. The checks are the same ones as this lab — are both sides running the same protocol, is the network statement covering the interface, is a passive interface silently stopping the adjacency — and the same prove-it-first discipline as checking LLDP neighbors and optical levels before touching a fiber link.',
        steps: [
            {
                title: 'RIP version 2 everywhere',
                why: 'RIP is classful by default, so network 10.0.0.0 covers every 10.x interface — and no auto-summary stops it collapsing them into 10.0.0.0/8. Version 2 sends the subnet mask, so the /24s survive.',
                commands: [
                    'R1(config)# router rip',
                    'R1(config-router)# version 2',
                    'R1(config-router)# no auto-summary',
                    'R1(config-router)# network 10.0.0.0',
                    'R2(config)# router rip',
                    'R2(config-router)# version 2',
                    'R2(config-router)# no auto-summary',
                    'R2(config-router)# network 10.0.0.0',
                    'R3(config)# router rip',
                    'R3(config-router)# version 2',
                    'R3(config-router)# no auto-summary',
                    'R3(config-router)# network 10.0.0.0',
                ],
                note: 'Ping PC1 to PC3 now — it works over RIP. R1 learns 10.1.2.0/24 via the direct link (10.0.3.2) and 10.1.0.0/24 via both neighbors.',
            },
            {
                title: 'Keep RIP off the ISP link',
                why: 'R3’s G0/3 faces the ISP, which isn’t running RIP. Advertise the ISP network so the other routers learn it, but make the interface passive so no hellos go out on it.',
                commands: [
                    'R3(config)# router rip',
                    'R3(config-router)# network 203.0.113.0',
                    'R3(config-router)# passive-interface g0/3',
                ],
                note: 'Passive still advertises the network — it only stops hellos on that interface. Every router now learns 203.0.113.0/24 via RIP.',
            },
            {
                title: 'Share the default route',
                why: 'R3 is the only router with a way out, so it originates the default into RIP. Every router gets an R* route pointing at its next hop toward R3.',
                commands: [
                    'R3(config)# ip route 0.0.0.0 0.0.0.0 203.0.113.2',
                    'R3(config)# router rip',
                    'R3(config-router)# default-information originate',
                ],
                note: 'show ip route on R1 now shows R* 0.0.0.0/0 [120/1] via 10.0.3.2 — the gateway of last resort, learned from RIP.',
            },
            {
                title: 'EIGRP takes over the 10.x routes',
                why: 'EIGRP’s administrative distance is 90, RIP’s is 120 — so for any prefix both protocols know, EIGRP wins. The ISP network and the default stay RIP, because EIGRP was never told about them.',
                commands: [
                    'R1(config)# router eigrp 100',
                    'R1(config-router)# network 10.0.0.0',
                    'R2(config)# router eigrp 100',
                    'R2(config-router)# network 10.0.0.0',
                    'R3(config)# router eigrp 100',
                    'R3(config-router)# network 10.0.0.0',
                ],
                note: 'Check show ip route on R1: the 10.x routes are now D [90/30720] while 203.0.113.0/24 and the default are still R. The EIGRP metric here is a representative composite — the sim models one hop as 30720, not a measured bandwidth/delay calculation.',
            },
        ],
        verify: [
            {
                command: 'R1# show ip route rip (step 1)',
                output: `R        10.1.0.0/24 [120/1] via 10.0.0.2, 00:00:20, GigabitEthernet0/2
R        10.1.0.0/24 [120/1] via 10.0.3.2, 00:00:20, GigabitEthernet0/3
R        10.1.2.0/24 [120/1] via 10.0.3.2, 00:00:20, GigabitEthernet0/3`,
            },
            {
                command: 'R1# show ip rip database (step 1)',
                output: `10.1.0.0/24    [1] via 10.0.0.2, 00:00:20, GigabitEthernet0/2
10.1.0.0/24    [1] via 10.0.3.2, 00:00:20, GigabitEthernet0/3
10.1.2.0/24    [1] via 10.0.3.2, 00:00:20, GigabitEthernet0/3`,
            },
            {
                command: 'R1# show ip route (step 3)',
                output: `Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP
       D - EIGRP, EX - EIGRP external, O - OSPF, IA - OSPF inter area
       N1 - OSPF NSSA external type 1, N2 - OSPF NSSA external type 2
       E1 - OSPF external type 1, E2 - OSPF external type 2
       i - IS-IS, su - IS-IS summary, L1 - IS-IS level-1, L2 - IS-IS level-2
       ia - IS-IS inter area, * - candidate default, U - per-user static route
       o - ODR, P - periodic downloaded static route, H - NHRP, l - LISP
       a - application route
       + - replicated route, % - next hop override, p - overrides from PfR

Gateway of last resort is 10.0.3.2 to network 0.0.0.0
R*    0.0.0.0/0 [120/1] via 10.0.3.2, GigabitEthernet0/3

      10.0.0.0/8 is variably subnetted, 11 subnets, 2 masks
C        10.0.0.0/24 is directly connected, GigabitEthernet0/2
L        10.0.0.1/32 is directly connected, GigabitEthernet0/2
C        10.0.1.0/24 is directly connected, GigabitEthernet0/0
L        10.0.1.1/32 is directly connected, GigabitEthernet0/0
C        10.0.2.0/24 is directly connected, GigabitEthernet0/1
L        10.0.2.1/32 is directly connected, GigabitEthernet0/1
C        10.0.3.0/24 is directly connected, GigabitEthernet0/3
L        10.0.3.1/32 is directly connected, GigabitEthernet0/3
R        10.1.0.0/24 [120/1] via 10.0.0.2, 00:00:20, GigabitEthernet0/2
R        10.1.0.0/24 [120/1] via 10.0.3.2, 00:00:20, GigabitEthernet0/3
R        10.1.2.0/24 [120/1] via 10.0.3.2, 00:00:20, GigabitEthernet0/3
R        203.0.113.0/24 [120/1] via 10.0.3.2, 00:00:20, GigabitEthernet0/3`,
            },
            {
                command: 'R1# show ip route (step 4)',
                output: `Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP
       D - EIGRP, EX - EIGRP external, O - OSPF, IA - OSPF inter area
       N1 - OSPF NSSA external type 1, N2 - OSPF NSSA external type 2
       E1 - OSPF external type 1, E2 - OSPF external type 2
       i - IS-IS, su - IS-IS summary, L1 - IS-IS level-1, L2 - IS-IS level-2
       ia - IS-IS inter area, * - candidate default, U - per-user static route
       o - ODR, P - periodic downloaded static route, H - NHRP, l - LISP
       a - application route
       + - replicated route, % - next hop override, p - overrides from PfR

Gateway of last resort is 10.0.3.2 to network 0.0.0.0
R*    0.0.0.0/0 [120/1] via 10.0.3.2, GigabitEthernet0/3

      10.0.0.0/8 is variably subnetted, 11 subnets, 2 masks
C        10.0.0.0/24 is directly connected, GigabitEthernet0/2
L        10.0.0.1/32 is directly connected, GigabitEthernet0/2
C        10.0.1.0/24 is directly connected, GigabitEthernet0/0
L        10.0.1.1/32 is directly connected, GigabitEthernet0/0
C        10.0.2.0/24 is directly connected, GigabitEthernet0/1
L        10.0.2.1/32 is directly connected, GigabitEthernet0/1
C        10.0.3.0/24 is directly connected, GigabitEthernet0/3
L        10.0.3.1/32 is directly connected, GigabitEthernet0/3
D        10.1.0.0/24 [90/30720] via 10.0.0.2, 00:00:20, GigabitEthernet0/2
D        10.1.0.0/24 [90/30720] via 10.0.3.2, 00:00:20, GigabitEthernet0/3
D        10.1.2.0/24 [90/30720] via 10.0.3.2, 00:00:20, GigabitEthernet0/3
R        203.0.113.0/24 [120/1] via 10.0.3.2, 00:00:20, GigabitEthernet0/3`,
            },
            {
                command: 'R1# show ip eigrp neighbors (step 4)',
                output: `EIGRP-IPv4 Neighbors for AS(100)
H   Address                 Interface         Hold Uptime   SRTT   RTO  Q Seq
                                              (sec)         (ms)       Cnt Num
0   10.0.0.2                Gi0/2             11 00:00:20   21   126  0 10
1   10.0.3.2                Gi0/3             11 00:00:10   44   264  0 6`,
            },
        ],
        quiz: [
            {
                q: 'RIP is running on both routers and the link is up, but no routes are learned. What’s the first thing to check?',
                a: 'The network statements. RIP only advertises an interface — and only forms an adjacency on it — when a network statement covers that interface’s classful network. A missing or wrong statement means the interface never sends or receives updates.',
            },
            {
                q: 'R3’s G0/3 is passive, yet 203.0.113.0/24 still shows up in the other routers’ tables. Why?',
                a: 'Passive only stops hellos on that interface — it doesn’t stop the router advertising the network. R3 still announces 203.0.113.0/24 in its updates on the other interfaces; it just won’t form an adjacency with anything on G0/3 itself.',
            },
            {
                q: 'After EIGRP starts, the 10.x routes change from R to D — but 203.0.113.0/24 and the default stay R. Why don’t they change too?',
                a: 'EIGRP only learns what its network statements cover. All three routers have network 10.0.0.0 under EIGRP, but none has network 203.0.113.0 — so EIGRP never learns the ISP network or the default, and RIP keeps them. Administrative distance only picks between protocols that both know the prefix.',
            },
        ],
    },
    'device-security': {
        heading: 'Lab 12 — Device Security',
        intro: 'One router, two workstations, and a switch to manage. Lock the box down the way the pack does: a secret that beats the password, local users with AAA, SSH only — then prove each control from the PCs, including the ones that should fail.',
        topology: `  PC1 10.0.0.10 (admin) ──┐
  PC2 10.0.0.20 (untrusted) ─┤  10.0.0.0/24 ── R1 G0/0 10.0.0.1
                             └─ R1 G0/1 10.0.1.1 ── 10.0.1.0/24 ── SW2 (Vlan1 10.0.1.50) · NTP 10.0.1.100
        The pack uses Fa0/0/Fa0/1; the simulator uses G0/0/G0/1.`,
        datacenter:
            'I don’t harden routers in production — the network team owns that — but I live with the results every shift: a locked-out console during an outage, a management interface that answers Telnet when it shouldn’t, an SSH login that works from the wrong workstation. The checks are the same ones as this lab — is the secret actually the one that unlocks enable, does the VTY ACL admit only the admin host, is Telnet really off — and the same prove-it-first discipline as checking LLDP neighbors and optical levels before touching a fiber link.',
        steps: [
            {
                title: 'Enable secret + password encryption',
                why: 'The enable password is the weak form and the enable secret is the strong one. When both exist, only the secret unlocks enable — so set the password first, then the secret, then encrypt what’s stored.',
                commands: [
                    'R1(config)# enable password Flackbox2',
                    'R1(config)# enable secret Flackbox1',
                    'R1(config)# service password-encryption',
                ],
                note: 'Try enable with Flackbox2 after this step — it’s denied. Flackbox1 works. The secret always wins.',
            },
            {
                title: 'Lock the lines down',
                why: 'Idle sessions get timed out, the VTY lines get a password and an access-class that admits only the admin workstation, and a banner warns anyone connecting.',
                commands: [
                    'R1(config)# access-list 1 permit host 10.0.0.10',
                    'R1(config)# line console 0',
                    'R1(config-line)# exec-timeout 15',
                    'R1(config)# line vty 0 15',
                    'R1(config-line)# exec-timeout 15',
                    'R1(config-line)# login',
                    'R1(config-line)# password Flackbox3',
                    'R1(config-line)# access-class 1 in',
                    'R1(config)# banner login "Authorised users only"',
                ],
                note: 'login before password prints "% Login disabled on line 0, until \'password\' is set" — real IOS warns you, then accepts the command once the password is set.',
            },
            {
                title: 'Local users and AAA',
                why: 'Line passwords don’t scale and can’t tell users apart. A local username plus AAA makes the VTY lines check the local database instead.',
                commands: [
                    'R1(config)# username admin secret Flackbox4',
                    'R1(config)# line vty 0 15',
                    'R1(config-line)# login local',
                    'R1(config)# aaa new-model',
                    'R1(config)# aaa authentication login default local',
                ],
                note: 'The VTY password Flackbox3 is still in the config, but login local now takes precedence for VTY logins.',
            },
            {
                title: 'Turn on SSH',
                why: 'SSH needs three things before it answers at all: a domain name (the key gets named after it), an RSA key pair, and VTY transport set to ssh so Telnet is refused.',
                commands: [
                    'R1(config)# ip domain-name flackbox.com',
                    'R1(config)# crypto key generate rsa modulus 768',
                    'R1(config)# ip ssh version 2',
                    'R1(config)# line vty 0 15',
                    'R1(config-line)# transport input ssh',
                ],
                note: 'The key generation prints the key name (R1.flackbox.com) and a one-line [OK]. Real IOS asks interactively for the modulus and shows a longer generation transcript; this lab uses the one-line form.',
            },
            {
                title: 'Prove it from the PCs',
                why: 'Each control gets a live test. Telnet from the admin PC is closed by the remote host (SSH-only transport), SSH as admin works, and anything from PC2 is refused by ACL 1.',
                commands: [
                    'C:\\> telnet 10.0.0.1',
                    'C:\\> ssh -l admin 10.0.0.1',
                    'Username: admin',
                    'Password: Flackbox4',
                    'C:\\> telnet 10.0.0.1',
                    'C:\\> ssh -l admin 10.0.0.1',
                ],
                note: 'Run the first two on PC1 and the last two on PC2. A wrong password gives "% Access denied" and closes the connection — try it.',
            },
            {
                title: 'Console login',
                why: 'The console gets the same treatment: require a login and set its password. The next reconnect asks for it.',
                commands: [
                    'R1(config)# line console 0',
                    'R1(config-line)# login',
                    'R1(config-line)# password Flackbox5',
                ],
                note: 'Close the R1 console (exit twice) and reopen it — the Password: prompt appears, and Flackbox5 gets you in. (Console login local is not modeled on reconnect; the pack uses a plain console password.)',
            },
            {
                title: 'Time sync + the switch',
                why: 'The router syncs its clock from the NTP server on the management LAN, and SW2 gets a management address and a default gateway so it can be reached.',
                commands: [
                    'R1(config)# clock timezone PST -8',
                    'R1(config)# ntp server 10.0.1.100',
                    'SW2(config)# interface vlan 1',
                    'SW2(config-if)# ip address 10.0.1.50 255.255.255.0',
                    'SW2(config-if)# no shutdown',
                    'SW2(config)# ip default-gateway 10.0.1.1',
                ],
                note: 'show ntp status on R1 should say synchronized, stratum 2. The NTP server is on a connected network, which is what makes sync possible.',
            },
        ],
        verify: [
            {
                command: 'R1# show running-config (step 2)',
                output: `Building configuration...

Current configuration : 1234 bytes
!
version 15.0
service timestamps debug datetime msec
service timestamps log datetime msec
service password-encryption
!
hostname R1
!
ip domain-lookup
enable secret 5 $1$mERr$hx5rVt7rPNoS4wqbXKX7m0
enable password 7 0807404F0A1207180A59
banner login ^C
Authorised users only
^C
!
interface GigabitEthernet0/0
 ip address 10.0.0.1 255.255.255.0
 no shutdown
!
interface GigabitEthernet0/1
 ip address 10.0.1.1 255.255.255.0
 no shutdown
!
access-list 1 permit host 10.0.0.10
!
line con 0
 exec-timeout 15 0
line vty 0 15
 exec-timeout 15 0
 password 7 0822455D0A16
 login
 access-class 1 in
!
end`,
            },
            {
                command: 'R1# show running-config (step 4)',
                output: `Building configuration...

Current configuration : 1234 bytes
!
version 15.0
service timestamps debug datetime msec
service timestamps log datetime msec
service password-encryption
!
hostname R1
!
ip domain-lookup
ip domain-name flackbox.com
enable secret 5 $1$mERr$hx5rVt7rPNoS4wqbXKX7m0
enable password 7 0807404F0A1207180A59
aaa new-model
aaa authentication login default local
username admin secret 5 $1$mERr$hx5rVt7rPNoS4wqbXKX7m0
ip ssh version 2
banner login ^C
Authorised users only
^C
!
interface GigabitEthernet0/0
 ip address 10.0.0.1 255.255.255.0
 no shutdown
!
interface GigabitEthernet0/1
 ip address 10.0.1.1 255.255.255.0
 no shutdown
!
access-list 1 permit host 10.0.0.10
!
line con 0
 exec-timeout 15 0
line vty 0 15
 exec-timeout 15 0
 password 7 0822455D0A16
 login local
 transport input ssh
 access-class 1 in
!
end`,
            },
            {
                command: 'R1# show ip ssh (step 4)',
                output: `SSH Enabled - version 2.0
Authentication methods:publickey,keyboard-interactive,password
Authentication Publickey Algorithms:ssh-rsa
Host key algorithms:ssh-rsa
Encryption Algorithms:aes128-ctr,aes192-ctr,aes256-ctr,aes128-cbc,3des-cbc,aes192-cbc,aes256-cbc
MAC Algorithms:hmac-sha1,hmac-sha1-96
Authentication timeout: 120 secs; Authentication retries: 3
Minimum expected Diffie Hellman Module size : 1024`,
            },
            {
                command: 'R1# show users (after PC1 SSH login)',
                output: `    Line       User       Host(s)              Idle       Location

   0 con 0                idle                 00:00:00

   Interface    User               Mode         Idle     Peer Address
   1 vty 0    admin             ssh       00:00:00 10.0.0.10`,
            },
            {
                command: 'PC1: telnet 10.0.0.1 (step 5)',
                output: `Trying 10.0.0.1...
Open
[Connection to 10.0.0.1 closed by remote host]`,
            },
        ],
        quiz: [
            {
                q: 'Both an enable password and an enable secret are set. Which one unlocks enable, and why?',
                a: 'The secret. IOS checks the secret first and it always wins when both exist — the password is the older, weaker form (stored reversibly, or type 7 at best), while the secret is stored as a type-5 hash. That’s why the lab sets the password first and then the secret.',
            },
            {
                q: 'PC2 can ping R1, but telnet and SSH from PC2 are both refused. What’s blocking it?',
                a: 'The VTY access-class. ACL 1 permits only 10.0.0.10, and access-class 1 in applies it to incoming VTY sessions — so the connection is refused before any login prompt. The ping works because the ACL only guards the VTY lines, not the interfaces.',
            },
            {
                q: 'SSH from PC1 fails with "Connection refused" even though the VTY lines are configured. What’s missing?',
                a: 'The SSH server isn’t running yet. It needs a domain name and an RSA key pair — without either, crypto key generation refuses and ip ssh version 2 errors out. Check show ip ssh: if it says SSH has not been enabled, the key (or the domain name) is missing.',
            },
        ],
    },
    'device-management': {
        heading: 'Lab 13 — Device Management',
        intro: 'One router, an NTP server, a syslog/NMS host, and a TFTP server. Keep the clock honest, watch the box from the outside, and back the config up — then erase it and bring it back from the server.',
        topology: `  TFTP server 10.10.10.10 ── G0/0 10.10.10.1 [R1] G0/1 10.0.0.1 ── NMS / syslog 10.0.0.100
                                          └─ G0/2 10.0.1.1 ── NTP server 10.0.1.100
        The TFTP server is simulated: backups land in its store and restores read them back. No real network is involved.`,
        datacenter:
            'I don’t run NTP, SNMP, or syslog on the production fabric — the platform team owns those — but I read their output every shift: a clock that drifted, a trap that never arrived, a config backup that turns out to be empty when you need it. The checks are the same ones as this lab — is the server actually reachable, is the trap level what you think it is, does the backup file really exist — and the same prove-it-first discipline as checking LLDP neighbors and optical levels before touching a fiber link.',
        steps: [
            {
                title: 'Sync the clock with NTP',
                why: 'Logs are useless if the clock is wrong. Set the timezone, point at the NTP server on the management LAN, and the clock syncs — stratum 2, reference the server.',
                commands: [
                    'R1(config)# clock timezone PST -8',
                    'R1(config)# ntp server 10.0.1.100',
                ],
                note: 'show ntp status says synchronized only when the server is configured AND on a connected, up network. Before that it says unsynchronized, stratum 16, and show clock carries a * prefix.',
            },
            {
                title: 'SNMP and syslog',
                why: 'Two community strings (read-only and read-write) let the NMS poll the box, and syslog forwards events to it. Flap an interface to prove a message actually gets logged.',
                commands: [
                    'R1(config)# snmp-server community Flackbox1 ro',
                    'R1(config)# snmp-server community Flackbox2 rw',
                    'R1(config)# logging 10.0.0.100',
                    'R1(config)# logging trap debugging',
                    'R1(config)# interface g0/1',
                    'R1(config-if)# shutdown',
                    'R1(config-if)# no shutdown',
                ],
                note: 'The flap writes two %LINK-5-CHANGED messages into show logging — one down, one up. Messages are only recorded while a logging host is set, so the order matters.',
            },
            {
                title: 'Save and back up',
                why: 'Save to startup-config, then back the running config up twice: once to flash (Backup-1) and once to the TFTP server (Backup-2).',
                commands: [
                    'R1# copy running-config startup-config',
                    'R1# copy running-config flash',
                    'R1# copy running-config tftp',
                ],
                note: 'The copy commands answer their own prompts with the lab’s server (10.10.10.10) and filenames (Backup-1, Backup-2). Backup-1 is 643 bytes for this exact config — yours will match if you followed the steps exactly.',
            },
            {
                title: 'Erase and restore',
                why: 'Erase the saved config, then bring it back from the TFTP server, re-save it, and set the config register — the box is back where it was, from the backup alone.',
                commands: [
                    'R1# write erase',
                    'R1# copy tftp running-config',
                    'R1# copy running-config startup-config',
                    'R1(config)# config-register 0x2102',
                ],
                note: 'copy tftp running-config fails with "No such file" if Backup-2 was never saved — that’s the proof the restore really reads the server. The simulator does not reboot (reload is honestly not simulated), and the restore records the transfer without rolling the running config back — it keeps no history of past configs.',
            },
            {
                title: 'Verify everything',
                why: 'One pass over the show commands: the register, the flash backup, the NTP sync, and the syslog buffer should all still report the right state.',
                commands: [
                    'R1# show version',
                    'R1# show flash',
                    'R1# show ntp status',
                    'R1# show logging',
                ],
                note: 'The factory-reset, ROMMON, and password-recovery parts of the pack aren’t simulated — there’s no reload or ROMMON in this lab. Use "Reset lab" above the terminal for a factory-fresh start.',
            },
        ],
        verify: [
            {
                command: 'R1# show ntp status (step 1)',
                output: `Clock is synchronized, stratum 2, reference is 10.0.1.100
nominal freq is 250.0000 Hz, actual freq is 250.0000 Hz, precision is 2**24
ntp uptime is 11400 (1/100 of seconds), resolution is 4000
reference time is E13B3A8B.7C63EF0E (16:19:36.000 PST Mon Oct 2 2017)
clock offset is -0.5000 msec, root delay is 1.00 msec
root dispersion is 0.00 msec, peer dispersion is 0.00 msec
loopfilter state is 'CTRL' (Normal Controlled Loop), drift is -0.000000000 s/s
system poll interval is 64, last update was 5 sec ago.`,
            },
            {
                command: 'R1# show clock (step 1)',
                output: ` 16:19:36.000 PST Mon Oct 2 2017`,
            },
            {
                command: 'R1# show snmp (step 2)',
                output: `0 SNMP packets input
    0 Bad SNMP version errors
    0 Unknown community name
    0 Illegal operation for community name supplied
    0 Encoding errors
    0 Number of requested variables
    0 Number of altered variables
    0 Get-request PDUs
    0 Get-next PDUs
    0 Set-request PDUs
    0 Input queue packet drops (Maximum queue size 1000)
0 SNMP packets output
    0 Too big errors (Maximum packet size 1500)
    0 No such name errors
    0 Bad values errors
    0 General errors
    0 Response PDUs
    0 Trap PDUs

SNMP logging: disabled
SNMP agent enabled

SNMP community strings:
    Flackbox1     RO
    Flackbox2     RW`,
            },
            {
                command: 'R1# show logging (step 2)',
                output: `Syslog logging: enabled (0 messages dropped, 0 messages rate-limited, 0 flushes, 0 overruns, xml disabled, filtering disabled)

No Active Message Discriminator.



No Inactive Message Discriminator.


    Console logging: disabled
    Monitor logging: level debugging, 0 messages logged, xml disabled,
                     filtering disabled
    Buffer logging:  disabled, xml disabled,
                     filtering disabled
    Exception Logging: size (4096 bytes)
    Count and timestamp logging messages: disabled
    Persistent logging: disabled

No active filter modules.

    Trap logging: level debugging, 2 message lines logged
        Logging to 10.0.0.100 (udp port 514, audit disabled,
              link up),
              2 message lines logged,
              0 messages rate-limited,
              0 messages dropped-by-lists,
              0 messages dropped-by-filters,
              xml disabled, sequence number disabled
              filtering disabled
    Log Buffer (4096 bytes):
Oct  2 16:19:36.000: %LINK-5-CHANGED: Interface GigabitEthernet0/1, changed state to administratively down
Oct  2 16:19:36.000: %LINK-5-CHANGED: Interface GigabitEthernet0/1, changed state to up`,
            },
            {
                command: 'R1# show flash (step 3)',
                output: `-#- --length-- -----date/time------ path
  1    33591768 Oct  2 2017 16:19:36 +00:00 c2900-universalk9-mz.SPA.151-4.M4.bin
  2       28282 Oct  2 2017 16:19:36 +00:00 sigdef-category.xml
  3      227537 Oct  2 2017 16:19:36 +00:00 sigdef-default.xml
  4         643 Oct  2 2017 16:19:36 +00:00 Backup-1

234587226 bytes available (33848230 bytes used)`,
            },
            {
                command: 'R1# show version (step 5)',
                output: `Cisco IOS Software, 2900 Software (C2900-UNIVERSALK9-M), Version 15.0(1)M4, RELEASE SOFTWARE (fc1)
Technical Support: http://www.cisco.com/techsupport
Copyright (c) 1986-2010 by Cisco Systems, Inc.
Compiled Thu 28-Oct-10 22:22 by prod_rel_team

ROM: System Bootstrap, Version 15.0(1r)M16, RELEASE SOFTWARE (fc1)

R1 uptime is 2 days, 3 hours, 12 minutes
System returned to ROM by power-on
System image file is "flash:c2900-universalk9-mz.SPA.150-1.M4.bin"

License Information for this device:
License Level: ipbase   Type: Permanent
Next reload license Level: ipbase

Cisco CISCO2921/K9 (revision 1.0) with 512K/512K bytes of memory.
Processor board ID FTX1234A1BC
3 Gigabit Ethernet interfaces
1 terminal line
DRAM configuration is 64 bits wide with parity enabled.
255K bytes of non-volatile configuration memory.
250880K bytes of ATA System CompactFlash 0 (Read/Write)

Configuration register is 0x2102`,
            },
        ],
        quiz: [
            {
                q: 'show ntp status says "unsynchronized, stratum 16" even though ntp server 10.0.1.100 is configured. What’s wrong?',
                a: 'The server isn’t reachable. NTP only syncs when the server sits on a network this router is actually connected to through an up interface — a configured server on a down or unconnected network never syncs. Check the interface on that segment first.',
            },
            {
                q: 'You flap G0/1, but show logging has no new message. Why?',
                a: 'Messages are only recorded while a logging host is configured. If the flap happened before logging 10.0.0.100 was set, nothing was recorded — the order matters. Set the host first, then flap the interface.',
            },
            {
                q: 'copy tftp running-config fails with "No such file or directory". What does that prove?',
                a: 'That the restore really reads the simulated TFTP server — Backup-2 was never saved there. Run copy running-config tftp first (step 3), then the restore finds the file. It’s the same check as a real transfer failing on a missing file.',
            },
        ],
    },
    troubleshooting: {
        heading: 'Lab 14 — Troubleshooting',
        intro: 'This lab starts broken on purpose. Somebody changed four things in a working network — a host in the wrong VLAN, a trunk shut down, a native VLAN mismatch, and a gateway that was never built — and the users just know "the network is down". Your job is the structured method from the pack: define the problem, gather facts, form a hypothesis, test it, fix it, verify the fix, and document what you found. Each step below is one fault, with the symptom first and the repair second — the show commands are the gathering, the ping is the test.',
        topology: `  PC-A 10.10.10.10 ── Fa0/1 [SW1] Gi0/1 ════ G0/0 [R1] G0/0.10 10.10.10.1
  PC-B 10.10.20.10 ── Fa0/3 [SW1]  trunk   G0/0.20 10.10.20.1 (missing)
  PC-C 10.10.10.11 ── Fa0/1 [SW2] Gi0/2 ════ Gi0/2 [SW1]
        VLAN 10 Eng — 10.10.10.0/24 · VLAN 20 Sales — 10.10.20.0/24 · Native VLAN 199
        The lab starts with four faults already in the config (see the steps). Everything else is already configured.`,
        datacenter:
            'This is the job, most days. A provisioned host that can’t reach its gateway, a link that went quiet after a change, a path that works for one VLAN and not another — the first move is always the same: narrow it down with a show command before touching anything. I do the same in the data center — LLDP neighbor first, optics second, routing table third — because a fix applied to the wrong layer is just a second fault. The method here is the one from the pack (define the problem, gather facts, hypothesize, test, fix, verify, document), and the DNS story in the pack is the same shape: a shut interface on R2, the wrong name-server on R3, and a DNS service that was never turned on — three small faults, one "DNS is down".',
        steps: [
            {
                title: 'Fault 1 — PC-A is in the wrong VLAN',
                why: 'Define the problem: PC-A cannot reach anything — not its gateway, not PC-C in the same subnet. Gather facts: "show vlan brief" on SW1 shows Fa0/1 in VLAN 20, but PC-A is a VLAN 10 host. Hypothesis: the access port is in the wrong VLAN, so PC-A’s frames are tagged into Sales instead of Eng. Test it by fixing the port and pinging PC-C — same subnet, same VLAN, no router involved.',
                commands: [
                    'SW1(config)# interface fa0/1',
                    'SW1(config-if)# switchport mode access',
                    'SW1(config-if)# switchport access vlan 10',
                ],
                note: 'After this step PC-A can reach PC-C, but still not its gateway — that split tells you the next fault is past the switch, not on PC-A’s port.',
            },
            {
                title: 'Fault 2 — the trunk to the router is shut down',
                why: 'Define the problem: PC-A reaches PC-C (same VLAN, across the SW1–SW2 trunk) but not its gateway. Gather facts: "show interfaces status" on SW1 shows Gi0/1 disabled — the trunk to R1 is administratively down. Hypothesis: nothing can reach the router at all. Fix it with one command, then test with a ping to the gateway.',
                commands: [
                    'SW1(config)# interface gi0/1',
                    'SW1(config-if)# no shutdown',
                ],
                note: '"show interfaces trunk" lists Gi0/1 even while it is shut down — it shows the configuration, not the state. "show interfaces status" is the command that shows disabled. Trust the status, not the trunk list.',
            },
            {
                title: 'Fault 3 — native VLAN mismatch on the SW1–SW2 trunk',
                why: 'Define the problem: nothing is failing — and that is the fault. Gather facts: "show interfaces trunk" on SW1 says Gi0/2 native VLAN 199; the same command on SW2 says Gi0/2 native VLAN 1. Hypothesis: the two ends disagree, so untagged frames leak into the wrong VLAN. Tagged traffic still flows, so no ping ever catches this — the show output on both ends is the only proof, and the fix is to make SW2 agree with SW1.',
                commands: [
                    'SW2(config)# interface gi0/2',
                    'SW2(config-if)# switchport trunk native vlan 199',
                ],
                note: 'On a real switch CDP would also report the mismatch. Fixing it here changes no ping — that is the lesson: some faults are silent until you compare both ends.',
            },
            {
                title: 'Fault 4 — the VLAN 20 gateway was never built',
                why: 'Define the problem: PC-A reaches its own gateway (10.10.10.1) but not PC-B (10.10.20.10). Gather facts: "show ip interface brief" on R1 lists G0/0.10 and no G0/0.20 at all — the VLAN 20 subinterface does not exist. Hypothesis: there is no gateway for VLAN 20, so inter-VLAN routing has nowhere to go. Fix it by building the subinterface: encapsulation first, then the address — a subinterface without encapsulation stays down.',
                commands: [
                    'R1(config)# interface g0/0.20',
                    'R1(config-subif)# encapsulation dot1Q 20',
                    'R1(config-subif)# ip address 10.10.20.1 255.255.255.0',
                ],
                note: 'PC-B’s gateway (10.10.20.1) only answers once the encapsulation and the address are both set. If you set the address first, the subinterface stays down until the encapsulation lands.',
            },
            {
                title: 'Verify end to end — and document it',
                why: 'Verify: three pings from PC-A, each testing a different piece. The gateway ping tests the trunk and the subinterface. The PC-B ping tests inter-VLAN routing through R1. The PC-C ping tests the same-VLAN path across the SW1–SW2 trunk. All three reply only when every fault is fixed. Document: four faults, four one-line fixes — wrong VLAN on Fa0/1, shut trunk Gi0/1, native mismatch on Gi0/2, missing G0/0.20.',
                commands: [
                    'C:\\> ping 10.10.10.1',
                    'C:\\> ping 10.10.20.10',
                    'C:\\> ping 10.10.10.11',
                ],
                note: 'Run these from PC-A. If one fails, the step it tests is the one to re-open — the pings are named by the fault they prove.',
            },
        ],
        verify: [
            {
                command: 'SW1# show vlan brief',
                output: `VLAN Name                             Status    Ports
---- -------------------------------- --------- -------------------------------
1    default                          active    Fa0/2, Fa0/4
10   Eng                              active    Fa0/1
20   Sales                            active    Fa0/3
199  Native                           active
1002 fddi-default                     act/unsup
1003 token-ring-default               act/unsup`,
            },
            {
                command: 'SW1# show interfaces trunk',
                output: `Port        Mode             Encapsulation  Status        Native vlan
Gi0/1       on               802.1q         trunking      199
Gi0/2       on               802.1q         trunking      199

Port        Vlans allowed on trunk
Gi0/1       10,20
Gi0/2       10

Port        Vlans allowed and active in management domain
Gi0/1       10,20
Gi0/2       10`,
            },
            {
                command: 'SW2# show interfaces trunk',
                output: `Port        Mode             Encapsulation  Status        Native vlan
Gi0/2       on               802.1q         trunking      199

Port        Vlans allowed on trunk
Gi0/2       10

Port        Vlans allowed and active in management domain
Gi0/2       10`,
            },
            {
                command: 'R1# show ip interface brief',
                output: `Interface              IP-Address      OK? Method Status                Protocol
GigabitEthernet0/0     unassigned      YES unset  up                     up
GigabitEthernet0/0.10  10.10.10.1      YES manual up                     up
GigabitEthernet0/0.20  10.10.20.1      YES manual up                     up`,
            },
            {
                command: 'PC-A: ping 10.10.20.10 (final)',
                output: `Pinging 10.10.20.10 with 32 bytes of data:
Reply from 10.10.20.10: bytes=32 time<1ms TTL=128
Reply from 10.10.20.10: bytes=32 time<1ms TTL=128
Reply from 10.10.20.10: bytes=32 time<1ms TTL=128
Reply from 10.10.20.10: bytes=32 time<1ms TTL=128

Ping statistics for 10.10.20.10:
    Packets: Sent = 4, Received = 4, Lost = 0 (0% loss),
Approximate round trip times in milli-seconds:
    Minimum = 0ms, Maximum = 0ms, Average = 0ms`,
            },
        ],
        quiz: [
            {
                q: 'PC-A can ping PC-C but not its gateway. Where is the fault — and why does that split prove it?',
                a: 'Past the switch, on the path to the router. PC-C is reachable over the SW1–SW2 trunk, so PC-A’s own port, its VLAN, and the inter-switch trunk are all fine. The gateway is the first thing that needs the trunk to R1 — so that trunk, or the router itself, is where you look next.',
            },
            {
                q: 'The native VLANs mismatch, but every ping still works. Is it actually a fault?',
                a: 'Yes — a silent one. Tagged traffic is unaffected, so no ping fails, but untagged frames leak into the wrong VLAN on the other end, and CDP flags the mismatch. It is the kind of fault you only find by comparing "show interfaces trunk" on both ends, which is why the method says gather facts before you fix.',
            },
            {
                q: 'What is the order of the troubleshooting method, and which step do most people skip?',
                a: 'Define the problem, gather facts, form a hypothesis, test it, fix it, verify the fix, document what you found. Most people skip the hypothesis — they start changing config before they can say what they think is wrong, which is how one fault becomes two. If you cannot state the hypothesis, you have not gathered enough facts yet.',
            },
        ],
    },
    wireless: {
        heading: 'Lab 15 — Wireless',
        intro: 'A new wireless controller, two access points fresh out of the box, and two WLANs to build: Corporate for staff on 802.1X with RADIUS, Guest for visitors on WPA2-PSK. The pack configures the controller through its web GUI — this lab uses the AireOS CLI equivalents of those same clicks, and the mapping is written out in each step. What the simulator does not model, plainly: the DNS A-record for cisco-capwap-controller and the nslookup test (server-side, done on the DNS server’s GUI), the HTTPS GUI login itself, the WLC’s day0 DHCP scope for the APs, and the save-and-reopen step at the end (a Packet Tracer workaround, not a real task). AP join is modeled as the condition the lab can actually show: the AP’s switch port is an up access port in VLAN 10 with PortFast, so the AP can reach the controller — that is what "show ap summary" proves.',
        topology: `  Corporate laptop ─┐
  Guest laptop ─────┤  Wi-Fi — Corporate (802.1X) · Guest (WPA2-PSK)
  AP1 ── Fa0/1 [SW1] Gi0/1 ════ WLC 192.168.10.11 (management, untagged)
  AP2 ── Fa0/2 [SW1]  trunk    RADIUS / DNS server 192.168.11.10
        VLAN 10 Management 192.168.10.0/24 · VLAN 22 Corporate 192.168.22.0/24
        VLAN 23 Guest 192.168.23.0/24 · VLAN 11 Server · VLAN 21 Admin (already there)
        The pack uses Gi1/0/3–5 on a multilayer switch; the simulator uses Fa0/1–2 and Gi0/1.`,
        datacenter:
            'I don’t run the wireless controller in the data center — the network team owns that — but I live with the same failure modes every shift: a device that never joins because its switch port is in the wrong VLAN, a client that can see the SSID but can’t authenticate, an SSID that exists but nobody can see because it was never enabled. The checks are the same ones as this lab — is the port right, is the WLAN enabled, does the security match, did the client actually get an address — and the same prove-it-first discipline as checking LLDP neighbors and optical levels before touching a fiber link.',
        steps: [
            {
                title: 'Build the VLANs and gateways on the switch',
                why: 'The wireless infrastructure needs its own management VLAN, and each WLAN needs a VLAN with a gateway. VLANs 11 (Server) and 21 (Admin) are already there with their SVIs — build 10, 22, and 23 the same way: create the VLAN, name it, give it an SVI gateway, and bring the SVI up.',
                commands: [
                    'SW1(config)# vlan 10',
                    'SW1(config-vlan)# name Management',
                    'SW1(config-vlan)# vlan 22',
                    'SW1(config-vlan)# name Corporate',
                    'SW1(config-vlan)# vlan 23',
                    'SW1(config-vlan)# name Guest',
                    'SW1(config)# interface vlan 10',
                    'SW1(config-if)# ip address 192.168.10.1 255.255.255.0',
                    'SW1(config-if)# no shutdown',
                    'SW1(config)# interface vlan 22',
                    'SW1(config-if)# ip address 192.168.22.1 255.255.255.0',
                    'SW1(config-if)# no shutdown',
                    'SW1(config)# interface vlan 23',
                    'SW1(config-if)# ip address 192.168.23.1 255.255.255.0',
                    'SW1(config-if)# no shutdown',
                ],
                note: 'The pack’s steps 3–4 (DNS A-record for cisco-capwap-controller and nslookup) happen on the DNS server, not on the switch — they are not modeled here. The APs find the controller through their switch ports, which is the next step.',
            },
            {
                title: 'Trunk the WLC and AP ports — and watch the APs join',
                why: 'The WLC uplink carries the management VLAN and both WLAN VLANs, native VLAN 10, with PortFast — the pack uses "spanning-tree portfast trunk" here, and the simulator accepts the plain "spanning-tree portfast" form with a warning that it only takes effect on a non-trunk port (the portfast flag is still recorded, which is what the AP-join check reads). The AP ports are access ports in VLAN 10 with PortFast: CAPWAP traffic from the AP rides inside the tunnel to the controller, so the port itself only needs the management VLAN.',
                commands: [
                    'SW1(config)# interface gi0/1',
                    'SW1(config-if)# switchport mode trunk',
                    'SW1(config-if)# switchport trunk allowed vlan 10,22,23',
                    'SW1(config-if)# switchport trunk native vlan 10',
                    'SW1(config-if)# spanning-tree portfast',
                    'SW1(config)# interface range fa0/1 - 2',
                    'SW1(config-if-range)# switchport mode access',
                    'SW1(config-if-range)# switchport access vlan 10',
                    'SW1(config-if-range)# spanning-tree portfast',
                ],
                note: 'Check "(WLC) > show ap summary" after this step — both APs show Registered. Before this step it shows zero APs: an AP that never joins does not appear at all, on real hardware or here.',
            },
            {
                title: 'RADIUS, interfaces, and DHCP scopes on the WLC',
                why: 'Three pieces of controller config, all CLI equivalents of GUI clicks. The RADIUS server is the one the Corporate WLAN will authenticate against (the controller is already a client on it, shared secret Flackbox1). Each dynamic interface is the WLAN’s VLAN with an address and a gateway, and the DHCP server for both is the controller’s management address. Each DHCP scope is the range the pack gives wireless clients, with the DNS server at 192.168.11.10.',
                commands: [
                    '(WLC) > config radius auth add 1 192.168.11.10 1812 Flackbox1',
                    '(WLC) > config interface create Corporate 22',
                    '(WLC) > config interface address dynamic-interface Corporate 192.168.22.11 255.255.255.0 192.168.22.1',
                    '(WLC) > config interface dhcp dynamic-interface Corporate 192.168.10.11',
                    '(WLC) > config interface create Guest 23',
                    '(WLC) > config interface address dynamic-interface Guest 192.168.23.11 255.255.255.0 192.168.23.1',
                    '(WLC) > config interface dhcp dynamic-interface Guest 192.168.10.11',
                    '(WLC) > config dhcp scope create Corporate 192.168.22.101 192.168.22.254 192.168.11.10',
                    '(WLC) > config dhcp scope create Guest 192.168.23.101 192.168.23.254 192.168.11.10',
                ],
                note: 'The "config dhcp scope create" form is the simulator’s CLI equivalent of the pack’s GUI path (Controller > Internal DHCP Server > DHCP Scope). The interface and RADIUS forms are real AireOS commands. The management interface (192.168.10.11) was preconfigured — the colleague’s initial setup.',
            },
            {
                title: 'Create the Corporate WLAN (802.1X)',
                why: 'WLAN 1, profile and SSID both "Corporate". Map it to the Corporate interface, turn on WPA2 with AES, set the key management to 802.1X, point it at RADIUS server 1 — and only then enable it. A new WLAN is created disabled, and a disabled WLAN is invisible: enabling it before the interface and security are set is refused, which is the controller telling you the order matters.',
                commands: [
                    '(WLC) > config wlan create 1 Corporate Corporate',
                    '(WLC) > config wlan interface 1 Corporate',
                    '(WLC) > config wlan security wpa wpa2 ciphers aes enable 1',
                    '(WLC) > config wlan security wpa akm 802.1x enable 1',
                    '(WLC) > config wlan radius_server auth add 1 1',
                    '(WLC) > config wlan enable 1',
                ],
                note: 'The RADIUS user for this WLAN is Flackbox / Flackbox2 (configured on the RADIUS server in the pack). The laptop will present those credentials in the next step.',
            },
            {
                title: 'Create the Guest WLAN (WPA2-PSK)',
                why: 'WLAN 2, profile and SSID both "Guest". Same pattern, different security: WPA2 with AES, PSK instead of 802.1X, and the pre-shared key Flackbox3 — a key of 8 to 63 characters, which the controller enforces. No RADIUS server for this one: guests authenticate with the key alone.',
                commands: [
                    '(WLC) > config wlan create 2 Guest Guest',
                    '(WLC) > config wlan interface 2 Guest',
                    '(WLC) > config wlan security wpa wpa2 ciphers aes enable 2',
                    '(WLC) > config wlan security wpa akm psk enable 2',
                    '(WLC) > config wlan security wpa akm psk set-key ascii Flackbox3 2',
                    '(WLC) > config wlan enable 2',
                ],
                note: 'Check "(WLC) > show wlan summary" — both WLANs Enabled, each on its own interface, with the right security. If a WLAN shows Disabled, the laptops will never see it.',
            },
            {
                title: 'Join the laptops and prove it',
                why: 'The Corporate laptop authenticates with the RADIUS user; the Guest laptop with the pre-shared key. Each gets the first free address in its scope (.101) with the right gateway and DNS. Then the proof from the pack: ping the Corporate laptop from the Guest laptop — across WLANs, across VLANs, through the switch.',
                commands: [
                    'C:\\> wifi',
                    'C:\\> wifi connect Corporate Flackbox Flackbox2',
                    'C:\\> wifi connect Guest Flackbox3',
                    'C:\\> ping 192.168.22.101',
                ],
                note: 'Run "wifi" on either laptop first — it lists only enabled WLANs with a joined AP. Run the first connect on the Corporate laptop and the second on the Guest laptop; run the ping from the Guest laptop. A wrong key or password fails the association with a plain reason, and the laptop keeps no address.',
            },
        ],
        verify: [
            {
                command: 'SW1# show vlan brief',
                output: `VLAN Name                             Status    Ports
---- -------------------------------- --------- -------------------------------
1    default                          active    Fa0/3, Fa0/4, Gi0/2
10   Management                       active    Fa0/1, Fa0/2
11   Server                           active
21   Admin                            active
22   Corporate                        active
23   Guest                            active
1002 fddi-default                     act/unsup
1003 token-ring-default               act/unsup`,
            },
            {
                command: '(WLC) > show ap summary',
                output: `Number of APs.................................... 2

AP Name             Slots  AP Model              Ethernet MAC       Location          Country     IP Address       State
------------------  -----  --------------------  -----------------  ----------------  ----------  ---------------  --------------
AP1                 2      AIR-CAP1702I-A-K9     00:01:42:aa:00:0a  default location  US          192.168.10.101   Registered
AP2                 2      AIR-CAP1702I-A-K9     00:01:42:aa:00:0b  default location  US          192.168.10.102   Registered`,
            },
            {
                command: '(WLC) > show wlan summary',
                output: `Number of WLANs.................................. 2

WLAN ID  WLAN Profile Name / SSID               Status    Interface Name        Security
-------  -------------------------------------  --------  --------------------  ------------
1        Corporate / Corporate                 Enabled   Corporate             WPA2-802.1X
2        Guest / Guest                         Enabled   Guest                 WPA2-PSK`,
            },
            {
                command: '(WLC) > show client summary',
                output: `Number of Clients............................... 2

MAC Address        AP Name  WLAN ID  WLAN Profile  SSID       IP Address       VLAN  State
-----------------  -------  -------  ------------  ---------  ---------------  ----  ----------
00-01-42-AA-10-10  AP1      1        Corporate    Corporate  192.168.22.101   22    Associated
00-01-42-AA-10-20  AP1      2        Guest        Guest      192.168.23.101   23    Associated`,
            },
            {
                command: 'Guest laptop: ping 192.168.22.101 (final)',
                output: `Pinging 192.168.22.101 with 32 bytes of data:
Reply from 192.168.22.101: bytes=32 time<1ms TTL=127
Reply from 192.168.22.101: bytes=32 time<1ms TTL=127
Reply from 192.168.22.101: bytes=32 time<1ms TTL=127
Reply from 192.168.22.101: bytes=32 time<1ms TTL=127

Ping statistics for 192.168.22.101:
    Packets: Sent = 4, Received = 4, Lost = 0 (0% loss),
Approximate round trip times in milli-seconds:
    Minimum = 0ms, Maximum = 0ms, Average = 0ms`,
            },
        ],
        quiz: [
            {
                q: 'A laptop can see the Guest SSID but the Corporate SSID is missing from the list. The WLAN exists. What is the most likely cause?',
                a: 'The Corporate WLAN is created but not enabled. A disabled WLAN is invisible to clients — the controller will not broadcast it. Check "show wlan summary": if it says Disabled, enable it. (The other classic cause is no joined AP, but then Guest would be missing too.)',
            },
            {
                q: 'Both APs are cabled to the switch, but "show ap summary" shows zero APs. What do you check first?',
                a: 'The switch ports the APs hang off: they must be access ports in the management VLAN (10) with PortFast, up. An AP in the wrong VLAN, on a shut port, or without PortFast never reaches the controller to join — and an AP that never joins does not appear in the summary at all.',
            },
            {
                q: 'Why does the Corporate WLAN use 802.1X with RADIUS while the Guest WLAN uses a pre-shared key?',
                a: 'Staff get per-user authentication: each user has their own RADIUS credentials, which can be changed or revoked one at a time. Guests get a single shared key because there is no per-user account to check — simpler, but the key is the same for everyone, so it has to be rotated when it leaks. Different trust, different mechanism.',
            },
        ],
    },
    automation: {
        heading: 'Lab 16 — Automation & AI Ops',
        intro: 'A concept lab for the CCNA v2.0 automation and AI-operations domain — not a real automation tool. There is no Ansible, no RESTCONF, no AI behind the workstation’s "cfg" command: it is a small script applier that feeds a config snippet through the same simulated switch and router engines as the other labs, prints the exact diff of what changed, and then checks the live device state for what the snippet broke. The point is the workflow, and it is the same one that applies to a config a person wrote, a template rendered, or a model generated: read the snippet, apply it, read the diff, verify against the real state — and never trust the snippet’s own description of what it does. Two of the four snippets are wrong on purpose.',
        topology: `  Workstation 192.168.99.10 — runs "cfg" (the simulated applier)
        │  applies snippets to
  SW1 ─── Gi0/1 trunk ─── SW2          (bare switches, nothing configured)
  R1 ─── G0/1 10.0.0.0/24 ─── R2       (pre-addressed, OSPF not configured)
  R1 Lo0 1.1.1.1 · G0/0 192.168.1.0/24
  R2 Lo0 2.2.2.2 · G0/0 192.168.2.0/24`,
        datacenter:
            'I don’t run automation in production at Oracle — change control there is deliberate, and the switches I touch get their config from people who own it. But the discipline this lab teaches is the one I use every shift: before I trust a change, I check what it actually did. A generated snippet that "fixes" a native VLAN, a template with one digit wrong in a network statement, a change that looks right in the diff and breaks the trunk — I have seen the human-written versions of all three. The habit is the same whether the config came from a person, a template, or a model: apply it, read the diff, then verify against the device, not against the description.',
        steps: [
            {
                title: 'Read the baseline snippet, then apply it',
                why: 'The baseline builds VLANs 10 Sales, 20 Engineering, and 99 Management, plus a Gi0/1 trunk carrying all three with native VLAN 99, on both switches. Read it first with "cfg show baseline" — the first rule of generated config is to read what you are about to apply — then apply it and read the diff: every VLAN and the trunk change, on both switches.',
                commands: [
                    'C:\\> cfg scripts',
                    'C:\\> cfg show baseline',
                    'C:\\> cfg apply baseline',
                ],
                note: 'The diff is computed from the real before-and-after state, not printed from the snippet: a line only appears if the device actually changed. Apply the baseline again right now and it reports "No changes" — an idempotent apply, which is what you want a repeatable config to be.',
            },
            {
                title: 'Verify the baseline — with the real show commands',
                why: '"cfg verify" checks the live state: native VLANs agree on both ends of the trunk, allowed lists agree, and every OSPF network statement matches a real interface. It passes. Then confirm it the way you would on a real switch: "show vlan brief" and "show interfaces trunk" on SW1.',
                commands: [
                    'C:\\> cfg verify',
                    'SW1# show vlan brief',
                    'SW1# show interfaces trunk',
                ],
                note: 'The verify step only counts once the baseline is in place and clean — it is a milestone, not a live-state check, so it stays done even after the next step breaks the trunk on purpose.',
            },
            {
                title: 'Apply the bad snippet — and catch it',
                why: 'A generated "fix" for a native-VLAN mismatch that does not exist: it sets SW1 Gi0/1 native to VLAN 1. The applier does exactly what the snippet says — it has no opinion about whether the snippet is right. "cfg verify" is what catches it: SW1 native 1 against SW2 native 99.',
                commands: [
                    'C:\\> cfg apply fix-native',
                    'C:\\> cfg verify',
                ],
                note: 'Notice what the diff does and does not tell you: it shows the native VLAN changing from 99 to 1, which is accurate — and completely silent about whether that change is a fix or a break. The diff describes the change; only verification judges it.',
            },
            {
                title: 'Repair by re-applying the known-good baseline',
                why: 'The repair for a bad generated config is the known-good snippet, re-applied — not another generated fix layered on top of the first one. The diff shows the native VLAN going back to 99, and "cfg verify" passes again.',
                commands: [
                    'C:\\> cfg apply baseline',
                    'C:\\> cfg verify',
                ],
                note: 'This time the diff is short: only the native VLAN line changes, because everything else already matches. A good diff after a repair is a small one.',
            },
            {
                title: 'Fix the typo’d OSPF snippet',
                why: 'The OSPF starter brings up process 1 on R1 and R2, router-id from each loopback, the shared 10.0.0.0 link and each LAN in area 0 — except R1 advertises 192.168.9.0, a network that does not exist. One digit off, and the snippet’s own description says nothing about it. "cfg verify" flags the statement because it matches no interface on R1. The corrected snippet removes the wrong line and adds 192.168.1.0; the diff shows both. Then the real proof: "show ip ospf neighbor" on R1 — the adjacency formed because the 10.0.0.0 statement was right all along, and "show ip route" shows R2’s LAN learned over OSPF.',
                commands: [
                    'C:\\> cfg apply ospf-starter-typo',
                    'C:\\> cfg verify',
                    'C:\\> cfg apply ospf-starter',
                    'C:\\> cfg verify',
                    'R1# show ip ospf neighbor',
                ],
                note: 'The typo never broke the adjacency — 10.0.0.0 was correct, so the neighbors still formed. That is exactly why a typo like this is dangerous: the thing you would notice (no adjacency) never happens, and the thing that is wrong (the LAN never advertised) only shows up in the route table or in verification.',
            },
        ],
        verify: [
            {
                command: 'Workstation: cfg apply baseline (first apply)',
                output: `Applying baseline (VLAN + trunk baseline (good))...
Diff:
SW1:
  - Gi0/1 mode dynamic-auto allowed all native 1 no shutdown
  + vlan 10 Sales
  + vlan 20 Engineering
  + vlan 99 Management
  + Gi0/1 mode trunk allowed 10,20,99 native 99 no shutdown
SW2:
  - Gi0/1 mode dynamic-auto allowed all native 1 no shutdown
  + vlan 10 Sales
  + vlan 20 Engineering
  + vlan 99 Management
  + Gi0/1 mode trunk allowed 10,20,99 native 99 no shutdown`,
            },
            {
                command: 'SW1# show vlan brief',
                output: `VLAN Name                             Status    Ports
---- -------------------------------- --------- -------------------------------
1    default                          active    Fa0/1, Fa0/2, Fa0/3, Fa0/4, Gi0/2
10   Sales                            active
20   Engineering                      active
99   Management                       active
1002 fddi-default                     act/unsup
1003 token-ring-default               act/unsup`,
            },
            {
                command: 'SW1# show interfaces trunk',
                output: `Port        Mode             Encapsulation  Status        Native vlan
Gi0/1       on               802.1q         trunking      99

Port        Vlans allowed on trunk
Gi0/1       10,20,99

Port        Vlans allowed and active in management domain
Gi0/1       10,20,99`,
            },
            {
                command: 'Workstation: cfg apply ospf-starter (the correction)',
                output: `Applying ospf-starter (OSPF starter, corrected (good))...
Diff:
R1:
  -  network 192.168.9.0 0.0.0.255 area 0
  +  network 192.168.1.0 0.0.0.255 area 0`,
            },
            {
                command: 'R1# show ip ospf neighbor',
                output: `Neighbor ID     Pri   State           Dead Time   Address         Interface
2.2.2.2         1     FULL/DR         00:00:38    10.0.0.2      GigabitEthernet0/1`,
            },
        ],
        quiz: [
            {
                q: 'The diff after "cfg apply fix-native" accurately shows the native VLAN changing from 99 to 1. Why isn’t the diff enough to trust the snippet?',
                a: 'A diff describes what changed, not whether the change is correct. The snippet did exactly what it said — changed the native VLAN — and the diff reported it faithfully. Only verification against the live state (both ends of the trunk agreeing) can say the change was wrong. A clean diff and a broken network are perfectly compatible.',
            },
            {
                q: 'The typo’d OSPF snippet still formed an adjacency — "show ip ospf neighbor" looked fine. Why is that the dangerous kind of bug?',
                a: 'Because the check you would run first (the adjacency) passes. The 10.0.0.0 statement was correct, so the neighbors formed; only the LAN statement was wrong, so 192.168.1.0 was never advertised and R2 never learned it. Silent, partial failures are the ones that ship — which is why verification has to check every statement, not just the headline result.',
            },
            {
                q: 'Re-applying the baseline reports "No changes". Why is that a property you want in generated config?',
                a: 'It means the apply is idempotent: running the same snippet twice produces the same state, not a second copy of the change. If a re-apply reported changes, the snippet would be drifting the config every time it ran — and you could never tell a real change from a repeat. Idempotency is what makes a snippet safe to re-run after a failure.',
            },
        ],
    },
    'router-switch-basics': {
        heading: 'Lab 17 — Router and Switch Basics',
        intro: 'Two routers and a switch on one /24, starting from factory defaults. The fundamentals every other lab assumes: name the devices, address the interfaces, give the switch a gateway — then learn what CDP, speed, and duplex actually do by breaking them on purpose.',
        topology: `  10.10.10.0/24
R1 Fa0/0 ── 10.10.10.1 ── Fa0/1 [SW1] Fa0/2 ── 10.10.10.2 ── R2 Fa0/0
                           Vlan1 10.10.10.10`,
        datacenter:
            'This is the device-level work underneath everything else in the data center. Before I touch a link I confirm what is on the other end — LLDP is the habit in the data center, CDP is the same idea on Cisco gear — and I check the optics and the negotiated speed and duplex before I blame the config. A duplex mismatch is the classic "the link is up but nothing works" fault, and the first thing I check when a replacement optic or a moved cable does not come up is whether the two ends agree. Same discipline at any scale: verify the neighbor, verify the link, then change something — never the other way round.',
        steps: [
            {
                title: 'Name the devices',
                why: 'Factory defaults are all called Router and Switch. Name them first, so every prompt tells you where you are.',
                commands: [
                    'R1(config)# hostname R1',
                    'R2(config)# hostname R2',
                    'SW1(config)# hostname SW1',
                ],
                note: 'Each device starts at the default hostname — this step is what makes the rest of the lab readable.',
            },
            {
                title: 'Address the interfaces',
                why: 'Nothing talks until the interfaces have addresses and are up. The routers get .1 and .2; the switch gets .10 on Vlan1.',
                commands: [
                    'R1(config)# interface fa0/0',
                    'R1(config-if)# ip address 10.10.10.1 255.255.255.0',
                    'R1(config-if)# no shutdown',
                    'R2(config)# interface fa0/0',
                    'R2(config-if)# ip address 10.10.10.2 255.255.255.0',
                    'R2(config-if)# no shutdown',
                    'SW1(config)# interface vlan 1',
                    'SW1(config-if)# ip address 10.10.10.10 255.255.255.0',
                    'SW1(config-if)# no shutdown',
                ],
            },
            {
                title: 'Set the default gateway and prove it',
                why: 'A switch needs a gateway to reach anything off its own subnet. The ping proves the gateway actually answers — a configured gateway that never replies is just a line in the config.',
                commands: [
                    'SW1(config)# ip default-gateway 10.10.10.2',
                    'SW1# ping 10.10.10.2',
                ],
                note: 'Expect 5/5 replies, min/avg/max 1/2/8 ms.',
            },
            {
                title: 'Describe the links',
                why: 'Descriptions are the documentation that lives on the device. When you are staring at a port at 2 a.m., "Link to R1" beats guessing.',
                commands: [
                    'R1(config-if)# description Link to SW1',
                    'R2(config-if)# description Link to SW1',
                    'SW1(config-if)# description Link to R1',
                    'SW1(config-if)# description Link to R2',
                ],
                note: 'One description per interface — R1 and R2 Fa0/0 both point at SW1, SW1 Fa0/1 points at R1, Fa0/2 at R2.',
            },
            {
                title: 'Set speed and duplex manually',
                why: 'Auto-negotiation is the default. Setting speed and duplex by hand is how you prove the two ends agree — and how you create a mismatch on purpose later in this lab.',
                commands: [
                    'SW1(config-if)# speed 100',
                    'SW1(config-if)# duplex full',
                    'R2(config-if)# speed 100',
                    'R2(config-if)# duplex full',
                ],
                note: 'On SW1 this is Fa0/2, the link to R2. R1 and SW1 Fa0/1 stay on auto-negotiation.',
            },
            {
                title: 'Check CDP, then disable it',
                why: 'CDP tells you what is on the other end of the wire. Disabling it per-interface (no cdp enable) is different from disabling it globally (no cdp run) — and no cdp run followed by cdp run flushes the table, which is how you prove the neighbor is really gone.',
                commands: [
                    'SW1# show cdp neighbors',
                    'SW1(config)# interface fa0/1',
                    'SW1(config-if)# no cdp enable',
                    'R1(config)# no cdp run',
                    'R1(config)# cdp run',
                    'R1# show cdp neighbors',
                ],
                note: 'After the flush, R1 sees no neighbors at all — but SW1 still sees R2 on Fa0/2, because only Fa0/1 was disabled.',
            },
            {
                title: 'Shut an interface',
                why: 'Shutdown is the safe way to take a link out of service — it is explicit, reversible, and shows up in every show command.',
                commands: ['SW1(config)# interface fa0/2', 'SW1(config-if)# shutdown'],
            },
            {
                title: 'Bring it back up',
                why: 'no shutdown restores the link, and the manual speed and duplex you set in step 5 are still there — shutdown does not erase config.',
                commands: [
                    'SW1(config-if)# no shutdown',
                    'SW1# show interfaces status',
                ],
            },
            {
                title: 'Create a duplex mismatch',
                why: 'Half against full is the classic silent failure. The link goes down on both ends — but each end reports it differently, which is the diagnostic clue.',
                commands: [
                    'SW1(config)# interface fa0/2',
                    'SW1(config-if)# duplex half',
                    'SW1# show interfaces status',
                    'R2# show ip interface brief',
                ],
                note: 'SW1 reports Fa0/2 down/down; R2 reports Fa0/0 up/down. Same dead link, two different readings — the router side keeps its status up because the interface itself is fine.',
            },
            {
                title: 'Fix the duplex',
                why: 'Set it back to full and the link comes up. The fix is one word; finding it is the skill.',
                commands: ['SW1(config-if)# duplex full', 'SW1# show interfaces status'],
            },
            {
                title: 'Create a speed mismatch',
                why: '10 against 100 is the same lesson at a different layer. The pack ends with the interface down — a demonstration, not a fault to fix.',
                commands: [
                    'SW1(config-if)# speed 10',
                    'SW1# show ip interface brief',
                    'R2# show ip interface brief',
                ],
                note: 'SW1 Fa0/2 reads down/down again; R2 Fa0/0 reads up/down again. Leave it down — that is where the pack ends.',
            },
        ],
        verify: [
            {
                command: 'SW1# show cdp neighbors',
                output: `Capability Codes: R - Router, T - Trans Bridge, B - Source Route Bridge
                  S - Switch, H - Host, I - IGMP, r - Repeater, P - Phone,
                  D - Remote, C - CVTA, M - Two-port Mac Relay

Device ID        Local Intrfce     Holdtme    Capability  Platform  Port ID
R2               Fas 0/2           148        R           C2800     Fas 0/0`,
            },
            {
                command: 'R1# show cdp neighbors',
                output: `Capability Codes: R - Router, T - Trans Bridge, B - Source Route Bridge
                  S - Switch, H - Host, I - IGMP, r - Repeater, P - Phone,
                  D - Remote, C - CVTA, M - Two-port Mac Relay

Device ID        Local Intrfce     Holdtme    Capability  Platform  Port ID`,
            },
            {
                command: 'SW1# show interfaces status',
                output: `Port      Name               Status       Vlan       Duplex   Speed  Type
Fa0/1     Link to R1         connected    1          a-full   a-100  10/100BaseTX
Fa0/2     Link to R2         notconnect   1          half     100    10/100BaseTX
Fa0/3                        connected    1          a-full   a-100  10/100BaseTX
Fa0/4                        connected    1          a-full   a-100  10/100BaseTX
Gi0/1                        connected    1          a-full   a-1000 10/100/1000BaseTX
Gi0/2                        connected    1          a-full   a-1000 10/100/1000BaseTX`,
            },
            {
                command: 'R2# show ip interface brief',
                output: `Interface              IP-Address      OK? Method Status                Protocol
FastEthernet0/0        10.10.10.2      YES manual up                     down`,
            },
            {
                command: 'SW1# show ip interface brief',
                output: `Interface               IP-Address      OK? Method Status               Protocol
FastEthernet0/1         unassigned      YES unset  up                   up
FastEthernet0/2         unassigned      YES unset  down                 down
FastEthernet0/3         unassigned      YES unset  up                   up
FastEthernet0/4         unassigned      YES unset  up                   up
GigabitEthernet0/1      unassigned      YES unset  up                   up
GigabitEthernet0/2      unassigned      YES unset  up                   up
Vlan1                   10.10.10.10     YES manual up                   up`,
            },
            {
                command: 'SW1# show version',
                output: `Cisco IOS Software, C2960 Software (C2960-LANBASEK9-M), Version 15.0(2)SE, RELEASE SOFTWARE (fc1)
Technical Support: http://www.cisco.com/techsupport
Copyright (c) 1986-2012 by Cisco Systems, Inc.

SW1 uptime is 12 minutes
System returned to ROM by power-on
System image file is "flash:/c2960-lanbasek9-mz.150-2.SE.bin"

Configuration register is 0xF`,
            },
        ],
        quiz: [
            {
                q: 'SW1 Fa0/2 reads down/down and R2 Fa0/0 reads up/down for the same dead link. Why the difference?',
                a: 'On the switch, down/down means the link itself is down — the interface reports what the wire is doing. On the router, Status stays up because the interface is administratively up and configured; only the line protocol drops, because no keepalives are coming back across a link the other end cannot use. Same fault, two vantage points — which is why you check both ends.',
            },
            {
                q: 'After no cdp enable on SW1 Fa0/1 and a no cdp run / cdp run cycle on R1, why does SW1 still see R2?',
                a: 'no cdp enable on Fa0/1 only stops CDP on that one interface — Fa0/2 still sends and receives CDP, so R2 stays in SW1’s table. R1’s table is empty because its only neighbor was on SW1 Fa0/1, the interface that stopped speaking CDP. Per-interface and global are different scopes, and the tables prove which one you changed.',
            },
            {
                q: 'You set speed 100 and duplex full on SW1 Fa0/2, then shut the interface and bring it back. Is the speed still 100?',
                a: 'Yes — shutdown changes the interface state, not its config. The manual speed and duplex survive a shutdown/no shutdown cycle; only a no speed / no duplex (or a write erase) returns them to auto-negotiation. That is why the verify step after step 8 checks the settings, not just the link state.',
            },
        ],
    },
    'life-of-packet': {
        heading: 'Lab 18 — Life of a Packet',
        intro: 'Three routers in a line, with a DNS server at 10.10.10.10. Configure the DNS clients, ping by hostname, and read the ARP caches to see exactly where a packet stops being a name and starts being a MAC.',
        topology: `  R1 Fa0/0 10.10.10.1 ── 10.10.10.0/24 ── R2 Fa0/0 10.10.10.2
                                          R2 Fa1/0 10.10.20.2 ── 10.10.20.0/24 ── R3 Fa0/0 10.10.20.1
  DNS server 10.10.10.10 (resolves R1, R2, R3)`,
        datacenter:
            'DNS and ARP are the two lookups underneath every connection in the data center. When a host cannot be reached by name, the question is always which lookup failed — the name never resolved, or the name resolved and the MAC never did. I use the same split in the data center: confirm the name resolves, confirm the path exists, then read the ARP table to see whether the next hop ever answered. ARP is broadcast and never crosses a router, so a missing entry on one side of a link and a present entry on the other tells you exactly where the packet stopped.',
        steps: [
            {
                title: 'Configure the DNS clients',
                why: 'A router does not resolve names until you tell it to look them up and where the server is. The addressing and the static routes are already in place — this step is only about DNS.',
                commands: [
                    'R1(config)# ip domain-lookup',
                    'R1(config)# ip name-server 10.10.10.10',
                    'R2(config)# ip domain-lookup',
                    'R2(config)# ip name-server 10.10.10.10',
                    'R3(config)# ip domain-lookup',
                    'R3(config)# ip name-server 10.10.10.10',
                ],
                note: 'The lab starts with domain-lookup off and no name-server — ping R2 before this step and IOS refuses to even try.',
            },
            {
                title: 'Ping by hostname from R1',
                why: 'A ping by hostname is two things: a DNS query, then the ping. The query itself ARPs for the server — that is how 10.10.10.10 lands in the ARP cache before any ping to it ever runs.',
                commands: ['R1# ping R2', 'R1# ping R3'],
                note: 'Each ping prints a Translating line first — the name resolving through 10.10.10.10 — then the usual 5/5 replies.',
            },
            {
                title: 'Ping by hostname from R3',
                why: 'Same test from the other end. If the static routes are right, the return path exists too — a ping that only works one way is a routing problem, not a DNS problem.',
                commands: ['R3# ping R1', 'R3# ping R2'],
            },
            {
                title: 'Examine the ARP caches',
                why: 'This is the point of the lab. R1 has 10.10.10.2 and 10.10.10.10 but NOT 10.10.20.1 — ARP is broadcast, not forwarded, so R1 never learns a MAC across a router. R2 has both subnets; R3 has only its own.',
                commands: ['R1# show ip arp', 'R2# show ip arp', 'R3# show ip arp'],
            },
        ],
        verify: [
            {
                command: 'R1# ping R2',
                output: `Translating "R2"...domain server (10.10.10.10)
Type escape sequence to abort.
Sending 5, 100-byte ICMP Echos to 10.10.10.2, timeout is 2 seconds:
!!!!!
Success rate is 100 percent (5/5), round-trip min/avg/max = 1/1/1 ms`,
            },
            {
                command: 'R1# show ip arp',
                output: `Protocol  Address          Age (min)  Hardware Addr   Type   Interface
Internet  10.10.10.1               -  0090.0cd7.0d01  ARPA   FastEthernet0/0
Internet  10.10.10.2               4  0004.9a96.a9a5  ARPA   FastEthernet0/0
Internet  10.10.10.10              4  0090.21c6.d284  ARPA   FastEthernet0/0`,
            },
            {
                command: 'R2# show ip arp',
                output: `Protocol  Address          Age (min)  Hardware Addr   Type   Interface
Internet  10.10.10.1               4  0090.0cd7.0d01  ARPA   FastEthernet0/0
Internet  10.10.10.2               -  0004.9a96.a9a5  ARPA   FastEthernet0/0
Internet  10.10.10.10              4  0090.21c6.d284  ARPA   FastEthernet0/0
Internet  10.10.20.1               4  0030.f2ba.30e7  ARPA   FastEthernet1/0
Internet  10.10.20.2               -  0060.2fca.aca0  ARPA   FastEthernet1/0`,
            },
            {
                command: 'R3# show ip arp',
                output: `Protocol  Address          Age (min)  Hardware Addr   Type   Interface
Internet  10.10.20.1               -  0030.f2ba.30e7  ARPA   FastEthernet0/0
Internet  10.10.20.2               4  0060.2fca.aca0  ARPA   FastEthernet0/0`,
            },
        ],
        quiz: [
            {
                q: 'R1 can ping R3, but 10.10.20.1 never appears in R1’s ARP cache. Why?',
                a: 'ARP is a broadcast, and routers do not forward broadcasts. R1 ARPs for its next hop, 10.10.10.2 — R2’s Fa0/0 — and R2 ARPs for 10.10.20.1 on its own segment. Each router only ever learns MACs on its own connected networks, which is exactly why R2’s cache has both subnets and R1’s and R3’s have only their own.',
            },
            {
                q: 'How does 10.10.10.10 end up in R1’s ARP cache when nobody ever pinged it?',
                a: 'The DNS query. ping R2 first asks the name-server at 10.10.10.10 to resolve the name, and that query is an IP packet to a host on R1’s own subnet — so R1 ARPs for 10.10.10.10 to send it. The ARP entry is a side effect of the lookup, not of the ping, and it appears even if the ping itself then fails.',
            },
            {
                q: 'ping R2 before any name-server is configured fails with "% Unrecognized host or address". What does that error actually mean?',
                a: 'IOS tried to resolve "R2" as a name and had nowhere to ask — no name-server is configured, so there is no DNS server to query. It is a lookup failure, not a reachability failure: the route to 10.10.10.2 exists the whole time, but the ping never gets an address to send to. Configuring ip name-server is what turns the name into an address.',
            },
        ],
    },
};

function CommandBlock({ lines }: { lines: string[] }) {
    const [copied, setCopied] = React.useState(false);
    const text = lines.join('\n');
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(text);
        } catch {
            const ta = document.createElement('textarea');
            ta.value = text;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
        }
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
    };
    return (
        <div className="relative mt-3 rounded-lg bg-[#1C1B1A] p-4 pr-20">
            <pre className="overflow-x-auto font-mono text-sm leading-relaxed text-[#E8E4D8] whitespace-pre">{text}</pre>
            <button
                type="button"
                onClick={copy}
                className="absolute top-3 right-3 rounded border border-stone-600 px-2 py-1 font-mono text-xs text-stone-300 hover:bg-stone-700"
            >
                {copied ? 'Copied' : 'Copy'}
            </button>
        </div>
    );
}

export default function CcnaLabSection(props) {
    const { elementId, colors, styles = {}, title, subtitle, lab } = props;
    const data = LABS[lab] || LABS.vlans;
    const [done, setDone] = React.useState<Set<number>>(new Set());
    const [revealed, setRevealed] = React.useState<Set<number>>(new Set());
    const toggleStep = (i: number) => {
        setDone((prev) => {
            const next = new Set(prev);
            if (next.has(i)) next.delete(i);
            else next.add(i);
            return next;
        });
    };
    const toggleAnswer = (i: number) => {
        setRevealed((prev) => {
            const next = new Set(prev);
            if (next.has(i)) next.delete(i);
            else next.add(i);
            return next;
        });
    };
    return (
        <Section elementId={elementId} colors={colors} styles={styles}>
            <div className="w-full">
                {title && <h2 className="text-4xl sm:text-5xl">{title}</h2>}
                {subtitle && <p className="text-xl sm:text-2xl mt-2">{subtitle}</p>}

                <h3 className="mt-8 text-2xl font-bold">Walkthrough — commands in order</h3>
                <p className="mt-2 text-lg">{data.intro}</p>

                <div className="mt-4 rounded-lg bg-[#1C1B1A] p-4">
                    <pre className="overflow-x-auto font-mono text-sm leading-relaxed text-[#E8E4D8] whitespace-pre">{data.topology}</pre>
                </div>

                <div className="mt-6 rounded-lg border border-amber-700/40 bg-amber-50 p-4">
                    <p className="font-bold">Where this shows up in the data center</p>
                    <p className="mt-1">{data.datacenter}</p>
                </div>

                {data.steps.map((step, i) => (
                    <div key={i} className="mt-6 rounded-lg border border-stone-300 bg-white p-4">
                        <label className="flex cursor-pointer items-start gap-3">
                            <input
                                type="checkbox"
                                checked={done.has(i)}
                                onChange={() => toggleStep(i)}
                                className="mt-1 h-5 w-5 accent-emerald-600"
                            />
                            <span>
                                <span className="text-lg font-bold">
                                    Step {i + 1} — {step.title}
                                </span>
                                <span className="mt-1 block">{step.why}</span>
                            </span>
                        </label>
                        <CommandBlock lines={step.commands} />
                        {step.note && <p className="mt-2 text-sm italic opacity-80">{step.note}</p>}
                    </div>
                ))}

                <h3 className="mt-10 text-2xl font-bold">Verify it worked</h3>
                <p className="mt-2">
                    Don’t trust the config until a show command proves it. These are the outputs you should see — if yours
                    differ, that’s the troubleshooting.
                </p>
                {data.verify.map((v, i) => (
                    <div key={i} className="mt-4">
                        <p className="font-mono text-sm font-bold">{v.command}</p>
                        <div className="mt-1 rounded-lg bg-[#1C1B1A] p-4">
                            <pre className="overflow-x-auto font-mono text-sm leading-relaxed text-[#E8E4D8] whitespace-pre">{v.output}</pre>
                        </div>
                    </div>
                ))}

                <h3 className="mt-10 text-2xl font-bold">Check yourself</h3>
                <p className="mt-2">Three questions from the exam angle. Tap to reveal the answer — say it out loud first.</p>
                {data.quiz.map((item, i) => (
                    <div key={i} className="mt-4 rounded-lg border border-stone-300 bg-white p-4">
                        <p className="font-bold">
                            Q{i + 1}. {item.q}
                        </p>
                        {revealed.has(i) ? (
                            <p className="mt-2">{item.a}</p>
                        ) : (
                            <button
                                type="button"
                                onClick={() => toggleAnswer(i)}
                                className="mt-2 rounded border border-stone-400 px-4 py-2 text-sm hover:bg-stone-100"
                            >
                                Reveal answer
                            </button>
                        )}
                    </div>
                ))}
            </div>
        </Section>
    );
}
