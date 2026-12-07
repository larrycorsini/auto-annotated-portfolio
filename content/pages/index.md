---
type: PageLayout
title: Home
colors: colors-b
backgroundImage:
  type: BackgroundImage
  backgroundSize: cover
  backgroundPosition: center
  backgroundRepeat: no-repeat
  opacity: 75
  url: /images/bme-webbanners10_desktop.webp
sections:
  - elementId: ''
    colors: colors-b
    backgroundSize: full
    title: Network Operations & Data Center Infrastructure
    subtitle: >-
      Data Center Support Services Technician at Oracle (OCI). Hyperscale
      structured cabling, fiber connectivity, and IP networking — field
      repair, incident troubleshooting, and root-cause work.
    styles:
      self:
        height: auto
        width: wide
        margin:
          - mt-0
          - mb-0
          - ml-0
          - mr-0
        padding:
          - pt-24
          - pb-32
          - pl-4
          - pr-4
        flexDirection: row-reverse
        textAlign: left
    type: HeroSection
    actions: []
    text: |+


  - type: CtaSection
    title: Open to Network Operations Roles
    text: >+
      I'm looking for a GNOC or network engineer role around Salt Lake City —
      or remote. If your team needs someone who traces fiber, triages
      hardware, and documents the fix, let's talk.

    actions:
      - type: Button
        label: View My Resume
        altText: View My Resume
        url: /resume
        showIcon: true
        icon: arrowRight
        iconPosition: right
        style: primary
        elementId: ''
      - type: Button
        label: Scroll To Projects
        altText: ''
        url: '#projects'
        showIcon: false
        icon: arrowRight
        iconPosition: right
        style: primary
        elementId: ''
    colors: colors-d
    backgroundSize: full
    elementId: ''
    styles:
      self:
        height: auto
        width: narrow
        padding:
          - pt-28
          - pb-28
          - pl-4
          - pr-4
        flexDirection: col
        textAlign: center
  - colors: colors-e
    type: FeaturedProjectsSection
    elementId: projects
    actions:
      - type: Link
        label: See all projects
        url: /projects
    showDate: false
    showDescription: true
    showFeaturedImage: true
    showReadMoreLink: true
    variant: variant-b
    projects:
      - content/pages/projects/project-four.md
      - content/pages/projects/project-two.md
      - content/pages/projects/project-one.md
    styles:
      self:
        height: auto
        width: wide
        padding:
          - pt-24
          - pb-24
          - pl-4
          - pr-4
        textAlign: left
    subtitle: Projects
  - type: CtaSection
    title: Go Deeper
    text: >+
      Tour the home lab topology, read four troubleshooting write-ups from
      real incidents, and see where the CCNA stands — then try eighteen
      playable CCNA command labs and three networking tools: a subnet
      calculator, a common ports reference, and a VLAN planner.
    actions:
      - type: Button
        label: Home Lab
        altText: Home Lab
        url: /homelab
        showIcon: true
        icon: arrowRight
        iconPosition: right
        style: primary
        elementId: ''
      - type: Button
        label: Case Studies
        altText: Case Studies
        url: /case-studies
        showIcon: true
        icon: arrowRight
        iconPosition: right
        style: primary
        elementId: ''
      - type: Button
        label: CCNA Progress
        altText: CCNA Progress
        url: /ccna
        showIcon: true
        icon: arrowRight
        iconPosition: right
        style: primary
        elementId: ''
      - type: Button
        label: CCNA Labs
        altText: CCNA Labs
        url: /ccna-labs
        showIcon: true
        icon: arrowRight
        iconPosition: right
        style: primary
        elementId: ''
    colors: colors-d
    backgroundSize: full
    elementId: ''
    styles:
      self:
        height: auto
        width: narrow
        padding:
          - pt-28
          - pb-28
          - pl-4
          - pr-4
        flexDirection: col
        textAlign: center
  - type: ContactSection
    title: Contact Me
    text: ''
    form:
      type: FormBlock
      title: Title of the form
      fields:
        - type: TextFormControl
          name: name
          label: Name
          hideLabel: true
          placeholder: Your name
          width: 1/2
          isRequired: 'true'
        - type: EmailFormControl
          name: email
          label: Email
          hideLabel: true
          placeholder: Your email
          width: 1/2
          isRequired: 'true'
        - type: TextareaFormControl
          name: message
          label: message
          hideLabel: true
          placeholder: Type your message here...
          width: full
          isRequired: true
      submitLabel: Send Message
      elementId: contact-form
      styles:
        self:
          textAlign: center
    colors: colors-b
    backgroundSize: full
    elementId: contact
    styles:
      self:
        height: auto
        width: narrow
        padding:
          - pt-28
          - pb-36
          - pl-4
          - pr-4
        flexDirection: row
        textAlign: center
socialImage: /images/android-chrome-512x512.png
---
