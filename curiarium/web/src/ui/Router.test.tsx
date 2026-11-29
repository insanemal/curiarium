// @vitest-environment jsdom
import type { MouseEvent, ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { currentPath, navigate, subscribeToLocation } from "../lib/navigation";
import { parseRoute, redirectFor } from "../lib/route";
import Link from "./Link";
import { useRoute } from "./useRoute";

/**
 * The address bar is the app's whole routing state, so the tests here read it
 * back through the same consumer the app uses: a component that renders its
 * route as JSON.
 */
function RouteProbe(): ReactElement {
  return <p data-testid="route">{JSON.stringify(useRoute())}</p>;
}

/** The route the mounted `RouteProbe` is showing, as it renders it. */
function renderedRoute(): string {
  return screen.getByTestId("route").textContent ?? "";
}

/** What `renderedRoute()` must say for `pathname`, taken from the parser: both
 *  sides go through `parseRoute`, so a mismatch is a routing bug and not a
 *  hand-written JSON blob going stale. */
function routeJson(pathname: string): string {
  return JSON.stringify(parseRoute(pathname));
}

/** Subscriptions this file makes outside React, released after each test. */
const extraSubscriptions: Array<() => void> = [];

beforeEach(() => {
  // Every test that touches history needs a known starting point; the replace
  // keeps it from being a history entry of its own.
  window.history.replaceState(null, "", "/library");
});

afterEach(() => {
  cleanup();
  while (extraSubscriptions.length > 0) extraSubscriptions.pop()?.();
  window.history.replaceState(null, "", "/");
});

describe("navigate", () => {
  it("pushes an entry and moves the address bar", () => {
    const before = window.history.length;

    act(() => navigate("/projects"));

    expect(window.history.length).toBe(before + 1);
    expect(window.location.pathname).toBe("/projects");
    expect(currentPath()).toBe("/projects");
  });

  it("replaces instead of pushing when asked to", () => {
    const before = window.history.length;

    act(() => navigate("/projects", { replace: true }));

    expect(window.history.length).toBe(before);
    expect(window.location.pathname).toBe("/projects");
  });

  it("does nothing for the path already shown, so no subscriber is woken", () => {
    const listener = vi.fn();
    extraSubscriptions.push(subscribeToLocation(listener));
    const before = window.history.length;

    act(() => navigate("/library"));

    expect(window.history.length).toBe(before);
    expect(listener).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/library");
  });
});

describe("useRoute", () => {
  it("re-renders a mounted consumer synchronously on navigate", () => {
    render(<RouteProbe />);
    expect(renderedRoute()).toBe(routeJson("/library"));

    act(() => navigate("/projects/abc"));

    expect(renderedRoute()).toBe(routeJson("/projects/abc"));
  });

  it("re-renders a mounted consumer on popstate, both back and forward", async () => {
    render(<RouteProbe />);
    act(() => navigate("/projects/abc"));
    expect(renderedRoute()).toBe(routeJson("/projects/abc"));

    // jsdom queues the traversal on a timer, so Back and Forward are observed
    // asynchronously - in jsdom as in a browser.
    act(() => window.history.back());
    await waitFor(() => expect(renderedRoute()).toBe(routeJson("/library")));

    act(() => window.history.forward());
    await waitFor(() => expect(renderedRoute()).toBe(routeJson("/projects/abc")));
  });

  it("does not observe a pushState that bypassed navigate until the next popstate", async () => {
    render(<RouteProbe />);

    // The store's contract: a bare pushState fires no event, and useRoute reads
    // history only when notified, so the screen lags the address bar until
    // something produces a popstate.
    window.history.pushState(null, "", "/projects");
    window.history.pushState(null, "", "/settings/theme");
    expect(renderedRoute()).toBe(routeJson("/library"));

    // The first popstate to arrive makes the route catch up with wherever the
    // address bar has drifted to, not just with the entry it just left.
    act(() => window.history.back());
    await waitFor(() => expect(renderedRoute()).toBe(routeJson("/projects")));

    act(() => window.history.forward());
    await waitFor(() => expect(renderedRoute()).toBe(routeJson("/settings/theme")));
  });

  it("applies the root redirect as a replace, so Back does not step through it", () => {
    // The redirect is only reached from `/` itself; start there.
    window.history.replaceState(null, "", "/");
    expect(parseRoute("/")).toEqual({ name: "library", scope: "all" });

    const redirect = redirectFor("/");
    expect(redirect).toBe("/library");

    const before = window.history.length;
    act(() => navigate(redirect as string, { replace: true }));

    expect(window.location.pathname).toBe("/library");
    expect(window.history.length).toBe(before);
  });
});

describe("Link", () => {
  it("renders a real href, so the destination can be copied or opened elsewhere", () => {
    render(<Link to="/projects">Projects</Link>);

    expect(screen.getByRole("link").getAttribute("href")).toBe("/projects");
  });

  it("navigates on a plain left click and takes the click from the browser", () => {
    render(<Link to="/projects">Projects</Link>);
    const link = screen.getByRole("link");
    const before = window.history.length;

    const click = createEvent.click(link);
    fireEvent(link, click);

    // preventDefault is the whole intervention: without it the browser would
    // reload the document at the href.
    expect(click.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe("/projects");
    expect(window.history.length).toBe(before + 1);
  });

  // An un-prevented click is left to the browser, and jsdom cannot follow a
  // link: each of these four clicks ends in a "Not implemented: navigation"
  // report on stderr a tick later. That report is the proof the link's own
  // navigation was NOT taken, so it is left in place rather than silenced
  // through a console every front-end test shares.
  it("leaves modified and middle clicks to the browser", () => {
    render(<Link to="/projects">Projects</Link>);
    const link = screen.getByRole("link");
    const before = window.history.length;

    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
      const click = createEvent.click(link, init);
      fireEvent(link, click);

      expect(click.defaultPrevented).toBe(false);
      expect(window.location.pathname).toBe("/library");
      expect(window.history.length).toBe(before);
    }
  });

  it("runs the caller's onClick first, so its preventDefault cancels the navigation", () => {
    const pathAtCall: string[] = [];
    function refuse(event: MouseEvent<HTMLAnchorElement>): void {
      pathAtCall.push(window.location.pathname);
      event.preventDefault();
    }
    render(
      <Link to="/projects" onClick={refuse}>
        Projects
      </Link>,
    );
    const link = screen.getByRole("link");

    const click = createEvent.click(link);
    fireEvent(link, click);

    // Still on the old path when the caller's handler ran: it saw the click
    // before the link did anything with it.
    expect(pathAtCall).toEqual(["/library"]);
    expect(click.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe("/library");
  });
});
