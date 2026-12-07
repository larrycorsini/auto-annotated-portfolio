---
type: PageLayout
title: Lab 6 — Port Security
sections:
  - type: HeroSection
    title: Lab 6 — Port Security
    subtitle: >-
      One switch, two PCs, and a rogue laptop.
    text: >-
      Shut down what isn’t used, lock each port to the MACs it should see,
      and watch the switch drop — or shut down on — the device that doesn’t
      belong. Work through it in order — check steps off, copy the commands,
      and finish with the show commands that prove what was learned.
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
      A simulated CLI for this lab. Click the switch or a PC, type the
      commands, and generate real traffic: the PCs’ pings teach the switch
      their MACs, and the rogue laptop’s pings trip the violations.
    lab: port-security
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
    lab: port-security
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
      Keep going: [Lab 7 — DHCP](/ccna-labs/dhcp) hands out addresses on the VLANs you just secured, or revisit [Lab 4 — Inter-VLAN Routing](/ccna-labs/inter-vlan-routing) or [Lab 5 — EtherChannel](/ccna-labs/etherchannel). All labs are on the [labs hub](/ccna-labs).
---
