/**
 * Image Generation Tool Implementation
 *
 * I use this tool to generate images through configured providers
 * (OpenRouter, ComfyUI, or native). I choose the appropriate generator
 * based on context, and can include anchor images for style/character
 * consistency or user-uploaded images as references.
 */

import { join } from "@std/path";
import JSZip from "jszip";
import type { ToolResult } from "../types.ts";
import type { Tool, ToolContext } from "./types.ts";
import type {
  CommonImageGenParams,
  ImageGenConfig,
} from "../llm/image-gen-settings.ts";
import { getActiveCaptioning } from "../llm/image-gen-settings.ts";
import {
  generatedFullsDir,
  loadImageLibrarySettings,
  resolveEntityImagePath,
  thumbsDir,
} from "../image-library/mod.ts";
import { captionImageDual } from "./describe-image.ts";
import { generateThumbnail } from "../utils/thumbnail.ts";
import { resolveSnapshot } from "./snapshot.ts";
import type { SnapshotRef } from "./snapshot.ts";

// =============================================================================
// Tool Definition
// =============================================================================

export const generateImageTool: Tool = {
  definition: {
    type: "function",
    function: {
      name: "generate_image",
      description:
        "I use this to generate an image or iterate on a previous one. I choose the appropriate generator_id " +
        "based on the user's request and available generators. I can include " +
        "anchor_images by ID as style/character references, user_image_path " +
        "if the user provided an image with their message, or input_image_path " +
        "with a path to a previously generated image for reference-based iteration. " +
        "For gateway generators I write natural-language prompts — complete descriptive " +
        "sentences, subject first, literal text to appear in the image wrapped in " +
        'double quotes with its placement named (e.g. a sign reading "COFFEE" above ' +
        "the door) — not comma-separated tag lists. " +
        "Images I generate appear as actual images in the conversation automatically. " +
        "I do NOT output [IMAGE:] markers or image code in my text — I simply describe " +
        "or discuss the image naturally, and it will appear visually for the user.",
      parameters: {
        type: "object",
        properties: {
          generator_id: {
            type: "string",
            description:
              "The ID (not the display name) of the image generator to use. The ID is the alphanumeric string shown after 'ID:' in the generators list (e.g. 'a1b2c3d4').",
          },
          prompt: {
            type: "string",
            description:
              "The image generation prompt describing what I want to create",
          },
          negative_prompt: {
            type: "string",
            description:
              "Optional negative prompt — things I want to avoid in the image. " +
              "Whether this works depends on the generator: gateways without " +
              "guidance ignore it (the tool result will say so — then I fold " +
              "what I want into the prompt itself as positive phrasing), while " +
              "guidance-capable gateways weigh it for real.",
          },
          anchor_ids: {
            type: "array",
            items: { type: "string" },
            description:
              "Optional list of anchor image IDs to include as style/character references",
          },
          user_image_path: {
            type: "string",
            description:
              "Optional path to a user-uploaded image to use as reference",
          },
          input_image_path: {
            type: "string",
            description:
              "Optional path to an existing image to use as a starting reference for iteration/modification",
          },
          aspect_ratio: {
            type: "string",
            description:
              "Optional aspect ratio for the generated image. Supported values: '1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '5:4', '4:5', '21:9'. If not provided, uses the generator's default.",
          },
        },
        required: ["generator_id", "prompt"],
      },
    },
  },
  execute,
};

/** The snapshot option, grafted onto the definition per request when the
 * avatar or scenes system is on (the loop's clone pattern — the base
 * schema and the Settings UI stay snapshot-free on bare installs). */
export function withSnapshotOption(def: typeof generateImageTool.definition) {
  const params = def.function.parameters as {
    properties: Record<string, unknown>;
  };
  return {
    ...def,
    function: {
      ...def.function,
      description: def.function.description +
        "\n\nsnapshot: set true to photograph this moment — the staged scene's current image and my worn look's reference image ride as references, so the place and I come out right. When the user belongs in the picture, their anchor rides too (add its ID to anchor_ids). No scene staged is fine (I am the reference); a look without a reference image, or a staged scene without an image, is not — the tool tells me exactly what's missing and how to substitute (anchor_ids, or description) instead of generating something untrue.",
      parameters: {
        ...def.function.parameters,
        properties: {
          ...params.properties,
          snapshot: {
            type: "boolean",
            description:
              "Set true to photograph this moment — the staged scene's image and my worn look's reference image ride as references.",
          },
        },
      },
    },
  };
}

// =============================================================================
// OpenRouter Provider
// =============================================================================

/**
 * OpenRouter model families that only emit image output. Requesting
 * `modalities: ["image", "text"]` against one of these fails on the provider
 * side (observed locally as a 404 for Flux). I match by substring on the model
 * id so vendor rebranding (e.g. `black-forest-labs/flux.2-max`) still hits.
 */
const OPENROUTER_IMAGE_ONLY_PATTERNS = [
  "black-forest-labs", // Flux
  "flux",
  "sourceful",
  "recraft",
  "mai-image", // Microsoft MAI Image
  "grok-imagine",
  "seedream",
];

export function isOpenRouterImageOnlyModel(model: string): boolean {
  const lower = model.toLowerCase();
  return OPENROUTER_IMAGE_ONLY_PATTERNS.some((p) => lower.includes(p));
}

/**
 * Normalize a user-pasted OpenRouter base URL. I strip trailing slashes and a
 * trailing `/chat/completions` so that pasting the full endpoint — a common
 * copy-paste mistake — does not double the path into
 * `…/chat/completions/chat/completions`.
 */
export function normalizeOpenRouterBaseUrl(raw: string): string {
  return raw.trim()
    .replace(/\/+$/, "")
    .replace(/\/chat\/completions\/?$/i, "");
}

/**
 * Extract image data from an OpenRouter chat completions response.
 * The response `content` may be:
 *   - An array of content parts: [{ type: "image_url", image_url: { url: "data:..." } }, ...]
 *   - A string containing a data URI or markdown image
 *   - A string with no image (error)
 */
function extractImageFromContent(
  content: unknown,
): { imageData: string; mediaType: string } {
  // Handle content as array of parts (standard for image-generating models)
  if (Array.isArray(content)) {
    for (const part of content) {
      if (part?.type === "image_url" && part.image_url?.url) {
        const url = part.image_url.url;
        // Base64 data URI
        const dataMatch = url.match(/^data:(image\/\w+);base64,(.+)$/);
        if (dataMatch) {
          return { imageData: dataMatch[2], mediaType: dataMatch[1] };
        }
        // Remote URL — download it
        // (handled after the loop below)
      }
      // Also handle inlineData (some providers return this format through OpenRouter)
      if (part?.inlineData && !part.thought) {
        return {
          imageData: (part.inlineData as { data: string }).data,
          mediaType: (part.inlineData as { mimeType?: string }).mimeType ||
            "image/png",
        };
      }
    }
    // If no base64 data URI found, check for remote URLs in image_url parts
    for (const part of content) {
      if (part?.type === "image_url" && part.image_url?.url) {
        const url = String(part.image_url.url);
        if (url.startsWith("http")) {
          // Return a marker that the caller should fetch
          throw new Error(`OpenRouter returned a remote image URL: ${url}`);
        }
      }
    }
    throw new Error("OpenRouter response content array contained no image");
  }

  // Handle content as string
  if (typeof content === "string") {
    // Check for base64 data URI
    const base64Match = content.match(
      /data:image\/(\w+);base64,([A-Za-z0-9+/=]+)/,
    );
    if (base64Match) {
      return {
        imageData: base64Match[2],
        mediaType: `image/${base64Match[1]}`,
      };
    }
    // Check for markdown image syntax
    const urlMatch = content.match(/!\[.*?\]\((https?:\/\/[^\s)]+)\)/);
    if (urlMatch) {
      throw new Error(`OpenRouter returned a remote image URL: ${urlMatch[1]}`);
    }
    throw new Error("OpenRouter response text did not contain an image");
  }

  throw new Error("OpenRouter returned no content in the response");
}

async function generateViaOpenRouter(
  config: ImageGenConfig,
  prompt: string,
  negativePrompt: string | undefined,
  anchorImages: Array<{ data: string; mediaType: string }>,
  userImage: { data: string; mediaType: string } | undefined,
  inputImage: { data: string; mediaType: string } | undefined,
): Promise<{ imageData: string; mediaType: string }> {
  const settings = config.settings.openrouter;
  if (!settings) {
    throw new Error("OpenRouter settings not configured for this generator");
  }

  const baseUrl = normalizeOpenRouterBaseUrl(
    settings.baseUrl || "https://openrouter.ai/api/v1",
  );
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Authorization": `Bearer ${sanitizeHeaderValue(settings.apiKey)}`,
  };

  // Build user message content — include reference images inline
  const messageContent: Array<
    { type: string; text?: string; image_url?: { url: string } }
  > = [];

  for (const img of anchorImages) {
    messageContent.push({
      type: "image_url",
      image_url: { url: `data:${img.mediaType};base64,${img.data}` },
    });
  }

  if (userImage) {
    messageContent.push({
      type: "image_url",
      image_url: {
        url: `data:${userImage.mediaType};base64,${userImage.data}`,
      },
    });
  }

  if (inputImage) {
    messageContent.push({
      type: "image_url",
      image_url: {
        url: `data:${inputImage.mediaType};base64,${inputImage.data}`,
      },
    });
  }

  // Build text part — fold in negative prompt if present
  let textPrompt = prompt;
  if (negativePrompt) {
    textPrompt += `\n\nStyle requirements: avoid ${negativePrompt}.`;
  }
  messageContent.push({ type: "text", text: textPrompt });

  const params = config.settings.params;
  const aspectRatio = params.aspect_ratio ||
    mapToAspectRatio(params.width, params.height);
  const imageSize = mapToImageSize(params.width);

  const imageConfig: Record<string, string> = {
    aspect_ratio: aspectRatio,
  };
  if (imageSize !== "1K") {
    imageConfig.image_size = imageSize;
  }

  const modalities = isOpenRouterImageOnlyModel(settings.model)
    ? ["image"]
    : ["image", "text"];

  const body: Record<string, unknown> = {
    model: settings.model,
    messages: [{ role: "user", content: messageContent }],
    modalities,
    image_config: imageConfig,
  };

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenRouter API error (${response.status}): ${errorText}`);
  }

  const chatData = await response.json() as Record<string, unknown>;

  const choices = chatData.choices as
    | Array<Record<string, unknown>>
    | undefined;
  const message = choices?.[0]?.message as Record<string, unknown> | undefined;

  // OpenRouter returns images in message.images[] (not message.content)
  // Format: [{ type: "image_url", image_url: { url: "data:image/png;base64,..." } }]
  const images = message?.images as Array<Record<string, unknown>> | undefined;
  if (images && images.length > 0) {
    const imgUrl = images[0]?.image_url as Record<string, string> | undefined;
    if (imgUrl?.url) {
      const url = imgUrl.url;
      const dataMatch = url.match(/^data:(image\/\w+);base64,(.+)$/);
      if (dataMatch) {
        return { imageData: dataMatch[2], mediaType: dataMatch[1] };
      }
      if (url.startsWith("http")) {
        const imgResponse = await fetch(url);
        if (imgResponse.ok) {
          const buffer = await imgResponse.arrayBuffer();
          const base64 = uint8ToBase64(new Uint8Array(buffer));
          const contentType = imgResponse.headers.get("content-type") ||
            "image/png";
          return { imageData: base64, mediaType: contentType };
        }
      }
    }
  }

  // Fallback: check message.content (some models/providers may return it there)
  const content = message?.content;

  // Log what we received for debugging when image extraction fails
  console.error(
    `[ImageGen] OpenRouter: no image in message.images[]. ` +
      `content type=${typeof content}, hasImages=${
        !!images && images.length > 0
      }. ` +
      `message keys=${message ? Object.keys(message).join(",") : "undefined"}`,
  );
  if (typeof content === "string") {
    console.error(
      `[ImageGen] OpenRouter content (first 200 chars): ${
        content.slice(0, 200)
      }`,
    );
  }

  try {
    return extractImageFromContent(content);
  } catch (err) {
    // If the error message contains a remote URL, try to download it
    const urlMatch = err instanceof Error &&
      err.message.match(/remote image URL: (https?:\/\/[^\s]+)/);
    if (urlMatch) {
      const imgResponse = await fetch(urlMatch[1]);
      if (imgResponse.ok) {
        const buffer = await imgResponse.arrayBuffer();
        const base64 = uint8ToBase64(new Uint8Array(buffer));
        const contentType = imgResponse.headers.get("content-type") ||
          "image/png";
        return { imageData: base64, mediaType: contentType };
      }
    }
    throw err;
  }
}

// =============================================================================
// Gemini Provider
// =============================================================================

/**
 * Map width/height to the closest supported Gemini aspect ratio string.
 * Returns "1:1" if no close match is found.
 */
function mapToAspectRatio(width: number, height: number): string {
  const ratio = width / height;
  const candidates: Array<{ ratio: number; label: string }> = [
    { ratio: 1, label: "1:1" },
    { ratio: 4 / 3, label: "4:3" },
    { ratio: 3 / 4, label: "3:4" },
    { ratio: 3 / 2, label: "3:2" },
    { ratio: 2 / 3, label: "2:3" },
    { ratio: 16 / 9, label: "16:9" },
    { ratio: 9 / 16, label: "9:16" },
    { ratio: 5 / 4, label: "5:4" },
    { ratio: 4 / 5, label: "4:5" },
    { ratio: 21 / 9, label: "21:9" },
  ];
  let best = candidates[0];
  let bestDiff = Math.abs(ratio - best.ratio);
  for (const c of candidates) {
    const diff = Math.abs(ratio - c.ratio);
    if (diff < bestDiff) {
      best = c;
      bestDiff = diff;
    }
  }
  return best.label;
}

/**
 * Derive imageSize from the configured width (Gemini uses "1K", "2K", "4K" tokens).
 */
function mapToImageSize(width: number): string {
  if (width >= 4096) return "4K";
  if (width >= 2048) return "2K";
  return "1K"; // default
}

interface GeminiGenerateResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<Record<string, unknown>>;
    };
    finishReason?: string;
  }>;
}

/**
 * POST to the Gemini generateContent endpoint and parse the JSON response,
 * retrying transient transport failures. Google's serving layer occasionally
 * drops the connection mid-response ("error reading a body from connection",
 * surfaced as TypeError by Deno/hyper) — an immediate retry succeeds, and
 * without one the whole generation is lost mid-turn. HTTP-level API errors
 * (4xx/5xx bodies) throw plain Errors and surface immediately.
 */
async function fetchGeminiJson(
  url: string,
  reqBody: Record<string, unknown>,
  apiKey: string,
): Promise<GeminiGenerateResponse> {
  const maxAttempts = 3;
  for (let attempt = 1;; attempt++) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": sanitizeHeaderValue(apiKey),
        },
        body: JSON.stringify(reqBody),
      });
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Gemini API error (${response.status}): ${errorText}`);
      }
      return await response.json() as GeminiGenerateResponse;
    } catch (error) {
      if (!(error instanceof TypeError) || attempt >= maxAttempts) throw error;
      console.warn(
        `[ImageGen] Gemini: transient transport error on attempt ${attempt}, retrying:`,
        String(error),
      );
      await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
    }
  }
}

async function generateViaGemini(
  config: ImageGenConfig,
  prompt: string,
  negativePrompt: string | undefined,
  anchorImages: Array<{ data: string; mediaType: string }>,
  userImage: { data: string; mediaType: string } | undefined,
  inputImage: { data: string; mediaType: string } | undefined,
): Promise<{ imageData: string; mediaType: string }> {
  const settings = config.settings.gemini;
  if (!settings) {
    throw new Error("Gemini settings not configured for this generator");
  }

  const model = settings.model || "gemini-2.0-flash-exp-image-generation";
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  // Build parts — text prompt + reference images
  const parts: Array<
    { text: string } | { inline_data: { mime_type: string; data: string } }
  > = [];

  // If there's a negative prompt, fold it into the prompt semantically
  // (Gemini doesn't have a negative prompt parameter)
  let fullPrompt = prompt;
  if (negativePrompt) {
    fullPrompt += `\n\nStyle requirements: avoid ${negativePrompt}.`;
  }
  parts.push({ text: fullPrompt });

  // Add anchor images as inline_data references
  for (const img of anchorImages) {
    parts.push({
      inline_data: {
        mime_type: img.mediaType,
        data: img.data,
      },
    });
  }

  // Add user-uploaded image as inline_data reference
  if (userImage) {
    parts.push({
      inline_data: {
        mime_type: userImage.mediaType,
        data: userImage.data,
      },
    });
  }

  // Add input image for iteration as inline_data reference
  if (inputImage) {
    parts.push({
      inline_data: {
        mime_type: inputImage.mediaType,
        data: inputImage.data,
      },
    });
  }

  // Build generation config
  const params = config.settings.params;
  const aspectRatio = params.aspect_ratio ||
    mapToAspectRatio(params.width, params.height);
  const imageSize = mapToImageSize(params.width);

  const body: Record<string, unknown> = {
    contents: [{
      role: "user",
      parts,
    }],
    generationConfig: {
      responseModalities: ["IMAGE"],
      imageConfig: {
        aspectRatio: aspectRatio,
        imageSize: imageSize,
      },
    },
  };

  const data = await fetchGeminiJson(url, body, settings.apiKey);

  if (!data.candidates || data.candidates.length === 0) {
    throw new Error("Gemini returned no candidates in the response");
  }

  // Find the first non-thought image part
  // Gemini response uses camelCase: inlineData, mimeType
  for (const candidate of data.candidates) {
    if (!candidate.content?.parts) continue;
    for (const part of candidate.content.parts) {
      const isThought = (part.thought as boolean) ?? false;
      // Try camelCase first (Gemini standard), then snake_case
      const inlineData = (part.inlineData ?? part.inline_data) as {
        mimeType?: string;
        data: string;
      } | undefined;
      if (inlineData && !isThought) {
        return {
          imageData: inlineData.data,
          mediaType: inlineData.mimeType || "image/png",
        };
      }
    }
  }

  throw new Error("Gemini response did not contain a generated image");
}

// =============================================================================
// Venice AI Provider
// =============================================================================

/**
 * I use Venice's native /image/generate endpoint. Venice's inpaint parameter
 * was deprecated on May 19, 2025 and the OpenAI-compatible /images/generations
 * endpoint does not accept image input, so this path is text-to-image only.
 * Anchor/user/input images are dropped here; the execute() function appends a
 * note to the tool result so I learn to pick a different generator when I
 * need image references.
 */
async function generateViaVenice(
  config: ImageGenConfig,
  prompt: string,
  negativePrompt: string | undefined,
): Promise<{ imageData: string; mediaType: string }> {
  const settings = config.settings.venice;
  if (!settings) {
    throw new Error("Venice settings not configured for this generator");
  }

  const baseUrl = (settings.baseUrl || "https://api.venice.ai/api/v1").trim()
    .replace(/\/+$/, "");

  const params = config.settings.params;
  const aspectRatio = params.aspect_ratio ||
    mapToAspectRatio(params.width, params.height);

  const body: Record<string, unknown> = {
    model: settings.model,
    prompt,
    aspect_ratio: aspectRatio,
    format: "png",
    safe_mode: !config.nsfw,
  };
  if (negativePrompt) {
    body.negative_prompt = negativePrompt;
  }

  const response = await fetch(`${baseUrl}/image/generate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${sanitizeHeaderValue(settings.apiKey)}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Venice API error (${response.status}): ${errorText}`);
  }

  const data = await response.json() as { images?: string[] };
  if (!data.images || data.images.length === 0) {
    throw new Error("Venice returned no images in the response");
  }

  return {
    imageData: data.images[0],
    mediaType: "image/png",
  };
}

// =============================================================================
// NanoGPT Provider
// =============================================================================

/**
 * Map an aspect ratio string to a WIDTHxHEIGHT size token for NanoGPT's
 * OpenAI-compatible /images/generations endpoint. Defaults to 1024x1024.
 */
function mapAspectRatioToSize(aspectRatio: string | undefined): string {
  switch (aspectRatio) {
    case "16:9":
      return "1024x576";
    case "9:16":
      return "576x1024";
    case "4:3":
      return "1024x768";
    case "3:4":
      return "768x1024";
    case "3:2":
      return "1024x683";
    case "2:3":
      return "683x1024";
    case "5:4":
      return "1024x819";
    case "4:5":
      return "819x1024";
    case "21:9":
      return "1024x439";
    case "1:1":
    default:
      return "1024x1024";
  }
}

/**
 * I use NanoGPT's OpenAI-compatible /images/generations endpoint. Supports
 * image-to-image via imageDataUrl (single image) or imageDataUrls (multiple —
 * model-dependent, e.g. flux-kontext, gpt-4o-image, gpt-image-1).
 */
async function generateViaNanoGPT(
  config: ImageGenConfig,
  prompt: string,
  negativePrompt: string | undefined,
  anchorImages: Array<{ data: string; mediaType: string }>,
  userImage: { data: string; mediaType: string } | undefined,
  inputImage: { data: string; mediaType: string } | undefined,
): Promise<{ imageData: string; mediaType: string }> {
  const settings = config.settings.nanogpt;
  if (!settings) {
    throw new Error("NanoGPT settings not configured for this generator");
  }

  const baseUrl = (settings.baseUrl || "https://nano-gpt.com/v1").trim()
    .replace(/\/+$/, "");

  // Combine every input image. The endpoint takes one (imageDataUrl) or many
  // (imageDataUrls); model support for plural varies.
  const allImages = [
    ...anchorImages,
    ...(userImage ? [userImage] : []),
    ...(inputImage ? [inputImage] : []),
  ];

  const params = config.settings.params;
  const size = mapAspectRatioToSize(params.aspect_ratio);

  // The OpenAI-compatible spec has no negative_prompt field — fold it in.
  let fullPrompt = prompt;
  if (negativePrompt) {
    fullPrompt += `\n\nAvoid: ${negativePrompt}.`;
  }

  const body: Record<string, unknown> = {
    model: settings.model,
    prompt: fullPrompt,
    n: 1,
    size,
  };

  if (allImages.length === 1) {
    body.imageDataUrl = `data:${allImages[0].mediaType};base64,${
      allImages[0].data
    }`;
  } else if (allImages.length > 1) {
    body.imageDataUrls = allImages.map((img) =>
      `data:${img.mediaType};base64,${img.data}`
    );
  }

  const response = await fetch(`${baseUrl}/images/generations`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${sanitizeHeaderValue(settings.apiKey)}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`NanoGPT API error (${response.status}): ${errorText}`);
  }

  const data = await response.json() as {
    data?: Array<{ b64_json?: string; url?: string }>;
  };

  const first = data.data?.[0];
  if (!first) {
    throw new Error("NanoGPT returned no data in the response");
  }

  if (first.b64_json) {
    return {
      imageData: first.b64_json,
      mediaType: "image/png",
    };
  }

  if (first.url) {
    // Hosted URL — download and inline. Presigned URLs expire (~1h).
    const imgResponse = await fetch(first.url);
    if (!imgResponse.ok) {
      throw new Error(
        `NanoGPT returned URL but download failed (${imgResponse.status})`,
      );
    }
    const buffer = await imgResponse.arrayBuffer();
    const base64 = uint8ToBase64(new Uint8Array(buffer));
    const contentType = imgResponse.headers.get("content-type") || "image/png";
    return { imageData: base64, mediaType: contentType };
  }

  throw new Error("NanoGPT response did not contain b64_json or url");
}

// =============================================================================
// Self-Hosted Gateway Provider
//
// Speaks an OpenAI-ish image-generations contract with two twists the shared
// provider shapes don't cover: reference images ride in a raw base64
// `images` array (not data URLs), and long generations are delivered as
// server-sent events because public fronting proxies drop silent synchronous
// responses that outlive their timeouts. The stream ends in exactly one
// `image.completed` (png_base64) or `image.failed` (typed error) event;
// heartbeat comments carry no admission or progress meaning, so only the
// terminal event decides success.
// =============================================================================

/** Route path appended to the configured base URL when none is configured. */
const GATEWAY_DEFAULT_PATH = "/v1/images/generations";

/** Hard wire bound: the completed-event payload must stay under 12 MiB. */
const GATEWAY_MAX_RESPONSE_BYTES = 12 * 1024 * 1024;

/** No bytes on the stream for this long means something is stuck. */
const GATEWAY_IDLE_TIMEOUT_MS = 120_000;

/** Overall ceiling: matches typical backend-side generation timeouts. */
const GATEWAY_TOTAL_TIMEOUT_MS = 620_000;

interface GatewayTypedError {
  error?: {
    code?: string;
    message?: string;
    retryable?: boolean;
    request_id?: string | null;
    retry_after_ms?: number;
  };
  http_status?: number;
}

/** Describe a non-JSON gateway failure readably (WAF pages, HTML errors). */
export function describeGatewayHttpFailure(
  status: number,
  bodyText: string,
): string {
  let typed: GatewayTypedError | undefined;
  try {
    typed = JSON.parse(bodyText) as GatewayTypedError;
  } catch {
    // fall through to the raw-body summary
  }
  if (typed?.error?.message) {
    const e = typed.error;
    const retry = e.retryable ? " (retryable)" : "";
    return `Gateway error ${status} ${
      e.code ?? "unknown"
    }${retry}: ${e.message}`;
  }
  const summary = bodyText.trim().length > 0
    ? bodyText.trim().slice(0, 160).replace(/\s+/g, " ")
    : "(empty body)";
  return `The gateway returned HTTP ${status} with a non-JSON body: ${summary}`;
}

/**
 * Largest multiple-of-32 dimensions for each tool-level aspect ratio label
 * that stay inside the gateway canvas bounds (each side 256..1536, at most
 * 1048576 pixels, at most 3:1). 1:1 maps to null — the square presets
 * already carry that shape and their step budgets.
 */
const GATEWAY_ASPECT_DIMS: Record<string, [number, number] | null> = {
  "1:1": null,
  "4:3": [1152, 864],
  "3:4": [864, 1152],
  "3:2": [1248, 832],
  "2:3": [832, 1248],
  "16:9": [1024, 576],
  "9:16": [576, 1024],
  "5:4": [1120, 896],
  "4:5": [896, 1120],
  "21:9": [1344, 576],
};

/**
 * Canvas selection. An explicit per-call aspect_ratio wins (mirroring the
 * other providers), then non-square configured width/height (validated
 * against the gateway bounds — anything invalid falls back to the closest
 * enrolled canvas instead of a guaranteed rejection). Square requests map
 * to the enrolled square preset of the configured size (512 vs 1024), so a
 * default 1024x1024 generator really produces 1024 pixels. Higher step
 * counts (>= 40) map to the quality preset; the quality tier is text-only,
 * so reference images always use a 20-step preset. With explicit
 * dimensions the preset only carries the step budget.
 */
export function gatewayCanvas(
  params: CommonImageGenParams,
  hasImages: boolean,
): { preset: string; width?: number; height?: number } {
  const wantQuality = params.steps >= 40 && !hasImages;

  const aspectDims = params.aspect_ratio
    ? GATEWAY_ASPECT_DIMS[params.aspect_ratio]
    : undefined;
  if (params.aspect_ratio && aspectDims !== undefined) {
    if (aspectDims === null) {
      return { preset: wantQuality ? "square_1024_quality" : "square_1024" };
    }
    const carrier = Math.max(aspectDims[0], aspectDims[1]) >= 768
      ? "square_1024"
      : "square_512";
    return { preset: carrier, width: aspectDims[0], height: aspectDims[1] };
  }

  const { width, height } = params;
  const multipleOf32 = (n: number) => n > 0 && n % 32 === 0;
  const validCustom = width !== height && multipleOf32(width) &&
    multipleOf32(height) && width >= 256 && width <= 1536 &&
    height >= 256 && height <= 1536 && width * height <= 1_048_576 &&
    Math.max(width, height) / Math.min(width, height) <= 3;
  if (validCustom) {
    const carrier = Math.max(width, height) >= 768
      ? "square_1024"
      : "square_512";
    return { preset: carrier, width, height };
  }
  if (width !== height) {
    return width > height
      ? { preset: "landscape_1152x864" }
      : { preset: "portrait_864x1152" };
  }
  if (wantQuality) return { preset: "square_1024_quality" };
  return { preset: width >= 768 ? "square_1024" : "square_512" };
}

async function generateViaGateway(
  config: ImageGenConfig,
  prompt: string,
  negativePrompt: string | undefined,
  anchorImages: Array<{ data: string; mediaType: string }>,
  userImage: { data: string; mediaType: string } | undefined,
  inputImage: { data: string; mediaType: string } | undefined,
): Promise<{ imageData: string; mediaType: string }> {
  const settings = config.settings.gateway;
  if (!settings) {
    throw new Error("Gateway settings not configured for this generator");
  }

  // The contract accepts at most two reference images. Keep chronological
  // priority (anchors, then the user attachment, then the iteration image);
  // overflow is noted in the tool result rather than failing the request.
  const allImages = [
    ...anchorImages,
    ...(userImage ? [userImage] : []),
    ...(inputImage ? [inputImage] : []),
  ];
  const referenceImages = allImages.slice(0, 2);

  // The field rides only when the generator opts in (guidance-capable
  // deployment). Guidance-free contracts reject nonempty negative prompts,
  // so the default is to drop it — the gatewayIgnoredNegative note below
  // tells the entity when that happened so it folds quality wants into the
  // prompt prose itself.
  const fullPrompt = prompt;

  const canvas = gatewayCanvas(
    config.settings.params,
    referenceImages.length > 0,
  );

  const body: Record<string, unknown> = {
    preset: canvas.preset,
    prompt: fullPrompt,
  };
  // The model id is optional on this contract — gateways may assume a
  // default — so it is omitted entirely when not configured.
  const model = settings.model?.trim();
  if (model) body.model = model;
  if (canvas.width && canvas.height) {
    body.width = canvas.width;
    body.height = canvas.height;
  }
  if (referenceImages.length > 0) {
    body.images = referenceImages.map((img) => img.data);
  }
  if (settings.acceptsNegativePrompt === true && negativePrompt) {
    body.negative_prompt = negativePrompt;
  }

  const baseUrl = settings.baseUrl.trim().replace(/\/+$/, "");
  const path = settings.modelPath?.trim() || GATEWAY_DEFAULT_PATH;
  const startedAt = Date.now();

  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${sanitizeHeaderValue(settings.apiKey)}`,
      "Content-Type": "application/json",
      "Accept": "text/event-stream",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(describeGatewayHttpFailure(response.status, errorText));
  }
  if (!response.body) {
    throw new Error("The gateway returned no response body");
  }

  // Stream-parse with a liveness watchdog: a rejected read means the idle
  // timeout fired. The finally-block cancel also triggers the gateway's
  // disconnect cleanup when we bail out early.
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventType: string | null = null;
  let dataLines: string[] = [];
  let completed: string | null = null;
  let failed: string | null = null;

  const readWithIdleTimeout = () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return Promise.race([
        reader.read(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `Gateway stream stalled: no bytes for ${
                    GATEWAY_IDLE_TIMEOUT_MS / 1000
                  }s`,
                ),
              ),
            GATEWAY_IDLE_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  const overallDeadline = Date.now() + GATEWAY_TOTAL_TIMEOUT_MS;
  try {
    while (completed === null && failed === null) {
      if (Date.now() > overallDeadline) {
        throw new Error(
          "Gateway generation exceeded the overall time ceiling and was aborted",
        );
      }
      const { done, value } = await readWithIdleTimeout();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const rawLine of lines) {
        const line = rawLine.replace(/\r$/, "");
        if (line.startsWith("event: ")) {
          eventType = line.slice(7).trim();
        } else if (line.startsWith("data: ")) {
          dataLines.push(line.slice(6));
        } else if (line === "" && eventType !== null) {
          const payload = dataLines.join("\n");
          if (eventType === "image.completed") completed = payload;
          else if (eventType === "image.failed") failed = payload;
          eventType = null;
          dataLines = [];
        }
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }

  if (failed !== null) {
    let message = "Gateway generation failed (image.failed event)";
    try {
      const typed = JSON.parse(failed) as GatewayTypedError;
      if (typed.error?.message) {
        message = `Gateway generation failed (${
          typed.error.code ?? "unknown"
        }): ${typed.error.message}`;
      }
    } catch {
      // keep the default message
    }
    throw new Error(message);
  }
  if (completed === null) {
    throw new Error(
      "Gateway stream ended without an image.completed event — generation did not finish",
    );
  }

  let parsed: { request_id?: string; mime_type?: string; png_base64?: string };
  try {
    parsed = JSON.parse(completed);
  } catch {
    throw new Error("Gateway image.completed event carried invalid JSON");
  }
  if (!parsed.png_base64) {
    throw new Error("Gateway image.completed event carried no png_base64");
  }

  // Decode and validate before declaring success: wire bound + PNG signature.
  const png = Uint8Array.from(atob(parsed.png_base64), (c) => c.charCodeAt(0));
  if (png.length > GATEWAY_MAX_RESPONSE_BYTES) {
    throw new Error(
      `Gateway PNG exceeds the 12 MiB wire bound (${png.length} bytes)`,
    );
  }
  const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const signatureOk = png.length > 24 &&
    PNG_SIGNATURE.every((byte, index) => png[index] === byte);
  if (!signatureOk) {
    throw new Error("The gateway returned data that is not a valid PNG");
  }

  console.log(
    `[ImageGen] Gateway: completed ${png.length} bytes in ${
      ((Date.now() - startedAt) / 1000).toFixed(1)
    }s (request ${parsed.request_id ?? "n/a"})`,
  );

  return {
    imageData: parsed.png_base64,
    mediaType: parsed.mime_type || "image/png",
  };
}

// =============================================================================
// Tool Executor
// =============================================================================

async function execute(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult> {
  const {
    generator_id,
    prompt,
    negative_prompt,
    anchor_ids,
    user_image_path,
    input_image_path,
    aspect_ratio,
    snapshot,
  } = args as {
    generator_id: string;
    prompt: string;
    negative_prompt?: string;
    anchor_ids?: string[];
    user_image_path?: string;
    input_image_path?: string;
    aspect_ratio?: string;
    snapshot?: boolean;
  };

  // Get image gen settings from config
  const settings = ctx.config.imageGenSettings;
  if (!settings) {
    return {
      toolCallId: ctx.toolCallId,
      content:
        "Error: Image generation is not configured. No image generators available.",
      isError: true,
    };
  }

  // Find the generator
  const generator = settings.generators.find((g) => g.id === generator_id);
  if (!generator) {
    return {
      toolCallId: ctx.toolCallId,
      content:
        `Error: Generator '${generator_id}' not found. Available generators: ${
          settings.generators.map((g) => g.id).join(", ") || "(none)"
        }`,
      isError: true,
    };
  }

  if (!generator.enabled) {
    return {
      toolCallId: ctx.toolCallId,
      content:
        `Error: Generator '${generator.name}' (${generator_id}) is disabled.`,
      isError: true,
    };
  }

  const dataRoot = ctx.config.dataRoot;

  // Snapshot mode: photograph this moment — the staged scene's displayed
  // image and the worn look's reference ride as the first references.
  // The gap matrix (owner's ruling): an absent element is truthfully
  // omitted, a present-but-unreferenceable element is a gap, one gap
  // teaches the substitution, two gaps is broken setup.
  const snapshotRefs: SnapshotRef[] = [];
  let snapshotSceneAbsent = false;
  if (snapshot) {
    const snap = await resolveSnapshot(dataRoot, ctx.conversationId);
    if (snap.sceneGap && snap.avatarGap) {
      return {
        toolCallId: ctx.toolCallId,
        content:
          "Error: no snapshot — the staged scene has no image and my worn look has no reference image, so nothing true about this moment could ride along. The user can fix this: the scene needs its base image (Settings > Stage > Scenes) and the look needs a reference image (the look's settings, under Snapshot reference). If they want an image anyway, I can generate without the snapshot, passing anchor_ids and describing both the place and myself.",
        isError: true,
      };
    }
    if (snap.avatarGap) {
      return {
        toolCallId: ctx.toolCallId,
        content:
          "No snapshot — I have no reference image of myself for this (avatars are off, nothing is worn, or this look has no reference). " +
          "To include myself truthfully: pass anchor_ids of me (and of the user, if they belong in the picture), or describe our appearances in the prompt. " +
          "If a look is worn without a reference, the user can upload one in the look's settings (Snapshot reference). " +
          "Or generate without the snapshot.",
        isError: true,
      };
    }
    if (snap.sceneGap) {
      return {
        toolCallId: ctx.toolCallId,
        content:
          "No snapshot — the scene staged in this conversation has no image (no base, and the staged variation is imageless). " +
          "To include the place truthfully: describe it in the prompt, or stage a variation that carries an image. " +
          "The user can upload the scene's base image in Settings > Stage > Scenes. " +
          "Or generate without the snapshot.",
        isError: true,
      };
    }
    if (snap.sceneRef) snapshotRefs.push(snap.sceneRef);
    if (snap.avatarRef) snapshotRefs.push(snap.avatarRef);
    snapshotSceneAbsent = !snap.sceneRef;
  }

  // Load anchor images if provided
  const anchorImages: Array<{ data: string; mediaType: string }> = [];
  if (anchor_ids && anchor_ids.length > 0) {
    for (const anchorId of anchor_ids) {
      try {
        const row = ctx.db.getRawDb()
          .prepare("SELECT filename FROM anchor_images WHERE id = ?")
          .get<{ filename: string }>(anchorId);
        if (!row) {
          return {
            toolCallId: ctx.toolCallId,
            content: `Error: Anchor image '${anchorId}' not found in database.`,
            isError: true,
          };
        }
        const filePath = join(
          dataRoot,
          ".psycheros",
          "anchors",
          row.filename,
        );
        const fileData = await Deno.readFile(filePath);
        const base64 = uint8ToBase64(fileData);
        const mediaType = getMediaType(row.filename);
        anchorImages.push({ data: base64, mediaType });
      } catch (error) {
        return {
          toolCallId: ctx.toolCallId,
          content: `Error: Failed to read anchor image '${anchorId}': ${
            error instanceof Error ? error.message : String(error)
          }`,
          isError: true,
        };
      }
    }
  }

  // Load user-uploaded image if provided
  let userImage: { data: string; mediaType: string } | undefined;
  if (user_image_path) {
    try {
      const filePath = await resolveEntityImagePath(
        user_image_path,
        dataRoot,
        await loadImageLibrarySettings(dataRoot),
      );
      if (!filePath) throw new Error("file not found");
      const fileData = await Deno.readFile(filePath);
      const base64 = uint8ToBase64(fileData);
      const mediaType = getMediaType(user_image_path);
      userImage = { data: base64, mediaType };
    } catch (error) {
      return {
        toolCallId: ctx.toolCallId,
        content: `Error: Failed to read user image '${user_image_path}': ${
          error instanceof Error ? error.message : String(error)
        }`,
        isError: true,
      };
    }
  }

  // Load input image for iteration if provided
  let inputImage: { data: string; mediaType: string } | undefined;
  if (input_image_path) {
    try {
      const filePath = await resolveEntityImagePath(
        input_image_path,
        dataRoot,
        await loadImageLibrarySettings(dataRoot),
      );
      if (!filePath) throw new Error("file not found");
      const fileData = await Deno.readFile(filePath);
      const base64 = uint8ToBase64(fileData);
      const mediaType = getMediaType(input_image_path);
      inputImage = { data: base64, mediaType };
    } catch (error) {
      return {
        toolCallId: ctx.toolCallId,
        content: `Error: Failed to read input image '${input_image_path}': ${
          error instanceof Error ? error.message : String(error)
        }`,
        isError: true,
      };
    }
  }

  try {
    // Apply per-call aspect ratio override if provided
    if (aspect_ratio) {
      generator.settings.params.aspect_ratio = aspect_ratio;
    }

    let result: { imageData: string; mediaType: string };

    // Prompt-only providers drop image references. I track whether any
    // were provided so I can note it in the tool result.
    const promptOnlyDroppedImages =
      ["venice", "novelai", "sdwebui", "comfyui"].includes(
        generator.provider,
      ) &&
      (snapshotRefs.length > 0 || anchorImages.length > 0 || userImage ||
        inputImage);

    // Snapshot references ride FIRST — the gateway keeps the first two,
    // and the scene + the self ARE the snapshot. Explicit anchors follow.
    const allAnchors = [
      ...snapshotRefs.map((r) => ({ data: r.data, mediaType: r.mediaType })),
      ...anchorImages,
    ];

    // This gateway contract accepts at most two reference images; overflow
    // was truncated by chronological priority (anchors, then attachment).
    const gatewayDroppedImages = generator.provider === "gateway" &&
      (allAnchors.length + (userImage ? 1 : 0) + (inputImage ? 1 : 0) > 2);

    const gatewayIgnoredNegative = generator.provider === "gateway" &&
      !!negative_prompt;

    try {
      result = await dispatchProvider(
        generator,
        prompt,
        negative_prompt,
        allAnchors,
        userImage,
        inputImage,
      );
    } catch (err) {
      return {
        toolCallId: ctx.toolCallId,
        content: `Error: ${err instanceof Error ? err.message : String(err)}`,
        isError: true,
      };
    }

    // Save the generated image to the decoupled image library — fulls live
    // in the (possibly external) library; thumbs on the light side.
    const ext = getExtensionFromMediaType(result.mediaType);
    const filename = `${crypto.randomUUID()}_full.${ext}`;
    const librarySettings = await loadImageLibrarySettings(dataRoot);
    const generatedDir = generatedFullsDir(dataRoot, librarySettings);
    await Deno.mkdir(generatedDir, { recursive: true });
    const filePath = join(generatedDir, filename);
    const imageBytes = Uint8Array.from(
      atob(result.imageData),
      (c) => c.charCodeAt(0),
    );
    await Deno.writeFile(filePath, imageBytes);

    try {
      await generateThumbnail(
        filePath,
        join(
          thumbsDir(dataRoot, "generated"),
          `${filename.replace(/\.[^.]+$/, "")}.webp`,
        ),
      );
    } catch (thumbError) {
      console.warn("[ImageGen] Thumbnail generation failed:", thumbError);
    }

    // Auto-caption the generated image if captioning is configured
    let description: string | undefined;
    let shortDescription: string | undefined;
    const captioningSettings = ctx.config.imageGenSettings
      ? getActiveCaptioning(ctx.config.imageGenSettings)
      : undefined;
    if (captioningSettings?.provider) {
      try {
        const caption = await captionImageDual(
          result.imageData,
          result.mediaType,
          captioningSettings,
        );
        description = caption.long;
        shortDescription = caption.short;
      } catch (captionError) {
        console.error("[ImageGen] Auto-captioning failed:", captionError);
      }
    }

    // Build the image sidecar — the canonical structured source for the
    // generated image. The loop persists it as `metadata.image` on the tool
    // message row; the tool-card UI renders from it directly.
    const imagePath = `/generated-images/${filename}`;
    const relativeFilePath = `generated-images/${filename}`;
    const imageSidecar: NonNullable<
      NonNullable<ToolResult["metadata"]>["image"]
    > = {
      path: imagePath,
      filePath: relativeFilePath,
      prompt,
      generatorName: generator.name,
    };
    if (description) imageSidecar.description = description;
    if (shortDescription) imageSidecar.shortDescription = shortDescription;

    // LLM-visible content text. Plain prose, no `[image_generated]` prefix
    // (hallucination trigger), no `[IMAGE:...]` marker (UI-only metadata
    // that lived here historically), no `[short:...]` suffix (the short
    // description lives in the sidecar now). The file path is spelled out
    // verbatim so the model can pass it through unchanged to tools like
    // send_discord_dm that need it.
    let resultText = "Image generated successfully.";
    if (description) resultText += ` ${description}`;
    resultText +=
      `\n\nFile path (use verbatim for the send_discord_dm / act_in_discord image_path argument): ${relativeFilePath}`;

    if (snapshot) {
      resultText += `\n\nSnapshot references: ${
        snapshotRefs.map((r) => r.label).join(" and ")
      } rode as reference images.`;
      if (snapshotSceneAbsent) {
        resultText +=
          " No scene is staged in this conversation — I was the only reference; if the where matters, it comes from the prompt.";
      }
    }

    if (promptOnlyDroppedImages) {
      resultText +=
        "\n\nNote: This generator (text-to-image only — Venice, NovelAI, " +
        "SD-WebUI, and ComfyUI generators accept no image input) processed " +
        "the request from the prompt alone; provided anchor_ids, " +
        "user_image_path, and input_image_path were ignored. If " +
        "image-reference-based generation is needed, choose a different " +
        "generator.";
    }

    if (gatewayDroppedImages) {
      resultText +=
        "\n\nNote: This generator accepts at most two reference images. " +
        "The two highest-priority references were used (anchors first, " +
        "then the user attachment, then the iteration image); additional " +
        "references were not sent.";
    }

    if (gatewayIgnoredNegative) {
      resultText +=
        "\n\nNote: This generator does not accept negative prompts, so " +
        "mine was not sent. Fold what I want into the prompt itself as " +
        "positive phrasing — describe the image the way it should come " +
        "out, not what to skip.";
    }

    return {
      toolCallId: ctx.toolCallId,
      content: resultText,
      metadata: { image: imageSidecar },
    };
  } catch (error) {
    return {
      toolCallId: ctx.toolCallId,
      content: `Error generating image: ${
        error instanceof Error ? error.message : String(error)
      }`,
      isError: true,
    };
  }
}

// =============================================================================
// Helpers (exported for reuse by captioning)
// =============================================================================

/**
 * Ensure a string is valid for use as an HTTP header value.
 * Strips characters outside the Latin-1 range (code points > 255) that cause
 * "headers of RequestInit is not valid ByteString" Fetch API errors.
 * Also strips control characters that shouldn't appear in header values.
 * This typically catches invisible Unicode characters (zero-width spaces, BOM, etc.)
 * that get accidentally pasted in when copying API keys.
 */
export function sanitizeHeaderValue(value: string): string {
  return value.replace(/[^\x20-\x7E\x80-\xFF]/g, "");
}

/**
 * Encode a Uint8Array to base64 without blowing the call stack.
 * btoa(String.fromCharCode(...largeArray)) exceeds max call stack size
 * because spread passes each element as a separate argument.
 */
export function uint8ToBase64(data: Uint8Array): string {
  let binary = "";
  const chunkSize = 8192;
  for (let i = 0; i < data.length; i += chunkSize) {
    const chunk = data.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function getMediaType(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "png":
      return "image/png";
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

export function getExtensionFromMediaType(mediaType: string): string {
  switch (mediaType) {
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    default:
      return "png";
  }
}

// =============================================================================
// NovelAI Provider
// =============================================================================

/**
 * Generate through NovelAI's native API. Text-to-image only — anchor/user/
 * input images are dropped (the Venice pattern; execute() appends the note).
 *
 * The API is its own shape: the prompt is duplicated into V4/V4.5/V5 caption
 * structures, scalar parameters appear BOTH at parameters.* and in a nested
 * parameters.params object, and the response is a ZIP containing
 * image_0.png. See image.novelai.net/docs.
 */
async function generateViaNovelAI(
  config: ImageGenConfig,
  prompt: string,
  negativePrompt: string | undefined,
): Promise<{ imageData: string; mediaType: string }> {
  const settings = config.settings.novelai;
  if (!settings?.apiKey) {
    throw new Error("NovelAI settings not configured for this generator");
  }

  const baseUrl = (settings.baseUrl || "https://image.novelai.net").trim()
    .replace(/\/+$/, "");
  const params = config.settings.params;
  const model = settings.model || "nai-diffusion-4-5-full";
  const width = params.width || 1024;
  const height = params.height || 1024;
  const steps = Math.min(Math.max(params.steps || 28, 1), 50);
  const uc = negativePrompt ?? params.negative_prompt ?? "";
  const seed = Math.floor(Math.random() * 4294967295);
  // The nsfw toggle maps to NovelAI's undesired-content preset: Heavy (0)
  // suppresses sexual content, Light (1) keeps quality negatives only.
  const ucPreset = config.nsfw ? 1 : 0;
  // v4.5 and v5 families default to cfg_rescale 0.6; v3/v4 run 0.
  const cfgRescale = /-(4-5|5)/.test(model) ? 0.6 : 0;

  const scalarParams = {
    width,
    height,
    scale: 5,
    sampler: "k_euler_ancestral",
    steps,
    n_samples: 1,
    ucPreset,
    uc,
    seed,
    cfg_rescale: cfgRescale,
  };

  const body = {
    input: prompt,
    model,
    action: "generate",
    parameters: {
      ...scalarParams,
      params: scalarParams,
      params_version: 3,
      characterPrompts: [],
      v4_prompt: {
        caption: { base_caption: prompt, char_captions: [] },
        use_coords: false,
        use_order: true,
      },
      v4_negative_prompt: {
        caption: { base_caption: uc, char_captions: [] },
        use_coords: false,
        use_order: true,
      },
      legacy: false,
      legacy_v3_extend: false,
      qualityToggle: false,
    },
  };

  const response = await fetch(`${baseUrl}/ai/generate-image`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${sanitizeHeaderValue(settings.apiKey)}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    let errorText = await response.text();
    try {
      errorText = (JSON.parse(errorText) as { message?: string }).message ??
        errorText;
    } catch { /* not JSON — use raw */ }
    throw new Error(`NovelAI API error (${response.status}): ${errorText}`);
  }

  // The response is a ZIP containing image_0.png.
  const zip = await JSZip.loadAsync(await response.arrayBuffer());
  const entry = zip.file("image_0.png") ??
    Object.values(zip.files).find((f) => !f.dir);
  if (!entry) {
    throw new Error("NovelAI returned no image in the response");
  }
  return {
    imageData: await entry.async("base64"),
    mediaType: "image/png",
  };
}

// =============================================================================
// SD-WebUI Provider (AUTOMATIC1111 / Forge / reForge)
// =============================================================================

/** Local WebUI installs speak a simple txt2img REST shape. Text-to-image
 * only — image references are dropped (execute() appends the note). */
async function generateViaSdWebUi(
  config: ImageGenConfig,
  prompt: string,
  negativePrompt: string | undefined,
): Promise<{ imageData: string; mediaType: string }> {
  const settings = config.settings.sdwebui;
  if (!settings?.baseUrl) {
    throw new Error("SD-WebUI settings not configured for this generator");
  }

  const baseUrl = settings.baseUrl.trim().replace(/\/+$/, "");
  const params = config.settings.params;

  const body: Record<string, unknown> = {
    prompt,
    negative_prompt: negativePrompt ?? params.negative_prompt ?? "",
    width: params.width || 1024,
    height: params.height || 1024,
    steps: params.steps || 30,
    cfg_scale: 7,
    sampler_name: "Euler a",
    seed: -1,
  };
  if (settings.model) {
    body.override_settings = { sd_model_checkpoint: settings.model };
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (settings.apiKey) {
    headers["Authorization"] = `Bearer ${sanitizeHeaderValue(settings.apiKey)}`;
  }

  const response = await fetch(`${baseUrl}/sdapi/v1/txt2img`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`SD-WebUI API error (${response.status}): ${errorText}`);
  }

  const data = await response.json() as { images?: string[] };
  if (!data.images || data.images.length === 0) {
    throw new Error("SD-WebUI returned no images in the response");
  }
  return {
    imageData: data.images[0],
    mediaType: "image/png",
  };
}

// =============================================================================
// ComfyUI Provider
// =============================================================================

/** Submit a built-in vanilla text-to-image workflow (API format), poll
 * /history, and fetch the output via /view — the REST path, no WebSocket.
 * Text-to-image only — image references are dropped (execute() notes it). */
/** Substitute ComfyUI workflow placeholders. A string whose ENTIRE value
 * is a placeholder becomes the typed value (so `"{{width}}"` becomes a
 * number); placeholders embedded in longer strings are text-replaced.
 * `{{seed}}` gets a fresh random value each run. */
function substituteComfyPlaceholders(
  node: unknown,
  values: Record<string, string | number>,
): unknown {
  if (typeof node === "string") {
    if (node in values) return values[node];
    let out = node;
    for (const [k, v] of Object.entries(values)) {
      out = out.split(k).join(String(v));
    }
    return out;
  }
  if (Array.isArray(node)) {
    return node.map((n) => substituteComfyPlaceholders(n, values));
  }
  if (node && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      out[k] = substituteComfyPlaceholders(v, values);
    }
    return out;
  }
  return node;
}

async function generateViaComfyUi(
  config: ImageGenConfig,
  prompt: string,
  negativePrompt: string | undefined,
): Promise<{ imageData: string; mediaType: string }> {
  const settings = config.settings.comfyui;
  // Legacy stub configs carried serverUrl; tolerate it for the base URL.
  const baseUrl = (settings?.baseUrl || settings?.serverUrl || "").trim()
    .replace(/\/+$/, "");
  if (!baseUrl) {
    throw new Error("ComfyUI settings not configured for this generator");
  }

  const params = config.settings.params;
  const clientId = crypto.randomUUID();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (settings?.apiKey) {
    headers["Authorization"] = `Bearer ${sanitizeHeaderValue(settings.apiKey)}`;
  }

  const customWorkflow = settings?.workflow?.trim();
  let workflow: Record<string, unknown>;
  if (customWorkflow) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(customWorkflow);
    } catch (err) {
      throw new Error(
        "Custom ComfyUI workflow is not valid JSON: " +
          (err instanceof Error ? err.message : String(err)),
      );
    }
    // The user's own graph (ComfyUI "Save (API Format)"), with placeholders
    // where the parts we control go. Without a {{prompt}} slot there is
    // nothing to inject — fail loudly rather than generate stale text.
    if (!customWorkflow.includes("{{prompt}}")) {
      throw new Error(
        "Custom ComfyUI workflow has no {{prompt}} placeholder — add it where the prompt belongs (ComfyUI: Save (API Format), placeholders in quotes)",
      );
    }
    workflow = substituteComfyPlaceholders(parsed, {
      "{{prompt}}": prompt,
      "{{negative_prompt}}": negativePrompt ??
        params.negative_prompt ?? "",
      "{{width}}": params.width || 1024,
      "{{height}}": params.height || 1024,
      "{{steps}}": params.steps || 30,
      "{{seed}}": Math.floor(Math.random() * 4294967295),
    }) as Record<string, unknown>;
  } else {
    const checkpoint = settings?.checkpoint?.trim();
    if (!checkpoint) {
      throw new Error(
        "ComfyUI generator needs a checkpoint name (Settings > Vision > Generators)",
      );
    }

    // Vanilla txt2img graph — standard built-in node types only, so any
    // install runs it. Node ids match ComfyUI's default workflow layout.
    workflow = {
      "3": {
        class_type: "KSampler",
        inputs: {
          seed: Math.floor(Math.random() * 4294967295),
          steps: params.steps || 30,
          cfg: 7,
          sampler_name: "euler",
          scheduler: "normal",
          denoise: 1,
          model: ["4", 0],
          positive: ["6", 0],
          negative: ["7", 0],
          latent_image: ["5", 0],
        },
      },
      "4": {
        class_type: "CheckpointLoaderSimple",
        inputs: { ckpt_name: checkpoint },
      },
      "5": {
        class_type: "EmptyLatentImage",
        inputs: {
          width: params.width || 1024,
          height: params.height || 1024,
          batch_size: 1,
        },
      },
      "6": {
        class_type: "CLIPTextEncode",
        inputs: { text: prompt, clip: ["4", 1] },
      },
      "7": {
        class_type: "CLIPTextEncode",
        inputs: {
          text: negativePrompt ?? params.negative_prompt ?? "",
          clip: ["4", 1],
        },
      },
      "8": {
        class_type: "VAEDecode",
        inputs: { samples: ["3", 0], vae: ["4", 2] },
      },
      "9": {
        class_type: "SaveImage",
        inputs: { filename_prefix: "psycheros", images: ["8", 0] },
      },
    };
  }

  const submit = await fetch(`${baseUrl}/prompt`, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt: workflow, client_id: clientId }),
  });
  if (!submit.ok) {
    const errorText = await submit.text();
    throw new Error(`ComfyUI error (${submit.status}): ${errorText}`);
  }
  const { prompt_id: promptId } = await submit.json() as { prompt_id: string };

  // Poll /history until the run has outputs (bounded at 4 minutes).
  type ComfyOutputImage = { filename: string; subfolder: string; type: string };
  const deadline = Date.now() + 240_000;
  let outputImage: ComfyOutputImage | null = null;
  while (Date.now() < deadline && !outputImage) {
    await new Promise((r) => setTimeout(r, 1000));
    const historyResp = await fetch(`${baseUrl}/history/${promptId}`, {
      headers,
    });
    if (!historyResp.ok) continue;
    const history = await historyResp.json() as Record<
      string,
      { outputs?: Record<string, { images?: ComfyOutputImage[] }> }
    >;
    const run = history[promptId];
    for (const node of Object.values(run?.outputs ?? {})) {
      if (node.images && node.images.length > 0) {
        outputImage = node.images[0];
        break;
      }
    }
  }
  if (!outputImage) {
    throw new Error("ComfyUI run produced no image (timed out after 4 min)");
  }

  const viewResp = await fetch(
    `${baseUrl}/view?filename=${
      encodeURIComponent(outputImage.filename)
    }&subfolder=${encodeURIComponent(outputImage.subfolder)}&type=${
      encodeURIComponent(outputImage.type)
    }`,
    { headers },
  );
  if (!viewResp.ok) {
    throw new Error(`ComfyUI image fetch error (${viewResp.status})`);
  }
  return {
    imageData: uint8ToBase64(new Uint8Array(await viewResp.arrayBuffer())),
    mediaType: "image/png",
  };
}

/** The provider dispatch — one entry for the tool's execute (with
 * anchors/attachments) and for simple prompt-only runs (the scene
 * tool's create). */
async function dispatchProvider(
  generator: ImageGenConfig,
  prompt: string,
  negative_prompt?: string,
  anchorImages: Array<{ data: string; mediaType: string }> = [],
  userImage?: { data: string; mediaType: string },
  inputImage?: { data: string; mediaType: string },
): Promise<{ imageData: string; mediaType: string }> {
  switch (generator.provider) {
    case "openrouter":
      return await generateViaOpenRouter(
        generator,
        prompt,
        negative_prompt,
        anchorImages,
        userImage,
        inputImage,
      );
    case "gemini":
      return await generateViaGemini(
        generator,
        prompt,
        negative_prompt,
        anchorImages,
        userImage,
        inputImage,
      );
    case "venice":
      return await generateViaVenice(generator, prompt, negative_prompt);
    case "nanogpt":
      return await generateViaNanoGPT(
        generator,
        prompt,
        negative_prompt,
        anchorImages,
        userImage,
        inputImage,
      );
    case "gateway":
      return await generateViaGateway(
        generator,
        prompt,
        negative_prompt,
        anchorImages,
        userImage,
        inputImage,
      );
    case "novelai":
      return await generateViaNovelAI(generator, prompt, negative_prompt);
    case "sdwebui":
      return await generateViaSdWebUi(generator, prompt, negative_prompt);
    case "comfyui":
      return await generateViaComfyUi(generator, prompt, negative_prompt);
    case "native":
      throw new Error(
        "Native image generation provider is not yet implemented.",
      );
    default:
      throw new Error(`Unknown provider '${generator.provider}'.`);
  }
}

/** Run one configured generator on a bare prompt — the scene tool's
 * backdrop factory. The config is CLONED first: the aspect-ratio
 * override writes into the generator's params, and the tool-side
 * override mutates the SHARED settings object (fine there, not fine
 * here — a scene run must never re-point the entity's generator). */
export async function runImageGenerator(
  generator: ImageGenConfig,
  prompt: string,
  opts?: {
    aspectRatio?: string;
    /** An existing image sent back for reference-based iteration
     * (image-to-image). Venice ignores references — the caller may want
     * to say so. */
    inputImage?: { data: string; mediaType: string };
  },
): Promise<{ imageData: string; mediaType: string }> {
  const gen = structuredClone(generator);
  if (opts?.aspectRatio) {
    gen.settings.params = {
      ...gen.settings.params,
      aspect_ratio: opts.aspectRatio,
    };
  }
  return await dispatchProvider(
    gen,
    prompt,
    undefined,
    [],
    undefined,
    opts?.inputImage,
  );
}
