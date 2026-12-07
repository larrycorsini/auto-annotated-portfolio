---
type: PageLayout
title: Lab 5 — EtherChannel
sections:
  - type: HeroSection
    title: Lab 5 — EtherChannel
    subtitle: >-
      Two switches, six links, three bundles.
    text: >-
      Turn parallel links into single logical links with LACP, PAgP, and a
      static bundle — and watch what happens when the two ends disagree.
      Work through it in order — check steps off, copy the commands, and
      finish with the show commands that prove the bundles formed.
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
      A simulated CLI for this lab. Click a switch, type the commands, and
      watch the bundles form only when both ends agree on a protocol.
    lab: etherchannel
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
    lab: etherchannel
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
      Keep going: [Lab 6 — Port Security](/ccna-labs/port-security) locks each access port to the MACs it should see, or go back to [Lab 4 — Inter-VLAN Routing](/ccna-labs/inter-vlan-routing). All labs are on the [labs hub](/ccna-labs).
---
