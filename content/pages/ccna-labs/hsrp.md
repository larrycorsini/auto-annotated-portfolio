---
type: PageLayout
title: Lab 8 — HSRP
sections:
  - type: HeroSection
    title: Lab 8 — HSRP
    subtitle: >-
      Two routers, one gateway.
    text: >-
      Give two routers a shared virtual IP, let them elect an active router,
      and then prove the gateway survives when a link — or a whole router
      interface — goes down. Work through it in order — check steps off,
      copy the commands, and finish with the show commands that prove the
      election and the failover.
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
      watch the active role move only when the rules say it should — no
      preempt, no takeover.
    lab: hsrp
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
    lab: hsrp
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
      Keep going: [Lab 9 — IPv6 Addressing & Static Routing](/ccna-labs/ipv6) addresses three routers and routes a ping end to end, or go back to [Lab 7 — DHCP](/ccna-labs/dhcp). All labs are on the [labs hub](/ccna-labs).
---
