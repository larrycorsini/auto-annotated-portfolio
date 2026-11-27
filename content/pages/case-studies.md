---
type: PageLayout
title: Case Studies
sections:
  - type: HeroSection
    title: CASE STUDIES
    subtitle: >-
      How I troubleshoot. Four real incidents, written the way I worked them:
      what broke, how I isolated it, what fixed it.
    text: >-
      My working style is physical-layer up: start at the cable and the port,
      confirm what the hardware is actually doing, then move up the stack.
      Employer and venue details are anonymized — nothing here names a
      customer, a specific system, or internal tooling beyond what's public.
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
  - type: TextSection
    variant: variant-a
    title: A fiber link that tested fine — until it didn't
    subtitle: Data center · fiber / optical
    colors: colors-b
    text: |
      **Symptom:** A host-to-switch link wasn't behaving. The ticket pointed at the network, but nothing in the logical config had changed.

      **Isolation:** I traced the host-to-switch path through the patch panel, checking the exact interfaces at both ends, confirmed the expected neighbor with LLDP, and checked link state and optical receive levels. The path, not the config, was the problem — the fiber itself was at fault.

      **Fix:** Replaced the LC fiber, then verified the optical path with a colleague using OTDR/iOLM testing. Link came back healthy and passing checks.

      **What it shows:** start at the physical layer, gather evidence before changing anything, and verify the fix with a measurement — not a guess.
  - type: TextSection
    variant: variant-a
    title: Switch power recovery
    subtitle: Data center · incident response
    colors: colors-b
    text: |
      **Symptom:** A top-of-rack switch went down after a breaker-related power event.

      **Isolation:** Confirmed the power path and the state of the switch and its neighbors before touching anything, so the recovery didn't create a second incident.

      **Fix:** Supported the switch power recovery and coordinated the urgent switch-replacement work, then verified the recovery through monitoring — links and LLDP neighbors back healthy, confirmed in Grafana.

      **What it shows:** in an outage, the order matters — verify, recover, then prove it recovered.
  - type: TextSection
    variant: variant-a
    title: GPU host throwing PCIe errors
    subtitle: Data center · server hardware triage
    colors: colors-b
    text: |
      **Symptom:** A GPU host was flagging PCIe faults.

      **Isolation:** Triaged with the ILOM / service-processor CLI — open-problem and FRU inventory checks, I2C/PCIe fabric tests, and the negotiated link width and speed for the device. That narrowed it from "the host is broken" to a specific component.

      **Fix:** Directed reseats, hardware swaps, and power drains, validated parts inventory, and coordinated the action plan with network operations, Compute, and hardware engineering. Fault isolated, host back to passing checks, everything recorded in Jira.

      **What it shows:** hardware triage is a process — CLI evidence, one variable at a time, and a written record.
  - type: TextSection
    variant: variant-a
    title: 55 access points in two days
    subtitle: Sundance Institute · festival network deployment
    colors: colors-b
    text: |
      **Symptom:** A festival network across multiple venues needed 55 wireless access points online on a tight schedule — adopted, labeled, updated, and configured, not just plugged in.

      **Isolation:** Staged the work in the controller: adopt, label, update, configure, then verify against the switch configs. When devices wouldn't connect, the fault was usually in the assignment, not the radio — RADIUS-assigned VLANs and WPA3-Enterprise troubleshooting, trunk and access ports, DHCP.

      **Fix:** 35 APs brought up in one day, 20 more the next. Switch configurations verified on about 10 switches, and UniFi InnerSpace heat maps built for 10 venues to validate coverage instead of assuming it.

      **What it shows:** at scale, the work is the process — staging, labeling, and verifying beat rushing, and coverage gets measured, not guessed.
---
