// The Curator's resident status and its scoped Refresh (Mf-nogz). The engine
// triple is served as separate facts from the product version: a decision rule
// can move without an app release, and an app release can move without
// invalidating anything.

import { authHeaders } from "../auth";
import { apiBase } from "./baseUrl";
import { UnauthorizedError, assertOk, readErrorMessage } from "./http";

export type CuratorCoverage = {
  archives_total: number;
  opened: number;
  skipped_budget: number;
  not_yet_visited: number;
  unpeekable: number;
  paths_total: number;
  paths_measured: number;
  as_of: string | null;
  in_flight: boolean;
  message: string;
};

export type CuratorStatus = {
  curator_version: number;
  doc_reader_version: number;
  rule_set_stamp: string;
  vocab_revision: number;
  pass_seconds: number;
  pass_archives: number;
  pass_peek_bytes: number;
  scopes: string[];
  nightly_interval_seconds: number;
  post_scan_enabled: boolean;
  coverage: CuratorCoverage;
  last_operation_id: string | null;
  last_finished_at: string | null;
  last_cost: Record<string, unknown> | null;
};

export type CuratorMeasureResult = {
  operation_id: string;
  adopted: boolean;
  scope: string;
};

export async function getCuratorStatus(): Promise<CuratorStatus> {
  const res = await fetch(`${apiBase()}/curator/status`, { headers: authHeaders() });
  if (res.status === 401) throw new UnauthorizedError();
  assertOk(res, "Failed to load the Curator's status");
  return res.json();
}

/** Enqueue a scoped pass, or adopt the covering one already running. */
export async function measureScope(path = ""): Promise<CuratorMeasureResult> {
  const res = await fetch(`${apiBase()}/curator/measure`, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ path }),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, "Failed to refresh the Curator's cache"));
  }
  return res.json();
}

/** The engine triple as Settings shows it: separate facts, never one string. */
export function engineTriple(status: CuratorStatus | null): string | null {
  if (status === null) return null;
  return `Curator ${status.curator_version} / reader ${status.doc_reader_version} / rules ${status.rule_set_stamp.slice(0, 8)}`;
}
