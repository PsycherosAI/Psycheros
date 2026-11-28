/**
 * Audio Module
 *
 * Audio clips and uploaded files: where the files live, who listens to
 * them (one call, one listening service), the marker they leave in the
 * transcript, and retention. Design: `docs/design/audio-clips.md`.
 */

export {
  applyAudioSettingsPatch,
  type AudioListener,
  type AudioSettings,
  audioSettingsPath,
  DEFAULT_AUDIO_RETENTION_DAYS,
  getDefaultAudioSettings,
  loadAudioSettings,
  saveAudioSettings,
} from "./settings.ts";
export {
  AUDIO_MIME_TYPES,
  AUDIO_URL_PREFIX,
  audioDir,
  type AudioKind,
  audioMediaType,
  type AudioMeta,
  audioUsage,
  fileExists,
  findAudio,
  formatDuration,
  type FoundAudio,
  isWav,
  pcm16ToWav16k,
  pcm16ToWavAt,
  purgeAgedAudio,
  purgeAllAudio,
  resolveAudioUrl,
  storeClip,
  type StoredAudio,
  storeEntityClip,
  storeUpload,
  toBase64,
  wavDurationMs,
  wavSampleRate,
  wavToPcm16,
} from "./storage.ts";
export {
  AUDIO_ANSWER_MAX_CHARS,
  AUDIO_PLACEHOLDER,
  audioLabel,
  type AudioMarkerParts,
  buildAudioMarker,
  parseAudioMarker,
  type ParsedAudioMarker,
} from "./marker.ts";
export {
  DESCRIBE_AUDIO_PROMPT,
  describeViaGemini,
  describeWithProfile,
} from "./describe.ts";
export {
  formatInworldVoiceProfile,
  formatSpeechmaticsResult,
  silentWav,
  understandWithAssemblyAI,
  understandWithGladia,
  understandWithInworld,
  understandWithService,
  understandWithSpeechmatics,
} from "./hookups.ts";
export {
  type AudioDeps,
  type AudioSource,
  clipListeners,
  type ListeningTestResult,
  listenWith,
  resolveAudioSource,
  testListeningProfile,
  understandAudio,
} from "./understand.ts";
export {
  audioIdFromUrl,
  findStoredAudio,
  markerNeedsRetry,
  resolveAudioAttachment,
  retryAudioUnderstanding,
  understandStoredAudio,
} from "./chat.ts";
