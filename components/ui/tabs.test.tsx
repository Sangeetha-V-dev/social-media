import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Tab, TabList, TabPanel, Tabs } from "./tabs";

function renderTabs(onValueChange?: (value: string) => void) {
  render(
    <Tabs defaultValue="captions" onValueChange={onValueChange}>
      <TabList aria-label="AI tools">
        <Tab value="captions">Captions</Tab>
        <Tab value="hashtags">Hashtags</Tab>
        <Tab value="campaign" disabled>
          Campaign
        </Tab>
        <Tab value="rewrite">Rewrite</Tab>
      </TabList>
      <TabPanel value="captions">Caption content</TabPanel>
      <TabPanel value="hashtags">Hashtag content</TabPanel>
      <TabPanel value="campaign">Campaign content</TabPanel>
      <TabPanel value="rewrite">Rewrite content</TabPanel>
    </Tabs>,
  );
}

const tab = (name: string) => screen.getByRole("tab", { name });

describe("Tabs", () => {
  it("selects the default tab and shows only its panel", () => {
    renderTabs();

    expect(screen.getByRole("tablist", { name: "AI tools" })).toBeInTheDocument();
    expect(tab("Captions")).toHaveAttribute("aria-selected", "true");
    expect(tab("Hashtags")).toHaveAttribute("aria-selected", "false");
    expect(tab("Captions")).toHaveAttribute("tabindex", "0");
    expect(tab("Hashtags")).toHaveAttribute("tabindex", "-1");

    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveTextContent("Caption content");
    expect(panel).toHaveAccessibleName("Captions");
    expect(tab("Captions")).toHaveAttribute("aria-controls", panel.id);
    expect(screen.queryByText("Hashtag content")).not.toBeInTheDocument();
  });

  it("selects a tab on click", async () => {
    const onValueChange = vi.fn();
    renderTabs(onValueChange);

    await userEvent.click(tab("Hashtags"));

    expect(tab("Hashtags")).toHaveAttribute("aria-selected", "true");
    expect(tab("Captions")).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Hashtag content");
    expect(onValueChange).toHaveBeenCalledWith("hashtags");
  });

  it("moves with the arrow keys, skipping disabled tabs and wrapping", async () => {
    renderTabs();
    tab("Captions").focus();

    await userEvent.keyboard("{ArrowRight}");
    expect(tab("Hashtags")).toHaveFocus();
    expect(tab("Hashtags")).toHaveAttribute("aria-selected", "true");

    await userEvent.keyboard("{ArrowRight}");
    expect(tab("Rewrite")).toHaveFocus();
    expect(tab("Rewrite")).toHaveAttribute("aria-selected", "true");

    await userEvent.keyboard("{ArrowRight}");
    expect(tab("Captions")).toHaveFocus();

    await userEvent.keyboard("{ArrowLeft}");
    expect(tab("Rewrite")).toHaveFocus();

    await userEvent.keyboard("{Home}");
    expect(tab("Captions")).toHaveAttribute("aria-selected", "true");

    await userEvent.keyboard("{End}");
    expect(tab("Rewrite")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Rewrite content");
  });
});
