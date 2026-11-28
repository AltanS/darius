/**
 * The machine and the store (0.44.0), since 0.141.0 the "Store and disks"
 * part of the page of this machine: the strip of small facts, the machine
 * facts with the disk bars, and the projects with their last sync.
 * Read-only. Every row is a line, not a tile.
 */

import { Link } from "react-router";

import type { BackupsStatus, SystemDisk, SystemProject, SystemStatus } from "../../../src/web/api.ts";
import { useClock } from "../lib/clock.tsx";
import { href } from "../lib/paths.ts";
import { byteSize, relativeTime } from "../lib/format.ts";
import type { StateKey } from "../lib/state-marks.ts";
import type { Tone } from "../lib/tone.ts";
import { StateMark } from "./atoms/state-mark.tsx";

const DAY_MS = 86_400_000;

interface FactPillProps {
  /** The short value: a count, a size or an age. */
  value: string;
  /** One word, or two, after it. */
  label: string;
  tone: Tone;
  /** Makes the pill a link to the page that holds the fact. */
  to?: string;
  /** The state the fact is in (sync, backup): its mark, with its own shape, stands in for the square. */
  state?: StateKey;
}

/** One fact of the strip: the same square, number and word as the `Pill` of a project page, with text for a value. */
function FactPill({ value, label, tone, to, state }: FactPillProps): React.ReactNode {
  const inner = (
    <>
      {state === undefined ? <span className="pill-dot" aria-hidden="true" /> : <StateMark state={state} size="dot" icon said />}
      <span className="pill-n">{value}</span>
      <span className="pill-l">{label}</span>
    </>
  );
  if (to === undefined) return <div className={`pill tone-${tone}`}>{inner}</div>;
  return (
    <Link to={to} className={`pill tone-${tone}`}>
      {inner}
    </Link>
  );
}

interface StripProps {
  system: SystemStatus;
  backups: BackupsStatus;
}

/** How long ago, in the words of `relativeTime` without "ago": "5 min", "3 h", "2 d". */
function since(iso: string, now: number): string {
  const text = relativeTime(iso, now);
  return text === "just now" ? "0 min" : text.replace(" ago", "");
}

function newestSync(projects: readonly SystemProject[]): string | null {
  const times = projects.flatMap((project) => (project.lastSync === null ? [] : [project.lastSync]));
  return times.toSorted((left, right) => right.localeCompare(left))[0] ?? null;
}

interface BackupFact {
  value: string;
  label: string;
  tone: Tone;
  state: StateKey;
}

function backupFact(backups: BackupsStatus, now: number): BackupFact {
  if (backups.running !== null) return { value: "running", label: "backup", tone: "run", state: "running" };
  if (backups.last === null) return { value: "none", label: "backup yet", tone: "idle", state: "quiet" };
  if (!backups.last.ok) return { value: "failed", label: "backup", tone: "bad", state: "failed" };
  return { value: since(backups.last.at, now), label: "since backup", tone: "ok", state: "ok" };
}

/** The status strip: six small facts in one block. */
export function StatusStrip({ system, backups }: StripProps): React.ReactNode {
  const { now } = useClock();
  const sync = newestSync(system.projects);
  const backup = backupFact(backups, now);
  const syncTone: Tone = sync === null ? "idle" : now - Date.parse(sync) > DAY_MS ? "late" : "ok";
  return (
    <nav className="pulse pulse-home pulse-status stagger" aria-label="Summary">
      <FactPill value={String(system.hosts.length)} label={system.hosts.length === 1 ? "machine" : "machines"} tone="gold" />
      <FactPill value={String(system.store.rituals + system.store.vigils)} label="items" tone="gold" />
      <FactPill value={String(system.store.runs)} label="runs" tone="gold" />
      <FactPill value={byteSize(system.store.bytes)} label="store" tone="gold" />
      <FactPill value={sync === null ? "never" : since(sync, now)} label={sync === null ? "synced" : "since sync"} tone={syncTone} state={sync === null ? "quiet" : syncTone === "late" ? "stale" : "ok"} />
      <FactPill value={backup.value} label={backup.label} tone={backup.tone} state={backup.state} to={href({ to: "host", page: "settings/backups" })} />
    </nav>
  );
}

// --- machine ------------------------------------------------------------------------------

interface BarProps {
  disk: SystemDisk;
}

function usedPercent(disk: SystemDisk): number {
  if (disk.totalBytes <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round(((disk.totalBytes - disk.freeBytes) / disk.totalBytes) * 100)));
}

/** A thin bar, drawn as an SVG so the page needs no inline style. */
function UsageBar({ disk }: BarProps): React.ReactNode {
  const used = usedPercent(disk);
  const tone: Tone = used >= 90 ? "bad" : used >= 75 ? "late" : "gold";
  return (
    <svg className={`sy-bar tone-${tone}`} viewBox="0 0 100 4" preserveAspectRatio="none" role="img" aria-label={`${used} percent used`}>
      <rect className="sy-bar-back" x="0" y="0" width="100" height="4" />
      <rect className="sy-bar-fill" x="0" y="0" width={used} height="4" />
    </svg>
  );
}

function DiskRow({ disk }: BarProps): React.ReactNode {
  return (
    <div className="sy-disk">
      <div className="sy-disk-head">
        <span className="sy-disk-label">{disk.label === "store" ? "Store disk" : disk.label === "backups" ? "Backups disk" : disk.label}</span>
        <span className="sy-disk-free">
          {byteSize(disk.freeBytes)} free of {byteSize(disk.totalBytes)}
        </span>
      </div>
      <UsageBar disk={disk} />
      <code className="sy-path">{disk.path}</code>
    </div>
  );
}

interface MachineProps {
  system: SystemStatus;
}

/** The machine facts and the disk bars of this machine. The facts row at the head of the page already shows the name, the darius version, the uptime and the load. */
export function Machine({ system }: MachineProps): React.ReactNode {
  const used = system.memory.totalBytes - system.memory.freeBytes;
  const rows: ReadonlyArray<readonly [string, string]> = [
    ["Runtime", system.runtime],
    ["Platform", system.platform],
    ["Memory", `${byteSize(used)} used of ${byteSize(system.memory.totalBytes)}`],
  ];
  return (
    <div className="sy-grid">
      <dl className="sy-rows panel">
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="sy-disks">
        {system.disks.map((disk) => (
          <DiskRow key={disk.label} disk={disk} />
        ))}
      </div>
    </div>
  );
}

// --- the sync bucket ------------------------------------------------------------------------

/** The sync bucket of this machine, in one line. The projects are a table since 0.142.0 (`ProjectsTable`). */
export function SyncRemote({ system }: { system: SystemStatus }): React.ReactNode {
  return (
    <p className="sy-remote">
      {system.syncRemote === null ? (
        "This machine has no sync bucket."
      ) : (
        <>
          Sync bucket: <code>{system.syncRemote.bucket}</code> at <code>{system.syncRemote.endpoint}</code>.
        </>
      )}
    </p>
  );
}
