/**
 * Desktop notifications
 *
 * Fires an OS notification when an entity turn lands and the user isn't
 * looking at Psycheros. Two delivery paths, one rule each:
 *
 * - Any tab open (the multitask case): broadcast an `entity_message` SSE
 *   event; each connected page decides locally whether to display
 *   (window unfocused/hidden + browser permission).
 * - All tabs closed: Web Push through the VAPID machinery in `src/push/`,
 *   so a closed browser window still surfaces the message.
 *
 * The `clientCount` split guarantees no double notification: SSE and push
 * are mutually exclusive per message. Voice-call turns, Discord turns, and
 * workspace conversations never notify — those surfaces are either occupied
 * (you're in the call) or not addressed to the web user.
 */

import { join } from "@std/path";
import { EventBroadcaster } from "../server/broadcaster.ts";
import {
  deleteSubscription,
  getSubscriptions,
  loadOrGenerateKeys,
  parseSubscription,
  sendPushNotification,
} from "../push/mod.ts";
import type { Database } from "@db/sqlite";

export interface NotificationSettings {
  /** Master switch — no SSE broadcast, no push, when off. */
  enabled: boolean;
  /** Lock-screen privacy: false = notifications say only "New message". */
  showPreview: boolean;
}

const SETTINGS_PATH = ["notification-settings.json"];

const DEFAULTS: NotificationSettings = {
  enabled: false,
  showPreview: true,
};

export async function loadNotificationSettings(
  dataRoot: string,
): Promise<NotificationSettings> {
  try {
    const text = await Deno.readTextFile(
      join(dataRoot, ".psycheros", ...SETTINGS_PATH),
    );
    const parsed = JSON.parse(text) as Partial<NotificationSettings>;
    return {
      enabled: parsed.enabled === true,
      showPreview: parsed.showPreview !== false,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export async function saveNotificationSettings(
  dataRoot: string,
  settings: NotificationSettings,
): Promise<void> {
  const path = join(dataRoot, ".psycheros", ...SETTINGS_PATH);
  await Deno.mkdir(join(path, ".."), { recursive: true });
  await Deno.writeTextFile(path, JSON.stringify(settings, null, 2) + "\n");
}

async function readEntityName(dataRoot: string): Promise<string> {
  try {
    const text = await Deno.readTextFile(
      join(dataRoot, ".psycheros", "general-settings.json"),
    );
    const name = (JSON.parse(text) as { entityName?: string }).entityName;
    if (name?.trim()) return name.trim();
  } catch {
    // fall through
  }
  return "Psycheros";
}

function previewOf(content: string): string {
  const flat = content.replace(/\s+/g, " ").trim();
  return flat.length > 120 ? flat.slice(0, 117) + "…" : flat;
}

export interface EntityTurnNotification {
  conversationId: string;
  /** The entity's expressed message text. */
  content: string;
  /** Voice turns never notify — the user is audibly in the call. */
  isVoice?: boolean;
  /** Discord turns are addressed to Discord, not the web user. */
  isDiscord?: boolean;
  /** Workspace conversations are the entity's own scratchpad. */
  isWorkspace?: boolean;
}

/**
 * Fan out a notification for a persisted entity turn. Fire-and-forget at
 * the persist sites — notification failure must never touch the turn.
 */
export async function notifyEntityTurn(
  dataRoot: string,
  db: Database,
  turn: EntityTurnNotification,
): Promise<void> {
  const settings = await loadNotificationSettings(dataRoot);
  if (!settings.enabled) return;
  if (turn.isVoice || turn.isDiscord || turn.isWorkspace) return;
  if (!turn.content.trim()) return;

  const entityName = await readEntityName(dataRoot);
  const body = settings.showPreview ? previewOf(turn.content) : "New message";

  const broadcaster = EventBroadcaster.getInstance();
  if (broadcaster.clientCount > 0) {
    broadcaster.broadcastEvent(
      "entity_message",
      { conversationId: turn.conversationId, entityName, body },
      null,
    );
    return;
  }

  // No tabs open — real Web Push to every subscribed device.
  const subscriptions = getSubscriptions(db);
  if (subscriptions.length === 0) return;
  const vapidKeys = await loadOrGenerateKeys(dataRoot);
  for (const record of subscriptions) {
    try {
      const sent = await sendPushNotification(
        parseSubscription(record),
        { title: entityName, body, conversationId: turn.conversationId },
        vapidKeys,
      );
      if (!sent) deleteSubscription(db, record.endpoint);
    } catch {
      // one bad device never blocks the rest
    }
  }
}

/**
 * Send a test notification through the full Web Push chain (VAPID keys →
 * push service → service worker display). Returns a user-facing result.
 */
export async function sendTestNotification(
  dataRoot: string,
  db: Database,
): Promise<{ ok: boolean; message: string }> {
  const subscriptions = getSubscriptions(db);
  if (subscriptions.length === 0) {
    return {
      ok: false,
      message:
        "No devices are subscribed. Turn notifications on and allow them in the browser first.",
    };
  }
  const vapidKeys = await loadOrGenerateKeys(dataRoot);
  const entityName = await readEntityName(dataRoot);
  let sent = 0;
  let expired = 0;
  for (const record of subscriptions) {
    try {
      const ok = await sendPushNotification(
        parseSubscription(record),
        {
          title: entityName,
          body: "Test notification — desktop notifications are working.",
        },
        vapidKeys,
      );
      if (ok) sent++;
      else {
        deleteSubscription(db, record.endpoint);
        expired++;
      }
    } catch {
      expired++;
    }
  }
  if (sent > 0) {
    return {
      ok: true,
      message: `Test sent to ${sent} device${sent !== 1 ? "s" : ""}${
        expired > 0 ? ` (${expired} expired subscription removed)` : ""
      }. If nothing appeared, check the browser's site notification settings.`,
    };
  }
  return {
    ok: false,
    message:
      "Push failed for every subscribed device — expired subscriptions were cleaned up. Turn notifications off and on to re-subscribe.",
  };
}
