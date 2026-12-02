---
type: PageLayout
title: Common Ports Reference
sections:
  - type: HeroSection
    title: Common Ports Reference
    subtitle: >-
      The ports a network engineer actually looks up.
    text: >-
      Searchable by port, service, or keyword. The CCNA core set is flagged —
      those are the ones the exam expects you to know cold, and the ones I reach
      for first when I'm reading firewall rules or packet captures.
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
  - type: PortsReferenceSection
    title: Find a port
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
    subtitle: 'A note on the list:'
    colors: colors-b
    text: |
      A few entries here aren't TCP or UDP ports at all — OSPF, for example, is
      IP protocol 89, not a port — but they sit in the same mental lookup table
      when you're troubleshooting, so they're in the list with a note. The
      "CCNA core" flag marks the services the 200-301 exam leans on: DNS, DHCP,
      SSH, SNMP, BGP, RADIUS, and the mail and web basics.
---
