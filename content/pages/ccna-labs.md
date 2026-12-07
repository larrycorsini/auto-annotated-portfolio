---
type: PageLayout
title: CCNA Command Labs
sections:
  - type: HeroSection
    title: CCNA Command Labs
    subtitle: >-
      Playable labs — type the commands, prove it worked.
    text: >-
      Eighteen CCNA labs you can play with right in the browser. Each one opens
      a simulated Cisco IOS terminal next to a clickable topology: type the
      real commands, watch the steps check themselves off, and hit "Check my
      work" to verify the finished config. Every lab also says where the
      concept shows up in the data center — because the exam is the goal, but
      the day job is where it has to hold up.
    colors: colors-b
    backgroundSize: full
    elementId: ''
    styles:
      self:
        height: auto
        width: wide
        padding:
          - pt-24
          - pb-16
          - pl-4
          - pr-4
        flexDirection: row
        textAlign: left
  - type: TextSection
    variant: variant-a
    subtitle: 'If you’re a hiring manager:'
    colors: colors-b
    text: |
      These labs are study work for the CCNA, built alongside the day job in a hyperscale data center — not a claim of production routing experience. What they do show is how I learn: build it, verify it with a measurement, and connect it to the work I already do. The “Where this shows up in the data center” note on each lab is the honest version of that connection.
  - type: TextSection
    variant: variant-a
    subtitle: 'Fundamentals:'
    colors: colors-b
    text: |
      *   **[Lab 17 — Router and Switch Basics](/ccna-labs/router-switch-basics)** — Two routers and a switch on one /24, starting from factory defaults. Name them, address them, give the switch a gateway — then learn what CDP, speed, and duplex actually do by breaking them on purpose.
      *   **[Lab 18 — Life of a Packet](/ccna-labs/life-of-a-packet)** — Three routers in a line, with a DNS server at 10.10.10.10. Configure the DNS clients, ping by hostname, and read the ARP caches to see exactly where a packet stops being a name and starts being a MAC.
  - type: TextSection
    variant: variant-a
    subtitle: 'Switching:'
    colors: colors-b
    text: |
      *   **[Lab 1 — VLANs, Trunking & STP](/ccna-labs/vlans-trunking-stp)** — Two switches, two VLANs, one trunk. Segment the traffic, carry it across, and make sure spanning tree can never loop it. The switching I touch every day.
      *   **[Lab 4 — Inter-VLAN Routing](/ccna-labs/inter-vlan-routing)** — Two VLANs, one switch, one router. Build the VLANs, trunk the uplink, and let a single router interface serve both VLANs as their gateway.
      *   **[Lab 5 — EtherChannel](/ccna-labs/etherchannel)** — Two switches, six links, three bundles. Turn parallel links into single logical links with LACP, PAgP, and a static bundle — and watch what happens when the two ends disagree.
      *   **[Lab 6 — Port Security](/ccna-labs/port-security)** — One switch, two PCs, and a rogue laptop. Shut down what isn’t used, lock each port to the MACs it should see, and watch the switch drop — or shut down on — the device that doesn’t belong.
  - type: TextSection
    variant: variant-a
    subtitle: 'Routing:'
    colors: colors-b
    text: |
      *   **[Lab 2 — OSPF](/ccna-labs/ospf)** — Three routers on one shared segment, each with its own LAN. Stand up OSPF, control the DR/BDR election, and read the routing table to prove the routes are really there.
      *   **[Lab 9 — IPv6](/ccna-labs/ipv6)** — Three routers and two hosts, dual-stacked on top of an IPv4 network. Add IPv6 addressing and static routing — and find out why nothing forwards until you turn routing on.
      *   **[Lab 10 — Static Routes](/ccna-labs/static-routes)** — Three routers, three LANs, no routing protocol. Address the links, then tell each router where the remote networks live — with statics, a summary, a longest-prefix override, and a floating backup that only wakes up when the primary link dies.
      *   **[Lab 11 — IGP Fundamentals: RIP & EIGRP](/ccna-labs/igp-fundamentals)** — The same three routers as Lab 10, already addressed. Let RIP learn the routes, keep it off the ISP link, share the default — then watch EIGRP’s lower administrative distance steal the 10.x routes.
  - type: TextSection
    variant: variant-a
    subtitle: 'Services:'
    colors: colors-b
    text: |
      *   **[Lab 7 — DHCP](/ccna-labs/dhcp)** — A router that gets its own address from the ISP, hands addresses out to the LAN, then steps aside for an external DHCP server — with a relay in between.
      *   **[Lab 8 — HSRP](/ccna-labs/hsrp)** — Two routers, one virtual gateway. Make the LAN’s default gateway survive a router dying — first with priority and preemption, then with a tracked uplink.
      *   **[Lab 13 — Device Management](/ccna-labs/device-management)** — One router, an NTP server, a syslog/NMS host, and a TFTP server. Keep the clock honest, watch the box from the outside, and back the config up — then erase it and bring it back.
  - type: TextSection
    variant: variant-a
    subtitle: 'Security:'
    colors: colors-b
    text: |
      *   **[Lab 3 — ACLs & NAT](/ccna-labs/acl-nat)** — An edge router with a LAN behind it and the internet in front. Lock down remote access, filter what crosses the boundary, then let the whole LAN share one public address.
      *   **[Lab 12 — Device Security](/ccna-labs/device-security)** — One router, two workstations, and a switch to manage. Lock the box down the way the pack does: a secret that beats the password, local users with AAA, SSH only — then prove each control from the PCs.
  - type: TextSection
    variant: variant-a
    subtitle: 'Troubleshooting:'
    colors: colors-b
    text: |
      *   **[Lab 14 — Troubleshooting](/ccna-labs/troubleshooting)** — A working network that somebody broke in four places: a host in the wrong VLAN, a trunk shut down, a native VLAN mismatch, and a gateway that was never built. Diagnose each fault from the symptoms, then repair it.
  - type: TextSection
    variant: variant-a
    subtitle: 'Wireless:'
    colors: colors-b
    text: |
      *   **[Lab 15 — Wireless](/ccna-labs/wireless)** — A new wireless controller, two access points fresh out of the box, and two WLANs to build: Corporate on 802.1X with RADIUS, Guest on WPA2-PSK. Get the APs joined, build the WLANs, and get both laptops on the air.
  - type: TextSection
    variant: variant-a
    subtitle: 'Automation:'
    colors: colors-b
    text: |
      *   **[Lab 16 — Automation & AI Ops](/ccna-labs/automation)** — A workstation with a config applier, two bare switches, and two routers. Apply a generated snippet, read the diff, verify it — then catch the bad snippet before it ships. A concept lab for the CCNA v2.0 automation domain, not a real automation tool.
  - type: TextSection
    variant: variant-a
    subtitle: 'How to use them:'
    colors: colors-b
    text: |
      Each lab is a simulator, not just a walkthrough. Click a device on the
      topology to open its terminal, then work through the steps in order —
      type the commands yourself (hints and a solution panel are there if you
      get stuck). Steps check themselves off as the config lands, and "Check
      my work" verifies the finished setup. The step-by-step write-up, the
      show commands, and the three exam-angle questions at the end are still
      there underneath, if you'd rather read through than type.

      They sit alongside the other CCNA tools on the site: the [subnet calculator](/subnet-calculator), the [common ports reference](/ports), and the [VLAN planner](/vlan-planner).
---
