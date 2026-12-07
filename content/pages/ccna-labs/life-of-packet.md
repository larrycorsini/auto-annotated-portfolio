---
type: PageLayout
title: Lab 18 — Life of a Packet
sections:
  - type: HeroSection
    title: Lab 18 — Life of a Packet
    subtitle: >-
      From a hostname to a MAC address, hop by hop.
    text: >-
      Three routers in a line, with a DNS server at 10.10.10.10. Configure
      the DNS clients, ping by hostname, and read the ARP caches to see
      exactly where a packet stops being a name and starts being a MAC.
      Work through it in order — check steps off, copy the commands, and
      finish with the show commands.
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
      A simulated CLI for this lab. Click a router, type the commands, and
      watch the ARP table fill only from traffic that really happened.
    lab: life-of-packet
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
    lab: life-of-packet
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
      Keep going: [Lab 17 — Router and Switch Basics](/ccna-labs/router-switch-basics) is the device-level fundamentals this lab builds on, or go back to [Lab 1 — VLANs, Trunking & STP](/ccna-labs/vlans-trunking-stp). All eighteen are on the [labs hub](/ccna-labs).
---
