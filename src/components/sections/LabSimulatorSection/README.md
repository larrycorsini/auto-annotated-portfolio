# LabSimulatorSection — how it works and how to add a lab

## Architecture

One engine module per device type, all sharing the matching/help/prompt
machinery in `ios-core.ts`:

| File | What it owns |
| --- | --- |
| `ios-core.ts` | Command matching (abbreviations, `?`, Tab, `% Invalid input` with caret), prompts per mode, IP/VLAN/interface parsing helpers. Device-agnostic. |
| `ios.ts` | Switch engine (Lab 1): VLANs, trunks, STP, SVIs, CDP/LLDP, MAC table, console/VTY login. `SwitchState`, `COMMANDS`/`NO_COMMANDS`, `execCommand`, `evaluateLab`. |
| `router.ts` | Router engine (Labs 2–3): interfaces, OSPF (adjacencies, DR/BDR, routes, costs), ACLs (ordered evaluation, match counters), NAT (PAT/static, translation table, statistics), static routes, router-originated ping. `RouterState`, `ROUTER_COMMANDS`/`ROUTER_NO_COMMANDS`, `execRouterCommand`, `evaluateOspf`, `evaluateAclNat`. |
| `pc.ts` | Windows host (Lab 3 Admin PC): `C:\>` prompt, `ipconfig`, `ping`, `help`. Ping walks the real packet path through R1 (ingress ACL → NAT → egress ACL → return ACLs) and updates R1's counters. |
| `labs.ts` | Per-lab definitions: devices, topology layout, step lists, hints, and which evaluate function checks the lab. A lab is data, not a new engine. |
| `index.tsx` | The UI: dark workspace (Topology / CLI / Split tabs, Objective panel with Instructions/Hints/Solution, Start Lab sheet, Check my work modal, per-device terminal sessions). |

## Mobile / iPhone — keyboard-open behavior

The lab is built to stay usable while typing on a phone, where the virtual
keyboard takes ~half the screen and iOS has no Tab or arrow keys:

- **Keyboard-aware terminal.** A `visualViewport` listener watches for the
  keyboard (visual height < layout height − 120px). While it is open on a
  coarse-pointer device, the terminal pane is sized to exactly the visible
  height and scrolled to the top of the visible area, so the input sits just
  above the keyboard and the latest output sits right above the input. The
  view also switches to CLI-only (topology one tap away) and restores the
  previous view when the keyboard closes — unless the user picked another
  view while typing.
- **No iOS auto-zoom.** The input and its prompt never go below 16px on
  touch devices, whatever the terminal text size setting is (iOS zooms the
  page on focus below 16px).
- **No surprise keyboard.** The input is auto-focused on device/view
  changes on desktop only. On touch the keyboard opens only when the user
  taps the input (or Start Lab).
- **Helper key row (touch only).** Tab ↹ / ↑ / ↓ / ? buttons above the
  input, reusing the same completion and history code as the keyboard
  handler. They act on pointer-down with `preventDefault` so tapping them
  never dismisses the keyboard.
- **Current-step strip.** While the keyboard is open, a one-line strip at
  the top of the terminal shows the step you are on, with a Steps button
  that opens the Objective panel — the lab stays in sight while typing.
- **Viewport.** The page meta adds `interactive-widget=resizes-content`
  (Chrome/Android resizes the layout viewport with the keyboard; iOS
  ignores it and uses the visualViewport path above).
- **Static walkthrough** (`CcnaLabSection`): command/verify blocks already
  scroll horizontally in-pane; quiz reveal buttons are thumb-sized.

Verify on a real iPhone after any change here — the sandbox cannot open a
virtual keyboard, so the visualViewport path is code-verified only.

## Rules the engines follow

- **State is genuinely derived, not canned.** `show` outputs render from live
  state: OSPF neighbors appear only when both sides agree, routes only when
  an adjacency is FULL, NAT translations only when traffic created them,
  ACL counters only when a packet matched that entry.
- **Show outputs byte-match the static verify outputs** (in `CcnaLabSection`
  `LABS`) when the lab is fully configured — except where the static output
  is a traffic snapshot (ACL match counts, NAT hits/translations) or a
  pre-step snapshot (Lab 2's `[110/2]` becomes `[110/11]` after the cost-10
  step, honestly). Document such differences in the harness, don't fake them.
- **Unsupported-but-real commands say so** (`% "..." is a real IOS command,
  but it is not simulated in this lab.`) instead of `% Invalid input`.
- **Never fake a reply.** A ping succeeds only when a route/path exists in
  state. A `show` command for something unconfigured renders empty, not
  invented data.

## Adding a new lab

1. **Static content first.** Add the lab to `LABS` in
   `src/components/sections/CcnaLabSection/index.tsx` (steps with exact
   commands, verify outputs, quiz). The simulator's Solution tab reads the
   step command lists from there — one source of truth.
2. **Add a `LabDef` in `labs.ts`.** Give it: an id, heading, one-sentence
   scenario, intro, `devices` (id/kind/label/sublabel/clickable),
   `topologyColumns` (stacks of device ids and `{ link }` connectors),
   `steps` (title + hint each), 3 progressive `hints`, an `evaluate`
   function, and a `fresh` function returning the starting `LabState`.
   Reuse the switch/router/PC engines — a new lab does not need a new engine
   unless it needs a new device type or command family.
3. **Add commands if needed.** New IOS forms go in the relevant engine's
   `COMMANDS` / `NO_COMMANDS` tables (with `desc` so `?` help lists them).
   New `show` renderers go next to the other renderers and must derive from
   state. If a lab needs a new *kind* of state (e.g. DHCP pools, HSRP), add
   it to the device state type and the renderers — don't special-case it in
   the UI.
4. **Add step predicates.** Write an `evaluate<Lab>` function in the engine
   module that returns `{ done, missing[] }` per step, mirroring the static
   steps. Steps that span devices (Lab 2's symmetric steps) check every
   device; the missing strings name the device and the expected value.
5. **Wire the page.** In `content/pages/ccna-labs/<slug>.md`, add a
   `LabSimulatorSection` block with `lab: <id>` above the static
   `CcnaLabSection` block. Keep the static content intact.
6. **Test it.** Extend `~/workspace/goals/move-into-a-gnoc-or-network-engineer-role/hidden_files/lab-sim-tests/test.cjs`:
   run the full command sequence for the new lab, assert every step flips
   to done, assert the verify outputs byte-match the static ones, and assert
   the failure paths (wrong mode, incomplete command, ambiguous
   abbreviation, unconfigured path → no fake success). Run `node test.cjs`
   until green.
7. **Build, deploy, verify.** `npm run build` in `~/workspace/portfolio-build`
   (all pages must generate), deploy via the Netlify connector (rm the zip
   first, zip from inside the build dir), and curl the live page for the
   simulator markers.
