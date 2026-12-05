import { isAllowedRepository } from '../domain/guard-rails.ts';
import type {
  IssueRef,
  RunEvent,
} from '../domain/pipeline.ts';
import { decideRun } from '../domain/run-decision.ts';
import {
  parseMarker,
  readMarkers,
} from '../domain/run-marker.ts';
import {
  stageLimits,
  type PipelineConfig,
} from './config.ts';
import { implementBranch } from './implement-stage.ts';
import type {
  BoardItem,
  BoardPort,
  Clock,
  IssueSummary,
  PullRequest,
  RepoHostPort,
} from './ports.ts';

/** What the status reads: the board, the repository host and the time. */
export interface PipelineStatusDependencies {
  readonly config: PipelineConfig;
  readonly board: BoardPort;
  readonly repoHost: RepoHostPort;
  readonly clock: Clock;
}

/** One run event of an issue, as its marker recorded it. */
export interface RunRecord {
  readonly issue: IssueRef;
  readonly title: string;
  readonly stage: string;
  readonly attempt: number;
  readonly event: RunEvent;
  readonly recordedAt: Date;
}

/** An issue released to the pipeline: on the board, in an allowlisted repository, with the trigger label. */
export interface StatusItem {
  readonly issue: IssueRef;
  readonly title: string;
  readonly status: string | null;
  readonly isOpen: boolean;

  /** Whether a stage has a run started and not yet stale. */
  readonly isInFlight: boolean;

  /** Whether the issue is closed and its newest run event is inside the window: what `doneInWindow` counts. */
  readonly isDoneInWindow: boolean;

  /** The newest run event of any stage; `undefined` when the pipeline never ran on the issue. */
  readonly lastRun: Omit<RunRecord, 'issue' | 'title'> | undefined;

  /** The open pull request of the implement branch; only looked up for open issues. */
  readonly pullRequest: PullRequest | undefined;
}

/** The outcomes of the runs that ended in the window. */
export interface RunTotals {
  readonly started: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly blocked: number;
  readonly denied: number;

  /** Runs the provider refused for a usage limit; they are not attempts, so the success rate leaves them out. */
  readonly paused: number;
  readonly gaveUp: number;
}

/** What the pipeline is doing and has done, read from the board and the run markers. */
export interface PipelineStatus {
  readonly generatedAt: Date;
  readonly boardTitle: string;

  /** The board's Status options in board order; the columns of the monitoring screen. */
  readonly statuses: readonly string[];
  readonly items: readonly StatusItem[];

  /**
   * The newest runs across the released issues, newest first: one record per run (an issue's stage and
   * attempt), holding that run's latest event.
   */
  readonly recentRuns: readonly RunRecord[];
  readonly counts: {
    readonly inFlight: number;

    /** Released issues closed whose newest run event is inside the window. */
    readonly doneInWindow: number;

    /** Released issues by Status; `null` Status counts under the empty name. */
    readonly byStatus: Readonly<Record<string, number>>;
    readonly runsInWindow: RunTotals;

    /** Open issues of allowlisted repositories without the trigger label. */
    readonly waitingForTrigger: number;
    readonly outsideAllowlist: number;
  };
  readonly lastRunAt: Date | undefined;

  /** The length of the window the counts cover. */
  readonly windowDays: number;
}

/** How much the status reads and returns. */
export interface PipelineStatusOptions {
  readonly windowDays: number;

  /** How many runs `recentRuns` holds; a run counts once, however many events it recorded. */
  readonly recentRunLimit: number;
}

const MS_PER_DAY = 86_400_000;

const DEFAULT_OPTIONS: PipelineStatusOptions = {
  windowDays: 7,
  recentRunLimit: 30,
};

const EVENT_TOTALS: Readonly<Record<RunEvent, keyof RunTotals>> = {
  'started': 'started',
  'succeeded': 'succeeded',
  'failed': 'failed',
  'blocked': 'blocked',
  'denied': 'denied',
  'paused': 'paused',
  'gave-up': 'gaveUp',
};

interface ReadItem {
  readonly item: StatusItem;
  readonly runs: readonly RunRecord[];
}

/**
 * Reads what the pipeline is doing and has done, for the monitoring screen; it never writes.
 *
 * @remarks
 * The runs come from the same trusted markers the stages read (the repository host drops the markers
 * of untrusted authors), so the screen and the pipeline never disagree about a run. Only released
 * issues are read one by one; the others are counted from the board alone.
 */
export async function pipelineStatus(
  dependencies: PipelineStatusDependencies,
  options: PipelineStatusOptions = DEFAULT_OPTIONS,
): Promise<PipelineStatus> {
  const {
    config,
    board,
    clock,
  } = dependencies;

  const now = clock.now();
  const windowStart = new Date(now.getTime() - options.windowDays * MS_PER_DAY);

  const [
    description,
    items,
  ] = await Promise.all([
    board.describe(),
    board.listItems(),
  ]);

  const allowed = items.filter((item) => isAllowedRepository(
    item.issue.repository,
    config.repositories,
  ));

  const summaries = await Promise.all(allowed.map((item) => summaryOf(
    dependencies,
    item,
  )));

  const released = allowed.flatMap((
    item,
    index,
  ) => {
    const summary = summaries[index];

    return summary?.labels.includes(config.trigger.label) === true ? [{
      item,
      summary,
    }] : [];
  });

  const read = await Promise.all(released.map(({
    item,
    summary,
  }) => readItem(
    dependencies,
    {
      item,
      summary,
      windowStart,
    },
  )));

  const runs = read.flatMap((entry) => entry.runs).sort((
    left,
    right,
  ) => right.recordedAt.getTime() - left.recordedAt.getTime());

  return {
    generatedAt: now,
    boardTitle: description.title,
    statuses: description.statusOptions ?? [],
    items: read.map((entry) => entry.item),
    recentRuns: latestEventPerRun(runs).slice(
      0,
      options.recentRunLimit,
    ),
    counts: {
      inFlight: read.filter((entry) => entry.item.isInFlight).length,
      doneInWindow: read.filter((entry) => entry.item.isDoneInWindow).length,
      byStatus: countByStatus(read.map((entry) => entry.item)),
      runsInWindow: totalsOf(runs.filter((run) => run.recordedAt >= windowStart)),
      waitingForTrigger: summaries.filter((summary) => summary.isOpen
        && !summary.labels.includes(config.trigger.label)).length,
      outsideAllowlist: items.length - allowed.length,
    },
    lastRunAt: runs[0]?.recordedAt,
    windowDays: options.windowDays,
  };
}

/** The item's title, labels and state: from the board when it read them, else from the issue. */
async function summaryOf(
  dependencies: PipelineStatusDependencies,
  item: BoardItem,
): Promise<IssueSummary> {
  if (item.summary !== undefined) {
    return item.summary;
  }

  const issue = await dependencies.repoHost.getIssue(item.issue);

  return {
    title: issue.title,
    labels: issue.labels,
    isOpen: issue.isOpen,
  };
}

interface ItemToRead {
  readonly item: BoardItem;
  readonly summary: IssueSummary;
  readonly windowStart: Date;
}

async function readItem(
  dependencies: PipelineStatusDependencies,
  {
    item,
    summary,
    windowStart,
  }: ItemToRead,
): Promise<ReadItem> {
  const {
    config,
    repoHost,
    clock,
  } = dependencies;

  const [
    comments,
    pullRequest,
  ] = await Promise.all([
    repoHost.listComments(item.issue),
    summary.isOpen ? repoHost.findOpenPullRequest(
      item.issue.repository,
      implementBranch(item.issue.number),
    ) : Promise.resolve(undefined),
  ]);

  const runs = comments.flatMap((comment): RunRecord[] => {
    const marker = parseMarker(comment.body);

    return marker === undefined ? [] : [{
      issue: item.issue,
      title: summary.title,
      stage: marker.stage,
      attempt: marker.attempt,
      event: marker.event,
      recordedAt: comment.createdAt,
    }];
  }).sort((
    left,
    right,
  ) => right.recordedAt.getTime() - left.recordedAt.getTime());

  const isInFlight = config.stages.some((stage) => decideRun(
    readMarkers(
      comments,
      stage.id,
    ),
    {
      now: clock.now(),
      isResultInPlace: false,
    },
    stageLimits(
      config,
      stage,
    ),
  ).kind === 'in-flight');

  const lastRun = lastRunOf(runs[0]);

  return {
    item: {
      issue: item.issue,
      title: summary.title,
      status: item.status,
      isOpen: summary.isOpen,
      isInFlight,
      isDoneInWindow: !summary.isOpen
        && lastRun !== undefined
        && lastRun.recordedAt >= windowStart,
      lastRun,
      pullRequest,
    },
    runs,
  };
}

function lastRunOf(run: RunRecord | undefined): StatusItem['lastRun'] {
  return run === undefined ? undefined : {
    stage: run.stage,
    attempt: run.attempt,
    event: run.event,
    recordedAt: run.recordedAt,
  };
}

/** Keeps the newest event of each run (an issue's stage and attempt); `runs` is sorted newest first. */
function latestEventPerRun(runs: readonly RunRecord[]): RunRecord[] {
  const seen = new Set<string>();

  return runs.filter((run) => {
    const key = `${run.issue.repository}#${run.issue.number}:${run.stage}:${run.attempt}`;

    if (seen.has(key)) {
      return false;
    }

    seen.add(key);

    return true;
  });
}

function countByStatus(items: readonly StatusItem[]): Record<string, number> {
  const counts: Record<string, number> = {};

  for (const item of items) {
    const status = item.status ?? '';

    counts[status] = (counts[status] ?? 0) + 1;
  }

  return counts;
}

function totalsOf(runs: readonly RunRecord[]): RunTotals {
  const totals = {
    started: 0,
    succeeded: 0,
    failed: 0,
    blocked: 0,
    denied: 0,
    paused: 0,
    gaveUp: 0,
  };

  for (const run of runs) {
    totals[EVENT_TOTALS[run.event]] += 1;
  }

  return totals;
}
