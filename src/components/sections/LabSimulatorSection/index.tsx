// Lab simulator — WittyWorkspace-style dark workspace.
//
// A dark panel on the (light) lab page: Topology / CLI / Split tabs, an
// Objective panel (Instructions / Hints / Solution + the auto-checking step
// checklist), a Start Lab sheet, a Check my work modal, and per-device
// terminal sessions with the input line INSIDE the terminal pane.
//
// Design notes (what was matched vs deliberately left out):
//   Matched: dark shell, Topology/CLI tabs, Objective dropdown with the
//   three tabs, progressive hints, Check my work modal with a binary
//   verdict, Start Lab sheet, zoom + pan on the topology, per-device
//   sessions, input inside the terminal, Reset lab + Interface labels +
//   Terminal text size in the More menu, Report an issue.
//   Kept (better than Harbor): the auto-checking step checklist and a
//   per-item missing list in the Check my work modal.
//   Left out: Detached console presentation, "Rate this lab", account-ish
//   menu items (My saved labs etc.), packet simulation, SSH-only access
//   (our devices keep direct consoles), Witty's brand/name/copy.
//   Mobile: the topology scrolls horizontally inside the panel, the
//   terminal scrolls horizontally in-pane, tabs stay tappable.
//   iPhone (keyboard open): the terminal is keyboard-aware — visualViewport
//   shrinks it to the visible area and pins the input just above the
//   keyboard, the view switches to CLI-only (topology one tap away), the
//   input is never smaller than 16px (no iOS auto-zoom on focus), the
//   keyboard is never auto-popped on touch, a Tab / history / ? key row
//   covers what the iOS keyboard lacks, and a one-line current-step strip
//   keeps the lab in sight while typing.

import * as React from 'react';
import Link from 'next/link';

import Section from '../Section';
import {
    LAB_DEFS,
    buildCrossMap,
    cloneLabState,
    deviceDisplayName,
    labWalkthrough
} from './labs';
import type { LabDef, LabId, LabState } from './labs';
import {
    COMMANDS,
    Mode,
    ModeCtx,
    completeInput,
    execCommand,
    freshCtx,
    promptFor,
    sessionStartLines,
    sessionStartRequiresAuth
} from './ios';
import {
    ROUTER_COMMANDS,
    ROUTER_NO_COMMANDS,
    execRouterCommand,
    sessionStartLinesRouter,
    sessionStartRequiresAuthRouter
} from './router';
import {
    completeWlcInput,
    execWlcCommand,
    sessionStartLinesWlc,
    wlcPrompt
} from './wlc';
import { NO_COMMANDS } from './ios';
import { completePcInput, execPcCommand, pcPrompt } from './pc';

type TermLine = { text: string; kind: 'echo' | 'out' | 'err' | 'banner' };

type Session = {
    mode: Mode;
    ctx: ModeCtx;
    lines: TermLine[];
    history: string[];
    histIdx: number;
    pendingAuth: boolean;
    pendingConsole: boolean;
    // A telnet/SSH login in progress on a PC (Lab 12): the next input
    // answers the remote Username: or Password: prompt.
    pendingRemote: 'username' | 'password' | null;
};

const MAX_LINES = 600;

function classify(text: string): 'out' | 'err' {
    const t = text.trim();
    if (t.startsWith('%') || t.startsWith('^') || t === 'Access denied' || t.startsWith("'")) {
        return 'err';
    }
    return 'out';
}

function pcStartLines(): string[] {
    return ['Microsoft Windows [Version 10.0.19045.0]', '(c) Microsoft Corporation. All rights reserved.'];
}

function freshSessions(def: LabDef, state: LabState): Record<string, Session> {
    const out: Record<string, Session> = {};
    for (const meta of def.devices) {
        if (!meta.clickable) {
            continue;
        }
        let start: string[] = [];
        if (meta.kind === 'switch') {
            start = sessionStartLines(state.switches[meta.id], false);
        } else if (meta.kind === 'router') {
            start = sessionStartLinesRouter(state.routers[meta.id], false, def.heading);
        } else if (meta.kind === 'wlc') {
            start = sessionStartLinesWlc(state.wlcs![meta.id]);
        } else if (meta.kind === 'pc') {
            start = pcStartLines();
        }
        out[meta.id] = {
            mode: 'user',
            ctx: freshCtx(),
            lines: start.map((text) => ({ text, kind: 'banner' as const })),
            history: [],
            histIdx: 0,
            pendingAuth: false,
            pendingConsole: false,
            pendingRemote: null
        };
    }
    return out;
}

function modeLabel(sess: Session, kind: string): string {
    if (kind === 'pc') {
        return 'Windows';
    }
    if (kind === 'wlc') {
        return 'WLC CLI';
    }
    switch (sess.mode) {
        case 'user':
            return 'user EXEC';
        case 'priv':
            return 'privileged EXEC';
        case 'config':
            return 'global config';
        case 'config-if':
            return 'interface config';
        case 'config-if-range':
            return 'interface range config';
        case 'config-vlan':
            return 'VLAN config';
        case 'config-line':
            return 'line config';
        case 'config-router':
            return 'router config';
        case 'config-subif':
            return 'subinterface config';
        default:
            return sess.mode;
    }
}

export default function LabSimulatorSection(props) {
    const { elementId, colors, styles = {}, title, subtitle, lab } = props;
    const labId = (lab as LabId) || 'vlans';
    // Fallback def keeps the hooks below unconditional; unknown labs return
    // the "coming soon" block after the hooks (hooks must not follow a
    // conditional return).
    const defKnown = labId in LAB_DEFS;
    const def: LabDef = LAB_DEFS[labId] ?? LAB_DEFS.vlans;

    const [labState, setLabState] = React.useState<LabState>(() => def?.fresh() ?? LAB_DEFS.vlans.fresh());
    const [sessions, setSessions] = React.useState<Record<string, Session>>(() =>
        def ? freshSessions(def, def.fresh()) : freshSessions(LAB_DEFS.vlans, LAB_DEFS.vlans.fresh())
    );
    const firstClickable = def?.devices.find((d) => d.clickable)?.id ?? 'SW1';
    const [active, setActive] = React.useState<string>(firstClickable);
    const [view, setView] = React.useState<'topology' | 'cli' | 'split'>('split');
    const [started, setStarted] = React.useState(false);
    const [objectiveOpen, setObjectiveOpen] = React.useState(false);
    const [objectivePinned, setObjectivePinned] = React.useState(true);
    const [objTab, setObjTab] = React.useState<'instructions' | 'hints' | 'solution'>('instructions');
    const [hintsShown, setHintsShown] = React.useState(1);
    const [checkOpen, setCheckOpen] = React.useState(false);
    const [checkResult, setCheckResult] = React.useState<{ done: boolean; missing: string[] } | null>(null);
    const [menuOpen, setMenuOpen] = React.useState(false);
    const [showLabels, setShowLabels] = React.useState(true);
    const [fontSize, setFontSize] = React.useState(13);
    const [resetArmed, setResetArmed] = React.useState(false);
    const [selected, setSelected] = React.useState<string | null>(null);
    const [zoom, setZoom] = React.useState(100);
    const [pan, setPan] = React.useState({ x: 0, y: 0 });
    const [input, setInput] = React.useState('');
    const outputRef = React.useRef<HTMLDivElement>(null);
    const inputRef = React.useRef<HTMLInputElement>(null);
    // Mobile / iPhone keyboard state: `isTouch` marks coarse-pointer devices
    // (phones/tablets), `kbOpen` tracks the iOS keyboard via visualViewport,
    // and `termHeight` is the terminal's keyboard-fitted height in px (null
    // = the CSS h-[480px]/h-[640px] heights). `prevViewRef` remembers the
    // workspace view the keyboard forced out of, so it can be restored when
    // the keyboard closes.
    const [isTouch, setIsTouch] = React.useState(false);
    const [kbOpen, setKbOpen] = React.useState(false);
    const [termHeight, setTermHeight] = React.useState<number | null>(null);
    const terminalPaneRef = React.useRef<HTMLDivElement>(null);
    const prevViewRef = React.useRef<'topology' | 'cli' | 'split'>('split');
    const viewRef = React.useRef(view);
    React.useEffect(() => {
        viewRef.current = view;
    }, [view]);
    React.useEffect(() => {
        setIsTouch(window.matchMedia('(pointer: coarse)').matches);
    }, []);
    const dragRef = React.useRef<{ x: number; y: number; px: number; py: number; moved: boolean } | null>(null);
    const suppressClickRef = React.useRef(false);

    const activeMeta = def.devices.find((d) => d.id === active);
    const session = sessions[active] ?? freshSessions(def, labState)[active];
    const steps = React.useMemo(() => def.evaluate(labState), [def, labState]);
    const doneCount = steps.filter((s) => s.done).length;
    const allDone = doneCount === steps.length && steps.length > 0;
    const walkthrough = labWalkthrough(labId);

    const promptForActive = (): string => {
        if (!activeMeta) {
            return '';
        }
        if (session.pendingRemote === 'username') {
            return 'Username:';
        }
        if (session.pendingRemote === 'password') {
            return 'Password:';
        }
        if (activeMeta.kind === 'pc') {
            return pcPrompt(labState.pcs[active]);
        }
        if (activeMeta.kind === 'wlc') {
            return wlcPrompt(labState.wlcs![active]);
        }
        if (activeMeta.kind === 'switch') {
            return promptFor(labState.switches[active].hostname, session.mode);
        }
        if (activeMeta.kind === 'router') {
            return promptFor(labState.routers[active].hostname, session.mode);
        }
        return '';
    };

    React.useEffect(() => {
        const el = outputRef.current;
        if (el) {
            el.scrollTop = el.scrollHeight;
        }
    }, [session.lines, active, view]);

    React.useEffect(() => {
        // Desktop only: on a phone the keyboard must never pop open just
        // because the device or view changed — the user taps the input when
        // they are ready to type.
        if (isTouch) {
            return;
        }
        inputRef.current?.focus();
    }, [active, view, started, isTouch]);

    // iPhone keyboard handling via visualViewport. When the keyboard opens,
    // iOS shrinks the visual viewport but not the layout viewport, so a
    // fixed-height terminal would slide its input under the keyboard. On
    // touch devices we instead: switch to CLI-only (topology stays one tap
    // away), scroll the terminal to the top of the visible area, and size
    // it to exactly the visible height — input lands just above the
    // keyboard, latest output right above the input. On close, the height
    // clears and the previous view comes back (unless the user picked a
    // different view while typing).
    React.useEffect(() => {
        const vv = window.visualViewport;
        if (!vv) {
            return;
        }
        let wasOpen = false;
        const onChange = () => {
            const open = vv.height < window.innerHeight - 120;
            setKbOpen(open);
            if (!isTouch) {
                return;
            }
            const term = terminalPaneRef.current;
            if (open) {
                if (!wasOpen) {
                    if (viewRef.current !== 'cli') {
                        prevViewRef.current = viewRef.current;
                        setView('cli');
                    }
                    if (term) {
                        const rect = term.getBoundingClientRect();
                        window.scrollTo({ top: window.scrollY + rect.top - vv.offsetTop, behavior: 'auto' });
                        window.setTimeout(() => {
                            setTermHeight(Math.max(240, Math.round(vv.height)));
                        }, 60);
                    }
                } else if (term) {
                    // Keyboard height changed (predictive row, emoji board…).
                    setTermHeight(Math.max(240, Math.round(vv.height)));
                }
            } else if (wasOpen) {
                setTermHeight(null);
                if (viewRef.current === 'cli') {
                    setView(prevViewRef.current);
                }
            }
            wasOpen = open;
        };
        vv.addEventListener('resize', onChange);
        vv.addEventListener('scroll', onChange);
        return () => {
            vv.removeEventListener('resize', onChange);
            vv.removeEventListener('scroll', onChange);
        };
    }, [isTouch]);

    const switchTo = (id: string) => {
        setActive(id);
        setSelected(id);
        setInput('');
        if (!objectivePinned) {
            setObjectiveOpen(false);
        }
    };

    const runRaw = (raw: string) => {
        const meta = activeMeta;
        if (!meta || !meta.clickable) {
            return;
        }
        const sess = sessions[active];
        const draft = cloneLabState(labState);
        // The cross-device view (Lab 17): every device in the lab, built
        // from the draft state before the command runs, so the engines see
        // each other for CDP, link state, and the switch ping.
        const cross = buildCrossMap(draft);
        const masking = sess.pendingAuth || sess.pendingConsole || sess.pendingRemote === 'password';
        const promptText = promptForActive();
        const echoText =
            sess.pendingRemote === 'username'
                ? `Username: ${raw}`
                : masking
                  ? `Password: ${'*'.repeat(raw.length)}`
                  : `${promptText} ${raw}`;
        let newLines: TermLine[] = [...sess.lines, { text: echoText, kind: 'echo' }];
        let nextMode = sess.mode;
        let nextCtx = sess.ctx;
        let nextPendingAuth = false;
        let nextPendingConsole = false;
        let nextPendingRemote: 'username' | 'password' | null = null;
        let closed = false;
        let cleared = false;

        if (meta.kind === 'switch') {
            const res = execCommand({
                dev: draft.switches[active],
                all: draft.switches,
                mode: sess.mode,
                ctx: sess.ctx,
                pendingAuth: sess.pendingAuth,
                pendingConsole: sess.pendingConsole,
                raw,
                cross
            });
            for (const t of res.out) {
                newLines.push({ text: t, kind: classify(t) });
            }
            nextMode = res.nextMode;
            nextCtx = res.nextCtx;
            nextPendingAuth = res.pendingAuth;
            nextPendingConsole = res.pendingConsole;
            closed = res.closeSession;
        } else if (meta.kind === 'router') {
            const res = execRouterCommand({
                dev: draft.routers[active],
                all: draft.routers,
                mode: sess.mode,
                ctx: sess.ctx,
                pendingAuth: sess.pendingAuth,
                pendingConsole: sess.pendingConsole,
                raw,
                cross
            });
            for (const t of res.out) {
                newLines.push({ text: t, kind: classify(t) });
            }
            nextMode = res.nextMode;
            nextCtx = res.nextCtx;
            nextPendingAuth = res.pendingAuth;
            nextPendingConsole = res.pendingConsole;
            closed = res.closeSession;
        } else if (meta.kind === 'wlc') {
            const res = execWlcCommand({
                dev: draft.wlcs![active],
                switches: draft.switches,
                raw
            });
            for (const t of res.out) {
                newLines.push({ text: t, kind: classify(t) });
            }
            closed = res.closeSession;
        } else if (meta.kind === 'pc') {
            const pc = draft.pcs[active];
            // Switch-attached PCs (Labs 4 & 6) ping through the switch path,
            // so the PC engine gets the switches and PCs too; Lab 3's PC
            // ignores them and walks the router path as before. HSRP PCs
            // (Lab 8) need every router to find the active one, so the
            // whole routers map goes along as well. Lab 12 remote logins
            // pass the pending stage back so the UI prompts for the
            // username/password; `enable` inside a remote session passes
            // its pendingAuth back the same way.
            const res = execPcCommand({
                pc,
                router: draft.routers[pc.routerId],
                routers: draft.routers,
                switches: draft.switches,
                pcs: draft.pcs,
                wlcs: draft.wlcs,
                pendingAuth: sess.pendingAuth,
                pendingRemote: sess.pendingRemote,
                raw
            });
            for (const t of res.out) {
                newLines.push({ text: t, kind: classify(t) });
            }
            closed = res.closeSession;
            cleared = res.clear;
            nextPendingAuth = res.pendingAuth ?? false;
            nextPendingRemote = res.pendingRemote ?? null;
        }

        newLines = newLines.slice(-MAX_LINES);
        let nextSession: Session;
        if (cleared) {
            nextSession = { ...sess, lines: [], history: sess.history, histIdx: sess.history.length, pendingAuth: false, pendingConsole: false, pendingRemote: null };
        } else if (closed) {
            // Console closed: reconnect with the banner, and ask for the
            // console password first if one is configured on this device.
            const reopened: TermLine[] = [...newLines];
            let requiresAuth = false;
            if (meta.kind === 'switch') {
                for (const t of sessionStartLines(draft.switches[active], true)) {
                    reopened.push({ text: t, kind: 'banner' });
                }
                requiresAuth = sessionStartRequiresAuth(draft.switches[active]);
            } else if (meta.kind === 'router') {
                for (const t of sessionStartLinesRouter(draft.routers[active], true, def.heading)) {
                    reopened.push({ text: t, kind: 'banner' });
                }
                requiresAuth = sessionStartRequiresAuthRouter(draft.routers[active]);
            } else if (meta.kind === 'wlc') {
                for (const t of sessionStartLinesWlc(draft.wlcs![active])) {
                    reopened.push({ text: t, kind: 'banner' });
                }
            } else {
                for (const t of pcStartLines()) {
                    reopened.push({ text: t, kind: 'banner' });
                }
            }
            nextSession = {
                mode: 'user',
                ctx: freshCtx(),
                lines: reopened.slice(-MAX_LINES),
                history: sess.history,
                histIdx: sess.history.length,
                pendingAuth: false,
                pendingConsole: requiresAuth,
                pendingRemote: null
            };
        } else {
            nextSession = {
                mode: nextMode,
                ctx: nextCtx,
                lines: newLines,
                history: sess.history,
                histIdx: sess.history.length,
                pendingAuth: nextPendingAuth,
                pendingConsole: nextPendingConsole,
                pendingRemote: nextPendingRemote
            };
        }
        setLabState(draft);
        setSessions((prev) => ({ ...prev, [active]: nextSession }));
        setCheckResult(null);
    };

    const onSubmit = () => {
        const raw = input;
        const sess = sessions[active];
        if (raw.trim() === '' && !sess.pendingAuth && !sess.pendingConsole && !sess.pendingRemote) {
            // Empty line: just reprint the prompt.
            setSessions((prev) => {
                const s = prev[active];
                const p = promptForActive();
                return {
                    ...prev,
                    [active]: { ...s, lines: [...s.lines, { text: p, kind: 'echo' as const }].slice(-MAX_LINES) }
                };
            });
            setInput('');
            return;
        }
        setSessions((prev) => {
            const s = prev[active];
            const history = raw.trim() === '' || s.history[s.history.length - 1] === raw ? s.history : [...s.history, raw];
            return { ...prev, [active]: { ...s, history, histIdx: history.length } };
        });
        runRaw(raw);
        setInput('');
    };

    // History + completion, shared by the keyboard handler and the mobile
    // helper-key row (iOS keyboards have no Tab or arrow keys).
    const historyUp = () => {
        setSessions((prev) => {
            const s = prev[active];
            if (s.history.length === 0) {
                return prev;
            }
            const idx = Math.max(0, s.histIdx - 1);
            setInput(s.history[idx] ?? '');
            return { ...prev, [active]: { ...s, histIdx: idx } };
        });
    };
    const historyDown = () => {
        setSessions((prev) => {
            const s = prev[active];
            const idx = Math.min(s.history.length, s.histIdx + 1);
            setInput(idx >= s.history.length ? '' : s.history[idx]);
            return { ...prev, [active]: { ...s, histIdx: idx } };
        });
    };
    const doTabComplete = () => {
        const meta = activeMeta;
        if (!meta) {
            return;
        }
        let res: { completed: string } | { options: string[] } | null = null;
        if (meta.kind === 'switch') {
            res = completeInput(COMMANDS, NO_COMMANDS, session.mode, input);
        } else if (meta.kind === 'router') {
            res = completeInput(ROUTER_COMMANDS, ROUTER_NO_COMMANDS, session.mode, input);
        } else if (meta.kind === 'wlc') {
            res = completeWlcInput(input);
        } else if (meta.kind === 'pc') {
            res = completePcInput(input, labState.pcs[active]?.wireless ?? false, labState.pcs[active]?.automation ?? false);
        }
        if (!res) {
            return;
        }
        if ('completed' in res) {
            setInput(res.completed);
        } else {
            setSessions((prev) => {
                const s = prev[active];
                return {
                    ...prev,
                    [active]: {
                        ...s,
                        lines: [...s.lines, ...res.options.map((o) => ({ text: `  ${o}`, kind: 'out' as const }))].slice(-MAX_LINES)
                    }
                };
            });
        }
    };

    const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            onSubmit();
            return;
        }
        if (e.key === 'ArrowUp') {
            e.preventDefault();
            historyUp();
            return;
        }
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            historyDown();
            return;
        }
        if (e.key === 'Tab') {
            e.preventDefault();
            doTabComplete();
        }
    };

    const checkWork = () => {
        const evals = def.evaluate(labState);
        const missing = evals.flatMap((ev) => ev.missing);
        setCheckResult({ done: missing.length === 0, missing });
        setCheckOpen(true);
    };

    const resetLab = () => {
        if (!resetArmed) {
            setResetArmed(true);
            window.setTimeout(() => setResetArmed(false), 3000);
            return;
        }
        const fresh = def.fresh();
        setLabState(fresh);
        setSessions(freshSessions(def, fresh));
        setActive(firstClickable);
        setSelected(null);
        setCheckResult(null);
        setCheckOpen(false);
        setResetArmed(false);
        setMenuOpen(false);
        setInput('');
    };

    // Devices whose session holds more than the start banner — their work is
    // kept, and the terminal header says so (U11: switching never loses it).
    const savedSessions = def.devices
        .filter((d) => d.clickable && d.id !== active && sessions[d.id] && sessions[d.id].lines.length > 3)
        .map((d) => deviceDisplayName(labState, d));

    const deviceNode = (id: string) => {
        const meta = def.devices.find((d) => d.id === id);
        if (!meta) {
            return null;
        }
        const isSelected = selected === id;
        const isActive = active === id;
        const name = deviceDisplayName(labState, meta);
        const icon = meta.kind === 'pc' ? '▣' : meta.kind === 'router' ? '◉' : meta.kind === 'switch' ? '▤' : meta.kind === 'wlc' ? '◍' : '☁';
        const inner = (
            <>
                <span aria-hidden="true" className="text-xl leading-none text-stone-300">
                    {icon}
                </span>
                <span className="font-mono text-sm font-bold text-stone-100">{name}</span>
                {showLabels && <span className="font-mono text-[11px] leading-tight text-stone-400">{meta.sublabel}</span>}
                {isActive && meta.clickable && (
                    <span className="font-mono text-[11px] font-bold text-emerald-400">● console open</span>
                )}
            </>
        );
        const cls = `flex w-36 shrink-0 flex-col items-center gap-1 rounded-lg border-2 px-3 py-3 text-center ${
            meta.clickable
                ? isSelected
                    ? 'border-dashed border-emerald-400 bg-[#1a1a1a]'
                    : isActive
                      ? 'border-emerald-600 bg-[#1a1a1a] hover:border-emerald-500'
                      : 'border-stone-700 bg-[#161616] hover:border-stone-500'
                : 'border-stone-800 bg-[#101010] opacity-70'
        }`;
        if (!meta.clickable) {
            return (
                <div key={id} className={cls} title={`${name} — not a console in this lab`}>
                    {inner}
                </div>
            );
        }
        return (
            <button
                key={id}
                type="button"
                onClick={() => {
                    if (suppressClickRef.current) {
                        return;
                    }
                    switchTo(id);
                }}
                onDoubleClick={() => {
                    switchTo(id);
                    if (view === 'topology') {
                        setView('split');
                    }
                }}
                title={`${name} — click to select, double-click to open its console`}
                className={cls}
            >
                {inner}
            </button>
        );
    };

    const topologyPane = (
        <div className="relative flex min-h-0 flex-1 flex-col border-b border-stone-800 lg:border-r lg:border-b-0">
            <div className="flex items-center gap-2 border-b border-stone-800 px-3 py-2">
                <span className="font-mono text-xs font-bold tracking-wider text-stone-400 uppercase">Topology</span>
                <span className="flex-1" />
                {selected && activeMeta && activeMeta.id === selected && activeMeta.clickable && view === 'topology' && (
                    <button
                        type="button"
                        onClick={() => setView('split')}
                        className="rounded border border-emerald-600 px-2 py-1 font-mono text-xs font-bold text-emerald-400 hover:bg-emerald-950"
                    >
                        Open console
                    </button>
                )}
                <span className="font-mono text-[11px] text-stone-500">drag to pan · double-click a device for its console</span>
            </div>
            <div
                className="relative min-h-[280px] flex-1 cursor-grab touch-none overflow-auto bg-[#0e0e0e] active:cursor-grabbing"
                onPointerDown={(e) => {
                    dragRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y, moved: false };
                }}
                onPointerMove={(e) => {
                    const d = dragRef.current;
                    if (!d) {
                        return;
                    }
                    const dx = e.clientX - d.x;
                    const dy = e.clientY - d.y;
                    if (Math.abs(dx) + Math.abs(dy) > 4) {
                        d.moved = true;
                    }
                    setPan({ x: d.px + dx, y: d.py + dy });
                }}
                onPointerUp={() => {
                    if (dragRef.current?.moved) {
                        suppressClickRef.current = true;
                        window.setTimeout(() => {
                            suppressClickRef.current = false;
                        }, 0);
                    }
                    dragRef.current = null;
                }}
                onPointerLeave={() => {
                    dragRef.current = null;
                }}
            >
                <div
                    className="flex min-w-max items-center gap-3 p-6"
                    style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom / 100})`, transformOrigin: 'center' }}
                >
                    {def.topologyColumns.map((col, i) => {
                        if ('link' in col) {
                            return (
                                <div key={i} className="flex w-32 shrink-0 flex-col items-center gap-1">
                                    {showLabels && <span className="text-center font-mono text-[11px] text-stone-400">{col.link}</span>}
                                    <span className="h-0.5 w-full bg-stone-600" aria-hidden="true" />
                                </div>
                            );
                        }
                        return (
                            <div key={i} className="flex shrink-0 flex-col items-center justify-center gap-2">
                                {col.devices.map((id) => deviceNode(id))}
                            </div>
                        );
                    })}
                </div>
                <div className="absolute right-3 bottom-3 flex items-center gap-1">
                    <button
                        type="button"
                        onClick={() => setZoom((z) => Math.max(50, z - 10))}
                        aria-label="Zoom out"
                        className="h-8 w-8 rounded border border-stone-700 bg-[#161616] font-mono text-sm text-stone-200 hover:bg-stone-800"
                    >
                        −
                    </button>
                    <span className="min-w-12 text-center font-mono text-xs text-stone-300">{zoom}%</span>
                    <button
                        type="button"
                        onClick={() => setZoom((z) => Math.min(150, z + 10))}
                        aria-label="Zoom in"
                        className="h-8 w-8 rounded border border-stone-700 bg-[#161616] font-mono text-sm text-stone-200 hover:bg-stone-800"
                    >
                        +
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            setZoom(100);
                            setPan({ x: 0, y: 0 });
                        }}
                        className="h-8 rounded border border-stone-700 bg-[#161616] px-2 font-mono text-xs text-stone-200 hover:bg-stone-800"
                    >
                        Fit
                    </button>
                </div>
            </div>
        </div>
    );

    // iOS Safari zooms the page when an input smaller than 16px is focused,
    // which throws the lab out of view — on touch devices the input (and its
    // prompt) never drops below 16px, whatever the terminal text size is.
    const inputFontSize = isTouch ? Math.max(fontSize, 16) : fontSize;
    // First incomplete step, for the one-line strip shown while typing.
    const nextStepIdx = steps.findIndex((s) => !s.done);

    const terminalPane = (
        <div
            ref={terminalPaneRef}
            className={`flex min-h-0 flex-1 flex-col bg-black ${view === 'cli' ? 'h-[640px]' : 'h-[480px]'}`}
            style={termHeight !== null ? { height: `${termHeight}px` } : undefined}
        >
            {kbOpen && isTouch && (
                <div className="flex items-center gap-2 border-b border-stone-800 bg-[#161616] px-3 py-2">
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-stone-300">
                        {nextStepIdx === -1
                            ? '✓ All steps done — Check my work to finish'
                            : `Step ${nextStepIdx + 1}/${steps.length} — ${def.steps[nextStepIdx]?.title ?? ''}`}
                    </span>
                    <button
                        type="button"
                        onClick={() => setObjectiveOpen(true)}
                        className="shrink-0 rounded border border-stone-600 px-2 py-1 font-mono text-xs font-bold text-stone-200 hover:bg-stone-800"
                    >
                        Steps
                    </button>
                </div>
            )}
            <div className="flex flex-wrap items-center gap-1 border-b border-stone-800 px-2 py-1.5">
                <div className="flex overflow-hidden rounded-md border border-stone-700">
                    {def.devices
                        .filter((d) => d.clickable)
                        .map((d) => (
                            <button
                                key={d.id}
                                type="button"
                                onClick={() => switchTo(d.id)}
                                className={`px-3 py-1.5 font-mono text-xs font-bold ${
                                    active === d.id ? 'bg-stone-100 text-black' : 'bg-[#161616] text-stone-300 hover:bg-stone-800'
                                }`}
                            >
                                {deviceDisplayName(labState, d)}
                            </button>
                        ))}
                </div>
                <span className="ml-2 font-mono text-xs text-stone-400">{activeMeta ? modeLabel(session, activeMeta.kind) : ''}</span>
                <span className="flex-1" />
                {savedSessions.length > 0 && (
                    <span className="font-mono text-[11px] text-stone-500">
                        {savedSessions.join(', ')} session{savedSessions.length > 1 ? 's' : ''} saved
                    </span>
                )}
            </div>
            <div
                ref={outputRef}
                onClick={() => inputRef.current?.focus()}
                className="min-h-0 flex-1 cursor-text overflow-auto p-3"
                style={{ fontSize: `${fontSize}px` }}
            >
                {session.lines.map((line, i) => (
                    <pre
                        key={i}
                        className={`font-mono leading-relaxed whitespace-pre ${
                            line.kind === 'echo'
                                ? 'font-bold text-white'
                                : line.kind === 'err'
                                  ? 'text-red-300'
                                  : line.kind === 'banner'
                                    ? 'text-stone-500'
                                    : 'text-[#E8E4D8]'
                        }`}
                    >
                        {line.text === '' ? ' ' : line.text}
                    </pre>
                ))}
            </div>
            {isTouch && (
                <div className="flex items-center gap-2 border-t border-stone-800 bg-black px-3 py-1.5">
                    <span className="font-mono text-[11px] text-stone-500">Keys:</span>
                    <button
                        type="button"
                        aria-label="Tab complete"
                        onPointerDown={(e) => {
                            e.preventDefault();
                            doTabComplete();
                        }}
                        onClick={(e) => e.preventDefault()}
                        className="rounded border border-stone-700 bg-[#161616] px-4 py-2 font-mono text-sm font-bold text-stone-200 active:bg-stone-700"
                    >
                        Tab ↹
                    </button>
                    <button
                        type="button"
                        aria-label="Previous command"
                        onPointerDown={(e) => {
                            e.preventDefault();
                            historyUp();
                        }}
                        onClick={(e) => e.preventDefault()}
                        className="rounded border border-stone-700 bg-[#161616] px-4 py-2 font-mono text-sm font-bold text-stone-200 active:bg-stone-700"
                    >
                        ↑
                    </button>
                    <button
                        type="button"
                        aria-label="Next command"
                        onPointerDown={(e) => {
                            e.preventDefault();
                            historyDown();
                        }}
                        onClick={(e) => e.preventDefault()}
                        className="rounded border border-stone-700 bg-[#161616] px-4 py-2 font-mono text-sm font-bold text-stone-200 active:bg-stone-700"
                    >
                        ↓
                    </button>
                    <button
                        type="button"
                        aria-label="Insert question mark for help"
                        onPointerDown={(e) => {
                            e.preventDefault();
                            setInput((v) => `${v}?`);
                        }}
                        onClick={(e) => e.preventDefault()}
                        className="rounded border border-stone-700 bg-[#161616] px-4 py-2 font-mono text-sm font-bold text-stone-200 active:bg-stone-700"
                    >
                        ?
                    </button>
                </div>
            )}
            <div className="flex items-center gap-2 border-t border-stone-800 bg-black px-3 py-2">
                <span className="font-mono font-bold whitespace-nowrap text-white" style={{ fontSize: `${inputFontSize}px` }}>
                    {session.pendingRemote === 'username'
                        ? 'Username:'
                        : session.pendingAuth || session.pendingConsole || session.pendingRemote === 'password'
                          ? 'Password:'
                          : promptForActive()}
                </span>
                <input
                    ref={inputRef}
                    value={input}
                    type={session.pendingAuth || session.pendingConsole || session.pendingRemote === 'password' ? 'password' : 'text'}
                    autoCapitalize="off"
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    enterKeyHint="go"
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={onKeyDown}
                    placeholder={session.pendingAuth || session.pendingConsole ? '' : 'Type a command…  (? for help, Tab to complete)'}
                    aria-label="Terminal input"
                    className="w-full min-w-0 flex-1 bg-transparent font-mono text-[#E8E4D8] outline-none placeholder:text-stone-600"
                    style={{ fontSize: `${inputFontSize}px` }}
                />
            </div>
            <p className="border-t border-stone-900 px-3 py-1.5 font-mono text-[11px] text-stone-500">
                {isTouch
                    ? 'Use the ↑ ↓ keys above to recall commands. The full command list is in the walkthrough below.'
                    : 'Up/down arrows recall commands. The full command list is in the walkthrough below.'}
            </p>
        </div>
    );

    if (!defKnown) {
        return (
            <Section elementId={elementId} colors={colors} styles={styles}>
                <div className="w-full">
                    {title && <h2 className="text-4xl sm:text-5xl">{title}</h2>}
                    <p className="mt-2 text-lg">
                        The interactive simulator for this lab is coming soon — Lab 1 (VLANs, Trunking &amp; STP) has the
                        first playable version.
                    </p>
                </div>
            </Section>
        );
    }

    return (
        <Section elementId={elementId} colors={colors} styles={styles}>
            <div className="w-full">
                {title && <h2 className="text-4xl sm:text-5xl">{title}</h2>}
                {subtitle && <p className="text-xl sm:text-2xl mt-2">{subtitle}</p>}

                <p className="mt-4 text-lg">{def.intro}</p>

                {/* Dark workspace panel */}
                <div className="mt-6 overflow-hidden rounded-xl border border-stone-800 bg-[#0B0B0B] text-stone-200">
                    {/* Top bar */}
                    <div className="flex flex-wrap items-center gap-2 border-b border-stone-800 px-3 py-2">
                        <div className="flex overflow-hidden rounded-md border border-stone-700" role="tablist" aria-label="Workspace view">
                            {(
                                [
                                    ['topology', 'Topology'],
                                    ['cli', 'CLI'],
                                    ['split', 'Split']
                                ] as const
                            ).map(([v, label]) => (
                                <button
                                    key={v}
                                    type="button"
                                    role="tab"
                                    aria-selected={view === v}
                                    onClick={() => setView(v)}
                                    className={`px-3 py-1.5 font-mono text-xs font-bold ${
                                        view === v ? 'bg-stone-100 text-black' : 'bg-[#161616] text-stone-300 hover:bg-stone-800'
                                    }`}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                        <span className="hidden font-mono text-xs text-stone-500 sm:inline">{def.heading}</span>
                        <span className="flex-1" />
                        <span
                            className={`rounded-full border px-2.5 py-1 font-mono text-xs font-bold ${
                                allDone ? 'border-emerald-600 bg-emerald-950 text-emerald-300' : 'border-stone-700 bg-[#161616] text-stone-300'
                            }`}
                        >
                            {started ? (allDone ? 'Lab complete' : `${doneCount}/${steps.length} steps`) : 'Setting up…'}
                        </span>
                        <button
                            type="button"
                            onClick={() => setObjectiveOpen((o) => !o)}
                            aria-expanded={objectiveOpen}
                            className={`rounded border px-3 py-1.5 text-sm font-bold ${
                                objectiveOpen ? 'border-stone-100 bg-stone-100 text-black' : 'border-stone-700 bg-[#161616] text-stone-200 hover:bg-stone-800'
                            }`}
                        >
                            Objective ▾
                        </button>
                        <button
                            type="button"
                            onClick={checkWork}
                            className="rounded bg-emerald-600 px-4 py-1.5 text-sm font-bold text-white hover:bg-emerald-500"
                        >
                            Check my work
                        </button>
                        <div className="relative">
                            <button
                                type="button"
                                onClick={() => setMenuOpen((o) => !o)}
                                aria-label="More actions"
                                aria-expanded={menuOpen}
                                className="rounded border border-stone-700 bg-[#161616] px-3 py-1.5 font-mono text-sm font-bold text-stone-200 hover:bg-stone-800"
                            >
                                …
                            </button>
                            {menuOpen && (
                                <div className="absolute right-0 z-30 mt-1 w-64 rounded-lg border border-stone-700 bg-[#161616] p-2 shadow-xl">
                                    <button
                                        type="button"
                                        onClick={resetLab}
                                        className={`w-full rounded px-3 py-2 text-left text-sm font-bold ${
                                            resetArmed ? 'bg-red-950 text-red-300' : 'text-stone-200 hover:bg-stone-800'
                                        }`}
                                    >
                                        {resetArmed ? 'Click again to confirm reset' : 'Reset lab'}
                                    </button>
                                    <label className="flex cursor-pointer items-center justify-between rounded px-3 py-2 text-sm text-stone-200 hover:bg-stone-800">
                                        Interface labels
                                        <input
                                            type="checkbox"
                                            checked={showLabels}
                                            onChange={(e) => setShowLabels(e.target.checked)}
                                            className="h-4 w-4 accent-emerald-600"
                                        />
                                    </label>
                                    <div className="flex items-center justify-between rounded px-3 py-2 text-sm text-stone-200">
                                        Terminal text size
                                        <span className="flex items-center gap-1">
                                            <button
                                                type="button"
                                                onClick={() => setFontSize((f) => Math.max(12, f - 1))}
                                                aria-label="Smaller terminal text"
                                                className="h-7 w-7 rounded border border-stone-700 text-xs hover:bg-stone-800"
                                            >
                                                A−
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setFontSize(13)}
                                                aria-label="Reset terminal text size"
                                                className="h-7 w-7 rounded border border-stone-700 font-mono text-xs hover:bg-stone-800"
                                            >
                                                {fontSize}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setFontSize((f) => Math.min(16, f + 1))}
                                                aria-label="Larger terminal text"
                                                className="h-7 w-7 rounded border border-stone-700 text-xs hover:bg-stone-800"
                                            >
                                                A+
                                            </button>
                                        </span>
                                    </div>
                                    <Link
                                        href="/ccna-labs"
                                        className="block rounded px-3 py-2 text-sm text-stone-200 hover:bg-stone-800"
                                    >
                                        Close this lab
                                    </Link>
                                    <a
                                        href="/#contact"
                                        className="block rounded px-3 py-2 text-sm text-stone-200 hover:bg-stone-800"
                                    >
                                        Report an issue
                                    </a>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Workspace body */}
                    <div className="relative">
                        <div className="flex flex-col lg:flex-row">
                            {view !== 'cli' && topologyPane}
                            {view !== 'topology' && terminalPane}
                        </div>

                        {/* Objective panel */}
                        {objectiveOpen && (
                            <div className="absolute top-3 right-3 z-20 max-h-[calc(100%-1.5rem)] w-[380px] max-w-[calc(100%-1.5rem)] overflow-y-auto rounded-xl border border-stone-700 bg-[#161616] shadow-2xl">
                                <div className="flex items-center gap-2 border-b border-stone-800 px-4 py-3">
                                    <span className="font-bold text-stone-100">Objective</span>
                                    <span className="flex-1" />
                                    <button
                                        type="button"
                                        onClick={() => setObjectiveOpen(false)}
                                        aria-label="Close objective"
                                        className="rounded border border-stone-700 px-2 py-0.5 text-sm text-stone-300 hover:bg-stone-800"
                                    >
                                        ✕
                                    </button>
                                </div>
                                <div className="flex gap-1 px-4 pt-3">
                                    {(
                                        [
                                            ['instructions', 'Instructions'],
                                            ['hints', 'Hints'],
                                            ['solution', 'Solution']
                                        ] as const
                                    ).map(([t, label]) => (
                                        <button
                                            key={t}
                                            type="button"
                                            onClick={() => setObjTab(t)}
                                            className={`rounded-md px-3 py-1.5 text-sm font-bold ${
                                                objTab === t ? 'bg-stone-100 text-black' : 'text-stone-300 hover:bg-stone-800'
                                            }`}
                                        >
                                            {label}
                                        </button>
                                    ))}
                                </div>
                                <div className="p-4">
                                    <p className="text-sm text-stone-400">
                                        {allDone
                                            ? 'Lab complete — all steps verified. A successful Check my work completes this lab.'
                                            : 'Not complete yet. A successful Check my work completes this lab.'}
                                    </p>
                                    {objTab === 'instructions' && (
                                        <div className="mt-3">
                                            <div className="flex items-center gap-3">
                                                <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-stone-700">
                                                    <div
                                                        className="h-full rounded-full bg-emerald-500 transition-all"
                                                        style={{ width: `${Math.round((doneCount / steps.length) * 100)}%` }}
                                                    />
                                                </div>
                                                <span className="font-mono text-xs text-stone-300">
                                                    {doneCount}/{steps.length} steps
                                                </span>
                                            </div>
                                            <p className="mt-3 text-sm text-stone-300">{def.intro}</p>
                                            <div className="mt-3 space-y-2">
                                                {def.steps.map((step, i) => (
                                                    <div
                                                        key={i}
                                                        className={`rounded-lg border p-3 ${
                                                            steps[i]?.done ? 'border-emerald-700 bg-emerald-950/40' : 'border-stone-700 bg-[#101010]'
                                                        }`}
                                                    >
                                                        <p className="text-sm font-bold text-stone-100">
                                                            <span aria-hidden="true">{steps[i]?.done ? '✓ ' : '○ '}</span>
                                                            Step {i + 1} — {step.title}
                                                        </p>
                                                        <p className="mt-1 text-xs text-stone-400">{step.hint}</p>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                    {objTab === 'hints' && (
                                        <div className="mt-3 space-y-3">
                                            {def.hints.slice(0, hintsShown).map((hint, i) => (
                                                <div key={i} className="rounded-lg border border-stone-700 bg-[#101010] p-3">
                                                    <p className="text-sm font-bold text-stone-100">Hint {i + 1}</p>
                                                    <p className="mt-1 text-sm text-stone-300">{hint}</p>
                                                </div>
                                            ))}
                                            {hintsShown < def.hints.length && (
                                                <button
                                                    type="button"
                                                    onClick={() => setHintsShown((n) => Math.min(def.hints.length, n + 1))}
                                                    className="w-full rounded border border-stone-700 px-3 py-2 text-sm font-bold text-stone-200 hover:bg-stone-800"
                                                >
                                                    Show another hint
                                                </button>
                                            )}
                                            <p className="text-xs text-stone-500">
                                                Hints get sharper as they go — the last one is nearly the answer. The full commands are in
                                                the Solution tab.
                                            </p>
                                        </div>
                                    )}
                                    {objTab === 'solution' && (
                                        <div className="mt-3 space-y-3">
                                            <p className="text-sm text-stone-400">
                                                These are the answers — try the lab first. Same steps as the walkthrough below the simulator.
                                            </p>
                                            {walkthrough.map((step, i) => (
                                                <div key={i} className="rounded-lg border border-stone-700 bg-[#101010] p-3">
                                                    <p className="text-sm font-bold text-stone-100">
                                                        Step {i + 1} — {step.title}
                                                    </p>
                                                    <pre className="mt-2 overflow-x-auto rounded bg-black p-2 font-mono text-xs leading-relaxed text-[#E8E4D8] whitespace-pre">
                                                        {step.commands.join('\n')}
                                                    </pre>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                    <label className="mt-4 flex cursor-pointer items-center gap-2 border-t border-stone-800 pt-3 text-sm text-stone-300">
                                        <input
                                            type="checkbox"
                                            checked={objectivePinned}
                                            onChange={(e) => setObjectivePinned(e.target.checked)}
                                            className="h-4 w-4 accent-emerald-600"
                                        />
                                        Keep the objective open
                                    </label>
                                </div>
                            </div>
                        )}

                        {/* Start Lab sheet */}
                        {!started && (
                            <div className="absolute inset-0 z-30 flex items-end justify-center bg-black/70 p-4">
                                <div className="w-full max-w-xl rounded-2xl border border-stone-700 bg-[#161616] p-6 shadow-2xl">
                                    <p className="font-mono text-xs font-bold tracking-wider text-emerald-400 uppercase">
                                        Interactive lab
                                    </p>
                                    <h3 className="mt-2 text-2xl font-bold text-stone-100">{def.heading}</h3>
                                    <p className="mt-2 text-stone-300">{def.scenario}</p>
                                    <p className="mt-3 text-sm text-stone-400">
                                        Click a device to open its console, type the real commands, and check your work when you think
                                        it&rsquo;s done. The lab checks each step as you go.
                                    </p>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setStarted(true);
                                            window.setTimeout(() => inputRef.current?.focus(), 50);
                                        }}
                                        className="mt-5 w-full rounded-lg bg-emerald-600 px-4 py-3 font-bold text-white hover:bg-emerald-500"
                                    >
                                        Start Lab
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* Check my work modal */}
            {checkOpen && checkResult && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true">
                    <div className="w-full max-w-lg rounded-xl border border-stone-700 bg-[#161616] p-6 text-stone-200 shadow-2xl">
                        {checkResult.done ? (
                            <>
                                <p className="text-2xl font-bold text-emerald-400">LAB COMPLETE</p>
                                <p className="mt-2 text-stone-300">
                                    All {steps.length} steps verified — the network meets every requirement. Nice work. Now prove it with
                                    the show commands from the walkthrough below.
                                </p>
                                <button
                                    type="button"
                                    onClick={() => setCheckOpen(false)}
                                    className="mt-5 w-full rounded-lg bg-emerald-600 px-4 py-3 font-bold text-white hover:bg-emerald-500"
                                >
                                    Keep going
                                </button>
                            </>
                        ) : (
                            <>
                                <p className="text-2xl font-bold text-amber-400">NOT QUITE</p>
                                <p className="mt-2 text-stone-300">
                                    The network does not meet all of the lab requirements yet.
                                </p>
                                <ul className="mt-3 max-h-64 list-disc space-y-1 overflow-y-auto rounded-lg bg-black/40 p-4 pl-8 text-sm text-stone-300">
                                    {checkResult.missing.map((m, i) => (
                                        <li key={i}>{m}</li>
                                    ))}
                                </ul>
                                <div className="mt-5 flex gap-3">
                                    <button
                                        type="button"
                                        onClick={() => setCheckOpen(false)}
                                        className="flex-1 rounded-lg border border-stone-600 px-4 py-3 font-bold text-stone-100 hover:bg-stone-800"
                                    >
                                        Try again
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setCheckOpen(false);
                                            setObjectiveOpen(true);
                                            setObjTab('solution');
                                        }}
                                        className="flex-1 rounded-lg bg-emerald-600 px-4 py-3 font-bold text-white hover:bg-emerald-500"
                                    >
                                        Solution
                                    </button>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            )}
        </Section>
    );
}
