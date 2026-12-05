/**
 * The monitoring screen: one self-contained page (no CDN, no build step) that reads `/api/status`.
 *
 * @remarks
 * Every value from GitHub is set with `textContent`, never as HTML, and a link is only made from a
 * repository name that looks like one or from a `https://github.com/` URL, so an issue title cannot
 * inject markup or script.
 */
export const MONITOR_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>boardwright</title>
<style>
:root {
  color-scheme: light dark;
  --bg: #f6f7f9; --panel: #ffffff; --ink: #1c2026; --muted: #5d6673; --line: #dde1e7;
  --accent: #2f5fd0; --ok: #1d7a46; --bad: #b3261e; --warn: #8a5a00; --live: #6941c6;
  --ok-bg: #e5f4ea; --bad-bg: #fbe9e7; --warn-bg: #fdf2dc; --live-bg: #efe9fb; --idle-bg: #eef0f3;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #111418; --panel: #1a1e24; --ink: #e6e9ee; --muted: #9aa3b0; --line: #2c323b;
    --accent: #8fb0ff; --ok: #6fd39a; --bad: #ff8a80; --warn: #f0c060; --live: #b9a2f5;
    --ok-bg: #173323; --bad-bg: #3a1c1a; --warn-bg: #3a2e12; --live-bg: #2a2140; --idle-bg: #232830;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink);
  font: 15px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { max-width: 1280px; margin: 0 auto; padding: 20px 16px 40px; }
header { display: flex; flex-wrap: wrap; gap: 4px 16px; align-items: baseline; justify-content: space-between; }
h1 { font-size: 20px; margin: 0; }
h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 28px 0 10px; }
.meta { color: var(--muted); font-size: 13px; }
.takeaway { font-size: 18px; margin: 14px 0 18px; }
.banner { display: none; padding: 8px 12px; border-radius: 8px; background: var(--bad-bg); color: var(--bad); margin-top: 12px; }
.figures { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; }
.figure { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; }
.figure .value { font-size: 26px; font-weight: 600; font-variant-numeric: tabular-nums; }
.figure .label { color: var(--muted); font-size: 13px; }
.columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; align-items: start; }
.column { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 10px; min-width: 0; }
.column h3 { font-size: 14px; margin: 2px 4px 10px; display: flex; justify-content: space-between; }
.column h3 span { color: var(--muted); font-weight: 400; }
.card { border: 1px solid var(--line); border-left: 4px solid var(--line); border-radius: 8px; padding: 8px 10px; margin-top: 8px; }
.card.live { border-left-color: var(--live); }
.card .title { font-weight: 600; overflow-wrap: anywhere; }
.card .links, .card .run { font-size: 13px; color: var(--muted); margin-top: 4px; }
.card .run > div { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.card .run > div + div { margin-top: 2px; }
.card .links a + a { margin-left: 10px; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
.badge { display: inline-block; border-radius: 999px; padding: 0 8px; font-size: 12px; font-weight: 600; background: var(--idle-bg); color: var(--muted); }
.badge.succeeded { background: var(--ok-bg); color: var(--ok); }
.badge.failed, .badge.denied, .badge.gave-up { background: var(--bad-bg); color: var(--bad); }
.badge.blocked, .badge.stale, .badge.paused { background: var(--warn-bg); color: var(--warn); }
.badge.started { background: var(--live-bg); color: var(--live); }
.empty { color: var(--muted); font-size: 13px; margin: 4px; }
.column.is-empty { padding: 6px 10px; }
.column.is-empty h3 { margin: 2px 0; color: var(--muted); font-weight: 500; }
.older { color: var(--muted); font-size: 13px; margin: 10px 4px 2px; }
.activity { list-style: none; margin: 0; padding: 0; background: var(--panel); border: 1px solid var(--line); border-radius: 10px; }
.activity li { display: grid; grid-template-columns: 72px 1fr auto; gap: 10px; align-items: baseline; padding: 8px 12px; border-top: 1px solid var(--line); }
.activity li:first-child { border-top: 0; }
.activity .when { color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums; }
.activity .what { min-width: 0; overflow-wrap: anywhere; }
footer { margin-top: 24px; color: var(--muted); font-size: 13px; }
@media (max-width: 600px) {
  .column.is-empty { order: 1; }
}
@media (max-width: 480px) {
  .activity li { grid-template-columns: 1fr auto; }
  .activity .when { grid-column: 1 / -1; }
}
</style>
</head>
<body>
<main>
  <header>
    <h1 id="board">boardwright</h1>
    <div class="meta" id="updated">Loading…</div>
  </header>
  <div class="banner" id="banner" role="alert"></div>
  <p class="takeaway" id="takeaway"></p>
  <section class="figures" id="figures" aria-label="Key figures"></section>
  <h2>Board</h2>
  <section class="columns" id="columns"></section>
  <h2>Recent activity</h2>
  <ul class="activity" id="activity"></ul>
  <footer id="footer"></footer>
</main>
<script>
"use strict";
const REFRESH_MS = 60000;
const REPOSITORY = /^[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+$/;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) { node.className = className; }
  if (text !== undefined) { node.textContent = String(text); }
  return node;
}

function link(text, href) {
  if (!href) { return element("span", "", text); }
  const anchor = element("a", "", text);
  anchor.href = href;
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  return anchor;
}

// When every repository shares one owner, names drop it; the link's title keeps the full name.
let dropOwner = false;

function sharesOneOwner(status) {
  const repositories = status.items.map((item) => item.issue.repository)
    .concat(status.recentRuns.map((run) => run.issue.repository));
  const owners = new Set(repositories.map((repository) => REPOSITORY.test(repository) ? repository.split("/")[0] : ""));
  return owners.size === 1 && !owners.has("");
}

function issueLink(issue) {
  const full = issue.repository + "#" + issue.number;
  const anchor = link(dropOwner ? issue.repository.split("/")[1] + "#" + issue.number : full, issueUrl(issue));
  anchor.title = full;
  return anchor;
}

function issueUrl(issue) {
  return REPOSITORY.test(issue.repository) ? "https://github.com/" + issue.repository + "/issues/" + Number(issue.number) : "";
}

function pullUrl(url) {
  return typeof url === "string" && url.startsWith("https://github.com/") ? url : "";
}

function ago(iso) {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) { return "just now"; }
  if (minutes < 60) { return minutes + " min ago"; }
  const hours = Math.round(minutes / 60);
  if (hours < 48) { return hours + " h ago"; }
  return Math.round(hours / 24) + " d ago";
}

function plural(count, noun) {
  return count + " " + noun + (count === 1 ? "" : "s");
}

function badge(event) {
  return element("span", "badge " + event, event);
}

function takeaway(status) {
  const counts = status.counts;
  const runs = counts.runsInWindow;
  const ended = runs.succeeded + runs.failed + runs.blocked + runs.denied;
  const parts = [];
  parts.push(counts.inFlight === 0 ? "Nothing is running right now." : plural(counts.inFlight, "issue") + " in flight right now.");
  if (ended > 0) {
    parts.push(plural(ended, "run") + " ended in the last " + status.windowDays + " days, "
      + Math.round(runs.succeeded / ended * 100) + "% of them successful.");
  } else {
    parts.push("No run ended in the last " + status.windowDays + " days.");
  }
  parts.push(status.lastRunAt ? "Last activity " + ago(status.lastRunAt) + "." : "No activity recorded yet.");
  return parts.join(" ");
}

function figures(status) {
  const runs = status.counts.runsInWindow;
  const ended = runs.succeeded + runs.failed + runs.blocked + runs.denied;
  return [
    [status.counts.inFlight, "in flight"],
    [status.counts.doneInWindow, "done in " + status.windowDays + " days"],
    [runs.started, "runs started in " + status.windowDays + " days"],
    [ended === 0 ? "–" : Math.round(runs.succeeded / ended * 100) + "%", "of ended runs succeeded"],
    [status.counts.waitingForTrigger, "waiting for the trigger label"],
  ];
}

function card(item) {
  const node = element("article", item.isInFlight ? "card live" : "card");
  node.append(element("div", "title", item.title));
  const links = element("div", "links");
  links.append(issueLink(item.issue));
  if (item.pullRequest) { links.append(link("PR #" + item.pullRequest.number, pullUrl(item.pullRequest.url))); }
  node.append(links);
  const run = element("div", "run");
  if (item.lastRun) {
    // A started run that is no longer in flight died without an outcome; the next tick retries it.
    const event = item.lastRun.event === "started" && !item.isInFlight ? "stale" : item.lastRun.event;
    const first = element("div");
    first.append(badge(event), " " + ago(item.lastRun.recordedAt));
    run.append(first, element("div", "", item.lastRun.stage + " · attempt " + item.lastRun.attempt));
  } else {
    run.textContent = "No run yet";
  }
  node.append(run);
  return node;
}

function recency(item) {
  return item.lastRun ? new Date(item.lastRun.recordedAt).getTime() : -Infinity;
}

function columns(status) {
  const names = status.statuses.slice();
  for (const item of status.items) {
    const name = item.status === null ? "No status" : item.status;
    if (!names.includes(name)) { names.push(name); }
  }
  return names.map((name) => {
    const items = status.items.filter((item) => (item.status === null ? "No status" : item.status) === name);
    const column = element("section", items.length === 0 ? "column is-empty" : "column");
    const heading = element("h3", "", name);
    heading.append(element("span", "", items.length));
    column.append(heading);
    // A closed issue is shown only while "done in N days" counts it; the older ones are a single line.
    const shown = items.filter((item) => item.isOpen || item.isDoneInWindow)
      .sort((left, right) => recency(right) - recency(left));
    for (const item of shown) { column.append(card(item)); }
    const older = items.length - shown.length;
    if (older > 0) { column.append(element("p", "older", "+" + older + " older, not done in the last " + status.windowDays + " days")); }
    return column;
  });
}

function activity(status) {
  if (status.recentRuns.length === 0) { return [element("li", "empty", "No run recorded yet.")]; }
  return status.recentRuns.map((run) => {
    const row = element("li");
    row.append(element("span", "when", ago(run.recordedAt)));
    const what = element("span", "what");
    what.append(issueLink(run.issue), " " + run.title + " · " + run.stage + " · attempt " + run.attempt);
    row.append(what, badge(run.event));
    return row;
  });
}

function render(status) {
  dropOwner = sharesOneOwner(status);
  document.getElementById("board").textContent = status.boardTitle;
  document.title = "boardwright · " + status.boardTitle;
  document.getElementById("updated").textContent = "Updated " + new Date(status.generatedAt).toLocaleTimeString();
  document.getElementById("takeaway").textContent = takeaway(status);
  document.getElementById("figures").replaceChildren(...figures(status).map(([value, label]) => {
    const figure = element("div", "figure");
    figure.append(element("div", "value", value), element("div", "label", label));
    return figure;
  }));
  document.getElementById("columns").replaceChildren(...columns(status));
  document.getElementById("activity").replaceChildren(...activity(status));
  document.getElementById("footer").textContent = "Outside the allowlist: " + status.counts.outsideAllowlist
    + " · refreshes every minute; read-only.";
}

async function refresh() {
  const banner = document.getElementById("banner");
  try {
    const response = await fetch("/api/status", { cache: "no-store" });
    const body = await response.json();
    if (!response.ok) { throw new Error(body.error || response.statusText); }
    render(body);
    banner.style.display = "none";
  } catch (error) {
    banner.textContent = "Could not read the status: " + (error instanceof Error ? error.message : String(error));
    banner.style.display = "block";
  }
}

refresh();
setInterval(refresh, REFRESH_MS);
</script>
</body>
</html>
`;
