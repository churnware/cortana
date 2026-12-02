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
  /** The rendered markdown of an assistant reply. */
  replyMarkdown: '[data-testid="markdown-reply"]',
  lastReply: '[data-testid="lastChatMessage"] [data-testid="markdown-reply"]',
  /** Model/mode picker above the chat; aria-label is "<current choice>, Model Selector". Probed with scripts/probe-models*.ts. */
  modelPicker: 'button[aria-label$="Model Selector"]',
  /** Grounds replies in work data (mail, files, meetings). The setting persists across chats. Probed with scripts/probe-workiq.ts. */
  workIqSwitch: '[role=switch][aria-label="Work IQ"]',
  /** Any open menu (Copilot also keeps hidden ones in the DOM). */
  openMenu: "[role=menu]:visible",
  /**
   * Picker submenus (e.g. "GPT / OpenAI"); their models are radios with the same data-testid. The
   * picker's top level holds routing modes (Auto, Quick response, Think deeper), which cortana skips.
   */
  modelSubmenu: '[role=menu]:visible [role=menuitem][aria-haspopup][data-testid^="gptSubMenuModelTrigger-"]',
} as const;

/**
 * Text of the bubble Copilot shows instead of a reply when it is overloaded (seen Dec 2026). It
 * has no Copy button and is not a markdown reply, so it is matched as a whole text node.
 */
export const SERVICE_ERROR = /^we(?:['’]?re| are) currently experiencing high traffic\b.{0,80}$/i;

/**
 * Graph path Copilot uploads documents to (its default OneDrive uploads folder). cortana rewrites
 * it to file uploads under its own folder. Images are sent inline and never hit this path.
 */
export const COPILOT_UPLOAD_PATH = "/me/drive/special/copilotuploads:/";
