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
  /** Picker submenus (e.g. "GPT / OpenAI"); their models are radios with the same data-testid. */
  modelSubmenu: '[role=menu]:visible [role=menuitem][aria-haspopup][data-testid^="gptSubMenuModelTrigger-"]',
  /**
   * Models at the picker's top level: Auto ("-Magic"), Quick response, Think deeper ("-Reasoning").
   * Only valid while no submenu is open: submenu models are radios too.
   */
  topLevelModel: '[role=menu]:visible [role=menuitemradio]:not([aria-haspopup])',
} as const;

/**
 * Text of the bubble Copilot shows instead of a reply when it is overloaded (seen Dec 2026). It
 * has no Copy button and is not a markdown reply, so it is matched as a whole text node.
 */
export const SERVICE_ERROR = /^we(?:['’]?re| are) currently experiencing high traffic\b.{0,80}$/i;

/**
 * Start of the notice Copilot shows when the chosen model's daily allowance is used up (seen Dec 2026):
 * "You've used today's GPT 6.2 Sol access. You are now using Auto. GPT 6.2 Sol will be available
 * again tomorrow." Copilot then answers (if at all) with Auto. Group 1 is the model's name.
 */
export const MODEL_LIMIT = /^you(?:['’]ve| have) used (?:up )?today['’]s (.+?) access\b/i;

/**
 * Pull a leading model-limit notice off a reply. Returns null when there is none; otherwise the
 * model it names and whatever reply text follows the notice (empty when the notice was all of it).
 */
export function splitModelLimit(text: string): { model: string; rest: string } | null {
  const t = text.trim();
  const m = MODEL_LIMIT.exec(t);
  if (!m) return null;
  // The notice is one short paragraph; anything after its first blank line is the actual reply.
  const para = t.split(/\n\s*\n/, 1)[0]!;
  if (para.length > 300) return null;
  return { model: m[1]!.trim(), rest: t.slice(para.length).trim() };
}

/**
 * Graph path Copilot uploads documents to (its default OneDrive uploads folder). cortana rewrites
 * it to file uploads under its own folder. Images are sent inline and never hit this path.
 */
export const COPILOT_UPLOAD_PATH = "/me/drive/special/copilotuploads:/";
