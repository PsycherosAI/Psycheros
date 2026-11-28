/**
 * Psycheros Constants
 *
 * Shared configuration constants used across modules.
 *
 * @module
 */

// =============================================================================
// Validation Limits
// =============================================================================

/** Maximum length for conversation titles */
export const MAX_TITLE_LENGTH = 50;

// =============================================================================
// Request Body Limits
// =============================================================================

/**
 * Maximum request body size for JSON/form endpoints. Self-hosted software —
 * no artificial cap (a former 1MB limit here silently rejected legitimate
 * large payloads like avatar models before their handlers ever ran; upload
 * routes were always exempt). The middleware seam stays in server.ts in
 * case a real limit is ever wanted.
 */
export const MAX_REQUEST_BODY_SIZE = Infinity;

/**
 * Maximum request body size for file upload endpoints.
 * Self-hosted software — no artificial cap on user uploads.
 */
export const MAX_UPLOAD_BODY_SIZE = Infinity;

// =============================================================================
// SSE Streaming
// =============================================================================

/** Maximum size for SSE message data in bytes (100KB) */
export const MAX_SSE_MESSAGE_SIZE = 100 * 1024;

/** Truncation message appended when SSE data is truncated */
export const SSE_TRUNCATION_SUFFIX = "\n... [truncated]";
