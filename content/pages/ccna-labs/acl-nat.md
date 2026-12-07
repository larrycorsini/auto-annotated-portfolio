---
type: PageLayout
title: Lab 3 — ACLs & NAT
sections:
  - type: HeroSection
    title: Lab 3 — ACLs & NAT
    subtitle: >-
      One edge router, one LAN, one public address.
    text: >-
      Lock down remote access, filter what crosses the boundary, then let the
      whole LAN share one public address. Work through it in order — check
      steps off, copy the commands, and finish with the show commands.
    colors: colors-b
    backgroundSize: full
    elementId: ''
    styles:
      self:
        height: auto
        width: wide
        padding:
          - pt-24
          - pb-8
          - pl-4
          - pr-4
        flexDirection: row
        textAlign: left
  - type: LabSimulatorSection
    title: Interactive lab — play with it
    subtitle: >-
      A simulated CLI for this lab. Click R1 or the Admin PC, type the
      commands, and watch the ACL counters and NAT table move as traffic
      flows.
    lab: acl-nat
    colors: colors-b
    styles:
      self:
        width: wide
        padding:
          - pt-8
          - pb-8
          - pl-4
          - pr-4
  - type: CcnaLabSection
    lab: acl-nat
    colors: colors-b
    styles:
      self:
        width: wide
        padding:
          - pt-8
          - pb-8
          - pl-4
          - pr-4
  - type: TextSection
    variant: variant-a
    subtitle: 'Next labs:'
    colors: colors-b
    text: |
      Keep going: [Lab 4 — Inter-VLAN Routing](/ccna-labs/inter-vlan-routing) routes between the VLANs you built in Lab 1, or revisit [Lab 1 — VLANs, Trunking & STP](/ccna-labs/vlans-trunking-stp) or [Lab 2 — OSPF](/ccna-labs/ospf). All labs are on the [labs hub](/ccna-labs).
---
