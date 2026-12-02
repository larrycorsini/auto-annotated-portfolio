---
type: PageLayout
title: Home Lab
sections:
  - type: HeroSection
    title: HOME LAB
    subtitle: >-
      A Proxmox VE lab where I practice the networking I do at work —
      segmentation, firewalls, DNS, and monitoring.
    text: >-
      This is the network I run at home. Internet comes in through OPNsense,
      traffic is split into segmented networks, and everything else — virtual
      machines, containers, DNS, monitoring — runs on Proxmox VE. It's where
      I test the same concepts the CCNA covers and the same kind of
      troubleshooting I do in the data center.
    colors: colors-b
    backgroundSize: full
    elementId: ''
    styles:
      self:
        height: auto
        width: wide
        padding:
          - pt-24
          - pb-16
          - pl-4
          - pr-4
        flexDirection: row
        textAlign: left
  # Wide diagram: hidden on phones, shown from sm up
  - type: MediaGallerySection
    colors: colors-b
    subtitle: 'How it fits together:'
    images:
      - type: ImageBlock
        url: /images/homelab-topology.svg
        altText: Home lab network topology diagram
        caption: Home lab topology
        elementId: ''
    spacing: 3
    columns: 1
    aspectRatio: '16:9'
    showCaption: false
    enableHover: false
    styles:
      self:
        height: auto
        width: wide
        margin:
          - mt-0
          - mb-0
          - ml-0
          - mr-0
          - hidden
          - sm:block
        padding:
          - pt-8
          - pb-8
          - pl-4
          - pr-4
        flexDirection: row
        textAlign: left
  # Vertical diagram: phones only, hidden from sm up
  - type: MediaGallerySection
    colors: colors-b
    subtitle: 'How it fits together:'
    images:
      - type: ImageBlock
        url: /images/homelab-topology-mobile.svg
        altText: Home lab network topology diagram
        caption: Home lab topology
        elementId: ''
    spacing: 3
    columns: 1
    aspectRatio: '2:3'
    showCaption: false
    enableHover: false
    styles:
      self:
        height: auto
        width: wide
        margin:
          - mt-0
          - mb-0
          - ml-0
          - mr-0
          - sm:hidden
        padding:
          - pt-8
          - pb-8
          - pl-4
          - pr-4
        flexDirection: row
        textAlign: left
  - type: TextSection
    variant: variant-a
    subtitle: 'How it is built:'
    colors: colors-b
    text: |
      **OPNsense** — firewall and router for the whole lab, with IDS/IPS and VPN. Every network segment passes through it.

      **Segmented networks (VLANs)** — traffic is split into separate networks so management, trusted, and untrusted traffic stay apart. Segmentation is the point of the lab, not an afterthought.

      **Proxmox VE** — runs the virtual machines and containers: Jellyfin media server, Docker workloads, and OpenClaw AI agents.

      **Pi-hole** — network-wide DNS with ad blocking for every device on the lab networks.

      **Prometheus + Grafana** — metrics and dashboards for system health, so problems show up as graphs before they show up as outages.

      **What I practice here:** VLAN segmentation, firewall rules, VPN access, DNS, monitoring and dashboards — and documenting configs, topology, and procedures so the lab can be rebuilt from notes, not from memory. New segments get sketched first in the [VLAN planner](/vlan-planner) before anything changes on OPNsense.

      The lab changes as I learn — the diagram shows its current shape. The original build is also written up as a project: [Proxmox VE-Based Home Lab](/projects/project-two).
---
