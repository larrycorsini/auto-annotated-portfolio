---
type: PageLayout
title: Subnet Calculator
sections:
  - type: HeroSection
    title: Subnet Calculator
    subtitle: >-
      Type an IP address, slide the prefix, get the network.
    text: >-
      A quick tool I built for the subnetting I do every day — splitting
      networks in the home lab, planning VLANs, and drilling the math for the
      CCNA. No sign-up, no data leaves your browser; it all runs client-side.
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
  - type: SubnetCalculatorSection
    title: Calculate a subnet
    subtitle: ''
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
    subtitle: 'How it works:'
    colors: colors-b
    text: |
      Enter any IPv4 address and a prefix length (or paste CIDR notation like
      `192.168.1.10/24` — the prefix is picked up automatically). The calculator
      works out the network and broadcast addresses, the usable host range, the
      subnet and wildcard masks, and whether the address is private or public,
      plus the binary form of the address and mask so you can see the bit
      boundary the prefix creates.

      The /31 and /32 cases are handled the way the standards do: a /31 is a
      point-to-point link with two usable addresses (RFC 3021), and a /32 is a
      single host. Everything else is total addresses minus two (network and
      broadcast).
  - type: TextSection
    variant: variant-a
    subtitle: 'More networking tools:'
    colors: colors-b
    text: |
      The rest of the set: the [common ports reference](/ports) — the ports a
      network engineer actually looks up, searchable and flagged for the CCNA
      core — the [VLAN planner](/vlan-planner), for laying out segments
      before touching the switch — and the [CCNA command labs](/ccna-labs),
      eighteen playable IOS simulators covering the whole CCNA.
---
