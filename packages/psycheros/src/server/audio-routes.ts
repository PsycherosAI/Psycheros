/**
 * Audio routes — audio clips and uploaded files
 * (docs/design/audio-clips.md). Files live under `.psycheros/audio/`; an
 * audio attachment is understood once, right before its turn, and reaches
 * the entity as the `[USER_AUDIO: …]` marker.
 */

import {
  applyAudioSettingsPatch,
  audioMediaType,
  clipListeners,
  fileExists,
  formatDuration,
  isWav,
  loadAudioSettings,
  markerNeedsRetry,
  parseAudioMarker,
  purgeAllAudio,
  resolveAudioSource,
  resolveAudioUrl,
  retryAudioUnderstanding,
  saveAudioSettings,
  storeClip,
  storeUpload,
  wavDurationMs,
} from "../audio/mod.ts";
import { type GeneralSettings, renderMessage } from "./templates.ts";
import { audioDepsFrom, loadGeneralSettings } from "./routes.ts";
import type { RouteContext } from "./routes.ts";

const JSON_HEADERS = { "Content-Type": "application/json" };
/** About twenty minutes of 16 kHz mono, as a WAV. */
const MAX_WAV_BYTES = 40 * 1024 * 1024;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** GET /api/audio/status — should the chat bar's Send button turn into a
 * microphone? Only while audio clips are enabled AND something can hear a
 * clip. */
export async function handleAudioStatus(ctx: RouteContext): Promise<Response> {
  const settings = await loadAudioSettings(ctx.dataRoot);
  const source = resolveAudioSource(settings, audioDepsFrom(ctx));
  return json({ micAvailable: settings.enabled && source.kind !== "none" });
}

// =============================================================================
// Upload + serving
// =============================================================================

/**
 * POST /api/audio/clips — store an audio clip or an uploaded audio file.
 * Multipart: `kind` (clip | upload), `wav` (a 16 kHz mono WAV — the clip
 * itself, or an upload's rendition), and for uploads `file` (the original
 * bytes) and `name`. The length comes from the WAV, never from the client.
 */
export async function handleUploadAudio(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const form = await request.formData();
    const kind = String(form.get("kind") ?? "clip");
    const wavFile = form.get("wav");
    if (!(wavFile instanceof File)) {
      return json({ error: "No audio was sent." }, 400);
    }
    const wav = new Uint8Array(await wavFile.arrayBuffer());
    if (!isWav(wav)) {
      return json({ error: "The audio did not arrive as WAV." }, 400);
    }
    if (wav.byteLength > MAX_WAV_BYTES) {
      return json({ error: "That audio is too long to send." }, 413);
    }
    if (wavDurationMs(wav) < 250) {
      return json({ error: "The clip is too short to hear anything." }, 400);
    }

    let stored: Awaited<ReturnType<typeof storeClip>>;
    if (kind === "upload") {
      const original = form.get("file");
      if (!(original instanceof File)) {
        return json({ error: "The original file was not sent." }, 400);
      }
      stored = await storeUpload(
        ctx.dataRoot,
        new Uint8Array(await original.arrayBuffer()),
        String(form.get("name") || original.name || "audio"),
        wav,
      );
    } else {
      stored = await storeClip(ctx.dataRoot, wav);
    }
    return json({
      id: stored.id,
      url: stored.url,
      attachmentKind: "audio",
      audioKind: stored.kind,
      name: stored.name,
      durationMs: stored.durationMs,
      duration: formatDuration(stored.durationMs),
    });
  } catch (error) {
    console.error("[Audio] Upload failed:", errorText(error));
    return json({ error: "The audio could not be stored." }, 500);
  }
}

/** A file's bytes with byte-range support — `<audio>` asks for ranges, and
 * a plain 200 breaks seeking and duration on Safari. */
function rangeResponse(
  bytes: Uint8Array,
  mediaType: string,
  request: Request,
): Response {
  const size = bytes.byteLength;
  const base = {
    "Content-Type": mediaType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };
  const range = request.headers.get("range");
  const match = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (!match) {
    return new Response(bytes as Uint8Array<ArrayBuffer>, {
      headers: { ...base, "Content-Length": String(size) },
    });
  }
  let start: number, end: number;
  if (match[1] === "") {
    // `bytes=-N` asks for the last N bytes.
    start = Math.max(0, size - Number(match[2]));
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Number(match[2]);
  }
  if (
    !Number.isFinite(start) || !Number.isFinite(end) || start > end ||
    start >= size
  ) {
    return new Response(null, {
      status: 416,
      headers: { ...base, "Content-Range": `bytes */${size}` },
    });
  }
  end = Math.min(end, size - 1);
  return new Response(bytes.subarray(start, end + 1).slice(), {
    status: 206,
    headers: {
      ...base,
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": String(end - start + 1),
    },
  });
}

/**
 * GET /audio/<kind>/<file> — serve a clip, an upload's original, or an
 * entity clip. The understanding renditions and the metadata sidecars are
 * not served.
 */
export async function handleServeAudio(
  ctx: RouteContext,
  request: Request,
  path: string,
): Promise<Response> {
  const name = path.split("/").pop() ?? "";
  if (name.endsWith(".json") || name.endsWith(".u.wav")) {
    return new Response("Not found", { status: 404 });
  }
  const resolved = resolveAudioUrl(ctx.dataRoot, path);
  if (!resolved || !fileExists(resolved)) {
    return new Response("Not found", { status: 404 });
  }
  const bytes = await Deno.readFile(resolved);
  return rangeResponse(bytes, audioMediaType(name), request);
}

// =============================================================================
// Retry
// =============================================================================

/**
 * POST /api/messages/:id/retry-understanding — run the understanding again
 * for a clip that was sent unheard, and rewrite its marker. The message is
 * not marked edited: this is its record being completed.
 */
export async function handleRetryUnderstanding(
  ctx: RouteContext,
  messageId: string,
  request: Request,
): Promise<Response> {
  const message = ctx.db.getMessageById(messageId);
  if (!message || message.role !== "user") {
    return json({ error: "Message not found." }, 404);
  }
  if (!markerNeedsRetry(message.content)) {
    return json(
      { error: "That message has no audio left to understand." },
      400,
    );
  }
  const parsed = parseAudioMarker(message.content);
  if (!parsed) return json({ error: "That message holds no audio." }, 400);
  const body = await request.json().catch(() => ({})) as {
    conversationId?: string;
  };
  const result = await retryAudioUnderstanding(
    audioDepsFrom(ctx),
    parsed.url,
    parsed.text,
  );
  if ("error" in result) return json({ error: result.error }, result.status);

  ctx.db.rewriteMessageContent(messageId, result.content);
  if (body.conversationId) {
    ctx.chatRAG?.indexMessage(
      messageId,
      body.conversationId,
      "user",
      result.content,
    )
      .catch((error) =>
        console.warn("[Audio] Re-index failed:", errorText(error))
      );
  }

  const displayNames: GeneralSettings = await loadGeneralSettings(ctx.dataRoot);
  const updated = ctx.db.getMessageById(messageId);
  return json({
    success: true,
    content: result.content,
    html: updated ? renderMessage(updated, undefined, displayNames) : "",
  });
}

// =============================================================================
// Settings
// =============================================================================

/** POST /api/audio/settings — an overlay: `enabled` is the audio-clips
 * switch (the chat bar's microphone), `listener` is the id of the listening
 * service that hears clips (or "none"), `retentionDays` is how long
 * recordings are kept. A field that is absent keeps its value. */
export async function handleSaveAudioSettings(
  ctx: RouteContext,
  request: Request,
): Promise<Response> {
  try {
    const body = await request.json().catch(() => ({})) as {
      enabled?: unknown;
      listener?: unknown;
      retentionDays?: unknown;
    };
    const patch: Parameters<typeof applyAudioSettingsPatch>[1] = {};
    if (body.enabled !== undefined) patch.enabled = body.enabled;
    if (body.listener !== undefined) {
      const id = typeof body.listener === "string" ? body.listener : "";
      if (id && id !== "none") {
        const chosen = ctx.getVoiceSettings().listening.find((p) =>
          p.id === id
        );
        if (!chosen) {
          return json(
            { error: "That listening service no longer exists." },
            400,
          );
        }
        if (!clipListeners(ctx.getVoiceSettings()).some((p) => p.id === id)) {
          return json({
            error:
              "Browser speech recognition only works during a live call; it cannot listen to clips.",
          }, 400);
        }
      }
      patch.listener = id && id !== "none" ? { kind: "listening", id } : {
        kind: "none",
      };
    }
    if (body.retentionDays !== undefined) {
      patch.retentionDays = body.retentionDays;
    }
    const next = applyAudioSettingsPatch(
      await loadAudioSettings(ctx.dataRoot),
      patch,
    );
    await saveAudioSettings(ctx.dataRoot, next);
    return json({
      success: true,
      enabled: next.enabled,
      listener: next.listener,
      retentionDays: next.retentionDays,
    });
  } catch (error) {
    console.error("[Audio] Settings save failed:", errorText(error));
    return json({ error: "Settings could not be saved." }, 500);
  }
}

/** POST /api/audio/purge — remove every clip and upload now. The entity's
 * own clips stay. */
export async function handlePurgeAudio(ctx: RouteContext): Promise<Response> {
  const purged = await purgeAllAudio(ctx.dataRoot);
  return json({ success: true, purged });
}
