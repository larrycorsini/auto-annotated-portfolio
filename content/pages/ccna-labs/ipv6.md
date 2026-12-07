---
type: PageLayout
title: Lab 9 — IPv6 Addressing & Static Routing
sections:
  - type: HeroSection
    title: Lab 9 — IPv6 Addressing & Static Routing
    subtitle: >-
      Three routers, two hosts, one chain of /64s.
    text: >-
      Address everything in IPv6, turn on routing, and build the static
      routes that carry a ping end to end — including the classic trap: a
      router that won't forward until you tell it to. Work through it in
      order — check steps off, copy the commands, and finish with the show
      commands that prove the routes are real.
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
      A simulated CLI for this lab. Click a device, type the commands, and
      watch pings fail until the forwarding and the routes are actually
      in place.
    lab: ipv6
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
    lab: ipv6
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
      That finishes the IPv6 lab. Go back to [Lab 8 — HSRP](/ccna-labs/hsrp) or see all labs on the [labs hub](/ccna-labs).
---
