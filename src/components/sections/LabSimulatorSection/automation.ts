// Lab 16 — Automation / AI ops (concept lab for the CCNA v2.0
// automation and AI-operations domain). There is no real automation tool
// behind this lab: the workstation runs a tiny simulated config applier
// (`cfg`) that takes a config snippet, feeds its lines through the REAL
// switch/router engines — the same execCommand / execRouterCommand the
// interactive sessions use — and reports the exact diff between the
// before and after state. Nothing is faked: a snippet that says the wrong
// thing really configures the wrong thing, and `cfg verify` reads the
// live device state to catch it. That is the whole lesson: a generated
// config is only as good as the verification after it.
//
// Scripts are data (device + IOS command lines), never canned output:
// the diff is computed by snapshotting each device's canonical state
// before and after the apply, so an idempotent re-apply reports "no
// changes" because the state really did not change.

import { execCommand, freshCtx } from './ios';
import type { SwitchState } from './ios';
import type { Mode } from './ios-core';
import { execRouterCommand, freshCtx as freshRouterCtx, ospfNeighbors } from './router';
import type { RouterState } from './router';
import type { PcState } from './pc';

export interface CfgState {
    // Every script ever applied, in order (duplicates kept — step 4 wants
    // the baseline applied a second time, after the bad snippet).
    applied: string[];
    // The diff lines from the most recent apply.
    lastDiff: string[] | null;
    // Observed milestones (same pattern as Lab 7's DhcpHistory):
    // a `cfg verify` was run while the baseline was in place and clean.
    verifiedBaseline: boolean;
    // a `cfg verify` actually reported a native-VLAN mismatch.
    sawMismatchReport: boolean;
    // a `cfg verify` actually reported an OSPF network statement that
    // matches no interface.
    sawTypoReport: boolean;
}

export function freshCfgState(): CfgState {
    return { applied: [], lastDiff: null, verifiedBaseline: false, sawMismatchReport: false, sawTypoReport: false };
}

export interface AutomationScript {
    id: string;
    title: string;
    description: string;
    targets: { device: string; commands: string[] }[];
}

const BASELINE_COMMANDS = [
    'vlan 10',
    'name Sales',
    'vlan 20',
    'name Engineering',
    'vlan 99',
    'name Management',
    'exit',
    'interface gi0/1',
    'switchport mode trunk',
    'switchport trunk allowed vlan 10,20,99',
    'switchport trunk native vlan 99',
    'no shutdown',
    'end'
];

export const AUTOMATION_SCRIPTS: AutomationScript[] = [
    {
        id: 'baseline',
        title: 'VLAN + trunk baseline (good)',
        description:
            'VLANs 10 Sales, 20 Engineering, 99 Management, and a Gi0/1 trunk carrying all three with native VLAN 99. Applied to SW1 and SW2.',
        targets: [
            { device: 'SW1', commands: BASELINE_COMMANDS },
            { device: 'SW2', commands: BASELINE_COMMANDS }
        ]
    },
    {
        id: 'fix-native',
        title: 'Bad snippet: "fix" the native VLAN (wrong)',
        description:
            'A generated "fix" for a native-VLAN mismatch that does not exist: it sets SW1 Gi0/1 native to VLAN 1, breaking the trunk that the baseline built. Apply it, then run cfg verify and watch it get caught.',
        targets: [
            { device: 'SW1', commands: ['interface gi0/1', 'switchport trunk native vlan 1', 'end'] }
        ]
    },
    {
        id: 'ospf-starter-typo',
        title: 'OSPF starter with a typo (wrong)',
        description:
            'OSPF process 1 on R1 and R2, router-id from the loopback, the shared 10.0.0.0 link and each LAN in area 0 — except R1 advertises 192.168.9.0, a network that does not exist. One digit off; cfg verify is what finds it.',
        targets: [
            {
                device: 'R1',
                commands: [
                    'router ospf 1',
                    'router-id 1.1.1.1',
                    'network 10.0.0.0 0.0.0.255 area 0',
                    'network 192.168.9.0 0.0.0.255 area 0',
                    'end'
                ]
            },
            {
                device: 'R2',
                commands: [
                    'router ospf 1',
                    'router-id 2.2.2.2',
                    'network 10.0.0.0 0.0.0.255 area 0',
                    'network 192.168.2.0 0.0.0.255 area 0',
                    'end'
                ]
            }
        ]
    },
    {
        id: 'ospf-starter',
        title: 'OSPF starter, corrected (good)',
        description:
            'The same OSPF starter with the typo fixed: R1 advertises its real LAN, 192.168.1.0. Applying it removes the wrong network statement and adds the right one — the diff shows both lines.',
        targets: [
            {
                device: 'R1',
                commands: [
                    'router ospf 1',
                    'no network 192.168.9.0 0.0.0.255 area 0',
                    'network 192.168.1.0 0.0.0.255 area 0',
                    'end'
                ]
            },
            {
                device: 'R2',
                commands: ['router ospf 1', 'network 192.168.2.0 0.0.0.255 area 0', 'end']
            }
        ]
    }
];

export function findScript(id: string): AutomationScript | undefined {
    return AUTOMATION_SCRIPTS.find((s) => s.id === id);
}

// --- Canonical state snapshots ------------------------------------------------
// One line per fact the scripts can change. The diff is the set difference
// of these lines before and after an apply — derived, never canned.

function snapshotSwitch(sw: SwitchState): string[] {
    const lines: string[] = [];
    for (const vlan of Object.keys(sw.vlans)
        .map(Number)
        .sort((a, b) => a - b)) {
        if (vlan === 1 || vlan === 1002 || vlan === 1003) {
            continue;
        }
        lines.push(`vlan ${vlan} ${sw.vlans[vlan].name ?? ''}`.trimEnd());
    }
    for (const name of Object.keys(sw.interfaces).sort()) {
        const i = sw.interfaces[name];
        lines.push(
            `${name} mode ${i.mode} allowed ${i.trunkAllowed === 'all' ? 'all' : i.trunkAllowed.join(',')} native ${i.nativeVlan} ${i.shutdown ? 'shutdown' : 'no shutdown'}`
        );
    }
    return lines;
}

function ipToInt(ip: string): number {
    return ip.split('.').reduce((acc, part) => (acc << 8) + parseInt(part, 10), 0) >>> 0;
}

function snapshotRouter(rt: RouterState): string[] {
    const lines: string[] = [];
    if (rt.ospf) {
        lines.push(`router ospf ${rt.ospf.processId}`);
        if (rt.ospf.routerId) {
            lines.push(` router-id ${rt.ospf.routerId}`);
        }
        for (const n of rt.ospf.networks) {
            lines.push(` network ${n.network} ${n.wildcard} area ${n.area}`);
        }
    }
    return lines;
}

function diffLines(before: string[], after: string[]): string[] {
    const removed = before.filter((l) => !after.includes(l));
    const added = after.filter((l) => !before.includes(l));
    return [...removed.map((l) => `  - ${l}`), ...added.map((l) => `  + ${l}`)];
}

// --- The applier ---------------------------------------------------------------

function runSwitchCommands(
    sw: SwitchState,
    all: Record<string, SwitchState>,
    commands: string[]
): string[] {
    const errors: string[] = [];
    let mode: Mode = 'config';
    let ctx = freshCtx();
    for (const raw of commands) {
        const res = execCommand({ dev: sw, all, mode, ctx, pendingAuth: false, pendingConsole: false, raw });
        mode = res.nextMode;
        ctx = res.nextCtx;
        for (const line of res.out) {
            if (line.startsWith('%')) {
                errors.push(`${sw.id}: ${line}`);
            }
        }
    }
    return errors;
}

function runRouterCommands(
    rt: RouterState,
    all: Record<string, RouterState>,
    commands: string[]
): string[] {
    const errors: string[] = [];
    let mode: Mode = 'config';
    let ctx = freshRouterCtx();
    for (const raw of commands) {
        const res = execRouterCommand({ dev: rt, all, mode, ctx, pendingAuth: false, pendingConsole: false, raw });
        mode = res.nextMode;
        ctx = res.nextCtx;
        for (const line of res.out) {
            if (line.startsWith('%')) {
                errors.push(`${rt.id}: ${line}`);
            }
        }
    }
    return errors;
}

export function applyScript(
    pc: PcState,
    switches: Record<string, SwitchState>,
    routers: Record<string, RouterState>,
    script: AutomationScript
): string[] {
    const out: string[] = [`Applying ${script.id} (${script.title})...`];
    const diff: string[] = [];
    for (const target of script.targets) {
        const sw = switches[target.device];
        const rt = routers[target.device];
        if (sw) {
            const before = snapshotSwitch(sw);
            const errors = runSwitchCommands(sw, switches, target.commands);
            out.push(...errors);
            const after = snapshotSwitch(sw);
            const d = diffLines(before, after);
            if (d.length) {
                diff.push(`${sw.id}:`, ...d);
            }
        } else if (rt) {
            const before = snapshotRouter(rt);
            const errors = runRouterCommands(rt, routers, target.commands);
            out.push(...errors);
            const after = snapshotRouter(rt);
            const d = diffLines(before, after);
            if (d.length) {
                diff.push(`${rt.id}:`, ...d);
            }
        } else {
            out.push(`% ${target.device}: no such device in this lab.`);
        }
    }
    if (diff.length === 0) {
        out.push('No changes — every target already matches this script.');
    } else {
        out.push('Diff:', ...diff);
    }
    const cfg = pc.cfgState ?? (pc.cfgState = freshCfgState());
    cfg.applied.push(script.id);
    cfg.lastDiff = diff.length ? diff : [];
    return out;
}

// --- Verification ----------------------------------------------------------------

export function baselineOk(switches: Record<string, SwitchState>): boolean {
    for (const id of ['SW1', 'SW2']) {
        const sw = switches[id];
        if (!sw) {
            return false;
        }
        const names: Record<number, string> = { 10: 'Sales', 20: 'Engineering', 99: 'Management' };
        for (const [vlan, name] of Object.entries(names)) {
            if (sw.vlans[Number(vlan)]?.name !== name) {
                return false;
            }
        }
        const gi = sw.interfaces['Gi0/1'];
        if (!gi || gi.mode !== 'trunk' || gi.shutdown || gi.nativeVlan !== 99) {
            return false;
        }
        const allowed = gi.trunkAllowed === 'all' ? null : [...gi.trunkAllowed].sort((a, b) => a - b);
        if (!allowed || allowed.join(',') !== '10,20,99') {
            return false;
        }
    }
    return true;
}

function ospfNetworkMatchesInterface(rt: RouterState, network: string, wildcard: string): boolean {
    const w = ipToInt(wildcard);
    const net = ipToInt(network) & ~w;
    for (const iface of Object.values(rt.interfaces)) {
        if (!iface.ip || iface.shutdown) {
            continue;
        }
        if ((ipToInt(iface.ip) & ~w) === net) {
            return true;
        }
    }
    return false;
}

export function verifyAutomation(
    pc: PcState,
    switches: Record<string, SwitchState>,
    routers: Record<string, RouterState>
): string[] {
    const cfg = pc.cfgState ?? (pc.cfgState = freshCfgState());
    const findings: string[] = [];
    const sw1 = switches['SW1'];
    const sw2 = switches['SW2'];
    if (sw1 && sw2) {
        const g1 = sw1.interfaces['Gi0/1'];
        const g2 = sw2.interfaces['Gi0/1'];
        if (g1 && g2 && g1.mode === 'trunk' && g2.mode === 'trunk') {
            if (g1.nativeVlan !== g2.nativeVlan) {
                findings.push(
                    `Native VLAN mismatch on the SW1-SW2 trunk: SW1 Gi0/1 native ${g1.nativeVlan}, SW2 Gi0/1 native ${g2.nativeVlan}. Tagged traffic for the native VLAN leaks untagged on one side.`
                );
                cfg.sawMismatchReport = true;
            }
            const a1 = g1.trunkAllowed === 'all' ? 'all' : [...g1.trunkAllowed].sort((a, b) => a - b).join(',');
            const a2 = g2.trunkAllowed === 'all' ? 'all' : [...g2.trunkAllowed].sort((a, b) => a - b).join(',');
            if (a1 !== a2) {
                findings.push(`Trunk allowed-VLAN mismatch on Gi0/1: SW1 allows ${a1}, SW2 allows ${a2}. VLANs allowed on one end only will not cross the trunk.`);
            }
        }
    }
    for (const rt of Object.values(routers)) {
        if (!rt.ospf) {
            continue;
        }
        for (const n of rt.ospf.networks) {
            if (!ospfNetworkMatchesInterface(rt, n.network, n.wildcard)) {
                findings.push(
                    `${rt.id}: OSPF network ${n.network} ${n.wildcard} area ${n.area} matches no interface — this statement will never advertise anything. Check the address for a typo.`
                );
                cfg.sawTypoReport = true;
            }
        }
    }
    if (findings.length === 0) {
        if (baselineOk(switches)) {
            cfg.verifiedBaseline = true;
        }
        return ['All checks passed.'];
    }
    return ['Verification found problems:', ...findings.map((f) => `  ! ${f}`)];
}

// --- The `cfg` command -----------------------------------------------------------

export function execCfgCommand(
    pc: PcState,
    switches: Record<string, SwitchState>,
    routers: Record<string, RouterState>,
    args: string[]
): string[] {
    const sub = (args[0] ?? '').toLowerCase();
    if (sub === '' || sub === 'help') {
        return [
            'cfg — simulated config applier (Lab 16 concept tool, not a real automation system)',
            '  cfg scripts            list the config snippets available in this lab',
            '  cfg show <script>      print a snippet before you apply it',
            '  cfg apply <script>     apply a snippet and show the exact diff',
            '  cfg diff               show the diff from the last apply',
            '  cfg verify             check the live device state for what the snippet broke'
        ];
    }
    if (sub === 'scripts') {
        const lines = ['Available config scripts:'];
        for (const s of AUTOMATION_SCRIPTS) {
            lines.push(`  ${s.id.padEnd(18)} ${s.title}`);
            lines.push(`  ${''.padEnd(18)} ${s.description}`);
        }
        return lines;
    }
    if (sub === 'show') {
        const script = findScript((args[1] ?? '').toLowerCase());
        if (!script) {
            return [`% No script named "${args[1] ?? ''}". Run "cfg scripts" for the list.`];
        }
        const lines = [`${script.id} — ${script.title}`, `  ${script.description}`, ''];
        for (const t of script.targets) {
            lines.push(`${t.device}:`);
            for (const c of t.commands) {
                lines.push(`  ${c}`);
            }
        }
        return lines;
    }
    if (sub === 'apply') {
        const script = findScript((args[1] ?? '').toLowerCase());
        if (!script) {
            return [`% No script named "${args[1] ?? ''}". Run "cfg scripts" for the list.`];
        }
        return applyScript(pc, switches, routers, script);
    }
    if (sub === 'diff') {
        const cfg = pc.cfgState;
        if (!cfg || cfg.lastDiff === null) {
            return ['No config applied yet — run "cfg apply <script>" first.'];
        }
        if (cfg.lastDiff.length === 0) {
            return ['Last apply made no changes.'];
        }
        return ['Diff from the last apply:', ...cfg.lastDiff];
    }
    if (sub === 'verify') {
        return verifyAutomation(pc, switches, routers);
    }
    return [`% Unknown cfg subcommand "${sub}". Run "cfg" for usage.`];
}

// --- Lab steps / evaluator ---------------------------------------------------------

export const LAB_STEPS_AUTOMATION = [
    { title: 'Apply the baseline', hint: 'Run "cfg scripts", read the baseline with "cfg show baseline", then "cfg apply baseline". The diff is the proof: every VLAN and the trunk, on both switches.' },
    { title: 'Verify the baseline', hint: 'Run "cfg verify" while the baseline is in place — then confirm it with the real show commands on SW1: "show vlan brief" and "show interfaces trunk".' },
    { title: 'Apply the bad snippet — and catch it', hint: 'Run "cfg apply fix-native", then "cfg verify". The applier did exactly what the snippet said; the verification is what tells you it was wrong.' },
    { title: 'Repair by re-applying the baseline', hint: 'The fix for a bad generated snippet is the known-good one: "cfg apply baseline" again. Watch the diff — the native VLAN goes back to 99.' },
    { title: 'Fix the typo’d OSPF snippet', hint: 'Run "cfg apply ospf-starter-typo", then "cfg verify" to catch the 192.168.9.0 typo, then "cfg apply ospf-starter" and verify again. The last step is "show ip ospf neighbor" on R1 — the adjacency is the real proof.' }
];

function ospfCorrect(rt: RouterState | undefined, lan: string): boolean {
    if (!rt?.ospf) {
        return false;
    }
    const nets = rt.ospf.networks.map((n) => n.network);
    return nets.includes('10.0.0.0') && nets.includes(lan) && !nets.includes('192.168.9.0');
}

export function evaluateAutomation(
    pc: PcState,
    switches: Record<string, SwitchState>,
    routers: Record<string, RouterState>
): { title: string; done: boolean; missing: string[] }[] {
    const cfg = pc.cfgState ?? freshCfgState();
    const ok = baselineOk(switches);
    const baselineCount = cfg.applied.filter((a) => a === 'baseline').length;
    const r1 = routers['R1'];
    const r2 = routers['R2'];
    const adjacent = r1 ? ospfNeighbors(r1, routers).length > 0 : false;
    const steps: { title: string; done: boolean; missing: string[] }[] = [
        {
            title: LAB_STEPS_AUTOMATION[0].title,
            // Milestone, not live state: step 3 deliberately breaks the
            // baseline again, so "applied and verified clean" is the
            // memory of step 1, not "still in place right now".
            done: cfg.applied.includes('baseline') && (ok || cfg.verifiedBaseline),
            missing: !cfg.applied.includes('baseline')
                ? ['run "cfg apply baseline"']
                : !ok && !cfg.verifiedBaseline
                  ? ['baseline state is not in place on both switches — check "show vlan brief" and "show interfaces trunk"']
                  : []
        },
        {
            title: LAB_STEPS_AUTOMATION[1].title,
            done: cfg.verifiedBaseline,
            missing: cfg.verifiedBaseline ? [] : ['run "cfg verify" while the baseline is in place and clean']
        },
        {
            title: LAB_STEPS_AUTOMATION[2].title,
            // Milestone again: step 4 repairs the mismatch, so the step is
            // "applied the bad snippet and verify reported it", not "the
            // mismatch is still present right now".
            done: cfg.applied.includes('fix-native') && cfg.sawMismatchReport,
            missing: [
                ...(!cfg.applied.includes('fix-native') ? ['run "cfg apply fix-native"'] : []),
                ...(!cfg.sawMismatchReport ? ['run "cfg verify" while the mismatch is present so it gets reported'] : [])
            ]
        },
        {
            title: LAB_STEPS_AUTOMATION[3].title,
            done: baselineCount >= 2 && ok,
            missing: [
                ...(baselineCount < 2 ? ['re-apply the baseline with "cfg apply baseline"'] : []),
                ...(!ok ? ['baseline state is not back in place on both switches'] : [])
            ]
        },
        {
            title: LAB_STEPS_AUTOMATION[4].title,
            done: cfg.sawTypoReport && ospfCorrect(r1, '192.168.1.0') && ospfCorrect(r2, '192.168.2.0') && adjacent,
            missing: [
                ...(!cfg.sawTypoReport ? ['apply "ospf-starter-typo" and run "cfg verify" so the typo gets reported'] : []),
                ...(!ospfCorrect(r1, '192.168.1.0') ? ['R1 does not have the corrected OSPF networks (10.0.0.0 + 192.168.1.0, no 192.168.9.0) — run "cfg apply ospf-starter"'] : []),
                ...(!ospfCorrect(r2, '192.168.2.0') ? ['R2 does not have the corrected OSPF networks (10.0.0.0 + 192.168.2.0) — run "cfg apply ospf-starter"'] : []),
                ...(!adjacent ? ['no OSPF adjacency on R1 yet — check "show ip ospf neighbor"'] : [])
            ]
        }
    ];
    return steps;
}
