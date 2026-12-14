// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useMemo } from "react";
import { UraiChat } from "@uraiai/chat-widget-react/ui";

import {
  TRANSCRIPT_DISPLAY_COMPONENTS,
  TranscriptData,
  type TranscriptDataValue,
} from "~/components/chat-cards/transcript";
import { THEME } from "~/components/participant/assistant-chat";

/**
 * One of a participant's assistant conversations, read-only.
 *
 * Split from `conversation.tsx` for the same reason the other chats are: the
 * widget is ~400 kB, and a response without a conversation never loads it.
 *
 * `readOnly` means the widget writes nothing -- no composer, no switcher, no
 * vars, and it leaves the thread it would otherwise remember alone. `userId`
 * here is the participant's own chat id, which is what makes their thread
 * readable at all. Nothing else goes in: no `vars`, no `collections`, no
 * `onCommand`.
 */
export function ConversationViewer({
  widgetToken,
  baseUrl,
  chatUserId,
  threadId,
  fields,
  answers,
}: {
  widgetToken: string;
  baseUrl?: string;
  chatUserId: string;
  threadId: string;
  fields: TranscriptDataValue["fields"];
  answers: TranscriptDataValue["answers"];
}) {
  // The cards read this; a new object per render would re-render every card.
  const value = useMemo(() => ({ fields, answers }), [fields, answers]);

  return (
    <TranscriptData.Provider value={value}>
      <UraiChat
        widgetToken={widgetToken}
        baseUrl={baseUrl}
        userId={chatUserId}
        // Live: picking another conversation loads it in place.
        threadId={threadId}
        readOnly
        displayComponents={TRANSCRIPT_DISPLAY_COMPONENTS}
        colorScheme="host"
        theme={THEME}
        // The same skin as the participant's chat, so the team reads the
        // conversation the way it looked to them.
        className="ob-ask-chat ob-participant-chat h-full"
      />
    </TranscriptData.Provider>
  );
}
