---
type: PageLayout
title: Lab 7 — DHCP
sections:
  - type: HeroSection
    title: Lab 7 — DHCP
    subtitle: >-
      One router, two hats: client and server.
    text: >-
      R1 gets its own WAN address from the ISP by DHCP, then turns around and
      hands out addresses on the LAN from a pool — until you tear the pool
      down and make the PCs ask a server across the router instead.
      Work through it in order — check steps off, copy the commands, and
      finish with the show commands that prove the leases are real.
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
      watch the PCs lease addresses only when the pool is complete — and
      fail to renew once it's gone.
    lab: dhcp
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
    lab: dhcp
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
      Keep going: [Lab 8 — HSRP](/ccna-labs/hsrp) gives two routers one shared gateway, or go back to [Lab 6 — Port Security](/ccna-labs/port-security). All labs are on the [labs hub](/ccna-labs).
---
