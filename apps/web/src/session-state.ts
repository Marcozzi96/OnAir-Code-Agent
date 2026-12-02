import type { CoreEvent, SessionSnapshot } from "@onair/core";

export function reduceSessionSnapshot(
  snapshot: SessionSnapshot | null,
  event: CoreEvent,
): SessionSnapshot | null {
  switch (event.type) {
    case "session.snapshot":
      return event.snapshot;
    case "session.resumed":
      return snapshot;
    case "message.received":
      if (snapshot === null || snapshot.messages.some((message) => message.id === event.message.id)) {
        return snapshot;
      }
      return {
        ...snapshot,
        phase: "running",
        messages: [...snapshot.messages, event.message],
      };
    case "message.delta":
      return snapshot === null ? null : {
        ...snapshot,
        phase: "running",
        messages: snapshot.messages.map((message) => message.id === event.messageId
          ? { ...message, content: message.content + event.delta }
          : message),
      };
    case "message.completed":
      if (snapshot === null) {
        return null;
      }
      return {
        ...snapshot,
        phase: event.message.role === "assistant"
          ? snapshot.interaction === null ? "idle" : "awaiting_response"
          : snapshot.phase,
        messages: snapshot.messages.some((message) => message.id === event.message.id)
          ? snapshot.messages.map((message) => message.id === event.message.id ? event.message : message)
          : [...snapshot.messages, event.message],
      };
    case "follow_up.queued":
      if (snapshot === null || snapshot.followUps.some((followUp) => followUp.id === event.followUp.id)) {
        return snapshot;
      }
      return { ...snapshot, followUps: [...snapshot.followUps, event.followUp] };
    case "follow_up.cancelled":
      return snapshot === null ? null : {
        ...snapshot,
        followUps: snapshot.followUps.filter((followUp) => followUp.id !== event.followUpId),
      };
    case "interaction.requested":
      return snapshot === null ? null : {
        ...snapshot,
        phase: "awaiting_response",
        interaction: event.request,
      };
    case "interaction.resolved":
      return snapshot === null || snapshot.interaction?.id !== event.requestId ? snapshot : {
        ...snapshot,
        phase: "running",
        interaction: null,
      };
    case "session.error":
      return snapshot === null ? null : { ...snapshot, phase: "error" };
  }
}
