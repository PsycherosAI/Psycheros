/**
 * Image Captioning Tool
 *
 * I use this to get detailed descriptions of images. I can describe images
 * by local file path or by URL. The captioning uses a configurable vision model
 * (Gemini or OpenRouter) separate from image generation providers.
 */

import { join } from "@std/path";
import { sanitizeHeaderValue, uint8ToBase64 } from "./generate-image.ts";
import type { ToolResult } from "../types.ts";
import type { Tool, ToolContext } from "./types.ts";
import type { CaptioningSettings } from "../llm/image-gen-settings.ts";
import { getActiveCaptioning } from "../llm/image-gen-settings.ts";
import {
  type ResolvedDiscordImage,
  resolveDiscordImagePath,
  resolveEntityImageMediaPath,
} from "./discord-image-path.ts";

// =============================================================================
// Shared Captioning Functions
// =============================================================================

const CAPTION_PROMPT =
  "Describe this image in detail. Include information about the subjects, " +
  "setting, colors, composition, style, mood, and any other notable details. " +
  "Be thorough and specific.";

/** The prompt one captioner request carries: the built-in ask, then the
 *  profile's own custom instructions, then whatever this one call adds. */
function captionPrompt(
  settings: CaptioningSettings,
  instructions?: string,
): string {
  return [CAPTION_PROMPT, settings.instructions?.trim(), instructions?.trim()]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Caption an image using base64 data via the configured provider.
 */
export function captionImage(
  imageData: string,
  mediaType: string,
  settings: CaptioningSettings,
  instructions?: string,
): Promise<string> {
  switch (settings.provider) {
    case "gemini":
      return captionViaGemini(imageData, mediaType, settings, instructions);
    case "openrouter":
      return captionViaOpenRouter(imageData, mediaType, settings, instructions);
    case "custom":
      return captionViaCustom(imageData, mediaType, settings, instructions);
    default:
      throw new Error(`Unknown captioning provider: ${settings.provider}`);
  }
}

/**
 * Fetch an image from a URL and caption it.
 */
export async function fetchAndCaptionUrl(
  url: string,
  settings: CaptioningSettings,
  instructions?: string,
): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch image from URL: ${response.status} ${response.statusText}`,
    );
  }
  const buffer = await response.arrayBuffer();
  const base64 = uint8ToBase64(new Uint8Array(buffer));
  const mediaType = response.headers.get("content-type") || "image/png";
  return captionImage(base64, mediaType, settings, instructions);
}

// =============================================================================
// Gemini Provider
// =============================================================================

async function captionViaGemini(
  imageData: string,
  mediaType: string,
  settings: CaptioningSettings,
  instructions?: string,
): Promise<string> {
  const geminiSettings = settings.gemini;
  if (!geminiSettings) {
    throw new Error("Gemini captioning settings not configured");
  }

  const model = geminiSettings.model || "gemini-2.5-flash";
  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  const prompt = captionPrompt(settings, instructions);

  const body = {
    contents: [{
      role: "user",
      parts: [
        { inline_data: { mime_type: mediaType, data: imageData } },
        { text: prompt },
      ],
    }],
  };

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": sanitizeHeaderValue(geminiSettings.apiKey),
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Gemini captioning API error (${response.status}): ${errorText}`,
    );
  }

  const data = await response.json() as {
    candidates?: Array<{
      content?: {
        parts?: Array<Record<string, unknown>>;
      };
    }>;
  };

  if (!data.candidates || data.candidates.length === 0) {
    throw new Error("Gemini captioning returned no candidates");
  }

  for (const candidate of data.candidates) {
    if (!candidate.content?.parts) continue;
    for (const part of candidate.content.parts) {
      if (part.text && typeof part.text === "string") {
        return part.text;
      }
    }
  }

  throw new Error("Gemini captioning returned no text content");
}

// =============================================================================
// OpenAI-Compatible Providers (OpenRouter + custom endpoints)
// =============================================================================

/** One chat-completions image-to-text request — the shape OpenRouter and
 * every local server (llama.cpp, LM Studio, vLLM, Ollama) speaks. */
async function captionViaOpenAiShape(
  imageData: string,
  mediaType: string,
  cfg: { baseUrl: string; model: string; apiKey?: string; label: string },
  prompt: string,
): Promise<string> {
  const url = `${cfg.baseUrl.trim().replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (cfg.apiKey?.trim()) {
    headers["Authorization"] = `Bearer ${sanitizeHeaderValue(cfg.apiKey)}`;
  }

  const body = {
    model: cfg.model,
    messages: [{
      role: "user",
      content: [
        {
          type: "image_url",
          image_url: { url: `data:${mediaType};base64,${imageData}` },
        },
        { type: "text", text: prompt },
      ],
    }],
  };

  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`${cfg.label} error (${response.status}): ${errorText}`);
  }

  const data = await response.json() as {
    choices?: Array<{ message?: { content?: string } }>;
  };

  const content = data.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error(`${cfg.label} returned no content`);
  }

  return content;
}

async function captionViaOpenRouter(
  imageData: string,
  mediaType: string,
  settings: CaptioningSettings,
  instructions?: string,
): Promise<string> {
  const orSettings = settings.openrouter;
  if (!orSettings) {
    throw new Error("OpenRouter captioning settings not configured");
  }
  return captionViaOpenAiShape(
    imageData,
    mediaType,
    {
      baseUrl: orSettings.baseUrl || "https://openrouter.ai/api/v1",
      model: orSettings.model,
      apiKey: orSettings.apiKey,
      label: "OpenRouter captioning API",
    },
    captionPrompt(settings, instructions),
  );
}

/** Any OpenAI-compatible image-to-text endpoint — local llama.cpp / LM
 * Studio / vLLM / Ollama vision models, or hosted proxies. */
async function captionViaCustom(
  imageData: string,
  mediaType: string,
  settings: CaptioningSettings,
  instructions?: string,
): Promise<string> {
  const custom = settings.custom;
  if (!custom?.baseUrl || !custom.model) {
    throw new Error("Custom captioning settings not configured");
  }
  return captionViaOpenAiShape(
    imageData,
    mediaType,
    {
      baseUrl: custom.baseUrl,
      model: custom.model,
      apiKey: custom.apiKey,
      label: "Custom captioning endpoint",
    },
    captionPrompt(settings, instructions),
  );
}

// =============================================================================
// Tool Definition
// =============================================================================

export const describeImageTool: Tool = {
  definition: {
    type: "function",
    function: {
      name: "describe_image",
      description: "I use this to get a detailed description of an image. " +
        "I can describe images by local path or by URL. " +
        "This is useful for understanding images the user shares, " +
        "examining images I find via web search, or reviewing images I generated.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description:
              "Path to a local image file relative to .psycheros/ (e.g. /generated-images/abc.png, /anchors/def.jpg, /chat-attachments/ghi.png)",
          },
          url: {
            type: "string",
            description: "URL of an image to describe",
          },
          instructions: {
            type: "string",
            description:
              "Optional specific guidance for how I want this image described — " +
              "a particular aspect to focus on, level of detail, or framing. " +
              "Omit for a general detailed description; use only when I have a specific need.",
          },
        },
      },
    },
  },
  execute: executeDescribeImage,
};

async function executeDescribeImage(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult> {
  const { path, url, instructions } = args as {
    path?: string;
    url?: string;
    instructions?: string;
  };

  if (!path && !url) {
    return {
      toolCallId: ctx.toolCallId,
      content:
        "Error: I must provide either 'path' or 'url' to describe an image.",
      isError: true,
    };
  }

  const captioningSettings = ctx.config.imageGenSettings
    ? getActiveCaptioning(ctx.config.imageGenSettings)
    : undefined;
  if (!captioningSettings?.provider) {
    return {
      toolCallId: ctx.toolCallId,
      content:
        "Error: Image captioning is not configured. Configure a captioning provider in Settings > Vision > Generators.",
      isError: true,
    };
  }

  try {
    let caption: string;

    if (url) {
      caption = await fetchAndCaptionUrl(
        url,
        captioningSettings,
        instructions,
      );
    } else if (path) {
      // Entity-relative path. Library prefixes (generated-images /
      // chat-attachments) resolve through the decoupled image library;
      // everything else stays .psycheros-relative with the sibling scan
      // for extensionless references, then the containment gate.
      const normalized = path.trim().replace(/^\/+/, "");
      let resolved: ResolvedDiscordImage;
      if (/^(generated-images|chat-attachments)\//.test(normalized)) {
        resolved = await resolveEntityImageMediaPath(
          ctx.config.dataRoot,
          normalized,
        );
      } else {
        let candidate = normalized;
        try {
          await Deno.stat(join(ctx.config.dataRoot, ".psycheros", normalized));
        } catch {
          const dir = join(ctx.config.dataRoot, ".psycheros", normalized)
            .replace(/[^/]+$/, "");
          const prefix = normalized.split("/").pop()!;
          try {
            for await (const entry of Deno.readDir(dir)) {
              if (entry.isFile && entry.name.startsWith(prefix)) {
                candidate = `${normalized.replace(/[^/]+$/, "")}${entry.name}`;
                break;
              }
            }
          } catch { /* dir doesn't exist */ }
        }
        resolved = resolveDiscordImagePath(ctx.config.dataRoot, candidate);
      }
      const fileData = await Deno.readFile(resolved.absolutePath);
      const base64 = uint8ToBase64(fileData);
      caption = await captionImage(
        base64,
        resolved.mediaType,
        captioningSettings,
        instructions,
      );
    } else {
      return {
        toolCallId: ctx.toolCallId,
        content: "Error: I must provide either 'path' or 'url'.",
        isError: true,
      };
    }

    return {
      toolCallId: ctx.toolCallId,
      content: `Image description: ${caption}`,
    };
  } catch (error) {
    return {
      toolCallId: ctx.toolCallId,
      content: `Error describing image: ${
        error instanceof Error ? error.message : String(error)
      }`,
      isError: true,
    };
  }
}

// =============================================================================
// Retired: the two-part caption (2026-12-17)
// =============================================================================
// A captioner used to answer in two parts, a one-line SHORT and a detailed
// LONG. Nothing shows the short one any more, so every consumer takes the
// one description `captionImage` returns. Kept as it was, in case the
// two-part caption comes back — its callers went with it (the chat marker's
// `| Short:`, the test response's `short`, the image sidecar's
// `shortDescription`).

// const CAPTION_DUAL_PROMPT = "Provide two descriptions of this image.\n\n" +
//   "SHORT: A single concise sentence (under 15 words) capturing the main subject and action.\n" +
//   "LONG: A detailed description including subjects, setting, colors, composition, style, mood, " +
//   "and any other notable details. Be thorough and specific.\n\n" +
//   "Format your response exactly as:\n" +
//   "SHORT: <your short description>\n" +
//   "LONG: <your long description>";
//
// /** Parsed caption with short and long forms. */
// export interface DualCaption {
//   short: string;
//   long: string;
// }
//
// /**
//  * Parse a dual caption response into short and long forms.
//  * Falls back gracefully if the structured format isn't followed.
//  */
// function parseDualCaption(raw: string): DualCaption {
//   const shortMatch = raw.match(/SHORT:\s*(.+)/);
//   const longMatch = raw.match(/LONG:\s*([\s\S]+)/);
//
//   if (shortMatch && longMatch) {
//     return {
//       short: shortMatch[1].trim(),
//       long: longMatch[1].trim(),
//     };
//   }
//
//   // Fallback: use the full response as long, truncate to first sentence as short
//   const firstSentence = raw.match(/^[^.!?]+[.!?]/);
//   return {
//     short: firstSentence ? firstSentence[0].trim() : raw.slice(0, 80).trim(),
//     long: raw.trim(),
//   };
// }
//
// /**
//  * Caption an image and return both short and long descriptions.
//  */
// export function captionImageDual(
//   imageData: string,
//   mediaType: string,
//   settings: CaptioningSettings,
//   instructions?: string,
// ): Promise<DualCaption> {
//   switch (settings.provider) {
//     case "gemini":
//       return captionViaGeminiDual(imageData, mediaType, settings, instructions);
//     case "openrouter":
//       return captionViaOpenRouterDual(
//         imageData,
//         mediaType,
//         settings,
//         instructions,
//       );
//     case "custom":
//       return captionViaCustomDual(imageData, mediaType, settings, instructions);
//     default:
//       throw new Error(`Unknown captioning provider: ${settings.provider}`);
//   }
// }
//
// /**
//  * Fetch an image from a URL and return dual caption.
//  */
// export async function fetchAndCaptionUrlDual(
//   url: string,
//   settings: CaptioningSettings,
//   instructions?: string,
// ): Promise<DualCaption> {
//   const response = await fetch(url);
//   if (!response.ok) {
//     throw new Error(
//       `Failed to fetch image from URL: ${response.status} ${response.statusText}`,
//     );
//   }
//   const buffer = await response.arrayBuffer();
//   const base64 = uint8ToBase64(new Uint8Array(buffer));
//   const mediaType = response.headers.get("content-type") || "image/png";
//   return captionImageDual(base64, mediaType, settings, instructions);
// }
//
// // =============================================================================
// // Gemini Provider (Dual Caption)
// // =============================================================================
//
// async function captionViaGeminiDual(
//   imageData: string,
//   mediaType: string,
//   settings: CaptioningSettings,
//   instructions?: string,
// ): Promise<DualCaption> {
//   const geminiSettings = settings.gemini;
//   if (!geminiSettings) {
//     throw new Error("Gemini captioning settings not configured");
//   }
//
//   const model = geminiSettings.model || "gemini-2.5-flash";
//   const url =
//     `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
//
//   const prompt = instructions
//     ? `${CAPTION_DUAL_PROMPT}\n\n${instructions}`
//     : CAPTION_DUAL_PROMPT;
//
//   const body = {
//     contents: [{
//       role: "user",
//       parts: [
//         { inline_data: { mime_type: mediaType, data: imageData } },
//         { text: prompt },
//       ],
//     }],
//   };
//
//   const response = await fetch(url, {
//     method: "POST",
//     headers: {
//       "Content-Type": "application/json",
//       "x-goog-api-key": sanitizeHeaderValue(geminiSettings.apiKey),
//     },
//     body: JSON.stringify(body),
//   });
//
//   if (!response.ok) {
//     const errorText = await response.text();
//     throw new Error(
//       `Gemini captioning API error (${response.status}): ${errorText}`,
//     );
//   }
//
//   const data = await response.json() as {
//     candidates?: Array<{
//       content?: {
//         parts?: Array<Record<string, unknown>>;
//       };
//     }>;
//   };
//
//   if (!data.candidates || data.candidates.length === 0) {
//     throw new Error("Gemini captioning returned no candidates");
//   }
//
//   for (const candidate of data.candidates) {
//     if (!candidate.content?.parts) continue;
//     for (const part of candidate.content.parts) {
//       if (part.text && typeof part.text === "string") {
//         return parseDualCaption(part.text);
//       }
//     }
//   }
//
//   throw new Error("Gemini captioning returned no text content");
// }
//
// async function captionViaOpenRouterDual(
//   imageData: string,
//   mediaType: string,
//   settings: CaptioningSettings,
//   instructions?: string,
// ): Promise<DualCaption> {
//   const orSettings = settings.openrouter;
//   if (!orSettings) {
//     throw new Error("OpenRouter captioning settings not configured");
//   }
//   const content = await captionViaOpenAiShape(
//     imageData,
//     mediaType,
//     {
//       baseUrl: orSettings.baseUrl || "https://openrouter.ai/api/v1",
//       model: orSettings.model,
//       apiKey: orSettings.apiKey,
//       label: "OpenRouter captioning API",
//     },
//     instructions
//       ? `${CAPTION_DUAL_PROMPT}\n\n${instructions}`
//       : CAPTION_DUAL_PROMPT,
//   );
//   return parseDualCaption(content);
// }
//
// async function captionViaCustomDual(
//   imageData: string,
//   mediaType: string,
//   settings: CaptioningSettings,
//   instructions?: string,
// ): Promise<DualCaption> {
//   const custom = settings.custom;
//   if (!custom?.baseUrl || !custom.model) {
//     throw new Error("Custom captioning settings not configured");
//   }
//   const content = await captionViaOpenAiShape(
//     imageData,
//     mediaType,
//     {
//       baseUrl: custom.baseUrl,
//       model: custom.model,
//       apiKey: custom.apiKey,
//       label: "Custom captioning endpoint",
//     },
//     instructions
//       ? `${CAPTION_DUAL_PROMPT}\n\n${instructions}`
//       : CAPTION_DUAL_PROMPT,
//   );
//   return parseDualCaption(content);
// }
