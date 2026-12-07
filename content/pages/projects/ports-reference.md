---
type: ProjectLayout
title: Common Ports Reference
colors: colors-b
date: '2026-12-01'
feedOrder: 6
client: Networking tool
description: >-
  A searchable reference of the ports a network engineer actually looks up:
  45 services with their protocols and a plain-English note on each, filterable
  by TCP/UDP and flagged for the CCNA core set. Built for reading firewall rules
  and packet captures without guessing.
bottomSections: []
---
### **Project Overview:**

Every time I read a firewall rule or a packet capture, the same question comes up:
what is this port? I built this reference so the answer is one search away. It
covers the services that come up in real network work — DNS, DHCP, SSH, SNMP,
BGP, RADIUS, the mail and web basics — plus the database, VPN, and VoIP ports
that show up in homelab and data center configs.

### **Key Components:**

*   **Search across port, service, and notes** — type "mail" and get SMTP, POP3, and IMAP; type "443" and get HTTPS

*   **TCP / UDP filters and a CCNA core toggle** — the exam expects the core set cold, so those entries are flagged

*   **Plain-English notes, not just numbers** — what the service does and what to watch for, like never exposing SMB or RDP to the internet

[Try the ports reference](/ports)
