import { Fragment, useEffect, useMemo, useState, type ReactElement } from "react";
import { ChevronDown, ChevronRight, Filter, ScrollText } from "lucide-react";

import {
  UnauthorizedError,
  listAuditEvents,
  type AuditEvent,
  type AuditPage,
  type AuditQuery,
} from "../lib/api";
import { useStableCallback } from "../lib/useStableCallback";
import { AUDIT_ACTION_CODES, auditActionLabel } from "./audit/auditActions";
import { detailFacts, detailJson } from "./audit/auditDetail";
import Banner from "./primitives/Banner";
import Button from "./primitives/Button";
import Empty from "./primitives/Empty";
import Field from "./primitives/Field";
import PageHeader from "./primitives/PageHeader";
import SectionLabel from "./primitives/SectionLabel";
import Select from "./primitives/Select";
import { disabledWithReason } from "./primitives/disabled";

/** `assertOk` turns a 403 into exactly this message; the page replaces it. */
const FORBIDDEN_MESSAGE = "Your role does not allow this action.";
const FORBIDDEN_NOTICE = "Administrator access required.";
const PAGE_SIZE = 50;

/** F23's one unknown spelling. Never blank, never a bare hyphen. */
const EN_DASH = "\u2013";

type Props = {
  onUnauthorized?: () => void;
};

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}

/** The timestamp is rendered as sent when it is not a date the browser parses. */
function formatTimestamp(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

/** Why a pager button cannot act, once the log itself is no longer the reason. */
function pagerReason(page: AuditPage | null, loading: boolean, unavailable: string): string {
  if (page === null) return "The log has not loaded yet.";
  if (loading) return "The page is loading.";
  return unavailable;
}

/**
 * The page's honesty about its own range (§11, §10):
 *
 * - a loaded page with rows states the range it actually holds;
 * - a loaded page with a filtered total of zero says "No entries", because
 *   "0–0 of 0" claims a range the table does not have;
 * - no page at all (still loading, or the first read failed) is an UNKNOWN
 *   range: the en dash, with a title saying why, never a made-up zero.
 */
function rangeLine(page: AuditPage | null): { text: string; title?: string } {
  if (page === null) return { text: EN_DASH, title: "The range is unknown until the log loads." };
  if (page.total === 0) return { text: "No entries" };
  if (page.events.length === 0) {
    return { text: EN_DASH, title: "This page of the log holds no rows." };
  }
  const first = page.offset + 1;
  const last = page.offset + page.events.length;
  // The API's `total` is the FILTERED total; recomputing it here would be a
  // second, drifting answer to the same question.
  return { text: `Showing ${first}–${last} of ${page.total}` };
}

/** One event row and, when it has a detail, its one disclosure row. */
function EventRow({
  event,
  expanded,
  onToggle,
}: {
  event: AuditEvent;
  expanded: boolean;
  onToggle: () => void;
}): ReactElement {
  const facts = detailFacts(event.detail);
  const detailId = `audit-detail-${event.id}`;
  const label = auditActionLabel(event.action);
  // The kind adds nothing when it repeats the role, and a blank one would leave
  // a dangling separator: the subtle line is the role alone in both cases.
  const actorMeta =
    event.actor_kind && event.actor_kind !== event.actor_role
      ? `${event.actor_role} · ${event.actor_kind}`
      : event.actor_role;
  // The title keeps the full triple, kind included, so the two-line cell loses
  // no fact to its clip (§11).
  const actorTitle = `${event.actor} · ${event.actor_role} · ${event.actor_kind}`;

  return (
    <Fragment>
      <tr>
        <td className="fit num" title={event.created_at}>
          {formatTimestamp(event.created_at)}
        </td>
        <td title={actorTitle}>
          <span className="audit-actor">{event.actor}</span>
          <span className="audit-actor-meta text-subtle">{actorMeta}</span>
        </td>
        {/* The code is the fact; the label is what a person reads. */}
        <td title={event.action}>{label}</td>
        <td className="font-mono" title={event.target}>
          {event.target}
        </td>
        <td
          className="fit font-mono text-subtle"
          title={event.request_id || "No request: a background task wrote this row."}
        >
          {event.request_id ? event.request_id.slice(0, 8) : EN_DASH}
        </td>
        <td className="audit-detail-cell" title={facts || undefined}>
          {facts ? (
            // The facts ARE the control, so the cell reads as one sentence and
            // the row keeps its single tab stop.
            <button
              type="button"
              className="audit-detail-toggle"
              aria-expanded={expanded}
              aria-controls={detailId}
              aria-label={`${expanded ? "Hide" : "Show"} details: ${facts}`}
              onClick={onToggle}
            >
              {expanded ? (
                <ChevronDown aria-hidden="true" />
              ) : (
                <ChevronRight aria-hidden="true" />
              )}
              <span>{facts}</span>
            </button>
          ) : (
            EN_DASH
          )}
        </td>
      </tr>
      {expanded && (
        <tr className="audit-detail-row">
          <td colSpan={6} id={detailId}>
            <pre className="audit-detail-json">{detailJson(event.detail)}</pre>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

/**
 * The audit log: the table of every recorded action, newest first.
 *
 * Three things it refuses to do, because each is a way a table lies about
 * itself (F22, F23, §10):
 *
 * 1. It never prints a range it does not hold. `page === null` is an UNKNOWN
 *    range (en dash), and a filtered total of zero is "No entries".
 * 2. It never turns a failed refresh into an empty table. The last good page
 *    stays on screen under a danger Banner with a Retry, and the rows keep
 *    saying which page they are.
 * 3. It never recomputes the API's filtered `total` from the rows it received.
 *
 * A 403 is not a failure: it is a permission answer, so it keeps its own notice
 * and offers no Retry - retrying a permission answer changes nothing.
 */
export default function AuditLog({ onUnauthorized }: Props): ReactElement {
  // Free-text filters are committed on Enter/blur; the rest apply immediately.
  const [actorDraft, setActorDraft] = useState("");
  const [targetDraft, setTargetDraft] = useState("");
  const [actor, setActor] = useState("");
  const [action, setAction] = useState("");
  const [target, setTarget] = useState("");
  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<AuditPage | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const handleUnauthorized = useStableCallback(() => onUnauthorized?.());

  // Memoised on primitives only, so the effect below fires once per change.
  const query = useMemo<AuditQuery>(
    () => ({
      actor: actor || undefined,
      action: action || undefined,
      target: target || undefined,
      since: since || undefined,
      until: until || undefined,
      limit: PAGE_SIZE,
      offset,
    }),
    [actor, action, target, since, until, offset]
  );

  const load = useStableCallback(async (params: AuditQuery) => {
    setLoading(true);
    setError(null);
    try {
      setPage(await listAuditEvents(params));
      setExpandedId(null);
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        handleUnauthorized();
        return;
      }
      // The last good page stays: a failed refresh is not an empty log.
      const message = errorMessage(err, "Unable to load the audit log.");
      setError(message === FORBIDDEN_MESSAGE ? FORBIDDEN_NOTICE : message);
    } finally {
      setLoading(false);
    }
  });

  useEffect(() => {
    void load(query);
  }, [load, query]);

  const commitActor = () => {
    const value = actorDraft.trim();
    if (value === actor) return;
    setActor(value);
    setOffset(0);
  };

  const commitTarget = () => {
    const value = targetDraft.trim();
    if (value === target) return;
    setTarget(value);
    setOffset(0);
  };

  const clearFilters = () => {
    setActorDraft("");
    setTargetDraft("");
    setActor("");
    setAction("");
    setTarget("");
    setSince("");
    setUntil("");
    setOffset(0);
  };

  const events = page?.events ?? [];
  const pageOffset = page?.offset ?? 0;
  const limit = page?.limit ?? PAGE_SIZE;
  const total = page?.total ?? 0;
  const hasPrev = page !== null && pageOffset > 0;
  const hasNext = page !== null && pageOffset + limit < total;
  const range = rangeLine(page);
  const forbidden = error === FORBIDDEN_NOTICE;

  // What the operator actually narrowed by, in the control's own words, so the
  // filtered-to-nothing state names the query instead of "these filters".
  const filters: string[] = [];
  if (actor) filters.push(`actor "${actor}"`);
  if (action) filters.push(`action "${auditActionLabel(action)}"`);
  if (target) filters.push(`target "${target}"`);
  if (since) filters.push(`since ${since}`);
  if (until) filters.push(`until ${until}`);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Audit log" meta="Every recorded action, newest first." />

      <div className="toolbar audit-filters">
        <Field
          label="Actor"
          value={actorDraft}
          placeholder="Any actor"
          onChange={event => setActorDraft(event.target.value)}
          onBlur={commitActor}
          onKeyDown={event => {
            if (event.key === "Enter") commitActor();
          }}
        />

        <Select
          label="Action"
          value={action}
          onChange={event => {
            setAction(event.target.value);
            setOffset(0);
          }}
        >
          <option value="">Any action</option>
          {AUDIT_ACTION_CODES.map(code => (
            <option key={code} value={code}>
              {auditActionLabel(code)}
            </option>
          ))}
        </Select>

        <Field
          label="Target"
          value={targetDraft}
          placeholder="Any target"
          onChange={event => setTargetDraft(event.target.value)}
          onBlur={commitTarget}
          onKeyDown={event => {
            if (event.key === "Enter") commitTarget();
          }}
        />

        <Field
          label="Since"
          type="date"
          value={since}
          onChange={event => {
            setSince(event.target.value);
            setOffset(0);
          }}
        />

        <Field
          label="Until"
          type="date"
          value={until}
          onChange={event => {
            setUntil(event.target.value);
            setOffset(0);
          }}
        />

        <Button variant="secondary" onClick={clearFilters}>
          Clear
        </Button>
      </div>

      {forbidden && <Banner tone="warning">{FORBIDDEN_NOTICE}</Banner>}

      {!forbidden && error !== null && (
        <Banner
          tone="danger"
          actions={
            <Button variant="secondary" onClick={() => void load(query)}>
              Retry
            </Button>
          }
        >
          {error}
          {page === null ? null : (
            <span className="text-subtle">
              {" "}The rows below are the last page we could read.
            </span>
          )}
        </Banner>
      )}

      {!forbidden && loading && page === null && (
        <p className="text-sm text-subtle" aria-busy="true">
          Loading audit log…
        </p>
      )}

      {/* An emptiness and a failure are different answers, so the empty state
          speaks only for a page that actually landed (Empty's own rule). */}
      {!forbidden && !loading && error === null && page !== null && page.total === 0 && (
        <Empty
          icon={filters.length ? Filter : ScrollText}
          title={filters.length ? "No entries match these filters" : "The audit log is empty"}
          action={
            filters.length ? (
              <Button variant="secondary" onClick={clearFilters}>
                Clear filters
              </Button>
            ) : undefined
          }
        >
          <p>
            {filters.length
              ? `Filtered by ${filters.join(", ")}.`
              : "Recorded actions appear here, newest first."}
          </p>
        </Empty>
      )}

      {events.length > 0 && (
        <div className="overflow-x-auto">
          <table className="table" aria-label="Audit log">
            {/* `table-layout: auto` hands its spare width to whichever content
                asks for the most, and an unbounded Detail fact line is always
                that content: measured, it took 596px of the table's 1144 and
                ellipsised the columns that answer "what happened, to what, by
                whom". These five widths are the budget and Detail takes the
                remainder, clipped by the shared `.table td` clamp and the
                toggle span's ellipsis rather than pushing the table wide.
                Actor gets 160px, not the 150px of the ticket's proportions,
                because the rows this log actually holds need it; the 10px
                comes out of Action, which needs 162px for its longest typical
                label. */}
            <colgroup>
              <col style={{ width: "160px" }} />
              <col style={{ width: "160px" }} />
              <col style={{ width: "230px" }} />
              <col style={{ width: "200px" }} />
              <col style={{ width: "90px" }} />
              <col />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className="fit num">
                  <SectionLabel>When</SectionLabel>
                </th>
                <th scope="col">
                  <SectionLabel>Actor</SectionLabel>
                </th>
                <th scope="col">
                  <SectionLabel>Action</SectionLabel>
                </th>
                <th scope="col">
                  <SectionLabel>Target</SectionLabel>
                </th>
                <th scope="col" className="fit">
                  <SectionLabel>Request</SectionLabel>
                </th>
                <th scope="col">
                  <SectionLabel>Detail</SectionLabel>
                </th>
              </tr>
            </thead>
            <tbody>
              {events.map(event => (
                <EventRow
                  key={event.id}
                  event={event}
                  expanded={expandedId === event.id}
                  onToggle={() => setExpandedId(expandedId === event.id ? null : event.id)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="audit-pager">
        <span className="text-sm text-subtle num" title={range.title}>
          {range.text}
        </span>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            {...disabledWithReason(
              hasPrev ? null : pagerReason(page, loading, "This is the first page.")
            )}
            onClick={() => setOffset(Math.max(0, pageOffset - limit))}
          >
            Previous
          </Button>
          <Button
            variant="secondary"
            {...disabledWithReason(
              hasNext ? null : pagerReason(page, loading, "This is the last page.")
            )}
            onClick={() => setOffset(pageOffset + limit)}
          >
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}
