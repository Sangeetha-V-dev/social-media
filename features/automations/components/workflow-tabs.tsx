"use client";

import type { ReactNode } from "react";

import { Tab, TabList, TabPanel, Tabs } from "@/components/ui/tabs";

export type WorkflowTabsProps = {
  builder: ReactNode;
  test: ReactNode;
  history: ReactNode;
};

/** Steps, test run and run history of one workflow (docs/UI_UX_GUIDELINES.md section 10). */
export function WorkflowTabs({ builder, test, history }: WorkflowTabsProps) {
  return (
    <Tabs defaultValue="steps" className="flex flex-col gap-6">
      <TabList aria-label="Workflow sections">
        <Tab value="steps">Steps</Tab>
        <Tab value="test">Test run</Tab>
        <Tab value="history">Run history</Tab>
      </TabList>
      <TabPanel value="steps">{builder}</TabPanel>
      <TabPanel value="test">{test}</TabPanel>
      <TabPanel value="history">{history}</TabPanel>
    </Tabs>
  );
}
