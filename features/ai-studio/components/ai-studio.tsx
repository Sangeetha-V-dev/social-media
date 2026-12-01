"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Tab, TabList, TabPanel, Tabs } from "@/components/ui/tabs";
import type { PlatformId } from "@/config/platforms";
import { routes } from "@/lib/constants/routes";

import { AI_TOOLS, AI_TOOL_LABELS, isAiTool, type AiAccountOptionDto, type AiStatusDto, type AiTool } from "../types";
import { AiToolsProvider, CreditsMeter } from "./ai-shared";
import { CampaignTool, CaptionsTool, HashtagsTool, IdeasTool, RepurposeTool, RewriteTool } from "./tools";

export type AiStudioProps = {
  workspaceSlug: string;
  /** The tool named by `?tool=`. */
  tool: AiTool;
  status: AiStatusDto;
  /** Platforms whose text limits the app knows. */
  platforms: PlatformId[];
  /** Connected accounts a campaign can be written for. */
  accounts: AiAccountOptionDto[];
  /** Role holds `posts.create`: campaigns can become draft posts. */
  canCreatePosts: boolean;
  /** Role holds `analytics.read`: ideas may use the workspace's own posts as background. */
  canUseTopPosts: boolean;
};

/**
 * The AI Studio: six tools as tabs. The open tool is part of the address (`?tool=`), so a
 * tool can be linked to and survives a reload.
 */
export function AiStudio({ workspaceSlug, tool, status, platforms, accounts, canCreatePosts, canUseTopPosts }: AiStudioProps) {
  const router = useRouter();
  const [active, setActive] = useState<AiTool>(tool);
  // Follow the address when it changes without a click here (back and forward).
  const [seenTool, setSeenTool] = useState<AiTool>(tool);
  if (tool !== seenTool) {
    setSeenTool(tool);
    setActive(tool);
  }

  function select(next: string) {
    if (!isAiTool(next)) return;
    setActive(next);
    router.replace(routes.workspace(workspaceSlug).aiStudio({ tool: next }), { scroll: false });
  }

  return (
    <AiToolsProvider workspaceSlug={workspaceSlug} status={status} platforms={platforms}>
      <div className="flex flex-col gap-6">
        <CreditsMeter className="max-w-md" />

        <Tabs value={active} onValueChange={select}>
          <TabList aria-label="AI tools">
            {AI_TOOLS.map((item) => (
              <Tab key={item} value={item}>
                {AI_TOOL_LABELS[item]}
              </Tab>
            ))}
          </TabList>

          <TabPanel value="captions" className="pt-6">
            <CaptionsTool />
          </TabPanel>
          <TabPanel value="hashtags" className="pt-6">
            <HashtagsTool />
          </TabPanel>
          <TabPanel value="rewrite" className="pt-6">
            <RewriteTool />
          </TabPanel>
          <TabPanel value="repurpose" className="pt-6">
            <RepurposeTool />
          </TabPanel>
          <TabPanel value="ideas" className="pt-6">
            <IdeasTool canUseTopPosts={canUseTopPosts} />
          </TabPanel>
          <TabPanel value="campaign" className="pt-6">
            <CampaignTool accounts={accounts} canCreatePosts={canCreatePosts} />
          </TabPanel>
        </Tabs>
      </div>
    </AiToolsProvider>
  );
}
