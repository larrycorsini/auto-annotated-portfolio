---
type: PageLayout
title: VLAN Planner
sections:
  - type: HeroSection
    title: VLAN Planner
    subtitle: >-
      Lay out VLANs before you touch the switch.
    text: >-
      Add your segments, give each one an ID and a subnet, and the planner
      checks the plan as you type: duplicate IDs, reserved IDs, subnets that
      aren't network addresses, and ranges that overlap. It starts with an
      example four-VLAN home setup — replace it with your own.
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
  - type: VlanPlannerSection
    title: Plan your VLANs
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
    subtitle: 'How I use it:'
    colors: colors-b
    text: |
      Before I change anything on OPNsense, I sketch the segments here first —
      management apart from trusted traffic, IoT apart from everything, guest
      isolated on its own. If two subnets overlap or an ID is duplicated, the
      planner flags it before the mistake reaches the firewall. When the plan
      is clean, the network and broadcast addresses in the table are what goes
      into the OPNsense interface and DHCP configs.
---
