// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// `UnauthorizedError` stays a real subclass: the section branches on `instanceof`.
vi.mock("../../lib/api", () => {
  class UnauthorizedError extends Error {
    constructor(message = "Unauthorized") {
      super(message);
      this.name = "UnauthorizedError";
    }
  }
  return {
    UnauthorizedError,
    listSessions: vi.fn(),
    revokeSession: vi.fn(),
  };
});

import SessionsSection from "./SessionsSection";
import { UnauthorizedError, listSessions, revokeSession, type UserSession } from "../../lib/api";

const listSessionsMock = vi.mocked(listSessions);
const revokeSessionMock = vi.mocked(revokeSession);

const currentSession: UserSession = {
  id: "sess-current",
  username: "ada",
  kind: "password",
  device: "Firefox on Linux",
  user_agent: "Mozilla/5.0 (X11; Linux x86_64)",
  client_ip: "10.0.0.5",
  created_at: 1735689600,
  last_used_at: 1735689600,
  current: true,
};

const otherSession: UserSession = {
  id: "sess-other",
  username: "ada",
  kind: "oidc",
  device: null,
  user_agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
  client_ip: "203.0.113.9",
  created_at: 1735603200,
  last_used_at: 1735603200,
  current: false,
};

beforeEach(() => {
  listSessionsMock.mockReset();
  listSessionsMock.mockResolvedValue([currentSession, otherSession]);
  revokeSessionMock.mockReset();
  revokeSessionMock.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
});

describe("SessionsSection", () => {
  it("renders one card per session with its device label and address", async () => {
    render(<SessionsSection />);

    expect(await screen.findByText("Firefox on Linux")).toBeTruthy();
    expect(
      screen.getByText("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)"),
    ).toBeTruthy();
    expect(screen.getByText("10.0.0.5")).toBeTruthy();
    expect(screen.getByText("203.0.113.9")).toBeTruthy();
    expect(listSessionsMock).toHaveBeenCalledTimes(1);
  });

  it("marks the current session and offers no revoke button for it", async () => {
    render(<SessionsSection />);

    expect(await screen.findByText("This device")).toBeTruthy();
    const revokeButtons = screen.getAllByRole("button", { name: "Revoke" });
    expect(revokeButtons.length).toBe(1);
  });

  it("says so when the current session is the only one", async () => {
    listSessionsMock.mockResolvedValue([currentSession]);

    render(<SessionsSection />);

    expect(await screen.findByText(/No other devices are signed in to this account\./)).toBeTruthy();
  });

  it("revokes another session and re-reads the list", async () => {
    render(<SessionsSection />);

    fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));

    await waitFor(() => expect(revokeSessionMock).toHaveBeenCalledWith("sess-other"));
    await waitFor(() => expect(listSessionsMock).toHaveBeenCalledTimes(2));
  });

  it("shows an inline error instead of throwing when the list fails", async () => {
    listSessionsMock.mockRejectedValue(new Error("boom"));

    render(<SessionsSection />);

    expect(await screen.findByText("Sessions are unavailable right now.")).toBeTruthy();
  });

  it("offers no Back control: the section list beside the form replaced it", () => {
    render(<SessionsSection />);

    // The redesign deleted `SectionHeader` (SCREENS §8): the section list beside
    // the form is the way back, and the page title lives in `PageHeader`. A
    // second Back control here would be a second answer to the same question.
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("shows an error and keeps the row when a revoke fails", async () => {
    revokeSessionMock.mockRejectedValue(new Error("nope"));

    render(<SessionsSection />);

    fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));

    expect(await screen.findByText("That device could not be signed out.")).toBeTruthy();
    expect(screen.getByText("203.0.113.9")).toBeTruthy();
    expect(listSessionsMock).toHaveBeenCalledTimes(1);
  });

  // Sign-in off is a fact about the deployment, not a fault in the screen: one
  // neutral Empty, no request at all, and none of the error grammar.
  it("states that sign-in is off instead of reading or warning about sessions", () => {
    const onUnauthorized = vi.fn();

    render(<SessionsSection authRequired={false} onUnauthorized={onUnauthorized} />);

    expect(
      screen.getByText("Sign-in is off on this server, so there are no sessions to manage."),
    ).toBeTruthy();
    // The AUTH_MODE sentence is the one way to change it, so it is on screen.
    expect(screen.getByText(/AUTH_MODE/)).toBeTruthy();

    // Nothing is asked: the API answers these routes with a 503 while sign-in is off.
    expect(listSessionsMock).not.toHaveBeenCalled();
    expect(revokeSessionMock).not.toHaveBeenCalled();
    expect(onUnauthorized).not.toHaveBeenCalled();

    // Neutral wording only: no "unavailable", no alert role, no danger colour.
    expect(document.body.textContent).not.toMatch(/unavailable/i);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.querySelector(".text-danger")).toBeNull();
  });

  it("hands an UnauthorizedError to the caller", async () => {
    const onUnauthorized = vi.fn();
    listSessionsMock.mockRejectedValue(new UnauthorizedError());

    render(<SessionsSection onUnauthorized={onUnauthorized} />);

    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Sessions are unavailable right now.")).toBeNull();
  });
});
