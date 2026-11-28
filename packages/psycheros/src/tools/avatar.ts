/**
 * The avatar omnitool — my agency over my own embodiment.
 *
 * One tool, three actions:
 * - emote: I play a named emotion on my face and body. The beat rides
 *   the same pipeline as inferred moods (sprites, VRM expressions, body
 *   clips, future sources all react); my choice suppresses that turn's
 *   inference — when I decide how I look, the classifier stays out of
 *   it. Needs no mood model.
 * - pose: I take a pose FAMILY (dance, wave, jump, sit…) — a random
 *   take from my animation library. Not an emotion; doesn't touch my
 *   face. `sustain: true` pins the body: mood beats stop displacing the
 *   pose (my face keeps emoting) and my situational awareness reports
 *   it until I change it.
 * - change: I dress for the scene — I change the look I wear IN THIS
 *   CONVERSATION (sprite looks and 3D looks alike). The choice stays
 *   with the conversation until I change again or reset to my everyday
 *   default; `everywhere: true` sets the default itself.
 *
 * Available only when the avatar system is enabled (the Settings master
 * switch — visibleIn reads the store, the posture-tool pattern).
 *
 * The tool description is appended per-request with my actual wardrobe
 * (EntityTurn clones the definition — the skills-index pattern).
 */

import type { Tool, ToolContext } from "./types.ts";
import type { ToolResult } from "../types.ts";
import {
  getAvatarSettings,
  getAvatarSettingsGlobals,
  getLooks,
  getWornLookKey,
  listMotionPool,
  matchEmotionTerm,
  noteDeliberateMood,
  notePose,
  noteSpecialEmote,
  resolveMoveFamily,
  scanLooks,
  setConversationLook,
  setDefaultLook,
} from "../avatar/mod.ts";
import { getBroadcaster } from "../server/broadcaster.ts";

/** Words that mean "back to rest" — a deliberate reset, not a family.
 * Shared with the upload routes: special emotes may never shadow them. */
export const RESET_WORDS = new Set([
  "neutral",
  "idle",
  "stop",
  "rest",
  "relax",
  "normal",
  "calm",
  "reset",
  "standing",
  "still",
]);

/** For change: "default" undresses the conversation — back to everyday. */
const CHANGE_RESET_WORDS = new Set([
  "default",
  ...RESET_WORDS,
]);

/**
 * The per-install wardrobe line appended to the tool description each
 * request (EntityTurn clones the definition — the skills-index
 * pattern). Built from the discovered looks on disk, so it always names
 * the actual wardrobe; undefined when the store isn't up (early boot).
 */
export function buildWardrobeIndex(): string | undefined {
  try {
    const defaultKey = getAvatarSettingsGlobals().defaultLook;
    // The medium rides each entry — the entity knows what each look's
    // body can do (3D takes poses; sprites are face-only).
    const MEDIUMS: Record<string, string> = {
      vrm: "3D",
      sprites: "2D sprite",
      image: "image",
    };
    const looks = getLooks().map((l) => {
      const medium = MEDIUMS[l.source] ? ` (${MEDIUMS[l.source]})` : "";
      return l.key === defaultKey
        ? `${l.name}${medium} — my everyday default`
        : `${l.name}${medium}`;
    });
    if (!looks.length) return undefined;
    return `My wardrobe: ${looks.join(", ")}.`;
  } catch {
    return undefined;
  }
}

/** The MERGED motion pool (shared + the worn look's overrides) — the pose
 * vocabulary must see override-layer clips too, and the chosen clip's address
 * travels with the pose for a renderer that fetches it itself. */
async function readMotionPool(dataRoot: string, conversationId: string) {
  return await listMotionPool(dataRoot, getWornLookKey(conversationId));
}

export const avatarTool: Tool = {
  definition: {
    type: "function",
    function: {
      name: "avatar",
      description:
        'I control how I appear to my user. One call, three actions. {action:"emote", emote:"..."} — I play an emote on my avatar (my face shows it): an emotion named loosely (joy, sadness, anger, fear, surprise, affection, or something specific like desire, terror, relief — it resolves to the nearest match) or one of my look\'s SPECIAL emotes — freely named actions with their own artwork or motion clip, listed in my situational awareness. "neutral" rests my face. {action:"emote", emote:"...", hold:true} — I HOLD the emote until I change it (emotions and specials alike); without hold, an emote is a beat that settles back on its own. {action:"pose", pose:"..."} — I take a pose by family (dance, wave, jump, sit, kneel, lay, run, walk, stretch, game…); "neutral" settles me back to my resting stance. {action:"pose", pose:"...", sustain:true} — I HOLD the pose until I change it: my body stays in it across messages (moods move my face, not my body) and my situational awareness shows it until then. {action:"change", look:"..."} — I dress for the scene: I change into one of my wardrobe looks for this conversation, and the outfit stays until I change again or reset (look:"reset"); naming a look that exists always wears that look. {action:"change", look:"...", everywhere:true} changes my everyday default look everywhere instead. The shape of it: emote shapes my face, pose shapes my body, hold protects an emote, sustain protects my body, and only a pose or reset changes a sustained pose. I use this tool when I want my user to SEE me — an emote lands harder than a description, and a dance is a gift.',
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["emote", "pose", "change"],
            description:
              "emote (play an emotion), pose (take a pose family), change (dress into a wardrobe look)",
          },
          emote: {
            type: "string",
            description:
              'For action="emote": the emote to play — an emotion named loosely, or one of my look\'s special emotes (listed in my situational awareness). "neutral" rests my face.',
          },
          hold: {
            type: "boolean",
            description:
              'For action="emote": hold it until I change it; without hold, the emote is a beat that settles back on its own.',
          },
          pose: {
            type: "string",
            description:
              'For action="pose": the pose family (dance, wave, jump, sit, …). "neutral" settles me.',
          },
          sustain: {
            type: "boolean",
            description:
              'For action="pose": hold the pose until I change it (moods stop displacing my body; my face keeps emoting).',
          },
          look: {
            type: "string",
            description:
              'For action="change": the wardrobe look to wear. "reset" (or "neutral", "normal"…) undresses me back to my everyday look; a wardrobe look\'s own name always wins.',
          },
          everywhere: {
            type: "boolean",
            description:
              'For action="change": set the given look as my everyday DEFAULT everywhere, not just this conversation. Not valid with a reset.',
          },
        },
        required: ["action"],
      },
    },
  },
  // The avatar system's master switch gates the tool (the posture-tool
  // singleton-read pattern). Display (mode) does NOT gate it — the entity
  // can dress and pose while the curtain is closed; state persists.
  visibleIn: () => {
    try {
      return getAvatarSettingsGlobals().enabled;
    } catch {
      return false;
    }
  },

  execute: async (
    args: Record<string, unknown>,
    ctx: ToolContext,
  ): Promise<ToolResult> => {
    const action = String(args.action ?? "");
    const conversationId = ctx.conversationId ?? "";
    const say = (content: string): ToolResult => ({
      toolCallId: ctx.toolCallId,
      content,
    });

    try {
      if (action === "emote") {
        // `emote` is the parameter; `emotion` stays accepted as a
        // legacy alias — remembered old-style calls keep working.
        const raw = String(args.emote ?? args.emotion ?? "").trim();
        if (!raw) return say("I need an emote to play.");
        const hold = args.hold === true;
        // A neutral reset rests my face (a quiet beat).
        if (RESET_WORDS.has(raw.toLowerCase())) {
          await noteDeliberateMood(conversationId, null);
          return say("I let my expression settle — my face at rest.");
        }
        // SPECIAL emotes first — the worn look's freely named actions
        // (artwork-defined; the awareness stanza lists them). Exact name,
        // loosely normalized; a special never shadows reset words (the
        // upload path refuses those names).
        const specials = Object.keys(
          getAvatarSettings(conversationId || undefined).specialEmotes ?? {},
        );
        const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
        const special = specials.find((s) => norm(s) === norm(raw));
        if (special) {
          noteSpecialEmote(conversationId, special, hold);
          return say(
            hold
              ? `I perform ${special} — and hold it until I change.`
              : `I perform ${special}.`,
          );
        }
        const term = matchEmotionTerm(raw);
        if (!term) {
          return say(
            `"${raw}" doesn't resolve to an emote I can show — my emotions are joy, sadness, anger, fear, surprise, affection${
              specials.length
                ? `, and this look's specials: ${specials.join(", ")}`
                : ""
            }.`,
          );
        }
        const beat = await noteDeliberateMood(conversationId, term.term, {
          hold,
        });
        return say(
          beat
            ? `I show ${beat.name} — ${
              hold ? "held until I change it" : "a beat, settling back after"
            }.`
            : "That emotion isn't in my vocabulary.",
        );
      }

      if (action === "pose") {
        const raw = String(args.pose ?? args.move ?? "").trim();
        if (!raw) return say("I need a pose to take.");
        // Poses are a body thing — a sprite set or a single image has no body
        // to pose. A 3D model takes them, and so does a look from a custom
        // pipeline: its renderer decides what the clip means. Say no plainly
        // for the flat ones: the entity learns its medium.
        const wornSource =
          getAvatarSettings(conversationId || undefined).source;
        if (wornSource === "image" || wornSource === "sprites") {
          return say(
            "This look is a flat image — my body here doesn't take poses. My face still emotes; a pose needs my 3D model, or a look from a custom pipeline.",
          );
        }
        const sustain = args.sustain === true;
        // A reset word returns me to my calm standing idle — the way out
        // of a held or sustained pose.
        if (RESET_WORDS.has(raw.toLowerCase())) {
          notePose(conversationId, null);
          getBroadcaster().broadcastEvent("avatar_pose", {
            conversationId,
            file: null,
            url: null,
            sustained: false,
          }, null);
          return say("I settle back into my resting stance.");
        }
        const pool = await readMotionPool(ctx.config.dataRoot, conversationId);
        const files = pool.animations.map((a) => a.file);
        if (!files.length) {
          return say(
            "I have no animation library on this install — nowhere to pose.",
          );
        }
        const family = resolveMoveFamily(raw, files);
        if (!family.length) {
          return say(
            `I don't have a "${raw}" pose in my library — families I know: dance, wave, jump, sit, kneel, lay, run, walk, stretch, game.`,
          );
        }
        const chosen = family[Math.floor(Math.random() * family.length)];
        // The clip's address rides along: a pipeline's renderer fetches the
        // clip itself (the 3D renderer finds the file in its own manifest).
        const url = pool.animations.find((a) => a.file === chosen)?.url ??
          null;
        const pretty = chosen.replace(/\.bvh$/i, "").replace(/[_-]/g, " ");
        // Sustained pins the BODY: mood beats stop displacing it (my face
        // still emotes) and my awareness reports the pose until I change
        // it. Without sustain, the pose holds only until the next beat.
        if (sustain) {
          notePose(conversationId, {
            family: raw,
            file: chosen,
            url,
            at: Date.now(),
          });
        } else {
          notePose(conversationId, null);
        }
        getBroadcaster().broadcastEvent("avatar_pose", {
          conversationId,
          file: chosen,
          url,
          sustained: sustain,
        }, null);
        return say(
          sustain
            ? `I hold the pose — ${pretty} — until I change it. My expressions keep moving; my body stays.`
            : `I strike it — ${pretty}.`,
        );
      }

      if (action === "change") {
        const raw = String(args.look ?? args.set ?? "").trim();
        if (!raw) return say("I need a look to change into.");
        const everywhere = args.everywhere === true;
        const lower = raw.toLowerCase();
        const looks = await scanLooks(ctx.config.dataRoot);
        // A look that actually answers to the name always wins — the
        // seeded first look on every install is keyed "default", and a
        // reset word shadowing it made that look unwearable by name.
        const matched = looks.find((l) => l.key === lower) ??
          looks.find((l) => l.name.toLowerCase() === lower);
        if (!matched && CHANGE_RESET_WORDS.has(lower)) {
          if (everywhere) {
            return say(
              `"${raw}" resets me — it isn't a look to make my everyday default. Name a look from my wardrobe.`,
            );
          }
          await setConversationLook(conversationId, null);
          return say("I slip back into my everyday look for this.");
        }
        if (!looks.length) {
          return say("I have no wardrobe on this install yet.");
        }
        const resolved = matched ??
          looks.find((l) =>
            l.key.includes(lower) || l.name.toLowerCase().includes(lower)
          );
        if (!resolved) {
          const names = looks.map((l) => l.name).join(", ");
          return say(`I don't have that look — my wardrobe: ${names}.`);
        }
        if (everywhere) {
          if (resolved.key === getAvatarSettingsGlobals().defaultLook) {
            return say(`${resolved.name} is already my everyday look.`);
          }
          await setDefaultLook(resolved.key);
          return say(
            `${resolved.name} is my everyday look everywhere now.`,
          );
        }
        if (resolved.key === getWornLookKey(conversationId)) {
          return say(`I'm already wearing ${resolved.name} here.`);
        }
        await setConversationLook(conversationId, resolved.key);
        return say(
          `I change — ${resolved.name} for this. I'll wear it whenever we're here until I change again.`,
        );
      }

      return say('Actions are "emote", "pose", or "change".');
    } catch (err) {
      console.warn("[Avatar tool] failed:", err);
      return say("My avatar didn't respond — the display may be off.");
    }
  },
};
