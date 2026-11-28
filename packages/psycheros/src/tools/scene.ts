/**
 * The scene tool — my agency over the shared scene (the avatar-omnitool
 * discipline, for the room instead of the body).
 *
 * Four actions:
 * - set: I stage this conversation — I set its scene (and optionally a
 *   named variation of it: morning/night, empty/crowded…) and may carry
 *   a light in the same call. The staging stays with the conversation
 *   until I change it or reset. There is no global default scene —
 *   everywhere unstaged is the user's own background (owner's ruling;
 *   scenes stage conversations only).
 * - lighting: I set this conversation's light — one of my presets, worn
 *   until I change it ("reset" returns to the scene's own light, or
 *   unlit). `defaultFor` saves the choice as a SCENE's default too —
 *   my places keep their own light. Lights work with or without a scene
 *   staged; they reach my body (the avatar's lights) as much as the room.
 * - create: I make a NEW scene — image generation paints its backdrop
 *   from my prompt, it's saved as a real scene of mine (revisiting a
 *   scene is the point), and I set the stage with it right here.
 * - update: I curate an existing place — edit its descriptions or its
 *   default lighting as more comes to be known. No delete, no rename.
 *
 * Available when scenes exist to stage OR image generation is configured
 * (a scene-less install can conjure its first one — the posture-tool
 * visibleIn pattern). NOT gated on the avatar system: the scene exists
 * even when the body isn't rendered.
 *
 * The tool description is appended per-request with my actual scenes (the
 * wardrobe-index pattern; EntityTurn clones the definition).
 */

import { join } from "@std/path";
import { getBroadcaster } from "../server/broadcaster.ts";
import type { Tool, ToolContext } from "./types.ts";
import type { ToolResult } from "../types.ts";
import {
  allLightNames,
  baseImageName,
  getScenes,
  getStageGlobals,
  getStageState,
  LIGHTING_PRESETS,
  readSceneManifest,
  resolveAnyLight,
  scanScenes,
  sceneDir,
  sceneKeyFor,
  setConversationLighting,
  setConversationScene,
  variationImageName,
  writeSceneManifest,
} from "../stage/mod.ts";
import type { Scene } from "../stage/mod.ts";
import type {
  ImageGenConfig,
  ImageGenSettings,
} from "../llm/image-gen-settings.ts";
import {
  getExtensionFromMediaType,
  runImageGenerator,
} from "./generate-image.ts";

/** The variation form forgives the classic stumble: naming the
 * variation after the scene ("Cathedral Bedchamber -- morning"). The
 * parent's identity comes from `of`; only the short state belongs in a
 * variation's name. Word-wise comparison (separator/case agnostic),
 * prefix or suffix; the remainder is the name. Returns null when the
 * name says nothing beyond the parent's own name. */
export function variationShortName(
  parentName: string,
  name: string,
): string | null {
  // Articles ("The Watchtower" → "watchtower at dawn") are comparison
  // noise — dropped from both sides before matching.
  const words = (s: string) =>
    s.toLowerCase().split(/[^a-z0-9]+/).filter((w) =>
      w && w !== "the" && w !== "a" && w !== "an"
    );
  const pw = words(parentName);
  const nw = words(name);
  if (!pw.length || nw.length <= pw.length) return null;
  const startsWith = pw.every((w, i) => nw[i] === w);
  const endsWith = !startsWith &&
    pw.every((w, i) => nw[nw.length - pw.length + i] === w);
  if (!startsWith && !endsWith) return null;
  const rem = startsWith
    ? nw.slice(pw.length)
    : nw.slice(0, nw.length - pw.length);
  return rem.join("-") || null;
}

/** A light id's display name — staging results state the composed light
 * (the entity can't see the post-tool state; without this it narrates
 * stale light from its turn-start stanza). */
function lightNameFor(id: string): string {
  return LIGHTING_PRESETS.find((p) => p.id === id)?.name ??
    getStageGlobals().customLights.find((c) => c.id === id)?.name ?? id;
}

/** Words that mean "clear the stage" — a deliberate reset, not a scene. */
const RESET_WORDS = new Set([
  "reset",
  "clear",
  "none",
  "off",
  "default",
  "normal",
]);

/** Words that mean "back to unlit / the scene's own light". */
const LIGHTING_RESET_WORDS = new Set([
  "reset",
  "clear",
  "none",
  "off",
  "natural",
  "default",
  "unlit",
]);

/**
 * The per-install scenes line appended to the tool description each
 * request (EntityTurn clones the definition — the wardrobe-index
 * pattern). Built from the discovered scenes on disk, so it always names
 * the actual stage; undefined when the store isn't up (early boot).
 */
export function buildSceneIndex(): string | undefined {
  try {
    const scenes = getScenes().map((s) => {
      const variations = s.variations.length
        ? ` (variations: ${s.variations.map((v) => v.key).join(", ")})`
        : "";
      return `${s.name}${
        s.description ? ` — ${s.description}` : ""
      }${variations}`;
    });
    if (!scenes.length) return undefined;
    const lights = allLightNames().join(
      ", ",
    );
    return `My scenes: ${
      scenes.join("; ")
    }. My lights: ${lights} (worn per conversation until changed; "reset" unlights).`;
  } catch {
    return undefined;
  }
}

function resolveScene(raw: string): Scene | null {
  const lower = raw.toLowerCase();
  const scenes = getScenes();
  // A scene that actually answers to the name always wins — reset words
  // resolve only after the library (a scene named "default" is stageable
  // by name; the looks shadowing lesson).
  return scenes.find((s) => s.key === lower) ??
    scenes.find((s) => s.name.toLowerCase() === lower) ??
    scenes.find((s) =>
      s.key.includes(lower) || s.name.toLowerCase().includes(lower)
    ) ?? null;
}

/** Which generator paints scene backdrops: the user's pick in Settings >
 * Scenes (stage global), else the first configured generator. Null when
 * image generation isn't set up. */
export function resolveSceneGenerator(
  settings?: ImageGenSettings,
): ImageGenConfig | null {
  const generators = settings?.generators?.filter((g) => g.enabled) ?? [];
  if (!generators.length) return null;
  const chosen = getStageGlobals().imageGeneratorId;
  return generators.find((g) => g.id === chosen) ?? generators[0];
}

function mediaTypeForExt(ext: string): string {
  switch (ext) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "gif":
      return "image/gif";
    default:
      return "image/png";
  }
}

/** Bytes → base64 (chunked — String.fromCharCode spreads choke on large
 * arrays). */
function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** The prompt actually sent: the entity's prompt + the user's standing
 * style steer from Settings > Scenes (empty steer = untouched prompt). */
export function composeScenePrompt(
  prompt: string,
  instructions: string | undefined,
): string {
  const extra = (instructions ?? "").trim();
  return extra ? `${prompt}\n\n${extra}` : prompt;
}

/** The scene's base image file (manifest reference, else a discovered
 * base.<ext>) — the input a variation is painted from. */
async function findBaseImageFile(
  dataRoot: string,
  key: string,
): Promise<string | null> {
  const manifest = await readSceneManifest(dataRoot, key);
  if (manifest?.image) return manifest.image;
  try {
    for await (const entry of Deno.readDir(sceneDir(dataRoot, key))) {
      if (entry.isFile && /^base\.(jpe?g|png|webp)$/i.test(entry.name)) {
        return entry.name;
      }
    }
  } catch { /* no dir */ }
  return null;
}

export const sceneTool: Tool = {
  definition: {
    type: "function",
    function: {
      name: "scene",
      description:
        'I set the stage of a conversation — the background scene we share, and the light we\'re in. {action:"set", scene:"..."} — I stage this conversation with one of my scenes; it stays until I change it or reset (scene:"reset" clears back to the user\'s own background). {action:"set", scene:"...", variation:"..."} — a named state of the scene (morning/night, empty/crowded…); each scene\'s variations ride with its name below. {action:"lighting", lighting:"..."} — I set the light: one of my presets (listed below), worn by this conversation until I change it; "reset" returns to the scene\'s own light. Lights reach my body as much as the room — candlelight warms my face too. {action:"create", name:"...", description:"...", prompt:"...", lighting:"..."} — I make a NEW scene: image generation paints its backdrop from my prompt, it is saved as a real scene of mine (we can revisit it any time), and I set the stage with it right here. {action:"create", of:"...", name:"morning", description:"...", prompt:"...", lighting:"..."} — I make a VARIATION of an existing scene: its base image rides back to the generator as the reference (same place, changed — describe the CHANGE in the prompt: dusk falling, lanterns lit, crowds gone), the result becomes a named state of that scene with its own lighting default, and I stage it right here. With of:, name is just the short state (variation:"..." also works). {action:"update", scene:"...", variation:"...", description:"...", detail:"...", lighting:"..."} — I curate an existing place: as more comes to be known about it, I edit its descriptions or its default lighting (a variation\'s own fields with variation:). The description is a short line of atmosphere; the lighting optional. I use this when the where should match what we\'re talking about — a scene lands harder than describing one, and a made-to-fit one lands hardest.',
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["set", "lighting", "create", "update"],
            description:
              "set (stage a scene), lighting (set the light), create (generate a new scene or a variation of one), update (edit a scene's or variation's description, detail, or default lighting)",
          },
          scene: {
            type: "string",
            description:
              'For action="set": the scene to stage, named loosely. "reset" (or "clear", "none"…) clears the staging.',
          },
          defaultFor: {
            type: "string",
            description:
              'For action="lighting": also save the light as the DEFAULT for the named scene — worn now AND whenever that scene is staged fresh (loose name; "reset" with this clears the scene\'s default).',
          },
          of: {
            type: "string",
            description:
              'For action="create": the existing scene to paint a VARIATION of, named loosely — its base image becomes the reference for the generation.',
          },
          variation: {
            type: "string",
            description:
              'For action="set": a named state of the scene, when it has them (each scene\'s variations are listed with its name). For action="create" with of: — the variation\'s short name (same as name).',
          },
          lighting: {
            type: "string",
            description:
              'The light: for action="lighting" (or riding action="set"/"create" to stage scene and light in one call, or as the optional default for what create makes), named loosely (candle, moon, neon…). For action="lighting", "reset" (or "natural", "off"…) clears it back to the scene\'s own light.',
          },
          name: {
            type: "string",
            description:
              "For action=\"create\": the scene's name; with of:, the variation's short state name (morning, night, crowded).",
          },
          description: {
            type: "string",
            description:
              'For action="create": one short line of atmosphere for what\'s made, saved with it (how I find it again). For action="update": the scene\'s (or variation\'s) new short description.',
          },
          detail: {
            type: "string",
            description:
              'For action="create": the longer lived-in description — landmarks, frequented spots, shared history. Shown to me in my awareness while this scene is staged (the short description is the index line). Optional.',
          },
          prompt: {
            type: "string",
            description:
              'For action="create": the image-generation prompt. A new scene: the backdrop, complete and descriptive (a place, its light, its mood). A variation: the CHANGE from the base image (dusk falling, lanterns lit, crowds gone) — the base rides along as reference.',
          },
        },
        required: ["action"],
      },
    },
  },
  // The scenes master switch gates the tool (the avatar `enabled`
  // pattern); then scenes to stage OR image generation to conjure the
  // first one (the posture-tool visibleIn pattern — the generator check
  // needs the turn config, which loop.ts threads into getDefinitions).
  visibleIn: (ctx) => {
    try {
      if (!getStageGlobals().scenesEnabled) return false;
      if (getScenes().length > 0) return true;
    } catch { /* store not up */ }
    const generators = ctx?.config?.imageGenSettings?.generators;
    return Array.isArray(generators) && generators.length > 0;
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
      if (action === "set") {
        const raw = String(args.scene ?? args.set ?? "").trim();
        if (!raw) return say("I need a scene to stage.");
        const lower = raw.toLowerCase();
        const scenes = getScenes();
        if (!scenes.length) {
          return say("I have no scenes on this install yet.");
        }
        const matched = resolveScene(raw);
        if (!matched && RESET_WORDS.has(lower)) {
          const result = await setConversationScene(
            conversationId,
            null,
            null,
          );
          return result.ok
            ? say(
              "I clear the stage — back to my user's own background for this.",
            )
            : say("The stage didn't respond.");
        }
        if (!matched) {
          const names = scenes.map((s) => s.name).join(", ");
          return say(`I don't have that scene — my scenes: ${names}.`);
        }

        // A variation may ride along; it can also be set alone against the
        // conversation's current scene.
        let variation: string | null = null;
        const rawVariation = String(args.variation ?? "").trim();
        if (rawVariation) {
          const target = matched;
          const vLower = rawVariation.toLowerCase();
          variation = target.variations.find((v) => v.key === vLower)?.key ??
            target.variations.find((v) =>
              v.key.includes(vLower) ||
              (v.description ?? "").toLowerCase().includes(vLower)
            )?.key ?? null;
          if (!variation) {
            const known = target.variations.map((v) => v.key).join(", ");
            return say(
              `${target.name} has no "${rawVariation}" state${
                known ? ` — its variations: ${known}` : ""
              }.`,
            );
          }
        }

        // A light may ride the same call — one step stages scene + light
        // (reset words clear the override).
        const setLightingRaw = String(args.lighting ?? "").trim();
        let ridePreset: { id: string; name: string } | null | "clear" = null;
        if (setLightingRaw) {
          if (LIGHTING_RESET_WORDS.has(setLightingRaw.toLowerCase())) {
            ridePreset = "clear";
          } else {
            const p = resolveAnyLight(setLightingRaw);
            if (!p) {
              const names = allLightNames()
                .join(", ");
              return say(`I don't know that light — my lights: ${names}.`);
            }
            ridePreset = { id: p.id, name: p.name };
          }
        }

        const current = getStageState(conversationId);
        const currentVariation = current.variation?.key ?? null;
        const alreadyStaged = current.scene?.key === matched.key &&
          (variation ?? matched.defaultVariation) ===
            (currentVariation ?? matched.defaultVariation);
        // A ride-along light still applies when the staging itself is
        // unchanged — "already" must not swallow it.
        if (alreadyStaged && !ridePreset) {
          const light = getStageState(conversationId).lighting;
          return say(
            `The stage is already ${matched.name} here${
              light ? `, ${lightNameFor(light.id).toLowerCase()} lighting` : ""
            }.`,
          );
        }
        if (!alreadyStaged) {
          const result = await setConversationScene(
            conversationId,
            matched.key,
            variation,
          );
          if (!result.ok) {
            return say("The stage didn't respond.");
          }
        }
        if (ridePreset) {
          await setConversationLighting(
            conversationId,
            ridePreset === "clear" ? null : ridePreset.id,
          );
        }
        // The ride-along note when given; otherwise the COMPOSED light —
        // a fresh staging brings the scene's own default, and the result
        // is the only place the entity learns it.
        const lightNote = ridePreset && ridePreset !== "clear"
          ? ` under ${ridePreset.name}`
          : ridePreset === "clear"
          ? ", light back to the scene's own"
          : (() => {
            const light = getStageState(conversationId).lighting;
            return light
              ? `, ${lightNameFor(light.id).toLowerCase()} lighting`
              : "";
          })();
        if (variation) {
          const v = matched.variations.find((v) => v.key === variation);
          return say(
            `I set the stage — ${matched.name}, ${
              v?.description ?? variation
            }${lightNote}. It stays until I change it.`,
          );
        }
        return say(
          `I set the stage — ${matched.name} for this${lightNote}. It stays until I change it.`,
        );
      }

      if (action === "lighting") {
        const raw = String(args.lighting ?? "").trim();
        if (!raw) return say("I need a light to set.");
        const lower = raw.toLowerCase();
        const isReset = LIGHTING_RESET_WORDS.has(lower);
        // `defaultFor` saves the choice as a SCENE's default too — the
        // entity curating its own places (reset clears the default).
        const defaultForRaw = String(args.defaultFor ?? args.default_for ?? "")
          .trim();
        let defaultTarget: Scene | null = null;
        if (defaultForRaw) {
          defaultTarget = resolveScene(defaultForRaw);
          if (!defaultTarget) {
            const names = getScenes().map((s) => s.name).join(", ");
            return say(`I don't have that scene — my scenes: ${names}.`);
          }
        }
        let preset: { id: string; name: string } | null = null;
        if (!isReset) {
          const p = resolveAnyLight(raw);
          if (!p) {
            const names = allLightNames()
              .join(", ");
            return say(`I don't know that light — my lights: ${names}.`);
          }
          preset = { id: p.id, name: p.name };
        }
        await setConversationLighting(conversationId, preset?.id ?? null);
        if (defaultTarget) {
          const manifest =
            (await readSceneManifest(ctx.config.dataRoot, defaultTarget.key)) ??
              {
                name: defaultTarget.name,
              };
          manifest.lighting = preset?.id;
          await writeSceneManifest(
            ctx.config.dataRoot,
            defaultTarget.key,
            manifest,
          );
          await scanScenes(ctx.config.dataRoot);
          getBroadcaster().broadcastEvent(
            "scene_changed",
            { conversationId: null },
            null,
          );
        }
        if (isReset) {
          return say(
            defaultTarget
              ? `I let the light go, and I clear ${defaultTarget.name}'s default — its own light, wherever we are there.`
              : "I let the light go back to whatever the scene calls for — or plain daylight.",
          );
        }
        return say(
          defaultTarget
            ? `${
              preset!.name
            } it is — worn now, and it's ${defaultTarget.name}'s default light whenever we're there.`
            : `${preset!.name} it is — I carry it until I change the light.`,
        );
      }

      // update: I curate my own places — edit a scene's (or a variation's)
      // description, detail, and default lighting as more comes to be
      // known about them. No delete, no rename.
      if (action === "update") {
        const sceneRaw = String(args.scene ?? args.of ?? "").trim();
        if (!sceneRaw) return say("I need the scene I'm updating.");
        const target = resolveScene(sceneRaw);
        if (!target) {
          const names = getScenes().map((s) => s.name).join(", ");
          return say(`I don't have that scene — my scenes: ${names}.`);
        }
        const variationRaw = String(args.variation ?? "").trim();
        const hasDescription = typeof args.description === "string";
        const hasDetail = typeof args.detail === "string";
        const hasLighting = String(args.lighting ?? "").trim() !== "";
        if (!hasDescription && !hasDetail && !hasLighting) {
          return say(
            "Nothing to update — give me a description, detail, or lighting.",
          );
        }
        if (
          hasLighting && LIGHTING_RESET_WORDS.has(
            String(args.lighting).trim().toLowerCase(),
          )
        ) {
          return say(
            "\"reset\" doesn't fit here — update sets a default; to clear a scene's light, the user edits it in Settings.",
          );
        }
        const manifest =
          await readSceneManifest(ctx.config.dataRoot, target.key) ??
            { name: target.name };
        let updated = "";
        if (variationRaw) {
          const existing = manifest.variations?.[variationRaw];
          if (!existing) {
            return say(
              `${target.name} has no "${variationRaw}" variation — its variations: ${
                target.variations.map((v) => v.key).join(", ") || "(none)"
              }.`,
            );
          }
          const v = { ...existing };
          if (hasDescription) {
            v.description = String(args.description).trim() || undefined;
          }
          if (hasDetail) v.detail = String(args.detail).trim() || undefined;
          if (hasLighting) {
            const preset = resolveAnyLight(String(args.lighting).trim());
            if (!preset) {
              const names = allLightNames().join(", ");
              return say(`I don't know that light — my lights: ${names}.`);
            }
            v.lighting = preset.id;
          }
          manifest.variations = {
            ...(manifest.variations ?? {}),
            [variationRaw]: v,
          };
          updated = `${target.name}'s ${variationRaw}`;
        } else {
          if (hasDescription) {
            manifest.description = String(args.description).trim() || undefined;
          }
          if (hasDetail) {
            manifest.detail = String(args.detail).trim() || undefined;
          }
          if (hasLighting) {
            const preset = resolveAnyLight(String(args.lighting).trim());
            if (!preset) {
              const names = allLightNames().join(", ");
              return say(`I don't know that light — my lights: ${names}.`);
            }
            manifest.lighting = preset.id;
          }
          updated = target.name;
        }
        await writeSceneManifest(ctx.config.dataRoot, target.key, manifest);
        await scanScenes(ctx.config.dataRoot);
        getBroadcaster().broadcastEvent(
          "scene_changed",
          { conversationId: null },
          null,
        );
        return say(`Updated ${updated}.`);
      }

      if (action === "create") {
        const ofEarly = String(args.of ?? args.scene ?? "").trim();
        // The variation form takes `variation:` for its short name (the
        // staging action's own vocabulary) — `name:` still works.
        const name = String(
          (ofEarly ? args.variation ?? args.name : args.name) ?? "",
        ).trim();
        const prompt = String(args.prompt ?? "").trim();
        const description = String(args.description ?? "").trim();
        const detail = String(args.detail ?? "").trim();
        if (!name) {
          return say(
            ofEarly
              ? "I need the variation's short name — the state, like morning or crowded."
              : "I need a name for it.",
          );
        }
        if (!prompt) return say("I need a prompt to paint its backdrop.");

        // Optional lighting default for what's made — named loosely,
        // same vocabulary as the lighting action.
        let presetId: string | undefined;
        const rawLighting = String(args.lighting ?? "").trim();
        if (
          rawLighting && !LIGHTING_RESET_WORDS.has(rawLighting.toLowerCase())
        ) {
          const preset = resolveAnyLight(rawLighting);
          if (!preset) {
            const names = allLightNames()
              .join(", ");
            return say(`I don't know that light — my lights: ${names}.`);
          }
          presetId = preset.id;
        }

        const generator = resolveSceneGenerator(ctx.config?.imageGenSettings);
        if (!generator) {
          return say("Image generation is not configured for this.");
        }
        const dataRoot = ctx.config.dataRoot;

        // `of` makes a VARIATION: the parent scene's base image rides
        // back to the generator as the reference (image-to-image), and
        // the result becomes a named state of that scene.
        const ofRaw = ofEarly;
        if (ofRaw) {
          const parent = resolveScene(ofRaw);
          if (!parent) {
            const names = getScenes().map((s) => s.name).join(", ");
            return say(`I don't have that scene — my scenes: ${names}.`);
          }
          const baseFile = await findBaseImageFile(dataRoot, parent.key);
          if (!baseFile) {
            return say(
              `${parent.name} has no image yet to paint a variation from.`,
            );
          }
          const baseBytes = await Deno.readFile(
            join(sceneDir(dataRoot, parent.key), baseFile),
          );
          const baseExt = (baseFile.split(".").pop() ?? "png").toLowerCase();

          // The variation's SHORT name — naming it after its scene
          // ("X -- morning") is forgiven down to the state alone; the
          // parent's bare name is refused, BEFORE any generation burns.
          const shortName = variationShortName(parent.name, name);
          if (
            shortName === null &&
            name.toLowerCase() === parent.name.toLowerCase()
          ) {
            return say(
              `That's just ${parent.name}'s own name — the variation needs its short name, the state: morning, night, crowded…`,
            );
          }

          let result: { imageData: string; mediaType: string };
          try {
            result = await runImageGenerator(
              generator,
              composeScenePrompt(
                prompt,
                getStageGlobals().imageGenInstructions,
              ),
              {
                inputImage: {
                  data: bytesToBase64(baseBytes),
                  mediaType: mediaTypeForExt(baseExt),
                },
              },
            );
          } catch (err) {
            console.warn("[Scene tool] variation generation failed:", err);
            return say(
              "The variation didn't come through — the image generator failed.",
            );
          }

          // A unique variation key for the kept SHORT name.
          const baseVKey = sceneKeyFor(shortName ?? name) || "variation";
          let vKey = baseVKey;
          let n = 2;
          while (parent.variations.some((v) => v.key === vKey)) {
            vKey = `${baseVKey}-${n++}`;
          }

          const ext = getExtensionFromMediaType(result.mediaType);
          const imageFile = variationImageName(vKey, ext);
          await Deno.writeFile(
            join(sceneDir(dataRoot, parent.key), imageFile),
            Uint8Array.from(atob(result.imageData), (c) => c.charCodeAt(0)),
          );
          const manifest = await readSceneManifest(dataRoot, parent.key) ?? {
            name: parent.name,
          };
          const variations = { ...(manifest.variations ?? {}) };
          variations[vKey] = {
            ...(description ? { description } : {}),
            ...(detail ? { detail } : {}),
            ...(presetId ? { lighting: presetId } : {}),
            image: imageFile,
          };
          await writeSceneManifest(dataRoot, parent.key, {
            ...manifest,
            variations,
          });
          await scanScenes(dataRoot);
          await setConversationScene(conversationId, parent.key, vKey);
          // An explicit lighting choice IS the lighting action — set the
          // override too, or an earlier explicit light in this
          // conversation would beat the new variation's default.
          if (presetId) await setConversationLighting(conversationId, presetId);
          const promptOnlyNote =
            ["venice", "novelai", "sdwebui", "comfyui"].includes(
                generator.provider,
              )
              ? " (that generator paints fresh — it doesn't take the base image as reference)"
              : "";
          return say(
            `I paint ${parent.name} a new state — ${vKey} — and stage it now.${promptOnlyNote}`,
          );
        }

        let result: { imageData: string; mediaType: string };
        try {
          // Wide by default — a backdrop's job is to fill the stage.
          result = await runImageGenerator(
            generator,
            composeScenePrompt(prompt, getStageGlobals().imageGenInstructions),
            {
              aspectRatio: "16:9",
            },
          );
        } catch (err) {
          console.warn("[Scene tool] backdrop generation failed:", err);
          return say(
            "The backdrop didn't come through — the image generator failed.",
          );
        }

        // A unique key for a kept name.
        const baseKey = sceneKeyFor(name) || "scene";
        let key = baseKey;
        let n = 2;
        while (getScenes().some((s) => s.key === key)) {
          key = `${baseKey}-${n++}`;
        }

        const ext = getExtensionFromMediaType(result.mediaType);
        const imageFile = baseImageName(ext);
        await Deno.mkdir(sceneDir(dataRoot, key), { recursive: true });
        await Deno.writeFile(
          join(sceneDir(dataRoot, key), imageFile),
          Uint8Array.from(atob(result.imageData), (c) => c.charCodeAt(0)),
        );
        await writeSceneManifest(dataRoot, key, {
          name,
          ...(description ? { description } : {}),
          ...(detail ? { detail } : {}),
          ...(presetId ? { lighting: presetId } : {}),
          image: imageFile,
          generated: true,
        });
        await scanScenes(dataRoot);
        await setConversationScene(conversationId, key, null);
        // Same rule as variations: an explicit lighting choice here is an
        // explicit lighting action (an earlier override would otherwise
        // beat the fresh scene's default).
        if (presetId) await setConversationLighting(conversationId, presetId);
        // The composed light states itself here too — a made scene
        // without an explicit light composes unlit.
        const madeLight = getStageState(conversationId).lighting;
        return say(
          presetId
            ? `I make ${name} — a new scene of mine, saved for whenever we want it back — and set the stage with it under ${
              lightNameFor(presetId)
            }.`
            : `I make ${name} — a new scene of mine, saved for whenever we want it back — and set the stage with it${
              madeLight
                ? `, ${lightNameFor(madeLight.id).toLowerCase()} lighting`
                : ""
            }.`,
        );
      }

      return say('Actions are "set", "lighting", "create", and "update".');
    } catch (err) {
      console.warn("[Scene tool] failed:", err);
      return say("The stage didn't respond.");
    }
  },
};
