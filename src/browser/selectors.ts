/**
 * Every Copilot DOM hook in one place. Discovered with scripts/probe*.ts (Dec 2026 UI).
 * When the UI changes, re-run the probes and `cortana doctor`, and update here.
 */
export const SEL = {
  composer: "#m365-chat-editor-target-element",
  sendButton: 'button[aria-label="Send"], button[aria-label^="Send"]',
  stopButton: 'button[aria-label^="Stop"]',
  fileInput: "#upload-file-button",
  /** One per completed assistant reply. */
  copyResponse: '[data-testid="CopyButtonTestId"]',
  loading: '[data-testid="loading-message"]',
  lastReply: '[data-testid="lastChatMessage"] [data-testid="markdown-reply"]',
} as const;
