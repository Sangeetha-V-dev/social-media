import { InboxSkeleton } from "@/features/inbox/components/conversation-panes";

export default function ConversationLoading() {
  return <InboxSkeleton withThread />;
}
