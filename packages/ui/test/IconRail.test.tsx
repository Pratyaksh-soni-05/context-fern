import "./dom-setup";

import { afterEach, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import { IconRail } from "../src/components/IconRail";

afterEach(cleanup);

test("the three controls that are not built say so, are disabled, and promise nothing", () => {
  render(<IconRail view="fern" onChangeView={() => {}} />);
  for (const name of ["Journal", "Terminal", "Settings"]) {
    const button = screen.getByRole("button", {
      name: `${name} (not in this release)`,
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("title")).toBe("Not in this release");
  }
  expect(screen.queryByLabelText(/coming soon/i)).toBeNull();
});
