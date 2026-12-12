import { defineCatalog } from "./format";

/** The one-time corner card that asks for feedback after an update. */
export const feedbackNoticeText = defineCatalog("feedbackNotice", {
  "card.title": "Help shape what's next",
  "card.body": "What's bugging you? What's missing? What do you love? And how did setup go?",
  "card.reddit": "Reddit",
  "card.github": "GitHub",
  "card.closeLabel": "Close",
});
