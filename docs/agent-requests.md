# Agent requests

[`webview/requests.ts`](../extension/src/webview/requests.ts) owns cards, question tabs, and announcements. [`composerview.ts`](../extension/src/composerview.ts) validates answers. [Question recovery](question-recovery.md#question-recovery-contracts) owns durable recovery.

## Live requests

Live requests belong to their session's prompt box. Codex async questions can survive turn completion under the [async delivery contract](question-recovery.md#codex-asynchronous-questions).

Keep focus and scroll position when a request arrives. Unrelated updates preserve unfinished answers, selection, folds, and nested scroll positions. Reset only nested scrolling when the session changes or the ordered list of request identities changes.

## Question answers

[`domain/ask-answer.ts`](../extension/src/domain/ask-answer.ts) owns completeness and the exclusion between written text and offered labels. The browser submits only on an action. The host validates labels against the current request.

Preserve written text and original choice labels exactly. Claude joins answers into one string per question. Codex sends written text in the same list as labels.

Question bodies use block Markdown and timeline link navigation. Choices use inline Markdown without interactive content or images. Requests exceeding 64 KiB of combined question text, headers, option labels, and descriptions use escaped text instead. HTML remains escaped except for [validated disclosures](turn-cards.md#markdown-disclosures).

Secrets use password inputs. Question tabs expose completion without exposing secret values. Beyond two tab rows, tabs omit answer values visually but retain complete non-secret answers in accessible names.

Decline lets the child continue when a question is unreadable. A live [Codex asynchronous question](question-recovery.md#codex-asynchronous-questions) has Dismiss instead. Send answers open live requests before sending the prompt. Saved recovered questions stay open. Send describes this behavior in visible text, its accessible name, and its announcement.

Native radio and checkbox colors depend on VS Code's body theme class. Check them in the [isolated editor](isolated-editor.md#isolated-extension-host). A standalone browser lacks that class. The [keyboard contract](panel-accessibility.md#keyboard-and-screen-reader-contract) owns tab-strip navigation.

## Saved questions

Saved questions retain complete text and choices across host replacement. Unknown delivery, unavailable ownership or source, and unmatched current requests disable Answer. Secrets also require a fresh native request. A saved question that no live session asks shows Dismiss. In the window that owns the question, Dismiss removes it locally without starting a provider. Another window keeps the question and reports that it does not own it.
