/**
 * Every Copilot DOM hook in one place. Discovered with scripts/probe*.ts (Dec 2026 UI).
 * When the UI changes, re-run the probes and `cortana doctor`, and update here.
 */
export const SEL = {
  composer: "#m365-chat-editor-target-element",
  sendButton: 'button[aria-label="Send"], button[aria-label^="Send"]',
  stopButton: 'button[aria-label^="Stop"]',
  fileInput: "#upload-file-button",
  /** One chip per file attached in the composer; aria-label is the file name. Uploaded documents get an "SPO_" id. */
  attachmentChip: '[aria-label="Attachments"] [data-overflow-item]',
  /** One per completed assistant reply. */
  copyResponse: '[data-testid="CopyButtonTestId"]',
  loading: '[data-testid="loading-message"]',
  lastReply: '[data-testid="lastChatMessage"] [data-testid="markdown-reply"]',
} as const;

/**
 * Graph path Copilot uploads documents to (its default OneDrive uploads folder). cortana rewrites
 * it to file uploads under its own folder. Images are sent inline and never hit this path.
 */
export const COPILOT_UPLOAD_PATH = "/me/drive/special/copilotuploads:/";
