// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import SettingsFooter from "./SettingsFooter";

afterEach(() => {
  cleanup();
});

function footerText(): string {
  return screen.getByTestId("settings-footer").textContent ?? "";
}

/**
 * The footer is the one place the screen states deployment facts, so every part
 * of it has to degrade to its own honest wording: an API that did not answer is
 * not "reachable", and a deployment that requires sign-in must not be described
 * as disabled. Three states, three sentences.
 */
describe("SettingsFooter", () => {
  it("names the version, a reachable API and a deployment that asks for sign-in", () => {
    render(<SettingsFooter apiUp={true} authRequired={true} />);

    expect(footerText()).toBe(
      `Curiarium ${__APP_VERSION__} \u00b7 API reachable \u00b7 sign-in required on this deployment`
    );
  });

  it("says sign-in is disabled on this deployment when it is", () => {
    render(<SettingsFooter apiUp={true} authRequired={false} />);

    expect(footerText()).toContain("sign-in disabled on this deployment");
    expect(footerText()).not.toContain("sign-in required");
  });

  it("says the API is unreachable when /health failed, and does not claim otherwise", () => {
    render(<SettingsFooter apiUp={false} authRequired={false} />);

    expect(footerText()).toBe(
      `Curiarium ${__APP_VERSION__} \u00b7 API unreachable \u00b7 sign-in disabled on this deployment`
    );
    expect(footerText()).not.toContain("API reachable");
  });

  // `/health` has not answered yet: the third state, and the one a hopeful
  // default would quietly get wrong.
  it("says the API status is unknown until /health answers", () => {
    render(<SettingsFooter />);

    expect(footerText()).toContain("API status unknown");
    expect(footerText()).not.toContain("API reachable");
    expect(footerText()).not.toContain("API unreachable");
  });

  // Kept from the pre-redesign screen: the version is the element this test id
  // has always named, so the existing pin on it still names the same thing.
  it("keeps the version on data-testid=app-version, alone", () => {
    render(<SettingsFooter apiUp={true} authRequired={true} />);

    expect(screen.getByTestId("app-version").textContent).toBe(`Curiarium ${__APP_VERSION__}`);
  });

  it("separates exactly three facts", () => {
    render(<SettingsFooter apiUp={true} authRequired={true} />);

    expect((footerText().match(/ \u00b7 /g) ?? []).length).toBe(2);
  });

  it("shows the Curator's engine triple as separate facts, and omits it when unread", () => {
    render(
      <SettingsFooter apiUp={true} authRequired={true} engine="Curator 3 / reader 1 / rules 426f0e78" />,
    );
    expect(screen.getByTestId("curator-engine").textContent).toContain("Curator 3 / reader 1");
    expect((footerText().match(/ \u00b7 /g) ?? []).length).toBe(3);

    cleanup();
    render(<SettingsFooter apiUp={true} authRequired={true} />);
    expect(screen.queryByTestId("curator-engine")).toBeNull();
  });
});
